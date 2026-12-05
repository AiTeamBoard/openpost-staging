import { format, formatDistanceStrict } from "date-fns";
import { ru } from "date-fns/locale";

type DateLike = string | number | Date | null | undefined;

function toDate(value: DateLike): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** «01.12 10:00» */
export function formatShortDateTime(value: DateLike): string {
  const d = toDate(value);
  return d ? format(d, "dd.MM HH:mm", { locale: ru }) : "—";
}

/** «1 декабря 2026, 10:00» */
export function formatLongDateTime(value: DateLike): string {
  const d = toDate(value);
  return d ? format(d, "d MMMM yyyy, HH:mm", { locale: ru }) : "—";
}

/** «30 нояб» — the date line under feed posts. */
export function formatFeedDate(value: DateLike): string {
  const d = toDate(value);
  return d ? format(d, "d MMM в HH:mm", { locale: ru }) : "сейчас";
}

/** «30.11.2026, 19:35» */
export function formatBuildDate(value: DateLike): string {
  const d = toDate(value);
  return d ? format(d, "dd.MM.yyyy, HH:mm", { locale: ru }) : "—";
}

/** «10:09» */
export function formatTime(value: DateLike): string {
  const d = toDate(value);
  return d ? format(d, "HH:mm", { locale: ru }) : "—";
}

/**
 * «2 часа назад». Pass `now` explicitly from server props or fixtures where SSR markup must match
 * hydration; it defaults to the current time.
 */
export function formatAgo(value: DateLike, now: DateLike = new Date()): string {
  const d = toDate(value);
  const n = toDate(now) ?? new Date();
  if (!d) return "—";
  if (Math.abs(n.getTime() - d.getTime()) < 60_000) return "только что";
  const distance = formatDistanceStrict(d, n, { locale: ru });
  return d.getTime() <= n.getTime() ? `${distance} назад` : `через ${distance}`;
}

export function isPast(value: DateLike, now: DateLike = new Date()): boolean {
  const d = toDate(value);
  const n = toDate(now) ?? new Date();
  return !!d && d.getTime() < n.getTime();
}

/** Two-letter initials for avatars: «RestoApp» → «RA», «Кофе Хаус» → «КХ». */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  const w = words[0] ?? "?";
  const caps = w.match(/[A-ZА-ЯЁ]/g);
  if (caps && caps.length >= 2) return caps.slice(0, 2).join("");
  return w.slice(0, 2).toUpperCase();
}

/** Stable colour from a string (project avatars). */
export function colorFromString(value: string): string {
  let hash = 0;
  for (let i = 0; i < value.length; i++) hash = (hash * 31 + value.charCodeAt(i)) | 0;
  return `hsl(${Math.abs(hash) % 360} 55% 45%)`;
}

/** A uuid as a label: its last six characters (the start is the creation time, alike for neighbours). */
export const shortId = (id: string | number | null | undefined): string => String(id ?? "").slice(-6);
