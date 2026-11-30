import type { AppManager } from "@nodeknit/app-manager";
import { hashPassword } from "../layers/app-openpost/services/AuthService.js";

type SeedValues = Record<string, unknown>;

interface SeedInstance {
  update: (values: SeedValues) => Promise<unknown>;
  get?: (key: string) => unknown;
  [key: string]: unknown;
}

interface SeedModel {
  findOrCreate: (options: {
    where: SeedValues;
    defaults: SeedValues;
  }) => Promise<[SeedInstance, boolean]>;
}

function getModel(appManager: AppManager, modelName: string): SeedModel {
  const model = (appManager.sequelize.models as Record<string, unknown>)[modelName];
  if (!model) {
    throw new Error(`Seed failed: model "${modelName}" is not registered`);
  }

  return model as SeedModel;
}

function readField(instance: SeedInstance, fieldName: string): unknown {
  if (typeof instance.get === "function") {
    return instance.get(fieldName);
  }

  return instance[fieldName];
}

function toNumericId(value: unknown, fieldName: string): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }

  throw new Error(`Seed failed: cannot convert "${fieldName}" to numeric id`);
}

async function upsert(
  model: SeedModel,
  where: SeedValues,
  defaults: SeedValues,
  updateValues: SeedValues
): Promise<SeedInstance> {
  const [instance, created] = await model.findOrCreate({ where, defaults });

  if (!created && Object.keys(updateValues).length > 0) {
    await instance.update(updateValues);
  }

  return instance;
}

export async function seedDatabase(appManager: AppManager): Promise<void> {
  console.log("🌱 Starting OpenPost database seeding...");

  // Users are adminizer's UserAP; the web app signs in by email or login (layers/app-openpost/services/AuthService).
  const UserAP = getModel(appManager, "UserAP");
  const ProjectModel = getModel(appManager, "ProjectModel");
  const AccountModel = getModel(appManager, "AccountModel");
  const RubricModel = getModel(appManager, "RubricModel");
  const PublicationModel = getModel(appManager, "PublicationModel");
  const PostVariantModel = getModel(appManager, "PostVariantModel");
  const PublicationAccountModel = getModel(appManager, "PublicationAccountModel");
  const MediaFileModel = getModel(appManager, "MediaFileModel");
  const JobModel = getModel(appManager, "JobModel");
  const WebhookSubscriptionModel = getModel(appManager, "WebhookSubscriptionModel");

  const runAt = new Date(Date.now() + 60 * 60 * 1000);
  const scheduledAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const draftVariantAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
  const publishedAt = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const waitingAt = new Date();

  const seedUser = (login: string, email: string, fullName: string, password: string, isAdministrator: boolean) => {
    const values = {
      email,
      fullName,
      passwordHashed: hashPassword(login, password),
      timezone: "Europe/Moscow",
      locale: "ru",
      isActive: true,
      isConfirmed: true,
      isAdministrator,
    };
    return upsert(UserAP, { login }, { login, ...values }, values);
  };

  // admin@openpost.io / password — also the administrator of the panel at /admin.
  const ownerUser = await seedUser("admin", "admin@openpost.io", "OpenPost Admin", "password", true);
  // viewer@openpost.io / viewer
  const viewerUser = await seedUser("viewer", "viewer@openpost.io", "OpenPost Viewer", "viewer", false);

  const ownerUserId = toNumericId(readField(ownerUser, "id"), "ownerUser.id");
  const viewerUserId = toNumericId(readField(viewerUser, "id"), "viewerUser.id");

  const mainProject = await upsert(
    ProjectModel,
    { id: 101 },
    {
      id: 101,
      ownerId: ownerUserId,
      name: "Маркетинг OpenPost",
      timezone: "Europe/Moscow",
      settings: { locale: "ru", calendarView: "month" },
    },
    {
      ownerId: ownerUserId,
      name: "Маркетинг OpenPost",
      timezone: "Europe/Moscow",
      settings: { locale: "ru", calendarView: "month" },
    }
  );

  const personalProject = await upsert(
    ProjectModel,
    { id: 102 },
    {
      id: 102,
      ownerId: ownerUserId,
      name: "Личный блог",
      timezone: "Europe/Moscow",
      settings: { locale: "ru", calendarView: "week" },
    },
    {
      ownerId: ownerUserId,
      name: "Личный блог",
      timezone: "Europe/Moscow",
      settings: { locale: "ru", calendarView: "week" },
    }
  );

  const mainProjectId = toNumericId(readField(mainProject, "id"), "mainProject.id");
  const personalProjectId = toNumericId(readField(personalProject, "id"), "personalProject.id");

  const telegramAccount = await upsert(
    AccountModel,
    { id: 201 },
    {
      id: 201,
      projectId: mainProjectId,
      name: "Основной TG",
      socialNetwork: "telegram",
      credentials: { chatId: "@openpost_main" },
      isActive: true,
    },
    {
      projectId: mainProjectId,
      name: "Основной TG",
      socialNetwork: "telegram",
      credentials: { chatId: "@openpost_main" },
      isActive: true,
    }
  );

  const vkAccount = await upsert(
    AccountModel,
    { id: 202 },
    {
      id: 202,
      projectId: mainProjectId,
      name: "VK Паблик",
      socialNetwork: "vk",
      credentials: { groupId: "openpost_vk" },
      isActive: true,
    },
    {
      projectId: mainProjectId,
      name: "VK Паблик",
      socialNetwork: "vk",
      credentials: { groupId: "openpost_vk" },
      isActive: true,
    }
  );

  const twitterAccount = await upsert(
    AccountModel,
    { id: 203 },
    {
      id: 203,
      projectId: mainProjectId,
      name: "Twitter / X",
      socialNetwork: "twitter",
      credentials: { username: "@openpost" },
      isActive: true,
    },
    {
      projectId: mainProjectId,
      name: "Twitter / X",
      socialNetwork: "twitter",
      credentials: { username: "@openpost" },
      isActive: true,
    }
  );

  await upsert(
    AccountModel,
    { id: 204 },
    {
      id: 204,
      projectId: personalProjectId,
      name: "Личный Telegram",
      socialNetwork: "telegram",
      credentials: { chatId: "@personal_blog" },
      isActive: true,
    },
    {
      projectId: personalProjectId,
      name: "Личный Telegram",
      socialNetwork: "telegram",
      credentials: { chatId: "@personal_blog" },
      isActive: true,
    }
  );

  const telegramAccountId = toNumericId(readField(telegramAccount, "id"), "telegramAccount.id");
  const vkAccountId = toNumericId(readField(vkAccount, "id"), "vkAccount.id");
  const twitterAccountId = toNumericId(readField(twitterAccount, "id"), "twitterAccount.id");

  const newsRubric = await upsert(
    RubricModel,
    { id: 301 },
    {
      id: 301,
      projectId: mainProjectId,
      name: "Новости",
      color: "#3B82F6",
    },
    {
      projectId: mainProjectId,
      name: "Новости",
      color: "#3B82F6",
    }
  );

  const promoRubric = await upsert(
    RubricModel,
    { id: 302 },
    {
      id: 302,
      projectId: mainProjectId,
      name: "Акции",
      color: "#10B981",
    },
    {
      projectId: mainProjectId,
      name: "Акции",
      color: "#10B981",
    }
  );

  await upsert(
    RubricModel,
    { id: 303 },
    {
      id: 303,
      projectId: personalProjectId,
      name: "Личное",
      color: "#8B5CF6",
    },
    {
      projectId: personalProjectId,
      name: "Личное",
      color: "#8B5CF6",
    }
  );

  const newsRubricId = toNumericId(readField(newsRubric, "id"), "newsRubric.id");
  const promoRubricId = toNumericId(readField(promoRubric, "id"), "promoRubric.id");

  const scheduledPublication = await upsert(
    PublicationModel,
    { id: 401 },
    {
      id: 401,
      projectId: mainProjectId,
      rubricId: newsRubricId,
      name: "Запуск обновления OpenPost",
      scheduledAt,
      status: "scheduled",
      statistics: {},
    },
    {
      projectId: mainProjectId,
      rubricId: newsRubricId,
      name: "Запуск обновления OpenPost",
      scheduledAt,
      status: "scheduled",
      statistics: {},
    }
  );

  const draftPublication = await upsert(
    PublicationModel,
    { id: 402 },
    {
      id: 402,
      projectId: mainProjectId,
      rubricId: promoRubricId,
      name: "Еженедельный дайджест",
      scheduledAt: null,
      status: "draft",
      statistics: {},
    },
    {
      projectId: mainProjectId,
      rubricId: promoRubricId,
      name: "Еженедельный дайджест",
      scheduledAt: null,
      status: "draft",
      statistics: {},
    }
  );

  const publishedPublication = await upsert(
    PublicationModel,
    { id: 403 },
    {
      id: 403,
      projectId: mainProjectId,
      rubricId: null,
      name: "Пост успешно опубликован",
      scheduledAt: publishedAt,
      status: "published",
      statistics: {},
    },
    {
      projectId: mainProjectId,
      rubricId: null,
      name: "Пост успешно опубликован",
      scheduledAt: publishedAt,
      status: "published",
      statistics: {},
    }
  );

  const waitingPublication = await upsert(
    PublicationModel,
    { id: 404 },
    {
      id: 404,
      projectId: personalProjectId,
      rubricId: null,
      name: "Публикация в очереди",
      scheduledAt: waitingAt,
      status: "waiting",
      statistics: {},
    },
    {
      projectId: personalProjectId,
      rubricId: null,
      name: "Публикация в очереди",
      scheduledAt: waitingAt,
      status: "waiting",
      statistics: {},
    }
  );

  const scheduledPublicationId = toNumericId(
    readField(scheduledPublication, "id"),
    "scheduledPublication.id"
  );
  const draftPublicationId = toNumericId(readField(draftPublication, "id"), "draftPublication.id");
  const publishedPublicationId = toNumericId(
    readField(publishedPublication, "id"),
    "publishedPublication.id"
  );
  const waitingPublicationId = toNumericId(readField(waitingPublication, "id"), "waitingPublication.id");

  const scheduledVariantTelegram = await upsert(
    PostVariantModel,
    { id: 501 },
    {
      id: 501,
      publicationId: scheduledPublicationId,
      accountId: telegramAccountId,
      content: "<p>🚀 Обновление OpenPost уже в продакшене. Смотрите новые возможности планировщика.</p>",
      comment: "Напишите, какую фичу ждете в следующем релизе.",
      scheduledAt,
      mediaUrls: "[]",
      automationFlags: {},
    },
    {
      publicationId: scheduledPublicationId,
      accountId: telegramAccountId,
      content: "<p>🚀 Обновление OpenPost уже в продакшене. Смотрите новые возможности планировщика.</p>",
      comment: "Напишите, какую фичу ждете в следующем релизе.",
      scheduledAt,
      mediaUrls: "[]",
      automationFlags: {},
    }
  );

  await upsert(
    PostVariantModel,
    { id: 502 },
    {
      id: 502,
      publicationId: scheduledPublicationId,
      accountId: vkAccountId,
      content: "<p>🚀 OpenPost обновлен. Планируйте публикации быстрее и удобнее.</p>",
      comment: null,
      scheduledAt,
      mediaUrls: "[]",
      automationFlags: {},
    },
    {
      publicationId: scheduledPublicationId,
      accountId: vkAccountId,
      content: "<p>🚀 OpenPost обновлен. Планируйте публикации быстрее и удобнее.</p>",
      comment: null,
      scheduledAt,
      mediaUrls: "[]",
      automationFlags: {},
    }
  );

  await upsert(
    PostVariantModel,
    { id: 503 },
    {
      id: 503,
      publicationId: draftPublicationId,
      accountId: twitterAccountId,
      content: "<p>Готовим новый контент-план на следующую неделю.</p>",
      comment: null,
      scheduledAt: draftVariantAt,
      mediaUrls: "[]",
      automationFlags: {},
    },
    {
      publicationId: draftPublicationId,
      accountId: twitterAccountId,
      content: "<p>Готовим новый контент-план на следующую неделю.</p>",
      comment: null,
      scheduledAt: draftVariantAt,
      mediaUrls: "[]",
      automationFlags: {},
    }
  );

  await upsert(
    PostVariantModel,
    { id: 504 },
    {
      id: 504,
      publicationId: publishedPublicationId,
      accountId: telegramAccountId,
      content: "<p>✅ Публикация отправлена и уже доступна в канале.</p>",
      comment: null,
      scheduledAt: publishedAt,
      mediaUrls: "[]",
      automationFlags: {},
    },
    {
      publicationId: publishedPublicationId,
      accountId: telegramAccountId,
      content: "<p>✅ Публикация отправлена и уже доступна в канале.</p>",
      comment: null,
      scheduledAt: publishedAt,
      mediaUrls: "[]",
      automationFlags: {},
    }
  );

  await upsert(
    PostVariantModel,
    { id: 505 },
    {
      id: 505,
      publicationId: waitingPublicationId,
      accountId: null,
      content: "<p>⏳ Публикация ожидает обработки воркером.</p>",
      comment: null,
      scheduledAt: waitingAt,
      mediaUrls: "[]",
      automationFlags: {},
    },
    {
      publicationId: waitingPublicationId,
      accountId: null,
      content: "<p>⏳ Публикация ожидает обработки воркером.</p>",
      comment: null,
      scheduledAt: waitingAt,
      mediaUrls: "[]",
      automationFlags: {},
    }
  );

  const scheduledVariantTelegramId = toNumericId(
    readField(scheduledVariantTelegram, "id"),
    "scheduledVariantTelegram.id"
  );

  await upsert(
    PublicationAccountModel,
    { publicationId: scheduledPublicationId, accountId: telegramAccountId },
    {
      publicationId: scheduledPublicationId,
      accountId: telegramAccountId,
    },
    {}
  );

  await upsert(
    PublicationAccountModel,
    { publicationId: scheduledPublicationId, accountId: vkAccountId },
    {
      publicationId: scheduledPublicationId,
      accountId: vkAccountId,
    },
    {}
  );

  await upsert(
    PublicationAccountModel,
    { publicationId: draftPublicationId, accountId: twitterAccountId },
    {
      publicationId: draftPublicationId,
      accountId: twitterAccountId,
    },
    {}
  );

  await upsert(
    PublicationAccountModel,
    { publicationId: publishedPublicationId, accountId: telegramAccountId },
    {
      publicationId: publishedPublicationId,
      accountId: telegramAccountId,
    },
    {}
  );

  await upsert(
    MediaFileModel,
    { id: 601 },
    {
      id: 601,
      projectId: mainProjectId,
      variantId: scheduledVariantTelegramId,
      name: "openpost-cover.jpg",
      fileUrl: "https://cdn.example.com/openpost/openpost-cover.jpg",
      previewUrl: "https://cdn.example.com/openpost/openpost-cover-preview.jpg",
      mimeType: "image/jpeg",
      size: 245760,
      metadata: { width: 1280, height: 720 },
    },
    {
      projectId: mainProjectId,
      variantId: scheduledVariantTelegramId,
      name: "openpost-cover.jpg",
      fileUrl: "https://cdn.example.com/openpost/openpost-cover.jpg",
      previewUrl: "https://cdn.example.com/openpost/openpost-cover-preview.jpg",
      mimeType: "image/jpeg",
      size: 245760,
      metadata: { width: 1280, height: 720 },
    }
  );

  await upsert(
    JobModel,
    { id: 701 },
    {
      id: 701,
      type: "publish",
      publicationId: scheduledPublicationId,
      accountId: telegramAccountId,
      runAt,
      status: "pending",
      attempt: 0,
      maxAttempts: 3,
      lockedUntil: null,
      lastError: null,
      payload: { source: "seed" },
    },
    {
      type: "publish",
      publicationId: scheduledPublicationId,
      accountId: telegramAccountId,
      runAt,
      status: "pending",
      attempt: 0,
      maxAttempts: 3,
      lockedUntil: null,
      lastError: null,
      payload: { source: "seed" },
    }
  );

  await upsert(
    WebhookSubscriptionModel,
    { id: 801 },
    {
      id: 801,
      projectId: mainProjectId,
      url: "https://example.com/openpost/webhook",
      secret: "openpost-dev-webhook-secret",
      events: ["publication.updated", "publication.published"],
      isActive: true,
    },
    {
      projectId: mainProjectId,
      url: "https://example.com/openpost/webhook",
      secret: "openpost-dev-webhook-secret",
      events: ["publication.updated", "publication.published"],
      isActive: true,
    }
  );

  await upsert(
    WebhookSubscriptionModel,
    { id: 802 },
    {
      id: 802,
      projectId: personalProjectId,
      url: "https://example.com/openpost/personal-webhook",
      secret: null,
      events: ["publication.updated"],
      isActive: true,
    },
    {
      projectId: personalProjectId,
      url: "https://example.com/openpost/personal-webhook",
      secret: null,
      events: ["publication.updated"],
      isActive: true,
    }
  );

  // Keep relation seed for viewer account explicit (used for quick manual checks in admin/DB).
  await upsert(
    ProjectModel,
    { id: 103 },
    {
      id: 103,
      ownerId: viewerUserId,
      name: "Viewer Sandbox",
      timezone: "Europe/Moscow",
      settings: { locale: "ru", calendarView: "month" },
    },
    {
      ownerId: viewerUserId,
      name: "Viewer Sandbox",
      timezone: "Europe/Moscow",
      settings: { locale: "ru", calendarView: "month" },
    }
  );

  await syncPostgresSequences(appManager);

  console.log("✅ OpenPost database seeded successfully!");
}

/**
 * The seed inserts fixed ids (101, 201, …). Postgres does not move a serial's sequence for
 * explicit ids, so the next record created by the app would get id 1, 2, … and collide with the
 * seeded ones on the way up. Each sequence is moved past the largest id in its table.
 */
async function syncPostgresSequences(appManager: AppManager): Promise<void> {
  const sequelize = appManager.sequelize;
  if (sequelize.getDialect() !== "postgres") {
    return;
  }

  for (const table of [
    "projects",
    "accounts",
    "rubrics",
    "publications",
    "publication_accounts",
    "post_variants",
    "media_files",
    "jobs",
    "webhook_subscriptions",
  ]) {
    await sequelize.query(
      `SELECT setval(pg_get_serial_sequence('${table}', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM ${table}), 1))`,
    );
  }
}
