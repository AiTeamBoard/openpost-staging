const DEFAULT_GRAPHQL_ENDPOINT = "/graphql";

export interface GraphQLErrorItem {
  message: string;
  path?: Array<string | number>;
  /** v2: `code` (UNAUTHENTICATED, NOT_FOUND, FORBIDDEN, INVALID_TRANSITION, VALIDATION, CONFLICT, LEASE_LOST…) and `details` (e.g. `{ field }`). */
  extensions?: { code?: string; details?: Record<string, unknown>; [key: string]: unknown };
}

interface GraphQLResponse<TData> {
  data?: TData;
  errors?: GraphQLErrorItem[];
}

export class GraphQLClientError extends Error {
  status: number;
  errors: GraphQLErrorItem[];

  constructor(message: string, status: number, errors: GraphQLErrorItem[] = []) {
    super(message);
    this.name = "GraphQLClientError";
    this.status = status;
    this.errors = errors;
  }
}

function getGraphQLEndpoint(): string {
  const endpoint = import.meta.env.VITE_GRAPHQL_ENDPOINT?.trim();
  if (!endpoint) {
    return DEFAULT_GRAPHQL_ENDPOINT;
  }

  return endpoint;
}

// Authentication relies on the httpOnly `openpost_token` cookie which is sent
// automatically for same-origin requests; no Authorization header is needed.
export async function graphqlRequest<TData>(
  query: string,
  variables?: Record<string, unknown>
): Promise<TData> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  const response = await fetch(getGraphQLEndpoint(), {
    method: "POST",
    headers,
    credentials: "same-origin",
    body: JSON.stringify({ query, variables }),
  });

  let payload: GraphQLResponse<TData> | null = null;
  try {
    payload = (await response.json()) as GraphQLResponse<TData>;
  } catch {
    throw new GraphQLClientError("Invalid GraphQL response payload", response.status);
  }

  if (!response.ok) {
    const message =
      payload.errors?.[0]?.message ??
      `GraphQL request failed with status ${response.status}`;
    throw new GraphQLClientError(message, response.status, payload.errors ?? []);
  }

  if (payload.errors && payload.errors.length > 0) {
    throw new GraphQLClientError(payload.errors[0].message, response.status, payload.errors);
  }

  if (!payload.data) {
    throw new GraphQLClientError("GraphQL response has no data", response.status);
  }

  return payload.data;
}
