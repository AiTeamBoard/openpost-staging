import { DataTypes } from "sequelize";

/**
 * v8: video edits shared between platforms. Recorded as `app-openpost:v8_video_notes_shared` — never rename.
 * - video_notes.publication_id: the publication of the note's variant (backfilled)
 * - video_notes.shared: the edit applies to every variant of the publication with the same video
 *   (new edits default to true in the service; edits made before v8 stay per-variant)
 */
type QI = {
  sequelize: { query(sql: string): Promise<unknown> };
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
  removeIndex: (table: string, fields: string[]) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  await context.addColumn("video_notes", "publication_id", { type: DataTypes.BIGINT, allowNull: true });
  await context.addColumn("video_notes", "shared", { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false });
  await context.sequelize.query(
    "UPDATE video_notes SET publication_id = (SELECT post_variants.publication_id FROM post_variants WHERE post_variants.id = video_notes.variant_id)",
  );
  await context.addIndex("video_notes", ["publication_id", "shared"]);
}

export async function down({ context }: { context: QI }) {
  await context.removeIndex("video_notes", ["publication_id", "shared"]);
  await context.removeColumn("video_notes", "shared");
  await context.removeColumn("video_notes", "publication_id");
}
