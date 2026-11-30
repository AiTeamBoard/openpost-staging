import type { Request } from "express";
import { Op } from "sequelize";
import type { AuthUser } from "./AuthService.js";

type ModelRecord = Record<string, unknown>;

type RequestWithModels = Request & {
  appManager?: {
    sequelize?: {
      models?: Record<string, any>;
    };
  };
};

/**
 * Server-side equivalent of the webapp `DashboardData` GraphQL query. It loads
 * every dashboard collection scoped to the authenticated user and returns a
 * JSON-serializable payload whose shape matches `DashboardQueryResponse` on the
 * frontend, so the existing `buildProjectState` consumer needs no changes.
 */
export interface DashboardPayload {
  projectModelList: ModelRecord[];
  accountModelList: ModelRecord[];
  accountTokenStateList: { accountId: string; hasToken: boolean }[];
  rubricModelList: ModelRecord[];
  publicationModelList: ModelRecord[];
  postVariantModelList: ModelRecord[];
  publicationAccountModelList: ModelRecord[];
}

function getModel(req: RequestWithModels, modelName: string): any {
  const model = req.appManager?.sequelize?.models?.[modelName];
  if (!model) {
    throw new Error(`Model ${modelName} is not registered`);
  }
  return model;
}

function toPlain(row: unknown): ModelRecord {
  if (row && typeof (row as { get?: unknown }).get === "function") {
    return (row as { get: (opts: { plain: boolean }) => ModelRecord }).get({ plain: true });
  }
  return (row ?? {}) as ModelRecord;
}

function toId(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

function toIso(value: unknown): string | null {
  if (!value) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return String(value);
}

function hasTokenInCredentials(value: unknown): boolean {
  if (!value || typeof value !== "object") {
    return false;
  }
  const token = (value as Record<string, unknown>).token;
  return typeof token === "string" && token.trim().length > 0;
}

export async function buildDashboardPayload(
  req: Request,
  user: AuthUser
): Promise<DashboardPayload> {
  const request = req as RequestWithModels;
  const userId = Number(user.id);

  const ProjectModel = getModel(request, "ProjectModel");
  const AccountModel = getModel(request, "AccountModel");
  const RubricModel = getModel(request, "RubricModel");
  const PublicationModel = getModel(request, "PublicationModel");
  const PostVariantModel = getModel(request, "PostVariantModel");
  const PublicationAccountModel = getModel(request, "PublicationAccountModel");

  const projectRows: ModelRecord[] = (
    await ProjectModel.findAll({ where: { ownerId: userId } })
  ).map(toPlain);
  const projectIds = projectRows
    .map((p) => Number(p.id))
    .filter((id) => Number.isFinite(id));

  const inProjects = { projectId: { [Op.in]: projectIds } };

  const [accountRows, rubricRows, publicationRows] = await Promise.all([
    projectIds.length ? AccountModel.findAll({ where: inProjects }) : [],
    projectIds.length ? RubricModel.findAll({ where: inProjects }) : [],
    projectIds.length ? PublicationModel.findAll({ where: inProjects }) : [],
  ]);

  const accounts: ModelRecord[] = accountRows.map(toPlain);
  const rubrics: ModelRecord[] = rubricRows.map(toPlain);
  const publications: ModelRecord[] = publicationRows.map(toPlain);

  const publicationIds = publications
    .map((p) => Number(p.id))
    .filter((id) => Number.isFinite(id));
  const inPublications = { publicationId: { [Op.in]: publicationIds } };

  const [variantRows, publicationAccountRows] = await Promise.all([
    publicationIds.length ? PostVariantModel.findAll({ where: inPublications }) : [],
    publicationIds.length ? PublicationAccountModel.findAll({ where: inPublications }) : [],
  ]);

  const variants: ModelRecord[] = variantRows.map(toPlain);
  const publicationAccounts: ModelRecord[] = publicationAccountRows.map(toPlain);

  return {
    projectModelList: projectRows.map((p) => ({
      id: toId(p.id),
      name: (p.name as string) ?? "",
      timezone: (p.timezone as string) ?? "",
      ownerId: p.ownerId === null || p.ownerId === undefined ? null : toId(p.ownerId),
      createdAt: toIso(p.createdAt),
      updatedAt: toIso(p.updatedAt),
    })),
    accountModelList: accounts.map((a) => ({
      id: toId(a.id),
      projectId: toId(a.projectId),
      name: (a.name as string) ?? "",
      socialNetwork: (a.socialNetwork as string) ?? "",
      isActive: Boolean(a.isActive),
      createdAt: toIso(a.createdAt),
      updatedAt: toIso(a.updatedAt),
    })),
    accountTokenStateList: accounts.map((a) => ({
      accountId: toId(a.id),
      hasToken: hasTokenInCredentials(a.credentials),
    })),
    rubricModelList: rubrics.map((r) => ({
      id: toId(r.id),
      projectId: toId(r.projectId),
      name: (r.name as string) ?? "",
      color: (r.color as string | null) ?? null,
      createdAt: toIso(r.createdAt),
      updatedAt: toIso(r.updatedAt),
    })),
    publicationModelList: publications.map((p) => ({
      id: toId(p.id),
      projectId: toId(p.projectId),
      rubricId: p.rubricId === null || p.rubricId === undefined ? null : toId(p.rubricId),
      name: (p.name as string) ?? "",
      scheduledAt: toIso(p.scheduledAt),
      status: (p.status as string) ?? "",
      createdAt: toIso(p.createdAt),
      updatedAt: toIso(p.updatedAt),
    })),
    postVariantModelList: variants.map((v) => ({
      id: toId(v.id),
      publicationId: toId(v.publicationId),
      accountId: v.accountId === null || v.accountId === undefined ? null : toId(v.accountId),
      content: (v.content as string) ?? "",
      comment: (v.comment as string | null) ?? null,
      scheduledAt: toIso(v.scheduledAt),
      mediaUrls: typeof v.mediaUrls === "string" ? v.mediaUrls : v.mediaUrls == null ? null : JSON.stringify(v.mediaUrls),
      createdAt: toIso(v.createdAt),
      updatedAt: toIso(v.updatedAt),
    })),
    publicationAccountModelList: publicationAccounts.map((pa) => ({
      id: toId(pa.id),
      publicationId: toId(pa.publicationId),
      accountId: toId(pa.accountId),
    })),
  };
}
