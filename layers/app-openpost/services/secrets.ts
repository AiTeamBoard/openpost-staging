/** Values published in this repository: usable for a local run only. */
const PUBLIC_VALUES = new Set(["openpost-dev-secret", "openpost-dev-jwt-secret", "FIXTURE"]);
const LOCAL_ENVIRONMENTS = new Set(["", "development", "test"]);

/** The first non-empty variable of `names`. Throws instead of falling back to a default. */
export function requireSecret(...names: string[]): string {
  const name = names.find((key) => process.env[key]);
  if (!name) {
    throw new Error(`${names.join(" or ")} is not set`);
  }

  const value = process.env[name] as string;
  if (!LOCAL_ENVIRONMENTS.has(process.env.NODE_ENV ?? "") && PUBLIC_VALUES.has(value)) {
    throw new Error(`${name} is a public development value; set your own random secret`);
  }

  return value;
}

/** Fails the start, not the first sign-in, when a secret is missing or public. */
export function assertSecrets(): void {
  requireSecret("SECRET");
  requireSecret("JWT_SECRET", "SECRET");
  requireSecret("AP_PASSWORD_SALT");
}
