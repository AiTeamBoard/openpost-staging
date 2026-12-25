import * as React from "react";
import type { PreviewMedia, VariantStatus } from "@/v2/types";

export interface MediaViewerMeta {
  /** Short subtitle (source · size · mime · date), e.g. in Media Library. */
  description?: string;
  generationPrompt?: string | null;
  onDelete?: () => void;
  deleteDisabled?: boolean;
  deleteDisabledTitle?: string;
}

export interface MediaViewerItem {
  id?: string;
  url: string;
  /** Light copy for video playback when available. */
  playUrl?: string;
  /** Original full-quality download URL. */
  downloadUrl?: string;
  previewUrl?: string | null;
  kind: "image" | "video";
  name?: string;
  size?: number;
  width?: number;
  height?: number;
  /** Optional per-item variant link (e.g. Media Library files linked to a variant). */
  variantId?: string | null;
  projectId?: string | null;
  meta?: MediaViewerMeta;
}

export interface MediaViewerPublicationContext {
  projectId: string;
  publicationId?: string | null;
  variantId: string;
  /** Known variant status (lightbox also fetches fresh variant state). */
  status?: VariantStatus | string;
  /** Override destination for «Перейти в редактор». */
  editorHref?: string;
  /** Override action when clicking «Перейти в редактор» (e.g. already inside PublicationEditor). */
  onOpenEditor?: (item: MediaViewerItem) => void;
  /** Label override for the editor button. */
  editorLabel?: string;
  /** Optional secondary shortcut (e.g. open full video timeline / images tab inside PublicationEditor). */
  onOpenMediaTab?: (item: MediaViewerItem) => void;
  mediaTabLabel?: string;
  /** Called after adding/updating/deleting/sending edits so host screen refreshes immediately. */
  onMutated?: () => Promise<void> | void;
  userNames?: Record<string, string>;
  workerNames?: Record<string, string>;
  /** Hide the edits/editor sidebar explicitly (e.g. screenshots of published posts). */
  hideEdits?: boolean;
}

export interface MediaViewerRequest {
  items: MediaViewerItem[];
  index?: number;
  publication?: MediaViewerPublicationContext | null;
  meta?: MediaViewerMeta;
  onIndexChange?: (index: number, item: MediaViewerItem) => void;
  onClose?: () => void;
}

export interface MediaViewerContextValue {
  openMedia: (request: MediaViewerRequest) => void;
  closeMedia: () => void;
  isOpen: boolean;
}

/** Provides publication/variant info to any nested PostPreview / MediaThumb / ContentEditor / RevisionDiff. */
export const MediaPublicationContext = React.createContext<MediaViewerPublicationContext | null>(null);

/** Provides the sibling media items of a post/grid so clicking one tile browses the whole gallery. */
export const MediaGalleryContext = React.createContext<PreviewMedia[] | null>(null);

/** Global fullscreen media lightbox controller. */
export const MediaViewerContext = React.createContext<MediaViewerContextValue | null>(null);

export function useMediaViewer(): MediaViewerContextValue | null {
  return React.useContext(MediaViewerContext);
}

/** Converts a PreviewMedia item to a viewable lightbox item (images and videos only). */
export function toViewerItem(m: PreviewMedia): MediaViewerItem | null {
  if (m.kind !== "image" && m.kind !== "video") return null;
  if (!m.url && !m.previewUrl) return null;
  return {
    id: m.id,
    url: m.url || m.previewUrl || "",
    playUrl: m.playUrl,
    downloadUrl: m.downloadUrl,
    previewUrl: m.previewUrl,
    kind: m.kind,
    name: m.name,
    size: m.size,
    width: m.width,
    height: m.height,
  };
}

/** Statuses where a human can add/edit review notes (matches ImageReview / VideoReview / PublicationEditor). */
export const REVIEWABLE_STATUSES = new Set<string>(["draft", "generating", "pending_review", "changes_requested", "approved"]);

/** Right edits+editor sidebar is shown only when the post is NOT published. */
export function shouldShowPublicationSidebar(status: string | null | undefined, hideEdits?: boolean): boolean {
  if (hideEdits) return false;
  if (!status) return false;
  return status !== "published";
}

// ---- pure zoom/pan math -------------------------------------------------------------------

export const MIN_ZOOM = 1;
export const MAX_IMAGE_ZOOM = 8;
export const MAX_VIDEO_ZOOM = 4;

export interface Point2D {
  x: number;
  y: number;
}

export interface ZoomState {
  scale: number;
  offset: Point2D;
}

export function clampZoom(value: number, maxZoom = MAX_IMAGE_ZOOM): number {
  if (!Number.isFinite(value)) return MIN_ZOOM;
  return Math.min(maxZoom, Math.max(MIN_ZOOM, Math.round(value * 100) / 100));
}

/** Zoom toward a screen point relative to the stage center so the pixel under the cursor stays put. */
export function zoomTowardPoint(params: {
  state: ZoomState;
  nextScale: number;
  point: Point2D;
  center: Point2D;
  maxZoom?: number;
}): ZoomState {
  const target = clampZoom(params.nextScale, params.maxZoom ?? MAX_IMAGE_ZOOM);
  if (target <= MIN_ZOOM + 0.001) {
    return { scale: MIN_ZOOM, offset: { x: 0, y: 0 } };
  }
  const ratio = target / params.state.scale;
  const mx = params.point.x - params.center.x;
  const my = params.point.y - params.center.y;
  return {
    scale: target,
    offset: {
      x: mx - (mx - params.state.offset.x) * ratio,
      y: my - (my - params.state.offset.y) * ratio,
    },
  };
}

export function nextZoomStep(current: number, dir: 1 | -1, maxZoom = MAX_IMAGE_ZOOM): number {
  const factor = dir > 0 ? 1.4 : 1 / 1.4;
  const next = current * factor;
  if (dir < 0 && next < 1.12) return 1;
  return clampZoom(next, maxZoom);
}
