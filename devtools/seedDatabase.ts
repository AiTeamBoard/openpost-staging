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

/**
 * Fixed ids of the demo rows, so a restart finds them again. A database migrated from numbers has them
 * under the uuids v18 recorded in `legacy_ids`.
 */
async function seedIds(appManager: AppManager) {
  const [rows] = (await appManager.sequelize.query("SELECT entity, old_id, new_id FROM legacy_ids WHERE NOT dangling")) as [
    Array<{ entity: string; old_id: string | number; new_id: string }>,
    unknown,
  ];
  const migrated = new Map(rows.map((r) => [`${r.entity}:${Number(r.old_id)}`, String(r.new_id)]));
  return (entity: string, n: number) => migrated.get(`${entity}:${n}`) ?? `00000000-0000-7000-8000-${String(n).padStart(12, "0")}`;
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
  const VariantRevisionModel = getModel(appManager, "VariantRevisionModel");
  const sid = await seedIds(appManager);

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
    { id: sid("projects", 101) },
    {
      id: sid("projects", 101),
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
    { id: sid("projects", 102) },
    {
      id: sid("projects", 102),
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

  const mainProjectId = String(readField(mainProject, "id"));
  const personalProjectId = String(readField(personalProject, "id"));

  const telegramAccount = await upsert(
    AccountModel,
    { id: sid("accounts", 201) },
    {
      id: sid("accounts", 201),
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
    { id: sid("accounts", 202) },
    {
      id: sid("accounts", 202),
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
    { id: sid("accounts", 203) },
    {
      id: sid("accounts", 203),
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
    { id: sid("accounts", 204) },
    {
      id: sid("accounts", 204),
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

  const telegramAccountId = String(readField(telegramAccount, "id"));
  const vkAccountId = String(readField(vkAccount, "id"));
  const twitterAccountId = String(readField(twitterAccount, "id"));

  const newsRubric = await upsert(
    RubricModel,
    { id: sid("rubrics", 301) },
    {
      id: sid("rubrics", 301),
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
    { id: sid("rubrics", 302) },
    {
      id: sid("rubrics", 302),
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
    { id: sid("rubrics", 303) },
    {
      id: sid("rubrics", 303),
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

  const newsRubricId = String(readField(newsRubric, "id"));
  const promoRubricId = String(readField(promoRubric, "id"));

  const scheduledPublication = await upsert(
    PublicationModel,
    { id: sid("publications", 401) },
    {
      id: sid("publications", 401),
      projectId: mainProjectId,
      rubricId: newsRubricId,
      name: "Запуск обновления OpenPost",
      scheduledAt,
    },
    {
      projectId: mainProjectId,
      rubricId: newsRubricId,
      name: "Запуск обновления OpenPost",
      scheduledAt,
    }
  );

  const draftPublication = await upsert(
    PublicationModel,
    { id: sid("publications", 402) },
    {
      id: sid("publications", 402),
      projectId: mainProjectId,
      rubricId: promoRubricId,
      name: "Еженедельный дайджест",
      scheduledAt: null,
    },
    {
      projectId: mainProjectId,
      rubricId: promoRubricId,
      name: "Еженедельный дайджест",
      scheduledAt: null,
    }
  );

  const publishedPublication = await upsert(
    PublicationModel,
    { id: sid("publications", 403) },
    {
      id: sid("publications", 403),
      projectId: mainProjectId,
      rubricId: null,
      name: "Пост успешно опубликован",
      scheduledAt: publishedAt,
    },
    {
      projectId: mainProjectId,
      rubricId: null,
      name: "Пост успешно опубликован",
      scheduledAt: publishedAt,
    }
  );

  const waitingPublication = await upsert(
    PublicationModel,
    { id: sid("publications", 404) },
    {
      id: sid("publications", 404),
      projectId: personalProjectId,
      rubricId: null,
      name: "Публикация в очереди",
      scheduledAt: waitingAt,
    },
    {
      projectId: personalProjectId,
      rubricId: null,
      name: "Публикация в очереди",
      scheduledAt: waitingAt,
    }
  );

  const scheduledPublicationId = String(readField(scheduledPublication, "id"));
  const draftPublicationId = String(readField(draftPublication, "id"));
  const publishedPublicationId = String(readField(publishedPublication, "id"));
  const waitingPublicationId = String(readField(waitingPublication, "id"));

  const personalTelegramId = sid("accounts", 204);

  /**
   * A v2 variant: the post for one account with its revision #1 as the current one. Created once
   * and not reset on later boots, so the review state made in the UI survives a restart. The
   * revision is looked up by (variant, number 1): a database migrated from v1 already has it.
   */
  const seedVariant = async (
    id: string,
    values: SeedValues & { publicationId: string; accountId: string; content: string; status: string },
    extra: SeedValues = {},
  ) => {
    const variant = await upsert(PostVariantModel, { id }, { id, mediaIds: [], ...values, ...extra }, {});
    const revision = await upsert(
      VariantRevisionModel,
      { variantId: id, number: 1 },
      { variantId: id, number: 1, content: values.content, mediaIds: [], authorType: "user", authorUserId: ownerUserId },
      {},
    );
    if (readField(variant, "currentRevisionId") == null) {
      const revisionId = String(readField(revision, "id"));
      const approved = ["approved", "published"].includes(values.status);
      await variant.update({
        currentRevisionId: revisionId,
        ...(approved ? { approvedRevisionId: revisionId, approvedByUserId: ownerUserId, approvedAt: new Date() } : {}),
      });
    }
  };

  await seedVariant(sid("post_variants", 501), {
    publicationId: scheduledPublicationId,
    accountId: telegramAccountId,
    content: "🚀 Обновление OpenPost уже в продакшене. Смотрите новые возможности планировщика.",
    status: "pending_review",
    scheduledAt,
  });

  await seedVariant(sid("post_variants", 502), {
    publicationId: scheduledPublicationId,
    accountId: vkAccountId,
    content: "🚀 OpenPost обновлен. Планируйте публикации быстрее и удобнее.",
    status: "approved",
    scheduledAt,
  });

  await seedVariant(sid("post_variants", 503), {
    publicationId: draftPublicationId,
    accountId: twitterAccountId,
    content: "Готовим новый контент-план на следующую неделю.",
    status: "draft",
    scheduledAt: draftVariantAt,
  });

  await seedVariant(
    sid("post_variants", 504),
    {
      publicationId: publishedPublicationId,
      accountId: telegramAccountId,
      content: "✅ Публикация отправлена и уже доступна в канале.",
      status: "published",
      scheduledAt: publishedAt,
    },
    { publishedAt, externalUrl: "https://t.me/openpost_main/1" },
  );

  await seedVariant(sid("post_variants", 505), {
    publicationId: waitingPublicationId,
    accountId: personalTelegramId,
    content: "⏳ Публикация ждёт согласования.",
    status: "pending_review",
    scheduledAt: waitingAt,
  });

  // Keep relation seed for viewer account explicit (used for quick manual checks in admin/DB).
  await upsert(
    ProjectModel,
    { id: sid("projects", 103) },
    {
      id: sid("projects", 103),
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

  console.log("✅ OpenPost database seeded successfully!");
}
