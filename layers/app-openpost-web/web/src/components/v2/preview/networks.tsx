/*
 * Per-network post mockups. Original, simplified layouts in our design system: they show how the
 * text folds, where media goes and what gets cut — not the platforms' look. No brand assets.
 */
import * as React from "react";
import {
  Bookmark,
  Clock,
  Eye,
  Heart,
  MapPin,
  MessageCircle,
  MoreHorizontal,
  Repeat2,
  Share2,
  Star,
  ThumbsUp,
  VideoOff,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { PreviewAccount, PreviewMedia, PreviewMode, SocialNetwork } from "@/v2/types";
import { countChars, networkMeta } from "@/v2/networks";
import { formatFeedDate, formatTime } from "@/v2/format";
import { NetworkIcon } from "../status/NetworkBadge";
import { AccountAvatar, ExpandableText, MediaGrid, MediaThumb } from "./parts";
import { MarkdownText } from "./MarkdownText";

export interface NetworkPreviewProps {
  network: SocialNetwork | string;
  /** Plain text of the post body. */
  text: string;
  title: string;
  media: PreviewMedia[];
  mode: PreviewMode;
  account: PreviewAccount;
  /** Scheduled or published time (ISO). */
  date: string | null;
  /** Effective hard text limit (caption limit when media is attached). */
  limit: number | null;
}

function FeedHeader({ account, date, network, subtitle }: { account: PreviewAccount; date: string | null; network: string; subtitle?: string }) {
  return (
    <div className="flex items-center gap-2.5">
      <AccountAvatar name={account.name} avatarUrl={account.avatarUrl} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-semibold text-slate-900">{account.name}</div>
        <div className="truncate text-xs text-slate-500">{subtitle ?? formatFeedDate(date)}</div>
      </div>
      <NetworkIcon network={network} size="xs" />
      <MoreHorizontal className="h-4 w-4 text-slate-400" aria-hidden />
    </div>
  );
}

function ActionRow({ items, right }: { items: Array<{ icon: React.ElementType; label: string; value?: string }>; right?: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2 text-slate-500" aria-hidden>
      {items.map(({ icon: Icon, label, value }) => (
        <span key={label} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-xs">
          <Icon className="h-3.5 w-3.5" />
          {value}
        </span>
      ))}
      <span className="ml-auto inline-flex items-center gap-1 text-xs">{right}</span>
    </div>
  );
}

// ---- Telegram / MAX: channel bubble ------------------------------------------------------

export function TelegramPreview({ network, text, media, account, date, limit, mode }: NetworkPreviewProps) {
  const meta = networkMeta(network);
  const album = media.slice(0, meta.limits.media ?? 10);
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 rounded-lg bg-white/80 px-2 py-1.5">
        <AccountAvatar name={account.name} avatarUrl={account.avatarUrl} size={28} />
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-slate-900">{account.name}</div>
          <div className="text-[11px] text-slate-500">канал · {meta.label}</div>
        </div>
      </div>
      <div className={cn("overflow-hidden rounded-2xl rounded-bl-md bg-white shadow-sm", mode === "mobile" ? "mr-6" : "mr-24")}>
        {album.length > 0 && <MediaGrid media={album} max={album.length} rounded="rounded-none" feedCrop={network === "telegram"} />}
        {text && (
          <div className="px-3 pt-2 text-[15px] leading-snug text-slate-900">
            <ExpandableText text={text} limit={limit} foldAt={meta.limits.foldAt} moreLabel="Читать далее" />
          </div>
        )}
        <div className="flex items-center justify-end gap-1 px-3 pb-1.5 pt-1 text-[11px] text-slate-400">
          <Eye className="h-3 w-3" aria-hidden />
          <span aria-hidden>1,2K</span>
          <span>{formatTime(date)}</span>
        </div>
      </div>
    </div>
  );
}

// ---- VK: community post ------------------------------------------------------------------

export function VkPreview({ network, text, media, account, date, limit }: NetworkPreviewProps) {
  const meta = networkMeta(network);
  return (
    <article className="space-y-3 rounded-xl bg-white p-3 shadow-sm">
      <FeedHeader account={account} date={date} network={network} />
      {text && (
        <ExpandableText
          text={text}
          limit={limit}
          foldAt={meta.limits.foldAt}
          moreLabel="Показать ещё"
          className="text-sm leading-relaxed text-slate-900"
        />
      )}
      {media.length > 0 && <MediaGrid media={media} max={4} />}
      <ActionRow
        items={[
          { icon: Heart, label: "like", value: "24" },
          { icon: MessageCircle, label: "comment", value: "3" },
          { icon: Share2, label: "share", value: "1" },
        ]}
        right={
          <>
            <Eye className="h-3.5 w-3.5" /> 1,4K
          </>
        }
      />
    </article>
  );
}

// ---- OK: group post ----------------------------------------------------------------------

export function OkPreview({ network, text, media, account, date, limit }: NetworkPreviewProps) {
  const meta = networkMeta(network);
  return (
    <article className="overflow-hidden rounded-lg bg-white shadow-sm">
      <div className="p-3">
        <FeedHeader account={account} date={date} network={network} subtitle={`группа · ${formatFeedDate(date)}`} />
      </div>
      {text && (
        <div className="px-3 pb-3">
          <ExpandableText
            text={text}
            limit={limit}
            foldAt={meta.limits.foldAt}
            className="text-[15px] leading-relaxed text-slate-900"
            linkClassName="text-orange-700"
          />
        </div>
      )}
      {media.length > 0 && <MediaGrid media={media} max={4} rounded="rounded-none" />}
      <div className="border-t px-3 py-2">
        <ActionRow
          items={[
            { icon: MessageCircle, label: "comment", value: "2" },
            { icon: Share2, label: "share", value: "5" },
            { icon: ThumbsUp, label: "like", value: "31" },
          ]}
        />
      </div>
    </article>
  );
}

// ---- Дзен / VC / blog: article card ------------------------------------------------------

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
}

export function ArticlePreview({ network, text, title, media, account, date, limit, mode }: NetworkPreviewProps) {
  const [expanded, setExpanded] = React.useState(false);
  const paragraphs = splitParagraphs(text);
  // Title: explicit title, else the first line (marked as missing by checkLimits).
  const shownTitle = title.trim();
  const cover = media.find((m) => m.kind === "image") ?? media[0];
  const firstCount = mode === "mobile" ? 2 : 3;
  const visible = expanded ? paragraphs : paragraphs.slice(0, firstCount);
  const minutes = Math.max(1, Math.round(countChars(text) / 1300));
  const over = limit !== null && countChars(text) > limit;

  return (
    <article className="overflow-hidden rounded-xl bg-white shadow-sm">
      {cover && <MediaThumb playable media={cover} className="aspect-[16/9] w-full" />}
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
          <AccountAvatar name={account.name} avatarUrl={account.avatarUrl} size={22} />
          <span className="truncate font-medium text-slate-700">{account.name}</span>
          <span aria-hidden>·</span>
          <span className="whitespace-nowrap">{formatFeedDate(date)}</span>
          <span aria-hidden>·</span>
          <span className="inline-flex items-center gap-0.5 whitespace-nowrap">
            <Clock className="h-3 w-3" aria-hidden /> {minutes} мин
          </span>
          <NetworkIcon network={network} size="xs" className="ml-auto" />
        </div>
        <h3 className={cn("font-bold leading-tight text-slate-900", mode === "mobile" ? "text-xl" : "text-2xl", !shownTitle && "italic text-slate-400")}>
          {shownTitle || "Без заголовка"}
        </h3>
        <div className={cn("space-y-3 text-[15px] leading-relaxed text-slate-800", network === "reddit" && !expanded && paragraphs.length > firstCount && "max-h-80 overflow-hidden")}>
          {network === "reddit" ? <MarkdownText text={text} /> : visible.map((p, i) => (
            <p key={i} className="whitespace-pre-wrap break-words">
              {p}
            </p>
          ))}
        </div>
        {paragraphs.length > firstCount && (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => setExpanded((v) => !v)}
            className="text-sm font-medium text-sky-700 hover:underline focus-visible:underline focus-visible:outline-none"
          >
            {expanded ? "Свернуть" : network === "reddit" ? "Читать далее" : `Читать далее (${paragraphs.length - firstCount} абз.)`}
          </button>
        )}
        {over && (
          <p className="text-xs text-red-700">Статья длиннее лимита площадки ({limit} символов).</p>
        )}
        {media.length > 1 && (
          <p className="text-xs text-slate-500">Ещё {media.length - 1} медиа внутри статьи</p>
        )}
      </div>
    </article>
  );
}

// ---- YouTube Shorts / TikTok: vertical video ---------------------------------------------

export function ShortsPreview({ network, text, title, media, account, mode }: NetworkPreviewProps) {
  const video = media.find((m) => m.kind === "video");
  const meta = networkMeta(network);
  const caption = title.trim() || text;
  return (
    <div className={cn("mx-auto", mode === "mobile" ? "w-full" : "w-[300px]")}>
      <div className="relative aspect-[9/16] overflow-hidden rounded-xl bg-slate-900 text-white">
        {video ? (
          <MediaThumb playable media={video} className="absolute inset-0 h-full w-full" />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-400">
            <VideoOff className="h-8 w-8" aria-hidden />
            <span className="text-sm">Нет вертикального видео</span>
          </div>
        )}
        <div aria-hidden className="pointer-events-none absolute bottom-24 right-2 flex flex-col items-center gap-4 text-white drop-shadow">
          <ThumbsUp className="h-6 w-6" />
          <MessageCircle className="h-6 w-6" />
          <Repeat2 className="h-6 w-6" />
          <Share2 className="h-6 w-6" />
        </div>
        <div className="pointer-events-none absolute inset-x-0 bottom-0 space-y-1.5 bg-gradient-to-t from-black/80 via-black/40 to-transparent p-3 pr-12">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <AccountAvatar name={account.name} avatarUrl={account.avatarUrl} size={24} />
            <span className="truncate">{account.name}</span>
            <NetworkIcon network={network} size="xs" />
          </div>
          <ExpandableText
            text={caption}
            limit={title.trim() ? meta.limits.title ?? null : meta.limits.text}
            foldAt={meta.limits.foldAt}
            moreLabel="ещё"
            className="pointer-events-auto text-sm leading-snug"
            linkClassName="text-white/80"
          />
        </div>
      </div>
      {title.trim() && text && (
        <p className="mt-2 line-clamp-3 text-xs text-slate-600" title={text}>
          <span className="font-medium">Описание: </span>
          {text}
        </p>
      )}
    </div>
  );
}

// ---- Listing card: Яндекс Карты / 2ГИС / Google / Zoon -----------------------------------

export function ListingPreview({ network, text, title, media, account, date, limit, mode }: NetworkPreviewProps) {
  const meta = networkMeta(network);
  const photos = media.filter((m) => m.kind === "image");
  const rating = account.rating ?? null;
  return (
    <article className="overflow-hidden rounded-xl bg-white shadow-sm">
      {photos.length > 0 ? (
        <div className={cn("grid gap-0.5", mode === "mobile" ? "grid-cols-3" : "grid-cols-4")}>
          {photos.slice(0, mode === "mobile" ? 3 : 4).map((m, i) => (
            <MediaThumb playable key={m.id ?? i} media={m} index={i} className={cn("aspect-square", i === 0 && "col-span-2 row-span-2")} />
          ))}
        </div>
      ) : (
        <div className="flex h-20 items-center justify-center bg-slate-100 text-xs text-slate-500">Нет фото</div>
      )}
      <div className="space-y-2 p-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold leading-tight text-slate-900">{account.name}</h3>
            {rating !== null && (
              <div className="mt-0.5 flex items-center gap-1 text-xs text-slate-600">
                <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden />
                <span>
                  <span className="sr-only">Рейтинг </span>
                  {rating.toFixed(1)}
                </span>
              </div>
            )}
          </div>
          <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">
            <NetworkIcon network={network} size="xs" decorative />
            {meta.label}
          </span>
        </div>
        {account.address && (
          <div className="flex items-start gap-1.5 text-sm text-slate-700">
            <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden />
            <span>{account.address}</span>
          </div>
        )}
        {account.hours && (
          <div className="flex items-start gap-1.5 text-sm text-slate-700">
            <Clock className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden />
            <span>{account.hours}</span>
          </div>
        )}
        <div className="flex gap-2 pt-1" aria-hidden>
          <span className="rounded-md bg-slate-100 px-2.5 py-1 text-xs text-slate-700">Маршрут</span>
          <span className="rounded-md bg-slate-100 px-2.5 py-1 text-xs text-slate-700">Позвонить</span>
          <Bookmark className="ml-auto h-4 w-4 text-slate-400" />
        </div>
        {(text || title) && (
          <div className="rounded-lg border bg-slate-50 p-2.5">
            <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-slate-500">
              {title.trim() || "Новость организации"} · {formatFeedDate(date)}
            </div>
            <ExpandableText text={text} limit={limit} foldAt={meta.limits.foldAt} className="text-sm leading-relaxed text-slate-800" />
          </div>
        )}
      </div>
    </article>
  );
}

// ---- generic -----------------------------------------------------------------------------

export function GenericPreview({ network, text, title, media, account, date, limit }: NetworkPreviewProps) {
  const meta = networkMeta(network);
  return (
    <article className="space-y-3 rounded-xl border bg-white p-3 shadow-sm">
      <FeedHeader account={account} date={date} network={network} subtitle={`${meta.label} · ${formatFeedDate(date)}`} />
      {title.trim() && <h3 className="text-base font-semibold text-slate-900">{title}</h3>}
      {text && (
        network === "discord" ? <div className="text-sm leading-relaxed text-slate-900"><MarkdownText text={text} preserveLineBreaks /></div> : <ExpandableText text={text} limit={limit} foldAt={meta.limits.foldAt} className="text-sm leading-relaxed text-slate-900" />
      )}
      {media.length > 0 && <MediaGrid media={media} max={4} />}
    </article>
  );
}

// ---- Story (24 h): full-screen 9:16, progress bar on top, caption at the bottom -----------

export function StoryPreview({ network, text, title, media, account, mode }: NetworkPreviewProps) {
  const item = media[0];
  const caption = [title.trim(), text].filter(Boolean).join("\n\n");
  return (
    <div className={cn("mx-auto", mode === "mobile" ? "w-full" : "w-[300px]")}>
      <div className="relative aspect-[9/16] overflow-hidden rounded-xl bg-slate-900 text-white">
        {item ? (
          <MediaThumb playable media={item} className="absolute inset-0 h-full w-full" />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-400">
            <VideoOff className="h-8 w-8" aria-hidden />
            <span className="text-sm">Нет фото или видео для сторис</span>
          </div>
        )}
        <div className="pointer-events-none absolute inset-x-0 top-0 space-y-2 bg-gradient-to-b from-black/60 to-transparent p-2.5">
          <div aria-hidden className="h-0.5 overflow-hidden rounded-full bg-white/30">
            <div className="h-full w-1/3 rounded-full bg-white" />
          </div>
          <div className="flex items-center gap-2 text-sm font-semibold">
            <span className="rounded-full p-0.5 ring-2 ring-amber-400">
              <AccountAvatar name={account.name} avatarUrl={account.avatarUrl} size={24} />
            </span>
            <span className="truncate">{account.name}</span>
            <span className="text-xs font-normal text-white/70">24 ч</span>
            <span className="ml-auto">
              <NetworkIcon network={network} size="xs" />
            </span>
          </div>
        </div>
        {caption && (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent p-3 pt-8">
            <p className="line-clamp-4 whitespace-pre-line text-center text-sm leading-snug">{caption}</p>
          </div>
        )}
      </div>
      {media.length > 1 && <p className="mt-2 text-xs text-red-700">В сторис уйдёт только один файл, сейчас их {media.length}</p>}
    </div>
  );
}

// ---- Telegram «кружок»: round video in the chat, the text as a separate message -----------

export function VideoNotePreview({ text, title, media, account, date }: NetworkPreviewProps) {
  const video = media.find((m) => m.kind === "video");
  const caption = [title.trim(), text].filter(Boolean).join("\n\n");
  return (
    <div className="space-y-2 p-1">
      <div className="flex items-center gap-2 text-xs text-slate-600">
        <AccountAvatar name={account.name} avatarUrl={account.avatarUrl} size={20} />
        <span className="font-medium text-slate-800">{account.name}</span>
      </div>
      <div className="relative mx-auto aspect-square w-3/4 max-w-[260px] overflow-hidden rounded-full bg-slate-800 shadow-md ring-4 ring-white">
        {video ? (
          <MediaThumb playable media={video} className="absolute inset-0 h-full w-full [&_img]:object-cover [&_video]:object-cover" />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-slate-400">
            <VideoOff className="h-7 w-7" aria-hidden />
            <span className="text-xs">Нет видео</span>
          </div>
        )}
      </div>
      <div className="text-center text-[11px] text-slate-500">{date ? formatTime(date) : "0:00"} · кружок до 60 с, без подписи</div>
      {caption && (
        <div className="ml-auto max-w-[85%] rounded-2xl rounded-tl-md bg-white px-3 py-2 text-sm text-slate-900 shadow-sm">
          <div className="mb-0.5 text-[11px] text-sky-600">↪ ответ на кружок</div>
          <p className="whitespace-pre-line">{caption}</p>
        </div>
      )}
    </div>
  );
}

// ---- Regular (horizontal) video: player 16:9, title, description ------------------------

export function VideoPreview({ network, text, title, media, account, date, limit }: NetworkPreviewProps) {
  const video = media.find((m) => m.kind === "video");
  return (
    <article className="overflow-hidden rounded-xl bg-white shadow-sm">
      <div className="relative aspect-video bg-slate-900">
        {video ? (
          <MediaThumb playable media={video} className="absolute inset-0 h-full w-full" />
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-400">
            <VideoOff className="h-8 w-8" aria-hidden />
            <span className="text-sm">Нет видео</span>
          </div>
        )}
      </div>
      <div className="space-y-2 p-3">
        {title.trim() && <h3 className="text-base font-semibold leading-tight text-slate-900">{title}</h3>}
        <FeedHeader account={account} date={date} network={network} />
        {text && <ExpandableText text={text} limit={limit} foldAt={200} className="text-sm text-slate-700" />}
      </div>
    </article>
  );
}
