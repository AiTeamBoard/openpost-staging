import { FEEDBACK_CHECKS, type FeedbackCheck } from "../models/enums.js";
import { WorkflowError } from "./workflow/contracts.js";

/**
 * Validation of the v4 account settings (language, timezone, best posting time, feedback checks),
 * shared by GraphQL (UI) and MCP (agent). `undefined` = not given; `null`/"" = clear.
 */

const invalid = (message: string, field: string) => new WorkflowError("VALIDATION", message, { field });

function asString(value: unknown, field: string): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== "string") throw invalid(`${field} must be a string`, field);
  const v = value.trim();
  return v === "" ? null : v;
}

/** `ru`, `en`, `es`, `pt-BR` → lowercase BCP 47-ish code. */
export function languageInput(value: unknown): string | null | undefined {
  const v = asString(value, "language");
  if (v == null) return v;
  if (!/^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})?$/.test(v)) throw invalid("language: a code like ru, en, es or pt-br", "language");
  return v.toLowerCase();
}

export function timezoneInput(value: unknown): string | null | undefined {
  const v = asString(value, "timezone");
  if (v == null) return v;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: v });
  } catch {
    throw invalid(`Invalid timezone: ${v}`, "timezone");
  }
  return v;
}

/** "HH:MM" 24h, normalized to two-digit hours. */
export function postTimeInput(value: unknown): string | null | undefined {
  const v = asString(value, "postTime");
  if (v == null) return v;
  const m = /^(\d{1,2}):(\d{2})$/.exec(v);
  const h = m ? Number(m[1]) : NaN;
  const min = m ? Number(m[2]) : NaN;
  if (!(h >= 0 && h <= 23 && min >= 0 && min <= 59)) throw invalid("postTime: HH:MM, 24h", "postTime");
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

export function feedbackCheckInput(value: unknown): FeedbackCheck | undefined {
  if (value === undefined || value === null) return undefined;
  if (!FEEDBACK_CHECKS.includes(value as FeedbackCheck)) {
    throw invalid(`feedbackCheck must be one of: ${FEEDBACK_CHECKS.join(", ")}`, "feedbackCheck");
  }
  return value as FeedbackCheck;
}

/** The v4 settings from an input object; only given keys are present. */
export function accountSettingsInput(input: Record<string, unknown>) {
  const out: { language?: string | null; timezone?: string | null; postTime?: string | null; feedbackCheck?: FeedbackCheck } = {};
  const language = languageInput(input.language);
  const timezone = timezoneInput(input.timezone);
  const postTime = postTimeInput(input.postTime);
  const feedbackCheck = feedbackCheckInput(input.feedbackCheck);
  if (language !== undefined) out.language = language;
  if (timezone !== undefined) out.timezone = timezone;
  if (postTime !== undefined) out.postTime = postTime;
  if (feedbackCheck !== undefined) out.feedbackCheck = feedbackCheck;
  return out;
}

/** The feedback schedule depends on these fields. */
export const FEEDBACK_SCHEDULE_FIELDS = ["feedbackCheck", "timezone", "isActive"] as const;
