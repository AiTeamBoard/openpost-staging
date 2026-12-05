/**
 * Links sent before ids became uuids (and before the paths named their models) → the current address:
 * `/p/1/publications/12?variant=4` → `/project/<uuid>/publication/<uuid>?variant=<uuid>`.
 * The numbers are looked up in `legacy_ids` (migration v18). One that is unknown stays as it is.
 */
export type LegacyLookup = (entity: string, oldId: number) => Promise<string | null>;

/** `<model>` segment of a path → its table. */
const PATH_MODELS: Record<string, string> = {
  project: "projects",
  publication: "publications",
  account: "accounts",
  variant: "post_variants",
  revision: "variant_revisions",
  note: "video_notes",
  topic: "rubrics",
  chunk: "chunks",
  "media-file": "media_files",
  "content-plan": "content_plans",
  task: "agent_tasks",
};

/** Query params that hold ids: filters and former `?variant=`-style links. */
const QUERY_MODELS: Record<string, string> = {
  variant: "post_variants",
  revision: "variant_revisions",
  base: "variant_revisions",
  note: "video_notes",
  account: "accounts",
  accountIds: "accounts",
  topic: "rubrics",
  topicId: "rubrics",
  postTypeId: "post_types",
  worker: "agent_workers",
  image: "media_files",
  chunk: "chunks",
  plan: "content_plans",
};

/** Former `?key=<id>` of a screen → the model it is named by in the path now. */
const FORMER_PARAMS: Record<string, [key: string, model: string]> = {
  accounts: ["account", "account"],
  topics: ["topic", "topic"],
  chunks: ["chunk", "chunk"],
  media: ["media", "media-file"],
  published: ["shot", "variant"],
  plans: ["plan", "content-plan"],
};

/** `/p/1/publications/12` → `/project/1/publication/12`, `/p/1/topics?topic=3` → `/project/1/topics/topic/3`. */
export function currentPath(url: string): string {
  const parsed = new URL(url, "http://local");
  let path = parsed.pathname
    .replace(/^\/p\//, "/project/")
    .replace(/^(\/project\/[^/]+)\/publications\//, "$1/publication/")
    .replace(/^(\/project\/[^/]+)\/tasks\/(?!new\b)/, "$1/task/");
  const [key, model] = FORMER_PARAMS[/^\/project\/[^/]+\/([^/]+)$/.exec(path)?.[1] ?? ""] ?? [];
  const id = key ? parsed.searchParams.get(key) : null;
  if (id && id !== "new") {
    path += `/${model}/${id}`;
    parsed.searchParams.delete(key);
  }
  return `${path}${parsed.search}`;
}

const NUMBER = /^[1-9]\d{0,14}$/;

/** The address the visitor should be at; the same string when nothing about it is old. */
export async function translateLink(url: string, lookup: LegacyLookup): Promise<string> {
  const shaped = url.startsWith("/p/") ? currentPath(url) : url;
  const parsed = new URL(shaped, "http://local");
  const swap = async (table: string, value: string) => (NUMBER.test(value) ? ((await lookup(table, Number(value))) ?? value) : value);

  let changed = shaped !== url;
  const parts = parsed.pathname.split("/");
  // File addresses (`/media/<id>`) are redirected by the media routes; here `media` is a screen's name.
  if (parts[1] === "project") {
    for (let i = 1; i + 1 < parts.length; i += 1) {
      const table = PATH_MODELS[parts[i]];
      if (!table) continue;
      const next = await swap(table, parts[i + 1]);
      if (next !== parts[i + 1]) {
        parts[i + 1] = next;
        changed = true;
      }
    }
  }
  if (parts[1] === "project") {
    for (const [key, table] of Object.entries(QUERY_MODELS)) {
      const value = parsed.searchParams.get(key);
      if (!value) continue;
      const next = (await Promise.all(value.split(",").map((v) => swap(table, v)))).join(",");
      if (next !== value) {
        parsed.searchParams.set(key, next);
        changed = true;
      }
    }
  }
  return changed ? `${parts.join("/")}${parsed.search}` : url;
}
