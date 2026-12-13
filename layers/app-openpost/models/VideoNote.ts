import { newId } from "./ids.js";
import { BelongsTo, Column, DataType, Default, ForeignKey, Model, PrimaryKey, Table } from "sequelize-typescript";
import type { ActorType, VideoNoteKind, VideoNoteStatus } from "./enums.js";
import { PostVariantModel } from "./PostVariant.js";

/** One message in a note's thread: the reviewer's request, the agent's answer, a reopen comment. */
export interface VideoNoteMessage {
  actorType: ActorType;
  userId: number | null;
  workerId: string | null;
  text: string;
  /** done / declined / reopened — set when the message changed the note's status. */
  status?: VideoNoteStatus | "reopened";
  /** Revision the message refers to (the agent's new revision on resolve). */
  revisionId?: string | null;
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
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  @ForeignKey(() => PostVariantModel)
  @Column({ type: DataType.UUID, allowNull: false, field: "variant_id" })
  declare variantId: string;

  /** Publication of the variant (shared notes are looked up by it). */
  @Column({ type: DataType.UUID, allowNull: true, field: "publication_id" })
  declare publicationId: string | null;

  /**
   * The edit applies to every variant of the publication that uses the same video (mediaId), not
   * only to the one it was placed on — until the human marks it «только для этой площадки».
   */
  @Default(false)
  @Column({ type: DataType.BOOLEAN, allowNull: false })
  declare shared: boolean;

  /** The revision the human was looking at when they placed the note. */
  @Column({ type: DataType.UUID, allowNull: true, field: "revision_id" })
  declare revisionId: string | null;

  /** Which video of the revision (when it has several). */
  @Column({ type: DataType.UUID, allowNull: true, field: "media_id" })
  declare mediaId: string | null;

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
  @Column({ type: DataType.UUID, allowNull: true, field: "asset_media_id" })
  declare assetMediaId: string | null;

  /** Position and style: {x, y, w, fontSize, color, background, bold, fullFrame, volume, audioMode, duckDb}. */
  @Default({})
  @Column({ type: DataType.JSON, allowNull: false })
  declare props: Record<string, unknown>;

  @Default("open")
  @Column({ type: DataType.STRING(16), allowNull: false })
  declare status: VideoNoteStatus;

  /** When the human sent the edit to the agent («Отправить правки»); null = still a draft. */
  @Column({ type: DataType.DATE, allowNull: true, field: "sent_at" })
  declare sentAt: Date | null;

  /** Revision in which the agent (or a human) closed the note. */
  @Column({ type: DataType.UUID, allowNull: true, field: "resolved_revision_id" })
  declare resolvedRevisionId: string | null;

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

  @Column({ type: DataType.UUID, allowNull: true, field: "author_worker_id" })
  declare authorWorkerId: string | null;

  @BelongsTo(() => PostVariantModel, { foreignKey: "variantId", as: "variant" })
  declare variant?: PostVariantModel;

  declare createdAt: Date;
  declare updatedAt: Date;
}
