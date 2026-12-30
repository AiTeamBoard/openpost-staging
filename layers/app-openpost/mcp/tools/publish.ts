import type { IMcpTool } from "@nodeknit/app-mcp";
import { bool, defineTool, idSchema, invalid, service, str, uuid } from "../util.js";
import { dateParam } from "./content.js";

/**
 * Reporting the outcome of a `publish` task (the agent posts on the platform itself, or queues it
 * with the platform's own delayed posting) and of a `verify` task (checking a queued post went out).
 */

const GROUP = "openpost.publish";
const GROUP_DESCRIPTION =
  "Report the result of a `publish` or `verify` task. You publish on the platform yourself (browser/API, using the " +
  "account's url from the task context), exactly the approved revision, then report `done` with the link (+ screenshot), " +
  "`scheduled` when you queued it with the platform's own delayed posting, or `failed`. Use `manual` to mark an " +
  "already-approved/failed/scheduled post published with a link (+ screenshot) outside a publish task. Accounts with publishMode " +
  "`openpost` (Telegram channels with OpenPost's bot) are posted by OpenPost itself — you never get publish tasks for them.";

function httpUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid("externalUrl must be an absolute http(s) URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw invalid("externalUrl must be an absolute http(s) URL");
  return value;
}

export const publishTools: IMcpTool[] = [
  defineTool({
    name: "openpost.publish.done",
    group: GROUP,
    workerOnly: true,
    groupDescription: GROUP_DESCRIPTION,
    description:
      "The post is live: record the public link, optionally a screenshot (upload it first with " +
      "`openpost.content.media.uploadSlot` + PUT, pass its mediaId) and the actual publish time. Closes the task you " +
      "hold: a `publish` task (publishing → published) or a `verify` task (scheduled → published — you checked that the " +
      "post you queued on the platform went out). Publish exactly `currentRevision` from the task context — that is what " +
      "the human approved.",
    inputSchema: {
      type: "object",
      properties: {
        variantId: idSchema("Variant"),
        taskId: { ...idSchema("Task"), description: "The publish or verify task you hold." },
        externalUrl: { type: "string", format: "uri", description: "Public URL of the published post." },
        screenshotMediaId: { ...idSchema("Media"), description: "Screenshot of the published post (recommended)." },
        publishedAt: { type: "string", format: "date-time", description: "When it went live (ISO 8601). Default now." },
      },
      required: ["variantId", "taskId", "externalUrl"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").markPublished(
        actor,
        uuid(p, "variantId", { required: true }),
        {
          externalUrl: httpUrl(str(p, "externalUrl", { required: true })),
          screenshotMediaId: uuid(p, "screenshotMediaId", { nullable: true }) ?? null,
          publishedAt: dateParam(p, "publishedAt") ?? undefined,
        },
        { taskId: uuid(p, "taskId", { required: true }) },
      );
    },
  }),

  defineTool({
    name: "openpost.publish.scheduled",
    group: GROUP,
    workerOnly: true,
    description:
      "Use instead of `publish.done` when you queued the post with the PLATFORM'S OWN delayed posting (VK «отложенная " +
      "запись», YouTube premiere, etc.) for the publish time, rather than posting it now. Tell the time it goes out " +
      "(`scheduledFor`, ISO 8601), the link to the queued post if there is one and a screenshot of the queue. Closes the " +
      "publish task you hold (publishing → scheduled, shown in the calendar) and creates a `verify` task for " +
      "scheduledFor + VERIFY_GRACE_MINUTES: claim it then, check the post went out and finish it with `publish.done` (link) " +
      "or `publish.failed`. If the human revokes the approval meanwhile you get an `unschedule` task to remove it.",
    inputSchema: {
      type: "object",
      properties: {
        variantId: idSchema("Variant"),
        taskId: { ...idSchema("Task"), description: "The publish task you hold." },
        scheduledFor: { type: "string", format: "date-time", description: "When the platform will publish it (ISO 8601 with timezone)." },
        externalUrl: { type: "string", format: "uri", description: "Link to the queued post / the platform's queue entry, if any." },
        screenshotMediaId: { ...idSchema("Media"), description: "Screenshot of the queued post (recommended)." },
        note: { type: "string", description: "Anything the human should know (e.g. which delayed-posting feature you used)." },
      },
      required: ["variantId", "taskId", "scheduledFor"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      if (actor.type !== "agent") throw invalid("publish.scheduled works only with a worker key");
      const scheduledFor = dateParam(p, "scheduledFor");
      if (!scheduledFor) throw invalid("scheduledFor is required");
      const externalUrl = str(p, "externalUrl", { nullable: true });
      return service("workflow").markScheduled(
        actor,
        uuid(p, "variantId", { required: true }),
        {
          scheduledFor,
          externalUrl: externalUrl ? httpUrl(externalUrl) : null,
          screenshotMediaId: uuid(p, "screenshotMediaId", { nullable: true }) ?? null,
          note: str(p, "note", { nullable: true }) ?? null,
        },
        { taskId: uuid(p, "taskId", { required: true }) },
      );
    },
  }),

  defineTool({
    name: "openpost.publish.failed",
    group: GROUP,
    workerOnly: true,
    description:
      "Publishing did not work: record the reason (publishing → failed) and close the publish task you hold. For a " +
      "`verify` task: the queued post did not go out (scheduled → failed). " +
      "`needsHuman: true` (default) flags the post as \"needs help\" for a human (login expired, captcha, account " +
      "banned, content refused by the platform). The human may retry (you get a new publish task), publish manually " +
      "or cancel. For a transient problem you may instead `openpost.tasks.fail` with retry:true.",
    inputSchema: {
      type: "object",
      properties: {
        variantId: idSchema("Variant"),
        taskId: { ...idSchema("Task"), description: "The publish or verify task you hold." },
        reason: { type: "string", description: "What went wrong, concretely (error text, what you saw)." },
        needsHuman: { type: "boolean", default: true, description: "true → a human must act (shown as \"needs help\")." },
      },
      required: ["variantId", "taskId", "reason"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").markFailed(actor, uuid(p, "variantId", { required: true }), str(p, "reason", { required: true }), {
        needsHuman: bool(p, "needsHuman") ?? true,
        taskId: uuid(p, "taskId", { required: true }),
      });
    },
  }),

  defineTool({
    name: "openpost.publish.retry",
    group: GROUP,
    description:
      "Retry a `failed` publication of an approved post (new publish task, or OpenPost's bot sends again). FORBIDDEN when " +
      "the variant is `needsHuman`: a human has to check the platform first, or the post could go out twice.",
    inputSchema: {
      type: "object",
      properties: { variantId: idSchema("Variant"), workerId: { ...idSchema("Worker"), description: "Only this worker publishes." } },
      required: ["variantId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").retryPublish(actor, uuid(p, "variantId", { required: true })!, { workerId: uuid(p, "workerId") ?? null });
    },
  }),

  defineTool({
    name: "openpost.publish.manual",
    group: GROUP,
    workerOnly: true,
    description:
      "Mark an already-approved variant (`approved`, `failed` including `needsHuman`, or `scheduled`) as `published` " +
      "without holding a publish task (e.g. published by hand, after an expired publish lease, or outside the normal " +
      "publish loop). Records `externalUrl`, optional `screenshotMediaId` (upload it first with " +
      "`openpost.content.media.uploadSlot` + PUT) and optional `publishedAt`, and cancels any open `publish`/`verify` " +
      "tasks on the variant. Cannot bypass human approval: unapproved or `cancelled` variants return INVALID_TRANSITION.",
    inputSchema: {
      type: "object",
      properties: {
        variantId: idSchema("Variant"),
        externalUrl: { type: "string", format: "uri", description: "Public URL of the published post." },
        screenshotMediaId: { ...idSchema("Media"), description: "Screenshot of the published post (recommended)." },
        publishedAt: { type: "string", format: "date-time", description: "When it went live (ISO 8601). Default now." },
      },
      required: ["variantId", "externalUrl"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").markPublishedManually(actor, uuid(p, "variantId", { required: true }), {
        externalUrl: httpUrl(str(p, "externalUrl", { required: true })),
        screenshotMediaId: uuid(p, "screenshotMediaId", { nullable: true }) ?? null,
        publishedAt: dateParam(p, "publishedAt") ?? undefined,
      });
    },
  }),
];

