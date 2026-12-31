import { AccountModel } from "./Account.js";
import { AgentTaskModel } from "./AgentTask.js";
import { AgentTaskLogModel } from "./AgentTaskLog.js";
import { AgentTaskQuestionModel } from "./AgentTaskQuestion.js";
import { AgentWorkerModel } from "./AgentWorker.js";
import { AudienceModel } from "./Audience.js";
import { ChunkModel, ChunkVersionModel } from "./Chunk.js";
import { ConsultMessageModel, ConsultThreadModel } from "./Consult.js";
import { ContentPlanModel } from "./ContentPlan.js";
import { MediaFileModel } from "./MediaFile.js";
import { OauthGrantModel } from "./OauthGrant.js";
import { PostTypeModel } from "./PostType.js";
import { PostVariantModel } from "./PostVariant.js";
import { ProjectModel } from "./Project.js";
import { ProjectNoteModel, ProjectNoteVersionModel } from "./ProjectNote.js";
import { PublicationModel } from "./Publication.js";
import { AccountStatModel } from "./AccountStat.js";
import { PostStatModel } from "./PostStat.js";
import { ReviewEventModel } from "./ReviewEvent.js";
import { RubricModel } from "./Rubric.js";
import { VariantRevisionModel } from "./VariantRevision.js";
import { VideoNoteModel } from "./VideoNote.js";

/**
 * Models with an adminizer section (/admin). The UI reaches all models through graphql/v2
 * (custom resolvers over WorkflowService), the agent through MCP; nothing is auto-exposed.
 */
export const OPENPOST_ADMIN_MODELS = [
  ProjectModel,
  AccountModel,
  RubricModel,
  PublicationModel,
  PostVariantModel,
  MediaFileModel,
];

/** Registered with sequelize only. */
const OPENPOST_INTERNAL_MODELS = [
  ContentPlanModel,
  PostTypeModel,
  AudienceModel,
  ChunkModel,
  ChunkVersionModel,
  AgentWorkerModel,
  AgentTaskModel,
  AgentTaskLogModel,
  AgentTaskQuestionModel,
  VariantRevisionModel,
  ReviewEventModel,
  VideoNoteModel,
  OauthGrantModel,
  ProjectNoteModel,
  ProjectNoteVersionModel,
  ConsultThreadModel,
  ConsultMessageModel,
  PostStatModel,
  AccountStatModel,
];

export const ALL_OPENPOST_MODELS = [...OPENPOST_ADMIN_MODELS, ...OPENPOST_INTERNAL_MODELS];
