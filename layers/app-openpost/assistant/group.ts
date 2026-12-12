import type { AppManager } from "@nodeknit/app-manager";
import { ASSISTANT_TOKEN } from "./ids.js";

/**
 * The adminizer group «OpenPost users»: it carries the assistant's access token. Rights are adminizer's — an
 * administrator hands the token to other groups on its access-rights page. People signing in with Telegram are put
 * into this group when their account is created (services/AuthService); the others an administrator adds.
 */

export { ASSISTANT_TOKEN };

export const OPENPOST_USERS_GROUP = {
  name: "OpenPost users",
  description: "People who use OpenPost and its assistant",
  tokens: [ASSISTANT_TOKEN],
};

/** Structural on purpose: app-adminizer carries its own copy of app-manager, whose AppManager type tsc sees as another one. */
export function adminizerOf(appManager: { appStorage: { get(id: string): unknown } }): any | undefined {
  const runtime: any = appManager.appStorage.get("app-adminizer");
  return runtime?.appInstance?.adminizer ?? runtime?.adminizer;
}

function tokensOf(group: any): string[] {
  const raw = group?.tokens;
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * The group exists with the assistant's token. Created once; an existing one only gets the missing token (an
 * administrator may have added more tokens or removed none — never taken away). Returns the group, or null.
 */
export async function ensureUsersGroup(groupModel: any): Promise<any | null> {
  if (!groupModel) return null;
  let group = await groupModel.findOne({ where: { name: OPENPOST_USERS_GROUP.name } });
  if (!group) return groupModel.create({ ...OPENPOST_USERS_GROUP });
  const current = tokensOf(group);
  const missing = OPENPOST_USERS_GROUP.tokens.filter((token) => !current.includes(token));
  if (missing.length) {
    await group.update({ tokens: [...current, ...missing] });
    group = await groupModel.findOne({ where: { name: OPENPOST_USERS_GROUP.name } });
  }
  return group;
}

/** Puts a person who has just been created (Telegram sign-in) into «OpenPost users». Best effort: never blocks a login. */
export async function joinUsersGroup(appManager: AppManager, userId: number): Promise<void> {
  try {
    const group = await ensureUsersGroup((appManager.sequelize.models as Record<string, any>).GroupAP);
    const users = adminizerOf(appManager)?.modelHandler?.internal?.("auth")?.get?.("User");
    if (group && users) await users.updateOne({ where: { id: userId } }, { groups: [group.id] });
  } catch (err) {
    console.warn("[openpost/assistant] could not add the user to the group:", err instanceof Error ? err.message : err);
  }
}

