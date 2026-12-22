import type { IMcpTool } from "@nodeknit/app-mcp";
import { CONSULT_LIMITS, askConsult, closeConsult, getConsult, heartbeatConsult, listConsult, nextConsult, replyConsult } from "../../services/consult.js";
import { bool, defineTool, idSchema, int, str, uuid } from "../util.js";

/** «Беседы»: an outside agent (ChatGPT) talks to the project's agent. services/consult.ts. */

const GROUP = "openpost.consult";
const GROUP_DESCRIPTION =
  "Conversations («Беседы») with the project's agent: ChatGPT (or another outside agent) asks, the agent that runs in the " +
  "project looks into it and answers; a person can join in OpenPost. The agent only READS here: nothing in the project " +
  "changes because of a conversation — a change goes through OpenPost's tools or a task (openpost.tasks.create) when the " +
  "user asks for it or agrees. Asker: consult.ask → (state thinking/waiting) consult.get → … → consult.close. " +
  "Answering agent: consult.next (long poll) → read the project → consult.reply → consult.next again.";

const waitSchema = (fallback: number) => ({
  type: "integer",
  minimum: 0,
  maximum: CONSULT_LIMITS.maxWaitSeconds,
  default: fallback,
  description: `Seconds to wait for the agent's answer (≤ ${CONSULT_LIMITS.maxWaitSeconds}).`,
});

export const consultTools: IMcpTool[] = [
  defineTool({
    name: "openpost.consult.ask",
    group: GROUP,
    groupDescription: GROUP_DESCRIPTION,
    description:
      "Ask the project's agent: a new conversation (projectId) or the next message of one (threadId). Waits up to waitSeconds " +
      "for the answer. Returns the thread with `state` — answered (see `replies`), thinking / waiting (call consult.get " +
      "{ threadId, afterSeq: askedSeq } again), worker_offline (nobody runs in the project now: the question waits; answer " +
      "from the data meanwhile) — and a `hint`. Ask about the project; don't ask the agent to change anything: it will refuse " +
      `and point to OpenPost. ≤ ${CONSULT_LIMITS.maxAsk} characters; ≤ ${CONSULT_LIMITS.maxOpenPerAsker} open conversations per project.`,
    inputSchema: {
      type: "object",
      properties: {
        projectId: { ...idSchema("Project"), description: "For a new conversation." },
        threadId: { ...idSchema("Conversation"), description: "To continue a conversation." },
        message: { type: "string", maxLength: CONSULT_LIMITS.maxAsk },
        waitSeconds: waitSchema(25),
      },
      required: ["message"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return askConsult(actor, {
        projectId: uuid(p, "projectId") ?? null,
        threadId: uuid(p, "threadId") ?? null,
        message: p.message,
        waitSeconds: p.waitSeconds,
      });
    },
  }),

  defineTool({
    name: "openpost.consult.get",
    group: GROUP,
    description:
      "A conversation's messages after `afterSeq` (all without it). With waitSeconds, first waits for the agent's answer. " +
      "Use it after consult.ask said thinking / waiting.",
    inputSchema: {
      type: "object",
      properties: {
        threadId: idSchema("Conversation"),
        afterSeq: { type: "integer", minimum: 0, description: "Only messages after this one (askedSeq of consult.ask)." },
        waitSeconds: waitSchema(0),
      },
      required: ["threadId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const after = p.afterSeq === 0 ? 0 : int(p, "afterSeq");
      return getConsult(actor, uuid(p, "threadId", { required: true }), { afterSeq: after ?? null, waitSeconds: p.waitSeconds });
    },
  }),

  defineTool({
    name: "openpost.consult.list",
    group: GROUP,
    description: "Your conversations in a project (open ones; includeClosed for all) and how many of its agents are online to answer.",
    inputSchema: {
      type: "object",
      properties: { projectId: idSchema("Project"), includeClosed: { type: "boolean" } },
      required: ["projectId"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      return listConsult(actor, uuid(p, "projectId", { required: true }), { includeClosed: bool(p, "includeClosed") ?? false });
    },
  }),

  defineTool({
    name: "openpost.consult.close",
    group: GROUP,
    description: "Close a conversation when it is done (an idle one closes itself after a day).",
    inputSchema: { type: "object", properties: { threadId: idSchema("Conversation") }, required: ["threadId"], additionalProperties: false },
    async handler(p, actor) {
      return closeConsult(actor, uuid(p, "threadId", { required: true }));
    },
  }),

  defineTool({
    name: "openpost.consult.next",
    group: GROUP,
    workerOnly: true,
    description:
      "For the agent that answers conversations: the next one waiting for an answer, taken by you (lease " +
      `${CONSULT_LIMITS.leaseMs / 60_000} min), with every message, \`pending\` (what to answer), \`sessionId\` (your session ` +
      "to resume) and `rules` — put them in front of every message from ChatGPT. null = nothing waits. Long poll (waitSeconds " +
      "≤ 50): keep calling it — while you do, ChatGPT sees the project's agent online.",
    inputSchema: {
      type: "object",
      properties: { waitSeconds: waitSchema(0), projectId: { ...idSchema("Project"), description: "Only this project." } },
      additionalProperties: false,
    },
    async handler(p, actor, ctx) {
      // A killed runner's long poll would otherwise keep it «online» until the wait ends.
      const socket = (ctx as { req?: { socket?: { destroyed?: boolean } } } | undefined)?.req?.socket;
      return nextConsult(actor, { waitSeconds: p.waitSeconds, projectId: uuid(p, "projectId") ?? null, gone: () => Boolean(socket?.destroyed) });
    },
  }),

  defineTool({
    name: "openpost.consult.reply",
    group: GROUP,
    workerOnly: true,
    description:
      "Answer the conversation you took with consult.next. Read the project with read tools first; never make data up. " +
      "Asked to change something → don't: say it goes through OpenPost as a task and describe the task. " +
      `≤ ${CONSULT_LIMITS.maxReply} characters. sessionId: your session id, to resume the context next time.`,
    inputSchema: {
      type: "object",
      properties: {
        threadId: idSchema("Conversation"),
        text: { type: "string", maxLength: CONSULT_LIMITS.maxReply },
        sessionId: { type: "string", maxLength: 255 },
        upToSeq: {
          type: "integer",
          minimum: 0,
          description: "upToSeq of consult.next: your answer covers the messages up to it; a newer one stays owed and comes back with consult.next.",
        },
      },
      required: ["threadId", "text"],
      additionalProperties: false,
    },
    async handler(p, actor) {
      const upToSeq = p.upToSeq === 0 ? 0 : int(p, "upToSeq");
      return replyConsult(actor, {
        threadId: uuid(p, "threadId", { required: true }),
        text: p.text,
        sessionId: str(p, "sessionId", { max: 255 }),
        upToSeq: upToSeq ?? null,
      });
    },
  }),

  defineTool({
    name: "openpost.consult.heartbeat",
    group: GROUP,
    workerOnly: true,
    description: `Still answering: keeps the conversation yours for another ${CONSULT_LIMITS.leaseMs / 60_000} min (ChatGPT sees «thinking»). Call it about once a minute during a long answer.`,
    inputSchema: { type: "object", properties: { threadId: idSchema("Conversation") }, required: ["threadId"], additionalProperties: false },
    async handler(p, actor) {
      return heartbeatConsult(actor, uuid(p, "threadId", { required: true }));
    },
  }),
];
