import type { Request } from "express";
import type { ModelStatic, Model } from "sequelize";
import type { AuthOperation, AuthResult } from "@nodeknit/app-graphql";
import {
  assertOwnedReferences,
  projectAuthHandler,
  projectScopedAuthHandler,
  publicationAccountAuthHandler,
  publicationScopedAuthHandler,
} from "../services/AuthService.js";

type AuthHandler = (req: Request, where: any, operation: AuthOperation) => Promise<AuthResult<any>>;

/** The GraphQL models of the layer and the access rule of each (as in their @GQLModel). */
const GUARDED_MODELS: Record<string, AuthHandler> = {
  ProjectModel: projectAuthHandler,
  AccountModel: projectScopedAuthHandler,
  RubricModel: projectScopedAuthHandler,
  PublicationModel: projectScopedAuthHandler,
  MediaFileModel: projectScopedAuthHandler,
  WebhookSubscriptionModel: projectScopedAuthHandler,
  PostVariantModel: publicationScopedAuthHandler,
  JobModel: publicationScopedAuthHandler,
  PublicationAccountModel: publicationAccountAuthHandler,
};

/**
 * v2 workflow state that only WorkflowService / MediaService may write (status changes are
 * journaled, approval must match what a human saw, media bytes come only through uploads).
 * Stripped from the legacy create/update input, silently, so old clients keep working.
 */
export const PROTECTED_FIELDS: Record<string, readonly string[]> = {
  PostVariantModel: [
    "status",
    "currentRevisionId",
    "approvedRevisionId",
    "approvedByUserId",
    "approvedAt",
    "mediaIds",
    "externalUrl",
    "screenshotMediaId",
    "publishedAt",
    "errorReason",
    "needsHuman",
  ],
  MediaFileModel: ["storagePath", "status", "source"],
};

/** Removes PROTECTED_FIELDS (and `content` of a variant that has revisions — it mirrors the current one). */
export async function stripProtectedInput(
  context: GraphQLContext,
  name: string,
  input: unknown,
  id?: unknown,
): Promise<Record<string, unknown>> {
  const values: Record<string, unknown> = { ...((input ?? {}) as Record<string, unknown>) };
  for (const field of PROTECTED_FIELDS[name] ?? []) delete values[field];
  if (name === "PostVariantModel" && id != null && "content" in values) {
    const revisions = await modelOf(context, "VariantRevisionModel").count({ where: { variantId: id } as never });
    if (revisions > 0) delete values.content;
  }
  return values;
}

type GraphQLContext = { req: Request & { appManager?: { sequelize?: { models?: Record<string, unknown> } } } };

function modelOf(context: GraphQLContext, name: string): ModelStatic<Model> {
  const model = context.req.appManager?.sequelize?.models?.[name];
  if (!model) {
    throw new Error(`Model ${name} is not registered`);
  }
  return model as ModelStatic<Model>;
}

/**
 * create/update of every OpenPost model, in place of app-graphql's generated ones (same names
 * and arguments, so the schema and the clients are unchanged).
 *
 * app-graphql checks only the record being changed: its authHandler never sees the input of an
 * update, and the `where` it returns is ignored on create. So an owner could move a record to
 * another user (`ownerId`) or into someone else's project (`projectId`, …). Here the input's
 * references are checked as well (assertOwnedReferences) — records stay with their user.
 */
export function buildGuardedMutations() {
  const Mutation: Record<string, (parent: unknown, args: any, context: GraphQLContext) => Promise<unknown>> = {};

  for (const [name, authHandler] of Object.entries(GUARDED_MODELS)) {
    Mutation[`create${name}`] = async (_parent, { input }, context) => {
      // The handler may stamp the input (the owner of a new project), so it runs first.
      const auth = await authHandler(context.req, input, "create");
      if (!auth.success) {
        throw new Error("Access denied");
      }
      const values = await stripProtectedInput(context, name, input);
      await assertOwnedReferences(context.req, values);
      return modelOf(context, name).create(values);
    };

    Mutation[`update${name}`] = async (_parent, { id, input }, context) => {
      const auth = await authHandler(context.req, { id }, "update");
      if (!auth.success) {
        throw new Error("Access denied");
      }
      const instance = await modelOf(context, name).findOne({ where: { id, ...(auth.where ?? {}) } });
      if (!instance) {
        return null;
      }
      const values = await stripProtectedInput(context, name, input, instance.get("id"));
      await assertOwnedReferences(context.req, values);
      await instance.update(values);
      return instance;
    };
  }

  return { Mutation };
}
