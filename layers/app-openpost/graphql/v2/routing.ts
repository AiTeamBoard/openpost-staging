import { ContentPlanModel } from "../../models/ContentPlan.js";
import { PostVariantModel } from "../../models/PostVariant.js";
import { PublicationModel } from "../../models/Publication.js";
import { RubricModel } from "../../models/Rubric.js";
import {
  loadProjectRoutingAccounts,
  normalizeAudienceRules,
  normalizeMediaPresets,
  normalizeNetworkFormats,
  normalizeSelectionMode,
  resolveAudienceSelection,
  validateAudienceRules,
  validateNetworkFormats,
} from "../../services/audienceRouting.js";
import { isVariantFormat } from "../../services/formats.js";
import { computePostProgress, excludePostOutput, restorePostOutput, saveEditorialBase } from "../../services/postRules.js";
import { resolvePlanSelection, topicAccountIds } from "../../services/topics.js";
import { notFound, type UserActor } from "../../services/workflow/contracts.js";
import { jsonArray } from "../../services/workflow/dto.js";
import { authed, id, invalid, services, str, type Resolver } from "./context.js";
import { planDTO } from "./mappers.js";

export const ROUTING_SDL = `
extend type Query {
  "A2: Preview included, excluded and needsDecision accounts for dynamic audience routing rules."
  previewAudienceSelection(projectId: ID!, input: JSON!): JSON!
  "A3: Previous routing versions saved for a content plan."
  planRuleHistory(planId: ID!): JSON!
  "Stage 5: Required outputs, exclusions, editorial base and exact completion counters for a publication."
  publicationProgress(publicationId: ID!): JSON!
}

extend type Mutation {
  "A3: Safely migrate a single content plan to audience routing rules, keeping a versioned backup and reporting sibling impact."
  migratePlanRouting(planId: ID!, input: JSON!): JSON!
  "A3: Roll back a content plan's routing config to a saved version."
  rollbackPlanRouting(planId: ID!, version: Int!): JSON!
  "Stage 5: Exclude one (accountId, format) output from this publication only with a required reason."
  excludePublicationOutput(publicationId: ID!, accountId: ID!, format: String!, reason: String!): JSON!
  "Stage 5: Restore a previously excluded (accountId, format) output without re-approving or creating tasks."
  restorePublicationOutput(publicationId: ID!, accountId: ID!, format: String!): JSON!
  "Stage 4: Save an editorial base draft on the audience language without requiring Telegram."
  setPublicationEditorialBase(publicationId: ID!, input: JSON!): JSON!
}
`;

async function loadScopedPlan(actor: UserActor, planId: string): Promise<ContentPlanModel> {
  const plan = await ContentPlanModel.findByPk(planId);
  if (!plan) throw notFound("Content plan");
  await services().access.assertProject(actor, String(plan.projectId));
  return plan;
}

async function loadScopedPublication(actor: UserActor, publicationId: string): Promise<PublicationModel> {
  const pub = await PublicationModel.findByPk(publicationId);
  if (!pub) throw notFound("Publication");
  await services().access.assertProject(actor, String(pub.projectId));
  return pub;
}

function planSnapshotOf(plan: ContentPlanModel) {
  return {
    selectionMode: normalizeSelectionMode(plan.selectionMode),
    accountIds: jsonArray(plan.accountIds),
    excludedAccountIds: jsonArray(plan.excludedAccountIds),
    audienceRules: normalizeAudienceRules(plan.audienceRules),
    networkFormats: normalizeNetworkFormats(plan.networkFormats),
    variantFormats: plan.variantFormats ?? {},
    mediaPresets: normalizeMediaPresets(plan.mediaPresets),
    prototypeAccountId: plan.prototypeAccountId ? String(plan.prototypeAccountId) : null,
  };
}

export const routingQueries: Record<string, Resolver> = {
  previewAudienceSelection: authed(async (actor, args) => {
    const projectId = id(args.projectId, "projectId");
    await services().access.assertProject(actor, projectId);
    const input = (args.input ?? {}) as Record<string, unknown>;
    const { accounts, audienceNames } = await loadProjectRoutingAccounts(projectId);
    const refTopicId =
      typeof input.topicId === "string" && input.topicId
        ? input.topicId
        : typeof input.postTypeId === "string" && input.postTypeId
          ? input.postTypeId
          : null;
    const type = refTopicId ? await RubricModel.findOne({ where: { id: refTopicId, projectId } }) : null;
    if (refTopicId && !type) throw notFound("Topic / post type");
    const validatedRules = input.audienceRules !== undefined ? await validateAudienceRules(projectId, input.audienceRules) : [];
    const networkFormats = input.networkFormats !== undefined ? validateNetworkFormats(input.networkFormats) : {};
    const primary: Record<string, ReturnType<typeof isVariantFormat> extends true ? never : never> = {};
    const variantFormats: Record<string, string[]> = {};
    if (input.variantFormats && typeof input.variantFormats === "object") {
      for (const [k, v] of Object.entries(input.variantFormats as Record<string, unknown>)) {
        if (typeof v === "string" && isVariantFormat(v)) variantFormats[k] = [v];
        else if (Array.isArray(v)) variantFormats[k] = v.filter(isVariantFormat);
      }
    }
    void primary;
    return resolveAudienceSelection({
      accounts,
      audienceNames,
      baseType: type
        ? {
            mode: normalizeSelectionMode(type.selectionMode),
            accountIds: topicAccountIds(type),
            rules: normalizeAudienceRules(type.audienceRules),
            excludedAccountIds: jsonArray(type.excludedAccountIds),
            networkFormats: normalizeNetworkFormats(type.networkFormats),
            variantFormats: type.variantFormats ?? {},
            mediaPresets: normalizeMediaPresets(type.mediaPresets),
          }
        : null,
      plan: {
        mode: normalizeSelectionMode(input.selectionMode),
        accountIds: Array.isArray(input.accountIds) ? input.accountIds.map(String) : [],
        rules: validatedRules,
        excludedAccountIds: Array.isArray(input.excludedAccountIds) ? input.excludedAccountIds.map(String) : [],
        networkFormats,
        variantFormats: variantFormats as Record<string, Array<import("../../models/enums.js").VariantFormat>>,
        prototypeAccountId: typeof input.prototypeAccountId === "string" ? input.prototypeAccountId : null,
        mediaPresets: normalizeMediaPresets(input.mediaPresets),
      },
    });
  }),

  planRuleHistory: authed(async (actor, args) => {
    const plan = await loadScopedPlan(actor, id(args.planId, "planId"));
    return Array.isArray(plan.ruleHistory) ? plan.ruleHistory : [];
  }),

  publicationProgress: authed(async (actor, args) => {
    const pub = await loadScopedPublication(actor, id(args.publicationId, "publicationId"));
    const variants = await PostVariantModel.findAll({ where: { publicationId: pub.id }, order: [["id", "ASC"]] });
    return computePostProgress(pub, variants);
  }),
};

export const routingMutations: Record<string, Resolver> = {
  migratePlanRouting: authed(async (actor, args) => {
    const plan = await loadScopedPlan(actor, id(args.planId, "planId"));
    const projectId = String(plan.projectId);
    const input = (args.input ?? {}) as Record<string, unknown>;
    const before = await resolvePlanSelection(plan);
    const history = Array.isArray(plan.ruleHistory) ? [...plan.ruleHistory] : [];
    const nextVersion = history.length + 1;
    const backup = {
      version: nextVersion,
      savedAt: new Date().toISOString(),
      savedByUserId: actor.userId,
      snapshot: planSnapshotOf(plan),
    };
    const nextRules = input.audienceRules !== undefined ? await validateAudienceRules(projectId, input.audienceRules) : normalizeAudienceRules(plan.audienceRules);
    const nextNetFormats = input.networkFormats !== undefined ? validateNetworkFormats(input.networkFormats) : normalizeNetworkFormats(plan.networkFormats);
    await plan.update({
      selectionMode: normalizeSelectionMode(input.selectionMode ?? "rules"),
      audienceRules: nextRules,
      networkFormats: nextNetFormats,
      ...(input.mediaPresets !== undefined ? { mediaPresets: normalizeMediaPresets(input.mediaPresets) } : {}),
      ...(Array.isArray(input.excludedAccountIds) ? { excludedAccountIds: input.excludedAccountIds.map(String) } : {}),
      ruleHistory: [...history, backup],
    });
    const after = await resolvePlanSelection(plan);
    const refId = plan.topicId ?? plan.postTypeId;
    const siblings = refId
      ? (await ContentPlanModel.findAll({ where: { projectId } }))
          .filter((p) => String(p.id) !== String(plan.id) && (String(p.topicId ?? "") === String(refId) || String(p.postTypeId ?? "") === String(refId)))
          .map((p) => ({ id: String(p.id), name: p.name, untouched: true }))
      : [];
    return {
      plan: planDTO(plan),
      backupVersion: nextVersion,
      before: { count: before.included.length, accountIds: before.included.map((a) => a.accountId) },
      after: { count: after.included.length, accountIds: after.included.map((a) => a.accountId), needsDecision: after.needsDecision },
      siblings,
    };
  }),

  rollbackPlanRouting: authed(async (actor, args) => {
    const plan = await loadScopedPlan(actor, id(args.planId, "planId"));
    const version = Number(args.version);
    const history = Array.isArray(plan.ruleHistory) ? plan.ruleHistory : [];
    const entry = history.find((item) => Number((item as Record<string, unknown>).version) === version) as
      | { snapshot?: Record<string, unknown> }
      | undefined;
    if (!entry?.snapshot) throw invalid(`Rule version ${version} not found`, { field: "version" });
    await plan.update(entry.snapshot as never);
    const resolved = await resolvePlanSelection(plan);
    return { plan: planDTO(plan), restoredVersion: version, resolved };
  }),

  excludePublicationOutput: authed(async (actor, args) => {
    const pub = await loadScopedPublication(actor, id(args.publicationId, "publicationId"));
    const format = str(args.format, "format");
    if (!format || !isVariantFormat(format)) throw invalid("Invalid format", { field: "format" });
    await excludePostOutput(pub, { accountId: id(args.accountId, "accountId"), format, reason: str(args.reason, "reason") ?? "" }, actor);
    const variants = await PostVariantModel.findAll({ where: { publicationId: pub.id }, order: [["id", "ASC"]] });
    return computePostProgress(pub, variants);
  }),

  restorePublicationOutput: authed(async (actor, args) => {
    const pub = await loadScopedPublication(actor, id(args.publicationId, "publicationId"));
    const format = str(args.format, "format");
    if (!format || !isVariantFormat(format)) throw invalid("Invalid format", { field: "format" });
    await restorePostOutput(pub, { accountId: id(args.accountId, "accountId"), format }, actor);
    const variants = await PostVariantModel.findAll({ where: { publicationId: pub.id }, order: [["id", "ASC"]] });
    return computePostProgress(pub, variants);
  }),

  setPublicationEditorialBase: authed(async (actor, args) => {
    const pub = await loadScopedPublication(actor, id(args.publicationId, "publicationId"));
    const input = (args.input ?? {}) as Record<string, unknown>;
    return saveEditorialBase(
      pub,
      {
        language: typeof input.language === "string" ? input.language : null,
        title: typeof input.title === "string" ? input.title : null,
        content: typeof input.content === "string" ? input.content : "",
        mediaIds: Array.isArray(input.mediaIds) ? input.mediaIds.map(String) : [],
        note: typeof input.note === "string" ? input.note : null,
        approved: input.approved === true,
      },
      actor,
    );
  }),
};
