import * as React from "react";
import {
  Bot,
  Check,
  CornerDownRight,
  Image as ImageIcon,
  Loader2,
  MessageSquare,
  Music,
  Pencil,
  Puzzle,
  RotateCcw,
  Send,
  Trash2,
  Type,
  User,
  Users,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { formatAgo } from "@/v2/format";
import { useGql } from "@/v2/g1/api";
import { NOTE_PLACEHOLDER, chunkKind } from "@/v2/chunks";
import { routes } from "@/v2/routes";
import type { AudioMode, GMedia, GNoteAudience, GVideoNote, VideoNoteKind, VideoNoteProps } from "../api";
import { MediaPicker } from "../MediaPicker";
import { NativeSelect, Segmented } from "../ui";
import { formatRange, formatTime, parseTime } from "./time";

/** A note being placed or edited (id null = new). */
export interface NoteDraft {
  id: string | null;
  kind: VideoNoteKind;
  startSec: number;
  endSec: number | null;
  text: string;
  assetMediaId: string | null;
  asset: GMedia | null;
  props: VideoNoteProps;
  /** For every platform with this video (default) or only for this one. */
  shared: boolean;
}

export const KIND_META: Record<VideoNoteKind, { label: string; icon: typeof MessageSquare; tone: string }> = {
  comment: { label: "Замечание", icon: MessageSquare, tone: "text-violet-700 dark:text-violet-300" },
  text: { label: "Текст", icon: Type, tone: "text-sky-700 dark:text-sky-300" },
  image: { label: "Фото", icon: ImageIcon, tone: "text-emerald-700 dark:text-emerald-300" },
  audio: { label: "Аудио", icon: Music, tone: "text-orange-700 dark:text-orange-300" },
  chunk: { label: "Чанк", icon: Puzzle, tone: "text-pink-700 dark:text-pink-300" },
};

export const DEFAULT_PROPS: Record<VideoNoteKind, VideoNoteProps> = {
  comment: {},
  text: { x: 50, y: 20, w: 80, fontSize: 5, color: "#ffffff", background: null, bold: true },
  image: { x: 50, y: 50, w: 30, fullFrame: false },
  audio: { volume: 1, audioMode: "overlay" },
  chunk: {},
};

const AUDIO_MODES: Array<{ value: AudioMode; label: string }> = [
  { value: "overlay", label: "Поверх звука видео" },
  { value: "duck", label: "Поверх, приглушить звук видео" },
  { value: "replace", label: "Вместо звука видео" },
];

type Filter = "all" | "open" | "closed";

/** Kinds offered per screen: a picture has no audio. */
const KINDS_OF: Record<"video" | "image", VideoNoteKind[]> = { video: ["comment", "text", "image", "audio", "chunk"], image: ["comment", "text", "image", "chunk"] };
const IMAGE_LABELS: Partial<Record<VideoNoteKind, string>> = { comment: "Метка", text: "Текст", image: "Вставка", chunk: "Чанк" };
const kindLabel = (k: VideoNoteKind, mode: "video" | "image") => (mode === "image" ? (IMAGE_LABELS[k] ?? KIND_META[k].label) : KIND_META[k].label);

export interface NotesPanelProps {
  notes: GVideoNote[];
  projectId: string;
  selectedId: string | null;
  /** The revision on screen; notes of other revisions are marked. */
  viewedRevisionId: string | null;
  /** Notes can be placed (viewing the current revision of a live variant). */
  canEdit: boolean;
  /** Why canEdit is false. */
  readOnlyReason?: string | null;
  draft: NoteDraft | null;
  setDraft: (d: NoteDraft | null) => void;
  onSaveDraft: () => Promise<void>;
  /** Current playhead (for «взять текущее»). */
  getTime: () => number;
  duration: number;
  onPick: (note: GVideoNote) => void;
  onEdit: (note: GVideoNote) => void;
  onDelete: (note: GVideoNote) => Promise<void>;
  onReopen: (note: GVideoNote, comment: string) => Promise<void>;
  onResolve: (note: GVideoNote, status: "done" | "declined", reply: string) => Promise<void>;
  onReply: (note: GVideoNote, text: string) => Promise<void>;
  onNew: (kind: VideoNoteKind) => void;
  userNames: Record<string, string>;
  workerNames: Record<string, string>;
  /** The platform on screen (its account name). */
  thisPlatform: string;
  /** Other platforms of the publication with the same video. */
  peers: GNoteAudience[];
  /** «Отправить правки агенту»: the open edits go to the agent as one revise task. */
  onSendEdits?: (comment: string, allPlatforms?: boolean) => Promise<void>;
  sendDisabledReason?: string | null;
  /** video (default): timecoded; image: marks on a picture, no time. */
  mode?: "video" | "image";
  /** Image mode: «+ Фон» — a remark about the whole picture. */
  onNewBackground?: () => void;
  /** Image mode: the mark's label in the list («1», «фон»…); default: the time range. */
  labelOf?: (note: GVideoNote) => string;
}

export const NotesPanel = React.memo(function NotesPanel(props: NotesPanelProps) {
  const { notes, selectedId, draft, canEdit, onNew } = props;
  const mode = props.mode ?? "video";
  const [filter, setFilter] = React.useState<Filter>("all");
  const listRef = React.useRef<HTMLUListElement>(null);

  const open = notes.filter((n) => n.status === "open").length;
  const shown = notes.filter((n) => (filter === "all" ? true : filter === "open" ? n.status === "open" : n.status !== "open"));

  React.useEffect(() => {
    if (selectedId == null) return;
    listRef.current?.querySelector(`[data-note="${selectedId}"]`)?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  return (
    <div className="flex min-h-0 min-w-0 flex-col overflow-hidden rounded-lg border bg-card lg:h-full">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <h2 className="text-sm font-semibold">
          Правки <span className="font-normal text-muted-foreground">({notes.length}{open ? `, открыто ${open}` : ""})</span>
        </h2>
        <Segmented<Filter>
          className="ml-auto"
          label="Фильтр правок"
          value={filter}
          onChange={setFilter}
          items={[
            { value: "all", label: "Все" },
            { value: "open", label: "Открытые" },
            { value: "closed", label: "Решённые" },
          ]}
        />
      </div>

      {canEdit && !draft && (
        <div className="flex flex-wrap gap-1 border-b px-3 py-2">
          {KINDS_OF[mode].map((k) => {
            const M = KIND_META[k];
            return (
              <Button key={k} type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => onNew(k)}>
                <M.icon className={cn("h-3.5 w-3.5", M.tone)} aria-hidden />
                {k === "comment" && mode === "video" ? "+ Замечание" : `+ ${kindLabel(k, mode)}`}
                {mode === "video" && k === "comment" && <kbd className="ml-1 rounded border px-1 text-[10px] text-muted-foreground">M</kbd>}
                {mode === "video" && k === "text" && <kbd className="ml-1 rounded border px-1 text-[10px] text-muted-foreground">T</kbd>}
              </Button>
            );
          })}
          {mode === "video" && (
            <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => onNew("comment")}>
              + Область на кадре
            </Button>
          )}
          {mode === "image" && props.onNewBackground && (
            <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={props.onNewBackground}>
              <ImageIcon className="h-3.5 w-3.5 text-amber-700 dark:text-amber-300" aria-hidden />+ Фон / вся картинка
            </Button>
          )}
        </div>
      )}
      {!canEdit && props.readOnlyReason && <p className="border-b px-3 py-2 text-xs text-muted-foreground">{props.readOnlyReason}</p>}

      {draft && <NoteEditor {...props} draft={draft} />}

      <ul ref={listRef} className="min-h-0 flex-1 divide-y overflow-y-auto" aria-label="Список правок">
        {shown.length === 0 && (
          <li className="px-3 py-6 text-center text-sm text-muted-foreground">
            {notes.length === 0
              ? mode === "image"
                ? "Правок пока нет. Кликните по картинке — метка «что тут нарисовать / поменять», протяните мышью — область. Текст и вставки — кнопками выше."
                : "Правок пока нет. Поставьте видео на паузу и нажмите M — замечание в этот момент, или выделите отрезок на таймлайне."
              : "Нет правок с таким статусом."}
          </li>
        )}
        {shown.map((n) => (
          <NoteItem key={n.id} note={n} {...props} />
        ))}
      </ul>

      {props.onSendEdits && <SendEdits open={notes.filter((n) => n.status === "open" && !n.sentAt).length} total={notes.length} peers={new Set(props.peers.map((p) => p.variantId)).size} onSend={props.onSendEdits} disabledReason={props.sendDisabledReason ?? null} drafting={!!draft} />}
    </div>
  );
});

/** Footer: how many edits are waiting and one button to hand them all to the agent. */
function SendEdits({
  open,
  total,
  peers,
  onSend,
  disabledReason,
  drafting,
}: {
  open: number;
  total: number;
  /** Other platforms that share these edits. */
  peers: number;
  onSend: (comment: string, allPlatforms?: boolean) => Promise<void>;
  disabledReason: string | null;
  drafting: boolean;
}) {
  const [comment, setComment] = React.useState("");
  const [allPlatforms, setAllPlatforms] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const blocked = open === 0 || !!disabledReason || drafting;
  return (
    <div className="space-y-1.5 border-t bg-muted/30 px-3 py-2">
      <p className="text-xs text-muted-foreground">
        {open > 0
          ? `Не отправлено: ${open}. Каждая уже сохранена — агент получит их одним заданием только для этой площадки.`
          : total > 0
            ? "Новых правок нет: все отправленные агент уже разобрал."
            : "Добавьте правки — они сохраняются сразу, потом отправьте их агенту."}
      </p>
      {open > 0 && !disabledReason && (
        <Input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Общий комментарий (необязательно)" className="h-8 text-xs" />
      )}
      {open > 0 && !disabledReason && peers > 0 && (
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={allPlatforms} onChange={(e) => setAllPlatforms(e.target.checked)} />
          И на другие площадки с этим видео ({peers})
        </label>
      )}
      {disabledReason && open > 0 && <p className="text-xs text-amber-800 dark:text-amber-200">{disabledReason}</p>}
      {drafting && open > 0 && <p className="text-xs text-muted-foreground">Сначала сохраните или отмените правку, которую редактируете.</p>}
      {error && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</p>}
      <Button
        type="button"
        size="sm"
        className="w-full"
        disabled={blocked || busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await onSend(comment.trim(), allPlatforms && peers > 0);
            setComment("");
          } catch (e) {
            setError(e instanceof Error ? e.message : "Не удалось отправить");
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Send aria-hidden />}
        Отправить правки агенту{open > 0 ? ` (${open})` : ""}
      </Button>
    </div>
  );
}

// ---- one note ------------------------------------------------------------------------------

function NoteItem({
  note: n,
  selectedId,
  viewedRevisionId,
  canEdit,
  draft,
  onPick,
  onEdit,
  onDelete,
  onReopen,
  onResolve,
  onReply,
  userNames,
  workerNames,
  labelOf,
}: NotesPanelProps & { note: GVideoNote }) {
  const M = KIND_META[n.kind];
  const label = labelOf ? labelOf(n) : formatRange(n.startSec, n.endSec);
  const selected = n.id === selectedId;
  const [busy, setBusy] = React.useState<string | null>(null);
  const [mode, setMode] = React.useState<"reply" | "reopen" | "close" | null>(null);
  const [text, setText] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const otherRevision = viewedRevisionId != null && n.revisionId != null && n.revisionId !== viewedRevisionId && n.resolvedRevisionId !== viewedRevisionId;
  const editing = draft?.id === n.id;
  const answered = n.thread.length > 0;

  const who = (actorType: string, userId: number | null, workerId: string | null) =>
    actorType === "agent" ? (workerId != null && workerNames[workerId]) || "агент" : (userId != null && userNames[userId]) || "человек";

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
      setMode(null);
      setText("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось");
    } finally {
      setBusy(null);
    }
  };

  return (
    <li data-note={n.id} className={cn("px-3 py-2 text-sm", selected && "bg-sky-50 dark:bg-sky-950/40", editing && "opacity-50")}>
      <div className="flex items-start gap-2">
        <button
          type="button"
          onClick={() => onPick(n)}
          className="flex min-w-0 flex-1 items-start gap-2 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`${M.label} ${label}`}
        >
          <M.icon className={cn("mt-0.5 h-4 w-4 shrink-0", M.tone)} aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-mono text-xs tabular-nums text-sky-700 underline-offset-2 hover:underline dark:text-sky-300">
                {label}
              </span>
              <StatusPill status={n.status} />
              <ScopeBadge note={n} />
              {otherRevision && n.revisionNumber && (
                <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground" title="Поставлена на другой версии">
                  v{n.revisionNumber}
                </span>
              )}
            </span>
            <span className="mt-0.5 block whitespace-pre-wrap break-words">{noteSummary(n)}</span>
          </span>
        </button>
        {canEdit && n.status === "open" && !answered && !draft && (
          <span className="flex shrink-0 gap-0.5">
            <Button type="button" variant="ghost" size="icon" className="h-7 w-7" aria-label="Изменить правку" onClick={() => onEdit(n)}>
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-red-700 dark:text-red-300"
              aria-label="Удалить правку"
              disabled={busy !== null}
              onClick={() => void run("delete", () => onDelete(n))}
            >
              {busy === "delete" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
            </Button>
          </span>
        )}
      </div>

      {n.thread.length > 0 && (
        <ol className="ml-6 mt-1.5 space-y-1 border-l pl-2">
          {n.thread.map((m, i) => (
            <li key={i} className="text-xs">
              <span className="inline-flex items-center gap-1 text-muted-foreground">
                {m.actorType === "agent" ? <Bot className="h-3 w-3" aria-hidden /> : <User className="h-3 w-3" aria-hidden />}
                {who(m.actorType, m.userId, m.workerId)} · {formatAgo(m.at, new Date())}
                {m.status === "done" && <span className="text-emerald-700 dark:text-emerald-300">· сделано</span>}
                {m.status === "declined" && <span className="text-red-700 dark:text-red-300">· не сделано</span>}
                {m.status === "reopened" && <span className="text-amber-700 dark:text-amber-300">· переоткрыто</span>}
              </span>
              <p className="whitespace-pre-wrap break-words">{m.text}</p>
            </li>
          ))}
          {n.newStartSec != null && (
            <li className="text-[11px] text-muted-foreground">
              <CornerDownRight className="mr-1 inline h-3 w-3" aria-hidden />в новой версии: {formatRange(n.newStartSec, n.newEndSec)}
            </li>
          )}
        </ol>
      )}

      {/* actions */}
      {canEdit && !draft && (
        <div className="ml-6 mt-1 flex flex-wrap gap-1">
          {n.status !== "open" && mode === null && (
            <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={() => setMode("reopen")}>
              <RotateCcw className="h-3 w-3" aria-hidden />
              Переоткрыть
            </Button>
          )}
          {n.status === "open" && mode === null && (
            <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={() => setMode("close")}>
              <Check className="h-3 w-3" aria-hidden />
              Закрыть
            </Button>
          )}
          {mode === null && (
            <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={() => setMode("reply")}>
              <MessageSquare className="h-3 w-3" aria-hidden />
              Ответить
            </Button>
          )}
        </div>
      )}
      {mode && (
        <form
          className="ml-6 mt-1.5 grid gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (mode === "reply") {
              if (!text.trim()) return;
              void run("reply", () => onReply(n, text.trim()));
            } else if (mode === "reopen") void run("reopen", () => onReopen(n, text.trim()));
            else void run("close", () => onResolve(n, "done", text.trim()));
          }}
        >
          <Textarea
            autoFocus
            rows={2}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={mode === "reopen" ? "Что не так (необязательно)" : mode === "close" ? "Почему закрываете (необязательно)" : "Сообщение агенту"}
            className="text-xs"
          />
          {error && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</p>}
          <div className="flex gap-1">
            <Button type="submit" size="sm" className="h-7 text-xs" disabled={busy !== null || (mode === "reply" && !text.trim())}>
              {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Send className="h-3 w-3" />}
              {mode === "reopen" ? "Переоткрыть" : mode === "close" ? "Закрыть правку" : "Отправить"}
            </Button>
            <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setMode(null)}>
              Отмена
            </Button>
          </div>
        </form>
      )}
      {error && !mode && <p role="alert" className="ml-6 text-xs text-red-700 dark:text-red-300">{error}</p>}
    </li>
  );
}

/** «Все: VK, Shorts» / «Только: VK» — which platforms the edit applies to. */
function ScopeBadge({ note: n }: { note: GVideoNote }) {
  const names = n.audience.map((a) => a.accountName);
  if (n.shared && names.length > 1) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-1.5 text-[10px] text-sky-900 dark:bg-sky-950 dark:text-sky-200" title={`Правка для всех площадок с этим видео: ${names.join(", ")}`}>
        <Users className="h-3 w-3" aria-hidden />
        все: {names.join(", ")}
      </span>
    );
  }
  if (!n.shared) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-1.5 text-[10px] text-violet-900 dark:bg-violet-950 dark:text-violet-200" title="Правка только для этой площадки">
        <User className="h-3 w-3" aria-hidden />
        только: {names[0] ?? "эта площадка"}
      </span>
    );
  }
  return null;
}

function StatusPill({ status }: { status: GVideoNote["status"] }) {
  if (status === "open") return <span className="rounded-full bg-amber-100 px-1.5 text-[10px] text-amber-900 dark:bg-amber-950 dark:text-amber-200">открыта</span>;
  if (status === "done") return <span className="rounded-full bg-emerald-100 px-1.5 text-[10px] text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">✓ сделано</span>;
  return <span className="rounded-full bg-red-100 px-1.5 text-[10px] text-red-900 dark:bg-red-950 dark:text-red-200">✗ не сделано</span>;
}

export function noteSummary(n: Pick<GVideoNote, "kind" | "text" | "asset" | "props"> & { chunk?: GVideoNote["chunk"] }): string {
  const p = n.props;
  if (n.kind === "comment") return n.text ?? "";
  if (n.kind === "chunk") return `Чанк «${n.chunk?.name ?? "удалён"}»${n.text ? ` — ${n.text}` : ""}`;
  if (n.kind === "text") return `«${n.text ?? ""}»`;
  if (n.kind === "image") return `${n.asset?.name ?? "фото"}${p.fullFrame ? " · на весь кадр" : ""}${n.text ? ` — ${n.text}` : ""}`;
  const mode = p.audioMode === "replace" ? "вместо звука" : p.audioMode === "duck" ? `звук видео −${p.duckDb ?? 12} дБ` : "поверх";
  return `${n.asset?.name ?? "аудио"} · ${mode}${n.text ? ` — ${n.text}` : ""}`;
}

// ---- editor --------------------------------------------------------------------------------

function NoteEditor({ draft, setDraft, onSaveDraft, getTime, duration, projectId, thisPlatform, peers, mode = "video" }: NotesPanelProps & { draft: NoteDraft }) {
  const image = mode === "image";
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [picker, setPicker] = React.useState(false);
  const set = (patch: Partial<NoteDraft>) => setDraft({ ...draft, ...patch });
  const setProps = (patch: VideoNoteProps) => setDraft({ ...draft, props: { ...draft.props, ...patch } });
  const p = draft.props;
  const needsRange = !image && (draft.kind === "text" || draft.kind === "image");
  const needsAsset = draft.kind === "image" || draft.kind === "audio";
  const chunk = draft.kind === "chunk";

  const problem =
    !image && draft.endSec != null && draft.endSec <= draft.startSec
      ? "Конец должен быть позже начала"
      : needsRange && draft.endSec == null
        ? "Для вставки нужен отрезок: укажите конец"
        : (draft.kind === "comment" || draft.kind === "text") && !draft.text.trim()
          ? draft.kind === "comment"
            ? image ? "Напишите, что здесь нарисовать или поменять" : "Напишите, что поменять"
            : "Введите текст вставки"
          : chunk && !p.chunkId
            ? "Выберите чанк"
          : needsAsset && !draft.assetMediaId
            ? draft.kind === "image"
              ? "Выберите картинку"
              : "Выберите аудиофайл"
            : null;

  const save = async () => {
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onSaveDraft();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось сохранить");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="grid min-w-0 gap-2 border-b bg-muted/30 px-3 py-3"
      aria-label={draft.id ? "Изменение правки" : "Новая правка"}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          setDraft(null);
        }
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          void save();
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold">{draft.id ? "Изменить правку" : "Новая правка"}</span>
        {!draft.id && (
          <Segmented<VideoNoteKind>
            label="Вид правки"
            value={draft.kind}
            onChange={(kind) =>
              setDraft({
                ...draft,
                kind,
                props: DEFAULT_PROPS[kind],
                assetMediaId: null,
                asset: null,
                // keep the spot the human clicked
                ...(image && draft.props.x != null ? { props: { ...DEFAULT_PROPS[kind], x: draft.props.x, y: draft.props.y } } : {}),
                endSec: image ? null : draft.endSec ?? (kind === "text" || kind === "image" ? Math.min(duration, draft.startSec + 3) : null),
              })
            }
            items={KINDS_OF[mode].map((k) => ({ value: k, label: kindLabel(k, mode) }))}
          />
        )}
      </div>

      <ScopeChooser shared={draft.shared} onChange={(shared) => set({ shared })} thisPlatform={thisPlatform} peers={peers} what={image ? "картинка" : "ролик"} />

      {!image && <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
        <TimeField label="Начало" value={draft.startSec} onChange={(v) => set({ startSec: v ?? 0 })} onNow={() => set({ startSec: round1(getTime()) })} />
        <TimeField
          label={needsRange ? "Конец" : "Конец (необязательно)"}
          value={draft.endSec}
          optional={!needsRange}
          onChange={(v) => set({ endSec: v })}
          onNow={() => set({ endSec: round1(getTime()) })}
        />
      </div>}

      {(draft.kind === "comment" || draft.kind === "text") && (
        <div className="grid gap-1">
          <Label htmlFor="note-text" className="text-xs">
            {draft.kind === "comment" ? (image ? (p.fullFrame ? "Фон / вся картинка: что должно быть" : "Что здесь нарисовать или поменять") : "Что поменять") : image ? "Текст на картинке" : "Текст на видео"}
          </Label>
          <Textarea
            id="note-text"
            autoFocus
            rows={draft.kind === "comment" ? 3 : 2}
            value={draft.text}
            placeholder={
              draft.kind === "comment"
                ? image
                  ? p.fullFrame
                    ? "Например: фон — тёплый закат над морем, без людей, мягкий свет"
                    : "Например: здесь чашка кофе с паром, крупно"
                  : "Например: убрать логотип в углу, кадр темноват"
                : "Скидка −20% до 31.12"
            }
            onChange={(e) => set({ text: e.target.value })}
          />
          {draft.kind === "comment" && image && (
            <div className="space-y-1 text-[11px] text-muted-foreground">
              <label className="flex items-center gap-2 text-xs text-foreground">
                <Checkbox checked={!!p.fullFrame} onCheckedChange={(v) => setProps(v === true ? { fullFrame: true, x: undefined, y: undefined, w: undefined, h: undefined } : { fullFrame: false })} />
                Про всю картинку / фон
              </label>
              {!p.fullFrame &&
                (p.x != null ? (
                  <p>
                    {p.w != null && p.h != null ? `Область: ${Math.round(p.w)}% × ${Math.round(p.h)}%` : `Метка: ${Math.round(p.x)}% / ${Math.round(p.y ?? 0)}%`}. Кликните или протяните по картинке, чтобы
                    переставить.
                  </p>
                ) : (
                  <p>Кликните по картинке — метка, протяните — область.</p>
                ))}
            </div>
          )}
          {draft.kind === "comment" && !image && (
            <p className="text-[11px] text-muted-foreground">
              {p.x != null ? (
                <>
                  {p.w != null && p.h != null ? `Область на кадре: ${Math.round(p.w)}% × ${Math.round(p.h)}%` : `Точка на кадре: ${Math.round(p.x)}% / ${Math.round(p.y ?? 0)}%`}.{" "}
                  <button type="button" className="underline" onClick={() => setDraft({ ...draft, props: {} })}>
                    Убрать
                  </button>
                </>
              ) : (
                "Кликните по кадру для метки или протяните, чтобы выделить область."
              )}
            </p>
          )}
        </div>
      )}

      {chunk && <ChunkNoteFields projectId={projectId} draft={draft} setDraft={setDraft} image={image} />}

      {draft.kind === "text" && (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2 text-xs">
          <RangeField label="Размер" value={p.fontSize ?? 5} min={2} max={15} step={0.5} suffix="% высоты" onChange={(v) => setProps({ fontSize: v })} />
          <RangeField label="Ширина блока" value={p.w ?? 80} min={10} max={100} step={1} suffix="%" onChange={(v) => setProps({ w: v })} />
          <label className="flex items-center gap-2">
            Цвет
            <input type="color" value={p.color ?? "#ffffff"} onChange={(e) => setProps({ color: e.target.value })} className="h-7 w-10 rounded border" />
          </label>
          <label className="flex items-center gap-2">
            <Checkbox checked={p.background != null} onCheckedChange={(v) => setProps({ background: v === true ? "#000000" : null })} />
            Фон
            {p.background != null && (
              <input type="color" value={p.background.slice(0, 7)} onChange={(e) => setProps({ background: e.target.value })} className="h-7 w-10 rounded border" />
            )}
          </label>
          <label className="flex items-center gap-2">
            <Checkbox checked={p.bold !== false} onCheckedChange={(v) => setProps({ bold: v === true })} />
            Жирный
          </label>
          <span className="text-muted-foreground">{image ? "Позиция: кликните по картинке, где должен быть текст" : "Позиция: тяните блок на видео"}</span>
        </div>
      )}

      {needsAsset && (
        <div className="grid gap-1.5 text-xs">
          <div className="flex items-center gap-2">
            <Button type="button" variant="outline" size="sm" className="h-7 text-xs" onClick={() => setPicker(true)}>
              {draft.kind === "image" ? <ImageIcon className="h-3.5 w-3.5" /> : <Music className="h-3.5 w-3.5" />}
              {draft.asset ? "Заменить файл" : draft.kind === "image" ? "Выбрать картинку" : "Выбрать аудио"}
            </Button>
            <span className="truncate">{draft.asset?.name ?? "файл не выбран"}</span>
            {draft.asset?.av?.durationSec ? <span className="text-muted-foreground">{formatTime(draft.asset.av.durationSec)}</span> : null}
          </div>
          {draft.kind === "image" && (
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
              <label className="flex items-center gap-2">
                <Checkbox checked={!!p.fullFrame} onCheckedChange={(v) => setProps({ fullFrame: v === true, w: v === true ? 100 : 30 })} />
                {image ? "На всю картинку (фон)" : "На весь кадр"}
              </label>
              {!p.fullFrame && <RangeField label="Ширина" value={p.w ?? 30} min={5} max={100} step={1} suffix="%" onChange={(v) => setProps({ w: v })} />}
            </div>
          )}
          {draft.kind === "audio" && (
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-2">
              <NativeSelect aria-label="Как смешать со звуком видео" className="col-span-2 h-8 text-xs" value={p.audioMode ?? "overlay"} onChange={(e) => setProps({ audioMode: e.target.value as AudioMode, duckDb: e.target.value === "duck" ? (p.duckDb ?? 12) : undefined })}>
                {AUDIO_MODES.map((m) => (
                  <option key={m.value} value={m.value}>
                    {m.label}
                  </option>
                ))}
              </NativeSelect>
              <RangeField label="Громкость" value={Math.round((p.volume ?? 1) * 100)} min={0} max={200} step={5} suffix="%" onChange={(v) => setProps({ volume: v / 100 })} />
              {p.audioMode === "duck" && <RangeField label="Приглушить" value={p.duckDb ?? 12} min={3} max={40} step={1} suffix=" дБ" onChange={(v) => setProps({ duckDb: v })} />}
            </div>
          )}
          <Input value={draft.text} onChange={(e) => set({ text: e.target.value })} placeholder="Комментарий для агента (необязательно)" className="h-8 text-xs" />
        </div>
      )}

      {error && <p role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</p>}
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={busy}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : <Check aria-hidden />}
          {draft.id ? "Сохранить" : "Сохранить правку"}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)}>
          <X aria-hidden />
          Отмена
        </Button>
        <span className="ml-auto text-[11px] text-muted-foreground">Ctrl+Enter · Esc</span>
      </div>

      {needsAsset && (
        <MediaPicker
          projectId={projectId}
          open={picker}
          onOpenChange={setPicker}
          selectedIds={draft.assetMediaId ? [draft.assetMediaId] : []}
          kind={draft.kind === "image" ? "image" : "audio"}
          single
          title={draft.kind === "image" ? "Картинка для вставки" : "Аудио для вставки"}
          onConfirm={(ids, known) => {
            const asset = known.find((m) => m.id === ids[0]) ?? null;
            set({ assetMediaId: ids[0] ?? null, asset });
          }}
        />
      )}
    </form>
  );
}

/** «+ Чанк»: which chunk of the project, what to do with it here, optionally where in the frame. */
function ChunkNoteFields({ projectId, draft, setDraft, image }: { projectId: string; draft: NoteDraft; setDraft: (d: NoteDraft | null) => void; image: boolean }) {
  const list = useGql<{ chunks: Array<{ id: string; name: string; kind: string; isActive: boolean }> }>(
    `query NoteChunkList($projectId: ID!) { chunks(projectId: $projectId) { id name kind isActive } }`,
    { projectId },
    [projectId],
  );
  const chunks = list.data?.chunks ?? [];
  const p = draft.props;
  const current = chunks.find((c) => c.id === p.chunkId);
  if (list.data && !chunks.length) {
    return (
      <p className="text-xs text-muted-foreground">
        В проекте пока нет чанков.{" "}
        <a className="underline" href={routes.chunks(projectId)} target="_blank" rel="noreferrer">
          Создать чанк
        </a>{" "}
        (логотип, перебивку, ссылки…), потом вернитесь сюда.
      </p>
    );
  }
  return (
    <div className="grid gap-1.5">
      <Label htmlFor="note-chunk" className="text-xs">
        Чанк
      </Label>
      <NativeSelect
        id="note-chunk"
        className="h-8 text-xs"
        value={p.chunkId ? String(p.chunkId) : ""}
        onChange={(e) => setDraft({ ...draft, props: { ...p, chunkId: e.target.value ? e.target.value : undefined } })}
      >
        <option value="">{list.loading && !list.data ? "Загрузка…" : "Выберите чанк"}</option>
        {chunks.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name} · {chunkKind(c.kind).label}
            {c.isActive ? "" : " (в архиве)"}
          </option>
        ))}
      </NativeSelect>
      <Label htmlFor="note-text" className="text-xs">
        Что с ним сделать
      </Label>
      <Textarea
        id="note-text"
        rows={2}
        value={draft.text}
        placeholder={NOTE_PLACEHOLDER[current?.kind ?? ""] ?? "Что с ним сделать здесь"}
        onChange={(e) => setDraft({ ...draft, text: e.target.value })}
      />
      <p className="text-[11px] text-muted-foreground">
        {p.x != null ? (
          <>
            Место: {Math.round(p.x)}% / {Math.round(p.y ?? 0)}%.{" "}
            <button type="button" className="underline" onClick={() => setDraft({ ...draft, props: { chunkId: p.chunkId } })}>
              Убрать
            </button>
          </>
        ) : image ? (
          "Можно кликнуть по картинке, чтобы показать место."
        ) : (
          "Агент получит чанк с этим моментом. Можно кликнуть по кадру, чтобы показать место."
        )}
      </p>
    </div>
  );
}

/** For all platforms with this video, or only for this one. */
function ScopeChooser({
  shared,
  onChange,
  thisPlatform,
  peers,
  what = "ролик",
}: {
  shared: boolean;
  onChange: (v: boolean) => void;
  thisPlatform: string;
  peers: GNoteAudience[];
  what?: string;
}) {
  const all = [thisPlatform, ...peers.map((p) => p.accountName)];
  const option = (value: boolean, icon: React.ReactNode, title: string, hint: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={shared === value}
      onClick={() => onChange(value)}
      className={cn(
        "flex min-w-0 flex-1 items-start gap-1.5 rounded-md border px-2 py-1.5 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        shared === value ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-accent",
      )}
    >
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span className="min-w-0">
        <span className="block font-medium">{title}</span>
        <span className="block truncate text-[11px] text-muted-foreground" title={hint}>
          {hint}
        </span>
      </span>
    </button>
  );
  return (
    <div role="radiogroup" aria-label="Для каких площадок правка" className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-1.5">
      {option(true, <Users className="h-3.5 w-3.5" aria-hidden />, "Для всех площадок", peers.length ? all.join(", ") : `сейчас ${what} только в ${thisPlatform}`)}
      {option(false, <User className="h-3.5 w-3.5" aria-hidden />, `Только ${thisPlatform}`, "другие площадки не затронет")}
    </div>
  );
}

function TimeField({
  label,
  value,
  onChange,
  onNow,
  optional,
}: {
  label: string;
  value: number | null;
  onChange: (v: number | null) => void;
  onNow: () => void;
  optional?: boolean;
}) {
  const [text, setText] = React.useState(value == null ? "" : formatTime(value));
  const [bad, setBad] = React.useState(false);
  React.useEffect(() => {
    setText(value == null ? "" : formatTime(value));
    setBad(false);
  }, [value]);
  const id = React.useId();
  return (
    <div className="grid min-w-0 gap-1">
      <Label htmlFor={id} className="truncate text-xs">
        {label}
      </Label>
      <div className="flex min-w-0 gap-1">
        <Input
          id={id}
          value={text}
          aria-invalid={bad}
          placeholder={optional ? "точка" : "0:00.0"}
          className={cn("h-8 min-w-0 font-mono text-xs", bad && "border-red-500")}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            if (!text.trim() && optional) return onChange(null);
            const v = parseTime(text);
            if (v == null) setBad(true);
            else onChange(v);
          }}
        />
        <Button type="button" variant="outline" size="sm" className="h-8 shrink-0 px-2 text-[11px]" onClick={onNow} title="Взять время плейхеда">
          сейчас
        </Button>
      </div>
    </div>
  );
}

function RangeField({
  label,
  value,
  min,
  max,
  step,
  suffix,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix: string;
  onChange: (v: number) => void;
}) {
  const id = React.useId();
  return (
    <div className="grid gap-0.5">
      <label htmlFor={id} className="flex justify-between text-xs">
        <span>{label}</span>
        <span className="tabular-nums text-muted-foreground">
          {value}
          {suffix}
        </span>
      </label>
      <input id={id} type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-sky-600" />
    </div>
  );
}

const round1 = (n: number) => Math.round(n * 10) / 10;
