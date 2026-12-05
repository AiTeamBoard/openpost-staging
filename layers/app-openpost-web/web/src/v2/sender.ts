/*
 * OpenPost's own sender (Account.publishMode = "openpost"; Telegram bot for now).
 * GraphQL: setTelegramSender / clearSender mutations, checkSender query → SenderCheck.
 * The stored bot token is never returned by the API and never shown in the UI.
 */
import { graphqlRequest } from "@/lib/graphql";

export interface SenderCheck {
  ok: boolean;
  /** Human label from the platform, e.g. «@restoapp_bot → Канал RestoApp». */
  label: string | null;
  error: string | null;
}

/** Networks OpenPost can post to itself. */
export const SENDER_NETWORKS = new Set(["telegram"]);

export function supportsOpenPostSender(network: string | null | undefined): boolean {
  return !!network && SENDER_NETWORKS.has(network);
}

/** Validates the bot against the channel and saves it on success. */
export function setTelegramSender(accountId: string, botToken: string, chatId: string): Promise<SenderCheck> {
  return graphqlRequest<{ setTelegramSender: SenderCheck }>(
    `mutation SetTelegramSender($accountId: ID!, $botToken: String!, $chatId: String!) {
      setTelegramSender(accountId: $accountId, botToken: $botToken, chatId: $chatId) { ok label error }
    }`,
    { accountId, botToken, chatId },
  ).then((d) => d.setTelegramSender);
}

/**
 * Telegram stories: the bot posts them on behalf of a business account connected to it (Bot API
 * postStory). Without `businessConnectionId` the server takes the latest connection from getUpdates.
 */
export function setTelegramStories(accountId: string, businessConnectionId: string | null, clear = false): Promise<SenderCheck> {
  return graphqlRequest<{ setTelegramStories: SenderCheck }>(
    `mutation SetTelegramStories($accountId: ID!, $id: String, $clear: Boolean) {
      setTelegramStories(accountId: $accountId, businessConnectionId: $id, clear: $clear) { ok label error }
    }`,
    { accountId, id: businessConnectionId, clear },
  ).then((d) => d.setTelegramStories);
}

export function clearSender(accountId: string): Promise<boolean> {
  return graphqlRequest<{ clearSender: { id: string } }>(`mutation ClearSender($accountId: ID!) { clearSender(accountId: $accountId) { id } }`, { accountId }).then(
    (d) => Boolean(d.clearSender),
  );
}

const checkCache = new Map<string, Promise<SenderCheck>>();

/** Checks the stored sender against the platform. Cached per account for the page's lifetime unless `fresh`. */
export function checkSender(accountId: string, fresh = false): Promise<SenderCheck> {
  if (!fresh && checkCache.has(accountId)) return checkCache.get(accountId)!;
  const p = graphqlRequest<{ checkSender: SenderCheck }>(
    `query CheckSender($accountId: ID!) { checkSender(accountId: $accountId) { ok label error } }`,
    { accountId },
  )
    .then((d) => d.checkSender)
    .catch((e: unknown) => {
      checkCache.delete(accountId);
      throw e;
    });
  checkCache.set(accountId, p);
  return p;
}

export function forgetSenderCheck(accountId: string) {
  checkCache.delete(accountId);
}
