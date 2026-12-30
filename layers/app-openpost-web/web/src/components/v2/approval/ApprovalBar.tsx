import * as React from "react";
import { AlertTriangle, Check, Loader2, RotateCcw, Save, Send, Undo2, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { VariantDTO, VariantStatus } from "@/v2/types";
import { formatLongDateTime, isPast } from "@/v2/format";
import { VariantStatusBadge } from "../status/StatusBadges";
import { ChunkRequestEditor, chunkRequestsInput, type ChunkRequestDraft } from "@/v2/chunks";

type MaybePromise = void | Promise<unknown>;

export type ApprovalVariant = Pick<VariantDTO, "id" | "status" | "currentRevisionId"> &
  Partial<Pick<VariantDTO, "currentRevisionNumber" | "scheduledAt" | "publishMode">>;

export interface ApprovalBarProps {
  variant: ApprovalVariant;
  /** «VK» → «Согласование VK». */
  networkLabel?: string;
  /** The editor holds unsaved human edits. Shows «Сохранить» / «Сохранить и утвердить» and blocks plain «Утвердить». */
  dirty?: boolean;
  /** Disable every action (e.g. while the parent reloads). */
  disabled?: boolean;
  /** Reference time for «время публикации прошло». Defaults to the moment of the check. */
  now?: Date | string;
  /** A — утвердить, R — на доработку. Ignored while typing in a field or with a dialog open. */
  hotkeys?: boolean;
  /** Approve the CURRENT revision; `expectedRevisionId` = variant.currentRevisionId at render time. */
  onApprove?: (p: { variantId: string; expectedRevisionId: string }) => MaybePromise;
  /** Comment is required (non-empty, trimmed) unless there are open video notes (then it may be ""). */
  onRequestChanges?: (p: {
    variantId: string;
    comment: string;
    chunks?: Array<{ chunkId: string; note: string | null }>;
    /** Shared edits also go to the other platforms with the same video (default: this variant only). */
    allPlatforms?: boolean;
  }) => MaybePromise;
  /** Other platforms of the publication that share this variant's edits: offers «и на другие площадки». */
  peerPlatforms?: number;
  /** With it, «На доработку» can attach the project's chunks with what to do with each. */
  projectId?: string;
  /** Video review: open timecoded notes. They go to the agent with «На доработку»; approving asks first. */
  openNotes?: number;
  /** redo = «Сделать заново»: a new generate task for this platform. */
  onReject?: (p: { variantId: string; comment?: string; redo: boolean }) => MaybePromise;
  /**
   * Offered while `approved` or `scheduled` (not publishing/published). For a `scheduled` variant the
   * dialog warns that an agent-queued post gets an «unschedule» task.
   */
  onRevokeApproval?: (p: { variantId: string; comment?: string }) => MaybePromise;
  /** Save the human edit as a new revision; the variant keeps waiting for a decision. */
  onSave?: (p: { variantId: string }) => MaybePromise;
  /**
   * Save the edit and approve it in one action. The parent creates the revision, then approves
   * with the NEW revision id (it is not known here).
   */
  onSaveAndApprove?: (p: { variantId: string }) => MaybePromise;
  /** draft / changes_requested → pending_review («Отправить на согласование»). */
  onSubmitForReview?: (p: { variantId: string }) => MaybePromise;
  className?: string;
}

type Action = "approve" | "changes" | "reject" | "revoke" | "save" | "saveApprove" | "submit";
type DialogKind = "changes" | "reject" | "revoke" | "confirmApprove" | "confirmSaveApprove" | "confirmNotes" | "confirmSaveNotes" | null;

/** Statuses where a human edit can be saved (and approved). */
const EDITABLE: VariantStatus[] = ["draft", "generating", "pending_review", "changes_requested", "approved"];

function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return typeof e === "string" ? e : "Не удалось выполнить действие";
}

/**
 * Per-variant decision bar (UI-v2 §8, bottom panel): approve / request changes / reject / revoke /
 * save. Pure UI: every action goes through a callback; while its promise is pending the buttons
 * are locked, a rejected promise keeps the dialog open and shows the error.
 */
export function ApprovalBar({
  variant,
  networkLabel,
  dirty = false,
  disabled = false,
  now,
  hotkeys = false,
  onApprove,
  onRequestChanges,
  onReject,
  onRevokeApproval,
  onSave,
  onSaveAndApprove,
  onSubmitForReview,
  openNotes = 0,
  peerPlatforms = 0,
  projectId,
  className,
}: ApprovalBarProps) {
  const [allPlatforms, setAllPlatforms] = React.useState(false);
  const [chunks, setChunks] = React.useState<ChunkRequestDraft[]>([]);
  const [pending, setPending] = React.useState<Action | null>(null);
  const [dialog, setDialog] = React.useState<DialogKind>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [comment, setComment] = React.useState("");
  const [redo, setRedo] = React.useState(false);
  const [commentTouched, setCommentTouched] = React.useState(false);

  const status = variant.status;
  const busy = disabled || pending !== null;
  const schedulePassed = !!variant.scheduledAt && isPast(variant.scheduledAt, now ?? new Date());

  const canApprove = status === "pending_review" && variant.currentRevisionId !== null && !dirty;
  const canRequestChanges = status === "pending_review";
  const canReject = status === "pending_review" || status === "changes_requested";
  const canRevoke = status === "approved" || status === "scheduled";
  const canEdit = EDITABLE.includes(status);
  const canSubmit = (status === "draft" || status === "changes_requested") && !dirty;

  const approveHint = dirty
    ? "Сначала сохраните правку"
    : status === "approved"
      ? null
      : status !== "pending_review"
        ? "Утвердить можно вариант на согласовании"
        : variant.currentRevisionId === null
          ? "Нет ревизии для утверждения"
          : null;

  const openDialog = (kind: DialogKind) => {
    setError(null);
    setComment("");
    setChunks([]);
    setRedo(false);
    setCommentTouched(false);
    setDialog(kind);
  };

  const run = async (action: Action, fn: () => MaybePromise, closeDialog = true) => {
    setPending(action);
    setError(null);
    try {
      await fn();
      if (closeDialog) setDialog(null);
    } catch (e) {
      setError(errorText(e));
      // A failed action without a dialog surfaces in the bar itself.
    } finally {
      setPending(null);
    }
  };

  const doApprove = () => {
    if (!onApprove || variant.currentRevisionId === null) return;
    const expectedRevisionId = variant.currentRevisionId;
    void run("approve", () => onApprove({ variantId: variant.id, expectedRevisionId }));
  };
  const doSaveApprove = () => {
    if (!onSaveAndApprove) return;
    void run("saveApprove", () => onSaveAndApprove({ variantId: variant.id }));
  };

  // Saving and approving, the approval button and the keyboard take the same warning path.
  const approveAfterNotes = (save: boolean) => {
    if (variant.scheduledAt && isPast(variant.scheduledAt, now ?? new Date())) {
      openDialog(save ? "confirmSaveApprove" : "confirmApprove");
    } else if (save) doSaveApprove();
    else doApprove();
  };
  const startDecision = (save: boolean) => {
    if (busy || (save ? !dirty || !canEdit : !canApprove)) return;
    if (openNotes > 0) openDialog(save ? "confirmSaveNotes" : "confirmNotes");
    else approveAfterNotes(save);
  };
  const startApprove = () => startDecision(false);
  const startSaveApprove = () => startDecision(true);

  // Hotkeys: A / R (UI-v2 §7).
  const startApproveRef = React.useRef(startApprove);
  startApproveRef.current = startApprove;
  React.useEffect(() => {
    if (!hotkeys) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || dialog) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      // A on a ticked option of an agent's question must not approve the publication below it.
      if (t?.closest("[data-questions]")) return;
      const key = e.key.toLowerCase();
      if ((key === "a" || key === "ф") && onApprove) {
        e.preventDefault();
        startApproveRef.current();
      } else if ((key === "r" || key === "к") && onRequestChanges && canRequestChanges && !busy) {
        e.preventDefault();
        openDialog("changes");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hotkeys, dialog, onApprove, onRequestChanges, canRequestChanges, busy]);

  const spinner = (a: Action) => (pending === a ? <Loader2 className="animate-spin" aria-hidden /> : null);
  const commentMissing = comment.trim().length === 0 && openNotes === 0 && chunks.length === 0;
  const notesWord = plural(openNotes, "правка", "правки", "правок");
  const scheduleText = formatLongDateTime(variant.scheduledAt);
  const sender = variant.publishMode === "human" ? "Вручную" : variant.publishMode === "openpost" ? "Отправит OpenPost" : "Отправит агент";
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  return (
    <section
      aria-label={`Согласование${networkLabel ? ` ${networkLabel}` : ""}`}
      className={cn("flex flex-col gap-2 border-t bg-card px-4 py-3", className)}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">Согласование{networkLabel ? ` ${networkLabel}` : ""}:</span>
        <VariantStatusBadge status={status} size="sm" />
        {variant.publishMode && (
          <span className="text-xs text-muted-foreground">
            {sender}{variant.scheduledAt ? ` · ${scheduleText} (${zone})` : variant.publishMode === "human" ? "" : " · после утверждения"}
          </span>
        )}
        {variant.currentRevisionNumber ? (
          <span className="text-xs text-muted-foreground">ревизия {variant.currentRevisionNumber}</span>
        ) : null}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          {onSave && canEdit && dirty && (
            <Button variant="outline" size="sm" disabled={busy || !dirty} onClick={() => void run("save", () => onSave({ variantId: variant.id }))}>
              {spinner("save") ?? <Save aria-hidden />}
              Сохранить
            </Button>
          )}
          {onSaveAndApprove && canEdit && dirty && (
            <Button size="sm" className="bg-emerald-700 text-white hover:bg-emerald-800" disabled={busy || !dirty} onClick={startSaveApprove}>
              {spinner("saveApprove") ?? <Check aria-hidden />}
              Сохранить и утвердить
            </Button>
          )}
          {onSubmitForReview && canSubmit && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => void run("submit", () => onSubmitForReview({ variantId: variant.id }))}>
              {spinner("submit") ?? <Send aria-hidden />}
              Отправить на согласование
            </Button>
          )}

          {onApprove && !canRevoke && (
            <Button
              size="sm"
              className="bg-emerald-700 text-white hover:bg-emerald-800"
              disabled={busy || !canApprove || openNotes > 0}
              title={openNotes > 0 ? `Есть необработанные правки (${openNotes}): отправьте на доработку` : undefined}
              onClick={startApprove}
              aria-keyshortcuts={hotkeys ? "A" : undefined}
              aria-describedby={approveHint ? `approve-hint-${variant.id}` : undefined}
            >
              {spinner("approve") ?? <Check aria-hidden />}
              Утвердить
            </Button>
          )}
          {onApprove && !canRevoke && canApprove && openNotes > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-amber-800 dark:text-amber-200"
              disabled={busy}
              onClick={startApprove}
              data-testid="approve-anyway"
            >
              <AlertTriangle aria-hidden />
              {openNotes} {notesWord} не обработано — утвердить всё равно
            </Button>
          )}
          {onRevokeApproval && canRevoke && (
            <Button variant="outline" size="sm" disabled={busy} onClick={() => openDialog("revoke")}>
              <Undo2 aria-hidden />
              Отозвать утверждение
            </Button>
          )}
          {onRequestChanges && (
            <Button
              variant="outline"
              size="sm"
              disabled={busy || !canRequestChanges}
              onClick={() => openDialog("changes")}
              aria-keyshortcuts={hotkeys ? "R" : undefined}
            >
              {openNotes > 0 ? <Send aria-hidden /> : <RotateCcw aria-hidden />}
              {openNotes > 0 ? `Отправить правки (${openNotes})` : "На доработку"}
            </Button>
          )}
          {onReject && (
            <Button
              variant="outline"
              size="sm"
              className="text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 hover:text-red-800 dark:hover:text-red-200"
              disabled={busy || !canReject}
              onClick={() => openDialog("reject")}
            >
              <X aria-hidden />
              Отклонить
            </Button>
          )}
        </div>
      </div>

      {(approveHint && onApprove && !canRevoke) || (schedulePassed && (canApprove || (dirty && canEdit))) || (error && !dialog) ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          {approveHint && onApprove && !canRevoke && (
            <span id={`approve-hint-${variant.id}`} className="text-muted-foreground">
              {approveHint}
            </span>
          )}
          {schedulePassed && (canApprove || (dirty && canEdit)) && (
            <span className="inline-flex items-center gap-1 text-amber-800 dark:text-amber-200">
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
              Время публикации ({scheduleText}, {zone}) уже прошло.
            </span>
          )}
          {error && !dialog && (
            <span role="alert" className="text-red-700 dark:text-red-300">
              {error}
            </span>
          )}
        </div>
      ) : null}

      {/* На доработку */}
      <Dialog open={dialog === "changes"} onOpenChange={(o) => !o && !pending && setDialog(null)}>
        <DialogContent>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              setCommentTouched(true);
              if (commentMissing || !onRequestChanges) return;
              void run("changes", () =>
                onRequestChanges({
                  variantId: variant.id,
                  comment: comment.trim(),
                  ...(chunks.length ? { chunks: chunkRequestsInput(chunks) } : {}),
                  ...(allPlatforms && peerPlatforms > 0 ? { allPlatforms: true } : {}),
                }),
              );
            }}
          >
            <DialogHeader>
              <DialogTitle>{openNotes > 0 ? "Отправить правки" : "На доработку"}{networkLabel ? ` · ${networkLabel}` : ""}</DialogTitle>
              <DialogDescription>
                {openNotes > 0
                  ? `Агент получит задание доработать только этот вариант и ${openNotes} ${notesWord} на видео. Общий комментарий — по желанию.`
                  : "Агент получит задание доработать только этот вариант. Напишите, что исправить."}
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <Label htmlFor={`changes-comment-${variant.id}`}>Комментарий {openNotes > 0 || chunks.length > 0 ? "(необязательно)" : "(обязательно)"}</Label>
              <Textarea
                id={`changes-comment-${variant.id}`}
                autoFocus
                rows={4}
                value={comment}
                required={openNotes === 0 && chunks.length === 0}
                aria-invalid={commentTouched && commentMissing}
                aria-describedby={commentTouched && commentMissing ? `changes-err-${variant.id}` : undefined}
                placeholder="Например: короче, без эмодзи, добавить цену"
                onChange={(e) => setComment(e.target.value)}
                onBlur={() => setCommentTouched(true)}
              />
              {commentTouched && commentMissing && (
                <p id={`changes-err-${variant.id}`} className="text-xs text-red-700 dark:text-red-300">
                  Без комментария агент не поймёт, что исправить.
                </p>
              )}
            </div>
            {openNotes > 0 && peerPlatforms > 0 && (
              <label className="flex items-start gap-2 text-sm">
                <Checkbox checked={allPlatforms} onCheckedChange={(v) => setAllPlatforms(v === true)} className="mt-0.5" />
                <span>
                  И на другие площадки с этим видео ({peerPlatforms})
                  <span className="block text-xs text-muted-foreground">
                    Без галочки правки уходят только с этой площадкой; общие правки остаются у остальных, их можно отправить отдельно.
                  </span>
                </span>
              </label>
            )}
            {projectId != null && <ChunkRequestEditor projectId={projectId} value={chunks} onChange={setChunks} />}
            {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={!!pending}>
                Отмена
              </Button>
              <Button type="submit" disabled={!!pending || commentMissing}>
                {spinner("changes")}
                Отправить на доработку
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Отклонить */}
      <Dialog open={dialog === "reject"} onOpenChange={(o) => !o && !pending && setDialog(null)}>
        <DialogContent>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!onReject) return;
              const c = comment.trim();
              void run("reject", () => onReject({ variantId: variant.id, comment: c || undefined, redo }));
            }}
          >
            <DialogHeader>
              <DialogTitle>Отклонить вариант{networkLabel ? ` · ${networkLabel}` : ""}</DialogTitle>
              <DialogDescription>Вариант снимается с публикации. Остальные площадки это не затронет.</DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <Label htmlFor={`reject-comment-${variant.id}`}>Комментарий (необязательно)</Label>
              <Textarea
                id={`reject-comment-${variant.id}`}
                rows={3}
                value={comment}
                placeholder={redo ? "Что сделать иначе в новом варианте" : "Почему отклонено"}
                onChange={(e) => setComment(e.target.value)}
              />
            </div>
            <div className="flex items-start gap-2">
              <Checkbox id={`reject-redo-${variant.id}`} checked={redo} onCheckedChange={(v) => setRedo(v === true)} />
              <div className="grid gap-0.5">
                <Label htmlFor={`reject-redo-${variant.id}`}>Сделать заново</Label>
                <p className="text-xs text-muted-foreground">Агент получит новое задание на этот вариант с вашим комментарием.</p>
              </div>
            </div>
            {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={!!pending}>
                Отмена
              </Button>
              <Button type="submit" variant="destructive" disabled={!!pending}>
                {spinner("reject")}
                {redo ? "Отклонить и сделать заново" : "Отклонить"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Отозвать утверждение */}
      <Dialog open={dialog === "revoke"} onOpenChange={(o) => !o && !pending && setDialog(null)}>
        <DialogContent>
          <form
            className="grid gap-4"
            onSubmit={(e) => {
              e.preventDefault();
              if (!onRevokeApproval) return;
              const c = comment.trim();
              void run("revoke", () => onRevokeApproval({ variantId: variant.id, comment: c || undefined }));
            }}
          >
            <DialogHeader>
              <DialogTitle>Отозвать утверждение{networkLabel ? ` · ${networkLabel}` : ""}</DialogTitle>
              <DialogDescription>
                Вариант вернётся на согласование, запланированная публикация отменится.
                {status === "scheduled" &&
                  (variant.publishMode === "openpost"
                    ? " Пост будет убран из очереди OpenPost."
                    : " Пост уже запланирован на площадке: агент получит задание «Снять с площадки».")}
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-1.5">
              <Label htmlFor={`revoke-comment-${variant.id}`}>Комментарий (необязательно)</Label>
              <Textarea id={`revoke-comment-${variant.id}`} rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
            </div>
            {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
            <DialogFooter className="gap-2">
              <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={!!pending}>
                Отмена
              </Button>
              <Button type="submit" disabled={!!pending}>
                {spinner("revoke")}
                Отозвать
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Утвердить, когда на видео остались открытые правки */}
      <Dialog open={dialog === "confirmNotes" || dialog === "confirmSaveNotes"} onOpenChange={(o) => !o && !pending && setDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400" aria-hidden />
              У варианта {openNotes} {plural(openNotes, "открытая правка", "открытые правки", "открытых правок")}
            </DialogTitle>
            <DialogDescription>
              Агент их ещё не получил или не ответил. Утвердить вариант с открытыми правками? Правки останутся в истории.
            </DialogDescription>
          </DialogHeader>
          {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={!!pending}>
              Отмена
            </Button>
            <Button type="button" className="bg-emerald-700 text-white hover:bg-emerald-800" disabled={!!pending} onClick={() => approveAfterNotes(dialog === "confirmSaveNotes")}>
              {spinner(dialog === "confirmSaveNotes" ? "saveApprove" : "approve")}
              {dialog === "confirmSaveNotes" ? "Сохранить и утвердить без них" : "Утвердить без них"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Утвердить, когда время публикации прошло */}
      <Dialog
        open={dialog === "confirmApprove" || dialog === "confirmSaveApprove"}
        onOpenChange={(o) => !o && !pending && setDialog(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-600 dark:text-amber-400" aria-hidden />
              Время публикации уже прошло
            </DialogTitle>
            <DialogDescription>
              Вариант был запланирован на {scheduleText} ({zone}). {variant.publishMode === "human" ? "После утверждения его нужно опубликовать вручную." : "После утверждения отправка начнётся сразу."}
            </DialogDescription>
          </DialogHeader>
          {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => setDialog(null)} disabled={!!pending}>
              Отмена
            </Button>
            <Button
              type="button"
              className="bg-emerald-700 text-white hover:bg-emerald-800"
              disabled={!!pending}
              onClick={() => (dialog === "confirmSaveApprove" ? doSaveApprove() : doApprove())}
            >
              {spinner(dialog === "confirmSaveApprove" ? "saveApprove" : "approve")}
              {dialog === "confirmSaveApprove" ? "Сохранить и утвердить" : "Утвердить"}{variant.publishMode !== "human" && " для отправки сейчас"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

/** 1 правка, 2 правки, 5 правок. */
function plural(n: number, one: string, few: string, many: string): string {
  const m10 = n % 10;
  const m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
}
