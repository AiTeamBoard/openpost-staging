import { Op, UniqueConstraintError, type Transaction } from "sequelize";
import { AgentWorkerModel } from "../models/AgentWorker.js";
import { ProjectNoteModel, ProjectNoteVersionModel } from "../models/ProjectNote.js";
import { getServices } from "./registry.js";
import { WorkflowError, notFound, type Actor } from "./workflow/contracts.js";

/**
 * The project's notes folder («Заметки»): plans and thoughts about the project, as text files with versions.
 * ChatGPT writes into its own folder (`chatgpt/…`, chatgpt/tools.ts), OpenPost agents and people anywhere.
 * A note is an opinion, not an instruction: nothing here is attached to tasks or chunks — a change to the project
 * goes through OpenPost (its tools or a task).
 */

export const NOTE_LIMITS = {
  /** Bytes (UTF-8) of one note. */
  maxBytes: 200 * 1024,
  /** Notes of one project. */
  maxNotes: 100,
  /** Versions kept per note; older ones are dropped. */
  maxVersions: 50,
  maxPath: 255,
  maxSegment: 80,
  maxDepth: 6,
} as const;

export const NOTE_EXTENSIONS = [".md", ".txt"] as const;
export const NOTE_WRITE_MODES = ["create", "replace", "append"] as const;
export type NoteWriteMode = (typeof NOTE_WRITE_MODES)[number];

/** ChatGPT's own folder in every project. */
export const CHATGPT_NOTES_FOLDER = "chatgpt";

const invalid = (message: string) => new WorkflowError("VALIDATION", message);
const SEGMENT_RE = /^[\p{L}\p{N} _.()-]+$/u;

const bytes = (text: string) => Buffer.byteLength(text, "utf8");

/**
 * `./Планы//week 1.md` → `Планы/week 1.md`. Refuses `..`, absolute paths, odd characters and other extensions.
 * With `folder`, a path outside it is put inside: `plan.md` → `chatgpt/plan.md`.
 */
export function normalizeNotePath(raw: unknown, opts: { folder?: string } = {}): string {
  if (typeof raw !== "string" || !raw.trim()) throw invalid("path is required, e.g. `chatgpt/plan.md`");
  let path = raw.trim().replaceAll("\\", "/");
  if (path.startsWith("/")) throw invalid("path must be relative, e.g. `chatgpt/plan.md`");
  const segments = path.split("/").filter((segment) => segment !== "" && segment !== ".");
  if (opts.folder && segments[0] !== opts.folder) segments.unshift(opts.folder);
  if (!segments.length) throw invalid("path is empty");
  if (segments.length > NOTE_LIMITS.maxDepth) throw invalid(`path is deeper than ${NOTE_LIMITS.maxDepth} folders`);
  for (const segment of segments) {
    if (segment === "..") throw invalid("path must not contain `..`");
    if (segment !== segment.trim()) throw invalid("a path part must not start or end with a space");
    if (segment.length > NOTE_LIMITS.maxSegment) throw invalid(`a path part is longer than ${NOTE_LIMITS.maxSegment} characters`);
    if (!SEGMENT_RE.test(segment) || segment.startsWith(".")) {
      throw invalid(`'${segment}': use letters, digits, spaces and _ - . ( ) only, not starting with a dot`);
    }
  }
  path = segments.join("/");
  if (path.length > NOTE_LIMITS.maxPath) throw invalid(`path is longer than ${NOTE_LIMITS.maxPath} characters`);
  const lower = path.toLowerCase();
  if (!NOTE_EXTENSIONS.some((ext) => lower.endsWith(ext) && lower.length > ext.length && !lower.endsWith(`/${ext}`))) {
    throw invalid(`a note is a text file: the path ends with ${NOTE_EXTENSIONS.join(" or ")}`);
  }
  return path;
}

/** A folder to list: `chatgpt`, `chatgpt/` or `` (everything). */
export function normalizeFolder(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string") throw invalid("folder must be a string");
  const segments = raw.trim().replaceAll("\\", "/").split("/").filter((segment) => segment !== "" && segment !== ".");
  if (segments.some((segment) => segment === "..")) throw invalid("folder must not contain `..`");
  return segments.length ? segments.join("/") : null;
}

async function assertProject(actor: Actor, projectId: string): Promise<void> {
  const access = getServices().access;
  if (!access) throw new WorkflowError("FORBIDDEN", "Project access is not available");
  await access.assertProject(actor, projectId);
}

async function authorOf(actor: Actor): Promise<{ createdByUserId: number | null; createdByWorkerId: string | null; authorName: string | null }> {
  if (actor.type === "agent") {
    const worker = await AgentWorkerModel.findByPk(actor.workerId, { attributes: ["id", "name"] });
    return { createdByUserId: null, createdByWorkerId: actor.workerId, authorName: worker?.name ?? null };
  }
  if (actor.type === "user") {
    return { createdByUserId: actor.userId, createdByWorkerId: null, authorName: actor.via === "assistant" ? "assistant" : null };
  }
  return { createdByUserId: null, createdByWorkerId: null, authorName: "system" };
}

export function noteVersionDTO(row: ProjectNoteVersionModel, opts: { content?: boolean } = {}) {
  return {
    number: row.number,
    size: row.size,
    mode: row.mode,
    author: {
      workerId: row.createdByWorkerId ?? null,
      userId: row.createdByUserId == null ? null : Number(row.createdByUserId),
      name: row.authorName ?? null,
    },
    createdAt: new Date(row.createdAt).toISOString(),
    ...(opts.content ? { content: row.content } : {}),
  };
}

export function noteDTO(row: ProjectNoteModel) {
  return {
    id: String(row.id),
    projectId: String(row.projectId),
    path: row.path,
    version: row.currentNumber,
    size: row.size,
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

async function findNote(projectId: string, path: string, transaction?: Transaction): Promise<ProjectNoteModel | null> {
  return ProjectNoteModel.findOne({ where: { projectId, path }, transaction });
}

async function currentVersion(note: ProjectNoteModel, transaction?: Transaction): Promise<ProjectNoteVersionModel | null> {
  if (!note.currentVersionId) return null;
  return ProjectNoteVersionModel.findByPk(note.currentVersionId, { transaction });
}

async function addVersion(
  note: ProjectNoteModel,
  content: string,
  mode: string,
  author: Awaited<ReturnType<typeof authorOf>>,
  transaction: Transaction,
): Promise<ProjectNoteVersionModel> {
  const number = note.currentNumber + 1;
  const size = bytes(content);
  const version = await ProjectNoteVersionModel.create({ noteId: note.id, number, content, size, mode, ...author } as never, { transaction });
  await note.update({ currentVersionId: version.id, currentNumber: number, size }, { transaction });
  // Keep the last maxVersions.
  const cutoff = number - NOTE_LIMITS.maxVersions;
  if (cutoff > 0) await ProjectNoteVersionModel.destroy({ where: { noteId: note.id, number: { [Op.lte]: cutoff } }, transaction });
  return version;
}

export interface WriteNoteInput {
  projectId: string;
  path: string;
  content: string;
  mode: NoteWriteMode;
  /** Optimistic lock: the version the writer read; another write since then → CONFLICT. */
  expectedVersion?: number | null;
}

/**
 * create — a new note (CONFLICT when the path exists); replace — the whole text (creates the note when missing);
 * append — adds to the end on a new line (creates when missing). Every write is a new version.
 */
export async function writeNote(actor: Actor, input: WriteNoteInput) {
  await assertProject(actor, input.projectId);
  if (typeof input.content !== "string") throw invalid("content must be a string");
  const author = await authorOf(actor);
  const sequelize = ProjectNoteModel.sequelize!;
  try {
    return await sequelize.transaction(async (transaction) => {
      let note = await findNote(input.projectId, input.path, transaction);
      if (note && input.mode === "create") {
        throw new WorkflowError("CONFLICT", `Note '${input.path}' already exists (version ${note.currentNumber}): use replace or append`);
      }
      if (input.expectedVersion != null && (note?.currentNumber ?? 0) !== input.expectedVersion) {
        throw new WorkflowError(
          "CONFLICT",
          `Note '${input.path}' is at version ${note?.currentNumber ?? 0}, not ${input.expectedVersion}: read it again and merge`,
        );
      }
      let content = input.content;
      if (note && input.mode === "append") {
        const previous = (await currentVersion(note, transaction))?.content ?? "";
        content = previous && !previous.endsWith("\n") ? `${previous}\n${input.content}` : `${previous}${input.content}`;
      }
      if (bytes(content) > NOTE_LIMITS.maxBytes) {
        throw invalid(`A note is at most ${NOTE_LIMITS.maxBytes / 1024} KB; this one would be ${Math.ceil(bytes(content) / 1024)} KB — split it`);
      }
      const created = !note;
      if (!note) {
        const count = await ProjectNoteModel.count({ where: { projectId: input.projectId }, transaction });
        if (count >= NOTE_LIMITS.maxNotes) {
          throw invalid(`The project has ${NOTE_LIMITS.maxNotes} notes already: extend or replace an existing one`);
        }
        note = await ProjectNoteModel.create({ projectId: input.projectId, path: input.path } as never, { transaction });
      }
      // The first version is a creation, whichever mode made it.
      const version = await addVersion(note, content, created ? "create" : input.mode, author, transaction);
      return { ...noteDTO(note), created, written: noteVersionDTO(version) };
    });
  } catch (error) {
    // Two writers creating the same path or version at once.
    if (error instanceof UniqueConstraintError) throw new WorkflowError("CONFLICT", `Note '${input.path}' was written at the same time: try again`);
    throw error;
  }
}

/** The note with its text (the current version, or `version`) and the list of versions. */
export async function getNote(actor: Actor, projectId: string, path: string, number?: number | null) {
  await assertProject(actor, projectId);
  const note = await findNote(projectId, path);
  if (!note) throw notFound(`Note '${path}'`);
  const versions = await ProjectNoteVersionModel.findAll({
    where: { noteId: note.id },
    attributes: { exclude: ["content"] },
    order: [["number", "DESC"]],
  });
  const version = number
    ? await ProjectNoteVersionModel.findOne({ where: { noteId: note.id, number } })
    : await currentVersion(note);
  if (!version) throw notFound(`Version ${number} of note '${path}'`);
  return {
    ...noteDTO(note),
    content: version.content,
    shownVersion: noteVersionDTO(version),
    versions: versions.map((row) => noteVersionDTO(row)),
  };
}

export async function listNotes(actor: Actor, projectId: string, folder?: string | null) {
  await assertProject(actor, projectId);
  // At most maxNotes rows: filtered here rather than with LIKE, whose `_` and `%` mean something else.
  const all = await ProjectNoteModel.findAll({ where: { projectId }, order: [["path", "ASC"]] });
  const rows = folder ? all.filter((row) => row.path.startsWith(`${folder}/`)) : all;
  return { items: rows.map(noteDTO), total: rows.length, limits: NOTE_LIMITS };
}

export async function deleteNote(actor: Actor, projectId: string, path: string) {
  await assertProject(actor, projectId);
  const note = await findNote(projectId, path);
  if (!note) throw notFound(`Note '${path}'`);
  await note.destroy();
  return { deleted: true, path };
}

/** A new version with the text of an old one: nothing is lost, the history stays. */
export async function restoreNote(actor: Actor, projectId: string, path: string, number: number) {
  await assertProject(actor, projectId);
  const author = await authorOf(actor);
  return ProjectNoteModel.sequelize!.transaction(async (transaction) => {
    const note = await findNote(projectId, path, transaction);
    if (!note) throw notFound(`Note '${path}'`);
    const old = await ProjectNoteVersionModel.findOne({ where: { noteId: note.id, number }, transaction });
    if (!old) throw notFound(`Version ${number} of note '${path}'`);
    const version = await addVersion(note, old.content, "restore", author, transaction);
    return { ...noteDTO(note), written: noteVersionDTO(version), restoredFrom: number };
  });
}
