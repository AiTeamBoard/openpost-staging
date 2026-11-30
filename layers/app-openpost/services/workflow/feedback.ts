import type { FeedbackItem, FeedbackReport } from "./contracts.js";

/** Comment/review checks (`check_feedback` tasks): normalizing the agent's report. */

const MAX_ITEMS = 200;
const MAX_TEXT = 4000;

function text(value: unknown, max = MAX_TEXT): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return v ? v.slice(0, max) : null;
}

function count(value: unknown): number | null {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

function item(raw: unknown): FeedbackItem | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const body = text(r.text) ?? text(r.excerpt);
  if (!body && !text(r.url)) return null;
  const rating = Number(r.rating);
  const postedAt = text(r.postedAt, 64);
  return {
    kind: text(r.kind, 32) ?? "comment",
    url: text(r.url, 2000),
    author: text(r.author, 255),
    text: body ?? "",
    rating: Number.isFinite(rating) && rating >= 1 && rating <= 5 ? rating : null,
    postedAt: postedAt && !Number.isNaN(Date.parse(postedAt)) ? new Date(postedAt).toISOString() : null,
    tone: text(r.tone, 32),
    needsReply: r.needsReply === true,
    suggestedReply: text(r.suggestedReply),
  };
}

/** Agent's task.result → FeedbackReport. Never throws: a bad report is still a report. */
export function normalizeFeedbackReport(raw: Record<string, unknown>): FeedbackReport {
  const items = (Array.isArray(raw.items) ? raw.items : []).slice(0, MAX_ITEMS).map(item).filter((x): x is FeedbackItem => x !== null);
  const needsReply = items.filter((i) => i.needsReply).length;
  const newCount = count(raw.newCount) ?? items.length;
  const summary =
    text(raw.summary, 1000) ??
    (newCount === 0 ? "Новых комментариев и отзывов нет" : `Новых: ${newCount}${needsReply ? `, ждут ответа: ${needsReply}` : ""}`);
  return { summary, newCount, needsReplyCount: count(raw.needsReplyCount) ?? needsReply, items };
}
