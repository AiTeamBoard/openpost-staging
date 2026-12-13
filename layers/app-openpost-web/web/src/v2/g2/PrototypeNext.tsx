/* After the prototype: which of the waiting platforms to make next. Nothing starts until the human picks. */
import * as React from "react";
import { Button } from "@/components/ui/button";
import { NetworkIcon } from "@/components/v2";
import { cn } from "@/lib/utils";
import { continuePrototype, type GAccount, type GPublication } from "./api";

export function PrototypeNext({
  publication,
  accounts,
  onStart,
}: {
  publication: GPublication;
  accounts: GAccount[];
  onStart: (run: () => Promise<unknown>) => Promise<void>;
}) {
  const [picked, setPicked] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const state = publication.prototype;
  if (!state || (!state.waitingAccountIds.length && !state.queuedAccountIds.length)) return null;

  const find = (ids: string[]) => accounts.filter((a) => ids.includes(a.id));
  const waiting = find(state.waitingAccountIds);
  const queued = find(state.queuedAccountIds);
  const chosen = picked.filter((id) => state.waitingAccountIds.includes(id));

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      await onStart(() => continuePrototype(publication.id, chosen));
      setPicked([]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось создать задание");
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-2 border-b bg-card px-4 py-3 text-sm" aria-label="Следующие площадки">
      {!state.approved ? (
        <p className="text-muted-foreground">Остальные площадки ({waiting.length}) ждут: сначала утвердите прототип.</p>
      ) : (
        waiting.length > 0 && (
          <>
            <p className="font-medium">Прототип утверждён. Какие площадки делать следующими?</p>
            <div className="flex flex-wrap items-center gap-1.5">
              {waiting.map((a) => {
                const on = chosen.includes(a.id);
                return (
                  <button
                    key={a.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setPicked(on ? chosen.filter((x) => x !== a.id) : [...chosen, a.id])}
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-full border pl-1 pr-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      on ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-accent",
                    )}
                  >
                    <NetworkIcon network={a.socialNetwork} url={a.url} size="sm" decorative className="rounded-full" />
                    {a.name}
                  </button>
                );
              })}
              <Button size="sm" disabled={busy || !chosen.length} onClick={() => void start()}>
                Делать выбранные{chosen.length ? ` (${chosen.length})` : ""}
              </Button>
            </div>
          </>
        )
      )}
      {queued.length > 0 && <p className="text-muted-foreground">Уже в заданиях: {queued.map((a) => a.name).join(", ")}.</p>}
      {error && <p className="text-red-600 dark:text-red-400">{error}</p>}
    </section>
  );
}
