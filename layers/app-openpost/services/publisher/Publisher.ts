import path from "node:path";
import { ENV_DEFAULTS, type PlatformSender, type Publisher } from "../workflow/contracts.js";
import { claimForSend, completeSend, dueForSender, failSend } from "../workflow/sender.js";
import { formatLabel } from "../formats.js";
import { createTelegramSender, explainTelegramError, type TelegramSender } from "./telegram.js";

/** Networks OpenPost can post to itself (publishMode=openpost is allowed only for these). */
export const SENDER_NETWORKS = ["telegram"] as const;

export function hasSender(network: string): boolean {
  return (SENDER_NETWORKS as readonly string[]).includes(network);
}

/** The built-in sender for a network (null when OpenPost can't post there). */
export function senderFor(network: string, senders: PlatformSender[] = defaultSenders()): PlatformSender | null {
  return senders.find((s) => s.network === network) ?? null;
}

/** The Telegram sender (business-connection discovery is Telegram-only). */
export function telegramSender(senders: PlatformSender[] = defaultSenders()): TelegramSender {
  return senders.find((s) => s.network === "telegram") as TelegramSender;
}

export function defaultSenders(): PlatformSender[] {
  return [createTelegramSender()];
}

export interface PublisherOptions {
  senders?: PlatformSender[];
  now?: () => Date;
  /** Default env PUBLISHER_TICK_SECONDS, then ENV_DEFAULTS. */
  tickSeconds?: number;
  /** Default env MEDIA_ROOT, then ENV_DEFAULTS. */
  mediaRoot?: string;
  log?: (message: string) => void;
}

/**
 * OpenPost's own sender (publishMode=openpost): each tick sends the variants whose time has come
 * (services/workflow/sender.ts claims them atomically, so several instances never double-send).
 *
 * Wiring (layers/app-openpost/index.ts, mount): `if (process.env.PUBLISHER !== "off") publisher.start()`;
 * unmount: `publisher.stop()`.
 */
export function createPublisher(opts: PublisherOptions = {}): Publisher {
  const senders = opts.senders ?? defaultSenders();
  const clock = opts.now ?? (() => new Date());
  const log = opts.log ?? ((m: string) => console.warn(`[openpost publisher] ${m}`));
  const tickMs = () => {
    const n = opts.tickSeconds ?? Number(process.env.PUBLISHER_TICK_SECONDS);
    return (Number.isFinite(n) && n > 0 ? n : ENV_DEFAULTS.PUBLISHER_TICK_SECONDS) * 1000;
  };
  const mediaRoot = () => path.resolve(opts.mediaRoot ?? process.env.MEDIA_ROOT ?? ENV_DEFAULTS.MEDIA_ROOT);

  let timer: NodeJS.Timeout | null = null;
  let running: Promise<number> | null = null;

  async function sendOne(variantId: string, now: Date): Promise<boolean> {
    const job = await claimForSend(variantId, now);
    if (!job) return false;
    const sender = senders.find((s) => s.network === job.network);
    if (!sender) {
      await failSend(job, `OpenPost не умеет публиковать в ${job.network}: переключите площадку на публикацию агентом.`);
      return true;
    }
    if (!(sender.formats ?? ["post"]).includes(job.format)) {
      await failSend(job, `OpenPost не умеет публиковать в ${job.network} формат «${formatLabel(job.network, job.format)}»: его опубликует агент или человек.`);
      return true;
    }
    try {
      const root = mediaRoot();
      const result = await sender.send(job.credentials, {
        format: job.format,
        text: job.text,
        title: job.title,
        media: job.media.map((m) => ({ path: path.resolve(root, m.storagePath), mimeType: m.mimeType, kind: m.kind, name: m.name })),
      });
      await completeSend(job, result);
    } catch (e) {
      const reason = job.network === "telegram" ? explainTelegramError(e) : e instanceof Error ? e.message : String(e);
      log(`variant #${job.variantId}: ${reason}`);
      await failSend(job, reason);
    }
    return true;
  }

  async function tick(now: Date = clock()): Promise<number> {
    let count = 0;
    for (const variantId of await dueForSender(now)) {
      try {
        if (await sendOne(variantId, now)) count++;
      } catch (e) {
        log(`variant #${variantId}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return count;
  }

  return {
    tick,
    start() {
      if (timer) return;
      timer = setInterval(() => {
        if (running) return; // previous tick still sending
        running = tick().catch((e) => {
          log(`tick failed: ${e instanceof Error ? e.message : String(e)}`);
          return 0;
        });
        void running.finally(() => (running = null));
      }, tickMs());
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
