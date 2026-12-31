import { buildBindingsReport, compareBindingsChange, entityUsage, type BindingsChangeInput } from "../../services/bindings.js";
import { authed, id, invalid, services, str, type Resolver } from "./context.js";

const USAGE_KINDS = ["account", "audience", "postType", "topic", "chunk"] as const;
const COMPARE_KINDS = ["account", "postType", "topic", "plan", "chunk"] as const;

export const BINDINGS_SDL = `
extend type Query {
  "A1: Read-only audit of accounts, audiences, post types, plans, chunks and publication back-traces."
  bindingsReport(projectId: ID!): JSON!
  "A1: Where an account, audience, post type or chunk is used across future runs, current work and history."
  entityUsage(projectId: ID!, kind: String!, id: ID!): JSON!
  "A1: Read-only Now/After diff for a simulated account, post type, plan or chunk change."
  compareBindingsChange(projectId: ID!, input: JSON!): JSON!
}
`;

export const bindingsQueries: Record<string, Resolver> = {
  bindingsReport: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await services().access.assertProject(actor, projectId);
    return buildBindingsReport(projectId);
  }),
  entityUsage: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await services().access.assertProject(actor, projectId);
    const kind = str(args.kind, "kind");
    if (!kind || !USAGE_KINDS.includes(kind as (typeof USAGE_KINDS)[number])) {
      throw invalid(`kind must be one of: ${USAGE_KINDS.join(", ")}`, { field: "kind" });
    }
    return entityUsage(projectId, kind as (typeof USAGE_KINDS)[number], id(args.id, "id"));
  }),
  compareBindingsChange: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await services().access.assertProject(actor, projectId);
    const raw = (args.input ?? {}) as Record<string, unknown>;
    const kind = str(raw.kind, "kind");
    if (!kind || !COMPARE_KINDS.includes(kind as (typeof COMPARE_KINDS)[number])) {
      throw invalid(`input.kind must be one of: ${COMPARE_KINDS.join(", ")}`, { field: "input.kind" });
    }
    const entityId = id(raw.id, "input.id");
    return compareBindingsChange(projectId, {
      kind: kind as BindingsChangeInput["kind"],
      id: entityId,
      patch: raw.patch && typeof raw.patch === "object" ? (raw.patch as Record<string, unknown>) : {},
    });
  }),
};
