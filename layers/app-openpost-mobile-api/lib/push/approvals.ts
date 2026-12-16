import { Op } from "sequelize";
import { AccountModel } from "../../../app-openpost/models/Account.js";
import { PostVariantModel } from "../../../app-openpost/models/PostVariant.js";
import { ProjectModel } from "../../../app-openpost/models/Project.js";
import { PublicationModel } from "../../../app-openpost/models/Publication.js";
import { ReviewEventModel } from "../../../app-openpost/models/ReviewEvent.js";
import { pushProvider } from "./index.js";
import { afterCommit, audienceOf, delivery, envelope, sendToProject, type AudienceDeps, type Lang, type Log } from "./send.js";
import type { PushProvider } from "./types.js";

/**
 * «Ждёт согласования» → a push on the phones of the people who can approve it.
 *
 * The other events (published, failed, an agent's question, a finished task, new feedback) are events.ts.
 * Fires when a variant enters review (`review_events.action =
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

export interface ApprovalPushDeps extends AudienceDeps {
  provider?: () => PushProvider;
  /** How long a submission waits for its siblings. Default 8 s; tests flush by hand. */
  delayMs?: number;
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
const MAX_NAMES = 3;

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
  const audience = audienceOf(deps);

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
    const publication = variants[0].publication!;
    const project = publication.project!;
    const platforms = variants.map((v) => v.account?.name ?? (v.account as AccountModel | undefined)?.socialNetwork ?? "").filter(Boolean);

    return sendToProject({
      provider: getProvider(),
      audience,
      log,
      ownerId: project.ownerId,
      build: ({ userId, lang, token, deviceId, server }) => {
        // Not about the person's own submission.
        const mine = variants.filter((v) => submittedBy.get(String(v.id)) !== userId);
        if (!mine.length) return null;
        const names = mine.map((v) => v.account?.name ?? "").filter(Boolean);
        const text = composeApproval(lang, project.name, publication.name, names.length ? names : platforms);
        const variantId = mine.length === 1 ? String(mine[0].id) : "";
        return {
          token,
          notification: text,
          data: envelope(text, {
            type: "approval",
            kind: "submitted",
            server,
            userId,
            deviceId,
            projectId: project.id,
            projectName: project.name,
            publicationId: publication.id,
            variantId,
            count: mine.length,
            link: approvalLink({ server, userId, projectId: String(project.id), publicationId: String(publication.id), variantId }),
          }),
          // Waking the phone is what a thing waiting for a human is for; one card per publication.
          ...delivery({ channelId: APPROVALS_CHANNEL, subject: `pub-${publication.id}`, urgent: true }),
        };
      },
    });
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
    // After the commit: a rolled-back submission is not news.
    afterCommit(options, () => push.notice(variantId, actor));
  });
  return () => {
    ReviewEventModel.removeHook("afterCreate", HOOK);
    push.stop();
  };
}
