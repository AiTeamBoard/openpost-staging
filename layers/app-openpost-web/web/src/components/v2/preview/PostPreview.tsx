import * as React from "react";
import { Monitor, Smartphone } from "lucide-react";
import { cn } from "@/lib/utils";
import type { PreviewAccount, PreviewMedia, PreviewMode, SocialNetwork } from "@/v2/types";
import { checkLimits, effectiveTextLimit, networkMeta, plainText, type PreviewKind } from "@/v2/networks";
import { FORMAT_META, formatLabel, formatLimits, previewKindFor, type VariantFormat } from "@/v2/formats";
import {
  ArticlePreview,
  StoryPreview,
  VideoNotePreview,
  VideoPreview,
  GenericPreview,
  ListingPreview,
  OkPreview,
  ShortsPreview,
  TelegramPreview,
  VkPreview,
  type NetworkPreviewProps,
} from "./networks";
import { BlueskyPreview, DevtoPreview, FacebookPreview, HackerNewsPreview, InstagramPreview, ThreadsPreview } from "./platforms";
import { CharCounter, LimitWarnings, PreviewFrame } from "./parts";
import { MediaGalleryContext } from "../media/context";
import { supportsMarkdown } from "@/v2/markdown";

const RENDERERS: Record<PreviewKind, React.ComponentType<NetworkPreviewProps>> = {
  telegram: TelegramPreview,
  vk: VkPreview,
  ok: OkPreview,
  article: ArticlePreview,
  shorts: ShortsPreview,
  listing: ListingPreview,
  generic: GenericPreview,
  story: StoryPreview,
  video_note: VideoNotePreview,
  video: VideoPreview,
  bluesky: BlueskyPreview,
  threads: ThreadsPreview,
  instagram: InstagramPreview,
  facebook: FacebookPreview,
  hackernews: HackerNewsPreview,
  devto: DevtoPreview,
};

const SURFACES: Record<PreviewKind, string> = {
  telegram: "bg-gradient-to-b from-sky-100 to-emerald-50",
  vk: "bg-slate-100",
  ok: "bg-orange-50/60",
  article: "bg-stone-100",
  shorts: "bg-slate-950",
  listing: "bg-slate-100",
  generic: "bg-slate-50",
  story: "bg-slate-950",
  video_note: "bg-gradient-to-b from-sky-100 to-emerald-50",
  video: "bg-slate-100",
  bluesky: "bg-slate-100",
  threads: "bg-slate-100",
  instagram: "bg-slate-100",
  facebook: "bg-[#f0f2f5]",
  hackernews: "bg-[#f6f6ef]",
  devto: "bg-[#f5f5f5]",
};

export interface PostPreviewProps {
  network: SocialNetwork | string;
  /** What the variant is: post (default), short, video, story, video_note — picks the mockup and limits. */
  format?: VariantFormat;
  /** Variant/revision body. Markdown is rendered on supported platforms. */
  content: string | null | undefined;
  title?: string | null;
  media?: PreviewMedia[];
  mode?: PreviewMode;
  /** Who posts. Defaults to «Мой проект». Listing cards also read address/hours/rating. */
  account?: PreviewAccount;
  /** Scheduled or published time (ISO), shown as the post date. */
  date?: string | null;
  /** Show counter + limit warnings under the mockup (default true). */
  showLimits?: boolean;
  className?: string;
}

/**
 * `PostPreview(network, variant, mode)` from UI-v2 «Предпросмотры». Picks the mockup for the
 * network, applies its limits (fold, counter, over-limit highlight, warnings).
 */
export function PostPreview({
  network,
  format = "post",
  content,
  title,
  media = [],
  mode = "mobile",
  account = { name: "Мой проект" },
  date = null,
  showLimits = true,
  className,
}: PostPreviewProps) {
  const meta = networkMeta(network);
  const text = React.useMemo(
    () => supportsMarkdown(network) ? content ?? "" : plainText(content),
    [content, network],
  );
  const limit = effectiveTextLimit(network, media.length > 0, format);
  const issues = React.useMemo(() => checkLimits(network, { content: text, title, media }, format), [network, text, title, media, format]);
  const kind = previewKindFor(network, format);
  const Renderer = RENDERERS[kind];
  const maxMedia = formatLimits(network, format).media;
  const FormatIcon = FORMAT_META[format].icon;

  return (
    <PreviewFrame
      mode={mode}
      label={`Предпросмотр: ${meta.label}${format === "post" ? "" : ` · ${formatLabel(network, format)}`}, ${mode === "mobile" ? "мобильный" : "десктоп"}`}
      surfaceClassName={SURFACES[kind]}
      className={className}
      footer={
        showLimits ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                {meta.label}
                {format !== "post" && (
                  <>
                    {" · "}
                    <FormatIcon className="h-3 w-3" aria-hidden />
                    {formatLabel(network, format)}
                  </>
                )}
                {media.length > 0 && maxMedia !== undefined && (
                  <>
                    {" · медиа "}
                    <span className={cn("tabular-nums", media.length > maxMedia && "font-semibold text-red-700 dark:text-red-300")}>
                      {media.length} / {maxMedia}
                    </span>
                  </>
                )}
              </span>
              <CharCounter text={text} limit={limit} />
            </div>
            <LimitWarnings issues={issues} />
          </div>
        ) : undefined
      }
    >
      <MediaGalleryContext.Provider value={media}>
        <Renderer
          network={network}
          text={text}
          title={title ?? ""}
          media={media}
          mode={mode}
          account={account}
          date={date}
          limit={limit}
        />
      </MediaGalleryContext.Provider>
    </PreviewFrame>
  );
}

export interface PreviewModeToggleProps {
  value: PreviewMode;
  onChange: (mode: PreviewMode) => void;
  className?: string;
}

/** [📱][🖥] switch above the preview. */
export function PreviewModeToggle({ value, onChange, className }: PreviewModeToggleProps) {
  const items: Array<{ mode: PreviewMode; label: string; Icon: React.ElementType }> = [
    { mode: "mobile", label: "Мобильный", Icon: Smartphone },
    { mode: "desktop", label: "Десктоп", Icon: Monitor },
  ];
  return (
    <div role="radiogroup" aria-label="Вид предпросмотра" className={cn("inline-flex rounded-lg bg-muted p-0.5", className)}>
      {items.map(({ mode, label, Icon }) => (
        <button
          key={mode}
          type="button"
          role="radio"
          aria-checked={value === mode}
          title={label}
          onClick={() => onChange(mode)}
          className={cn(
            "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            value === mode ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
          )}
        >
          <Icon className="h-3.5 w-3.5" aria-hidden />
          <span className="sr-only sm:not-sr-only">{label}</span>
        </button>
      ))}
    </div>
  );
}

export interface PostPreviewPanelProps extends Omit<PostPreviewProps, "mode"> {
  defaultMode?: PreviewMode;
  /** Controlled mode (optional). */
  mode?: PreviewMode;
  onModeChange?: (mode: PreviewMode) => void;
}

/** Preview with its own mobile/desktop switch — the right half of the editor. */
export function PostPreviewPanel({ defaultMode = "mobile", mode, onModeChange, ...props }: PostPreviewPanelProps) {
  const [inner, setInner] = React.useState<PreviewMode>(defaultMode);
  const current = mode ?? inner;
  const change = (m: PreviewMode) => {
    setInner(m);
    onModeChange?.(m);
  };
  return (
    <div className="space-y-3">
      <div className="flex justify-center">
        <PreviewModeToggle value={current} onChange={change} />
      </div>
      <PostPreview {...props} mode={current} />
    </div>
  );
}
