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
        query: { ...(req.query as Record<string, unknown>) },
        now: new Date().toISOString(),
        build: buildInfo(),
      };
    },
  };
}
