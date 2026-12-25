/*
 * «Проверка видео» (ai-notes/VIDEO-REVIEW.md): the video of a variant with a timeline, timecoded
 * notes and text / image / audio inserts drawn over the picture. «На доработку» (ApprovalBar) hands the
 * open notes to the agent; its answers come back on the same notes.
 */
import { setUrlModels, urlId } from "@/v2/url";
import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Info,
  Link2,
  Loader2,
  Maximize,
  Minimize,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  PencilLine,
  Play,
  Repeat,
  RotateCcw,
  Volume2,
  VolumeX,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { formatAgo } from "@/v2/format";
import { downloadUrlOf, playUrlOf } from "@/v2/types";
import { formatMb } from "@/components/v2/preview/parts";
import { MAX_VIDEO_ZOOM, MIN_ZOOM, nextZoomStep } from "@/components/v2/media/context";
import {
  errorMessage,
  fetchWaveforms,
  videoNoteMutations,
  type GMedia,
  type GRevision,
  type GVariantFull,
  type GVideoNote,
  type GWaveform,
  type VideoNoteInput,
  type VideoNoteKind,
  type VideoNoteProps,
} from "../api";
import { EmptyState, NativeSelect } from "../ui";
import { DEFAULT_PROPS, KIND_META, NotesPanel, noteSummary, type NoteDraft } from "./NotesPanel";
import { Player, type Overlay } from "./Player";
import { fieldBox, fieldNote, platformChecks, VIDEO_PLATFORMS } from "./platform";
import { clamp, formatTime } from "./time";
import { Timeline, type Selection, type TimelineNote } from "./Timeline";

export interface VideoReviewProps {
  variant: GVariantFull;
  projectId: string;
  network: string;
  userNames: Record<string, string>;
  workerNames: Record<string, string>;
  /** `?t=` from the link. */
  initialTime?: number | null;
  /** Refetch the publication after a change. */
  reload: () => Promise<void>;
  /** Tabs (Предпросмотр | Видео | …) shown in the header. */
  header?: React.ReactNode;
  /** Inside the approval queue: smaller player, terser controls, so the decision bar stays in view. */
  compact?: boolean;
  /** Looking, not editing (approval, preview): no edits panel, no span selection, no notes. The editor is the other screen. */
  readOnly?: boolean;
  /** Open this video (its revision) — the «Правки» button on a preview. */
  focusMediaId?: string | null;
  /** «Отправить правки агенту» (= На доработку with the open edits); absent → the button is hidden. */
  onSendEdits?: (comment: string, allPlatforms?: boolean) => Promise<void>;
  /** Why the edits can't be sent now (variant not waiting for review). */
  sendDisabledReason?: string | null;
  /** Return to the post editing view (shown in fullscreen sidebar when unpublished). */
  onOpenEditor?: () => void;
}

/** Statuses where the human still reviews the content (notes can be placed). */
const REVIEWABLE = new Set(["draft", "generating", "pending_review", "changes_requested", "approved"]);
const RATES = [0.25, 0.5, 1, 1.5, 2];

const videosOf = (r: GRevision | null | undefined) => (r ? r.media.filter((m) => m.kind === "video") : []);

/** Does the variant have a video in any revision? (decides whether the «Видео» tab exists). */
export function hasVideo(v: GVariantFull): boolean {
  return v.revisions.some((r) => videosOf(r).length > 0) || v.media.some((m) => m.kind === "video");
}

export function VideoReview({
  variant,
  projectId,
  network,
  userNames,
  workerNames,
  initialTime,
  reload,
  header,
  compact = false,
  readOnly = false,
  focusMediaId,
  onSendEdits,
  sendDisabledReason,
  onOpenEditor,
}: VideoReviewProps) {
  const revisions = React.useMemo(() => variant.revisions.filter((r) => videosOf(r).length > 0), [variant.revisions]);
  const currentId = variant.currentRevisionId;
  const [viewRevId, setViewRevId] = React.useState<string | null>(() => {
    const linked = urlId("revision");
    if (revisions.some((r) => r.id === linked)) return linked;
    return revisions.some((r) => r.id === currentId) ? currentId : (revisions.at(-1)?.id ?? null);
  });
  const [compareRevId, setCompareRevId] = React.useState<string | null>(null);
  const [videoIdx, setVideoIdx] = React.useState(0);

  // A new revision arrived while looking at the latest one → follow it.
  const lastCurrent = React.useRef(currentId);
  React.useEffect(() => {
    if (currentId !== lastCurrent.current) {
      if (viewRevId === lastCurrent.current && revisions.some((r) => r.id === currentId)) setViewRevId(currentId);
      lastCurrent.current = currentId;
    }
  }, [currentId, viewRevId, revisions]);

  // «Правки» on a preview: show that video (the current revision first).
  React.useEffect(() => {
    if (focusMediaId == null) return;
    const ordered = [...revisions].sort((a, b) => (a.id === currentId ? -1 : b.id === currentId ? 1 : b.number - a.number));
    for (const r of ordered) {
      const i = videosOf(r).findIndex((m) => m.id === focusMediaId);
      if (i >= 0) {
        setViewRevId(r.id);
        setVideoIdx(i);
        return;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when a new video is asked for
  }, [focusMediaId]);

  const viewRev = revisions.find((r) => r.id === viewRevId) ?? revisions.at(-1) ?? null;
  const videos = videosOf(viewRev);
  const video: GMedia | null = videos[videoIdx] ?? videos[0] ?? null;
  const compareRev = compareRevId != null ? (revisions.find((r) => r.id === compareRevId) ?? null) : null;
  const compareVideo = videosOf(compareRev)[0] ?? null;

  const videoRef = React.useRef<HTMLVideoElement>(null);
  const compareRef = React.useRef<HTMLVideoElement>(null);
  const [time, setTime] = React.useState(0);
  const timeRef = React.useRef(0);
  const [elementDuration, setElementDuration] = React.useState(0);
  const [playing, setPlaying] = React.useState(false);
  const [rate, setRate] = React.useState(1);
  const [muted, setMuted] = React.useState(false);
  const [loop, setLoop] = React.useState(false);
  const [showZones, setShowZones] = React.useState(false);
  // The platform's crop of the frame (Telegram's feed): shown dimmed by default, «Как в ленте» cuts the player to it.
  const [showField, setShowField] = React.useState(true);
  const [feed, setFeed] = React.useState(false);
  React.useEffect(() => {
    if (new URLSearchParams(window.location.search).get("feed") === "1") setFeed(true);
  }, []);
  const [showInserts, setShowInserts] = React.useState(true);
  const [selection, setSelection] = React.useState<Selection | null>(null);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [draft, setDraft] = React.useState<NoteDraft | null>(null);
  const [dragProps, setDragProps] = React.useState<Record<string, VideoNoteProps>>({});
  const [waveforms, setWaveforms] = React.useState<Record<string, GWaveform>>({});
  const [panelWidth, setPanelWidth] = usePanelWidth(compact ? 320 : 380);
  // lg and up: fixed width; below, the panel stacks above the player at full width.
  const panelStyle = { "--panel-w": `${panelWidth}px` } as React.CSSProperties;

  const av = video?.av ?? null;
  const duration = av?.durationSec || elementDuration || 0;
  const fps = av?.fps || 30;
  const platform = VIDEO_PLATFORMS[network];
  const fieldRule = variant.account?.safeFields?.find((f) => f.format === variant.format) ?? null;
  const field = fieldRule ? fieldBox(fieldRule.shape, av?.width ?? 1080, av?.height ?? 1920) : null;
  const canEdit = !readOnly && !!viewRev && viewRev.id === currentId && REVIEWABLE.has(variant.status);
  const readOnlyReason = !viewRev
    ? null
    : viewRev.id !== currentId
      ? `Вы смотрите версию ${viewRev.number}. Правки ставятся на текущую версию.`
      : !REVIEWABLE.has(variant.status)
        ? "Вариант уже не на согласовании: правки только для чтения."
        : null;

  // Waves are bulky: fetched apart, again when a revision is added.
  React.useEffect(() => {
    let off = false;
    fetchWaveforms(variant.id)
      .then((w) => !off && setWaveforms(w))
      .catch(() => undefined);
    return () => {
      off = true;
    };
  }, [variant.id, variant.revisions.length, revisions.map((r) => r.media.map((m) => m.av?.status).join()).join()]);

  // ---- playback ------------------------------------------------------------------------------

  const seek = React.useCallback((t: number) => {
    const v = videoRef.current;
    const d = v?.duration && Number.isFinite(v.duration) ? v.duration : Infinity;
    const next = clamp(t, 0, d);
    if (v) v.currentTime = next;
    timeRef.current = next;
    setTime(next);
  }, []);

  const togglePlay = React.useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => undefined);
    else v.pause();
  }, []);

  const pause = () => videoRef.current?.pause();

  React.useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    let raf = 0;
    const tick = () => {
      timeRef.current = v.currentTime;
      setTime(v.currentTime);
      raf = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      setPlaying(true);
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    };
    const onPause = () => {
      setPlaying(false);
      cancelAnimationFrame(raf);
      timeRef.current = v.currentTime;
      setTime(v.currentTime);
    };
    const onSeeked = () => {
      timeRef.current = v.currentTime;
      setTime(v.currentTime);
    };
    const onMeta = () => setElementDuration(Number.isFinite(v.duration) ? v.duration : 0);
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    v.addEventListener("ended", onPause);
    v.addEventListener("seeked", onSeeked);
    v.addEventListener("loadedmetadata", onMeta);
    return () => {
      cancelAnimationFrame(raf);
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
      v.removeEventListener("ended", onPause);
      v.removeEventListener("seeked", onSeeked);
      v.removeEventListener("loadedmetadata", onMeta);
    };
  }, [video?.id]);

  // Start at `?t=` once.
  const startedAt = React.useRef(false);
  React.useEffect(() => {
    const v = videoRef.current;
    if (!v || startedAt.current || initialTime == null) return;
    const go = () => {
      startedAt.current = true;
      seek(initialTime);
    };
    if (v.readyState >= 1) go();
    else v.addEventListener("loadedmetadata", go, { once: true });
  }, [video?.id, initialTime, seek]);

  React.useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = rate;
    if (compareRef.current) compareRef.current.playbackRate = rate;
  }, [rate, video?.id, compareVideo?.id]);
  React.useEffect(() => {
    if (videoRef.current) videoRef.current.muted = muted;
  }, [muted, video?.id]);

  // Loop the selected range.
  React.useEffect(() => {
    if (loop && selection && playing && time >= selection.end) seek(selection.start);
  }, [loop, selection, playing, time, seek]);

  // The compare video follows the main one.
  React.useEffect(() => {
    const c = compareRef.current;
    if (!c) return;
    if (Math.abs(c.currentTime - time) > (playing ? 0.25 : 0.03)) c.currentTime = Math.min(time, c.duration || time);
    if (playing && c.paused) void c.play().catch(() => undefined);
    if (!playing && !c.paused) c.pause();
  }, [time, playing, compareVideo?.id]);

  // ---- full screen & zoom --------------------------------------------------------------------

  // The whole review row (player + right edits panel when unpublished) goes full screen.
  const stageRef = React.useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = React.useState(false);
  const [showFsNotes, setShowFsNotes] = React.useState(true);
  const [videoZoom, setVideoZoom] = React.useState(1);
  const [videoPan, setVideoPan] = React.useState({ x: 0, y: 0 });
  const videoPanRef = React.useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);
  const isUnpublished = variant.status !== "published";
  const fsNotesVisible = fullscreen && !readOnly && isUnpublished && showFsNotes;

  React.useEffect(() => {
    setVideoZoom(1);
    setVideoPan({ x: 0, y: 0 });
  }, [video?.id, fullscreen]);

  const stepVideoZoom = React.useCallback((dir: 1 | -1) => {
    setVideoZoom((cur) => {
      const next = nextZoomStep(cur, dir, MAX_VIDEO_ZOOM);
      if (next <= MIN_ZOOM) setVideoPan({ x: 0, y: 0 });
      return next;
    });
  }, []);

  const resetVideoZoom = React.useCallback(() => {
    setVideoZoom(1);
    setVideoPan({ x: 0, y: 0 });
  }, []);

  React.useEffect(() => {
    const onChange = () => setFullscreen(!!stageRef.current && document.fullscreenElement === stageRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = React.useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    } else if (stageRef.current?.requestFullscreen) {
      void stageRef.current.requestFullscreen().catch(() => toast.error("Не удалось открыть на весь экран"));
    } else {
      // iPhone Safari: only the video itself can go full screen.
      (videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null)?.webkitEnterFullscreen?.();
    }
  }, []);

  // ---- notes on screen ----------------------------------------------------------------------

  // Marks on pictures live on the «Картинки» tab.
  const notes = React.useMemo(() => (variant.videoNotes ?? []).filter((n) => n.mediaKind !== "image"), [variant.videoNotes]);
  /** Where a note is in the viewed revision (the agent may have moved it). */
  const timeOf = React.useCallback(
    (n: GVideoNote) =>
      n.resolvedRevisionId === viewRev?.id && n.newStartSec != null
        ? { start: n.newStartSec, end: n.newEndSec }
        : { start: n.startSec, end: n.endSec },
    [viewRev?.id],
  );
  /** Faded: the edit is about another video (an older cut), not the one on screen. */
  const ghostOf = (n: GVideoNote) => !!viewRev && n.mediaId !== video?.id && n.resolvedRevisionId !== viewRev.id;
  const audioEnd = (start: number, end: number | null, asset: GMedia | null) => end ?? (asset?.av?.durationSec ? start + asset.av.durationSec : start + 5);

  const timelineNotes: TimelineNote[] = React.useMemo(() => {
    const list: TimelineNote[] = notes
      .filter((n) => n.id !== draft?.id)
      .map((n) => {
        const t = timeOf(n);
        return {
          key: String(n.id),
          kind: n.kind,
          start: t.start,
          end: n.kind === "audio" ? audioEnd(t.start, t.end, n.asset) : t.end,
          status: n.status,
          label: noteSummary(n),
          selected: n.id === selectedId,
          editable: canEdit && n.status === "open" && !ghostOf(n),
          ghost: ghostOf(n),
        };
      });
    if (draft) {
      list.push({
        key: "draft",
        kind: draft.kind,
        start: draft.startSec,
        end: draft.kind === "audio" ? audioEnd(draft.startSec, draft.endSec, draft.asset) : draft.endSec,
        status: "draft",
        label: draft.text || "новая правка",
        selected: true,
        editable: true,
        ghost: false,
      });
    }
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, draft, selectedId, canEdit, timeOf]);

  const activeAt = (start: number, end: number | null, t: number) => t >= start - 0.001 && t <= (end ?? start + 1);

  const overlays: Overlay[] = [];
  if (showInserts) {
    for (const n of notes) {
      if (n.id === draft?.id || (n.kind !== "text" && n.kind !== "image" && n.kind !== "comment" && n.kind !== "chunk")) continue;
      const tt = timeOf(n);
      if (!activeAt(tt.start, tt.end, time)) continue;
      // Answered inserts are in the new video already: only the selected one is drawn (to compare).
      if (n.status !== "open" && n.id !== selectedId) continue;
      overlays.push({
        key: String(n.id),
        kind: n.kind,
        text: n.text,
        imageUrl: n.asset?.url ?? null,
        props: dragProps[n.id] ?? n.props,
        selected: n.id === selectedId,
        editable: canEdit && n.status === "open" && !ghostOf(n),
        ghost: ghostOf(n) || n.status !== "open",
      });
    }
  }
  if (draft && draft.kind !== "audio" && activeAt(draft.startSec, draft.endSec, time)) {
    overlays.push({ key: "draft", kind: draft.kind, text: draft.text, imageUrl: draft.asset?.url ?? null, props: draft.props, selected: true, editable: true, ghost: false });
  }

  // Audio inserts play along with the video.
  const audioItems = React.useMemo(() => {
    if (!showInserts) return [];
    const items = notes
      .filter((n) => n.kind === "audio" && n.asset && n.id !== draft?.id && (n.status === "open" || n.id === selectedId) && !ghostOf(n))
      .map((n) => ({ key: String(n.id), url: n.asset!.url, start: timeOf(n).start, end: timeOf(n).end, props: n.props }));
    if (draft?.kind === "audio" && draft.asset) items.push({ key: "draft", url: draft.asset.url, start: draft.startSec, end: draft.endSec, props: draft.props });
    return items;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, draft, selectedId, showInserts, timeOf]);
  useInsertAudio(videoRef, audioItems, playing, time, muted);

  // ---- actions ------------------------------------------------------------------------------

  const guard = async (fn: () => Promise<unknown>, success?: string) => {
    try {
      await fn();
    } catch (e) {
      const msg = errorMessage(e);
      toast.error(msg);
      throw new Error(msg);
    }
    await reload();
    if (success) toast.success(success);
  };

  const startNote = React.useCallback(
    (kind: VideoNoteKind) => {
      if (!canEdit || !video) return;
      videoRef.current?.pause();
      const t = timeRef.current;
      const d = duration || t + 3;
      const start = selection ? selection.start : Math.round(t * 10) / 10;
      const end = selection ? selection.end : kind === "text" || kind === "image" ? Math.min(d, Math.round((t + 3) * 10) / 10) : null;
      setDraft({ id: null, kind, startSec: start, endSec: end, text: "", assetMediaId: null, asset: null, props: DEFAULT_PROPS[kind], shared: false });
      setSelectedId(null);
    },
    [canEdit, video, selection, duration],
  );

  const saveDraft = async () => {
    if (!draft) return;
    const input: VideoNoteInput = {
      startSec: draft.startSec,
      endSec: draft.endSec,
      text: draft.text.trim() || null,
      assetMediaId: draft.assetMediaId,
      props: draft.props,
      shared: draft.shared,
    };
    let savedId = draft.id;
    await guard(async () => {
      if (draft.id == null) savedId = (await videoNoteMutations.add(variant.id, { ...input, kind: draft.kind, mediaId: video?.id ?? null })).id;
      else await videoNoteMutations.update(draft.id, input);
    }, draft.id == null ? "Правка сохранена" : "Правка изменена");
    setDraft(null);
    setSelection(null);
    if (savedId) setSelectedId(savedId);
  };

  const pickNote = React.useCallback(
    (n: GVideoNote) => {
      setSelectedId(n.id);
      seek(timeOf(n).start);
      videoRef.current?.pause();
    },
    [seek, timeOf],
  );

  const editNote = React.useCallback(
    (n: GVideoNote) => {
      setDraft({ id: n.id, kind: n.kind, startSec: n.startSec, endSec: n.endSec, text: n.text ?? "", assetMediaId: n.assetMediaId, asset: n.asset, props: n.props, shared: n.shared });
      setSelectedId(n.id);
      seek(n.startSec);
      videoRef.current?.pause();
    },
    [seek],
  );

  const onOverlayMove = (key: string, props: VideoNoteProps) => {
    if (key === "draft") setDraft((d) => (d ? { ...d, props } : d));
    else setDragProps((m) => ({ ...m, [key]: props }));
  };
  const onOverlayCommit = (key: string, props: VideoNoteProps) => {
    if (key === "draft") return;
    const id = key;
    void guard(() => videoNoteMutations.update(id, { props }))
      .catch(() => undefined)
      .finally(() => setDragProps((m) => {
        const { [id]: _drop, ...rest } = m;
        return rest;
      }));
  };
  const onNoteTime = (key: string, start: number, end: number | null) => {
    if (key === "draft") {
      setDraft((d) => (d ? { ...d, startSec: start, endSec: d.kind === "audio" ? d.endSec : end } : d));
      return;
    }
    const n = notes.find((x) => String(x.id) === key);
    if (!n) return;
    void guard(() => videoNoteMutations.update(n.id, n.kind === "audio" ? { startSec: start } : { startSec: start, endSec: end })).catch(() => undefined);
  };

  // `?note=` opens that edit once the video is ready; afterwards the address follows the selection.
  const [noteRestored, setNoteRestored] = React.useState(() => urlId("note") === null);
  React.useEffect(() => {
    if (noteRestored || !video) return;
    const note = notes.find((n) => n.id === urlId("note"));
    const el = videoRef.current;
    const go = () => {
      if (note) pickNote(note);
      setNoteRestored(true);
    };
    if (!note || !el || el.readyState >= 1) go();
    else el.addEventListener("loadedmetadata", go, { once: true });
    return () => el?.removeEventListener("loadedmetadata", go);
  }, [noteRestored, video?.id, notes, pickNote]);
  React.useEffect(() => {
    if (noteRestored) setUrlModels({ note: selectedId, revision: viewRevId ?? currentId });
  }, [noteRestored, selectedId, viewRevId, currentId]);

  const panelHandlers = {
    onDelete: (n: GVideoNote) => guard(() => videoNoteMutations.remove(n.id), "Правка удалена"),
    onReopen: (n: GVideoNote, c: string) => guard(() => videoNoteMutations.reopen(n.id, c || null), "Правка переоткрыта"),
    onResolve: (n: GVideoNote, status: "done" | "declined", reply: string) => guard(() => videoNoteMutations.resolve(n.id, status, reply || null), "Правка закрыта"),
    onReply: (n: GVideoNote, text: string) => guard(() => videoNoteMutations.reply(n.id, text)),
  };

  // ---- hotkeys -----------------------------------------------------------------------------

  const keyState = { fullscreen, fsNotesVisible, toggleFullscreen, togglePlay, seek, startNote, selection, duration, fps, notes, timeOf, pickNote, draft, stepVideoZoom, resetVideoZoom };
  const keyRef = React.useRef(keyState);
  keyRef.current = keyState;
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      // The full-screen seek slider keeps the player's hotkeys.
      const slider = t instanceof HTMLInputElement && t.type === "range";
      if (t && !slider && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      if (document.querySelector("[role=dialog]")) return;
      const k = keyRef.current;
      const now = timeRef.current;
      const v = videoRef.current;
      const handled = (() => {
        // In full screen, allow M / T only when the right edits panel is open.
        if (k.fullscreen && !k.fsNotesVisible && (e.code === "KeyM" || e.code === "KeyT")) return false;
        if (e.key === "+" || e.key === "=") {
          k.stepVideoZoom(1);
          return true;
        }
        if (e.key === "-" || e.key === "_") {
          k.stepVideoZoom(-1);
          return true;
        }
        if (e.key === "0") {
          k.resetVideoZoom();
          return true;
        }
        switch (e.code) {
          case "KeyF":
            k.toggleFullscreen();
            return true;
          case "Space":
            k.togglePlay();
            return true;
          case "KeyK":
            v?.pause();
            return true;
          case "KeyJ":
            k.seek(now - 5);
            return true;
          case "KeyL":
            k.seek(now + 5);
            return true;
          case "ArrowLeft":
          case "ArrowRight": {
            v?.pause();
            const dir = e.code === "ArrowLeft" ? -1 : 1;
            k.seek(now + dir * (e.shiftKey ? 1 : 1 / k.fps));
            return true;
          }
          case "KeyI":
            setSelection((s) => ({ start: now, end: s && s.end > now ? s.end : Math.min(k.duration || now + 2, now + 2) }));
            return true;
          case "KeyO":
            setSelection((s) => ({ start: s && s.start < now ? s.start : Math.max(0, now - 2), end: now }));
            return true;
          case "KeyM":
            k.startNote("comment");
            return true;
          case "KeyT":
            k.startNote("text");
            return true;
          case "BracketLeft":
          case "BracketRight": {
            const sorted = [...k.notes].sort((a, b) => k.timeOf(a).start - k.timeOf(b).start);
            const next =
              e.code === "BracketRight"
                ? sorted.find((n) => k.timeOf(n).start > now + 0.05)
                : [...sorted].reverse().find((n) => k.timeOf(n).start < now - 0.05);
            if (next) k.pickNote(next);
            return true;
          }
          case "Escape":
            if (k.draft) setDraft(null);
            else setSelection(null);
            return true;
          default:
            return false;
        }
      })();
      if (handled) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---- render ------------------------------------------------------------------------------

  if (!viewRev || !video) {
    return (
      <div className="space-y-3 p-4">
        {header}
        <EmptyState title="В варианте нет видео">Когда агент загрузит ролик, здесь появится проверка с таймлайном и правками.</EmptyState>
      </div>
    );
  }

  const checks = platformChecks(network, duration || null, av?.width ?? null, av?.height ?? null);
  const author = (r: GRevision) =>
    r.authorType === "agent" ? (r.authorWorkerId != null && workerNames[r.authorWorkerId]) || "агент" : (r.authorUserId != null && userNames[r.authorUserId]) || "человек";
  const revLabel = (r: GRevision) => `v${r.number} · ${author(r)} · ${formatAgo(r.createdAt, new Date())}${r.id === currentId ? " (текущая)" : ""}`;

  const copyLink = () => {
    const url = new URL(window.location.href);
    url.searchParams.set("variant", String(variant.id));
    url.searchParams.set("video", "1");
    url.searchParams.set("t", time.toFixed(1));
    if (feed) url.searchParams.set("feed", "1");
    else url.searchParams.delete("feed");
    void navigator.clipboard?.writeText(url.toString()).then(
      () => toast.success(`Ссылка на ${formatTime(time)} скопирована`),
      () => toast.error("Не удалось скопировать"),
    );
  };

  return (
    <div className="flex flex-1 flex-col gap-3 bg-muted/30 p-3">
      {/* header: tabs, version, compare */}
      <div className="flex flex-wrap items-center gap-2">
        {header}
        <label className="ml-2 flex items-center gap-1.5 text-xs">
          Версия
          <NativeSelect className="h-8 text-xs" value={viewRev.id} onChange={(e) => { setViewRevId(e.target.value); setVideoIdx(0); setDraft(null); }}>
            {[...revisions].reverse().map((r) => (
              <option key={r.id} value={r.id}>
                {revLabel(r)}
              </option>
            ))}
          </NativeSelect>
        </label>
        {revisions.length > 1 && (
          <label className="flex items-center gap-1.5 text-xs">
            сравнить с
            <NativeSelect className="h-8 text-xs" value={compareRevId ?? ""} onChange={(e) => setCompareRevId(e.target.value ? e.target.value : null)}>
              <option value="">—</option>
              {[...revisions].reverse().filter((r) => r.id !== viewRev.id).map((r) => (
                <option key={r.id} value={r.id}>
                  v{r.number}
                </option>
              ))}
            </NativeSelect>
          </label>
        )}
        {videos.length > 1 && (
          <label className="flex items-center gap-1.5 text-xs">
            Ролик
            <NativeSelect className="h-8 text-xs" value={videoIdx} onChange={(e) => setVideoIdx(Number(e.target.value))}>
              {videos.map((m, i) => (
                <option key={m.id} value={i}>
                  {i + 1}. {m.name}
                </option>
              ))}
            </NativeSelect>
          </label>
        )}
        <a
          href={downloadUrlOf(video)}
          download={video.name}
          className="inline-flex h-8 items-center gap-1.5 rounded-md border bg-card px-2.5 text-xs font-medium hover:bg-accent"
          title={`${video.name}${av?.width ? ` · ${av.width}×${av.height}` : ""}`}
        >
          <Download className="h-3.5 w-3.5" aria-hidden />
          Скачать оригинал · {formatMb(video.size)}
        </a>
        {viewRev.note && (
          <span className="max-w-full truncate rounded bg-card px-2 py-1 text-xs text-muted-foreground" title={viewRev.note}>
            {author(viewRev)}: {viewRev.note}
          </span>
        )}
      </div>

      <div ref={stageRef} className={cn("flex min-h-0 flex-col gap-3 lg:flex-row lg:gap-0", fullscreen && "h-screen bg-black p-2 lg:gap-2")}>
        {/* edits: left in normal view; right sidebar in fullscreen when post is not published */}
        {!readOnly && (
          <div
            className={cn(
              "min-w-0",
              fullscreen
                ? isUnpublished && showFsNotes
                  ? "order-2 flex h-full w-full shrink-0 flex-col gap-2 lg:w-[380px]"
                  : "hidden"
                : "lg:w-[var(--panel-w)] lg:shrink-0",
            )}
            style={fullscreen ? undefined : panelStyle}
          >
            {fullscreen && onOpenEditor && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 shrink-0 text-xs"
                onClick={() => {
                  if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
                  onOpenEditor();
                }}
              >
                <PencilLine className="h-3.5 w-3.5" aria-hidden />
                Перейти в редактор
              </Button>
            )}
            <div className={cn("min-h-0 flex-1", !fullscreen && "h-full")}>
              <NotesPanel
                notes={notes}
                projectId={projectId}
                selectedId={selectedId}
                viewedRevisionId={viewRev.id}
                canEdit={canEdit}
                readOnlyReason={readOnlyReason}
                draft={draft}
                setDraft={setDraft}
                onSaveDraft={saveDraft}
                getTime={() => timeRef.current}
                duration={duration}
                onPick={pickNote}
                onEdit={editNote}
                onNew={startNote}
                userNames={userNames}
                workerNames={workerNames}
                onSendEdits={onSendEdits}
                sendDisabledReason={sendDisabledReason}
                thisPlatform={variant.account?.name ?? "этой площадки"}
                peers={variant.videoPeers ?? []}
                {...panelHandlers}
              />
            </div>
          </div>
        )}
        {!readOnly && !fullscreen && <PanelResizer width={panelWidth} onChange={setPanelWidth} />}

        {/* player column */}
        <div className={cn("flex min-w-0 flex-1 flex-col gap-2", fullscreen && "order-1 min-h-0")}>
          <div
            className={cn(
              "grid gap-2 overflow-hidden rounded-lg",
              compareVideo && "grid-cols-2",
              fullscreen && "min-h-0 flex-1 grid-rows-1",
              videoZoom > 1 && "cursor-grab active:cursor-grabbing",
            )}
            onWheel={(e) => {
              if (!fullscreen && !e.ctrlKey && videoZoom <= 1) return;
              e.preventDefault();
              stepVideoZoom(e.deltaY < 0 ? 1 : -1);
            }}
            onPointerDown={(e) => {
              if (videoZoom <= 1 || e.button !== 0 || draft?.kind === "comment") return;
              if ((e.target as HTMLElement).closest("button")) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              videoPanRef.current = { x: e.clientX, y: e.clientY, ox: videoPan.x, oy: videoPan.y };
            }}
            onPointerMove={(e) => {
              const p = videoPanRef.current;
              if (!p) return;
              setVideoPan({ x: p.ox + (e.clientX - p.x), y: p.oy + (e.clientY - p.y) });
            }}
            onPointerUp={() => {
              videoPanRef.current = null;
            }}
            onPointerCancel={() => {
              videoPanRef.current = null;
            }}
          >
            {compareVideo && compareRev && (
              <figure
                className={cn("min-w-0", fullscreen && "flex min-h-0 flex-col")}
                style={videoZoom > 1 ? { transform: `translate3d(${videoPan.x}px, ${videoPan.y}px, 0) scale(${videoZoom})`, transformOrigin: "center center" } : undefined}
              >
                <figcaption className="mb-1 text-center text-xs text-muted-foreground">v{compareRev.number} · было</figcaption>
                <Player
                  src={playUrlOf(compareVideo)}
                  poster={compareVideo.previewUrl}
                  width={compareVideo.av?.width ?? null}
                  height={compareVideo.av?.height ?? null}
                  videoRef={compareRef}
                  overlays={[]}
                  zones={platform?.zones ?? []}
                  showZones={showZones}
                  field={field}
                  showField={showField}
                  feed={feed}
                  onSelect={() => undefined}
                  onMove={() => undefined}
                  onCommit={() => undefined}
                  maxHeightRatio={compact ? 0.3 : 0.4}
                  fill={fullscreen}
                />
              </figure>
            )}
            <figure
              className={cn("min-w-0", fullscreen && "flex min-h-0 flex-col")}
              style={videoZoom > 1 ? { transform: `translate3d(${videoPan.x}px, ${videoPan.y}px, 0) scale(${videoZoom})`, transformOrigin: "center center" } : undefined}
            >
              {compareVideo && <figcaption className="mb-1 text-center text-xs text-muted-foreground">v{viewRev.number} · стало</figcaption>}
              <Player
                key={video.id}
                src={playUrlOf(video)}
                poster={video.previewUrl}
                width={av?.width ?? null}
                height={av?.height ?? null}
                videoRef={videoRef}
                overlays={overlays}
                zones={platform?.zones ?? []}
                showZones={showZones}
                field={field}
                showField={showField}
                feed={feed}
                onSelect={(key) => key !== "draft" && setSelectedId(key)}
                onMove={onOverlayMove}
                onCommit={onOverlayCommit}
                onPictureArea={draft?.kind === "comment" ? (props) => setDraft((d) => d ? { ...d, props: { ...d.props, ...props } } : d) : undefined}
                onPictureClick={(x, y) => {
                  if (draft?.kind === "comment") setDraft({ ...draft, props: { x: Math.round(x), y: Math.round(y) } });
                  else if (draft?.kind === "chunk") setDraft({ ...draft, props: { chunkId: draft.props.chunkId, x: Math.round(x), y: Math.round(y) } });
                  else togglePlay();
                }}
                maxHeightRatio={compact ? (compareVideo ? 0.3 : 0.36) : compareVideo ? 0.4 : 0.45}
                fill={fullscreen}
              >
                {!playing && time === 0 && !draft && (
                  <button
                    type="button"
                    aria-label="Воспроизвести"
                    onClick={togglePlay}
                    className="absolute left-1/2 top-1/2 flex h-14 w-14 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/50 text-white"
                  >
                    <Play className="h-7 w-7" />
                  </button>
                )}
              </Player>
            </figure>
          </div>

          {fullscreen && (
            <input
              type="range"
              aria-label="Позиция в ролике"
              className="w-full accent-sky-500"
              min={0}
              max={duration || 0}
              step={0.01}
              value={Math.min(time, duration || 0)}
              onChange={(e) => seek(Number(e.target.value))}
            />
          )}

          {/* transport */}
          <div className="flex flex-wrap items-center gap-1.5 rounded-lg border bg-card px-2 py-1.5">
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label="Кадр назад" title="Кадр назад (←)" onClick={() => { pause(); seek(time - 1 / fps); }}>
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <Button type="button" size="icon" className="h-8 w-8" aria-label={playing ? "Пауза" : "Воспроизвести"} title="Пробел" onClick={togglePlay}>
              {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            </Button>
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label="Кадр вперёд" title="Кадр вперёд (→)" onClick={() => { pause(); seek(time + 1 / fps); }}>
              <ChevronRight className="h-4 w-4" />
            </Button>
            <span className="px-1 font-mono text-sm tabular-nums">
              {formatTime(time)} <span className="text-muted-foreground">/ {formatTime(duration)}</span>
            </span>
            <NativeSelect aria-label="Скорость" className="h-8 text-xs" value={rate} onChange={(e) => setRate(Number(e.target.value))}>
              {RATES.map((r) => (
                <option key={r} value={r}>
                  {r}×
                </option>
              ))}
            </NativeSelect>
            <Button type="button" variant="ghost" size="icon" className="h-8 w-8" aria-label={muted ? "Включить звук" : "Выключить звук"} onClick={() => setMuted((m) => !m)}>
              {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </Button>
            <Button
              type="button"
              variant={loop ? "secondary" : "ghost"}
              size="sm"
              className="h-8 text-xs"
              disabled={!selection}
              aria-pressed={loop}
              title="Повторять выделенный отрезок"
              onClick={() => setLoop((l) => !l)}
            >
              <Repeat className="h-3.5 w-3.5" />
              {!compact && "Повтор"}
            </Button>
            <label className="ml-1 flex items-center gap-1.5 text-xs">
              <Checkbox checked={showInserts} onCheckedChange={(v) => setShowInserts(v === true)} />
              Вставки
            </label>
            {platform?.zones.length ? (
              <label className="flex items-center gap-1.5 text-xs">
                <Checkbox checked={showZones} onCheckedChange={(v) => setShowZones(v === true)} />
                {compact ? "Зоны" : `Зоны ${platform.label}`}
              </label>
            ) : null}
            {field && (
              <>
                <label className={cn("flex items-center gap-1.5 text-xs", feed && "opacity-50")}>
                  <Checkbox checked={showField} disabled={feed} onCheckedChange={(v) => setShowField(v === true)} />
                  {compact ? "Поле" : field.shape === "circle" ? "Круг кружка" : `Поле ${platform?.label ?? ""}`.trim()}
                </label>
                <Button
                  type="button"
                  variant={feed ? "secondary" : "ghost"}
                  size="sm"
                  className="h-8 text-xs"
                  aria-pressed={feed}
                  title="Показать ориентировочное кадрирование для ленты"
                  onClick={() => setFeed((f) => !f)}
                >
                  Как в ленте
                </Button>
              </>
            )}
            <div className="ml-auto flex items-center gap-0.5 rounded-md border bg-muted/40 p-0.5">
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7" disabled={videoZoom <= MIN_ZOOM} aria-label="Уменьшить" title="Уменьшить (-)" onClick={() => stepVideoZoom(-1)}>
                <ZoomOut className="h-3.5 w-3.5" />
              </Button>
              <button
                type="button"
                onClick={resetVideoZoom}
                title="Сбросить масштаб (0)"
                className="h-7 min-w-[2.75rem] rounded px-1 font-mono text-[11px] tabular-nums hover:bg-accent"
              >
                {Math.round(videoZoom * 100)}%
              </button>
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7" disabled={videoZoom >= MAX_VIDEO_ZOOM} aria-label="Увеличить" title="Увеличить (+)" onClick={() => stepVideoZoom(1)}>
                <ZoomIn className="h-3.5 w-3.5" />
              </Button>
              {videoZoom > MIN_ZOOM && (
                <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label="Сбросить масштаб" title="Сбросить масштаб (0)" onClick={resetVideoZoom}>
                  <RotateCcw className="h-3 w-3" />
                </Button>
              )}
            </div>
            {fullscreen && !readOnly && isUnpublished && (
              <Button
                type="button"
                variant={showFsNotes ? "secondary" : "ghost"}
                size="sm"
                className="h-8 gap-1 text-xs"
                aria-pressed={showFsNotes}
                onClick={() => setShowFsNotes((v) => !v)}
              >
                {showFsNotes ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}
                Правки
              </Button>
            )}
            <Button type="button" variant="ghost" size="sm" className="h-8 text-xs" onClick={copyLink} title="Скопировать ссылку на этот момент" aria-label="Скопировать ссылку на этот момент">
              <Link2 className="h-3.5 w-3.5" />
              {!compact && `Ссылка на ${formatTime(time, { tenths: false })}`}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              aria-label={fullscreen ? "Выйти из полноэкранного режима" : "На весь экран"}
              title={fullscreen ? "Выйти из полноэкранного режима (Esc, F)" : "На весь экран (F)"}
              onClick={toggleFullscreen}
            >
              {fullscreen ? <Minimize className="h-4 w-4" /> : <Maximize className="h-4 w-4" />}
            </Button>
          </div>

          {/* parameters and platform checks */}
          <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground", fullscreen && "hidden")}>
            {av?.status === "done" && (
              <span>
                {av.width}×{av.height} · {av.fps ? `${av.fps} fps · ` : ""}
                {formatTime(av.durationSec, { tenths: false })}
                {av.hasAudio === false ? " · без звука" : ""}
              </span>
            )}
            {av?.proxy && (
              <span title={`Оригинал ${av.width}×${av.height}, ${formatMb(video.size)} — кнопка «Скачать оригинал»`}>
                просмотр в {av.proxy.width}×{av.proxy.height} · {formatMb(av.proxy.size)}
              </span>
            )}
            {av?.proxyBuilding && (
              <span className="inline-flex items-center gap-1">
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                Готовим лёгкую копию для просмотра — пока играет оригинал
              </span>
            )}
            {(!av || av.status === "running") && (
              <span className="inline-flex items-center gap-1">
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
                Готовим раскадровку и звуковую дорожку…
              </span>
            )}
            {av?.status === "failed" && (
              <span className="inline-flex items-center gap-1 text-amber-800 dark:text-amber-200">
                <AlertTriangle className="h-3 w-3" aria-hidden />
                Не удалось разобрать видео: {av.error}
              </span>
            )}
            {field && (
              <span className="inline-flex items-center gap-1 text-sky-700 dark:text-sky-300">
                <Info className="h-3 w-3" aria-hidden />
                {fieldNote(platform?.label ?? network, field, av?.width ?? 1080, av?.height ?? 1920)}
              </span>
            )}
            {checks.map((c) => (
              <span key={c.text} className={cn("inline-flex items-center gap-1", c.ok ? "text-emerald-700 dark:text-emerald-300" : "text-red-700 dark:text-red-300")}>
                {c.ok ? <CheckCircle2 className="h-3 w-3" aria-hidden /> : <AlertTriangle className="h-3 w-3" aria-hidden />}
                {c.text}
              </span>
            ))}
            <span className={cn("ml-auto", compact ? "hidden" : "hidden 2xl:inline")}>
              Пробел · J/L ±5 с · ←/→ кадр · I/O отрезок · M замечание · T текст · [ ] правки · F весь экран
            </span>
          </div>
        </div>

      </div>

      <Timeline
        duration={duration}
        time={time}
        onSeek={seek}
        storyboard={av?.storyboard ?? null}
        waveform={waveforms[video.id] ?? null}
        edit={viewRev.video ?? null}
        notes={timelineNotes}
        selection={selection}
        onSelection={readOnly ? () => undefined : setSelection}
        selectionActions={
          canEdit ? (
            <>
              {(["comment", "text", "image", "audio", "chunk"] as VideoNoteKind[]).map((k) => {
                const M = KIND_META[k];
                return (
                  <Button key={k} type="button" variant="outline" size="sm" className="h-6 px-1.5 text-[11px]" onClick={() => startNote(k)}>
                    <M.icon className={cn("h-3 w-3", M.tone)} aria-hidden />
                    {M.label}
                  </Button>
                );
              })}
            </>
          ) : undefined
        }
        onSelectNote={(key) => (key === "draft" ? undefined : setSelectedId(key))}
        onNoteTime={onNoteTime}
        onSceneNote={
          canEdit
            ? (s, label) => {
                pause();
                setDraft({ id: null, kind: "comment", startSec: s.start, endSec: s.end, text: `Сцена «${label}»: `, assetMediaId: null, asset: null, props: {}, shared: false });
              }
            : undefined
        }
      />
    </div>
  );
}

// ---- audio inserts ---------------------------------------------------------------------------

interface AudioItem {
  key: string;
  url: string;
  start: number;
  end: number | null;
  props: VideoNoteProps;
}

/**
 * Plays audio inserts in sync with the video: each one from its start (to its end or the file's
 * end), with its volume; `replace` silences the video, `duck` lowers it by duckDb.
 */
function useInsertAudio(videoRef: React.RefObject<HTMLVideoElement>, items: AudioItem[], playing: boolean, time: number, muted: boolean) {
  const els = React.useRef(new Map<string, HTMLAudioElement>());

  React.useEffect(() => {
    const map = els.current;
    const keys = new Set(items.map((i) => `${i.key}|${i.url}`));
    for (const [k, el] of map) {
      if (!keys.has(k)) {
        el.pause();
        el.src = "";
        map.delete(k);
      }
    }
    for (const i of items) {
      const k = `${i.key}|${i.url}`;
      if (!map.has(k)) {
        const el = new Audio(i.url);
        el.preload = "auto";
        map.set(k, el);
      }
    }
  }, [items]);

  React.useEffect(() => () => {
    for (const el of els.current.values()) {
      el.pause();
      el.src = "";
    }
    els.current.clear();
  }, []);

  React.useEffect(() => {
    const video = videoRef.current;
    let videoVolume = 1;
    for (const i of items) {
      const el = els.current.get(`${i.key}|${i.url}`);
      if (!el) continue;
      const len = Number.isFinite(el.duration) ? el.duration : Infinity;
      const end = i.end ?? i.start + len;
      const on = time >= i.start && time < end;
      el.volume = clamp(i.props.volume ?? 1, 0, 1);
      el.muted = muted;
      if (on) {
        const target = time - i.start;
        if (Math.abs(el.currentTime - target) > 0.3) el.currentTime = target;
        if (playing && el.paused) void el.play().catch(() => undefined);
        if (!playing && !el.paused) el.pause();
        if (i.props.audioMode === "replace") videoVolume = 0;
        else if (i.props.audioMode === "duck") videoVolume = Math.min(videoVolume, Math.pow(10, -(i.props.duckDb ?? 12) / 20));
      } else if (!el.paused) {
        el.pause();
      }
    }
    if (video) video.volume = videoVolume;
  }, [items, playing, time, muted, videoRef]);
}

// ---- resizable edits panel ---------------------------------------------------------------

const PANEL_MIN = 260;
const PANEL_MAX = 720;
const PANEL_KEY = "openpost.videoReview.panelWidth";

/** Width of the edits panel, remembered in the browser. */
function usePanelWidth(initial: number): [number, (w: number) => void] {
  const [width, setWidth] = React.useState(initial);
  React.useEffect(() => {
    const saved = Number(window.localStorage.getItem(PANEL_KEY));
    if (Number.isFinite(saved) && saved >= PANEL_MIN) setWidth(clamp(saved, PANEL_MIN, PANEL_MAX));
  }, []);
  const set = React.useCallback((w: number) => {
    const next = clamp(Math.round(w), PANEL_MIN, PANEL_MAX);
    setWidth(next);
    try {
      window.localStorage.setItem(PANEL_KEY, String(next));
    } catch {
      // private mode: the width just isn't remembered
    }
  }, []);
  return [width, set];
}

/** The vertical bar between the edits and the player: drag it (or ←/→ when focused) to resize. */
function PanelResizer({ width, onChange }: { width: number; onChange: (w: number) => void }) {
  const start = (e: React.PointerEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = width;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    const move = (ev: PointerEvent) => onChange(w0 + ev.clientX - x0);
    const up = () => {
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Ширина панели правок"
      aria-valuenow={width}
      aria-valuemin={PANEL_MIN}
      aria-valuemax={PANEL_MAX}
      tabIndex={0}
      title="Потяните, чтобы изменить ширину"
      onPointerDown={start}
      onDoubleClick={() => onChange(380)}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          e.stopPropagation();
          onChange(width + (e.key === "ArrowLeft" ? -20 : 20));
        }
      }}
      className="group hidden w-3 shrink-0 cursor-col-resize items-stretch justify-center focus-visible:outline-none lg:flex"
    >
      <span className="my-2 w-1 rounded-full bg-border transition-colors group-hover:bg-sky-400 group-focus-visible:bg-sky-500" />
    </div>
  );
}
