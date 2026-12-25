import type { IMcpTool } from "@nodeknit/app-mcp";
import { defineTool, idSchema, service, str, uuid } from "../util.js";

/**
 * The agent's side of review. No verdict tools here: those are the person's, and only an agent they marked
 * «действует от моего имени» gets them (./owner.ts).
 */

const GROUP = "openpost.review";
const GROUP_DESCRIPTION =
  "Send your work to the human reviewer and talk to them. Approval is the person's: an agent cannot approve, reject or " +
  "publish unapproved content, unless its owner lets it act in their name. Each platform variant is reviewed separately.";

export const reviewTools: IMcpTool[] = [
  defineTool({
    name: "openpost.review.submit",
    group: GROUP,
    groupDescription: GROUP_DESCRIPTION,
    description:
      "Send a variant's current revision to the human review queue (draft / generating / changes_requested → " +
      "pending_review). Pass the `taskId` of the revise task you hold: submitting closes it. (A multi-account generate " +
      "task is closed by `openpost.tasks.complete` instead.) Then wait: a human approves, requests changes (you will " +
      "get a `revise` task with their comment) or rejects.",
    inputSchema: {
      type: "object",
      properties: {
        variantId: idSchema("Variant"),
        taskId: { ...idSchema("Task"), description: "The task you hold for this variant (revise / update_listing / redo)." },
        comment: { type: "string", description: "Optional note for the reviewer (shown in the journal)." },
      },
      required: ["variantId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const variantId = uuid(p, "variantId", { required: true });
      const variant = await service("workflow").submitForReview(actor, variantId, {
        taskId: uuid(p, "taskId") ?? undefined,
        comment: str(p, "comment", { nullable: true }) ?? undefined,
      });
      // Not an error (the human sees which notes are unanswered), but the agent should know.
      const open = await service("videoNotes").list(actor, variantId, { status: ["open"] });
      return open.length
        ? { ...variant, warnings: [`${open.length} video note(s) still open without an answer: ${open.map((n) => `#${n.id}`).join(", ")}. Answer them with openpost.video.notes.resolve.`] }
        : variant;
    },
  }),

  defineTool({
    name: "openpost.review.feedback",
    group: GROUP,
    description:
      "Leave a comment on a variant for the reviewer without changing its status: a question, a caveat (\"the price " +
      "is from the 2025 menu, please check\"), or why you could not follow the feedback. Shown in the variant's history.",
    inputSchema: {
      type: "object",
      properties: {
        variantId: idSchema("Variant"),
        comment: { type: "string", description: "The comment text." },
      },
      required: ["variantId", "comment"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return service("workflow").addComment(actor, uuid(p, "variantId", { required: true }), str(p, "comment", { required: true }));
    },
  }),
];
