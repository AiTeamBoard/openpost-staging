/** Fixture secrets for a local run. Called only when NODE_ENV is unset — never in production. */
export function setDevENV(): void {
  // `||=`: an empty value copied from .env.example counts as unset.
  // Adminizer's password salt: the same value hashes the seeded passwords and checks them on sign-in.
  process.env.AP_PASSWORD_SALT ||= "FIXTURE";
  process.env.SECRET ||= "openpost-dev-secret";
  process.env.JWT_SECRET ||= "openpost-dev-jwt-secret";
}
