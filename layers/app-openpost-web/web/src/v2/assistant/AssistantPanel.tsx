import * as React from "react";
import { Sparkles, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { AgentView, useAssistantAgent } from "./AgentView";
import { clampPanelWidth } from "./agentSource";

/**
 * The assistant as a panel on the right of every screen, made after adminizer's own (its AiAssistantViewport / Panel /
 * Toggle): a sparkles button in the header opens it, the page narrows to make room, the edge can be dragged, and
 * below 768px it covers the screen. The chat inside is adminizer's own module (AgentView).
 */

const OPEN_KEY = "openpost.assistant.open";
const WIDTH_KEY = "openpost.assistant.panelWidth";
const DEFAULT_WIDTH = "25vw";
const MOBILE_BELOW = 768;
const MARGIN_TRANSITION = "margin-right 300ms ease-in-out";

interface PanelContextValue {
  open: boolean;
  openPanel: () => void;
  closePanel: () => void;
  toggle: () => void;
  /** CSS width of the panel on wide screens. */
  width: string;
  resizing: boolean;
  mobile: boolean;
  animate: boolean;
  startResize: (event: React.PointerEvent<HTMLDivElement>) => void;
}

const PanelContext = React.createContext<PanelContextValue | null>(null);

export function useAssistantPanel(): PanelContextValue | null {
  return React.useContext(PanelContext);
}

function readStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null; // storage can be unavailable (private mode)
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* see readStorage */
  }
}

export function AssistantProvider({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const [customWidth, setCustomWidth] = React.useState<number | null>(null);
  const [resizing, setResizing] = React.useState(false);
  const [mobile, setMobile] = React.useState(false);
  const [animate, setAnimate] = React.useState(false);
  const restored = React.useRef(false);
  // A click can be replayed during hydration, before the restore below runs: what the person just chose wins.
  const touched = React.useRef(false);

  // What was open last time comes back after hydration (the server cannot know), and only then do transitions start,
  // so a restored panel does not slide in on every page load.
  React.useEffect(() => {
    if (!touched.current) setOpen(readStorage(OPEN_KEY) === "true");
    const stored = Number(readStorage(WIDTH_KEY));
    if (Number.isFinite(stored) && stored > 0) setCustomWidth(clampPanelWidth(stored, window.innerWidth));
    setMobile(window.innerWidth < MOBILE_BELOW);
    restored.current = true;
    const frame = window.requestAnimationFrame(() => setAnimate(true));
    return () => window.cancelAnimationFrame(frame);
  }, []);

  React.useEffect(() => {
    if (restored.current) writeStorage(OPEN_KEY, String(open));
  }, [open]);

  React.useEffect(() => {
    if (customWidth !== null) writeStorage(WIDTH_KEY, String(customWidth));
  }, [customWidth]);

  React.useEffect(() => {
    const onResize = () => {
      setMobile(window.innerWidth < MOBILE_BELOW);
      setCustomWidth((width) => (width === null ? width : clampPanelWidth(width, window.innerWidth)));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const startResize = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (window.innerWidth < MOBILE_BELOW) return;
      event.preventDefault();
      const startX = event.clientX;
      const startWidth = customWidth ?? window.innerWidth * 0.25;
      const previousUserSelect = document.body.style.userSelect;
      document.body.style.userSelect = "none";
      setResizing(true);
      const move = (e: PointerEvent) => setCustomWidth(Math.round(clampPanelWidth(startWidth + startX - e.clientX, window.innerWidth)));
      const stop = () => {
        document.body.style.userSelect = previousUserSelect;
        setResizing(false);
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", stop);
        document.removeEventListener("pointercancel", stop);
      };
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", stop);
      document.addEventListener("pointercancel", stop);
    },
    [customWidth],
  );

  const value = React.useMemo<PanelContextValue>(
    () => ({
      open,
      openPanel: () => {
        touched.current = true;
        setOpen(true);
      },
      closePanel: () => {
        touched.current = true;
        setOpen(false);
      },
      toggle: () => {
        touched.current = true;
        setOpen((current) => !current);
      },
      width: customWidth === null ? DEFAULT_WIDTH : `${customWidth}px`,
      resizing,
      mobile,
      animate,
      startResize,
    }),
    [open, customWidth, resizing, mobile, animate, startResize],
  );

  return (
    <PanelContext.Provider value={value}>
      {children}
      <AssistantPanel />
    </PanelContext.Provider>
  );
}

/** The shell's frame: it gives up the right edge to the panel while it is open (not on phones — there it covers). */
export function AssistantViewport({ className, children }: { className?: string; children: React.ReactNode }) {
  const panel = useAssistantPanel();
  const shifted = Boolean(panel?.open && !panel.mobile);
  return (
    <div
      className={className}
      style={{ marginRight: shifted ? panel?.width : 0, transition: panel?.animate && !panel.resizing ? MARGIN_TRANSITION : undefined }}
    >
      {children}
    </div>
  );
}

/** The sparkles button in the header: opens and closes the panel. */
export function AssistantToggle() {
  const panel = useAssistantPanel();
  if (!panel) return null;
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className={cn("h-9 w-9 shrink-0", panel.open && "text-primary")}
            onClick={panel.toggle}
            aria-label="Ассистент"
            aria-expanded={panel.open}
            aria-controls="ai-assistant-panel"
          >
            <Sparkles className="h-5 w-5" aria-hidden />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">Ассистент</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

function AssistantPanel() {
  const panel = useAssistantPanel();
  const open = Boolean(panel?.open);
  const { state, retry } = useAssistantAgent(open);
  if (!panel) return null;

  const closeButton = (
    <Button variant="ghost" size="icon" className="h-8 w-8" onClick={panel.closePanel} aria-label="Закрыть ассистента">
      <X className="h-4 w-4" aria-hidden />
    </Button>
  );
  // A closed panel stays in the page (the chat keeps its thread) but is out of reach: not focusable, not clickable.
  const hidden = open ? {} : ({ inert: "" } as Record<string, unknown>);

  return (
    <aside
      id="ai-assistant-panel"
      aria-label="Чат с ассистентом"
      aria-hidden={!open}
      {...hidden}
      className={cn(
        "fixed inset-y-0 right-0 z-[60] flex h-full flex-col border-l bg-card text-card-foreground shadow-xl",
        "w-full md:w-[var(--ai-panel-width)]",
        panel.animate && !panel.resizing && "transition-transform duration-300 ease-in-out",
        open ? "translate-x-0" : "translate-x-full pointer-events-none",
      )}
      style={{ ["--ai-panel-width" as string]: panel.width }}
    >
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Изменить ширину панели"
        className="absolute -left-2 top-0 z-10 hidden h-full w-4 cursor-col-resize touch-none md:block"
        onPointerDown={panel.startResize}
      />
      <AgentView state={state} retry={retry} layout="panel" headerActions={closeButton} />
    </aside>
  );
}
