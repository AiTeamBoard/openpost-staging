# WebApp -> Backend Integration Progress

Date: 2026-02-24 (updated after completion + runtime hardening pass)
Scope: `webapp` UI features vs current GraphQL backend in `apps/app-openpost`.
Plan status: `Completed` (all checklist items marked done)

## Legend
- `✅` connected and working via backend
- `🟡` partially connected (works, but data is lost or mapped incompletely)
- `❌` not connected
- `—` out of current UI scope

## Current Status Matrix

| UI feature | Frontend area | Backend/API mapping | Status | Notes |
|---|---|---|---|---|
| Login by email/password | `webapp/src/pages/LoginPage.tsx` + `AuthContext.tsx` | `login(input: LoginInput)` | ✅ | Token is stored in `localStorage`, then reused for GraphQL requests. |
| Auth session bootstrap | `AuthContext.tsx` | `currentUser` query | ✅ | On invalid token, token is cleared and user is logged out. |
| Logout | `ProjectsPage.tsx` + `AuthContext.tsx` | client-side token clear | ✅ | No server-side revoke endpoint (acceptable for current JWT flow). |
| Load projects dashboard | `ProjectsContext.tsx` (`DASHBOARD_QUERY`) | `projectModelList`, `accountModelList`, `rubricModelList`, `publicationModelList`, `postVariantModelList`, `publicationAccountModelList` | ✅ | All main calendar data comes from backend GraphQL. |
| Create project | `ProjectsPage.tsx` | `createProjectModel` | ✅ | Name/timezone persisted. |
| Update project base fields | `SettingsPage.tsx` | `updateProjectModel` | ✅ | Name/timezone persisted. |
| Delete project | `SettingsPage.tsx` | `deleteProjectModel` | ✅ | Works through GraphQL mutation. |
| Channels CRUD (name/type) | `SettingsPage.tsx` + `ProjectsContext.tsx` | `create/update/deleteAccountModel` | ✅ | Name/type sync works for create/update/delete flows. |
| Channel token/credentials | `SettingsPage.tsx` (`newChannelToken` + channel edit dialog) + `ProjectsContext.tsx` | custom mutation `setAccountToken` + query `accountTokenStateList` | ✅ | Existing channel token state is visible (stored/hidden), token can be replaced or explicitly cleared. |
| Categories (rubrics) CRUD | `SettingsPage.tsx` + `ProjectsContext.tsx` | `create/update/deleteRubricModel` | ✅ | Create/delete/update rubric names are persisted. |
| Calendar month/week/day rendering | `CalendarPage.tsx` + calendar components | reads normalized `projects[].publications` | ✅ | Fully data-driven from backend payload. |
| Status filter in sidebar | `StatusSidebar.tsx` + `CalendarPage.tsx` | `PublicationModel.status` | ✅ | Filter works on loaded backend data. |
| Create publication | `PublicationEditor.tsx` + `ProjectsContext.tsx` | `createPublicationModel` + `createPostVariantModel` + `createPublicationAccountModel` | ✅ | Rubric + per-version schedule + variant media URLs are persisted. |
| Update publication | `PublicationEditor.tsx` + `ProjectsContext.tsx` | `updatePublicationModel` + variant CRUD + publication-account sync | ✅ | Rubric + per-version schedule + variant media URLs are persisted. |
| Delete publication | `PublicationEditor.tsx` | `deletePublicationModel` | ✅ | Works through GraphQL mutation. |
| "Publish now" status (`waiting`) | `PublicationEditor.tsx` | `PublicationModel.status = waiting` | ✅ | Backend supports `waiting`. |
| Per-version date/time in editor | `PublicationEditor.tsx` + `ProjectsContext.tsx` | `PostVariantModel.scheduledAt` + `PublicationModel.scheduledAt` | ✅ | `scheduledAt` now stored per variant and mapped back into UI versions. |
| Rubric/category assignment on publication | `PublicationEditor.tsx` + publication flows in `ProjectsContext.tsx` | `PublicationModel.rubricId` | ✅ | Added rubric selector in editor and persistence in create/update mutations. |
| Media attachments in publication editor | `PublicationEditor.tsx` | custom mutations `uploadVariantMedia` / `removeVariantMedia` + `PostVariantModel.mediaUrls` + `MediaFileModel` | ✅ | Upload, preview/list and delete work for persisted variants; for new unsaved variants upload is enabled after first save. |

## Key Gaps (Need Backend + Frontend work)

- No critical integration gaps left in current scope; next step is runtime hardening and e2e validation in deployed environment.

## Integration Backlog (Execution Checklist)

### Phase 1 (critical UX integrity)
- [x] Channel credentials persistence path (write flow) via custom mutation
- [x] Rubric selection and persistence for publication
- [x] True per-version schedule persistence in backend (`post_variants.scheduled_at`)

### Phase 2 (feature completeness)
- [x] Media upload API + GraphQL mutation + UI enablement
- [x] Media preview/list/delete in publication editor

### Phase 3 (hardening)
- [x] Better mutation error surfacing in UI (toast/error states instead of only `console.error`)
- [x] Add integration tests for auth + projects + publication CRUD + channel credentials + media
- [x] Add integration test for GraphQL error -> toast surfacing path

## Suggested Technical Steps

1. Channel credentials
- [x] Backend: implemented safe write path via `setAccountToken` custom mutation (without exposing `credentials` in account model GraphQL fields).
- [x] Frontend: mapped `Channel.token` to backend credentials write flow in `syncChannels`.
- [x] Done: existing channel token has explicit UX (stored-state indicator + replace/clear actions in channel settings dialog).

2. Rubric on publication
- [x] Frontend types: added `rubricId` to publication shape used by editor/context.
- [x] UI: added rubric selector in publication editor.
- [x] Backend mutations: now send real `rubricId` in create/update publication.
- [x] Done: selected rubric persists and reloads correctly.

3. Version-level scheduling
- [x] Implemented `scheduledAt` in `PostVariantModel` and core SQL schema.
- [x] Frontend now writes/reads each version date-time to/from variant-level `scheduledAt`.
- [x] Done: each version keeps its own date/time after refresh.

4. Media
- [x] Backend: implemented `uploadVariantMedia` / `removeVariantMedia` custom mutations with ownership checks, `MediaFileModel` linkage and `post_variants.media_urls` sync.
- [x] Frontend: enabled file picker, upload progress state, media list/preview and delete for active version in editor.
- [x] Done: media survives reload and is visible/editable in publication editor.

## Quick Summary

- Already connected: auth, project CRUD, rubric CRUD, publication CRUD (including rubric + per-version schedule + media), calendar views/filter.
- All planned integration items in this document are implemented for current scope.
- Runtime safeguards added in backend: token length limit, allowed media MIME validation, per-variant media item cap, and mutation rate limiting for token/media operations (env-configurable + bounded in-memory state pruning).
- Added operational smoke script: `npm run smoke:webapp-backend` for runtime GraphQL integration validation against a live backend.

## Validation Log (2026-02-24)

- `npm run smoke:webapp-backend`: `PASS` against live backend (`http://127.0.0.1:17280/graphql`).
- `npm --prefix webapp run test`: `PASS` (7/7 tests).
- `npm --prefix webapp run build`: `PASS` (known non-blocking warnings remained: browserslist data age hint, large chunk size warning).
- Playwright MCP browser check: blocked in current environment because Chrome runtime cannot be installed non-interactively (installer requests `sudo` for system dependencies).
