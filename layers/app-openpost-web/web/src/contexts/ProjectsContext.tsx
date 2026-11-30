import React, {
  createContext,
  useContext,
  useState,
  useCallback,
  ReactNode,
  useEffect,
  useRef,
} from "react";
import {
  Project,
  Publication,
  PublicationVersion,
  Channel,
  ChannelType,
  Category,
  PublicationStatus,
} from "@/types";
import { GraphQLClientError, graphqlRequest } from "@/lib/graphql";
import { useAuth } from "@/contexts/AuthContext";
import { toast } from "@/components/ui/sonner";

interface ProjectsContextType {
  projects: Project[];
  isLoading: boolean;
  refresh: () => Promise<void>;
  addProject: (name: string, timezone: string) => Promise<void>;
  updateProject: (id: string, updates: Partial<Project>) => Promise<void>;
  deleteProject: (id: string) => Promise<void>;
  addPublication: (projectId: string, pub: Publication) => Promise<void>;
  updatePublication: (projectId: string, pubId: string, updates: Partial<Publication>) => Promise<void>;
  deletePublication: (projectId: string, pubId: string) => Promise<void>;
  uploadVariantMedia: (variantId: string, file: File) => Promise<string | null>;
  removeVariantMedia: (variantId: string, mediaUrl: string) => Promise<boolean>;
}

type JsonScalar = Record<string, unknown> | unknown[] | string | number | boolean | null;

interface GqlProjectModel {
  id: string;
  name: string;
  timezone: string;
  ownerId: string | null;
  createdAt: string;
  updatedAt: string;
}

interface GqlAccountModel {
  id: string;
  projectId: string;
  name: string;
  socialNetwork: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

interface GqlRubricModel {
  id: string;
  projectId: string;
  name: string;
  color: string | null;
  createdAt: string;
  updatedAt: string;
}

interface GqlPublicationModel {
  id: string;
  projectId: string;
  rubricId: string | null;
  name: string;
  scheduledAt: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
}

interface GqlPostVariantModel {
  id: string;
  publicationId: string;
  accountId: string | null;
  content: string;
  comment: string | null;
  scheduledAt: string | null;
  mediaUrls: string | null;
  createdAt: string;
  updatedAt: string;
}

interface GqlPublicationAccountModel {
  id: string;
  publicationId: string;
  accountId: string;
}

interface GqlAccountTokenState {
  accountId: string;
  hasToken: boolean;
}

export interface DashboardQueryResponse {
  projectModelList: GqlProjectModel[];
  accountModelList: GqlAccountModel[];
  accountTokenStateList: GqlAccountTokenState[];
  rubricModelList: GqlRubricModel[];
  publicationModelList: GqlPublicationModel[];
  postVariantModelList: GqlPostVariantModel[];
  publicationAccountModelList: GqlPublicationAccountModel[];
}

interface CreateProjectMutationResponse {
  createProjectModel: {
    id: string;
  } | null;
}

interface CreateAccountMutationResponse {
  createAccountModel: {
    id: string;
  } | null;
}

interface CreatePublicationMutationResponse {
  createPublicationModel: {
    id: string;
  } | null;
}

interface SetAccountTokenMutationResponse {
  setAccountToken: {
    success: boolean;
    accountId: string | null;
    error: string | null;
  };
}

interface UploadVariantMediaMutationResponse {
  uploadVariantMedia: {
    success: boolean;
    variantId: string | null;
    mediaFileId: string | null;
    mediaUrl: string | null;
    error: string | null;
  };
}

interface RemoveVariantMediaMutationResponse {
  removeVariantMedia: {
    success: boolean;
    variantId: string | null;
    mediaUrl: string | null;
    error: string | null;
  };
}

const ProjectsContext = createContext<ProjectsContextType | null>(null);

const DEFAULT_PROJECT_SETTINGS = "{}";
const DEFAULT_PUBLICATION_STATISTICS = "{}";
const DEFAULT_VARIANT_AUTOMATION_FLAGS = "{}";

const DASHBOARD_QUERY = `
query DashboardData {
  projectModelList {
    id
    name
    timezone
    ownerId
    createdAt
    updatedAt
  }
  accountModelList {
    id
    projectId
    name
    socialNetwork
    isActive
    createdAt
    updatedAt
  }
  accountTokenStateList {
    accountId
    hasToken
  }
  rubricModelList {
    id
    projectId
    name
    color
    createdAt
    updatedAt
  }
  publicationModelList {
    id
    projectId
    rubricId
    name
    scheduledAt
    status
    createdAt
    updatedAt
  }
  postVariantModelList {
    id
    publicationId
    accountId
    content
    comment
    scheduledAt
    mediaUrls
    createdAt
    updatedAt
  }
  publicationAccountModelList {
    id
    publicationId
    accountId
  }
}
`;

const CREATE_PROJECT_MUTATION = `
mutation CreateProject($input: ProjectModelInput!) {
  createProjectModel(input: $input) {
    id
  }
}
`;

const UPDATE_PROJECT_MUTATION = `
mutation UpdateProject($id: String!, $input: ProjectModelInput!) {
  updateProjectModel(id: $id, input: $input) {
    id
  }
}
`;

const DELETE_PROJECT_MUTATION = `
mutation DeleteProject($id: String!) {
  deleteProjectModel(id: $id)
}
`;

const CREATE_ACCOUNT_MUTATION = `
mutation CreateAccount($input: AccountModelInput!) {
  createAccountModel(input: $input) {
    id
  }
}
`;

const UPDATE_ACCOUNT_MUTATION = `
mutation UpdateAccount($id: String!, $input: AccountModelInput!) {
  updateAccountModel(id: $id, input: $input) {
    id
  }
}
`;

const DELETE_ACCOUNT_MUTATION = `
mutation DeleteAccount($id: String!) {
  deleteAccountModel(id: $id)
}
`;

const SET_ACCOUNT_TOKEN_MUTATION = `
mutation SetAccountToken($input: SetAccountTokenInput!) {
  setAccountToken(input: $input) {
    success
    accountId
    error
  }
}
`;

const CREATE_RUBRIC_MUTATION = `
mutation CreateRubric($input: RubricModelInput!) {
  createRubricModel(input: $input) {
    id
  }
}
`;

const UPDATE_RUBRIC_MUTATION = `
mutation UpdateRubric($id: String!, $input: RubricModelInput!) {
  updateRubricModel(id: $id, input: $input) {
    id
  }
}
`;

const DELETE_RUBRIC_MUTATION = `
mutation DeleteRubric($id: String!) {
  deleteRubricModel(id: $id)
}
`;

const CREATE_PUBLICATION_MUTATION = `
mutation CreatePublication($input: PublicationModelInput!) {
  createPublicationModel(input: $input) {
    id
  }
}
`;

const UPDATE_PUBLICATION_MUTATION = `
mutation UpdatePublication($id: String!, $input: PublicationModelInput!) {
  updatePublicationModel(id: $id, input: $input) {
    id
  }
}
`;

const DELETE_PUBLICATION_MUTATION = `
mutation DeletePublication($id: String!) {
  deletePublicationModel(id: $id)
}
`;

const CREATE_POST_VARIANT_MUTATION = `
mutation CreatePostVariant($input: PostVariantModelInput!) {
  createPostVariantModel(input: $input) {
    id
  }
}
`;

const UPDATE_POST_VARIANT_MUTATION = `
mutation UpdatePostVariant($id: String!, $input: PostVariantModelInput!) {
  updatePostVariantModel(id: $id, input: $input) {
    id
  }
}
`;

const DELETE_POST_VARIANT_MUTATION = `
mutation DeletePostVariant($id: String!) {
  deletePostVariantModel(id: $id)
}
`;

const CREATE_PUBLICATION_ACCOUNT_MUTATION = `
mutation CreatePublicationAccount($input: PublicationAccountModelInput!) {
  createPublicationAccountModel(input: $input) {
    id
  }
}
`;

const DELETE_PUBLICATION_ACCOUNT_MUTATION = `
mutation DeletePublicationAccount($id: String!) {
  deletePublicationAccountModel(id: $id)
}
`;

const UPLOAD_VARIANT_MEDIA_MUTATION = `
mutation UploadVariantMedia($input: UploadVariantMediaInput!) {
  uploadVariantMedia(input: $input) {
    success
    variantId
    mediaFileId
    mediaUrl
    error
  }
}
`;

const REMOVE_VARIANT_MEDIA_MUTATION = `
mutation RemoveVariantMedia($input: RemoveVariantMediaInput!) {
  removeVariantMedia(input: $input) {
    success
    variantId
    mediaUrl
    error
  }
}
`;

function nowIsoString(): string {
  return new Date().toISOString();
}

function normalizeId(value: unknown): string {
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }

  if (typeof value === "string") {
    return value;
  }

  return "";
}

function normalizeDateTime(value: unknown): string | null {
  if (value instanceof Date) {
    const timestamp = value.getTime();
    return Number.isFinite(timestamp) ? value.toISOString() : null;
  }

  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }

  if (typeof value === "string" && value.trim().length > 0) {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const timestamp = Number(trimmed);
      if (Number.isFinite(timestamp)) {
        return new Date(timestamp).toISOString();
      }
    }

    const timestamp = new Date(trimmed).getTime();
    if (Number.isFinite(timestamp)) {
      return new Date(timestamp).toISOString();
    }
  }

  return null;
}

function normalizeChannelType(value: unknown): ChannelType {
  if (
    value === "telegram" ||
    value === "vk" ||
    value === "twitter" ||
    value === "facebook" ||
    value === "webhook"
  ) {
    return value;
  }

  return "telegram";
}

function normalizePublicationStatus(value: unknown): PublicationStatus | null {
  if (
    value === "draft" ||
    value === "scheduled" ||
    value === "waiting" ||
    value === "published" ||
    value === "error"
  ) {
    return value;
  }

  if (value === "deleted") {
    return null;
  }

  return "draft";
}

function normalizeMediaUrls(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  }

  if (typeof value === "string" && value.trim().length > 0) {
    const trimmed = value.trim();
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
      }
    } catch {
      return [];
    }
  }

  return [];
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Failed to read file"));
    reader.onload = () => {
      const rawResult = typeof reader.result === "string" ? reader.result : "";
      const commaIndex = rawResult.indexOf(",");
      const base64Payload = commaIndex >= 0 ? rawResult.slice(commaIndex + 1) : rawResult;

      if (!base64Payload) {
        reject(new Error("File payload is empty"));
        return;
      }

      resolve(base64Payload);
    };
    reader.readAsDataURL(file);
  });
}

function formatRequestError(error: unknown, fallbackMessage: string): string {
  if (error instanceof GraphQLClientError) {
    const serverMessage = error.errors?.[0]?.message || error.message;
    return serverMessage || fallbackMessage;
  }

  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  return fallbackMessage;
}

function notifyRequestError(
  contextMessage: string,
  fallbackMessage: string,
  error: unknown
): void {
  console.error(contextMessage, error);
  toast.error(formatRequestError(error, fallbackMessage));
}

function sanitizeHtml(text: string): string {
  return text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

function pickPublicationName(publication: Publication): string {
  const firstText = publication.versions[0]?.text ?? "";
  const plainText = sanitizeHtml(firstText);

  if (plainText.length > 0) {
    return plainText.slice(0, 255);
  }

  return `Publication ${new Date().toISOString()}`;
}

function pickPublicationScheduledAt(publication: Publication): string | null {
  if (publication.status === "draft") {
    return null;
  }

  const dates = publication.versions
    .map((version) => new Date(version.scheduledAt).getTime())
    .filter((timeValue) => Number.isFinite(timeValue));

  if (dates.length === 0) {
    return nowIsoString();
  }

  return new Date(Math.min(...dates)).toISOString();
}

function uniqueAccountIds(versions: PublicationVersion[]): string[] {
  const seen = new Set<string>();
  const accountIds: string[] = [];

  for (const version of versions) {
    const accountId = normalizeId(version.channelId);
    if (!accountId || seen.has(accountId)) {
      continue;
    }

    seen.add(accountId);
    accountIds.push(accountId);
  }

  return accountIds;
}

function hasNonEmptyToken(channel: Channel): boolean {
  return typeof channel.token === "string" && channel.token.trim().length > 0;
}

function shouldSyncToken(channel: Channel): boolean {
  return Boolean(channel.tokenTouched) || hasNonEmptyToken(channel);
}

function toRecordMap<T extends { id: string }>(items: T[]): Record<string, T> {
  const map: Record<string, T> = {};

  for (const item of items) {
    const id = normalizeId(item.id);
    if (!id) {
      continue;
    }

    map[id] = {
      ...item,
      id,
    };
  }

  return map;
}

function groupBy<T>(items: T[], keyFn: (item: T) => string): Record<string, T[]> {
  const grouped: Record<string, T[]> = {};

  for (const item of items) {
    const key = keyFn(item);
    if (!key) {
      continue;
    }

    if (!grouped[key]) {
      grouped[key] = [];
    }

    grouped[key].push(item);
  }

  return grouped;
}

function mapPublicationToUI(
  publicationRecord: GqlPublicationModel,
  variantRecords: GqlPostVariantModel[],
  projectChannels: Channel[]
): Publication | null {
  const status = normalizePublicationStatus(publicationRecord.status);
  if (!status) {
    return null;
  }

  const fallbackChannelId = projectChannels[0]?.id ?? "";
  const fallbackDate =
    normalizeDateTime(publicationRecord.scheduledAt) ??
    normalizeDateTime(publicationRecord.createdAt) ??
    nowIsoString();

  const sortedVariants = [...variantRecords].sort((a, b) => {
    const leftDate = normalizeDateTime(a.createdAt);
    const rightDate = normalizeDateTime(b.createdAt);
    const left = leftDate ? new Date(leftDate).getTime() : Number.NaN;
    const right = rightDate ? new Date(rightDate).getTime() : Number.NaN;

    if (Number.isFinite(left) && Number.isFinite(right)) {
      return left - right;
    }

    return normalizeId(a.id).localeCompare(normalizeId(b.id));
  });

  let versions: PublicationVersion[] = sortedVariants.map((variant) => ({
    id: normalizeId(variant.id) || `variant-${Date.now()}`,
    channelId: normalizeId(variant.accountId) || fallbackChannelId,
    text: variant.content ?? "",
    scheduledAt: normalizeDateTime(variant.scheduledAt) ?? fallbackDate,
    mediaUrls: normalizeMediaUrls(variant.mediaUrls),
  }));

  if (versions.length === 0) {
    versions = [
      {
        id: `publication-${normalizeId(publicationRecord.id)}-fallback`,
        channelId: fallbackChannelId,
        text: publicationRecord.name ?? "",
        scheduledAt: fallbackDate,
        mediaUrls: [],
      },
    ];
  }

  const firstComment =
    sortedVariants.find((variant) => typeof variant.comment === "string" && variant.comment.trim().length > 0)
      ?.comment ?? undefined;

  return {
    id: normalizeId(publicationRecord.id),
    versions,
    status,
    rubricId: normalizeId(publicationRecord.rubricId) || null,
    firstComment,
    mediaUrls: versions.flatMap((version) => normalizeMediaUrls(version.mediaUrls ?? [])),
  };
}

function buildProjectState(payload: DashboardQueryResponse): {
  projects: Project[];
  projectRecords: Record<string, GqlProjectModel>;
  accountRecords: Record<string, GqlAccountModel>;
  rubricRecords: Record<string, GqlRubricModel>;
  publicationRecords: Record<string, GqlPublicationModel>;
  postVariantRecords: Record<string, GqlPostVariantModel>;
  publicationAccountRecords: Record<string, GqlPublicationAccountModel>;
} {
  const projectRecords = toRecordMap(payload.projectModelList ?? []);
  const accountRecords = toRecordMap(payload.accountModelList ?? []);
  const rubricRecords = toRecordMap(payload.rubricModelList ?? []);
  const publicationRecords = toRecordMap(payload.publicationModelList ?? []);
  const postVariantRecords = toRecordMap(payload.postVariantModelList ?? []);
  const publicationAccountRecords = toRecordMap(payload.publicationAccountModelList ?? []);
  const tokenStateByAccountId = new Map(
    (payload.accountTokenStateList ?? []).map((tokenState) => [
      normalizeId(tokenState.accountId),
      Boolean(tokenState.hasToken),
    ])
  );

  const accountsByProject = groupBy(Object.values(accountRecords), (account) =>
    normalizeId(account.projectId)
  );
  const rubricsByProject = groupBy(Object.values(rubricRecords), (rubric) =>
    normalizeId(rubric.projectId)
  );
  const publicationsByProject = groupBy(Object.values(publicationRecords), (publication) =>
    normalizeId(publication.projectId)
  );
  const variantsByPublication = groupBy(Object.values(postVariantRecords), (variant) =>
    normalizeId(variant.publicationId)
  );

  const projects = Object.values(projectRecords)
    .map((projectRecord) => {
      const projectId = normalizeId(projectRecord.id);
      const projectChannels: Channel[] = (accountsByProject[projectId] ?? []).map((account) => ({
        id: normalizeId(account.id),
        type: normalizeChannelType(account.socialNetwork),
        name: account.name ?? `Channel ${normalizeId(account.id)}`,
        token: "",
        hasStoredToken: tokenStateByAccountId.get(normalizeId(account.id)) ?? false,
        tokenTouched: false,
      }));

      const projectCategories: Category[] = (rubricsByProject[projectId] ?? []).map((rubric) => ({
        id: normalizeId(rubric.id),
        name: rubric.name ?? `Rubric ${normalizeId(rubric.id)}`,
      }));

      const projectPublications: Publication[] = (publicationsByProject[projectId] ?? [])
        .map((publication) =>
          mapPublicationToUI(
            publication,
            variantsByPublication[normalizeId(publication.id)] ?? [],
            projectChannels
          )
        )
        .filter((publication): publication is Publication => publication !== null);

      return {
        id: projectId,
        name: projectRecord.name ?? `Project ${projectId}`,
        timezone: projectRecord.timezone ?? "UTC",
        channels: projectChannels,
        categories: projectCategories,
        publications: projectPublications,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, "ru"));

  return {
    projects,
    projectRecords,
    accountRecords,
    rubricRecords,
    publicationRecords,
    postVariantRecords,
    publicationAccountRecords,
  };
}

function buildProjectInput(record: GqlProjectModel, updates: Partial<Project>): Record<string, JsonScalar> {
  return {
    id: normalizeId(record.id),
    name: updates.name?.trim() || record.name,
    timezone: updates.timezone || record.timezone || "UTC",
    settings: DEFAULT_PROJECT_SETTINGS,
    ownerId: normalizeId(record.ownerId) || null,
    createdAt: record.createdAt || nowIsoString(),
    updatedAt: nowIsoString(),
  };
}

function normalizePublicationForMutation(
  fallbackPublication: Publication | null,
  updates: Partial<Publication>
): Publication | null {
  if (fallbackPublication) {
    return {
      ...fallbackPublication,
      ...updates,
      versions: updates.versions ?? fallbackPublication.versions,
      mediaUrls: updates.mediaUrls ?? fallbackPublication.mediaUrls,
    };
  }

  if (!updates.id || !updates.status || !updates.versions) {
    return null;
  }

  return {
    id: updates.id,
    status: updates.status,
    rubricId: updates.rubricId ?? null,
    versions: updates.versions,
    firstComment: updates.firstComment,
    mediaUrls: updates.mediaUrls ?? [],
  };
}

function buildPostVariantInput(
  publicationId: string,
  version: PublicationVersion,
  comment: string | null,
  createdAt: string
): Record<string, JsonScalar> {
  const accountId = normalizeId(version.channelId) || null;
  const scheduledAt = normalizeDateTime(version.scheduledAt);

  return {
    publicationId,
    accountId,
    content: version.text ?? "",
    comment,
    scheduledAt,
    mediaUrls: JSON.stringify(normalizeMediaUrls(version.mediaUrls ?? [])),
    automationFlags: DEFAULT_VARIANT_AUTOMATION_FLAGS,
    createdAt,
    updatedAt: nowIsoString(),
  };
}

export const useProjects = () => {
  const ctx = useContext(ProjectsContext);
  if (!ctx) throw new Error("useProjects must be used within ProjectsProvider");
  return ctx;
};

export const ProjectsProvider = ({
  children,
  initialDashboard,
}: {
  children: ReactNode;
  initialDashboard?: DashboardQueryResponse | null;
}) => {
  const { isAuthenticated, isAuthLoading } = useAuth();
  // Initial state is seeded from server-rendered Inertia props (SSR), so the
  // dashboard is already populated on first paint without a client fetch.
  const seeded = initialDashboard ? buildProjectState(initialDashboard) : null;
  const [projects, setProjects] = useState<Project[]>(seeded?.projects ?? []);
  const [isLoading, setIsLoading] = useState(false);
  const seededOnceRef = useRef<boolean>(Boolean(seeded));

  const projectRecordsRef = useRef<Record<string, GqlProjectModel>>(seeded?.projectRecords ?? {});
  const accountRecordsRef = useRef<Record<string, GqlAccountModel>>(seeded?.accountRecords ?? {});
  const rubricRecordsRef = useRef<Record<string, GqlRubricModel>>(seeded?.rubricRecords ?? {});
  const publicationRecordsRef = useRef<Record<string, GqlPublicationModel>>(seeded?.publicationRecords ?? {});
  const postVariantRecordsRef = useRef<Record<string, GqlPostVariantModel>>(seeded?.postVariantRecords ?? {});
  const publicationAccountRecordsRef = useRef<Record<string, GqlPublicationAccountModel>>(seeded?.publicationAccountRecords ?? {});

  const clearCachedRecords = useCallback(() => {
    projectRecordsRef.current = {};
    accountRecordsRef.current = {};
    rubricRecordsRef.current = {};
    publicationRecordsRef.current = {};
    postVariantRecordsRef.current = {};
    publicationAccountRecordsRef.current = {};
  }, []);

  const refresh = useCallback(async () => {
    if (!isAuthenticated) {
      setProjects([]);
      clearCachedRecords();
      return;
    }

    setIsLoading(true);
    try {
      const payload = await graphqlRequest<DashboardQueryResponse>(DASHBOARD_QUERY);
      const normalized = buildProjectState(payload);

      projectRecordsRef.current = normalized.projectRecords;
      accountRecordsRef.current = normalized.accountRecords;
      rubricRecordsRef.current = normalized.rubricRecords;
      publicationRecordsRef.current = normalized.publicationRecords;
      postVariantRecordsRef.current = normalized.postVariantRecords;
      publicationAccountRecordsRef.current = normalized.publicationAccountRecords;
      setProjects(normalized.projects);
    } catch (error) {
      notifyRequestError(
        "Failed to load projects from GraphQL backend",
        "Не удалось загрузить данные проектов",
        error
      );
      setProjects([]);
      clearCachedRecords();
    } finally {
      setIsLoading(false);
    }
  }, [clearCachedRecords, isAuthenticated]);

  useEffect(() => {
    if (isAuthLoading) {
      return;
    }

    if (!isAuthenticated) {
      setProjects([]);
      setIsLoading(false);
      clearCachedRecords();
      return;
    }

    // Data was already provided by SSR props on the first mount — skip the
    // redundant initial fetch. Subsequent mutations still call refresh().
    if (seededOnceRef.current) {
      seededOnceRef.current = false;
      return;
    }

    void refresh();
  }, [clearCachedRecords, isAuthLoading, isAuthenticated, refresh]);

  const syncChannels = useCallback(async (projectId: string, channels: Channel[]) => {
    const existing = Object.values(accountRecordsRef.current).filter(
      (account) => normalizeId(account.projectId) === projectId
    );
    const existingById = new Map(existing.map((account) => [normalizeId(account.id), account]));
    const requestedById = new Map(channels.map((channel) => [normalizeId(channel.id), channel]));

    for (const account of existing) {
      const accountId = normalizeId(account.id);
      if (requestedById.has(accountId)) {
        continue;
      }

      await graphqlRequest(DELETE_ACCOUNT_MUTATION, { id: accountId });
    }

    for (const channel of channels) {
      const channelId = normalizeId(channel.id);
      const existingAccount = existingById.get(channelId);
      const channelName = channel.name.trim();
      const channelType = normalizeChannelType(channel.type);
      const timestamp = nowIsoString();

      if (!channelName) {
        continue;
      }

      if (!existingAccount) {
        const created = await graphqlRequest<CreateAccountMutationResponse>(
          CREATE_ACCOUNT_MUTATION,
          {
            input: {
              projectId,
              name: channelName,
              socialNetwork: channelType,
              isActive: true,
              createdAt: timestamp,
              updatedAt: timestamp,
            },
          }
        );

        const createdAccountId = normalizeId(created.createAccountModel?.id);
        if (createdAccountId && hasNonEmptyToken(channel)) {
          const tokenMutation = await graphqlRequest<SetAccountTokenMutationResponse>(
            SET_ACCOUNT_TOKEN_MUTATION,
            {
              input: {
                accountId: createdAccountId,
                token: channel.token.trim(),
              },
            }
          );
          if (!tokenMutation.setAccountToken?.success) {
            throw new Error(
              tokenMutation.setAccountToken?.error ?? "Failed to save channel token"
            );
          }
        }

        continue;
      }

      if (
        existingAccount.name === channelName &&
        normalizeChannelType(existingAccount.socialNetwork) === channelType
      ) {
        if (shouldSyncToken(channel)) {
          const tokenMutation = await graphqlRequest<SetAccountTokenMutationResponse>(
            SET_ACCOUNT_TOKEN_MUTATION,
            {
              input: {
                accountId: normalizeId(existingAccount.id),
                token: channel.token.trim(),
              },
            }
          );
          if (!tokenMutation.setAccountToken?.success) {
            throw new Error(
              tokenMutation.setAccountToken?.error ?? "Failed to save channel token"
            );
          }
        }
        continue;
      }

      await graphqlRequest(UPDATE_ACCOUNT_MUTATION, {
        id: normalizeId(existingAccount.id),
        input: {
          id: normalizeId(existingAccount.id),
          projectId,
          name: channelName,
          socialNetwork: channelType,
          isActive: existingAccount.isActive ?? true,
          createdAt: existingAccount.createdAt || timestamp,
          updatedAt: timestamp,
        },
      });

      if (shouldSyncToken(channel)) {
        const tokenMutation = await graphqlRequest<SetAccountTokenMutationResponse>(
          SET_ACCOUNT_TOKEN_MUTATION,
          {
            input: {
              accountId: normalizeId(existingAccount.id),
              token: channel.token.trim(),
            },
          }
        );
        if (!tokenMutation.setAccountToken?.success) {
          throw new Error(
            tokenMutation.setAccountToken?.error ?? "Failed to save channel token"
          );
        }
      }
    }
  }, []);

  const syncCategories = useCallback(async (projectId: string, categories: Category[]) => {
    const existing = Object.values(rubricRecordsRef.current).filter(
      (rubric) => normalizeId(rubric.projectId) === projectId
    );
    const existingById = new Map(existing.map((rubric) => [normalizeId(rubric.id), rubric]));
    const requestedById = new Map(categories.map((category) => [normalizeId(category.id), category]));

    for (const rubric of existing) {
      const rubricId = normalizeId(rubric.id);
      if (requestedById.has(rubricId)) {
        continue;
      }

      await graphqlRequest(DELETE_RUBRIC_MUTATION, { id: rubricId });
    }

    for (const category of categories) {
      const categoryId = normalizeId(category.id);
      const existingRubric = existingById.get(categoryId);
      const categoryName = category.name.trim();
      const timestamp = nowIsoString();

      if (!categoryName) {
        continue;
      }

      if (!existingRubric) {
        await graphqlRequest(CREATE_RUBRIC_MUTATION, {
          input: {
            projectId,
            name: categoryName,
            color: null,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        });
        continue;
      }

      if (existingRubric.name === categoryName) {
        continue;
      }

      await graphqlRequest(UPDATE_RUBRIC_MUTATION, {
        id: normalizeId(existingRubric.id),
        input: {
          id: normalizeId(existingRubric.id),
          projectId,
          name: categoryName,
          color: existingRubric.color ?? null,
          createdAt: existingRubric.createdAt || timestamp,
          updatedAt: timestamp,
        },
      });
    }
  }, []);

  const addProject = useCallback(
    async (name: string, timezone: string) => {
      if (!isAuthenticated) {
        return;
      }

      const timestamp = nowIsoString();
      const trimmedName = name.trim();
      if (!trimmedName) {
        return;
      }

      try {
        await graphqlRequest<CreateProjectMutationResponse>(CREATE_PROJECT_MUTATION, {
          input: {
            name: trimmedName,
            timezone,
            settings: DEFAULT_PROJECT_SETTINGS,
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        });

        await refresh();
      } catch (error) {
        notifyRequestError("Failed to create project", "Не удалось создать проект", error);
      }
    },
    [isAuthenticated, refresh]
  );

  const updateProject = useCallback(
    async (id: string, updates: Partial<Project>) => {
      if (!isAuthenticated) {
        return;
      }

      const projectId = normalizeId(id);
      const currentRecord = projectRecordsRef.current[projectId];
      if (!currentRecord) {
        return;
      }

      try {
        if (updates.name !== undefined || updates.timezone !== undefined) {
          await graphqlRequest(UPDATE_PROJECT_MUTATION, {
            id: projectId,
            input: buildProjectInput(currentRecord, updates),
          });
        }

        if (updates.channels) {
          await syncChannels(projectId, updates.channels);
        }

        if (updates.categories) {
          await syncCategories(projectId, updates.categories);
        }

        await refresh();
      } catch (error) {
        notifyRequestError("Failed to update project", "Не удалось сохранить проект", error);
      }
    },
    [isAuthenticated, refresh, syncCategories, syncChannels]
  );

  const deleteProject = useCallback(
    async (id: string) => {
      if (!isAuthenticated) {
        return;
      }

      try {
        await graphqlRequest(DELETE_PROJECT_MUTATION, { id: normalizeId(id) });
        await refresh();
      } catch (error) {
        notifyRequestError("Failed to delete project", "Не удалось удалить проект", error);
      }
    },
    [isAuthenticated, refresh]
  );

  const syncPublicationAccounts = useCallback(async (publicationId: string, accountIds: string[]) => {
    const existing = Object.values(publicationAccountRecordsRef.current).filter(
      (link) => normalizeId(link.publicationId) === publicationId
    );
    const existingByAccountId = new Map(existing.map((link) => [normalizeId(link.accountId), link]));
    const desiredSet = new Set(accountIds);

    for (const link of existing) {
      const accountId = normalizeId(link.accountId);
      if (desiredSet.has(accountId)) {
        continue;
      }

      await graphqlRequest(DELETE_PUBLICATION_ACCOUNT_MUTATION, { id: normalizeId(link.id) });
    }

    for (const accountId of desiredSet) {
      if (!accountId) {
        continue;
      }

      if (existingByAccountId.has(accountId)) {
        continue;
      }

      await graphqlRequest(CREATE_PUBLICATION_ACCOUNT_MUTATION, {
        input: {
          publicationId,
          accountId,
        },
      });
    }
  }, []);

  const addPublication = useCallback(
    async (projectId: string, publication: Publication) => {
      if (!isAuthenticated) {
        return;
      }

      const normalizedProjectId = normalizeId(projectId);
      const timestamp = nowIsoString();
      const scheduledAt = pickPublicationScheduledAt(publication);
      const publicationStatus = normalizePublicationStatus(publication.status) ?? "draft";
      const publicationName = pickPublicationName(publication);

      try {
        const created = await graphqlRequest<CreatePublicationMutationResponse>(
          CREATE_PUBLICATION_MUTATION,
          {
            input: {
              projectId: normalizedProjectId,
              rubricId: normalizeId(publication.rubricId) || null,
              name: publicationName,
              scheduledAt,
              status: publicationStatus,
              statistics: DEFAULT_PUBLICATION_STATISTICS,
              createdAt: timestamp,
              updatedAt: timestamp,
            },
          }
        );

        const createdPublicationId = normalizeId(created.createPublicationModel?.id);
        if (!createdPublicationId) {
          await refresh();
          return;
        }

        const preparedVersions =
          publication.versions.length > 0
            ? publication.versions
            : [
                {
                  id: `tmp-${Date.now()}`,
                  channelId: "",
                  text: "",
                  scheduledAt: scheduledAt ?? timestamp,
                },
              ];

        await Promise.all(
          preparedVersions.map((version, index) =>
            graphqlRequest(CREATE_POST_VARIANT_MUTATION, {
              input: buildPostVariantInput(
                createdPublicationId,
                version,
                index === 0 ? publication.firstComment ?? null : null,
                timestamp
              ),
            })
          )
        );

        await syncPublicationAccounts(createdPublicationId, uniqueAccountIds(preparedVersions));
        await refresh();
      } catch (error) {
        notifyRequestError("Failed to create publication", "Не удалось создать публикацию", error);
      }
    },
    [isAuthenticated, refresh, syncPublicationAccounts]
  );

  const updatePublication = useCallback(
    async (projectId: string, pubId: string, updates: Partial<Publication>) => {
      if (!isAuthenticated) {
        return;
      }

      const normalizedPublicationId = normalizeId(pubId);
      const currentProject = projects.find((project) => project.id === normalizeId(projectId));
      const currentPublication = currentProject?.publications.find(
        (publication) => normalizeId(publication.id) === normalizedPublicationId
      );
      const mergedPublication = normalizePublicationForMutation(currentPublication ?? null, updates);
      if (!mergedPublication) {
        return;
      }

      const publicationRecord = publicationRecordsRef.current[normalizedPublicationId];
      if (!publicationRecord) {
        await addPublication(projectId, mergedPublication);
        return;
      }

      const timestamp = nowIsoString();
      const mergedStatus = normalizePublicationStatus(mergedPublication.status) ?? "draft";
      const preparedVersions =
        mergedPublication.versions.length > 0
          ? mergedPublication.versions
          : [
              {
                id: `tmp-${Date.now()}`,
                channelId: "",
                text: "",
                scheduledAt: pickPublicationScheduledAt(mergedPublication) ?? timestamp,
              },
            ];

      const existingVariants = Object.values(postVariantRecordsRef.current).filter(
        (variant) => normalizeId(variant.publicationId) === normalizedPublicationId
      );
      const existingVariantsById = new Map(
        existingVariants.map((variant) => [normalizeId(variant.id), variant])
      );
      const desiredVariantIds = new Set(preparedVersions.map((version) => normalizeId(version.id)));

      try {
        await graphqlRequest(UPDATE_PUBLICATION_MUTATION, {
          id: normalizedPublicationId,
          input: {
            id: normalizedPublicationId,
            projectId: normalizeId(publicationRecord.projectId),
            rubricId: normalizeId(mergedPublication.rubricId) || null,
            name: pickPublicationName(mergedPublication),
            scheduledAt: pickPublicationScheduledAt(mergedPublication),
            status: mergedStatus,
            statistics: DEFAULT_PUBLICATION_STATISTICS,
            createdAt: publicationRecord.createdAt || timestamp,
            updatedAt: timestamp,
          },
        });

        for (const existingVariant of existingVariants) {
          const existingVariantId = normalizeId(existingVariant.id);
          if (!existingVariantId || desiredVariantIds.has(existingVariantId)) {
            continue;
          }

          await graphqlRequest(DELETE_POST_VARIANT_MUTATION, {
            id: existingVariantId,
          });
        }

        for (const [index, version] of preparedVersions.entries()) {
          const versionId = normalizeId(version.id);
          const existingVariant = versionId ? existingVariantsById.get(versionId) : undefined;
          const comment = index === 0 ? mergedPublication.firstComment ?? null : null;

          if (existingVariant) {
            await graphqlRequest(UPDATE_POST_VARIANT_MUTATION, {
              id: versionId,
              input: buildPostVariantInput(
                normalizedPublicationId,
                version,
                comment,
                existingVariant.createdAt || timestamp
              ),
            });
            continue;
          }

          await graphqlRequest(CREATE_POST_VARIANT_MUTATION, {
            input: buildPostVariantInput(normalizedPublicationId, version, comment, timestamp),
          });
        }

        await syncPublicationAccounts(normalizedPublicationId, uniqueAccountIds(preparedVersions));
        await refresh();
      } catch (error) {
        notifyRequestError("Failed to update publication", "Не удалось обновить публикацию", error);
      }
    },
    [addPublication, isAuthenticated, projects, refresh, syncPublicationAccounts]
  );

  const deletePublication = useCallback(
    async (_projectId: string, pubId: string) => {
      if (!isAuthenticated) {
        return;
      }

      try {
        await graphqlRequest(DELETE_PUBLICATION_MUTATION, {
          id: normalizeId(pubId),
        });
        await refresh();
      } catch (error) {
        notifyRequestError("Failed to delete publication", "Не удалось удалить публикацию", error);
      }
    },
    [isAuthenticated, refresh]
  );

  const uploadVariantMedia = useCallback(
    async (variantId: string, file: File): Promise<string | null> => {
      if (!isAuthenticated) {
        return null;
      }

      const normalizedVariantId = normalizeId(variantId);
      if (!normalizedVariantId) {
        return null;
      }

      try {
        const payload = await fileToBase64(file);
        const response = await graphqlRequest<UploadVariantMediaMutationResponse>(
          UPLOAD_VARIANT_MEDIA_MUTATION,
          {
            input: {
              variantId: normalizedVariantId,
              fileName: file.name || `media-${Date.now()}`,
              mimeType: file.type || "application/octet-stream",
              contentBase64: payload,
            },
          }
        );

        const result = response.uploadVariantMedia;
        if (!result?.success || !result.mediaUrl) {
          throw new Error(result?.error ?? "Failed to upload media");
        }

        await refresh();
        return result.mediaUrl;
      } catch (error) {
        notifyRequestError("Failed to upload variant media", "Не удалось загрузить медиа", error);
        return null;
      }
    },
    [isAuthenticated, refresh]
  );

  const removeVariantMedia = useCallback(
    async (variantId: string, mediaUrl: string): Promise<boolean> => {
      if (!isAuthenticated) {
        return false;
      }

      const normalizedVariantId = normalizeId(variantId);
      const normalizedMediaUrl = typeof mediaUrl === "string" ? mediaUrl.trim() : "";
      if (!normalizedVariantId || !normalizedMediaUrl) {
        return false;
      }

      try {
        const response = await graphqlRequest<RemoveVariantMediaMutationResponse>(
          REMOVE_VARIANT_MEDIA_MUTATION,
          {
            input: {
              variantId: normalizedVariantId,
              mediaUrl: normalizedMediaUrl,
            },
          }
        );

        const result = response.removeVariantMedia;
        if (!result?.success) {
          throw new Error(result?.error ?? "Failed to remove media");
        }

        await refresh();
        return true;
      } catch (error) {
        notifyRequestError("Failed to remove variant media", "Не удалось удалить медиа", error);
        return false;
      }
    },
    [isAuthenticated, refresh]
  );

  return (
    <ProjectsContext.Provider
      value={{
        projects,
        isLoading,
        refresh,
        addProject,
        updateProject,
        deleteProject,
        addPublication,
        updatePublication,
        deletePublication,
        uploadVariantMedia,
        removeVariantMedia,
      }}
    >
      {children}
    </ProjectsContext.Provider>
  );
};
