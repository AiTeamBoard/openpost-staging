import { FcmPushProvider } from "./FcmPushProvider.js";
import type { PushProvider } from "./types.js";

export * from "./types.js";
export { FcmPushProvider, toFcmMessage } from "./FcmPushProvider.js";

let provider: PushProvider | null = null;

/** The one provider, built on first use (it caches its OAuth token). */
export function pushProvider(): PushProvider {
  if (!provider) provider = new FcmPushProvider();
  return provider;
}

/** True when a road to a phone exists; false = push is simply off on this server. */
export function pushConfigured(): boolean {
  return pushProvider().configured();
}

/** Forgets the provider so the next send re-reads the environment (tests). */
export function resetPushProvider(next: PushProvider | null = null): void {
  provider = next;
}
