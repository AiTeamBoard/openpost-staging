import { Op } from "sequelize";
import { AccountModel } from "../../../app-openpost/models/Account.js";
import { PostVariantModel } from "../../../app-openpost/models/PostVariant.js";
import { ProjectModel } from "../../../app-openpost/models/Project.js";
import { PublicationModel } from "../../../app-openpost/models/Publication.js";
import { ReviewEventModel } from "../../../app-openpost/models/ReviewEvent.js";
import { normalizeUser } from "../../../app-openpost/services/AuthService.js";
import { MobileDeviceModel } from "../../models/MobileDevice.js";
import { loadUserRow, userModel } from "../devices.js";
import { pushProvider } from "./index.js";
import type { PushMessage, PushProvider } from "./types.js";

/**
 * «Ждёт согласования» → a push on the phones of the people who can approve it.
 *
 * The only push there is for now (the rest — a failed publication, an agent's question — stays in the
 * app's list until it is asked for). Fires when a variant enters review (`review_events.action =
 * "submitted"`), the same event the web's bell and the Telegram notifier read.
 *
 * - Who: everybody for whom the project is visible — its owner and the administrators (OpenPost has no
 *   other project members; `services/workflow/access.ts`). Not the person who submitted it themselves.
 * - Batching: an agent submits the variants of one publication one after another, so the sender waits a
 *   few seconds, then sends ONE push per publication per person («Instagram, Telegram ждут согласования»).
 *   A variant approved in the meantime is not mentioned.
 * - Delivery is fire-and-forget: a push that fails never fails the write that caused it — the variant is
 *   in the review list either way. No retries; a token FCM reports dead is forgotten (the device row, i.e.
 *   the sign-in, stays).
 *
 * The payload's job is to be openable: `data.link` is a `openpost://app/openpost/…` link (Superizer's door
 * for a tap), and `server` + `userId` name the connection the app has to pick — the app's own ids for
 * connections are local to the phone. The envelope (`schemaVersion`, `appId`, `title`, `body`) is Superizer's.
 */

type Log = Pick<Console, "warn" | "error">;

export interface ApprovalPushDeps {
  provider?: () => PushProvider;
  /** How long a submission waits for its siblings. Default 8 s; tests flush by hand. */
  delayMs?: number;
  /** UserAP ids of the administrators (they see every project). */
  adminIds?: () => Promise<number[]>;
  /** The person to notify, or null when the account is gone / blocked. */
  personOf?: (userId: number) => Promise<{ language: string } | null>;
  serverUrl?: () => string;
  log?: Log;
}

export interface ApprovalPush {
  /** A variant went to review. `actorUserId` is the person who did it (null for an agent). */
  notice(variantId: string, actorUserId: number | null): void;
  /** Sends what is waiting now; resolves to the number of pushes delivered. */
  flush(): Promise<number>;
  stop(): void;
}

export const APPROVALS_CHANNEL = "openpost-approvals";
const DEFAULT_DELAY_MS = 8_000;
const PUSH_TTL = "86400s";
const MAX_NAMES = 3;

type Lang = "ru" | "en";
const langOf = (value: string | undefined): Lang => (String(value ?? "").toLowerCase().startsWith("en") ? "en" : "ru");

/** Title = the project; body = the publication and what waits. Exported for the tests. */
export function composeApproval(lang: Lang, project: string, publication: string, platforms: string[]): { title: string; body: string } {
  const shown = platforms.slice(0, MAX_NAMES).join(", ");
  const more = platforms.length - MAX_NAMES;
  if (platforms.length <= 1) {
    const where = platforms[0] ? ` · ${platforms[0]}` : "";
    return { title: project, body: lang === "en" ? `${publication}${where}: waiting for approval` : `${publication}${where}: ждёт согласования` };
  }
  const list = more > 0 ? (lang === "en" ? `${shown} and ${more} more` : `${shown} и ещё ${more}`) : shown;
  return { title: project, body: lang === "en" ? `${publication}: waiting for approval — ${list}` : `${publication}: ждут согласования — ${list}` };
}

export function approvalLink(p: { server: string; userId: number; projectId: string; publicationId: string; variantId: string }): string {
  const q = new URLSearchParams({ server: p.server, user: String(p.userId), project: p.projectId, pub: p.publicationId });
  if (p.variantId) q.set("variant", p.variantId);
  return `openpost://app/openpost/notice?${q.toString()}`;
}

export function createApprovalPush(deps: ApprovalPushDeps = {}): ApprovalPush {
  const log: Log = deps.log ?? console;
  const getProvider = deps.provider ?? pushProvider;
  const delayMs = deps.delayMs ?? DEFAULT_DELAY_MS;
  const serverUrl = deps.serverUrl ?? (() => (process.env.PUBLIC_URL ?? "").trim().replace(/\/+$/, ""));
  const adminIds =
    deps.adminIds ??
    (async () => {
      const rows = (await userModel().findAll({ attributes: ["id"], where: { isAdministrator: true } })) as Array<{ id: unknown }>;
      return rows.map((r) => Number(r.id)).filter(Number.isFinite);
    });
  const personOf =
    deps.personOf ??
    (async (userId: number) => {
      const user = normalizeUser(await loadUserRow(userId));
      return user ? { language: user.language } : null;
    });

  /** variantId → who submitted it (null = an agent). */
  const waiting = new Map<string, number | null>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<number> = Promise.resolve(0);

  function schedule(): void {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, delayMs);
    timer.unref?.();
  }

  function notice(variantId: string, actorUserId: number | null): void {
    if (!getProvider().configured()) return;
    waiting.set(String(variantId), actorUserId);
    schedule();
  }

  async function deliver(variants: PostVariantModel[], submittedBy: Map<string, number | null>): Promise<number> {
    const provider = getProvider();
    const publication = variants[0].publication!;
    const project = publication.project!;
    const platforms = variants.map((v) => v.account?.name ?? (v.account as AccountModel | undefined)?.socialNetwork ?? "").filter(Boolean);

    const recipients = new Set<number>(await adminIds());
    if (project.ownerId != null) recipients.add(Number(project.ownerId));
    if (!recipients.size) return 0;

    const devices = await MobileDeviceModel.findAll({
      where: { ownerId: { [Op.in]: [...recipients] }, pushToken: { [Op.and]: [{ [Op.ne]: null }, { [Op.ne]: "" }] } },
    });
    const sent: Array<Promise<{ token: string; ok: boolean; dead: boolean }>> = [];
    const seen = new Set<string>();
    const people = new Map<number, { language: string } | null>();

    for (const device of devices) {
      const ownerId = Number(device.ownerId);
      const token = String(device.pushToken);
      // The same phone signed in twice as one person is one phone.
      const dedupe = `${ownerId}|${token}`;
      if (seen.has(dedupe)) continue;
      seen.add(dedupe);

      // Not about the person's own submission.
      const mine = variants.filter((v) => submittedBy.get(String(v.id)) !== ownerId);
      if (!mine.length) continue;
      if (!people.has(ownerId)) people.set(ownerId, await personOf(ownerId).catch(() => null));
      const person = people.get(ownerId);
      if (!person) continue;

      const names = mine.map((v) => v.account?.name ?? "").filter(Boolean);
      const text = composeApproval(langOf(person.language), project.name, publication.name, names.length ? names : platforms);
      const variantId = mine.length === 1 ? String(mine[0].id) : "";
      const server = serverUrl();
      const subject = `pub-${publication.id}`;
      const message: PushMessage = {
        token,
        notification: text,
        data: {
          // Superizer's push router drops anything without these two (host/push/PushRouter.kt): the schema of
          // its envelope and the app the message is for. `title`/`body` are what it draws while the app is open
          // (a closed app shows the `notification` block above, drawn by the system).
          schemaVersion: "1",
          appId: "openpost",
          title: text.title,
          body: text.body,
          type: "approval",
          kind: "submitted",
          server,
          userId: String(ownerId),
          deviceId: String(device.id),
          projectId: String(project.id),
          projectName: project.name,
          publicationId: String(publication.id),
          variantId,
          count: String(mine.length),
          link: approvalLink({ server, userId: ownerId, projectId: String(project.id), publicationId: String(publication.id), variantId }),
        },
        android: {
          // Waking the phone is what a thing waiting for a human is for.
          priority: "HIGH",
          // One card per publication: a second batch replaces the first instead of stacking.
          collapseKey: subject,
          ttl: PUSH_TTL,
          notification: { channelId: APPROVALS_CHANNEL },
        },
        apns: {
          headers: { "apns-collapse-id": subject.slice(0, 64), "apns-priority": "10" },
          payload: { aps: { sound: "default", "thread-id": subject } },
        },
      };
      sent.push(
        provider.send(message).then((result) => {
          if (!result.success && result.reason !== "invalid-token") log.warn(`[openpost/push] to a ${device.platform} device failed: ${result.reason} — ${result.error ?? ""}`);
          return { token, ok: result.success, dead: !result.success && result.reason === "invalid-token" };
        }),
      );
    }

    const results = await Promise.all(sent);
    const dead = results.filter((r) => r.dead).map((r) => r.token);
    if (dead.length) {
      await MobileDeviceModel.update({ pushToken: null, pushTokenAt: null }, { where: { pushToken: { [Op.in]: dead } } });
      log.warn(`[openpost/push] forgot ${dead.length} dead push token(s)`);
    }
    return results.filter((r) => r.ok).length;
  }

  async function run(): Promise<number> {
    if (!waiting.size) return 0;
    const submittedBy = new Map(waiting);
    waiting.clear();
    if (!getProvider().configured()) return 0;
    try {
      // Still waiting for approval: one approved in the meantime is not news.
      const variants = await PostVariantModel.findAll({
        where: { id: { [Op.in]: [...submittedBy.keys()] }, status: "pending_review" },
        include: [
          { model: AccountModel, as: "account" },
          { model: PublicationModel, as: "publication", include: [{ model: ProjectModel, as: "project" }] },
        ],
      });
      const byPublication = new Map<string, PostVariantModel[]>();
      for (const v of variants) {
        if (!v.publication?.project) continue;
        const key = String(v.publicationId);
        byPublication.set(key, [...(byPublication.get(key) ?? []), v]);
      }
      let delivered = 0;
      for (const group of byPublication.values()) {
        try {
          delivered += await deliver(group, submittedBy);
        } catch (error) {
          log.error("[openpost/push] cannot notify:", (error as Error).message);
        }
      }
      return delivered;
    } catch (error) {
      log.error("[openpost/push] cannot notify:", (error as Error).message);
      return 0;
    }
  }

  function flush(): Promise<number> {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    // Serialised: two flushes must not both send the same batch.
    running = running.then(run, run);
    return running;
  }

  return {
    notice,
    flush,
    stop() {
      if (timer) clearTimeout(timer);
      timer = null;
      waiting.clear();
    },
  };
}

const HOOK = "openpost-approval-push";

/** Review events → the sender. Idempotent (a named hook is replaced). Returns the uninstall function. */
export function installApprovalPushHook(push: ApprovalPush): () => void {
  ReviewEventModel.addHook("afterCreate", HOOK, (instance: unknown, options: unknown) => {
    const event = instance as ReviewEventModel;
    if (event.action !== "submitted") return;
    const variantId = String(event.variantId);
    const actor = event.actorType === "user" && event.userId != null ? Number(event.userId) : null;
    const t = (options as { transaction?: { afterCommit?: (fn: () => void) => void } | null } | undefined)?.transaction;
    // After the commit: a rolled-back submission is not news.
    if (t && typeof t.afterCommit === "function") t.afterCommit(() => push.notice(variantId, actor));
    else push.notice(variantId, actor);
  });
  return () => {
    ReviewEventModel.removeHook("afterCreate", HOOK);
    push.stop();
  };
}
