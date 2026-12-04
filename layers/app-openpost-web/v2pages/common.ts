import type { Request } from "express";
import { requireUserFromRequest } from "../../app-openpost/services/AuthService.js";
import { buildInfo } from "../buildInfo.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- app-inertiajs props are JSON-serializable values
type InertiaPageProps = Record<string, any>;

export interface V2PageDef {
  route: string;
  component: string;
  title: string;
  props: (req: Request) => Promise<InertiaPageProps>;
}

/** Path param → the name the screen reads it under. `account` is absent: in `query` it is the list filter. */
const PATH_MODELS: Record<string, string> = { variantId: "variant", revisionId: "revision", contentPlanId: "plan" };

function modelsOf(params: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(PATH_MODELS).flatMap(([param, name]) => (params[param] ? [[name, params[param]]] : [])));
}

/**
 * One screen under every address that names it: each `<model>/<id>` pair is optional, their order is fixed
 * (the client's v2/url.ts writes the same order).
 */
export function v2ModelPages(base: string, models: Array<[string, string]>, component: string, title: string, tail = ""): V2PageDef[] {
  const paths = models.reduce((acc, [model, param]) => [...acc, ...acc.map((p) => `${p}/${model}/:${param}`)], [base]);
  return paths.map((p) => v2Page(`${p}${tail}`, component, title));
}

/**
 * A v2 screen: signed-in user, route params and query, server time. Data itself is loaded by the
 * page through GraphQL v2 (layers/app-openpost/graphql/v2/schema.ts); keep server props light.
 * `component` is the file under web/src/pages without `.tsx` (e.g. "v2/Review").
 */
export function v2Page(route: string, component: string, title: string): V2PageDef {
  return {
    route,
    component,
    title: `${title} — OpenPost`,
    props: async (req: Request) => {
      const user = await requireUserFromRequest(req);
      const projectId = req.params.projectId ? Number(req.params.projectId) : null;
      return {
        user: { id: user.id, email: user.email, name: user.name },
        projectId,
        params: { ...req.params },
        // Screens read what to open from `query`; ids named in the path win over former `?variant=` links.
        query: { ...(req.query as Record<string, unknown>), ...modelsOf(req.params) },
        now: new Date().toISOString(),
        build: buildInfo(),
      };
    },
  };
}
