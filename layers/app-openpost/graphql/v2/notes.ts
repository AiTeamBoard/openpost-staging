import {
  NOTE_WRITE_MODES,
  deleteNote,
  getNote,
  listNotes,
  normalizeFolder,
  normalizeNotePath,
  restoreNote,
  writeNote,
} from "../../services/notes.js";
import { WorkflowError } from "../../services/workflow/contracts.js";
import { authed, id, oneOf, type Resolver } from "./context.js";

/**
 * «Заметки» for the UI: the project's notes folder (ChatGPT's plans and thoughts in `chatgpt/`, agents' and people's
 * anywhere). A person reads, edits, rolls back and deletes; MCP has the same as openpost.notes.* (mcp/tools/notes.ts).
 */

export const NOTES_SDL = /* GraphQL */ `
"Who wrote a version of a note: a worker (ChatGPT's connection is one), or a person."
type NoteAuthor {
  workerId: ID
  userId: Int
  name: String
}

type NoteVersion {
  number: Int!
  "Bytes (UTF-8)."
  size: Int!
  "create | replace | append | restore"
  mode: String!
  author: NoteAuthor!
  createdAt: String!
}

"A file of the project's notes folder. An opinion, not an instruction: never attached to tasks."
type ProjectNote {
  id: ID!
  projectId: ID!
  "chatgpt/plan.md"
  path: String!
  "Number of the current version."
  version: Int!
  size: Int!
  createdAt: String!
  updatedAt: String!
}

type ProjectNoteDetail {
  id: ID!
  projectId: ID!
  path: String!
  version: Int!
  size: Int!
  createdAt: String!
  updatedAt: String!
  "Text of shownVersion."
  content: String!
  shownVersion: NoteVersion!
  "Newest first; the oldest ones beyond the limit are dropped."
  versions: [NoteVersion!]!
}

extend type Query {
  "Files of the project's notes folder, by path. folder: e.g. chatgpt."
  projectNotes(projectId: ID!, folder: String): [ProjectNote!]!
  "One note with its text (current version or version) and its versions; null when there is no such note."
  projectNote(projectId: ID!, path: String!, version: Int): ProjectNoteDetail
}

extend type Mutation {
  "mode: create | replace (default) | append. expectedVersion guards against overwriting someone's newer text."
  writeProjectNote(projectId: ID!, path: String!, content: String!, mode: String, expectedVersion: Int): ProjectNote!
  "An old version's text becomes the new current version."
  restoreProjectNote(projectId: ID!, path: String!, version: Int!): ProjectNote!
  deleteProjectNote(projectId: ID!, path: String!): Boolean!
}
`;

export const noteQueries: Record<string, Resolver> = {
  projectNotes: authed(async (actor, args) => (await listNotes(actor, id(args.projectId, "projectId"), normalizeFolder(args.folder))).items),

  projectNote: authed(async (actor, args) => {
    const path = normalizeNotePath(args.path);
    try {
      return await getNote(actor, id(args.projectId, "projectId"), path, args.version == null ? null : Number(args.version));
    } catch (error) {
      if (error instanceof WorkflowError && error.code === "NOT_FOUND") return null;
      throw error;
    }
  }),
};

export const noteMutations: Record<string, Resolver> = {
  writeProjectNote: authed(async (actor, args) => {
    const mode = oneOf(args.mode ?? undefined, NOTE_WRITE_MODES, "mode") ?? "replace";
    return writeNote(actor, {
      projectId: id(args.projectId, "projectId"),
      path: normalizeNotePath(args.path),
      content: String(args.content ?? ""),
      mode,
      expectedVersion: args.expectedVersion == null ? undefined : Number(args.expectedVersion),
    });
  }),

  restoreProjectNote: authed(async (actor, args) =>
    restoreNote(actor, id(args.projectId, "projectId"), normalizeNotePath(args.path), Number(args.version)),
  ),

  deleteProjectNote: authed(async (actor, args) => {
    await deleteNote(actor, id(args.projectId, "projectId"), normalizeNotePath(args.path));
    return true;
  }),
};
