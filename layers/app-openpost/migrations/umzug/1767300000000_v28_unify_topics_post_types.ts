import { DataTypes, QueryTypes, type QueryInterface } from "sequelize";

/**
 * Unifies «Темы» (`rubrics`) and «Типы постов» (`post_types`) into the single `rubrics` table.
 *
 * Additive & rollback-safe:
 * - Preserves original `post_types.id` UUIDs 1-to-1 when no rubric with the same name exists in the project.
 * - On a case-insensitive trimmed name collision within a project, merges fields into the existing rubric
 *   and remaps `content_plans.topic_id` and `chunks.bindings.topicIds`.
 * - Does NOT drop `post_types` or `content_plans.post_type_id` (deferred to `v29` after `openpost-app` updates).
 */

const PALETTE = [
  "#2563EB",
  "#0EA5E9",
  "#14B8A6",
  "#22C55E",
  "#EAB308",
  "#F97316",
  "#EF4444",
  "#EC4899",
  "#8B5CF6",
  "#64748B",
];

function parseJsonArray<T = unknown>(value: unknown): T[] {
  if (Array.isArray(value)) return value as T[];
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return { ...(value as Record<string, unknown>) };
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return {};
}

function uniqueStrings(values: unknown[]): string[] {
  return [...new Set(values.filter((v): v is string => typeof v === "string" && v.length > 0))];
}

function mergePrompts(existing: string | null, incoming: string | null): string | null {
  const a = existing?.trim() ?? "";
  const b = incoming?.trim() ?? "";
  if (!a) return b || null;
  if (!b) return a;
  if (a === b || a.includes(b)) return a;
  return `${a}\n\n${b}`;
}

function mergeVariantFormats(
  existingRaw: unknown,
  incomingRaw: unknown,
): Record<string, unknown> {
  const existing = parseJsonObject(existingRaw);
  const incoming = parseJsonObject(incomingRaw);
  const out: Record<string, unknown> = { ...existing };
  for (const [k, v] of Object.entries(incoming)) {
    if (!(k in out)) out[k] = v;
  }
  return out;
}

interface RubricRow {
  id: string;
  project_id: string;
  name: string;
  color: string | null;
  prompt: string | null;
  expected_output: string | null;
  formats: unknown;
  account_ids: unknown;
  variant_formats: unknown;
  is_default: boolean | number;
}

interface PostTypeRow {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  account_ids: unknown;
  variant_formats: unknown;
  is_default: boolean | number;
  created_at: string | Date;
  updated_at: string | Date;
}

export async function up({ context }: { context: QueryInterface }) {
  await context.addColumn("rubrics", "account_ids", { type: DataTypes.JSON, allowNull: false, defaultValue: [] });
  await context.addColumn("rubrics", "variant_formats", { type: DataTypes.JSON, allowNull: false, defaultValue: {} });
  await context.addColumn("rubrics", "is_default", { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });

  const tables = (await context.showAllTables()).map((t) =>
    typeof t === "string" ? t : String((t as { tableName?: string }).tableName ?? ""),
  );
  if (!tables.includes("post_types")) return;

  const seq = context.sequelize;
  await seq.transaction(async (transaction) => {
    const rubrics = await seq.query<RubricRow>(
      "SELECT id, project_id, name, color, prompt, expected_output, formats, account_ids, variant_formats, is_default FROM rubrics ORDER BY created_at ASC, id ASC",
      { type: QueryTypes.SELECT, transaction },
    );
    const postTypes = await seq.query<PostTypeRow>(
      "SELECT id, project_id, name, description, account_ids, variant_formats, is_default, created_at, updated_at FROM post_types ORDER BY created_at ASC, id ASC",
      { type: QueryTypes.SELECT, transaction },
    );

    const byProjectName = new Map<string, RubricRow>();
    const rubricCountByProject = new Map<string, number>();
    const defaultSetByProject = new Set<string>();
    for (const r of rubrics) {
      const proj = String(r.project_id);
      byProjectName.set(`${proj}:${r.name.trim().toLowerCase()}`, r);
      rubricCountByProject.set(proj, (rubricCountByProject.get(proj) ?? 0) + 1);
      if (Boolean(r.is_default)) defaultSetByProject.add(proj);
    }

    const idMap = new Map<string, string>();
    const postTypeById = new Map<string, PostTypeRow>();

    for (const pt of postTypes) {
      const ptId = String(pt.id);
      const proj = String(pt.project_id);
      postTypeById.set(ptId, pt);
      const key = `${proj}:${pt.name.trim().toLowerCase()}`;
      const existing = byProjectName.get(key);
      const ptAccounts = uniqueStrings(parseJsonArray(pt.account_ids));
      const wantsDefault = Boolean(pt.is_default);

      if (!existing) {
        const idx = rubricCountByProject.get(proj) ?? 0;
        const color = PALETTE[idx % PALETTE.length];
        rubricCountByProject.set(proj, idx + 1);
        const makeDefault = wantsDefault && !defaultSetByProject.has(proj);
        if (makeDefault) defaultSetByProject.add(proj);

        await seq.query(
          `INSERT INTO rubrics (id, project_id, name, color, prompt, expected_output, formats, account_ids, variant_formats, is_default, created_at, updated_at)
           VALUES (:id, :projectId, :name, :color, :prompt, NULL, :formats, :accountIds, :variantFormats, :isDefault, :createdAt, :updatedAt)`,
          {
            replacements: {
              id: ptId,
              projectId: proj,
              name: pt.name,
              color,
              prompt: pt.description?.trim() || null,
              formats: JSON.stringify([]),
              accountIds: JSON.stringify(ptAccounts),
              variantFormats: JSON.stringify(parseJsonObject(pt.variant_formats)),
              isDefault: makeDefault,
              createdAt: pt.created_at ?? new Date(),
              updatedAt: pt.updated_at ?? new Date(),
            },
            type: QueryTypes.INSERT,
            transaction,
          },
        );
        idMap.set(ptId, ptId);
        byProjectName.set(key, {
          id: ptId,
          project_id: proj,
          name: pt.name,
          color,
          prompt: pt.description?.trim() || null,
          expected_output: null,
          formats: [],
          account_ids: ptAccounts,
          variant_formats: parseJsonObject(pt.variant_formats),
          is_default: makeDefault,
        });
      } else {
        const mergedAccounts = uniqueStrings([...parseJsonArray(existing.account_ids), ...ptAccounts]);
        const mergedFormats = mergeVariantFormats(existing.variant_formats, pt.variant_formats);
        const mergedPrompt = mergePrompts(existing.prompt, pt.description);
        const makeDefault = Boolean(existing.is_default) || (wantsDefault && !defaultSetByProject.has(proj));
        if (makeDefault) defaultSetByProject.add(proj);

        await seq.query(
          `UPDATE rubrics
           SET prompt = :prompt, account_ids = :accountIds, variant_formats = :variantFormats, is_default = :isDefault
           WHERE id = :id`,
          {
            replacements: {
              id: existing.id,
              prompt: mergedPrompt,
              accountIds: JSON.stringify(mergedAccounts),
              variantFormats: JSON.stringify(mergedFormats),
              isDefault: makeDefault,
            },
            type: QueryTypes.UPDATE,
            transaction,
          },
        );
        existing.prompt = mergedPrompt;
        existing.account_ids = mergedAccounts;
        existing.variant_formats = mergedFormats;
        existing.is_default = makeDefault;
        idMap.set(ptId, String(existing.id));
      }
    }

    // Re-point content_plans.topic_id from post_type_id where missing.
    const plans = await seq.query<{
      id: string;
      topic_id: string | null;
      post_type_id: string | null;
      account_ids: unknown;
      excluded_account_ids: unknown;
    }>(
      "SELECT id, topic_id, post_type_id, account_ids, excluded_account_ids FROM content_plans WHERE post_type_id IS NOT NULL",
      { type: QueryTypes.SELECT, transaction },
    );

    for (const plan of plans) {
      const ptId = String(plan.post_type_id);
      const mapped = idMap.get(ptId) ?? ptId;
      if (!plan.topic_id) {
        await seq.query("UPDATE content_plans SET topic_id = :topicId WHERE id = :id", {
          replacements: { topicId: mapped, id: plan.id },
          type: QueryTypes.UPDATE,
          transaction,
        });
      } else if (String(plan.topic_id) !== mapped) {
        // Both topic_id and post_type_id were set to different entities: preserve topic_id and keep post_type accounts on the plan.
        const currentAccounts = uniqueStrings(parseJsonArray(plan.account_ids));
        if (currentAccounts.length === 0) {
          const pt = postTypeById.get(ptId);
          const excluded = new Set(uniqueStrings(parseJsonArray(plan.excluded_account_ids)));
          const fallback = uniqueStrings(parseJsonArray(pt?.account_ids)).filter((accId) => !excluded.has(accId));
          if (fallback.length) {
            await seq.query("UPDATE content_plans SET account_ids = :accountIds WHERE id = :id", {
              replacements: { accountIds: JSON.stringify(fallback), id: plan.id },
              type: QueryTypes.UPDATE,
              transaction,
            });
          }
        }
      }
    }

    // Merge chunks.bindings.postTypeIds into chunks.bindings.topicIds.
    const chunks = await seq.query<{ id: string; bindings: unknown }>("SELECT id, bindings FROM chunks", {
      type: QueryTypes.SELECT,
      transaction,
    });
    for (const chunk of chunks) {
      const bindings = parseJsonObject(chunk.bindings);
      const legacy = uniqueStrings(parseJsonArray(bindings.postTypeIds));
      if (!legacy.length) continue;
      const mergedTopics = uniqueStrings([
        ...parseJsonArray(bindings.topicIds),
        ...legacy.map((ptId) => idMap.get(ptId) ?? ptId),
      ]);
      const next = { ...bindings, topicIds: mergedTopics, postTypeIds: [] };
      await seq.query("UPDATE chunks SET bindings = :bindings WHERE id = :id", {
        replacements: { bindings: JSON.stringify(next), id: chunk.id },
        type: QueryTypes.UPDATE,
        transaction,
      });
    }
  });
}

export async function down({ context }: { context: QueryInterface }) {
  await context.removeColumn("rubrics", "is_default");
  await context.removeColumn("rubrics", "variant_formats");
  await context.removeColumn("rubrics", "account_ids");
}
