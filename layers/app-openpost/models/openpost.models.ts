import { AccountModel } from "./Account.js";
import { AgentTaskModel } from "./AgentTask.js";
import { AgentWorkerModel } from "./AgentWorker.js";
import { ContentPlanModel } from "./ContentPlan.js";
import { JobModel } from "./Job.js";
import { MediaFileModel } from "./MediaFile.js";
import { PostVariantModel } from "./PostVariant.js";
import { ProjectModel } from "./Project.js";
import { PublicationAccountModel } from "./PublicationAccount.js";
import { PublicationModel } from "./Publication.js";
import { ReviewEventModel } from "./ReviewEvent.js";
import { RubricModel } from "./Rubric.js";
import { VariantRevisionModel } from "./VariantRevision.js";
import { WebhookSubscriptionModel } from "./WebhookSubscription.js";

/** v1 models: auto-exposed via app-graphql (gqlModels) and adminizer. */
export const OPENPOST_MODELS = [
  ProjectModel,
  AccountModel,
  RubricModel,
  PublicationModel,
  PublicationAccountModel,
  PostVariantModel,
  MediaFileModel,
  JobModel,
  WebhookSubscriptionModel,
];

/**
 * v2 models. Registered with sequelize only; NOT auto-exposed through GraphQL/adminizer —
 * the UI reaches them via graphql/v2 (custom resolvers over WorkflowService), the agent via MCP.
 */
export const OPENPOST_V2_MODELS = [
  ContentPlanModel,
  AgentWorkerModel,
  AgentTaskModel,
  VariantRevisionModel,
  ReviewEventModel,
];

export const ALL_OPENPOST_MODELS = [...OPENPOST_MODELS, ...OPENPOST_V2_MODELS];
