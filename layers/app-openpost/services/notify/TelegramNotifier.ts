import { Op } from "sequelize";
import { AccountModel } from "../../models/Account.js";
import type { ReviewAction } from "../../models/enums.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ProjectModel } from "../../models/Project.js";
import { PublicationModel } from "../../models/Publication.js";
import { ReviewEventModel } from "../../models/ReviewEvent.js";
import { ENV_DEFAULTS } from "../workflow/contracts.js";
import { proxiedFetch } from "../publisher/telegram.js";

/**
 * Telegram notifications (PLAN-v2 stage 7). Reads the review journal; never writes to the DB and
 * never calls WorkflowService.
 *
 * - Events: polls `review_events` with `id > cursor`. The cursor lives in memory and starts at the
 *   current max id, so a restart does not resend history (events written while the process was
 *   down are skipped as well — acceptable for notifications).
 * - Reminders: variants in `pending_review` longer than REVIEW_REMIND_HOURS get one reminder per
 *   period (N, 2N, … hours since they entered review). State is in memory on purpose: we don't
 *   write to the DB. On start the current period of every overdue variant counts as reminded, so a
 *   restart doesn't fire a burst; the next period still fires.
 * - Recipients: project.settings.notify.telegramChatIds, else the owner's Telegram id
 *   (UserAP.login = `telegram_<id>`, see AuthService.loginWithTelegram).
 * - Sending: at most `maxPerTick` messages per tick; the rest waits in an in-memory outbox.
 *   Send errors are logged and never stop the tick.
 */

type Log = Pick<Console, "info" | "warn" | "error">;

export interface NotifierDeps {
  now?: () => Date;
  /** Override the transport (tests). Without it the Telegram Bot API is used and a token is required. */
  send?: (chatId: string, text: string) => Promise<void>;
  tickSeconds?: number;
  /** Defaults to env TELEGRAM_BOT_TOKEN. */
  token?: string | null;
  /** Defaults to env PUBLIC_URL. Without it messages carry no link. */
  publicUrl?: string | null;
  /** Defaults to env REVIEW_REMIND_HOURS (24). */
  remindHours?: number;
  /** Defaults to 20. */
  maxPerTick?: number;
  log?: Log;
}

export interface Notifier {
  start(): void;
  stop(): void;
  /** One poll + reminders + send; returns the number of messages sent. Never throws. */
  tick(now?: Date): Promise<number>;
}

/** Web path of the review screen for a publication (UI-v2 screen 8), optionally targeting one variant. */
export const REVIEW_PATH = (projectId: string, publicationId: string, variantId?: string) =>
  `/project/${projectId}/publication/${publicationId}${variantId ? `/variant/${variantId}` : ""}`;

const NOTIFY_ACTIONS: ReviewAction[] = ["submitted", "publish_failed", "published", "changes_requested"];
const DEFAULT_TICK_SECONDS = 30;
const DEFAULT_MAX_PER_TICK = 20;
const EVENT_BATCH = 500;
const MAX_LINES = 15;
const EXCERPT_CHARS = 160;
const OUTBOX_LIMIT = 1000;

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function excerpt(text: string | null | undefined, max = EXCERPT_CHARS): string {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function envNumber(name: string, fallback: number): number {
  const v = Number(process.env[name]);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

function asObject(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      return asObject(JSON.parse(value));
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export function telegramSender(token: string, timeoutMs = 10_000) {
  const doFetch = proxiedFetch(); // TELEGRAM_PROXY, like OpenPost's sender
  const base = (process.env.TELEGRAM_API_BASE ?? "https://api.telegram.org").replace(/\/+$/, "");
  return async (chatId: string, text: string): Promise<void> => {
    const res = await doFetch(`${base}/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      let description = "";
      try {
        description = ((await res.json()) as { description?: string }).description ?? "";
      } catch {
        /* ignore */
      }
      throw new Error(`Telegram sendMessage ${res.status}${description ? `: ${description}` : ""}`);
    }
  };
}

interface Outgoing {
  chatId: string;
  text: string;
}

export function createNotifier(deps: NotifierDeps = {}): Notifier {
  const now = deps.now ?? (() => new Date());
  const log: Log = deps.log ?? console;
  const tickMs = (deps.tickSeconds ?? envNumber("NOTIFY_TICK_SECONDS", DEFAULT_TICK_SECONDS)) * 1000;
  const token = deps.token !== undefined ? deps.token : process.env.TELEGRAM_BOT_TOKEN || null;
  const publicUrl = ((deps.publicUrl !== undefined ? deps.publicUrl : process.env.PUBLIC_URL) || "").replace(/\/+$/, "");
  const remindMs = (deps.remindHours ?? envNumber("REVIEW_REMIND_HOURS", ENV_DEFAULTS.REVIEW_REMIND_HOURS)) * 3600_000;
  const maxPerTick = deps.maxPerTick ?? DEFAULT_MAX_PER_TICK;
  const send = deps.send ?? (token ? telegramSender(token) : null);

  let cursor: string | null = null;
  /** variantId → { since: entered pending_review (ms), period: last reminded period index }. */
  const reminded = new Map<string, { since: number; period: number }>();
  const outbox: Outgoing[] = [];
  let timer: ReturnType<typeof setInterval> | null = null;
  let ticking = false;
  let warnedNoToken = false;

  function disabled(): boolean {
    if (send) return false;
    if (!warnedNoToken) {
      warnedNoToken = true;
      log.warn("[notify] TELEGRAM_BOT_TOKEN is not set; Telegram notifications are off");
    }
    return true;
  }

  function link(projectId: string, publicationId: string, variantId?: string): string {
    if (!publicUrl) return "";
    return `<a href="${escapeHtml(publicUrl + REVIEW_PATH(projectId, publicationId, variantId))}">Открыть</a>`;
  }

  function enqueue(chatIds: string[], text: string): void {
    for (const chatId of chatIds) {
      if (outbox.length >= OUTBOX_LIMIT) {
        log.warn("[notify] outbox full, message dropped");
        return;
      }
      outbox.push({ chatId, text });
    }
  }

  // ---- recipients ------------------------------------------------------------------------

  async function telegramIdOfUser(userId: number | null | undefined, cache: Map<number, string | null>): Promise<string | null> {
    if (userId == null) return null;
    if (cache.has(userId)) return cache.get(userId)!;
    let id: string | null = null;
    try {
      const [rows] = (await ProjectModel.sequelize!.query("SELECT login FROM userap WHERE id = :id", {
        replacements: { id: userId },
      })) as [Array<{ login: string | null }>, unknown];
      const m = /^telegram_(-?\d+)$/.exec(rows[0]?.login ?? "");
      id = m ? m[1] : null;
    } catch (e) {
      log.error("[notify] cannot read user", userId, (e as Error).message);
    }
    cache.set(userId, id);
    return id;
  }

  async function recipientsOf(project: ProjectModel, userCache: Map<number, string | null>): Promise<string[]> {
    const notify = asObject(asObject(project.settings).notify);
    const ids = Array.isArray(notify.telegramChatIds)
      ? notify.telegramChatIds.map((v) => String(v).trim()).filter((v) => v.length > 0)
      : [];
    if (ids.length) return [...new Set(ids)];
    const owner = await telegramIdOfUser(project.ownerId, userCache);
    return owner ? [owner] : [];
  }

  // ---- formatting ------------------------------------------------------------------------

  function platform(variant: PostVariantModel): string {
    const a = variant.account;
    return a ? `${a.name} (${a.socialNetwork})` : "без площадки";
  }

  function eventLine(e: ReviewEventModel, v: PostVariantModel): string {
    const where = `<b>${escapeHtml(platform(v))}</b>`;
    switch (e.action) {
      case "submitted": {
        const text = excerpt(v.content);
        return `⏳ ${where}: ждёт согласования${text ? `\n<i>${escapeHtml(text)}</i>` : ""}`;
      }
      case "publish_failed": {
        const reason = e.comment || v.errorReason || "причина не указана";
        return `⚠️ ${where}: публикация не удалась, требует помощи\nПричина: ${escapeHtml(excerpt(reason, 300))}`;
      }
      case "published": {
        const url = (asObject(e.data).externalUrl as string | undefined) || v.externalUrl;
        return `✅ ${where}: опубликовано${url ? ` — <a href="${escapeHtml(url)}">${escapeHtml(excerpt(url, 80))}</a>` : ""}`;
      }
      case "changes_requested":
        return `↺ ${where}: отправлено на доработку${e.comment ? `\n${escapeHtml(excerpt(e.comment, 300))}` : ""}`;
      default:
        return `${where}: ${escapeHtml(e.action)}`;
    }
  }

  function compose(header: string, lines: string[], footer: string): string {
    const shown = lines.slice(0, MAX_LINES);
    const more = lines.length - shown.length;
    return [header, ...shown, more > 0 ? `…и ещё ${more}` : "", footer].filter(Boolean).join("\n\n");
  }

  function publicationHeader(project: ProjectModel, publication: PublicationModel): string {
    return `<b>${escapeHtml(project.name)}</b> · ${escapeHtml(publication.name)}`;
  }

  // ---- events ----------------------------------------------------------------------------

  /** The newest journal entry ("" = none yet). Not `max("id")`: Postgres has no max(uuid). */
  async function maxEventId(): Promise<string> {
    const last = await ReviewEventModel.findOne({ attributes: ["id"], order: [["id", "DESC"]] });
    return last ? String(last.id) : "";
  }

  async function loadVariants(ids: string[]): Promise<Map<string, PostVariantModel>> {
    if (!ids.length) return new Map();
    const variants = await PostVariantModel.findAll({
      where: { id: { [Op.in]: ids } },
      include: [
        { model: AccountModel, as: "account" },
        { model: PublicationModel, as: "publication", include: [{ model: ProjectModel, as: "project" }] },
      ],
    });
    return new Map(variants.map((v) => [String(v.id), v]));
  }

  async function collectEvents(userCache: Map<number, string | null>): Promise<void> {
    const events = await ReviewEventModel.findAll({
      where: { ...(cursor ? { id: { [Op.gt]: cursor } } : {}), action: { [Op.in]: NOTIFY_ACTIONS } },
      order: [["id", "ASC"]],
      limit: EVENT_BATCH,
    });
    if (!events.length) return;
    cursor = String(events[events.length - 1].id);

    const variants = await loadVariants([...new Set(events.map((e) => String(e.variantId)))]);
    const byPublication = new Map<string, Array<{ e: ReviewEventModel; v: PostVariantModel }>>();
    for (const e of events) {
      const v = variants.get(String(e.variantId));
      if (!v?.publication?.project) continue;
      const key = String(v.publicationId);
      if (!byPublication.has(key)) byPublication.set(key, []);
      byPublication.get(key)!.push({ e, v });
    }

    for (const items of byPublication.values()) {
      try {
        const publication = items[0].v.publication!;
        const project = publication.project!;
        const recipients = await recipientsOf(project, userCache);
        for (const chatId of recipients) {
          const lines: string[] = [];
          for (const { e, v } of items) {
            // Don't tell people about their own "changes requested".
            if (e.action === "changes_requested" && (await telegramIdOfUser(e.userId, userCache)) === chatId) continue;
            lines.push(eventLine(e, v));
          }
          if (!lines.length) continue;
          const variantIds = new Set(items.map(({ v }) => String(v.id)));
          const onlyVariantId = variantIds.size === 1 ? [...variantIds][0] : undefined;
          enqueue([chatId], compose(publicationHeader(project, publication), lines, link(String(project.id), String(publication.id), onlyVariantId)));
        }
      } catch (e) {
        log.error("[notify] cannot build message:", (e as Error).message);
      }
    }
  }

  // ---- reminders -------------------------------------------------------------------------

  /** Overdue pending variants with the index of the period they're in (>= 1). */
  async function overdue(at: Date): Promise<Array<{ v: PostVariantModel; since: number; period: number }>> {
    const pending = await PostVariantModel.findAll({ where: { status: "pending_review" }, attributes: ["id", "updatedAt"] });
    const ids = pending.map((v) => String(v.id));
    for (const id of reminded.keys()) if (!ids.includes(id)) reminded.delete(id);
    if (!ids.length) return [];

    const entered = await ReviewEventModel.findAll({
      where: { variantId: { [Op.in]: ids }, toStatus: "pending_review" },
      attributes: ["variantId", "createdAt"],
    });
    const sinceOf = new Map<string, number>();
    for (const e of entered) {
      const id = String(e.variantId);
      const t = new Date(e.createdAt).getTime();
      if (!(sinceOf.get(id)! >= t)) sinceOf.set(id, t);
    }

    const due: Array<{ id: string; since: number; period: number }> = [];
    for (const v of pending) {
      const id = String(v.id);
      const since = sinceOf.get(id) ?? new Date(v.updatedAt).getTime();
      const period = Math.floor((at.getTime() - since) / remindMs);
      if (period >= 1) due.push({ id, since, period });
    }
    if (!due.length) return [];
    const full = await loadVariants(due.map((d) => d.id));
    return due.flatMap((d) => (full.has(d.id) ? [{ v: full.get(d.id)!, since: d.since, period: d.period }] : []));
  }

  async function collectReminders(at: Date, userCache: Map<number, string | null>): Promise<void> {
    const due = (await overdue(at)).filter(({ v, since, period }) => {
      const prev = reminded.get(String(v.id));
      return !prev || prev.since !== since || prev.period < period;
    });
    const byProject = new Map<string, typeof due>();
    for (const d of due) {
      const project = d.v.publication?.project;
      if (!project) continue;
      const key = String(project.id);
      if (!byProject.has(key)) byProject.set(key, []);
      byProject.get(key)!.push(d);
    }
    for (const items of byProject.values()) {
      try {
        const project = items[0].v.publication!.project!;
        const recipients = await recipientsOf(project, userCache);
        const hours = Math.round(remindMs / 3600_000);
        const lines = items.map(({ v, since }) => {
          const waited = Math.floor((at.getTime() - since) / 3600_000);
          const href = publicUrl ? ` — ${link(String(project.id), String(v.publicationId), String(v.id))}` : "";
          return `⏳ ${escapeHtml(v.publication!.name)} · <b>${escapeHtml(platform(v))}</b>: ждёт ${waited} ч${href}`;
        });
        enqueue(recipients, compose(`<b>${escapeHtml(project.name)}</b>: напоминание — ждут согласования больше ${hours} ч`, lines, ""));
        for (const { v, since, period } of items) reminded.set(String(v.id), { since, period });
      } catch (e) {
        log.error("[notify] cannot build reminder:", (e as Error).message);
      }
    }
  }

  // ---- lifecycle -------------------------------------------------------------------------

  async function init(at: Date): Promise<void> {
    cursor = await maxEventId();
    for (const { v, since, period } of await overdue(at)) reminded.set(String(v.id), { since, period });
  }

  async function flush(): Promise<number> {
    let sent = 0;
    const batch = outbox.splice(0, maxPerTick);
    for (const m of batch) {
      try {
        await send!(m.chatId, m.text);
        sent += 1;
      } catch (e) {
        log.error(`[notify] send to ${m.chatId} failed:`, (e as Error).message);
      }
    }
    return sent;
  }

  async function tick(at: Date = now()): Promise<number> {
    if (disabled()) return 0;
    try {
      if (cursor === null) {
        await init(at);
        return 0;
      }
      const userCache = new Map<number, string | null>();
      try {
        await collectEvents(userCache);
      } catch (e) {
        log.error("[notify] events failed:", (e as Error).message);
      }
      try {
        await collectReminders(at, userCache);
      } catch (e) {
        log.error("[notify] reminders failed:", (e as Error).message);
      }
      return await flush();
    } catch (e) {
      log.error("[notify] tick failed:", (e as Error).message);
      return 0;
    }
  }

  async function safeTick(): Promise<void> {
    if (ticking) return;
    ticking = true;
    try {
      await tick();
    } finally {
      ticking = false;
    }
  }

  return {
    start() {
      if (timer || disabled()) return;
      void safeTick(); // initialises the cursor
      timer = setInterval(() => void safeTick(), tickMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    tick,
  };
}
