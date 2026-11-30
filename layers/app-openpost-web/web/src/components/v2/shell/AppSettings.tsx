// Interface settings at the bottom of the project menu (this browser only).
import { Monitor, Moon, SlidersHorizontal, Sun, type LucideIcon } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { setThemeMode, useThemeMode, type ThemeMode } from "@/lib/theme";
import { cn } from "@/lib/utils";

const THEMES: Array<{ value: ThemeMode; label: string; icon: LucideIcon }> = [
  { value: "light", label: "Светлая", icon: Sun },
  { value: "dark", label: "Тёмная", icon: Moon },
  { value: "auto", label: "Авто", icon: Monitor },
];

export function AppSettings() {
  const mode = useThemeMode();
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-sm text-foreground/80 transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden />
          <span className="truncate">Оформление</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        className="w-64 space-y-2 p-3"
        // Focus the chosen theme, not the first one.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement | null)?.querySelector<HTMLInputElement>("input:checked")?.focus();
        }}
      >
        <fieldset>
          <legend className="mb-2 text-sm font-semibold">Тема</legend>
          <div className="grid grid-cols-3 gap-1">
            {THEMES.map(({ value, label, icon: Icon }) => (
              <label
                key={value}
                className={cn(
                  "flex cursor-pointer flex-col items-center gap-1 rounded-md border px-1 py-2 text-xs focus-within:ring-2 focus-within:ring-ring",
                  mode === value ? "border-primary bg-primary/10 font-medium" : "hover:bg-accent",
                )}
              >
                <input type="radio" name="theme" value={value} checked={mode === value} onChange={() => setThemeMode(value)} className="sr-only" />
                <Icon className="h-4 w-4" aria-hidden />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
        <p className="text-xs text-muted-foreground">«Авто» повторяет тему системы. Настройка сохраняется в этом браузере.</p>
      </PopoverContent>
    </Popover>
  );
}
