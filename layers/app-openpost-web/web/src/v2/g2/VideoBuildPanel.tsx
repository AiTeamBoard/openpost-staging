/*
 * Stage 2: Explicit video build ordering from the publication editor.
 * Keeps format, frame, duration, note, text and media in the parent's shared draft,
 * sends queueVideoBuild with an idempotent requestId, shows the server-backed 15s countdown,
 * distinguishes cancelling a pending job from stopping a claimed job, preserves parameters
 * for retry, and renders a "Было / Стало" summary when completed.
 */
import * as React from "react";
import { Clapperboard, Clock, Loader2, RotateCcw, StopCircle, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { formatLabel, formatsOfNetwork, type VariantFormat } from "@/v2/formats";
import {
  errorMessage,
  fetchVideoBuild,
  mutations,
  type GMedia,
  type GPublication,
  type GRevision,
  type GVariantFull,
  type GVideoBuildMeta,
  type GVideoBuildTask,
} from "./api";
import type { DraftContent } from "./ContentEditor";
import { NativeSelect, networkOf } from "./ui";

export interface VideoBuildDraft {
  format: VariantFormat;
  frame: string;
  durationSec: string;
  separate: boolean;
  note: string;
}

const FRAME_OPTIONS = [
  { value: "9:16", label: "Вертикальный 9:16" },
  { value: "16:9", label: "Горизонтальный 16:9" },
  { value: "1:1", label: "Квадрат 1:1" },
  { value: "4:5", label: "Вертикальный 4:5" },
] as const;

const VIDEO_FORMAT_SET = new Set<VariantFormat>(["post", "short", "video", "story", "video_note"]);
const REPLACE_ALLOWED = new Set(["draft", "pending_review", "changes_requested"]);

export function fixedFrameForFormat(format: VariantFormat): string | null {
  if (format === "video_note") return "1:1";
  if (format === "short" || format === "story") return "9:16";
  return null;
}

export function defaultBuildDraft(format: VariantFormat): VideoBuildDraft {
  const fixed = fixedFrameForFormat(format);
  return {
    format,
    frame: fixed ?? (format === "video" ? "16:9" : "9:16"),
    durationSec: "",
    separate: false,
    note: "",
  };
}

export function sameBuildDraft(a: VideoBuildDraft, b: VideoBuildDraft): boolean {
  return (
    a.format === b.format &&
    a.frame === b.frame &&
    a.durationSec === b.durationSec &&
    a.separate === b.separate &&
    a.note === b.note
  );
}

function makeUuidV7Fallback(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function findRevision(pub: GPublication, variantId: string, revisionId: string): GRevision | null {
  const v = pub.variants.find((item) => item.id === variantId);
  return v?.revisions.find((r) => r.id === revisionId) ?? null;
}

function mediaSummary(ids: string[], mediaById: Record<string, GMedia>): string {
  if (!ids.length) return "без файлов";
  return ids
    .map((id) => {
      const m = mediaById[id];
      if (!m) return id.slice(0, 8);
      const sec = m.av?.durationSec ? `, ${Math.round(m.av.durationSec)} сек` : "";
      const dims = m.av?.width && m.av?.height ? `, ${m.av.width}×${m.av.height}` : "";
      return `${m.name}${dims}${sec}`;
    })
    .join("; ");
}

export function VideoBuildPanel({
  pub,
  variant,
  content,
  build,
  onBuildChange,
  onRestoreDraft,
  onOpenVariant,
  mediaById,
  disabled,
  reload,
}: {
  pub: GPublication;
  variant: GVariantFull;
  content: DraftContent;
  build: VideoBuildDraft;
  onBuildChange: (next: VideoBuildDraft) => void;
  onRestoreDraft: (content: DraftContent, build: VideoBuildDraft) => void;
  onOpenVariant: (variantId: string) => void;
  mediaById: Record<string, GMedia>;
  disabled: boolean;
  reload: () => Promise<void>;
}) {
  const network = networkOf(variant);
  const videoFormats = formatsOfNetwork(network, variant.account?.formats).filter((f) => VIDEO_FORMAT_SET.has(f));
  const fixedFrame = fixedFrameForFormat(build.format);
  const [expanded, setExpanded] = React.useState(false);
  const [status, setStatus] = React.useState<{ task: GVideoBuildTask | null; clockOffsetMs: number } | null>(null);
  const [nowMs, setNowMs] = React.useState(() => Date.now());
  const [busy, setBusy] = React.useState(false);
  const [cancelling, setCancelling] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const payloadKey = JSON.stringify([
    variant.id,
    variant.currentRevisionId,
    build.format,
    build.frame,
    build.durationSec,
    build.separate,
    build.note,
    content.title,
    content.content,
    content.mediaIds,
  ]);
  const requestRef = React.useRef<{ key: string; id: string } | null>(null);
  const getRequestId = () => {
    if (requestRef.current?.key === payloadKey) return requestRef.current.id;
    const id = makeUuidV7Fallback();
    requestRef.current = { key: payloadKey, id };
    return id;
  };

  const refresh = React.useCallback(async () => {
    try {
      const result = await fetchVideoBuild(variant.id);
      const serverMs = Date.parse(result.serverTime);
      const clockOffsetMs = Number.isFinite(serverMs) ? serverMs - Date.now() : 0;
      setStatus({ task: result.task, clockOffsetMs });
      if (result.task && (result.task.status === "pending" || result.task.status === "claimed")) {
        setExpanded(true);
      }
    } catch {
      // keep existing UI state; explicit actions still report errors
    }
  }, [variant.id]);

  React.useEffect(() => {
    void refresh();
  }, [refresh, variant.currentRevisionId, variant.openTaskId, variant.status]);

  const task = status?.task ?? null;
  const meta: GVideoBuildMeta | null = task?.payload?.videoBuild ?? null;
  const isActive = task?.status === "pending" || task?.status === "claimed";
  const serverNow = nowMs + (status?.clockOffsetMs ?? 0);
  const remainingSec =
    task?.status === "pending" ? Math.max(0, Math.ceil((Date.parse(task.runAt) - serverNow) / 1000)) : 0;

  React.useEffect(() => {
    if (!isActive) return;
    const tick = window.setInterval(() => setNowMs(Date.now()), 250);
    const poll = window.setInterval(() => void refresh(), remainingSec > 0 ? 2000 : 3000);
    return () => {
      window.clearInterval(tick);
      window.clearInterval(poll);
    };
  }, [isActive, remainingSec > 0, refresh]);

  const isForeignSeparate = !!(task && meta?.separate && task.variantId && task.variantId !== variant.id);
  const blockedByActive = isActive && !isForeignSeparate;
  const canReplace = REPLACE_ALLOWED.has(variant.status);
  const manualAccount = variant.publishMode === "human";

  const durationValue = React.useMemo(() => {
    const trimmed = build.durationSec.trim();
    if (!trimmed) return null;
    const n = Number(trimmed.replace(",", "."));
    return Number.isFinite(n) && n > 0 ? n : NaN;
  }, [build.durationSec]);

  const submit = async () => {
    if (busy || disabled || blockedByActive || manualAccount || !variant.currentRevisionId) return;
    if (Number.isNaN(durationValue)) {
      setError("Укажите положительную длительность в секундах или оставьте поле пустым.");
      return;
    }
    if (!build.separate && !canReplace) {
      setError("Заменить текущий вариант можно до утверждения или после подтверждения снятия с площадки. Выберите «Новый вариант».");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await mutations.queueVideoBuild(variant.id, {
        requestId: getRequestId(),
        expectedRevisionId: variant.currentRevisionId,
        format: build.format,
        separate: build.separate,
        frame: fixedFrame ?? build.frame,
        durationSec: durationValue,
        content: content.content,
        title: content.title.trim() ? content.title : null,
        mediaIds: content.mediaIds,
        note: build.note.trim() ? build.note.trim() : null,
      });
      await reload();
      await refresh();
      if (build.separate && created.variantId && created.variantId !== variant.id) {
        onOpenVariant(created.variantId);
      }
    } catch (e) {
      setError(errorMessage(e));
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!task || cancelling) return;
    setCancelling(true);
    setError(null);
    try {
      await mutations.cancelTask(task.id);
      requestRef.current = null;
      await reload();
      await refresh();
    } catch (e) {
      setError(errorMessage(e));
      await refresh();
    } finally {
      setCancelling(false);
    }
  };

  const retryFromTask = () => {
    if (!meta) return;
    requestRef.current = null;
    onRestoreDraft(
      {
        title: meta.draft.title ?? "",
        content: meta.draft.content ?? "",
        mediaIds: [...(meta.draft.mediaIds ?? [])],
      },
      {
        format: meta.format,
        frame: meta.frame,
        durationSec: meta.durationSec != null ? String(meta.durationSec) : "",
        separate: meta.separate,
        note: meta.draft.note ?? "",
      },
    );
    setExpanded(true);
  };

  if (videoFormats.length === 0 || manualAccount) return null;

  const sourceRev = meta ? findRevision(pub, meta.sourceVariantId, meta.sourceRevisionId) : null;
  const doneDiff = task?.status === "done" && meta && !isForeignSeparate && sourceRev && variant.currentRevision;
  const showCard = expanded || !!task;

  return (
    <section aria-label="Сборка видео" className="rounded-lg border bg-card">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <Clapperboard className="h-4 w-4 text-muted-foreground" aria-hidden />
        <span className="text-sm font-medium">Сборка видео</span>
        {isActive && task?.status === "pending" && remainingSec > 0 && (
          <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-950 dark:bg-amber-950 dark:text-amber-100">
            <Clock className="h-3 w-3" aria-hidden />
            Отправка через {remainingSec} сек
          </span>
        )}
        {isActive && task?.status === "pending" && remainingSec === 0 && (
          <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-medium text-sky-950 dark:bg-sky-950 dark:text-sky-100">
            В очереди
          </span>
        )}
        {isActive && task?.status === "claimed" && (
          <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 text-xs font-medium text-sky-950 dark:bg-sky-950 dark:text-sky-100">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
            В работе у агента
          </span>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="ml-auto h-7 text-xs"
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? "Свернуть" : task ? "Параметры сборки" : "Заказать сборку"}
        </Button>
      </div>

      {showCard && (
        <div className="space-y-3 border-t px-3 py-3 text-sm">
          {task && (
            <div
              role={task.status === "failed" ? "alert" : "status"}
              className="space-y-2 rounded-md border bg-muted/40 p-2.5 text-xs"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">
                  {task.status === "pending" && remainingSec > 0
                    ? `Отправим агенту через ${remainingSec} сек — можно отменить без потерь`
                    : task.status === "pending"
                      ? "Задание в очереди — ожидает получения агентом"
                      : task.status === "claimed"
                        ? `Агент получил задание${task.progress?.percent != null ? ` · ${Math.round(task.progress.percent)}%` : ""}`
                        : task.status === "done"
                          ? "Сборка завершена — результат на согласовании"
                          : task.status === "cancelled"
                            ? "Сборка отменена. Исходник сохранён, параметры можно повторить."
                            : `Сборка не удалась${task.lastError ? `: ${task.lastError}` : ""}`}
                </span>
                {isForeignSeparate && task.variantId && (
                  <Button type="button" size="sm" variant="outline" className="ml-auto h-7 text-xs" onClick={() => onOpenVariant(task.variantId!)}>
                    Открыть вариант
                  </Button>
                )}
              </div>
              {task.status === "claimed" && task.progress?.message && (
                <p className="text-muted-foreground">{task.progress.message}</p>
              )}
              <div className="flex flex-wrap gap-2">
                {task.status === "pending" && (
                  <Button type="button" size="sm" variant="outline" disabled={cancelling} onClick={() => void cancel()}>
                    {cancelling ? <Loader2 className="animate-spin" aria-hidden /> : <X aria-hidden />}
                    Отменить сборку
                  </Button>
                )}
                {task.status === "claimed" && (
                  <Button type="button" size="sm" variant="outline" disabled={cancelling} onClick={() => void cancel()}>
                    {cancelling ? <Loader2 className="animate-spin" aria-hidden /> : <StopCircle aria-hidden />}
                    Запросить остановку
                  </Button>
                )}
                {(task.status === "cancelled" || task.status === "failed") && meta && (
                  <Button type="button" size="sm" variant="outline" onClick={retryFromTask}>
                    <RotateCcw aria-hidden />
                    Восстановить параметры
                  </Button>
                )}
              </div>
            </div>
          )}

          {doneDiff && sourceRev && variant.currentRevision && (
            <div className="grid gap-2 rounded-md border bg-emerald-50/60 p-2.5 text-xs dark:bg-emerald-950/30 sm:grid-cols-2">
              <div className="space-y-1">
                <div className="font-semibold">Было · ревизия {sourceRev.number}</div>
                <div className="text-muted-foreground">{mediaSummary(sourceRev.mediaIds, mediaById)}</div>
                <p className="line-clamp-3 whitespace-pre-wrap">{sourceRev.content}</p>
              </div>
              <div className="space-y-1">
                <div className="font-semibold">
                  Стало · ревизия {variant.currentRevision.number} · {formatLabel(network, meta.format)} ({meta.frame})
                </div>
                <div className="text-muted-foreground">{mediaSummary(variant.currentRevision.mediaIds, mediaById)}</div>
                <p className="line-clamp-3 whitespace-pre-wrap">{variant.currentRevision.content}</p>
              </div>
            </div>
          )}

          {expanded && (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="grid gap-1">
                  <Label htmlFor={`build-format-${variant.id}`} className="text-xs">Формат сборки</Label>
                  <NativeSelect
                    id={`build-format-${variant.id}`}
                    value={build.format}
                    disabled={busy || blockedByActive}
                    onChange={(e) => {
                      const format = e.target.value as VariantFormat;
                      const fixed = fixedFrameForFormat(format);
                      onBuildChange({ ...build, format, frame: fixed ?? build.frame });
                    }}
                  >
                    {videoFormats.map((f) => (
                      <option key={f} value={f}>{formatLabel(network, f)}</option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="grid gap-1">
                  <Label htmlFor={`build-frame-${variant.id}`} className="text-xs">Кадр</Label>
                  <NativeSelect
                    id={`build-frame-${variant.id}`}
                    value={fixedFrame ?? build.frame}
                    disabled={busy || blockedByActive || fixedFrame !== null}
                    onChange={(e) => onBuildChange({ ...build, frame: e.target.value })}
                  >
                    {FRAME_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="grid gap-1">
                  <Label htmlFor={`build-duration-${variant.id}`} className="text-xs">Длительность, сек</Label>
                  <Input
                    id={`build-duration-${variant.id}`}
                    inputMode="decimal"
                    placeholder="Любая"
                    value={build.durationSec}
                    disabled={busy || blockedByActive}
                    onChange={(e) => onBuildChange({ ...build, durationSec: e.target.value })}
                  />
                </div>
              </div>

              <div role="radiogroup" aria-label="Куда сохранить результат сборки" className="flex flex-wrap gap-3 text-xs">
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="radio"
                    name={`build-mode-${variant.id}`}
                    checked={!build.separate}
                    disabled={busy || blockedByActive || !canReplace}
                    onChange={() => onBuildChange({ ...build, separate: false })}
                  />
                  Заменить текущий вариант
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5">
                  <input
                    type="radio"
                    name={`build-mode-${variant.id}`}
                    checked={build.separate}
                    disabled={busy || blockedByActive}
                    onChange={() => onBuildChange({ ...build, separate: true })}
                  />
                  Новый вариант
                </label>
              </div>

              {!canReplace && !build.separate && (
                <p className="text-xs text-amber-800 dark:text-amber-200">
                  Текущий вариант уже утверждён или стоит в очереди. Выберите «Новый вариант» или сначала отзовите утверждение и подтвердите снятие.
                </p>
              )}

              <div className="grid gap-1">
                <Label htmlFor={`build-note-${variant.id}`} className="text-xs">Пожелания к сборке</Label>
                <Textarea
                  id={`build-note-${variant.id}`}
                  rows={2}
                  value={build.note}
                  disabled={busy || blockedByActive}
                  onChange={(e) => onBuildChange({ ...build, note: e.target.value })}
                  placeholder="Например: динамичный монтаж, субтитры сверху, без пауз"
                />
              </div>

              {error && (
                <p role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</p>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || disabled || blockedByActive || (!build.separate && !canReplace)}
                  onClick={() => void submit()}
                >
                  {busy && <Loader2 className="animate-spin" aria-hidden />}
                  Сохранить и отправить на сборку
                </Button>
                <span className="text-xs text-muted-foreground">
                  Отправка агенту начнётся через 15 секунд — до этого можно отменить.
                </span>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
