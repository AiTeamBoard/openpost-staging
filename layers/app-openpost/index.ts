import cookieParser from "cookie-parser";
import { generateAdminizerModelConfig } from "@nodeknit/app-adminizer";
import { AbstractApp, AppManager, Collection, type Migration } from "@nodeknit/app-manager";
import {
  OPENPOST_AUTH_CUSTOM_MUTATIONS,
  OPENPOST_AUTH_CUSTOM_QUERIES,
  OPENPOST_AUTH_GRAPHQL_TYPES,
} from "./graphql/auth.js";
import { OPENPOST_V2_GRAPHQL_TYPES, OPENPOST_V2_RESOLVERS } from "./graphql/v2/index.js";
import type { IMcpTool } from "@nodeknit/app-mcp";
import { OPENPOST_MCP_TOOLS } from "./mcp/index.js";
import { createAgentMcpRouter } from "./chatgpt/agentRouter.js";
import { createChatgptRouter } from "./chatgpt/router.js";
import { createAgentLoginRouter } from "./routes/agentLogin.js";
import { installMcp } from "./mcp/install.js";
import { adminizerOf } from "./assistant/group.js";
import { registerAssistant } from "./assistant/register.js";
import { createAssistantSessionRouter, SESSION_PATH } from "./assistant/session.js";
import { migrations } from "./migrations/index.js";
import { createNotifier, type Notifier } from "./services/notify/index.js";
import { createPublisher } from "./services/publisher/index.js";
import type { Publisher } from "./services/workflow/contracts.js";
import { createMediaRouter } from "./routes/media.js";
import { createLiveRouter } from "./routes/live.js";
import { liveBus } from "./services/live/bus.js";
import { installLiveHooks } from "./services/live/modelHooks.js";
import { SERVER_VERSION } from "./services/live/version.js";
import { resolveActorFromRequest } from "./services/actorFromRequest.js";
import { createLocalDiskStorage, createMediaService } from "./services/media/index.js";
import { createVideoNotesService } from "./services/video/notes.js";
import { createVideoProcessor } from "./services/video/processor.js";
import { getServices, setServices } from "./services/registry.js";
import { createPlanScheduler } from "./services/scheduler/PlanSchedulerImpl.js";
import { createWorkerKeys } from "./services/workerKeys.js";
import { createProjectAccess } from "./services/workflow/access.js";
import { createWorkflowService } from "./services/workflow/WorkflowServiceImpl.js";
import { ALL_OPENPOST_MODELS, OPENPOST_ADMIN_MODELS } from "./models/openpost.models.js";
import { ProjectModel } from "./models/Project.js";
import { optionalAuthMiddleware } from "./services/AuthService.js";

const SHARED_EXCLUDED_FIELDS = ["createdAt", "updatedAt"];
const SENSITIVE_FIELDS: Record<string, string[]> = {
  AccountModel: ["credentials"],
};

function buildAdminizerModelConfigs() {
  return OPENPOST_ADMIN_MODELS.map((modelClass) => {
    const generatedConfig = generateAdminizerModelConfig(modelClass, {
      excludeFields: [...SHARED_EXCLUDED_FIELDS, ...(SENSITIVE_FIELDS[modelClass.name] ?? [])],
    });
    const modelName = modelClass.name;

    return {
      ...generatedConfig,
      modelname: modelName,
      config: {
        ...generatedConfig.config,
        model: modelName,
      },
    };
  });
}

/**
 * OpenPost domain: projects, accounts, topics, publications and their per-platform variants
 * (revisions, review journal), content plans, agent workers and tasks, media.
 * Users are adminizer's `UserAP`; the web app and GraphQL sign in against it (services/AuthService).
 * The schema is owned by migrations (migrations/), not by model sync.
 */
export default class AppOpenPost extends AbstractApp {
  appId = "app-openpost";
  name = "OpenPost";

  @Collection
  models = ALL_OPENPOST_MODELS;

  @Collection
  migrations: Migration[] = migrations;


  @Collection
  customTypes = [...OPENPOST_AUTH_GRAPHQL_TYPES, ...OPENPOST_V2_GRAPHQL_TYPES];

  @Collection
  customQueries = OPENPOST_AUTH_CUSTOM_QUERIES;

  @Collection
  customMutations = OPENPOST_AUTH_CUSTOM_MUTATIONS;

  /** Agent API at /mcp (app-mcp). Key only in a header: `Authorization: Bearer opw_…` (mcp/install.ts). */
  @Collection
  mcpTools: IMcpTool[] = OPENPOST_MCP_TOOLS;

  @Collection
  adminizerConfigs = [
    {
      brand: {
        link: "/",
      },
      welcome: {
        title: "OpenPost",
        text: "Базовые модели OpenPost подключены в админку.",
      },
      navbar: {
        additionalLinks: [
          {
            id: "openpost-health",
            name: "Healthcheck",
            link: "/health",
            icon: "health_and_safety",
          },
        ],
      },
    },
  ];

  private notifier: Notifier | null = null;
  private publisher: Publisher | null = null;
  private uninstallLiveHooks: (() => void) | null = null;

  constructor(appManager: AppManager) {
    super(appManager);
  }

  async mount(): Promise<void> {
    // The `owner` association (to adminizer's UserAP) must exist before adminizer reads the
    // models, so the configs are appended by hand after associate() rather than via @Collection —
    // as cloud-panel, daily-scope and unitool-server do.
    ProjectModel.associate(this.appManager.sequelize);
    await this.appManager.collectionStorage.append(
      "adminizerModelConfigs",
      buildAdminizerModelConfigs().map((item) => ({ appId: this.appId, item })),
    );

    // GraphQL v2 (graphql/v2) is the only data API of the UI. app-graphql
    // is loaded but not mounted yet: it reads customResolvers when it builds the schema.
    const graphql = this.appManager.appStorage.get("app-graphql")?.appInstance as
      | { customResolvers?: unknown[] }
      | undefined;
    graphql?.customResolvers?.push(OPENPOST_V2_RESOLVERS);

    // The auth cookie is read by GraphQL and by the web pages (app-openpost-web); both are
    // mounted after this layer, so the parser and the GraphQL user resolver go in here.
    this.appManager.app.use(cookieParser());
    this.appManager.app.use("/graphql", optionalAuthMiddleware);

    // v2 services (services/registry.ts): GraphQL v2, MCP tools and routes read them at call time.
    const access = createProjectAccess();
    const storage = createLocalDiskStorage();
    const video = createVideoProcessor({ storage });
    setServices({
      access,
      workflow: createWorkflowService({ access }),
      storage,
      media: createMediaService({
        storage,
        access,
        onReady: (m) => {
          if (m.kind === "video" || m.kind === "audio") video.enqueue(m.id);
        },
        onRemoved: (_id, derivedKey) => void video.removeDerived(derivedKey).catch(() => undefined),
      }),
      video,
      videoNotes: createVideoNotesService({ access }),
      workerKeys: createWorkerKeys(),
      scheduler: createPlanScheduler({
        workflow: () => getServices().workflow,
        access: () => getServices().access,
      }),
    });

    // Media: GET /media/:id, PUT /api/agent/v1/uploads/:id, POST /api/media/upload (raw body streams).
    this.appManager.app.use(createMediaRouter({
      resolveActor: resolveActorFromRequest,
      media: () => getServices().media,
      storage: () => getServices().storage,
      video: () => getServices().video,
    }));
    // Videos uploaded before ffmpeg processing existed (or while it was off): process them now.
    setTimeout(() => void video.sweep().catch((e) => console.warn("[openpost/video] sweep failed", e)), 5_000).unref?.();

    // Live updates: model hooks → bus → GET /graphql/live (SSE); the UI refetches its GraphQL
    // queries on each «changes» event, so agent/scheduler writes show up without a page reload.
    this.uninstallLiveHooks = installLiveHooks();
    this.appManager.app.use(createLiveRouter({
      resolveActor: resolveActorFromRequest,
      access: () => getServices().access,
      bus: liveBus,
      version: SERVER_VERSION,
    }));

    // Agent API at /mcp: header-only keys, worker caller resolver. app-mcp is mounted before this layer.
    installMcp(this.appManager);
    // Standard MCP + OAuth for ChatGPT at /chatgpt/mcp (chatgpt/).
    if (process.env.MCP_ENABLED === "true") this.appManager.app.use(createChatgptRouter(this.appManager));
    if (process.env.MCP_ENABLED === "true") {
      this.appManager.app.use(createAgentLoginRouter({ secureCookie: process.env.NODE_ENV === "production" }));
    }
    // Standard MCP for worker keys at /agent/mcp (Claude Code / Codex plug OpenPost in natively; chatgpt/agentRouter.ts).
    if (process.env.MCP_ENABLED === "true") this.appManager.app.use(createAgentMcpRouter(this.appManager));

    // The person's AI assistant in adminizer's assistant routes (assistant/register.ts); needs `aiAssistant`
    // in config/adminizer.ts and MCP. Its rights are adminizer's token `ai-assistant-openpost-assistant`.
    await registerAssistant(this.appManager);
    // The v2 chat's way in: the web session → a short adminizer session for the assistant's routes only.
    this.appManager.app.use(
      SESSION_PATH,
      createAssistantSessionRouter({
        adminizer: () => adminizerOf(this.appManager),
        secureCookie: process.env.NODE_ENV === "production",
      }),
    );

    if (process.env.PLAN_SCHEDULER !== "off") getServices().scheduler.start();

    // OpenPost's own sender for publishMode=openpost accounts (Telegram bot), services/publisher.
    if (process.env.PUBLISHER !== "off") {
      this.publisher = createPublisher();
      this.publisher.start();
    }

    // Telegram: «ждёт согласования», «требует помощи», «опубликовано», reminders (services/notify).
    if (process.env.NOTIFIER !== "off") {
      this.notifier = createNotifier();
      this.notifier.start();
    }
  }

  async unmount(): Promise<void> {
    getServices().scheduler?.stop();
    this.notifier?.stop();
    this.publisher?.stop();
    this.uninstallLiveHooks?.();
  }
}
