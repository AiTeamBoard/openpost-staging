import { parseId } from "../../models/ids.js";
import { AccountModel } from "../../models/Account.js";
import { AgentTaskModel } from "../../models/AgentTask.js";
import { AgentTaskLogModel } from "../../models/AgentTaskLog.js";
import { AgentTaskQuestionModel } from "../../models/AgentTaskQuestion.js";
import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { ConsultThreadModel } from "../../models/Consult.js";
import { ContentPlanModel } from "../../models/ContentPlan.js";
import { MediaFileModel } from "../../models/MediaFile.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { ProjectModel } from "../../models/Project.js";
import { ProjectNoteModel } from "../../models/ProjectNote.js";
import { PublicationModel } from "../../models/Publication.js";
import { ReviewEventModel } from "../../models/ReviewEvent.js";
import { RubricModel } from "../../models/Rubric.js";
import { VariantRevisionModel } from "../../models/VariantRevision.js";
import { VideoNoteModel } from "../../models/VideoNote.js";
import { liveBus, type LiveBus, type LiveEntity } from "./bus.js";

/**
 * Model hooks → live bus. Every write (UI GraphQL, MCP agents, scheduler, notifier) goes through
 * these models, so hooking them catches all of them. Events fire after the transaction commits
 * (a rolled-back write publishes nothing).
 *
 * Heartbeat-only writes (worker lastSeenAt, task heartbeat/lease) happen on every agent call; they
 * are throttled per row so open tabs don't refetch on each MCP request.
 */

type AnyModel = any;
type Attrs = Record<string, unknown>;

const NOISY_FIELDS = new Set([
  "lastSeenAt",
  "heartbeatAt",
  "lockedUntil",
  "leaseUntil",
  "updatedAt",
  "last_seen_at",
  "heartbeat_at",
  "locked_until",
  "lease_until",
  "updated_at",
]);
const NOISY_THROTTLE_MS = 30_000;

interface Target {
  model: AnyModel;
  entity: LiveEntity;
}

function targets(): Target[] {
  return [
    { model: ProjectModel, entity: "project" },
    { model: AccountModel, entity: "account" },
    { model: RubricModel, entity: "topic" },
    { model: PublicationModel, entity: "publication" },
    { model: PostVariantModel, entity: "variant" },
    { model: VariantRevisionModel, entity: "revision" },
    { model: ReviewEventModel, entity: "review" },
    // video notes are part of the review: same refetch as the journal
    { model: VideoNoteModel, entity: "review" },
    { model: MediaFileModel, entity: "media" },
    { model: AgentTaskModel, entity: "task" },
    // the work log is part of the task card
    { model: AgentTaskLogModel, entity: "task" },
    { model: AgentTaskQuestionModel, entity: "task" },
    { model: ContentPlanModel, entity: "plan" },
    { model: AgentWorkerModel, entity: "worker" },
    // a new message always moves its thread (lastSeq), so the thread alone is enough
    { model: ConsultThreadModel, entity: "consult" },
    // every write moves the note to its new version
    { model: ProjectNoteModel, entity: "note" },
  ];
}

/** Only a plain id: a `where` may hold an operator object instead. */
function scalarId(v: unknown): string | null {
  return parseId(v);
}

async function projectOfPublication(id: string | null): Promise<string | null> {
  if (!id) return null;
  const row = await PublicationModel.findByPk(id, { attributes: ["id", "projectId"] });
  return scalarId(row?.get("projectId"));
}

async function projectOfVariant(id: string | null): Promise<string | null> {
  if (!id) return null;
  const row = await PostVariantModel.findByPk(id, { attributes: ["id", "publicationId"] });
  return projectOfPublication(scalarId(row?.get("publicationId")));
}

/** projectId from the row's own attributes (or a `where`), walking up publication/variant. */
export async function resolveProjectId(entity: LiveEntity, attrs: Attrs): Promise<string | null> {
  if (entity === "worker") return null;
  if (entity === "project") return scalarId(attrs.id);
  const direct = scalarId(attrs.projectId);
  if (direct) return direct;
  const pub = scalarId(attrs.publicationId);
  if (pub) return projectOfPublication(pub);
  const variant = scalarId(attrs.variantId);
  if (variant) return projectOfVariant(variant);
  return null;
}

function attrsOf(instance: AnyModel): Attrs {
  return (typeof instance?.get === "function" ? instance.get({ plain: true }) : instance) ?? {};
}

function afterCommit(options: AnyModel, fn: () => void): void {
  const t = options?.transaction;
  if (t && typeof t.afterCommit === "function") t.afterCommit(fn);
  else fn();
}

export interface InstallLiveHooksOptions {
  bus?: LiveBus;
  now?: () => number;
}

/** Idempotent per model (named hooks are replaced, not duplicated). Returns an uninstall function. */
export function installLiveHooks(opts: InstallLiveHooksOptions = {}): () => void {
  const bus = opts.bus ?? liveBus();
  const now = opts.now ?? Date.now;
  const lastNoisy = new Map<string, number>();

  const emit = (entity: LiveEntity, attrs: Attrs) => {
    resolveProjectId(entity, attrs)
      .catch(() => null)
      .then((projectId) => bus.publish({ entity, projectId }));
  };

  /** Heartbeat-only update → publish at most once per NOISY_THROTTLE_MS per row. */
  const throttled = (entity: LiveEntity, fields: string[] | undefined, id: unknown): boolean => {
    if (!fields || fields.length === 0 || !fields.every((f) => NOISY_FIELDS.has(f))) return false;
    const key = `${entity}:${String(id)}`;
    const t = now();
    const last = lastNoisy.get(key);
    if (last !== undefined && t - last < NOISY_THROTTLE_MS) return true;
    lastNoisy.set(key, t);
    if (lastNoisy.size > 10_000) lastNoisy.clear();
    return false;
  };

  const HOOK = "openpost-live";
  const installed: Array<{ model: AnyModel; type: string }> = [];
  const add = (model: AnyModel, type: string, fn: (...args: any[]) => void) => {
    model.addHook(type, HOOK, fn);
    installed.push({ model, type });
  };

  for (const { model, entity } of targets()) {
    add(model, "afterCreate", (instance: AnyModel, options: AnyModel) => {
      const attrs = attrsOf(instance);
      afterCommit(options, () => emit(entity, attrs));
    });
    add(model, "afterUpdate", (instance: AnyModel, options: AnyModel) => {
      const attrs = attrsOf(instance);
      if (throttled(entity, options?.fields, attrs.id)) return;
      afterCommit(options, () => emit(entity, attrs));
    });
    add(model, "afterDestroy", (instance: AnyModel, options: AnyModel) => {
      const attrs = attrsOf(instance);
      afterCommit(options, () => emit(entity, attrs));
    });
    add(model, "afterBulkCreate", (instances: AnyModel[], options: AnyModel) => {
      const rows = (instances ?? []).map(attrsOf);
      afterCommit(options, () => rows.forEach((attrs) => emit(entity, attrs)));
    });
    // Model.update / Model.destroy: only the `where` is known. A scalar id there is enough to look
    // the row up (update) — a destroyed row is gone, so its project stays unknown (null).
    add(model, "afterBulkUpdate", (options: AnyModel) => {
      const where: Attrs = options?.where ?? {};
      const fields = Object.keys(options?.attributes ?? {});
      if (throttled(entity, fields, JSON.stringify(where))) return;
      afterCommit(options, () => {
        const id = scalarId(where.id);
        const known = scalarId(where.projectId) || scalarId(where.publicationId) || scalarId(where.variantId);
        if (known || !id || entity === "project") {
          emit(entity, where);
          return;
        }
        Promise.resolve(model.findByPk(id))
          .then((row: AnyModel) => emit(entity, row ? attrsOf(row) : where))
          .catch(() => bus.publish({ entity, projectId: null }));
      });
    });
    add(model, "afterBulkDestroy", (options: AnyModel) => {
      const where: Attrs = options?.where ?? {};
      afterCommit(options, () => emit(entity, where));
    });
  }

  return () => {
    for (const { model, type } of installed) model.removeHook(type, HOOK);
  };
}
