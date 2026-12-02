import { AutoIncrement, BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, Table } from "sequelize-typescript";
import type { ActorType, VideoNoteKind, VideoNoteStatus } from "./enums.js";
import { PostVariantModel } from "./PostVariant.js";

/** One message in a note's thread: the reviewer's request, the agent's answer, a reopen comment. */
export interface VideoNoteMessage {
  actorType: ActorType;
  userId: number | null;
  workerId: number | null;
  text: string;
  /** done / declined / reopened — set when the message changed the note's status. */
  status?: VideoNoteStatus | "reopened";
  /** Revision the message refers to (the agent's new revision on resolve). */
  revisionId?: number | null;
  at: string;
}

/**
 * A timecoded review note on a video variant: «what to change» at [start, end], or an insert the
 * human wants there (text / image / audio, with position and style in `props`). Notes belong to the
 * variant, not to a revision: an open note carries over to the next revision until the agent answers.
 */
@Table({ tableName: "video_notes", timestamps: true, underscored: true })
export class VideoNoteModel extends Model {
  @PrimaryKey
  @AutoIncrement
  @Column(DataType.BIGINT)
  declare id: number;

  @ForeignKey(() => PostVariantModel)
  @Column({ type: DataType.BIGINT, allowNull: false, field: "variant_id" })
  declare variantId: number;

  /** Publication of the variant (shared notes are looked up by it). */
  @Column({ type: DataType.BIGINT, allowNull: true, field: "publication_id" })
  declare publicationId: number | null;

  /**
   * The edit applies to every variant of the publication that uses the same video (mediaId), not
   * only to the one it was placed on — until the human marks it «только для этой площадки».
   */
  @Default(false)
  @Column({ type: DataType.BOOLEAN, allowNull: false })
  declare shared: boolean;

  /** The revision the human was looking at when they placed the note. */
  @Column({ type: DataType.BIGINT, allowNull: true, field: "revision_id" })
  declare revisionId: number | null;

  /** Which video of the revision (when it has several). */
  @Column({ type: DataType.BIGINT, allowNull: true, field: "media_id" })
  declare mediaId: number | null;

  @Column({ type: DataType.STRING(16), allowNull: false })
  declare kind: VideoNoteKind;

  @Column({ type: DataType.DOUBLE, allowNull: false, field: "start_sec" })
  declare startSec: number;

  /** null = a point in time. */
  @Column({ type: DataType.DOUBLE, allowNull: true, field: "end_sec" })
  declare endSec: number | null;

  /** The remark, or the text of a text insert. */
  @Column({ type: DataType.TEXT, allowNull: true })
  declare text: string | null;

  /** Image / audio file of the insert (media library). */
  @Column({ type: DataType.BIGINT, allowNull: true, field: "asset_media_id" })
  declare assetMediaId: number | null;

  /** Position and style: {x, y, w, fontSize, color, background, bold, fullFrame, volume, audioMode, duckDb}. */
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false })
  declare props: Record<string, unknown>;

  @Default("open")
  @Column({ type: DataType.STRING(16), allowNull: false })
  declare status: VideoNoteStatus;

  /** Revision in which the agent (or a human) closed the note. */
  @Column({ type: DataType.BIGINT, allowNull: true, field: "resolved_revision_id" })
  declare resolvedRevisionId: number | null;

  /** Where this moment is in the new revision when the edit shifted the timeline. */
  @Column({ type: DataType.DOUBLE, allowNull: true, field: "new_start_sec" })
  declare newStartSec: number | null;

  @Column({ type: DataType.DOUBLE, allowNull: true, field: "new_end_sec" })
  declare newEndSec: number | null;

  @Default([])
  @Column({ type: DataType.JSON, allowNull: false })
  declare thread: VideoNoteMessage[];

  @Column({ type: DataType.STRING(16), allowNull: false, field: "author_type" })
  declare authorType: ActorType;

  @Column({ type: DataType.INTEGER, allowNull: true, field: "author_user_id" })
  declare authorUserId: number | null;

  @Column({ type: DataType.BIGINT, allowNull: true, field: "author_worker_id" })
  declare authorWorkerId: number | null;

  @BelongsTo(() => PostVariantModel, { foreignKey: "variantId", as: "variant" })
  declare variant?: PostVariantModel;

  declare createdAt: Date;
  declare updatedAt: Date;
}
