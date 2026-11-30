import type { GraphQLMutationHandler, GraphQLQueryHandler } from "@nodeknit/app-graphql";
import type { Request } from "express";
import { login, loginWithTelegram, requireUserFromRequest } from "../services/AuthService.js";

/**
 * Sign-in over GraphQL (the web app signs in with the /auth/login form; this is for API clients
 * and the Telegram Mini App). Everything else the UI needs is GraphQL v2 (graphql/v2).
 */
export const OPENPOST_AUTH_GRAPHQL_TYPES: string[] = [
  `
"""The signed-in account (adminizer's UserAP): fullName is the name, locale the language."""
type OpenPostUser {
  id: ID!
  email: String!
  name: String!
  timezone: String!
  language: String!
}

input LoginInput {
  email: String!
  password: String!
}

input LoginWithTelegramInput {
  initData: String!
}

type LoginResult {
  success: Boolean!
  token: String
  user: OpenPostUser
  error: String
}
`,
];

export const OPENPOST_AUTH_CUSTOM_QUERIES: GraphQLQueryHandler[] = [
  {
    name: "currentUser",
    type: "OpenPostUser",
    description: "Returns current user from Authorization Bearer token",
    resolver: async (_parent, _args, context) => {
      const req = context?.req as Request;
      return requireUserFromRequest(req);
    },
  },
];

export const OPENPOST_AUTH_CUSTOM_MUTATIONS: GraphQLMutationHandler[] = [
  {
    name: "login",
    inputType: "LoginInput",
    outputType: "LoginResult",
    description: "Login with email and password",
    resolver: async (_parent, args, context) => {
      const req = context?.req as Request;
      const input = args?.input ?? {};
      return login(req, input.email, input.password);
    },
  },
  {
    name: "loginWithTelegram",
    inputType: "LoginWithTelegramInput",
    outputType: "LoginResult",
    description: "Login with Telegram Mini App initData",
    resolver: async (_parent, args, context) => {
      const req = context?.req as Request;
      const input = args?.input ?? {};
      return loginWithTelegram(req, input.initData);
    },
  },
];
