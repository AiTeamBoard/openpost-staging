// What adminizer's chat module takes from the page instead of bundling: React, ReactDOM, a few lucide icons and the
// shadcn components, as `window.React`, `window.ReactDOM`, `window.LucideReact`, `window.UIComponents`.
// Adminizer's own app sets them in its entry; here they are set right before the module is imported, so nothing
// of this weighs on the pages that never open the assistant.
import * as React from "react";
import * as ReactDOM from "react-dom";
import { cva, type VariantProps } from "class-variance-authority";
import {
  AlertCircleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  BookOpen,
  BotIcon,
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  FileText,
  HistoryIcon,
  Loader2Icon,
  LoaderIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SquareIcon,
  SquareSlashIcon,
  TriangleAlertIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { AGENT_SCOPE, HOST_COMPONENTS, HOST_ICONS } from "./agentSource";

// ---- the two shadcn components this site does not have ----------------------------------------

export const Avatar = React.forwardRef<HTMLSpanElement, React.HTMLAttributes<HTMLSpanElement>>(({ className, ...props }, ref) => (
  <span ref={ref} className={cn("relative flex h-10 w-10 shrink-0 overflow-hidden rounded-full", className)} {...props} />
));
Avatar.displayName = "Avatar";

export const AvatarImage = React.forwardRef<HTMLImageElement, React.ImgHTMLAttributes<HTMLImageElement>>(({ className, alt = "", ...props }, ref) => (
  <img ref={ref} alt={alt} className={cn("aspect-square h-full w-full", className)} {...props} />
));
AvatarImage.displayName = "AvatarImage";

export const AvatarFallback = React.forwardRef<HTMLSpanElement, React.HTMLAttributes<HTMLSpanElement>>(({ className, ...props }, ref) => (
  <span ref={ref} className={cn("flex h-full w-full items-center justify-center rounded-full bg-muted", className)} {...props} />
));
AvatarFallback.displayName = "AvatarFallback";

const badgeVariants = cva(
  "inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground hover:bg-primary/80",
        secondary: "border-transparent bg-secondary text-secondary-foreground hover:bg-secondary/80",
        destructive: "border-transparent bg-destructive text-destructive-foreground hover:bg-destructive/80",
        outline: "text-foreground",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export function Badge({ className, variant, ...props }: React.HTMLAttributes<HTMLDivElement> & VariantProps<typeof badgeVariants>) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

/** A dialog is rendered in a portal, outside the chat's subtree: its content carries the scope itself. */
const AgentDialogContent = React.forwardRef<React.ElementRef<typeof DialogContent>, React.ComponentPropsWithoutRef<typeof DialogContent>>((props, ref) => (
  <DialogContent ref={ref} {...{ [AGENT_SCOPE]: "" }} {...props} />
));
AgentDialogContent.displayName = "AgentDialogContent";

// ---- registration -----------------------------------------------------------------------------

declare global {
  interface Window {
    React?: unknown;
    ReactDOM?: unknown;
    LucideReact?: unknown;
    UIComponents?: unknown;
    /** Adminizer's panel prefix; the chat adds it to every link it opens. Empty here: links are the site's own. */
    routePrefix?: string;
  }
}

const ICONS: Record<(typeof HOST_ICONS)[number], unknown> = {
  AlertCircleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  BookOpen,
  BotIcon,
  BrainIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  FileText,
  HistoryIcon,
  Loader2Icon,
  LoaderIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SquareIcon,
  SquareSlashIcon,
  TriangleAlertIcon,
  XCircleIcon,
  XIcon,
};

const COMPONENTS: Record<(typeof HOST_COMPONENTS)[number], unknown> = {
  Avatar,
  AvatarFallback,
  AvatarImage,
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Dialog,
  DialogContent: AgentDialogContent,
  DialogTitle,
  DialogTrigger,
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
};

/** Idempotent; browser only. Must run before the chat module is evaluated: it reads these at load time. */
export function registerHostGlobals(): void {
  if (typeof window === "undefined") return;
  window.React = React;
  window.ReactDOM = ReactDOM;
  window.LucideReact = ICONS;
  window.UIComponents = COMPONENTS;
  // The chat prefixes the links it opens with adminizer's route prefix; on this site they are plain paths.
  window.routePrefix = "";
}
