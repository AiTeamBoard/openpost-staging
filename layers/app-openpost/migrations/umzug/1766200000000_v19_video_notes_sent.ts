import { DataTypes } from "sequelize";

/**
 * v19: video_notes.sent_at — when the human handed the edit to the agent («Отправить правки»).
 * An open edit without it is still a draft: it is counted and sent from the variant card and from the
 * task list. Recorded as `app-openpost:v19_video_notes_sent` — never rename.
 * Backfill: edits the agent already answered, and open edits of variants already sent back for rework,
 * count as sent (at their last update).
 */
type QI = {
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
  sequelize: { query: (sql: string) => Promise<unknown> };
};

export async function up({ context }: { context: QI }) {
  await context.addColumn("video_notes", "sent_at", { type: DataTypes.DATE, allowNull: true });
  await context.sequelize.query(
    "UPDATE video_notes SET sent_at = updated_at WHERE status <> 'open' OR variant_id IN (SELECT id FROM post_variants WHERE status = 'changes_requested')",
  );
}

export async function down({ context }: { context: QI }) {
  await context.removeColumn("video_notes", "sent_at");
}
