/*
 * «Картинки»: review of a variant's pictures (covers, post images). The human marks the picture —
 * a spot or an area «нарисуй тут…», the whole picture / background, a text to write here (with
 * style), a file to put here — and sends the open marks to the agent (= На доработку). The same notes
 * as the video review (openpost.video.notes.*), without a timeline.
 */
import { asId, setUrlModels, setUrlParams, urlId } from "@/v2/url";
import * as React from "react";
import { ImageOff, Maximize2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "@/components/ui/sonner";
import { Button } from "@/components/ui/button";
import { MediaPublicationContext, ShareButton, useMediaViewer } from "@/components/v2";
import { toPreviewMedia } from "@/v2/types";
import { toViewerItem, type MediaViewerItem } from "@/components/v2/media/context";
import { errorMessage, videoNoteMutations, type GMedia, type GVariantFull, type GVideoNote, type VideoNoteInput, type VideoNoteKind, type VideoNoteProps } from "../api";
import { EmptyState } from "../ui";
import { DEFAULT_PROPS, NotesPanel, type NoteDraft } from "./NotesPanel";

const REVIEWABLE = new Set(["draft", "generating", "pending_review", "changes_requested", "approved"]);

export const imagesOfVariant = (v: GVariantFull): GMedia[] => (v.currentRevision?.media ?? v.media).filter((m) => m.kind === "image");

export function hasImages(v: GVariantFull): boolean {
  return imagesOfVariant(v).length > 0;
}

/** Marks on pictures of this variant. */
export function imageNotesOf(v: GVariantFull): GVideoNote[] {
  return (v.videoNotes ?? []).filter((n) => n.mediaKind === "image");
}

export interface ImageReviewProps {
  variant: GVariantFull;
  projectId: string;
  userNames: Record<string, string>;
  workerNames: Record<string, string>;
  reload: () => Promise<void>;
  header?: React.ReactNode;
  /** Open this image first (e.g. from lightbox / preview). */
  focusMediaId?: string | null;
  onSendEdits?: (comment: string, allPlatforms?: boolean) => Promise<void>;
  sendDisabledReason?: string | null;
}

type Point = { x: number; y: number };

const pct = (v: number) => Math.round(Math.min(100, Math.max(0, v)) * 10) / 10;

export function ImageReview({ variant, projectId, userNames, workerNames, reload, header, focusMediaId, onSendEdits, sendDisabledReason }: ImageReviewProps) {
  const viewer = useMediaViewer();
  const publicationCtx = React.useContext(MediaPublicationContext);
  const images = imagesOfVariant(variant);
  const notes = React.useMemo(() => imageNotesOf(variant), [variant]);
  const [imageId, setImageId] = React.useState<string | null>(() => {
    if (focusMediaId && images.some((m) => m.id === focusMediaId)) return focusMediaId;
    const note = notes.find((n) => n.id === urlId("note"));
    const linked = note?.mediaId ?? asId(new URLSearchParams(window.location.search).get("image"));
    return images.find((m) => m.id === linked)?.id ?? images[0]?.id ?? null;
  });
  React.useEffect(() => {
    if (focusMediaId && images.some((m) => m.id === focusMediaId)) setImageId(focusMediaId);
  }, [focusMediaId, images]);
  const image = images.find((m) => m.id === imageId) ?? images[0] ?? null;
  const [draft, setDraft] = React.useState<NoteDraft | null>(null);
  const [selectedId, setSelectedId] = React.useState<string | null>(() => notes.find((n) => n.id === urlId("note"))?.id ?? null);
  React.useEffect(() => {
    setUrlModels({ note: selectedId });
    setUrlParams({ image: image && image.id !== images[0]?.id ? image.id : null });
  }, [selectedId, image?.id, images[0]?.id]);
  const canEdit = REVIEWABLE.has(variant.status) && !!image;
  const readOnlyReason = !REVIEWABLE.has(variant.status) ? "Вариант уже утверждён к публикации или закрыт: правки не ставятся." : null;

  React.useEffect(() => {
    if (image == null && images.length) setImageId(images[0].id);
  }, [image, images]);

  // Number the marks of each picture in placing order: «1», «2»…; the whole picture = «фон».
  const labels = React.useMemo(() => {
    const out = new Map<string, string>();
    const counters = new Map<string, number>();
    for (const n of [...notes].sort((a, b) => a.id.localeCompare(b.id))) {
      if (n.kind === "comment" && n.props.fullFrame) {
        out.set(n.id, "фон");
        continue;
      }
      const key = n.mediaId ?? "";
      const next = (counters.get(key) ?? 0) + 1;
      counters.set(key, next);
      const onOther = images.length > 1 && n.mediaId != null ? ` · картинка ${images.findIndex((m) => m.id === n.mediaId) + 1 || "старая"}` : "";
      out.set(n.id, `${next}${onOther}`);
    }
    return out;
  }, [notes, images]);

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

  const newDraft = (kind: VideoNoteKind, props?: VideoNoteProps): NoteDraft => ({
    id: null,
    kind,
    startSec: 0,
    endSec: null,
    text: "",
    assetMediaId: null,
    asset: null,
    props: props ?? DEFAULT_PROPS[kind],
    shared: true,
  });

  const startNote = (kind: VideoNoteKind) => {
    if (!canEdit) return;
    setDraft(newDraft(kind));
    setSelectedId(null);
  };

  const saveDraft = async () => {
    if (!draft || !image) return;
    const input: VideoNoteInput = { text: draft.text.trim() || null, assetMediaId: draft.assetMediaId, props: draft.props, shared: draft.shared };
    let savedId = draft.id;
    await guard(async () => {
      if (draft.id == null) savedId = (await videoNoteMutations.add(variant.id, { ...input, kind: draft.kind, mediaId: image.id })).id;
      else await videoNoteMutations.update(draft.id, input);
    }, draft.id == null ? "Правка сохранена" : "Правка изменена");
    setDraft(null);
    if (savedId) setSelectedId(savedId);
  };

  const pickNote = (n: GVideoNote) => {
    setSelectedId(n.id);
    if (n.mediaId != null && images.some((m) => m.id === n.mediaId)) setImageId(n.mediaId);
  };

  const editNote = (n: GVideoNote) => {
    pickNote(n);
    setDraft({ id: n.id, kind: n.kind, startSec: 0, endSec: null, text: n.text ?? "", assetMediaId: n.assetMediaId, asset: n.asset, props: n.props, shared: n.shared });
  };

  /** A click / drag on the picture: positions the draft, or starts a new mark. */
  const onPlace = (a: Point, b: Point | null) => {
    if (!canEdit) return;
    const area = b && (Math.abs(b.x - a.x) > 2 || Math.abs(b.y - a.y) > 2);
    const centre = area ? { x: pct((a.x + b!.x) / 2), y: pct((a.y + b!.y) / 2) } : { x: pct(a.x), y: pct(a.y) };
    const size = area ? { w: pct(Math.abs(b!.x - a.x)), h: pct(Math.abs(b!.y - a.y)) } : {};
    if (!draft) {
      setDraft(newDraft("comment", { ...centre, ...size }));
      setSelectedId(null);
      return;
    }
    if (draft.kind === "comment") setDraft({ ...draft, props: { ...centre, ...size } });
    else if (draft.kind === "chunk") setDraft({ ...draft, props: { chunkId: draft.props.chunkId, ...centre } });
    else if (draft.kind === "text" || draft.kind === "image") setDraft({ ...draft, props: { ...draft.props, ...centre, ...(area && size.w ? { w: size.w } : {}), fullFrame: false } });
  };

  const visible = notes.filter((n) => n.mediaId === image?.id);
  const openCount = notes.filter((n) => n.status === "open").length;

  const openFullscreen = React.useCallback(() => {
    if (!viewer || !image) return;
    const list = images.map((m) => toViewerItem(toPreviewMedia(m))).filter((x): x is MediaViewerItem => x !== null);
    if (!list.length) return;
    const idx = Math.max(0, list.findIndex((x) => x.id === image.id));
    viewer.openMedia({
      items: list,
      index: idx,
      publication: publicationCtx ?? {
        projectId,
        publicationId: variant.publicationId,
        variantId: variant.id,
        status: variant.status,
        onMutated: reload,
        userNames,
        workerNames,
      },
    });
  }, [viewer, image, images, publicationCtx, projectId, variant.publicationId, variant.id, variant.status, reload, userNames, workerNames]);

  if (!image) {
    return (
      <div className="space-y-3 p-4">
        {header}
        <EmptyState title="В варианте нет картинок">Когда агент приложит обложку или картинку, здесь можно будет отметить, что на ней поменять.</EmptyState>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col gap-3 bg-muted/30 p-3">
      <div className="flex flex-wrap items-center gap-2">
        {header}
        {images.length > 1 && (
          <div className="ml-2 flex items-center gap-1.5" role="tablist" aria-label="Картинки варианта">
            {images.map((m, i) => {
              const open = notes.filter((n) => n.mediaId === m.id && n.status === "open").length;
              return (
                <button
                  key={m.id}
                  role="tab"
                  aria-selected={m.id === image.id}
                  onClick={() => setImageId(m.id)}
                  className={cn("relative h-10 w-10 overflow-hidden rounded border bg-card", m.id === image.id && "ring-2 ring-sky-500")}
                  title={`Картинка ${i + 1}: ${m.name}`}
                >
                  <img src={m.previewUrl ?? m.url} alt="" className="h-full w-full object-cover" />
                  {open > 0 && <span className="absolute right-0 top-0 rounded-bl bg-amber-500 px-1 text-[10px] text-white">{open}</span>}
                </button>
              );
            })}
          </div>
        )}
        <span className="ml-auto text-xs text-muted-foreground">
          {openCount > 0 ? `Открытых правок: ${openCount}` : "Кликните по картинке — метка, протяните — область"}
        </span>
        <ShareButton
          size="sm"
          className="h-8 gap-1.5 text-xs"
          url={() => {
            const url = new URL(window.location.href);
            url.searchParams.set("tab", "images");
            if (image && image.id !== images[0]?.id) url.searchParams.set("image", image.id);
            else url.searchParams.delete("image");
            return url.toString();
          }}
        />
        {viewer && (
          <Button type="button" variant="outline" size="sm" className="h-8 gap-1.5 text-xs" onClick={openFullscreen}>
            <Maximize2 className="h-3.5 w-3.5" aria-hidden />
            На весь экран
          </Button>
        )}
      </div>

      <div className="grid min-h-0 gap-3 lg:grid-cols-[minmax(320px,380px)_minmax(0,1fr)]">
        <NotesPanel
          mode="image"
          notes={notes}
          projectId={projectId}
          selectedId={selectedId}
          viewedRevisionId={variant.currentRevisionId}
          canEdit={canEdit}
          readOnlyReason={readOnlyReason}
          draft={draft}
          setDraft={setDraft}
          onSaveDraft={saveDraft}
          getTime={() => 0}
          duration={0}
          onPick={pickNote}
          onEdit={editNote}
          onNew={startNote}
          onNewBackground={() => {
            if (!canEdit) return;
            setDraft(newDraft("comment", { fullFrame: true }));
            setSelectedId(null);
          }}
          labelOf={(n) => labels.get(n.id) ?? "•"}
          userNames={userNames}
          workerNames={workerNames}
          onSendEdits={onSendEdits}
          sendDisabledReason={sendDisabledReason}
          thisPlatform={variant.account?.name ?? "этой площадки"}
          peers={variant.imagePeers ?? []}
          onDelete={(n) => guard(() => videoNoteMutations.remove(n.id), "Правка удалена")}
          onReopen={(n, c) => guard(() => videoNoteMutations.reopen(n.id, c || null), "Правка переоткрыта")}
          onResolve={(n, status, reply) => guard(() => videoNoteMutations.resolve(n.id, status, reply || null), "Правка закрыта")}
          onReply={(n, text) => guard(() => videoNoteMutations.reply(n.id, text))}
        />
        <MarkCanvas
          image={image}
          notes={visible}
          labels={labels}
          draft={draft}
          selectedId={selectedId}
          canEdit={canEdit}
          onPlace={onPlace}
          onPick={pickNote}
          onFullscreen={viewer ? openFullscreen : undefined}
        />
      </div>
    </div>
  );
}

// ---- the picture with its marks ------------------------------------------------------------------

function MarkCanvas({
  image,
  notes,
  labels,
  draft,
  selectedId,
  canEdit,
  onPlace,
  onPick,
  onFullscreen,
}: {
  image: GMedia;
  notes: GVideoNote[];
  labels: Map<string, string>;
  draft: NoteDraft | null;
  selectedId: string | null;
  canEdit: boolean;
  onPlace: (a: Point, b: Point | null) => void;
  onPick: (n: GVideoNote) => void;
  onFullscreen?: () => void;
}) {
  const boxRef = React.useRef<HTMLDivElement>(null);
  const [height, setHeight] = React.useState(0);
  const [failed, setFailed] = React.useState(false);
  const [drag, setDrag] = React.useState<{ a: Point; b: Point } | null>(null);

  React.useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setHeight(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const at = (e: React.PointerEvent): Point => {
    const r = boxRef.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * 100, y: ((e.clientY - r.top) / r.height) * 100 };
  };

  const marks = notes.map((n) => ({ key: String(n.id), note: n as GVideoNote | null, kind: n.kind, props: n.props, text: n.text, asset: n.asset, status: n.status, label: labels.get(n.id) ?? "•" }));
  if (draft) {
    const i = marks.findIndex((m) => m.key === String(draft.id));
    const item = { key: "draft", note: null, kind: draft.kind, props: draft.props, text: draft.text, asset: draft.asset, status: "open" as const, label: "новая" };
    if (i >= 0) marks[i] = { ...item, label: marks[i].label };
    else marks.push(item);
  }
  const background = marks.filter((m) => m.kind === "comment" && m.props.fullFrame);

  return (
    <div className="flex min-w-0 flex-col items-center gap-2">
      <div
        ref={boxRef}
        className={cn(
          "relative inline-block max-w-full touch-none select-none overflow-hidden rounded-md border bg-card",
          canEdit ? "cursor-crosshair" : onFullscreen ? "cursor-zoom-in" : "",
        )}
        onClick={(e) => {
          if (canEdit || !onFullscreen) return;
          if ((e.target as HTMLElement).closest("[data-mark], button")) return;
          onFullscreen();
        }}
        onPointerDown={(e) => {
          if (!canEdit || e.button !== 0) return;
          if ((e.target as HTMLElement).closest("[data-mark], button")) return;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          const p = at(e);
          setDrag({ a: p, b: p });
        }}
        onPointerMove={(e) => drag && setDrag({ ...drag, b: at(e) })}
        onPointerUp={() => {
          if (!drag) return;
          onPlace(drag.a, drag.b);
          setDrag(null);
        }}
      >
        {onFullscreen && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onFullscreen();
            }}
            title="Открыть на весь экран и увеличить"
            aria-label="Открыть на весь экран и увеличить"
            className="absolute right-2 top-2 z-10 inline-flex h-8 w-8 items-center justify-center rounded-full bg-black/65 text-white shadow hover:bg-black/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
          >
            <Maximize2 className="h-4 w-4" aria-hidden />
          </button>
        )}
        {failed ? (
          <div className="flex h-64 w-96 max-w-full flex-col items-center justify-center gap-2 text-sm text-muted-foreground">
            <ImageOff className="h-6 w-6" aria-hidden />
            Не удалось загрузить картинку
          </div>
        ) : (
          <img src={image.url} alt={image.name} draggable={false} onError={() => setFailed(true)} className="block max-h-[70vh] max-w-full" />
        )}

        {marks.map((m) => {
          const p = m.props;
          const selected = m.key === "draft" || (m.note && m.note.id === selectedId);
          const done = m.status !== "open";
          const tone = m.key === "draft" ? "border-sky-500 bg-sky-500" : done ? "border-emerald-500 bg-emerald-500" : "border-amber-500 bg-amber-500";
          const pick = () => m.note && onPick(m.note);
          if (m.kind === "comment" && p.fullFrame) return null;
          if (p.x == null || p.y == null) return null;
          const common = { "data-mark": true, onClick: pick, title: m.text ?? undefined };
          if (m.kind === "comment" && p.w != null && p.h != null) {
            return (
              <button
                key={m.key}
                type="button"
                {...common}
                className={cn("absolute border-2 border-dashed", tone.split(" ")[0], selected && "ring-2 ring-white", done && "opacity-60")}
                style={{ left: `${p.x - p.w / 2}%`, top: `${p.y - p.h / 2}%`, width: `${p.w}%`, height: `${p.h}%`, background: "rgba(245,158,11,0.10)" }}
              >
                <span className={cn("absolute -left-0.5 -top-0.5 rounded-br px-1 text-[11px] font-semibold text-white", tone.split(" ")[1])}>{m.label}</span>
              </button>
            );
          }
          if (m.kind === "comment" || m.kind === "chunk") {
            return (
              <button
                key={m.key}
                type="button"
                {...common}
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
                {...common}
                className={cn("absolute -translate-x-1/2 -translate-y-1/2 border border-dashed border-white/70 text-center leading-tight", selected && "ring-2 ring-sky-400", done && "opacity-60")}
                style={{
                  left: `${p.x}%`,
                  top: `${p.y}%`,
                  width: `${p.w ?? 80}%`,
                  fontSize: height ? `${((p.fontSize ?? 5) / 100) * height}px` : undefined,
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
                {...common}
                className={cn("absolute border border-dashed border-white/80", !full && "-translate-x-1/2 -translate-y-1/2", selected && "ring-2 ring-sky-400", done && "opacity-60")}
                style={full ? { inset: 0 } : { left: `${p.x}%`, top: `${p.y}%`, width: `${p.w ?? 30}%` }}
              >
                {m.asset ? (
                  <img src={m.asset.previewUrl ?? m.asset.url} alt={m.asset.name} draggable={false} className={cn("block w-full opacity-80", full && "h-full object-cover")} />
                ) : (
                  <span className="block bg-black/40 p-2 text-[11px] text-white">картинка не выбрана</span>
                )}
              </button>
            );
          }
          return null;
        })}

        {drag && (Math.abs(drag.b.x - drag.a.x) > 2 || Math.abs(drag.b.y - drag.a.y) > 2) && (
          <div
            className="pointer-events-none absolute border-2 border-dashed border-sky-500 bg-sky-500/10"
            style={{
              left: `${Math.min(drag.a.x, drag.b.x)}%`,
              top: `${Math.min(drag.a.y, drag.b.y)}%`,
              width: `${Math.abs(drag.b.x - drag.a.x)}%`,
              height: `${Math.abs(drag.b.y - drag.a.y)}%`,
            }}
          />
        )}

        {background.length > 0 && (
          <div className="pointer-events-none absolute bottom-1 left-1 right-1 flex flex-wrap gap-1">
            {background.map((m) => (
              <span key={m.key} className={cn("max-w-full truncate rounded px-1.5 py-0.5 text-[11px] text-white", m.key === "draft" ? "bg-sky-600" : m.status !== "open" ? "bg-emerald-600" : "bg-amber-600")}>
                Фон: {m.text || "…"}
              </span>
            ))}
          </div>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {image.name}
        {canEdit ? " · клик — метка, протянуть — область; для текста и вставки — клик туда, где они должны быть" : ""}
      </p>
    </div>
  );
}
