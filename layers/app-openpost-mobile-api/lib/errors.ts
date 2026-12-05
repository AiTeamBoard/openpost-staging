/** Error codes of the mobile protocol (`error.code`) and their HTTP statuses. */
export const ERROR_STATUS = {
  unauthorized: 401,
  invalid_credentials: 401,
  forbidden: 403,
  https_required: 403,
  invalid: 400,
  captcha_invalid: 400,
  invalid_code: 400,
  not_found: 404,
  rate_limited: 429,
  internal: 500,
  unavailable: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

/** An answer `{error: {code, message, retryable}}`; the message is shown to the person as is. */
export class MobileError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public opts: { retryable?: boolean; retryAfterSeconds?: number; details?: unknown } = {},
  ) {
    super(message);
  }
}
