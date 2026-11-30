/*
 * G1-only paths not (yet) in the shared routes.ts. The v2 project list lives at /v2 while "/" still
 * serves the v1 Projects page; once "/" switches to v2/Projects, use routes.projects() instead.
 */
export const G1_ROUTES = {
  projects: "/v2",
};
