import { createHash } from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import { Op } from "sequelize";
import { AgentWorkerModel } from "../models/AgentWorker.js";
import { OauthGrantModel } from "../models/OauthGrant.js";
import { ProjectModel } from "../models/Project.js";
import { parseId } from "../models/ids.js";
import { getUserFromRequest, type AuthUser } from "../services/AuthService.js";
import { getServices } from "../services/registry.js";
import { agentActorOf, touchWorker } from "../services/workerKeys.js";
import type { AgentActor } from "../services/workflow/contracts.js";
import { consentPage, errorPage } from "./consentPage.js";
import { randomToken, sha256, sign, unsign } from "./signed.js";

/**
 * OAuth 2.1 for ChatGPT (it can't send a fixed key): dynamic client registration, authorization code + PKCE S256,
 * rotating refresh tokens. The person signs in to OpenPost, picks projects, and the connection becomes a separate
 * agent on «Агенты». The access token works at CHATGPT_MCP_PATH only, never in GraphQL, /mcp or media routes.
 */

export const CHATGPT_MCP_PATH = "/chatgpt/mcp";
export const SCOPE = "openpost";
const CODE_TTL_MS = 5 * 60_000;
const CONSENT_TTL_MS = 30 * 60_000;
export const ACCESS_TTL_S = 60 * 60;
const REFRESH_IDLE_MS = 90 * 24 * 3600_000;
/** A client that lost the answer to a refresh may repeat it this long. */
const REFRESH_RETRY_MS = 60_000;

/** A new connection would outlive the agent whose session asks for it. */
const AGENT_SESSION_CANNOT_CONNECT = "Это вход агента. Подключить новое приложение можно только из вашего собственного входа по паролю.";

interface Client {
  name: string;
  redirectUris: string[];
}

interface ConsentRequest {
  userId: string;
  clientId: string;
  redirectUri: string;
  challenge: string;
  state: string | null;
  expiresAt: number;
}

/** PUBLIC_URL, else the address the request came to. */
export function publicBase(req: Request): string {
  const configured = process.env.PUBLIC_URL?.trim().replace(/\/+$/, "");
  return configured || `${req.protocol}://${req.headers.host ?? "localhost"}`;
}

export const resourceOf = (req: Request): string => `${publicBase(req)}${CHATGPT_MCP_PATH}`;
export const resourceMetadataUrl = (req: Request): string => `${publicBase(req)}/.well-known/oauth-protected-resource${CHATGPT_MCP_PATH}`;

/**
 * Codes are only ever sent to ChatGPT: registration is open to anyone, so another site must not be able to
 * register itself and ask a signed-in person for consent. OAUTH_REDIRECT_URIS adds exact addresses.
 */
export function isAllowedRedirect(uri: unknown): uri is string {
  if (typeof uri !== "string" || uri.length > 1000) return false;
  const extra = (process.env.OAUTH_REDIRECT_URIS ?? "").split(",").map((item) => item.trim()).filter(Boolean);
  if (extra.includes(uri)) return true;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  if (url.href !== uri || url.origin !== "https://chatgpt.com" || url.username || url.password || url.search || url.hash) return false;
  return url.pathname === "/connector_platform_oauth_redirect" || /^\/connector\/oauth\/[A-Za-z0-9_-]+$/.test(url.pathname);
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const oauthError = (res: Response, status: number, error: string, description: string) =>
  void res.status(status).json({ error, error_description: description });

function withParams(uri: string, params: Record<string, string | null>): string {
  const url = new URL(uri);
  for (const [key, value] of Object.entries(params)) if (value !== null) url.searchParams.set(key, value);
  return url.href;
}

function html(res: Response, status: number, body: string): void {
  res
    .status(status)
    .set({
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
    })
    .type("html")
    .send(body);
}

/** Projects an agent of this person can reach (for an administrator too: an agent sees its owner's projects). */
async function projectsOf(user: AuthUser): Promise<Array<{ id: string; name: string }>> {
  const rows = await ProjectModel.findAll({ where: { ownerId: Number(user.id) }, attributes: ["id", "name"], order: [["name", "ASC"]] });
  return rows.map((row) => ({ id: String(row.id), name: String(row.name) }));
}

/** Tokens of a grant; the caller has already checked the right to them. */
function freshTokens() {
  const access = randomToken("opa_");
  const refresh = randomToken("opr_");
  const now = Date.now();
  return {
    columns: {
      accessHash: sha256(access),
      accessExpiresAt: new Date(now + ACCESS_TTL_S * 1000),
      refreshHash: sha256(refresh),
      refreshedAt: new Date(now),
    },
    body: { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S, refresh_token: refresh, scope: SCOPE },
  };
}

/** Ends a connection together with its agent (a stolen code or refresh token was replayed). */
async function endGrant(grant: OauthGrantModel): Promise<void> {
  await grant.update({ revokedAt: new Date(), accessHash: null, refreshHash: null });
  if (grant.workerId) await AgentWorkerModel.update({ status: "revoked" }, { where: { id: grant.workerId } });
}

export type AccessResult = { ok: true; actor: AgentActor } | { ok: false; reason: "invalid" | "paused" };

/** The agent behind an access token. */
export async function resolveAccessToken(token: string | null): Promise<AccessResult> {
  if (!token?.startsWith("opa_")) return { ok: false, reason: "invalid" };
  const grant = await OauthGrantModel.findOne({ where: { accessHash: sha256(token) } });
  if (!grant || grant.revokedAt || !grant.workerId || !grant.accessExpiresAt || new Date(grant.accessExpiresAt).getTime() <= Date.now()) {
    return { ok: false, reason: "invalid" };
  }
  const worker = await AgentWorkerModel.findByPk(grant.workerId);
  if (!worker || worker.status === "revoked") return { ok: false, reason: "invalid" };
  if (worker.status !== "active") return { ok: false, reason: "paused" };
  await touchWorker(worker);
  return { ok: true, actor: agentActorOf(worker) };
}

export function createOauthRouter(): express.Router {
  const router = express.Router();
  const form = express.urlencoded({ extended: true, limit: "64kb" });
  const json = express.json({ limit: "16kb" });
  const wrap = (handler: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) =>
    void handler(req, res).catch(next);

  const protectedResource = (req: Request, res: Response) =>
    void res.json({
      resource: resourceOf(req),
      authorization_servers: [publicBase(req)],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ["header"],
      resource_name: "OpenPost",
    });
  router.get("/.well-known/oauth-protected-resource", protectedResource);
  router.get(`/.well-known/oauth-protected-resource${CHATGPT_MCP_PATH}`, protectedResource);

  router.get("/.well-known/oauth-authorization-server", (req, res) => {
    const base = publicBase(req);
    res.json({
      issuer: base,
      authorization_endpoint: `${base}/oauth/authorize`,
      token_endpoint: `${base}/oauth/token`,
      registration_endpoint: `${base}/oauth/register`,
      scopes_supported: [SCOPE],
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
    });
  });

  // The client id carries the registration itself, signed: open registration can't fill the database.
  router.post("/oauth/register", json, (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const uris = body.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 5 || !uris.every(isAllowedRedirect)) {
      return oauthError(res, 400, "invalid_redirect_uri", "redirect_uris must be ChatGPT callback addresses");
    }
    const name = text(body.client_name).trim().slice(0, 60) || "ChatGPT";
    res.status(201).set("Cache-Control", "no-store").json({
      client_id: sign("client", { name, redirectUris: uris } satisfies Client),
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: uris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: SCOPE,
    });
  });

  router.get("/oauth/authorize", wrap(async (req, res) => {
    const q = req.query as Record<string, unknown>;
    const client = unsign<Client>("client", q.client_id);
    const redirectUri = text(q.redirect_uri);
    // Until these two are known to be good, nothing is sent back to redirect_uri.
    if (!client || !client.redirectUris.includes(redirectUri) || !isAllowedRedirect(redirectUri)) {
      return html(res, 400, errorPage("Неизвестное приложение или адрес возврата. Удалите подключение в ChatGPT и создайте его заново."));
    }
    const state = typeof q.state === "string" ? q.state : null;
    const fail = (error: string, description: string) =>
      res.redirect(302, withParams(redirectUri, { error, error_description: description, state, iss: publicBase(req) }));

    if (q.response_type !== "code") return fail("unsupported_response_type", "response_type must be code");
    const challenge = text(q.code_challenge);
    if (q.code_challenge_method !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return fail("invalid_request", "PKCE S256 is required");
    if (q.resource !== undefined && q.resource !== resourceOf(req)) return fail("invalid_target", `resource must be ${resourceOf(req)}`);

    const user = await getUserFromRequest(req);
    if (!user) return res.redirect(302, `/login?${new URLSearchParams({ next: req.originalUrl })}`);
    if (user.delegate) return html(res, 403, errorPage(AGENT_SESSION_CANNOT_CONNECT));

    const request = sign("consent", {
      userId: user.id,
      clientId: text(q.client_id),
      redirectUri,
      challenge,
      state,
      expiresAt: Date.now() + CONSENT_TTL_MS,
    } satisfies ConsentRequest);
    html(res, 200, consentPage({ clientName: client.name, userName: user.name, projects: await projectsOf(user), request }));
  }));

  router.post("/oauth/authorize", form, wrap(async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const request = unsign<ConsentRequest>("consent", body.request);
    const user = await getUserFromRequest(req);
    // Signed for one person: a form prepared under another account is refused.
    if (!request || request.expiresAt < Date.now() || !user || user.id !== request.userId) {
      return html(res, 400, errorPage("Запрос устарел. Начните подключение в ChatGPT ещё раз."));
    }
    if (user.delegate) return html(res, 403, errorPage(AGENT_SESSION_CANNOT_CONNECT));
    const client = unsign<Client>("client", request.clientId);
    if (!client || !isAllowedRedirect(request.redirectUri)) return html(res, 400, errorPage("Неизвестное приложение."));
    const back = (params: Record<string, string>) =>
      res.redirect(303, withParams(request.redirectUri, { ...params, state: request.state, iss: publicBase(req) }));
    if (body.decision !== "allow") return back({ error: "access_denied" });

    const projects = await projectsOf(user);
    let projectIds: string[] = [];
    if (body.scope !== "all") {
      const raw = body.projects;
      const given = typeof raw === "string" ? [raw] : raw && typeof raw === "object" ? Object.values(raw) : [];
      projectIds = [...new Set(given.map(parseId).filter((id): id is string => Boolean(id)))];
      // An empty list would mean «all projects», so it is never stored by accident.
      if (!projectIds.length || projectIds.some((id) => !projects.some((project) => project.id === id))) {
        return html(res, 400, consentPage({
          clientName: client.name, userName: user.name, projects, request: text(body.request),
          actsForOwner: body.actsForOwner === "on", error: "Выберите хотя бы один проект.",
        }));
      }
    }

    await OauthGrantModel.destroy({ where: { codeUsedAt: null, codeExpiresAt: { [Op.lt]: new Date() } } });
    const code = randomToken("opc_");
    await OauthGrantModel.create({
      userId: Number(user.id),
      clientHash: sha256(request.clientId),
      clientName: client.name,
      redirectUri: request.redirectUri,
      projectIds,
      actsForOwner: body.actsForOwner === "on",
      codeHash: sha256(code),
      codeChallenge: request.challenge,
      codeExpiresAt: new Date(Date.now() + CODE_TTL_MS),
    } as never);
    back({ code });
  }));

  router.post("/oauth/token", form, wrap(async (req, res) => {
    res.set({ "Cache-Control": "no-store", Pragma: "no-cache" });
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.resource !== undefined && body.resource !== resourceOf(req)) return oauthError(res, 400, "invalid_target", "Unknown resource");
    if (body.grant_type === "authorization_code") return exchangeCode(body, res);
    if (body.grant_type === "refresh_token") return refresh(body, res);
    oauthError(res, 400, "unsupported_grant_type", "Use authorization_code or refresh_token");
  }));

  return router;
}

async function exchangeCode(body: Record<string, unknown>, res: Response): Promise<void> {
  const invalid = () => oauthError(res, 400, "invalid_grant", "The code is invalid or expired");
  const grant = await OauthGrantModel.findOne({ where: { codeHash: sha256(text(body.code)) } });
  if (!grant || grant.clientHash !== sha256(text(body.client_id)) || grant.redirectUri !== text(body.redirect_uri)) return invalid();
  const verifier = text(body.code_verifier);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || challenge !== grant.codeChallenge) return invalid();
  if (grant.codeUsedAt) {
    await endGrant(grant);
    return invalid();
  }
  if (new Date(grant.codeExpiresAt).getTime() < Date.now()) return invalid();
  // Conditional update: of two simultaneous exchanges one wins.
  const [claimed] = await OauthGrantModel.update({ codeUsedAt: new Date() }, { where: { id: grant.id, codeUsedAt: null } });
  if (!claimed) return invalid();

  const { workerId } = await getServices().workerKeys.issue(
    { type: "user", userId: grant.userId, isAdmin: false },
    { name: grant.clientName, allowedProjectIds: grant.projectIds },
  );
  if (grant.actsForOwner) await AgentWorkerModel.update({ actsForOwner: true }, { where: { id: workerId } });
  const tokens = freshTokens();
  await OauthGrantModel.update({ workerId, ...tokens.columns }, { where: { id: grant.id } });
  res.json(tokens.body);
}

async function refresh(body: Record<string, unknown>, res: Response): Promise<void> {
  const invalid = () => oauthError(res, 400, "invalid_grant", "The refresh token is invalid or expired");
  const hash = sha256(text(body.refresh_token));
  const grant = await OauthGrantModel.findOne({ where: { [Op.or]: [{ refreshHash: hash }, { previousRefreshHash: hash }] } });
  if (!grant || grant.revokedAt || !grant.workerId || grant.clientHash !== sha256(text(body.client_id))) return invalid();
  const age = Date.now() - new Date(grant.refreshedAt ?? 0).getTime();
  if (age > REFRESH_IDLE_MS) return invalid();
  if (grant.refreshHash !== hash && age > REFRESH_RETRY_MS) {
    await endGrant(grant);
    return invalid();
  }
  const worker = await AgentWorkerModel.findByPk(grant.workerId, { attributes: ["id", "status"] });
  if (!worker || worker.status === "revoked") return invalid();

  const tokens = freshTokens();
  const [rotated] = await OauthGrantModel.update(
    { ...tokens.columns, previousRefreshHash: grant.refreshHash },
    { where: { id: grant.id, refreshHash: grant.refreshHash, revokedAt: null } },
  );
  if (!rotated) return invalid();
  res.json(tokens.body);
}
