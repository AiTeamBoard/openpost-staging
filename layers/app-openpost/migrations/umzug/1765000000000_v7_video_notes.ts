import { DataTypes } from "sequelize";

/**
 * v7: video review. Recorded as `app-openpost:v7_video_notes` — never rename.
 * - video_notes: timecoded notes / inserts on a video variant (models/VideoNote.ts)
 * - variant_revisions.video: the agent's edit data of a video revision ({scenes, subtitles})
 * - media kind `audio` and the media metadata (probe, storyboard, waveform) need no DDL
 */
type QI = {
  createTable: (table: string, attrs: Record<string, unknown>) => Promise<unknown>;
  dropTable: (table: string) => Promise<unknown>;
  addColumn: (table: string, column: string, attrs: Record<string, unknown>) => Promise<unknown>;
  removeColumn: (table: string, column: string) => Promise<unknown>;
  addIndex: (table: string, fields: string[], options?: Record<string, unknown>) => Promise<unknown>;
};

export async function up({ context }: { context: QI }) {
  await context.createTable("video_notes", {
    id: { type: DataTypes.BIGINT, primaryKey: true, autoIncrement: true },
    variant_id: { type: DataTypes.BIGINT, allowNull: false, references: { model: "post_variants", key: "id" }, onDelete: "CASCADE" },
    revision_id: { type: DataTypes.BIGINT, allowNull: true },
    media_id: { type: DataTypes.BIGINT, allowNull: true },
    kind: { type: DataTypes.STRING(16), allowNull: false },
    start_sec: { type: DataTypes.DOUBLE, allowNull: false },
    end_sec: { type: DataTypes.DOUBLE, allowNull: true },
    text: { type: DataTypes.TEXT, allowNull: true },
    asset_media_id: { type: DataTypes.BIGINT, allowNull: true },
    props: { type: DataTypes.JSON, allowNull: false, defaultValue: {} },
    status: { type: DataTypes.STRING(16), allowNull: false, defaultValue: "open" },
    resolved_revision_id: { type: DataTypes.BIGINT, allowNull: true },
    new_start_sec: { type: DataTypes.DOUBLE, allowNull: true },
    new_end_sec: { type: DataTypes.DOUBLE, allowNull: true },
    thread: { type: DataTypes.JSON, allowNull: false, defaultValue: [] },
    author_type: { type: DataTypes.STRING(16), allowNull: false },
    author_user_id: { type: DataTypes.INTEGER, allowNull: true },
    author_worker_id: { type: DataTypes.BIGINT, allowNull: true },
    created_at: { type: DataTypes.DATE, allowNull: false },
    updated_at: { type: DataTypes.DATE, allowNull: false },
  });
  await context.addIndex("video_notes", ["variant_id", "status"]);
  await context.addColumn("variant_revisions", "video", { type: DataTypes.JSON, allowNull: true });
}

export async function down({ context }: { context: QI }) {
  await context.removeColumn("variant_revisions", "video");
  await context.dropTable("video_notes");
}
