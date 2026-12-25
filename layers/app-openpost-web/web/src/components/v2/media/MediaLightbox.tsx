import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import {
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Download,
  ExternalLink,
  Hand,
  ImageOff,
  Loader2,
  Maximize,
  Minimize,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  PencilLine,
  Play,
  RotateCcw,
  Trash2,
  Volume2,
  VolumeX,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { navigate } from "@/lib/navigation";
import { useLiveRefresh } from "@/lib/live";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";
import { networkMeta } from "@/v2/networks";
import { routes } from "@/v2/routes";
import { NetworkIcon } from "../status/NetworkBadge";
import { VariantStatusBadge } from "../status/StatusBadges";
import {
  errorMessage,
  fetchVariantFull,
  fetchWorkers,
  mutations,
  videoNoteMutations,
  type GVariantFull,
  type GVideoNote,
  type VideoNoteInput,
  type VideoNoteKind,
  type VideoNoteProps,
} from "@/v2/g2/api";
import { DEFAULT_PROPS, NotesPanel, type NoteDraft } from "@/v2/g2/video/NotesPanel";
import { clamp, formatTime } from "@/v2/g2/video/time";
import {
  MAX_IMAGE_ZOOM,
  MAX_VIDEO_ZOOM,
  MIN_ZOOM,
  REVIEWABLE_STATUSES,
  nextZoomStep,
  shouldShowPublicationSidebar,
  zoomTowardPoint,
  type MediaViewerItem,
  type MediaViewerMeta,
  type MediaViewerPublicationContext,
  type Point2D,
  type ZoomState,
} from "./context";

const RATES = [0.25, 0.5, 1, 1.5, 2];

const pct = (v: number) => Math.round(Math.min(100, Math.max(0, v)) * 10) / 10;

function formatBytesShort(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(bytes >= 100 * 1024 * 1024 ? 0 : 1)} МБ`
    : `${Math.max(1, Math.round(bytes / 1024))} КБ`;
}

export interface MediaLightboxProps {
  open: boolean;
  items: MediaViewerItem[];
  index: number;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  publication?: MediaViewerPublicationContext | null;
  meta?: MediaViewerMeta;
  defaultUserNames?: Record<string, string>;
}

export function MediaLightbox({
  open,
  items,
  index,
  onIndexChange,
  onClose,
  publication,
  meta: topMeta,
  defaultUserNames,
}: MediaLightboxProps) {
  const safeIndex = Math.max(0, Math.min(index, Math.max(0, items.length - 1)));
  const item = items[safeIndex] ?? null;
  const itemMeta = item?.meta ?? topMeta;
  const isVideo = item?.kind === "video";
  const maxZoom = isVideo ? MAX_VIDEO_ZOOM : MAX_IMAGE_ZOOM;

  // ---- zoom & pan --------------------------------------------------------------------------

  const stageRef = React.useRef<HTMLDivElement>(null);
  const mediaBoxRef = React.useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = React.useState<ZoomState>({ scale: 1, offset: { x: 0, y: 0 } });
  const zoomRef = React.useRef(zoom);
  zoomRef.current = zoom;
  const [panning, setPanning] = React.useState(false);
  const [imgFailed, setImgFailed] = React.useState(false);
  const [boxHeight, setBoxHeight] = React.useState(0);
  const didDragRef = React.useRef(false);

  // Reset view state on item switch.
  React.useEffect(() => {
    setZoom({ scale: 1, offset: { x: 0, y: 0 } });
    setImgFailed(false);
  }, [safeIndex, item?.url]);

  // Measure the rendered media box so text overlay font sizes scale accurately.
  React.useEffect(() => {
    const el = mediaBoxRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setBoxHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [safeIndex, item?.url, open]);

  const resetZoom = React.useCallback(() => {
    setZoom({ scale: 1, offset: { x: 0, y: 0 } });
  }, []);

  const stepZoom = React.useCallback(
    (dir: 1 | -1) => {
      setZoom((cur) => {
        const nextScale = nextZoomStep(cur.scale, dir, maxZoom);
        if (nextScale <= MIN_ZOOM) return { scale: 1, offset: { x: 0, y: 0 } };
        const ratio = nextScale / cur.scale;
        return { scale: nextScale, offset: { x: cur.offset.x * ratio, y: cur.offset.y * ratio } };
      });
    },
    [maxZoom],
  );

  // Wheel zoom toward mouse cursor (passive: false so we prevent browser scroll/zoom).
  React.useEffect(() => {
    const stage = stageRef.current;
    if (!open || !stage) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = stage.getBoundingClientRect();
      const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      const factor = Math.exp(-clamp(e.deltaY, -180, 180) * 0.003);
      setZoom((cur) =>
        zoomTowardPoint({
          state: cur,
          nextScale: cur.scale * factor,
          point: { x: e.clientX, y: e.clientY },
          center,
          maxZoom,
        }),
      );
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [open, maxZoom]);

  // ---- native browser fullscreen -----------------------------------------------------------

  const [nativeFs, setNativeFs] = React.useState(false);
  const enteredFsRef = React.useRef(false);

  React.useEffect(() => {
    if (typeof document === "undefined") return;
    const onChange = () => {
      const active = !!document.fullscreenElement;
      setNativeFs(active);
      if (!active) enteredFsRef.current = false;
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Exit browser fullscreen if we were the ones who entered it when the lightbox closes.
  React.useEffect(() => {
    return () => {
      if (enteredFsRef.current && typeof document !== "undefined" && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => undefined);
      }
    };
  }, []);

  const toggleNativeFs = React.useCallback(() => {
    if (typeof document === "undefined") return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    } else if (document.documentElement.requestFullscreen) {
      enteredFsRef.current = true;
      void document.documentElement.requestFullscreen().catch(() => {
        enteredFsRef.current = false;
        toast.error("Не удалось открыть на весь экран");
      });
    }
  }, []);

  // ---- video playback ----------------------------------------------------------------------

  const videoRef = React.useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = React.useState(false);
  const [time, setTime] = React.useState(0);
  const timeRef = React.useRef(0);
  const [duration, setDuration] = React.useState(0);
  const [rate, setRate] = React.useState(1);
  const [muted, setMuted] = React.useState(false);

  React.useEffect(() => {
    setPlaying(false);
    setTime(0);
    timeRef.current = 0;
    setDuration(0);
  }, [safeIndex, item?.url]);

  React.useEffect(() => {
    const v = videoRef.current;
    if (!v || !isVideo) return;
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
    const onMeta = () => {
      setDuration(Number.isFinite(v.duration) ? v.duration : 0);
    };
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
  }, [isVideo, item?.url, item?.playUrl]);

  React.useEffect(() => {
    if (videoRef.current) videoRef.current.playbackRate = rate;
  }, [rate, item?.url]);

  React.useEffect(() => {
    if (videoRef.current) videoRef.current.muted = muted;
  }, [muted, item?.url]);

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

  // ---- publication & edits sidebar ---------------------------------------------------------

  const effectiveVariantId = publication?.hideEdits ? null : (item?.variantId ?? publication?.variantId ?? null);
  const effectiveProjectId = item?.projectId ?? publication?.projectId ?? null;
  const knownPublished = publication?.status === "published" && item?.variantId == null;
  const canQueryVariant = open && !!effectiveVariantId && !!effectiveProjectId && !knownPublished;

  const [variant, setVariant] = React.useState<GVariantFull | null>(null);
  const [variantLoading, setVariantLoading] = React.useState(false);
  const [variantError, setVariantError] = React.useState<string | null>(null);
  const [workerNames, setWorkerNames] = React.useState<Record<string, string>>(publication?.workerNames ?? {});
  const [panelOpen, setPanelOpen] = React.useState(true);
  const [mobilePanelOpen, setMobilePanelOpen] = React.useState(false);

  const loadVariant = React.useCallback(
    async (silent = false) => {
      if (!effectiveVariantId) {
        setVariant(null);
        return;
      }
      if (!silent) setVariantLoading(true);
      try {
        const full = await fetchVariantFull(effectiveVariantId);
        setVariant(full);
        setVariantError(null);
      } catch (e) {
        if (!silent) setVariantError(errorMessage(e));
      } finally {
        if (!silent) setVariantLoading(false);
      }
    },
    [effectiveVariantId],
  );

  React.useEffect(() => {
    if (!canQueryVariant) {
      setVariant(null);
      setVariantError(null);
      setVariantLoading(false);
      return;
    }
    setVariant((cur) => (cur?.id === effectiveVariantId ? cur : null));
    void loadVariant();
  }, [canQueryVariant, effectiveVariantId, loadVariant]);

  useLiveRefresh(() => void loadVariant(true), canQueryVariant);

  React.useEffect(() => {
    if (publication?.workerNames && Object.keys(publication.workerNames).length > 0) {
      setWorkerNames(publication.workerNames);
      return;
    }
    if (!canQueryVariant) return;
    let alive = true;
    fetchWorkers()
      .then((ws) => alive && setWorkerNames(Object.fromEntries(ws.map((w) => [w.id, w.name]))))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [canQueryVariant, publication?.workerNames]);

  const userNames = React.useMemo(
    () => publication?.userNames ?? defaultUserNames ?? {},
    [publication?.userNames, defaultUserNames],
  );

  const statusForSidebar = variant?.status ?? (item?.variantId == null ? publication?.status : undefined);
  // Show the right panel ONLY when the media belongs to a post that is NOT published.
  const hasSidebar =
    canQueryVariant &&
    (variant
      ? shouldShowPublicationSidebar(variant.status, publication?.hideEdits)
      : shouldShowPublicationSidebar(statusForSidebar, publication?.hideEdits));

  // ---- notes state (images & video) --------------------------------------------------------

  const [draft, setDraft] = React.useState<NoteDraft | null>(null);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [markMode, setMarkMode] = React.useState(false);
  const [markDrag, setMarkDrag] = React.useState<{ a: Point2D; b: Point2D } | null>(null);

  React.useEffect(() => {
    setDraft(null);
    setSelectedId(null);
    setMarkMode(false);
    setMarkDrag(null);
  }, [safeIndex, effectiveVariantId]);

  const variantNotes = React.useMemo(() => {
    if (!variant) return [];
    const all = variant.videoNotes ?? [];
    return isVideo ? all.filter((n) => n.mediaKind !== "image") : all.filter((n) => n.mediaKind === "image");
  }, [variant, isVideo]);

  const currentRevMedia = React.useMemo(
    () => variant?.currentRevision?.media ?? variant?.media ?? [],
    [variant],
  );
  const currentRevMediaIds = React.useMemo(() => new Set(currentRevMedia.map((m) => m.id)), [currentRevMedia]);
  const variantImages = React.useMemo(() => currentRevMedia.filter((m) => m.kind === "image"), [currentRevMedia]);

  const inCurrentRevision = !!item?.id && currentRevMediaIds.has(item.id);
  const canEdit = !!variant && REVIEWABLE_STATUSES.has(variant.status) && inCurrentRevision;
  const readOnlyReason = !variant
    ? null
    : !REVIEWABLE_STATUSES.has(variant.status)
      ? "Вариант уже утверждён к публикации или закрыт: правки не ставятся."
      : !inCurrentRevision
        ? "Правки можно ставить на медиа из текущей сохранённой версии."
        : null;

  const openNotesCount = React.useMemo(() => variantNotes.filter((n) => n.status === "open").length, [variantNotes]);

  const imageLabels = React.useMemo(() => {
    const out = new Map<string, string>();
    const counters = new Map<string, number>();
    for (const n of [...variantNotes].sort((a, b) => a.id.localeCompare(b.id))) {
      if (n.kind === "comment" && n.props.fullFrame) {
        out.set(n.id, "фон");
        continue;
      }
      const key = n.mediaId ?? "";
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      const onOther =
        variantImages.length > 1 && n.mediaId != null
          ? ` · картинка ${variantImages.findIndex((m) => m.id === n.mediaId) + 1 || "старая"}`
          : "";
      out.set(n.id, `${next}${onOther}`);
    }
    return out;
  }, [variantNotes, variantImages]);

  const guardNote = React.useCallback(
    async (fn: () => Promise<unknown>, success?: string) => {
      try {
        await fn();
      } catch (e) {
        const msg = errorMessage(e);
        toast.error(msg);
        throw new Error(msg);
      }
      await loadVariant(true);
      await publication?.onMutated?.();
      if (success) toast.success(success);
    },
    [loadVariant, publication],
  );

  const newDraft = React.useCallback(
    (kind: VideoNoteKind, props?: VideoNoteProps): NoteDraft => {
      const t = isVideo ? Math.round(timeRef.current * 10) / 10 : 0;
      const d = duration || t + 3;
      return {
        id: null,
        kind,
        startSec: t,
        endSec: isVideo && (kind === "text" || kind === "image") ? Math.min(d, Math.round((t + 3) * 10) / 10) : null,
        text: "",
        assetMediaId: null,
        asset: null,
        props: props ?? DEFAULT_PROPS[kind],
        shared: !isVideo,
      };
    },
    [isVideo, duration],
  );

  const startNote = React.useCallback(
    (kind: VideoNoteKind) => {
      if (!canEdit) return;
      if (isVideo) videoRef.current?.pause();
      setDraft(newDraft(kind));
      setSelectedId(null);
      if (!isVideo || kind === "comment" || kind === "chunk") setMarkMode(true);
    },
    [canEdit, isVideo, newDraft],
  );

  const saveDraft = React.useCallback(async () => {
    if (!draft || !variant || !item?.id) return;
    const input: VideoNoteInput = isVideo
      ? {
          startSec: draft.startSec,
          endSec: draft.endSec,
          text: draft.text.trim() || null,
          assetMediaId: draft.assetMediaId,
          props: draft.props,
          shared: draft.shared,
        }
      : {
          text: draft.text.trim() || null,
          assetMediaId: draft.assetMediaId,
          props: draft.props,
          shared: draft.shared,
        };
    let savedId = draft.id;
    await guardNote(async () => {
      if (draft.id == null) {
        savedId = (await videoNoteMutations.add(variant.id, { ...input, kind: draft.kind, mediaId: item.id })).id;
      } else {
        await videoNoteMutations.update(draft.id, input);
      }
    }, draft.id == null ? "Правка сохранена" : "Правка изменена");
    setDraft(null);
    setMarkMode(false);
    if (savedId) setSelectedId(savedId);
  }, [draft, variant, item?.id, isVideo, guardNote]);

  const pickNote = React.useCallback(
    (n: GVideoNote) => {
      setSelectedId(n.id);
      if (n.mediaId && n.mediaId !== item?.id) {
        const idx = items.findIndex((it) => it.id === n.mediaId);
        if (idx >= 0) {
          onIndexChange(idx);
          return;
        }
      }
      if (isVideo) {
        const target = n.resolvedRevisionId === variant?.currentRevisionId && n.newStartSec != null ? n.newStartSec : n.startSec;
        seek(target);
        videoRef.current?.pause();
      }
    },
    [item?.id, items, onIndexChange, isVideo, variant?.currentRevisionId, seek],
  );

  const editNote = React.useCallback(
    (n: GVideoNote) => {
      pickNote(n);
      setDraft({
        id: n.id,
        kind: n.kind,
        startSec: n.startSec,
        endSec: n.endSec,
        text: n.text ?? "",
        assetMediaId: n.assetMediaId,
        asset: n.asset,
        props: n.props,
        shared: n.shared,
      });
      if (!isVideo || n.kind === "comment" || n.kind === "chunk") setMarkMode(true);
    },
    [pickNote, isVideo],
  );

  const placeOnMedia = React.useCallback(
    (a: Point2D, b: Point2D | null) => {
      if (!canEdit) return;
      if (isVideo) videoRef.current?.pause();
      const area = !!b && (Math.abs(b.x - a.x) > 2 || Math.abs(b.y - a.y) > 2);
      const centre = area ? { x: pct((a.x + b!.x) / 2), y: pct((a.y + b!.y) / 2) } : { x: pct(a.x), y: pct(a.y) };
      const size = area ? { w: pct(Math.abs(b!.x - a.x)), h: pct(Math.abs(b!.y - a.y)) } : {};
      if (!draft) {
        setDraft(newDraft("comment", { ...centre, ...size }));
        setSelectedId(null);
        setPanelOpen(true);
        setMobilePanelOpen(true);
        return;
      }
      if (draft.kind === "comment") setDraft({ ...draft, props: { ...centre, ...size } });
      else if (draft.kind === "chunk") setDraft({ ...draft, props: { chunkId: draft.props.chunkId, ...centre } });
      else if (draft.kind === "text" || draft.kind === "image") {
        setDraft({ ...draft, props: { ...draft.props, ...centre, ...(area && size.w ? { w: size.w } : {}), fullFrame: false } });
      }
    },
    [canEdit, isVideo, draft, newDraft],
  );

  // ---- pointer interactions: pan + pinch zoom + mark placement -----------------------------

  const pointersRef = React.useRef(new Map<number, Point2D>());
  const panStartRef = React.useRef<{ pointerId: number; x: number; y: number; offset: Point2D } | null>(null);
  const pinchStartRef = React.useRef<{ dist: number; scale: number; offset: Point2D; mid: Point2D } | null>(null);

  const placingMarks = canEdit && markMode && (!draft || !draft.props.fullFrame);

  const relativePct = (clientX: number, clientY: number): Point2D | null => {
    const el = mediaBoxRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    return {
      x: clamp(((clientX - r.left) / r.width) * 100, 0, 100),
      y: clamp(((clientY - r.top) / r.height) * 100, 0, 100),
    };
  };

  const onStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if ((e.target as HTMLElement).closest("[data-mark], button, a, input, select")) return;
    didDragRef.current = false;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // Two-finger pinch zoom on touch devices.
    if (pointersRef.current.size === 2 && stageRef.current) {
      panStartRef.current = null;
      setPanning(false);
      setMarkDrag(null);
      const [p1, p2] = [...pointersRef.current.values()];
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
      pinchStartRef.current = {
        dist,
        scale: zoomRef.current.scale,
        offset: zoomRef.current.offset,
        mid: { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 },
      };
      return;
    }

    if (placingMarks && mediaBoxRef.current && mediaBoxRef.current.contains(e.target as Node)) {
      const p = relativePct(e.clientX, e.clientY);
      if (p) {
        e.currentTarget.setPointerCapture(e.pointerId);
        setMarkDrag({ a: p, b: p });
        return;
      }
    }

    if (zoomRef.current.scale > MIN_ZOOM) {
      e.currentTarget.setPointerCapture(e.pointerId);
      panStartRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, offset: zoomRef.current.offset };
      setPanning(true);
    }
  };

  const onStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (pointersRef.current.has(e.pointerId)) {
      pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    if (pinchStartRef.current && pointersRef.current.size === 2 && stageRef.current) {
      const [p1, p2] = [...pointersRef.current.values()];
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
      const rect = stageRef.current.getBoundingClientRect();
      const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      const start = pinchStartRef.current;
      const nextScale = start.scale * (dist / start.dist);
      didDragRef.current = true;
      setZoom(
        zoomTowardPoint({
          state: { scale: start.scale, offset: start.offset },
          nextScale,
          point: start.mid,
          center,
          maxZoom,
        }),
      );
      return;
    }

    if (markDrag) {
      const p = relativePct(e.clientX, e.clientY);
      if (p) {
        didDragRef.current = true;
        setMarkDrag((cur) => (cur ? { ...cur, b: p } : null));
      }
      return;
    }

    const pan = panStartRef.current;
    if (pan && pan.pointerId === e.pointerId) {
      const dx = e.clientX - pan.x;
      const dy = e.clientY - pan.y;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) didDragRef.current = true;
      setZoom((cur) => ({ ...cur, offset: { x: pan.offset.x + dx, y: pan.offset.y + dy } }));
    }
  };

  const onStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchStartRef.current = null;

    if (markDrag) {
      const finished = markDrag;
      setMarkDrag(null);
      placeOnMedia(finished.a, finished.b);
      return;
    }

    if (panStartRef.current?.pointerId === e.pointerId) {
      panStartRef.current = null;
      setPanning(false);
    }
  };

  const onMediaDoubleClick = (e: React.MouseEvent) => {
    if (placingMarks || isVideo || !stageRef.current) return;
    e.stopPropagation();
    const rect = stageRef.current.getBoundingClientRect();
    const center = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    setZoom((cur) =>
      cur.scale > MIN_ZOOM + 0.05
        ? { scale: 1, offset: { x: 0, y: 0 } }
        : zoomTowardPoint({
            state: cur,
            nextScale: 2.5,
            point: { x: e.clientX, y: e.clientY },
            center,
            maxZoom,
          }),
    );
  };

  // ---- keyboard navigation -----------------------------------------------------------------

  const hasMultiple = items.length > 1;
  const goPrev = React.useCallback(() => {
    if (safeIndex > 0) onIndexChange(safeIndex - 1);
  }, [safeIndex, onIndexChange]);
  const goNext = React.useCallback(() => {
    if (safeIndex < items.length - 1) onIndexChange(safeIndex + 1);
  }, [safeIndex, items.length, onIndexChange]);

  React.useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      const isSlider = t instanceof HTMLInputElement && t.type === "range";
      if (t && !isSlider && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;

      if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        stepZoom(1);
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        stepZoom(-1);
      } else if (e.key === "0") {
        e.preventDefault();
        resetZoom();
      } else if (e.code === "KeyF") {
        e.preventDefault();
        toggleNativeFs();
      } else if (isVideo && e.code === "Space") {
        e.preventDefault();
        togglePlay();
      } else if (e.key === "ArrowLeft") {
        if (isVideo && !hasMultiple) {
          e.preventDefault();
          videoRef.current?.pause();
          seek(timeRef.current - (e.shiftKey ? 1 : 1 / 30));
        } else if (!isVideo && hasMultiple) {
          e.preventDefault();
          goPrev();
        }
      } else if (e.key === "ArrowRight") {
        if (isVideo && !hasMultiple) {
          e.preventDefault();
          videoRef.current?.pause();
          seek(timeRef.current + (e.shiftKey ? 1 : 1 / 30));
        } else if (!isVideo && hasMultiple) {
          e.preventDefault();
          goNext();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, isVideo, hasMultiple, stepZoom, resetZoom, toggleNativeFs, togglePlay, seek, goPrev, goNext]);

  // ---- marks & overlays on current media ---------------------------------------------------

  const visibleMarks = React.useMemo(() => {
    if (!hasSidebar || !variant || !item) return [];
    if (!isVideo) {
      const list = variantNotes
        .filter((n) => n.mediaId === item.id)
        .map((n) => ({
          key: String(n.id),
          note: n as GVideoNote | null,
          kind: n.kind,
          props: n.props,
          text: n.text,
          asset: n.asset,
          status: n.status,
          label: imageLabels.get(n.id) ?? "•",
        }));
      if (draft) {
        const i = list.findIndex((m) => m.key === String(draft.id));
        const dItem = {
          key: "draft",
          note: null,
          kind: draft.kind,
          props: draft.props,
          text: draft.text,
          asset: draft.asset,
          status: "open" as const,
          label: "новая",
        };
        if (i >= 0) list[i] = { ...dItem, label: list[i].label };
        else list.push(dItem);
      }
      return list;
    }

    // Video overlays active at current time.
    const activeAt = (start: number, end: number | null, t: number) => t >= start - 0.001 && t <= (end ?? start + 1);
    const list: Array<{
      key: string;
      note: GVideoNote | null;
      kind: VideoNoteKind;
      props: VideoNoteProps;
      text: string | null;
      asset: GVideoNote["asset"];
      status: GVideoNote["status"];
      label: string;
    }> = [];
    for (const n of variantNotes) {
      if (n.id === draft?.id || n.kind === "audio") continue;
      const start = n.resolvedRevisionId === variant.currentRevisionId && n.newStartSec != null ? n.newStartSec : n.startSec;
      const end = n.resolvedRevisionId === variant.currentRevisionId && n.newStartSec != null ? n.newEndSec : n.endSec;
      if (!activeAt(start, end, time)) continue;
      if (n.status !== "open" && n.id !== selectedId) continue;
      list.push({
        key: String(n.id),
        note: n,
        kind: n.kind,
        props: n.props,
        text: n.text,
        asset: n.asset,
        status: n.status,
        label: n.kind === "chunk" ? "Ч" : "!",
      });
    }
    if (draft && draft.kind !== "audio" && activeAt(draft.startSec, draft.endSec, time)) {
      list.push({
        key: "draft",
        note: null,
        kind: draft.kind,
        props: draft.props,
        text: draft.text,
        asset: draft.asset,
        status: "open",
        label: "новая",
      });
    }
    return list;
  }, [hasSidebar, variant, item, isVideo, variantNotes, imageLabels, draft, time, selectedId]);

  const backgroundMarks = !isVideo ? visibleMarks.filter((m) => m.kind === "comment" && m.props.fullFrame) : [];

  // ---- editor link action ------------------------------------------------------------------

  const openEditorWindow = () => {
    if (!item) return;
    if (publication?.onOpenEditor) {
      onClose();
      publication.onOpenEditor(item);
      return;
    }
    const href =
      publication?.editorHref ??
      (effectiveProjectId && variant?.publicationId
        ? routes.publication(effectiveProjectId, variant.publicationId, variant.id)
        : effectiveProjectId && publication?.publicationId && effectiveVariantId
          ? routes.publication(effectiveProjectId, publication.publicationId, effectiveVariantId)
          : null);
    if (href) {
      onClose();
      navigate(href);
    }
  };

  if (!open || !item) return null;

  const accountName = variant?.account?.name ?? (variant?.account ? networkMeta(variant.account.socialNetwork).label : "Публикация");
  const downloadHref = item.downloadUrl ?? item.url;
  const zoomPct = Math.round(zoom.scale * 100);
  const editorButtonLabel = publication?.editorLabel ?? "Перейти в редактор";

  const sidebarContent = hasSidebar ? (
    <aside
      aria-label="Правки и редактирование"
      className="flex h-full min-h-0 flex-col bg-background text-foreground"
    >
      {/* Publication header + Go to Editor CTA */}
      <div className="flex flex-col gap-2 border-b px-3 py-2.5">
        <div className="flex items-center gap-2">
          {variant?.account && <NetworkIcon network={variant.account.socialNetwork} url={variant.account.url} size="xs" decorative />}
          <span className="min-w-0 flex-1 truncate text-sm font-semibold">{variant ? accountName : "Загрузка…"}</span>
          {variant && <VariantStatusBadge status={variant.status} publishMode={variant.publishMode} size="sm" />}
          <button
            type="button"
            onClick={() => setMobilePanelOpen(false)}
            aria-label="Скрыть панель правок"
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 flex-1 text-xs"
            disabled={!variant && !publication?.onOpenEditor && !publication?.editorHref}
            onClick={openEditorWindow}
          >
            <PencilLine className="h-3.5 w-3.5" aria-hidden />
            {editorButtonLabel}
            {!publication?.onOpenEditor && <ExternalLink className="h-3 w-3 opacity-70" aria-hidden />}
          </Button>
          {publication?.onOpenMediaTab && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-8 text-xs"
              onClick={() => {
                onClose();
                publication.onOpenMediaTab?.(item);
              }}
            >
              {publication.mediaTabLabel ?? (isVideo ? "Таймлайн" : "Все правки")}
            </Button>
          )}
        </div>
      </div>

      {/* Edits panel */}
      <div className="min-h-0 flex-1 overflow-y-auto p-2 lg:overflow-hidden">
        {variantError && !variant ? (
          <div className="space-y-2 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800 dark:border-red-800 dark:bg-red-950/40 dark:text-red-200">
            <p>{variantError}</p>
            <Button size="sm" variant="outline" onClick={() => void loadVariant()}>
              Повторить
            </Button>
          </div>
        ) : variantLoading && !variant ? (
          <div className="flex h-32 items-center justify-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            Загружаем правки…
          </div>
        ) : variant && effectiveProjectId ? (
          <NotesPanel
            mode={isVideo ? "video" : "image"}
            notes={variantNotes}
            projectId={effectiveProjectId}
            selectedId={selectedId}
            viewedRevisionId={variant.currentRevisionId}
            canEdit={canEdit}
            readOnlyReason={readOnlyReason}
            draft={draft}
            setDraft={(next) => {
              setDraft(next);
              if (!next) setMarkMode(false);
            }}
            onSaveDraft={saveDraft}
            getTime={() => timeRef.current}
            duration={duration}
            onPick={pickNote}
            onEdit={editNote}
            onNew={startNote}
            onNewBackground={
              !isVideo
                ? () => {
                    if (!canEdit) return;
                    setDraft(newDraft("comment", { fullFrame: true }));
                    setSelectedId(null);
                    setMarkMode(false);
                  }
                : undefined
            }
            labelOf={!isVideo ? (n) => imageLabels.get(n.id) ?? "•" : undefined}
            userNames={userNames}
            workerNames={workerNames}
            thisPlatform={variant.account?.name ?? "этой площадки"}
            peers={isVideo ? (variant.videoPeers ?? []) : (variant.imagePeers ?? [])}
            onSendEdits={(comment, allPlatforms) =>
              guardNote(
                () => mutations.requestChanges(variant.id, comment, undefined, allPlatforms),
                `${accountName}: правки отправлены агенту`,
              )
            }
            sendDisabledReason={variant.status === "pending_review" ? null : "Отправить правки можно, когда вариант на согласовании."}
            onDelete={(n) => guardNote(() => videoNoteMutations.remove(n.id), "Правка удалена")}
            onReopen={(n, c) => guardNote(() => videoNoteMutations.reopen(n.id, c || null), "Правка переоткрыта")}
            onResolve={(n, status, reply) => guardNote(() => videoNoteMutations.resolve(n.id, status, reply || null), "Правка закрыта")}
            onReply={(n, text) => guardNote(() => videoNoteMutations.reply(n.id, text))}
          />
        ) : null}
      </div>
    </aside>
  ) : null;

  return (
    <DialogPrimitive.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/90" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onEscapeKeyDown={(e) => {
            if (draft) {
              e.preventDefault();
              setDraft(null);
              setMarkMode(false);
            } else if (typeof document !== "undefined" && document.fullscreenElement) {
              e.preventDefault();
              void document.exitFullscreen().catch(() => undefined);
            }
          }}
          className="fixed inset-0 z-50 flex h-[100dvh] w-screen flex-col overflow-hidden bg-black/95 text-white outline-none lg:flex-row"
        >
          <DialogPrimitive.Title className="sr-only">
            {item.name || (isVideo ? "Просмотр видео" : "Просмотр изображения")}
          </DialogPrimitive.Title>

          {/* Left / Main fullscreen viewer stage */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {/* Top toolbar */}
            <header className="z-20 flex flex-wrap items-center gap-1.5 border-b border-white/10 bg-black/70 px-3 py-2 backdrop-blur-sm">
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="truncate text-sm font-medium text-white/95" title={item.name}>
                  {item.name || (isVideo ? "Видео" : "Изображение")}
                </span>
                {hasMultiple && (
                  <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-xs tabular-nums text-white/80">
                    {safeIndex + 1} / {items.length}
                  </span>
                )}
                {item.size ? (
                  <span className="hidden shrink-0 text-xs text-white/55 sm:inline">{formatBytesShort(item.size)}</span>
                ) : null}
              </div>

              {/* Zoom controls */}
              <div className="flex items-center gap-0.5 rounded-lg bg-white/10 p-0.5">
                <button
                  type="button"
                  onClick={() => stepZoom(-1)}
                  disabled={zoom.scale <= MIN_ZOOM}
                  title="Уменьшить (-)"
                  aria-label="Уменьшить"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-white/90 hover:bg-white/15 disabled:opacity-35"
                >
                  <ZoomOut className="h-4 w-4" aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={resetZoom}
                  title="Сбросить масштаб (0)"
                  aria-label={`Масштаб ${zoomPct}%, сбросить`}
                  className="h-7 min-w-[3.25rem] rounded-md px-1.5 text-center font-mono text-xs tabular-nums text-white/90 hover:bg-white/15"
                >
                  {zoomPct}%
                </button>
                <button
                  type="button"
                  onClick={() => stepZoom(1)}
                  disabled={zoom.scale >= maxZoom}
                  title="Увеличить (+)"
                  aria-label="Увеличить"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-md text-white/90 hover:bg-white/15 disabled:opacity-35"
                >
                  <ZoomIn className="h-4 w-4" aria-hidden />
                </button>
                {zoom.scale > MIN_ZOOM && (
                  <button
                    type="button"
                    onClick={resetZoom}
                    title="По размеру экрана (0)"
                    aria-label="По размеру экрана"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-white/90 hover:bg-white/15"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden />
                  </button>
                )}
              </div>

              {/* Toggle mark vs pan mode when edits are available */}
              {hasSidebar && canEdit && (
                <button
                  type="button"
                  onClick={() => setMarkMode((m) => !m)}
                  aria-pressed={placingMarks}
                  title={placingMarks ? "Режим отметки на изображении (нажмите для перемещения)" : "Отметить правку прямо на картинке / кадре"}
                  className={cn(
                    "inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors",
                    placingMarks
                      ? "border-sky-400 bg-sky-500/25 text-sky-100"
                      : "border-white/15 bg-white/10 text-white/90 hover:bg-white/20",
                  )}
                >
                  {placingMarks ? <Crosshair className="h-3.5 w-3.5" aria-hidden /> : <Hand className="h-3.5 w-3.5" aria-hidden />}
                  <span className="hidden sm:inline">{placingMarks ? "Отметка" : "Отметить"}</span>
                </button>
              )}

              {/* Download original */}
              {downloadHref && (
                <a
                  href={downloadHref}
                  download={item.name || true}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Скачать оригинал"
                  aria-label="Скачать оригинал"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md text-white/85 hover:bg-white/15 hover:text-white"
                >
                  <Download className="h-4 w-4" aria-hidden />
                </a>
              )}

              {/* Native browser fullscreen */}
              <button
                type="button"
                onClick={toggleNativeFs}
                title={nativeFs ? "Выйти из полноэкранного режима (F)" : "Во весь экран браузера (F)"}
                aria-label={nativeFs ? "Выйти из полноэкранного режима" : "Во весь экран браузера"}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-white/85 hover:bg-white/15 hover:text-white"
              >
                {nativeFs ? <Minimize className="h-4 w-4" aria-hidden /> : <Maximize className="h-4 w-4" aria-hidden />}
              </button>

              {/* Toggle right panel (desktop & mobile) */}
              {hasSidebar && (
                <>
                  <button
                    type="button"
                    onClick={() => setPanelOpen((v) => !v)}
                    aria-pressed={panelOpen}
                    title={panelOpen ? "Скрыть панель правок" : "Показать панель правок"}
                    aria-label={panelOpen ? "Скрыть панель правок" : "Показать панель правок"}
                    className="hidden h-8 items-center gap-1.5 rounded-md bg-white/10 px-2.5 text-xs font-medium text-white/90 hover:bg-white/20 lg:inline-flex"
                  >
                    {panelOpen ? <PanelRightClose className="h-4 w-4" aria-hidden /> : <PanelRightOpen className="h-4 w-4" aria-hidden />}
                    Правки
                    {openNotesCount > 0 && <span className="rounded-full bg-amber-500 px-1.5 text-[10px] text-white">{openNotesCount}</span>}
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobilePanelOpen((v) => !v)}
                    aria-pressed={mobilePanelOpen}
                    className="inline-flex h-8 items-center gap-1.5 rounded-md bg-white/15 px-2.5 text-xs font-medium text-white hover:bg-white/25 lg:hidden"
                  >
                    <PencilLine className="h-3.5 w-3.5" aria-hidden />
                    Правки
                    {openNotesCount > 0 && <span className="rounded-full bg-amber-500 px-1.5 text-[10px] text-white">{openNotesCount}</span>}
                  </button>
                </>
              )}

              {/* Close */}
              <button
                type="button"
                onClick={onClose}
                title="Закрыть (Esc)"
                aria-label="Закрыть просмотр"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-white/85 hover:bg-white/15 hover:text-white"
              >
                <X className="h-5 w-5" aria-hidden />
              </button>
            </header>

            {/* Interactive zoom/pan media viewport */}
            <div
              ref={stageRef}
              onPointerDown={onStagePointerDown}
              onPointerMove={onStagePointerMove}
              onPointerUp={onStagePointerUp}
              onPointerCancel={onStagePointerUp}
              onClick={(e) => {
                if (e.target === e.currentTarget && !didDragRef.current && zoom.scale === MIN_ZOOM && !placingMarks) {
                  onClose();
                }
              }}
              className={cn(
                "relative flex min-h-0 flex-1 select-none items-center justify-center overflow-hidden p-3 sm:p-6",
                zoom.scale > MIN_ZOOM && !placingMarks ? (panning ? "cursor-grabbing" : "cursor-grab") : "",
              )}
              style={{ touchAction: "none" }}
            >
              {/* Prev / Next gallery arrows */}
              {hasMultiple && safeIndex > 0 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    goPrev();
                  }}
                  aria-label="Предыдущий файл"
                  className="absolute left-3 top-1/2 z-20 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white shadow-lg ring-1 ring-white/15 transition hover:bg-black/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  <ChevronLeft className="h-6 w-6" aria-hidden />
                </button>
              )}
              {hasMultiple && safeIndex < items.length - 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    goNext();
                  }}
                  aria-label="Следующий файл"
                  className="absolute right-3 top-1/2 z-20 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-black/60 text-white shadow-lg ring-1 ring-white/15 transition hover:bg-black/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
                >
                  <ChevronRight className="h-6 w-6" aria-hidden />
                </button>
              )}

              {/* Transformed media box */}
              <div
                ref={mediaBoxRef}
                onDoubleClick={onMediaDoubleClick}
                className={cn(
                  "relative inline-block max-w-full",
                  placingMarks ? "cursor-crosshair" : zoom.scale > MIN_ZOOM ? (panning ? "cursor-grabbing" : "cursor-grab") : !isVideo ? "cursor-zoom-in" : "",
                )}
                style={{
                  transform: `translate3d(${zoom.offset.x}px, ${zoom.offset.y}px, 0) scale(${zoom.scale})`,
                  transformOrigin: "center center",
                  transition: panning || markDrag ? "none" : "transform 80ms ease-out",
                }}
              >
                {isVideo ? (
                  <video
                    key={item.playUrl ?? item.url}
                    ref={videoRef}
                    src={item.playUrl ?? item.url}
                    poster={item.previewUrl ?? undefined}
                    autoPlay
                    playsInline
                    onClick={() => {
                      if (!placingMarks && !didDragRef.current && zoom.scale === MIN_ZOOM) togglePlay();
                    }}
                    className={cn(
                      "block max-w-full rounded bg-black shadow-2xl",
                      hasMultiple ? "max-h-[calc(100dvh-14.5rem)]" : "max-h-[calc(100dvh-10.5rem)]",
                    )}
                    aria-label={item.name || "Видео"}
                  />
                ) : imgFailed ? (
                  <div className="flex h-64 w-96 max-w-full flex-col items-center justify-center gap-2 rounded-lg bg-white/10 text-sm text-white/75">
                    <ImageOff className="h-7 w-7" aria-hidden />
                    Не удалось загрузить изображение
                  </div>
                ) : (
                  <img
                    src={item.url}
                    alt={item.name || "Изображение"}
                    draggable={false}
                    onError={() => setImgFailed(true)}
                    className={cn(
                      "block max-w-full rounded shadow-2xl",
                      hasMultiple ? "max-h-[calc(100dvh-11rem)]" : itemMeta ? "max-h-[calc(100dvh-9.5rem)]" : "max-h-[calc(100dvh-6rem)]",
                    )}
                  />
                )}

                {/* Marks / Overlays on the image or video frame */}
                {visibleMarks.map((m) => {
                  const p = m.props;
                  const selected = m.key === "draft" || (m.note && m.note.id === selectedId);
                  const done = m.status !== "open";
                  const tone = m.key === "draft" ? "border-sky-500 bg-sky-500" : done ? "border-emerald-500 bg-emerald-500" : "border-amber-500 bg-amber-500";
                  const pick = (ev: React.MouseEvent) => {
                    ev.stopPropagation();
                    if (m.note) {
                      pickNote(m.note);
                      setPanelOpen(true);
                      setMobilePanelOpen(true);
                    }
                  };
                  if (m.kind === "comment" && p.fullFrame) return null;
                  if (p.x == null || p.y == null) return null;

                  if (m.kind === "comment" && p.w != null && p.h != null) {
                    return (
                      <button
                        key={m.key}
                        type="button"
                        data-mark
                        onClick={pick}
                        title={m.text ?? undefined}
                        className={cn("absolute border-2 border-dashed", tone.split(" ")[0], selected && "ring-2 ring-white", done && "opacity-60")}
                        style={{
                          left: `${p.x - p.w / 2}%`,
                          top: `${p.y - p.h / 2}%`,
                          width: `${p.w}%`,
                          height: `${p.h}%`,
                          background: "rgba(245,158,11,0.12)",
                        }}
                      >
                        <span className={cn("absolute -left-0.5 -top-0.5 rounded-br px-1 text-[11px] font-semibold text-white", tone.split(" ")[1])}>
                          {m.label}
                        </span>
                      </button>
                    );
                  }
                  if (m.kind === "comment" || m.kind === "chunk") {
                    return (
                      <button
                        key={m.key}
                        type="button"
                        data-mark
                        onClick={pick}
                        title={m.text ?? undefined}
                        className={cn(
                          "absolute flex h-6 min-w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white px-1 text-[11px] font-semibold text-white shadow",
                          tone.split(" ")[1],
                          selected && "ring-2 ring-sky-300",
                          done && "opacity-60",
                        )}
                        style={{ left: `${p.x}%`, top: `${p.y}%` }}
                      >
                        {m.label}
                      </button>
                    );
                  }
                  if (m.kind === "text") {
                    return (
                      <button
                        key={m.key}
                        type="button"
                        data-mark
                        onClick={pick}
                        className={cn(
                          "absolute -translate-x-1/2 -translate-y-1/2 border border-dashed border-white/70 text-center leading-tight",
                          selected && "ring-2 ring-sky-400",
                          done && "opacity-60",
                        )}
                        style={{
                          left: `${p.x}%`,
                          top: `${p.y}%`,
                          width: `${p.w ?? 80}%`,
                          fontSize: boxHeight ? `${Math.max(10, ((p.fontSize ?? 5) / 100) * boxHeight)}px` : undefined,
                          color: p.color ?? "#ffffff",
                          background: p.background ?? "transparent",
                          fontWeight: p.bold === false ? 400 : 700,
                          textShadow: p.background ? undefined : "0 1px 3px rgba(0,0,0,.7)",
                        }}
                      >
                        {m.text || "Текст"}
                      </button>
                    );
                  }
                  if (m.kind === "image") {
                    const full = !!p.fullFrame;
                    return (
                      <button
                        key={m.key}
                        type="button"
                        data-mark
                        onClick={pick}
                        className={cn(
                          "absolute border border-dashed border-white/80",
                          !full && "-translate-x-1/2 -translate-y-1/2",
                          selected && "ring-2 ring-sky-400",
                          done && "opacity-60",
                        )}
                        style={full ? { inset: 0 } : { left: `${p.x}%`, top: `${p.y}%`, width: `${p.w ?? 30}%` }}
                      >
                        {m.asset ? (
                          <img
                            src={m.asset.previewUrl ?? m.asset.url}
                            alt={m.asset.name}
                            draggable={false}
                            className={cn("block w-full opacity-80", full && "h-full object-cover")}
                          />
                        ) : (
                          <span className="block bg-black/40 p-2 text-[11px] text-white">картинка не выбрана</span>
                        )}
                      </button>
                    );
                  }
                  return null;
                })}

                {/* Active mark area drag preview */}
                {markDrag && (Math.abs(markDrag.b.x - markDrag.a.x) > 2 || Math.abs(markDrag.b.y - markDrag.a.y) > 2) && (
                  <div
                    className="pointer-events-none absolute border-2 border-dashed border-sky-400 bg-sky-400/15"
                    style={{
                      left: `${Math.min(markDrag.a.x, markDrag.b.x)}%`,
                      top: `${Math.min(markDrag.a.y, markDrag.b.y)}%`,
                      width: `${Math.abs(markDrag.b.x - markDrag.a.x)}%`,
                      height: `${Math.abs(markDrag.b.y - markDrag.a.y)}%`,
                    }}
                  />
                )}

                {/* Full-frame background notes pills */}
                {backgroundMarks.length > 0 && (
                  <div className="pointer-events-none absolute bottom-1.5 left-1.5 right-1.5 flex flex-wrap gap-1">
                    {backgroundMarks.map((m) => (
                      <span
                        key={m.key}
                        className={cn(
                          "max-w-full truncate rounded px-1.5 py-0.5 text-[11px] text-white",
                          m.key === "draft" ? "bg-sky-600" : m.status !== "open" ? "bg-emerald-600" : "bg-amber-600",
                        )}
                      >
                        Фон: {m.text || "…"}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Subtle helper hint while in mark mode */}
              {placingMarks && (
                <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-black/75 px-3 py-1 text-xs text-sky-200 ring-1 ring-sky-400/40">
                  Кликните — поставить метку, протяните — выделить область (колёсико — масштаб)
                </div>
              )}
            </div>

            {/* Video transport bar */}
            {isVideo && (
              <div className="z-20 space-y-1.5 border-t border-white/10 bg-black/80 px-4 py-2 backdrop-blur-sm">
                <div className="relative flex items-center">
                  <input
                    type="range"
                    aria-label="Позиция в видео"
                    min={0}
                    max={duration || 0}
                    step={0.01}
                    value={Math.min(time, duration || 0)}
                    onChange={(e) => seek(Number(e.target.value))}
                    className="w-full cursor-pointer accent-sky-400"
                  />
                  {/* Note markers on seek bar */}
                  {duration > 0 &&
                    hasSidebar &&
                    variantNotes.map((n) => {
                      const pos = clamp((n.startSec / duration) * 100, 0, 100);
                      return (
                        <button
                          key={n.id}
                          type="button"
                          title={`${formatTime(n.startSec)}: ${n.text ?? n.kind}`}
                          onClick={() => pickNote(n)}
                          className={cn(
                            "absolute -top-1 h-2.5 w-1.5 -translate-x-1/2 rounded-full",
                            n.status === "open" ? "bg-amber-400" : "bg-emerald-400",
                          )}
                          style={{ left: `${pos}%` }}
                        />
                      );
                    })}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs text-white/90">
                  <button
                    type="button"
                    onClick={() => {
                      videoRef.current?.pause();
                      seek(time - 1 / 30);
                    }}
                    title="Кадр назад"
                    aria-label="Кадр назад"
                    className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-white/15"
                  >
                    <ChevronLeft className="h-4 w-4" aria-hidden />
                  </button>
                  <button
                    type="button"
                    onClick={togglePlay}
                    title={playing ? "Пауза (Пробел)" : "Воспроизвести (Пробел)"}
                    aria-label={playing ? "Пауза" : "Воспроизвести"}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-white/15 hover:bg-white/25"
                  >
                    {playing ? <Pause className="h-4 w-4" aria-hidden /> : <Play className="h-4 w-4 translate-x-px" aria-hidden />}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      videoRef.current?.pause();
                      seek(time + 1 / 30);
                    }}
                    title="Кадр вперёд"
                    aria-label="Кадр вперёд"
                    className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-white/15"
                  >
                    <ChevronRight className="h-4 w-4" aria-hidden />
                  </button>
                  <span className="font-mono tabular-nums">
                    {formatTime(time)} <span className="text-white/55">/ {formatTime(duration)}</span>
                  </span>
                  <select
                    aria-label="Скорость воспроизведения"
                    value={rate}
                    onChange={(e) => setRate(Number(e.target.value))}
                    className="h-7 rounded border border-white/15 bg-white/10 px-1.5 text-xs text-white"
                  >
                    {RATES.map((r) => (
                      <option key={r} value={r} className="bg-slate-900 text-white">
                        {r}×
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => setMuted((m) => !m)}
                    aria-label={muted ? "Включить звук" : "Выключить звук"}
                    className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-white/15"
                  >
                    {muted ? <VolumeX className="h-4 w-4" aria-hidden /> : <Volume2 className="h-4 w-4" aria-hidden />}
                  </button>
                </div>
              </div>
            )}

            {/* Optional Media Library metadata / actions bar */}
            {itemMeta && (
              <div className="z-20 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-white/10 bg-black/80 px-4 py-2 text-xs text-white/80">
                {itemMeta.description && <span className="truncate">{itemMeta.description}</span>}
                {itemMeta.generationPrompt && (
                  <span className="min-w-0 max-w-xl truncate text-white/65" title={itemMeta.generationPrompt}>
                    ✦ {itemMeta.generationPrompt}
                  </span>
                )}
                {itemMeta.onDelete && (
                  <button
                    type="button"
                    disabled={itemMeta.deleteDisabled}
                    title={itemMeta.deleteDisabledTitle}
                    onClick={itemMeta.onDelete}
                    className="ml-auto inline-flex h-7 items-center gap-1 rounded-md border border-red-400/40 bg-red-500/20 px-2.5 text-xs font-medium text-red-200 hover:bg-red-500/35 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                    Удалить
                  </button>
                )}
              </div>
            )}

            {/* Gallery thumbnail strip */}
            {hasMultiple && (
              <div
                role="tablist"
                aria-label="Медиафайлы"
                className="z-20 flex items-center justify-center gap-1.5 overflow-x-auto border-t border-white/10 bg-black/85 px-3 py-2"
              >
                {items.map((it, i) => {
                  const active = i === safeIndex;
                  const thumb = it.kind === "video" ? it.previewUrl : it.previewUrl || it.url;
                  return (
                    <button
                      key={it.id ?? `${it.url}-${i}`}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => onIndexChange(i)}
                      title={it.name || `Файл ${i + 1}`}
                      className={cn(
                        "relative h-12 w-12 shrink-0 overflow-hidden rounded-md border transition",
                        active ? "border-sky-400 ring-2 ring-sky-400" : "border-white/20 opacity-65 hover:opacity-100",
                      )}
                    >
                      {thumb ? (
                        <img src={thumb} alt="" className="h-full w-full object-cover" />
                      ) : it.kind === "video" ? (
                        <video src={`${it.playUrl ?? it.url}#t=0.1`} preload="metadata" muted className="h-full w-full object-cover" />
                      ) : null}
                      {it.kind === "video" && (
                        <span aria-hidden className="absolute inset-0 flex items-center justify-center bg-black/30">
                          <Play className="h-4 w-4 fill-white text-white" />
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right panel on desktop (only when post is NOT published) */}
          {hasSidebar && panelOpen && (
            <div className="hidden h-full w-[380px] shrink-0 border-l border-border lg:block xl:w-[400px]">
              {sidebarContent}
            </div>
          )}

          {/* Mobile slide-over drawer for right panel */}
          {hasSidebar && mobilePanelOpen && (
            <div className="fixed inset-x-0 bottom-0 top-12 z-30 border-t border-border bg-background lg:hidden">
              {sidebarContent}
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
