/*
 * v3 «Кто публикует» on an account card: Агент / OpenPost. OpenPost mode (Telegram only for now)
 * needs a bot added to the channel as an administrator; the token is sent once to
 * setTelegramSender (validates and saves) and is never read back or shown.
 */
import * as React from "react";
import { Bot, CheckCircle2, Loader2, PlugZap, RefreshCw, Unplug, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { networkMeta } from "@/v2/networks";
import { PUBLISH_MODE_LABELS } from "@/v2/statuses";
import { ACCOUNT_PUBLISH_MODES, type AccountPublishMode } from "@/v2/types";
import { checkSender, clearSender, forgetSenderCheck, setTelegramSender, setTelegramStories, supportsOpenPostSender, type SenderCheck } from "@/v2/sender";
import { errorText, gql, type AccountRow } from "./api";
import { ConfirmDialog, Field } from "./ui";

const MODE_HINTS: Record<AccountPublishMode, string> = {
  agent: "Агент сам публикует или ставит пост в отложенные на площадке.",
  openpost: "OpenPost сам отправляет пост через бота в назначенное время.",
  human: "Пишет и публикует только человек: агент сюда не пишет. По плану приходит напоминание, после публикации отметьте «Опубликовал вручную» со ссылкой.",
};

const MODE_TOASTS: Record<AccountPublishMode, string> = {
  agent: "Публикует агент",
  openpost: "Публикует OpenPost",
  human: "Публикует только человек",
};

export function PublishModeSection({ account, onChanged }: { account: AccountRow; onChanged: (patch: Partial<AccountRow>) => void }) {
  const supported = supportsOpenPostSender(account.socialNetwork);
  const mode: AccountPublishMode = account.publishMode === "openpost" || account.publishMode === "human" ? account.publishMode : "agent";
  const [saving, setSaving] = React.useState(false);
  const [botOpen, setBotOpen] = React.useState(false);
  const [clearOpen, setClearOpen] = React.useState(false);
  const [check, setCheck] = React.useState<SenderCheck | null>(null);
  const [checking, setChecking] = React.useState(false);
  const hintId = `acc-mode-hint-${account.id}`;

  const runCheck = React.useCallback(
    async (fresh: boolean) => {
      setChecking(true);
      try {
        setCheck(await checkSender(account.id, fresh));
      } catch (e) {
        setCheck({ ok: false, label: null, error: errorText(e) });
      } finally {
        setChecking(false);
      }
    },
    [account.id],
  );

  React.useEffect(() => {
    if (mode === "openpost" && account.senderConfigured) void runCheck(false);
    else setCheck(null);
  }, [mode, account.senderConfigured, runCheck]);

  const setMode = async (next: AccountPublishMode) => {
    if (next === mode || saving) return;
    setSaving(true);
    try {
      await gql(`mutation G1AccountPublishMode($id: Int!, $input: AccountInput!) { updateAccount(id: $id, input: $input) { id } }`, {
        id: account.id,
        input: { publishMode: next },
      });
      onChanged({ publishMode: next });
      toast.success(MODE_TOASTS[next]);
      if (next === "openpost" && !account.senderConfigured) setBotOpen(true);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2 border-t pt-3">
      <div className="flex flex-wrap items-center gap-2">
        <span id={`acc-mode-label-${account.id}`} className="text-xs font-medium text-muted-foreground">
          Кто публикует
        </span>
        <div
          role="radiogroup"
          aria-labelledby={`acc-mode-label-${account.id}`}
          aria-describedby={hintId}
          className="inline-flex rounded-md border p-0.5"
        >
          {ACCOUNT_PUBLISH_MODES.map((m) => {
            const disabled = saving || (m === "openpost" && !supported && mode !== "openpost");
            return (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={mode === m}
                disabled={disabled}
                onClick={() => void setMode(m)}
                className={cn(
                  "h-7 rounded px-2.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
                  mode === m ? "bg-primary text-primary-foreground" : "hover:bg-muted",
                )}
              >
                {PUBLISH_MODE_LABELS[m]}
              </button>
            );
          })}
        </div>
        {saving && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-label="Сохраняем" />}
      </div>
      <p id={hintId} className="text-xs text-muted-foreground">
        {supported || mode !== "agent"
          ? MODE_HINTS[mode]
          : `${MODE_HINTS.agent} OpenPost сам публикует только в Telegram — для ${networkMeta(account.socialNetwork).label} режим недоступен.`}
      </p>

      {mode === "openpost" && (
        <div className="space-y-2 rounded-md border bg-muted/30 px-3 py-2 text-sm">
          {!account.senderConfigured ? (
            <p className="flex items-center gap-1.5 text-amber-800 dark:text-amber-200">
              <XCircle className="h-4 w-4 shrink-0" aria-hidden />
              Не подключён — посты не отправятся, пока не подключите бота
            </p>
          ) : checking && !check ? (
            <p className="flex items-center gap-1.5 text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              Проверяем бота…
            </p>
          ) : check && !check.ok ? (
            <p role="alert" className="flex items-start gap-1.5 text-red-800 dark:text-red-200">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <span>Бот подключён, но проверка не прошла: {check.error ?? "неизвестная ошибка"}</span>
            </p>
          ) : (
            <p className="flex items-center gap-1.5 text-emerald-800 dark:text-emerald-200">
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden />
              Бот подключён{check?.label ? `: ${check.label}` : ""}
            </p>
          )}
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant={account.senderConfigured ? "outline" : "default"} className="h-7 px-2 text-xs" onClick={() => setBotOpen(true)}>
              <PlugZap aria-hidden />
              {account.senderConfigured ? "Заменить бота" : "Подключить бота"}
            </Button>
            {account.senderConfigured && (
              <>
                <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={checking} onClick={() => void runCheck(true)}>
                  {checking ? <Loader2 className="animate-spin" aria-hidden /> : <RefreshCw aria-hidden />}
                  Проверить
                </Button>
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-red-700 dark:text-red-300 hover:text-red-800 dark:hover:text-red-200" onClick={() => setClearOpen(true)}>
                  <Unplug aria-hidden />
                  Отключить
                </Button>
              </>
            )}
          </div>
          {account.senderConfigured && account.socialNetwork === "telegram" && <TelegramStoriesBlock account={account} onChanged={onChanged} />}
        </div>
      )}

      <TelegramBotDialog
        open={botOpen}
        onOpenChange={setBotOpen}
        account={account}
        onConnected={(result) => {
          setCheck(result);
          onChanged({ senderConfigured: true });
        }}
      />
      <ConfirmDialog
        open={clearOpen}
        onOpenChange={setClearOpen}
        title="Отключить бота?"
        description={
          <p>
            OpenPost забудет токен бота для «{account.name}». Утверждённые посты не отправятся, пока не подключите бота снова или не переключите
            публикацию на агента.
          </p>
        }
        confirmLabel="Отключить"
        destructive
        onConfirm={async () => {
          await clearSender(account.id);
          forgetSenderCheck(account.id);
          setCheck(null);
          onChanged({ senderConfigured: false });
          toast.success("Бот отключён");
        }}
      />
    </div>
  );
}

function TelegramBotDialog({
  open,
  onOpenChange,
  account,
  onConnected,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  account: AccountRow;
  onConnected: (r: SenderCheck) => void;
}) {
  const [token, setToken] = React.useState("");
  const [chatId, setChatId] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<SenderCheck | null>(null);

  React.useEffect(() => {
    if (!open) return;
    // The stored token is never read back: the form always starts empty.
    setToken("");
    setChatId(guessChat(account.url));
    setResult(null);
  }, [open, account.url]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    try {
      const r = await setTelegramSender(account.id, token.trim(), chatId.trim());
      setResult(r);
      if (r.ok) {
        forgetSenderCheck(account.id);
        setToken("");
        onConnected(r);
        toast.success(`Бот подключён${r.label ? `: ${r.label}` : ""}`);
        onOpenChange(false);
      }
    } catch (err) {
      setResult({ ok: false, label: null, error: errorText(err) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4" autoComplete="off">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Bot className="h-5 w-5" aria-hidden />
              Подключить бота · {account.name}
            </DialogTitle>
            <DialogDescription>OpenPost будет сам отправлять утверждённые посты в канал от имени бота.</DialogDescription>
          </DialogHeader>
          <ol className="list-decimal space-y-1.5 pl-5 text-sm">
            <li>
              Создайте бота у{" "}
              <a href="https://t.me/BotFather" target="_blank" rel="noreferrer noopener" className="text-sky-700 dark:text-sky-300 hover:underline">
                @BotFather
              </a>{" "}
              командой <code className="rounded bg-muted px-1">/newbot</code> и скопируйте токен.
            </li>
            <li>Добавьте бота в канал администратором с правом публиковать сообщения.</li>
            <li>Вставьте токен и канал: @username или числовой id вида -100….</li>
          </ol>
          <Field label="Токен бота" htmlFor={`bot-token-${account.id}`} hint="Хранится на сервере и больше нигде не показывается.">
            <Input
              id={`bot-token-${account.id}`}
              type="password"
              autoComplete="new-password"
              spellCheck={false}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="123456789:AA…"
              required
            />
          </Field>
          <Field label="Канал" htmlFor={`bot-chat-${account.id}`}>
            <Input
              id={`bot-chat-${account.id}`}
              spellCheck={false}
              value={chatId}
              onChange={(e) => setChatId(e.target.value)}
              placeholder="@restoapp или -1001234567890"
              required
            />
          </Field>
          {result && !result.ok && (
            <p role="alert" className="flex items-start gap-1.5 rounded-md border border-red-200 dark:border-red-800 bg-red-50 dark:bg-red-950/40 px-3 py-2 text-sm text-red-900 dark:text-red-200">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              <span>Проверка не прошла: {result.error ?? "неизвестная ошибка"}</span>
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy || !token.trim() || !chatId.trim()}>
              {busy && <Loader2 className="animate-spin" aria-hidden />}
              Проверить
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** «https://t.me/restoapp» → «@restoapp» as a starting value. */
function guessChat(url: string | null): string {
  const m = url?.match(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/([A-Za-z0-9_]{4,})\/?$/);
  return m ? `@${m[1]}` : "";
}

/**
 * «Сторис»: bots can't post stories to a channel; they post on behalf of a business account that
 * connected the bot (Telegram для бизнеса → Чат-боты, right «Управление историями»).
 */
function TelegramStoriesBlock({ account, onChanged }: { account: AccountRow; onChanged: (patch: Partial<AccountRow>) => void }) {
  const [busy, setBusy] = React.useState(false);
  const [manual, setManual] = React.useState("");
  const [showManual, setShowManual] = React.useState(false);
  const [result, setResult] = React.useState<SenderCheck | null>(null);
  const configured = !!account.storiesConfigured;

  const connect = async (id: string | null) => {
    setBusy(true);
    try {
      const r = await setTelegramStories(account.id, id);
      setResult(r);
      if (r.ok) {
        onChanged({ storiesConfigured: true });
        toast.success(r.label ?? "Сторис подключены");
      }
    } catch (e) {
      setResult({ ok: false, label: null, error: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    try {
      await setTelegramStories(account.id, null, true);
      setResult(null);
      onChanged({ storiesConfigured: false });
      toast.success("Сторис отключены");
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1.5 border-t pt-2">
      <div className="text-xs font-medium">Сторис</div>
      {configured && (!result || result.ok) ? (
        <p className="flex items-center gap-1.5 text-xs text-emerald-800 dark:text-emerald-200">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {result?.label ?? "Бот подключён к бизнес-аккаунту и может публиковать истории"}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          В канал бот сторис не публикует — только от имени бизнес-аккаунта. В @BotFather включите у бота Business Mode, затем в Telegram:
          Настройки → Telegram для бизнеса → Чат-боты → добавьте бота и разрешите «Управление историями». После этого нажмите «Найти подключение».
        </p>
      )}
      {result && !result.ok && (
        <p role="alert" className="flex items-start gap-1.5 text-xs text-red-800 dark:text-red-200">
          <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          {result.error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant={configured ? "outline" : "default"} className="h-7 px-2 text-xs" disabled={busy} onClick={() => void connect(null)}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Bot aria-hidden />}
          {configured ? "Найти заново" : "Найти подключение"}
        </Button>
        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setShowManual((v) => !v)}>
          Ввести id вручную
        </Button>
        {configured && (
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-red-700 dark:text-red-300" disabled={busy} onClick={() => void disconnect()}>
            <Unplug aria-hidden />
            Отключить сторис
          </Button>
        )}
      </div>
      {showManual && (
        <form
          className="flex gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (manual.trim()) void connect(manual.trim());
          }}
        >
          <Input value={manual} onChange={(e) => setManual(e.target.value)} placeholder="business_connection_id" className="h-7 text-xs" aria-label="Business connection id" />
          <Button type="submit" size="sm" className="h-7 px-2 text-xs" disabled={busy || !manual.trim()}>
            Проверить и сохранить
          </Button>
        </form>
      )}
    </div>
  );
}
