import { AgentWorkerModel } from "../../models/AgentWorker.js";
import { ConsultThreadModel } from "../../models/Consult.js";
import { closeConsultForHuman, listConsult, postHumanMessage, threadForHuman } from "../../services/consult.js";
import { WorkflowError } from "../../services/workflow/contracts.js";
import { authed, id, type Resolver } from "./context.js";

/**
 * «Беседы» for the UI: ChatGPT's conversations with the project's agent. A person reads them, writes into them
 * (the agent answers them like ChatGPT) and closes them. MCP: openpost.consult.* (mcp/tools/consult.ts).
 */

export const CONSULT_SDL = /* GraphQL */ `
type ConsultMessage {
  seq: Int!
  "chatgpt | worker | human"
  from: String!
  text: String!
  "Name of the worker or «assistant»; null for a person."
  author: String
  createdAt: String!
}

"A conversation of ChatGPT with the project's agent. Not a task: the agent only reads here."
type ConsultThread {
  id: ID!
  projectId: ID!
  "The first question, shortened."
  title: String
  "open | closed"
  status: String!
  "answered | thinking | waiting | worker_offline | closed"
  state: String!
  "The agent answering (sticky), if any."
  agentName: String
  "Who opened it: the ChatGPT connection's name, or null for a person."
  openedBy: String
  "Agents listening for conversations in this project now."
  agentsOnline: Int!
  lastSeq: Int!
  lastFrom: String
  lastActivityAt: String!
  createdAt: String!
  closedAt: String
}

type ConsultThreadDetail {
  id: ID!
  projectId: ID!
  title: String
  status: String!
  state: String!
  agentName: String
  openedBy: String
  agentsOnline: Int!
  lastSeq: Int!
  lastActivityAt: String!
  createdAt: String!
  closedAt: String
  messages: [ConsultMessage!]!
}

type ConsultThreadList {
  items: [ConsultThread!]!
  "Agents listening for conversations in this project now (a running devtools/consultRunner.ts)."
  agentsOnline: Int!
}

extend type Query {
  "The project's conversations, newest first (open ones; includeClosed for all)."
  consultThreads(projectId: ID!, includeClosed: Boolean): ConsultThreadList!
  "One conversation with every message; null when there is no such conversation."
  consultThread(id: ID!): ConsultThreadDetail
}

extend type Mutation {
  "A person writes into the conversation; the agent answers them too."
  postConsultMessage(threadId: ID!, text: String!): ConsultThreadDetail!
  closeConsultThread(threadId: ID!): ConsultThread!
}
`;

type ThreadDTO = Awaited<ReturnType<typeof threadForHuman>>;

async function openerName(threadId: string): Promise<string | null> {
  const row = await ConsultThreadModel.findByPk(threadId, { attributes: ["id", "openedByWorkerId"] });
  if (!row?.openedByWorkerId) return null;
  return (await AgentWorkerModel.findByPk(row.openedByWorkerId, { attributes: ["id", "name"] }))?.name ?? null;
}

async function forUi<T extends Omit<ThreadDTO, "messages"> & { messages?: ThreadDTO["messages"] }>(dto: T) {
  return { ...dto, agentName: dto.agent?.name ?? null, openedBy: await openerName(dto.id) };
}

export const consultQueries: Record<string, Resolver> = {
  consultThreads: authed(async (actor, args) => {
    const list = await listConsult(actor, id(args.projectId, "projectId"), { includeClosed: Boolean(args.includeClosed) });
    return { agentsOnline: list.agentsOnline, items: await Promise.all(list.items.map(forUi)) };
  }),

  consultThread: authed(async (actor, args) => {
    try {
      return await forUi(await threadForHuman(actor, id(args.id)));
    } catch (error) {
      if (error instanceof WorkflowError && (error.code === "NOT_FOUND" || error.code === "FORBIDDEN")) return null;
      throw error;
    }
  }),
};

export const consultMutations: Record<string, Resolver> = {
  postConsultMessage: authed(async (actor, args) => {
    const threadId = id(args.threadId, "threadId");
    await postHumanMessage(actor, threadId, args.text);
    return forUi(await threadForHuman(actor, threadId));
  }),

  closeConsultThread: authed(async (actor, args) => forUi(await closeConsultForHuman(actor, id(args.threadId, "threadId")))),
};
