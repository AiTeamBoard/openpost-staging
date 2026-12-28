/*
 * «Формат по каналам»: what each chosen platform gets (пост, Reels, сторис…). A topic suggests it; without
 * a topic nothing is marked and the agent decides. Stored as account id → VariantFormat.
 */
import { cn } from "@/lib/utils";
import { NetworkIcon } from "@/components/v2";
import { formatLabel, formatsOfNetwork, type VariantFormat } from "@/v2/formats";

/** The human's own picks; null = they unmarked it. Accounts absent here follow the topic. */
export type FormatPicks = Record<string, VariantFormat | null>;

export interface FormatAccount {
  id: string;
  name: string;
  socialNetwork: string;
  url?: string | null;
  formats?: string[] | null;
}

const TEXTUAL = ["text", "image", "carousel", "article", "poll", "thread"];

/** The platform's format for the topic's content formats; null without any. */
function suggested(account: FormatAccount, topicFormats: string[]): VariantFormat | null {
  if (!topicFormats.length) return null;
  const has = formatsOfNetwork(account.socialNetwork, account.formats);
  const wanted: VariantFormat[] = topicFormats.some((f) => TEXTUAL.includes(f))
    ? ["post"]
    : topicFormats.includes("video")
      ? ["short", "video"]
      : topicFormats.includes("story")
        ? ["story"]
        : ["video_note"];
  return has.find((f) => wanted.includes(f)) ?? has[0];
}

/** What is marked now, for the selected platforms only. */
export function channelFormats(
  accounts: FormatAccount[], selected: string[], topicFormats: string[], picks: FormatPicks,
  typeFormats: Record<string, VariantFormat[]> = {},
): Record<string, VariantFormat> {
  const out: Record<string, VariantFormat> = {};
  for (const a of accounts) {
    if (!selected.includes(a.id)) continue;
    const allowed = formatsOfNetwork(a.socialNetwork, a.formats);
    const configured = typeFormats[a.id]?.find((format) => allowed.includes(format));
    const value = a.id in picks ? picks[a.id] ?? configured : configured ?? suggested(a, topicFormats);
    if (value && allowed.includes(value)) out[a.id] = value;
  }
  return out;
}

export function ChannelFormats({
  accounts,
  selected,
  value,
  onPick,
  hint = "Где ничего не отмечено, формат выберет агент.",
}: {
  accounts: FormatAccount[];
  selected: string[];
  value: Record<string, VariantFormat>;
  onPick: (accountId: string, format: VariantFormat | null) => void;
  hint?: string;
}) {
  const rows = accounts.filter((a) => selected.includes(a.id));
  if (!rows.length) return <p className="text-xs text-muted-foreground">Сначала выберите площадки.</p>;
  return (
    <div className="space-y-1.5">
      {rows.map((a) => (
        <div key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1" role="group" aria-label={`Формат: ${a.name}`}>
          <span className="inline-flex w-56 max-w-full items-center gap-1.5 text-sm">
            <NetworkIcon network={a.socialNetwork} url={a.url} size="sm" decorative className="rounded-full" />
            <span className="truncate" title={a.name}>
              {a.name}
            </span>
          </span>
          <span className="flex flex-wrap gap-1.5">
            {formatsOfNetwork(a.socialNetwork, a.formats).map((f) => {
              const on = value[a.id] === f;
              return (
                <button
                  key={f}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onPick(a.id, on ? null : f)}
                  className={cn(
                    "inline-flex h-7 items-center rounded-full border px-3 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    on ? "border-primary bg-primary/10 font-medium ring-1 ring-primary" : "hover:bg-accent",
                  )}
                >
                  {formatLabel(a.socialNetwork, f)}
                </button>
              );
            })}
          </span>
        </div>
      ))}
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}
