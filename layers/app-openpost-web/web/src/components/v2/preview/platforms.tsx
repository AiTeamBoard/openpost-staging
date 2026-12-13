/*
 * Mockups drawn from how the platforms' feeds really look (reference screenshots 2026-12-13:
 * discovery/product/code/notes/2026-12-13-platform-screens/ and per-platform notes in
 * .../2026-12-13-platform-specs/). Our own simplified drawing, no platform logos: layout, order of
 * elements, crops and folds are the platform's, colours and shapes are ours.
 */
import * as React from "react";
import { Bookmark, ChevronLeft, ChevronRight, Heart, MessageCircle, MoreHorizontal, Repeat2, Send, Share2, ThumbsUp, ArrowBigUp } from "lucide-react";
import { cn } from "@/lib/utils";
import { countChars, networkMeta } from "@/v2/networks";
import { formatFeedDate } from "@/v2/format";
import { AccountAvatar, ExpandableText, MediaThumb } from "./parts";
import type { NetworkPreviewProps } from "./networks";

const handleOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "") || "account";

function splitParagraphs(text: string): string[] {
  return text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
}

// ---- Bluesky: avatar left, no fold, link-card / images with 2:1 and 1:2 limits ----------------------------

export function BlueskyPreview({ text, media, account, date, limit }: NetworkPreviewProps) {
  const shown = media.slice(0, 4);
  return (
    <article className="flex gap-2.5 rounded-xl border bg-white p-3 shadow-sm">
      <AccountAvatar name={account.name} avatarUrl={account.avatarUrl} size={40} />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-baseline gap-x-1.5 text-sm">
          <span className="font-semibold text-slate-900">{account.name}</span>
          <span className="text-slate-500">@{handleOf(account.name)}.bsky.social</span>
          <span className="text-slate-500">· {formatFeedDate(date)}</span>
        </div>
        {text && <ExpandableText text={text} limit={limit} className="text-[15px] leading-snug text-slate-900" />}
        {shown.length === 1 && (
          <MediaThumb playable media={shown[0]} className="max-h-[420px] w-full overflow-hidden rounded-xl border" />
        )}
        {shown.length > 1 && (
          <div className={cn("grid gap-0.5 overflow-hidden rounded-xl border", shown.length === 3 ? "grid-cols-2 grid-rows-2" : "grid-cols-2")}>
            {shown.map((m, i) => (
              <MediaThumb key={i} media={m} cover className={cn("aspect-square w-full", shown.length === 3 && i === 0 && "row-span-2 aspect-auto h-full")} />
            ))}
          </div>
        )}
        <div className="flex items-center justify-between pr-6 pt-1 text-slate-500" aria-hidden>
          <MessageCircle className="h-4 w-4" />
          <Repeat2 className="h-4 w-4" />
          <Heart className="h-4 w-4" />
          <Share2 className="h-4 w-4" />
        </div>
      </div>
    </article>
  );
}

// ---- Threads: thread line, media as a row of rounded pictures ------------------------------------------------

export function ThreadsPreview({ text, media, account, date, limit, network }: NetworkPreviewProps) {
  const meta = networkMeta(network);
  return (
    <article className="flex gap-3 rounded-xl border bg-white p-3 shadow-sm">
      <div className="flex flex-col items-center">
        <AccountAvatar name={account.name} avatarUrl={account.avatarUrl} size={36} />
        <div className="mt-1 w-px flex-1 bg-slate-200" aria-hidden />
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex items-center gap-1.5 text-sm">
          <span className="font-semibold text-slate-900">{handleOf(account.name)}</span>
          <span className="text-slate-400">{formatFeedDate(date)}</span>
          <MoreHorizontal className="ml-auto h-4 w-4 text-slate-400" aria-hidden />
        </div>
        {text && <ExpandableText text={text} limit={limit} foldAt={meta.limits.foldAt} className="text-[15px] leading-snug text-slate-900" />}
        {media.length > 0 && (
          <div className="flex gap-1.5 overflow-hidden rounded-xl">
            {media.slice(0, 3).map((m, i) => (
              <MediaThumb key={i} playable={media.length === 1} media={m} cover className={cn("aspect-[4/5] shrink-0 overflow-hidden rounded-xl border", media.length === 1 ? "w-full" : "w-[72%]")} />
            ))}
          </div>
        )}
        <div className="flex items-center gap-4 pt-0.5 text-slate-500" aria-hidden>
          <Heart className="h-[18px] w-[18px]" />
          <MessageCircle className="h-[18px] w-[18px]" />
          <Repeat2 className="h-[18px] w-[18px]" />
          <Send className="h-[18px] w-[18px]" />
        </div>
      </div>
    </article>
  );
}

// ---- Instagram: square-ish media (4:5 … 1.91:1), carousel dots, caption «ещё» after ~125 characters ----------

export function InstagramPreview({ text, media, account, limit, network }: NetworkPreviewProps) {
  const meta = networkMeta(network);
  const [i, setI] = React.useState(0);
  const cur = media[Math.min(i, Math.max(0, media.length - 1))];
  return (
    <article className="overflow-hidden rounded-xl border bg-white shadow-sm">
      <div className="flex items-center gap-2.5 p-2.5">
        <span className="rounded-full bg-gradient-to-tr from-amber-400 via-pink-500 to-fuchsia-600 p-[2px]">
          <span className="block rounded-full bg-white p-[2px]">
            <AccountAvatar name={account.name} avatarUrl={account.avatarUrl} size={30} />
          </span>
        </span>
        <span className="flex-1 truncate text-sm font-semibold text-slate-900">{handleOf(account.name)}</span>
        <MoreHorizontal className="h-4 w-4 text-slate-500" aria-hidden />
      </div>
      <div className="relative">
        {cur ? (
          <MediaThumb playable media={cur} cover className="aspect-[4/5] w-full" />
        ) : (
          <div className="flex aspect-[4/5] w-full items-center justify-center bg-slate-100 text-xs text-slate-500">Instagram: нужно фото или видео</div>
        )}
        {media.length > 1 && (
          <>
            <span className="absolute right-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-[11px] text-white">{i + 1}/{media.length}</span>
            {i > 0 && (
              <button type="button" aria-label="Предыдущее" onClick={() => setI(i - 1)} className="absolute left-1.5 top-1/2 rounded-full bg-white/80 p-1">
                <ChevronLeft className="h-4 w-4" />
              </button>
            )}
            {i < media.length - 1 && (
              <button type="button" aria-label="Следующее" onClick={() => setI(i + 1)} className="absolute right-1.5 top-1/2 rounded-full bg-white/80 p-1">
                <ChevronRight className="h-4 w-4" />
              </button>
            )}
          </>
        )}
      </div>
      <div className="space-y-1.5 p-2.5">
        <div className="flex items-center gap-3 text-slate-900" aria-hidden>
          <Heart className="h-5 w-5" />
          <MessageCircle className="h-5 w-5" />
          <Send className="h-5 w-5" />
          {media.length > 1 && (
            <span className="mx-auto flex gap-1">
              {media.slice(0, 10).map((_, k) => (
                <span key={k} className={cn("h-1.5 w-1.5 rounded-full", k === i ? "bg-sky-500" : "bg-slate-300")} />
              ))}
            </span>
          )}
          <Bookmark className={cn("h-5 w-5", media.length > 1 ? "" : "ml-auto")} />
        </div>
        {text && (
          <p className="text-sm leading-snug text-slate-900">
            <span className="mr-1 font-semibold">{handleOf(account.name)}</span>
            <ExpandableText text={text} limit={limit} foldAt={meta.limits.foldAt ?? 125} moreLabel="ещё" className="inline" />
          </p>
        )}
      </div>
    </article>
  );
}

// ---- Facebook: header with date, text with «See more» after ~480 characters, media full width ---------------

export function FacebookPreview({ text, media, account, date, limit, network }: NetworkPreviewProps) {
  const meta = networkMeta(network);
  return (
    <article className="rounded-xl border bg-white shadow-sm">
      <div className="flex items-center gap-2.5 p-3">
        <AccountAvatar name={account.name} avatarUrl={account.avatarUrl} size={40} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-slate-900">{account.name}</div>
          <div className="text-xs text-slate-500">{formatFeedDate(date)} · 🌐</div>
        </div>
        <MoreHorizontal className="h-4 w-4 text-slate-500" aria-hidden />
      </div>
      {text && <ExpandableText text={text} limit={limit} foldAt={meta.limits.foldAt} moreLabel="Ещё" className="px-3 pb-2.5 text-[15px] leading-snug text-slate-900" />}
      {media.length === 1 && <MediaThumb playable media={media[0]} className="max-h-[520px] w-full" />}
      {media.length > 1 && (
        <div className={cn("grid gap-0.5", media.length === 2 ? "grid-cols-2" : "grid-cols-2")}>
          {media.slice(0, 4).map((m, i) => (
            <MediaThumb key={i} media={m} cover className={cn("aspect-square w-full", media.length === 3 && i === 0 && "col-span-2 aspect-[2/1]")} />
          ))}
        </div>
      )}
      <div className="flex items-center justify-around gap-1 border-t px-2 py-2 text-xs text-slate-600" aria-hidden>
        <span className="inline-flex items-center gap-1 whitespace-nowrap"><ThumbsUp className="h-4 w-4" /> Нравится</span>
        <span className="inline-flex items-center gap-1 whitespace-nowrap"><MessageCircle className="h-4 w-4" /> Коммент.</span>
        <span className="inline-flex items-center gap-1 whitespace-nowrap"><Share2 className="h-4 w-4" /> Поделиться</span>
      </div>
    </article>
  );
}

// ---- Hacker News: a text list row, no pictures at all ------------------------------------------------------

export function HackerNewsPreview({ text, title, media, account, date }: NetworkPreviewProps) {
  const shownTitle = title.trim();
  const link = text.match(/https?:\/\/[^\s)]+/)?.[0];
  const domain = link ? new URL(link).hostname.replace(/^www\./, "") : null;
  return (
    <article className="overflow-hidden rounded-xl border bg-[#f6f6ef] shadow-sm">
      <div className="bg-[#ff6600] px-3 py-1 text-xs font-bold text-black">Hacker News · new</div>
      <div className="space-y-0.5 p-3 font-[Verdana,Geneva,sans-serif]">
        <div className="flex items-start gap-1.5">
          <ArrowBigUp className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden />
          <div>
            <span className={cn("text-[13px] text-black", !shownTitle && "italic text-slate-400")}>{shownTitle || "Без заголовка"}</span>
            {domain && <span className="ml-1 text-[11px] text-slate-500">({domain})</span>}
            {shownTitle.length > 80 && <span className="ml-1 text-[11px] text-red-700">заголовок длиннее 80 знаков</span>}
          </div>
        </div>
        <div className="pl-[22px] text-[11px] text-slate-500">1 point by {handleOf(account.name)} · {formatFeedDate(date)} | hide | 0 comments</div>
        {!link && text && <p className="mt-2 whitespace-pre-wrap pl-[22px] text-[13px] text-black">{text}</p>}
      </div>
      {media.length > 0 && <p className="border-t px-3 py-1.5 text-[11px] text-red-700">Hacker News не показывает картинки и видео: они не попадут в пост.</p>}
    </article>
  );
}

// ---- dev.to: article page, cover 1000×420, title, tags, body ----------------------------------------------

export function DevtoPreview({ text, title, media, account, date, mode }: NetworkPreviewProps) {
  const [expanded, setExpanded] = React.useState(false);
  const paragraphs = splitParagraphs(text);
  const first = mode === "mobile" ? 3 : 5;
  const visible = expanded ? paragraphs : paragraphs.slice(0, first);
  const cover = media.find((m) => m.kind === "image") ?? media[0];
  const shownTitle = title.trim();
  const tags = Array.from(new Set(text.match(/(^|\s)#([\p{L}\p{N}_]+)/gu)?.map((t) => t.trim().slice(1)) ?? [])).slice(0, 4);
  return (
    <article className="overflow-hidden rounded-xl border bg-white shadow-sm">
      {cover ? (
        <MediaThumb playable media={cover} cover className="aspect-[1000/420] w-full" />
      ) : (
        <div className="flex aspect-[1000/420] w-full items-center justify-center bg-slate-100 text-xs text-slate-500">Обложка 1000×420 (необязательна)</div>
      )}
      <div className="space-y-3 p-4 sm:p-6">
        <div className="flex items-center gap-2 text-xs text-slate-600">
          <AccountAvatar name={account.name} avatarUrl={account.avatarUrl} size={32} />
          <div>
            <div className="font-bold text-slate-900">{account.name}</div>
            <div>Posted on {formatFeedDate(date)}</div>
          </div>
        </div>
        <h3 className={cn("font-extrabold leading-tight text-slate-900", mode === "mobile" ? "text-2xl" : "text-4xl", !shownTitle && "italic text-slate-400")}>
          {shownTitle || "Без заголовка"}
        </h3>
        {shownTitle.length > 128 && <p className="text-xs text-red-700">Заголовок длиннее 128 знаков.</p>}
        {tags.length > 0 && (
          <div className="flex flex-wrap gap-2 text-sm text-slate-600">
            {tags.map((t) => <span key={t}>#{t}</span>)}
          </div>
        )}
        <div className="space-y-3 text-[16px] leading-relaxed text-slate-800">
          {visible.map((p, i) => <p key={i} className="whitespace-pre-wrap break-words">{p}</p>)}
        </div>
        {paragraphs.length > first && (
          <button type="button" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)} className="text-sm font-medium text-indigo-700 hover:underline">
            {expanded ? "Свернуть" : `Читать дальше (${paragraphs.length - first} абз.)`}
          </button>
        )}
        {countChars(text) === 0 && <p className="text-xs text-slate-400">Текст статьи пуст.</p>}
      </div>
    </article>
  );
}
