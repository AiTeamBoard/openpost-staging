/**
 * Adminizer ships its chat as one ES module (`<routePrefix>/assets/ai-assistant/agent.es.js`) with its own CSS inside.
 * That CSS reads the shadcn colour tokens as WHOLE colours — `background-color: var(--primary)` — while this site
 * keeps them as «H S% L%» triplets for Tailwind's `hsl(var(--primary))`. One name cannot be both, and the site's own
 * components sit inside the chat, so neither side may give way.
 *
 * So the module's references are renamed to a namespace of their own (`--ai-primary`) before it is imported, and
 * index.css defines `--ai-*` as whole colours from the site's tokens (light, dark and `.theme-light` follow for free).
 */

/** The shadcn colour tokens the agent's CSS uses (everything else, like `--radius`, is the same on both sides). */
export const COLOR_TOKENS = [
  "background",
  "foreground",
  "card",
  "card-foreground",
  "popover",
  "popover-foreground",
  "primary",
  "primary-foreground",
  "secondary",
  "secondary-foreground",
  "muted",
  "muted-foreground",
  "accent",
  "accent-foreground",
  "destructive",
  "destructive-foreground",
  "border",
  "input",
  "ring",
] as const;

/** The attribute that marks the subtree the chat's stylesheet is confined to, and the id of the `<style>` it injects. */
export const AGENT_SCOPE = "data-ai-scope";
export const AGENT_STYLE_ID = "adminizer-ai-assistant-styles";

/** The prefix index.css defines the whole-colour tokens under. */
export const AGENT_TOKEN_PREFIX = "--ai-";

const TOKEN_REFERENCE = new RegExp(`var\\(--(${COLOR_TOKENS.join("|")})(?=[,)\\s])`, "g");

/**
 * `var(--primary)` → `var(--ai-primary)` everywhere in the module's source: its stylesheet and any inline style.
 * The lookahead keeps `--primary-foreground` and unrelated names (`--primary-x`, `--border-width`) apart.
 */
export function namespaceTokens(source: string): string {
  return source.replace(TOKEN_REFERENCE, `var(${AGENT_TOKEN_PREFIX}$1`);
}

/** The panel's width rules, as adminizer's own viewport has them: a quarter of the window by default, up to 55%. */
export const PANEL_MIN_RATIO = 0.25;
export const PANEL_MAX_RATIO = 0.55;

export function clampPanelWidth(width: number, windowWidth: number): number {
  const min = Math.round(windowWidth * PANEL_MIN_RATIO);
  const max = Math.round(windowWidth * PANEL_MAX_RATIO);
  return Math.min(max, Math.max(min, width));
}

/** What the module reads off `window.LucideReact` / `window.UIComponents` (hostGlobals.tsx must provide exactly these). */
export const HOST_ICONS = [
  "AlertCircleIcon",
  "ArrowDownIcon",
  "ArrowUpIcon",
  "BookOpen",
  "BotIcon",
  "BrainIcon",
  "CheckIcon",
  "ChevronDownIcon",
  "ChevronRightIcon",
  "CopyIcon",
  "FileText",
  "HistoryIcon",
  "Loader2Icon",
  "LoaderIcon",
  "PlusIcon",
  "RefreshCwIcon",
  "RotateCcwIcon",
  "SquareIcon",
  "SquareSlashIcon",
  "TriangleAlertIcon",
  "XCircleIcon",
  "XIcon",
] as const;

export const HOST_COMPONENTS = [
  "Avatar",
  "AvatarFallback",
  "AvatarImage",
  "Badge",
  "Button",
  "Collapsible",
  "CollapsibleContent",
  "CollapsibleTrigger",
  "Dialog",
  "DialogContent",
  "DialogTitle",
  "DialogTrigger",
  "Tooltip",
  "TooltipContent",
  "TooltipProvider",
  "TooltipTrigger",
] as const;

/** The names a module's source takes from the page's globals — the test compares them with the lists above. */
export function hostNamesUsedBy(source: string): { icons: string[]; components: string[] } {
  const names = (global: string) => [...new Set([...source.matchAll(new RegExp(`window\\.${global}\\.([A-Za-z0-9_]+)`, "g"))].map((m) => m[1]))].sort();
  return { icons: names("LucideReact"), components: names("UIComponents") };
}
