/*
 * Stage 5 ("По типу" / completeness / exclusions with reason & restore) + Stage 4 (editorial base).
 */
import * as React from "react";
import { CheckCircle2, RotateCcw, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { graphqlRequest } from "@/lib/graphql";
import { formatLabel, type VariantFormat } from "@/v2/formats";
import type { GAccount, GPublication } from "./api";

interface ProgressItem {
  accountId: string;
  format: VariantFormat;
  socialNetwork?: string;
  accountName?: string;
  variantId: string | null;
  status: string;
  published: boolean;
  excluded: boolean;
  exclusion: { reason: string; createdAt: string } | null;
}

interface ProgressData {
  totalRequired: number;
  doneCount: number;
  excludedCount: number;
  allExcluded: boolean;
  complete: boolean;
  label: string;
  items: ProgressItem[];
  editorialBase: { language: string | null; title: string | null; content: string; approved: boolean } | null;
}

export function PostProgressPanel({
  pub,
  accounts,
  onSelectVariant,
}: {
  pub: GPublication;
  accounts: GAccount[];
  onSelectVariant: (variantId: string) => void;
}) {
  const [data, setData] = React.useState<ProgressData | null>(null);
  const [open, setOpen] = React.useState(false);
  const [excluding, setExcluding] = React.useState<string | null>(null);
  const [reason, setReason] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [baseOpen, setBaseOpen] = React.useState(false);
  const [baseText, setBaseText] = React.useState("");
  const [baseLang, setBaseLang] = React.useState("");
  const byAccount = React.useMemo(() => new Map(accounts.map((a) => [a.id, a])), [accounts]);

  const load = React.useCallback(async () => {
    try {
      const res = await graphqlRequest<{ publicationProgress: ProgressData }>(
        `query PubProgress($id: ID!) { publicationProgress(publicationId: $id) }`,
        { id: pub.id },
      );
      setData(res.publicationProgress);
      if (res.publicationProgress.editorialBase) {
        setBaseText(res.publicationProgress.editorialBase.content);
        setBaseLang(res.publicationProgress.editorialBase.language ?? "");
      }
    } catch {
      // legacy servers omit this query
    }
  }, [pub.id]);

  React.useEffect(() => {
    void load();
  }, [load, pub.variants.length, pub.rollup]);

  if (!data) return null;

  const exclude = async (accountId: string, format: VariantFormat) => {
    if (!reason.trim()) {
      setError("Укажите причину исключения.");
      return;
    }
    setError(null);
    try {
      const res = await graphqlRequest<{ excludePublicationOutput: ProgressData }>(
        `mutation ExcludeOut($p: ID!, $a: ID!, $f: String!, $r: String!) {
          excludePublicationOutput(publicationId: $p, accountId: $a, format: $f, reason: $r)
        }`,
        { p: pub.id, a: accountId, f: format, r: reason.trim() },
      );
      setData(res.excludePublicationOutput);
      setExcluding(null);
      setReason("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось исключить выход");
    }
  };

  const restore = async (accountId: string, format: VariantFormat) => {
    setError(null);
    try {
      const res = await graphqlRequest<{ restorePublicationOutput: ProgressData }>(
        `mutation RestoreOut($p: ID!, $a: ID!, $f: String!) {
          restorePublicationOutput(publicationId: $p, accountId: $a, format: $f)
        }`,
        { p: pub.id, a: accountId, f: format },
      );
      setData(res.restorePublicationOutput);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось вернуть выход");
    }
  };

  const saveBase = async () => {
    if (!baseText.trim()) return;
    setError(null);
    try {
      await graphqlRequest(
        `mutation SaveBase($p: ID!, $input: JSON!) { setPublicationEditorialBase(publicationId: $p, input: $input) }`,
        { p: pub.id, input: { language: baseLang.trim() || null, content: baseText } },
      );
      setBaseOpen(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось сохранить основу");
    }
  };

  return (
    <section aria-label="План выходов по типу" className="border-t bg-card px-4 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        {data.complete ? (
          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-hidden />
        ) : null}
        <span className="font-medium">{data.label}</span>
        {data.editorialBase && (
          <span className="rounded bg-muted px-1.5 py-0.5">
            Основа без площадки{data.editorialBase.language ? ` · ${data.editorialBase.language}` : ""}
          </span>
        )}
        <div className="ml-auto flex gap-2">
          <Button type="button" variant="ghost" size="sm" className="h-6 text-xs" onClick={() => setBaseOpen((v) => !v)}>
            {data.editorialBase ? "Основа" : "Черновик-основа"}
          </Button>
          <Button type="button" variant="ghost" size="sm" className="h-6 text-xs" onClick={() => setOpen((v) => !v)}>
            {open ? "Скрыть план" : "По типу"}
          </Button>
        </div>
      </div>

      {baseOpen && (
        <div className="mt-2 space-y-2 rounded-md border bg-muted/30 p-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">Редакционная основа (без Telegram)</span>
            <Input className="h-7 w-24 text-xs" placeholder="ru / en / es" value={baseLang} onChange={(e) => setBaseLang(e.target.value)} />
          </div>
          <Textarea rows={3} value={baseText} onChange={(e) => setBaseText(e.target.value)} placeholder="Текст основы на языке выбранной аудитории…" />
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setBaseOpen(false)}>Закрыть</Button>
            <Button type="button" size="sm" className="h-7 text-xs" onClick={() => void saveBase()} disabled={!baseText.trim()}>Сохранить основу</Button>
          </div>
        </div>
      )}

      {open && (
        <div className="mt-2 space-y-1.5">
          {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
          {data.items.length === 0 ? (
            <p className="text-muted-foreground">Обязательных выходов пока нет.</p>
          ) : (
            data.items.map((item) => {
              const key = `${item.accountId}:${item.format}`;
              const acc = byAccount.get(item.accountId);
              const name = item.accountName ?? acc?.name ?? item.accountId.slice(0, 8);
              const net = item.socialNetwork ?? acc?.socialNetwork ?? "other";
              return (
                <div key={key} className="flex flex-wrap items-center gap-2 rounded border px-2 py-1.5">
                  <span className="font-medium">{name} · {formatLabel(net, item.format)}</span>
                  <span className="rounded bg-muted px-1.5 py-0.5">{item.excluded ? "исключено" : item.status}</span>
                  {item.exclusion?.reason && <span className="text-muted-foreground">причина: {item.exclusion.reason}</span>}
                  <div className="ml-auto flex flex-wrap items-center gap-1.5">
                    {item.variantId && (
                      <Button type="button" size="sm" variant="ghost" className="h-6 text-xs" onClick={() => onSelectVariant(item.variantId!)}>
                        Открыть
                      </Button>
                    )}
                    {item.excluded ? (
                      <Button type="button" size="sm" variant="outline" className="h-6 text-xs" onClick={() => void restore(item.accountId, item.format)}>
                        <RotateCcw className="h-3 w-3" aria-hidden />
                        Вернуть
                      </Button>
                    ) : !item.published && excluding !== key ? (
                      <Button type="button" size="sm" variant="outline" className="h-6 text-xs" onClick={() => { setExcluding(key); setReason(""); setError(null); }}>
                        <XCircle className="h-3 w-3" aria-hidden />
                        Исключить из поста
                      </Button>
                    ) : null}
                  </div>
                  {excluding === key && (
                    <div className="mt-1 flex w-full flex-wrap items-center gap-2">
                      <Input
                        className="h-7 flex-1 text-xs"
                        placeholder="Причина исключения (обязательно)"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                      />
                      <Button type="button" size="sm" className="h-7 text-xs" onClick={() => void exclude(item.accountId, item.format)}>
                        Подтвердить
                      </Button>
                      <Button type="button" size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setExcluding(null)}>
                        Отмена
                      </Button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </section>
  );
}
