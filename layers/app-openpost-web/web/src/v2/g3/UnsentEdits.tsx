/* «Правки к отправке»: варианты на согласовании, у которых правки поставлены, но не отправлены агенту. Сверху списка заданий. */
import * as React from "react";
import { Loader2, Send, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { routes } from "@/v2/routes";
import { ConfirmDialog } from "@/v2/g1/ui";
import { errorText, gql, useGql } from "@/v2/g3/api";

interface UnsentItem {
  variantId: string;
  publicationId: string;
  publicationName: string;
  accountName: string;
  socialNetwork: string | null;
  count: number;
}

const UNSENT = `query G3Unsent($projectId: ID!) { unsentEdits(projectId: $projectId) { variantId publicationId publicationName accountName socialNetwork count } }`;
const SEND = `mutation G3SendEdits($variantIds: [ID!]!, $comment: String, $allPlatforms: Boolean) { sendEdits(variantIds: $variantIds, comment: $comment, allPlatforms: $allPlatforms) { id status } }`;

const DISCARD = `mutation G3DiscardEdits($variantIds: [ID!]!) { discardEdits(variantIds: $variantIds) }`;

const plural = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? "правка" : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? "правки" : "правок");

export function UnsentEdits({ projectId }: { projectId: string }) {
  const q = useGql<{ unsentEdits: UnsentItem[] }>(UNSENT, { projectId });
  const items = q.data?.unsentEdits ?? [];
  const [picked, setPicked] = React.useState<Set<string>>(new Set());
  const [comment, setComment] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [confirming, setConfirming] = React.useState(false);

  // Keep only the rows that still exist (a send or a live refresh removes them).
  React.useEffect(() => {
    setPicked((p) => {
      const alive = new Set(items.map((i) => i.variantId));
      const next = new Set([...p].filter((id) => alive.has(id)));
      return next.size === p.size ? p : next;
    });
  }, [items]);

  if (!items.length) return null;
  const allPicked = picked.size === items.length;
  const total = items.filter((i) => picked.has(i.variantId)).reduce((s, i) => s + i.count, 0);
  const toggle = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      await gql(SEND, { variantIds: [...picked], comment: comment.trim() || null, allPlatforms: false });
      setPicked(new Set());
      setComment("");
      q.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const discard = async () => {
    await gql(DISCARD, { variantIds: [...picked] });
    setError(null);
    setPicked(new Set());
    q.reload();
  };

  return (
    <section aria-label="Правки к отправке" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/30">
      <div className="flex flex-wrap items-center gap-3 border-b border-amber-200 px-4 py-2 dark:border-amber-800">
        <h2 className="text-sm font-semibold">
          Правки к отправке <span className="font-normal text-muted-foreground">({items.length})</span>
        </h2>
        <label className="ml-auto flex items-center gap-2 text-xs">
          <Checkbox
            checked={allPicked}
            onCheckedChange={(v) => setPicked(v === true ? new Set(items.map((i) => i.variantId)) : new Set())}
            aria-label="Выбрать все"
          />
          Выбрать все
        </label>
      </div>
      <ul className="divide-y divide-amber-200 dark:divide-amber-800">
        {items.map((i) => (
          <li key={i.variantId} className="flex items-center gap-3 px-4 py-2 text-sm">
            <Checkbox checked={picked.has(i.variantId)} onCheckedChange={() => toggle(i.variantId)} aria-label={`Выбрать ${i.publicationName} · ${i.accountName}`} />
            <a href={routes.publication(projectId, i.publicationId, i.variantId)} className="min-w-0 flex-1 truncate hover:underline">
              {i.publicationName} <span className="text-muted-foreground">· {i.accountName}</span>
            </a>
            <span className="shrink-0 text-xs text-muted-foreground">
              {i.count} {plural(i.count)}
            </span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2 border-t border-amber-200 px-4 py-2 dark:border-amber-800">
        <Input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Общий комментарий (необязательно)" className="h-8 min-w-48 flex-1 text-xs" />
        <Button size="sm" variant="outline" disabled={!picked.size || busy} onClick={() => setConfirming(true)}>
          <Trash2 aria-hidden />
          Отменить выбранные
        </Button>
        <Button size="sm" disabled={!picked.size || busy} onClick={send}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}
          Отправить выбранные{picked.size ? ` (${picked.size}: ${total} ${plural(total)})` : ""}
        </Button>
      </div>
      {error && (
        <p role="alert" className="px-4 pb-2 text-xs text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Отменить правки (${total})?`}
        description={
          <p>
            Неотправленные правки выбранных вариантов удалятся, общие — на всех площадках. Переоткрытые вернутся к прежнему ответу агента. Вернуть удалённое нельзя.
          </p>
        }
        confirmLabel="Отменить правки"
        destructive
        onConfirm={discard}
      />
    </section>
  );
}
