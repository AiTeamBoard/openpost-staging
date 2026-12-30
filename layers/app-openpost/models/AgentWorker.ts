import { newId } from "./ids.js";
import { Column, DataType, Default, Model, PrimaryKey, Table } from "sequelize-typescript";
import type { WorkerStatus } from "./enums.js";

/**
 * An external agent's identity. The key (`opw_…`) is shown once; only its sha256 and a short
 * prefix are stored. Never expose `keyHash` through GraphQL or MCP.
 */
@Table({ tableName: "agent_workers", timestamps: true, underscored: true })
export class AgentWorkerModel extends Model {
  @PrimaryKey
  @Default(newId)
  @Column(DataType.UUID)
  declare id: string;

  /** UserAP.id that issued the key. */
  @Column({ type: DataType.INTEGER, allowNull: true, field: "owner_id" })
  declare ownerId: number | null;

  @Column({ type: DataType.STRING(255), allowNull: false })
  declare name: string;

  /** First chars of the key, for display (`opw_abcd…`). */
  @Column({ type: DataType.STRING(32), allowNull: false, field: "key_prefix" })
  declare keyPrefix: string;

  @Column({ type: DataType.STRING(128), allowNull: false, unique: true, field: "key_hash" })
  declare keyHash: string;

  @Default("active")
  @Column({ type: DataType.STRING(16), allowNull: false })
  declare status: WorkerStatus;

  /** Empty = all projects of the owner. */
  @Default([])
  @Column({ type: DataType.JSON, allowNull: false, field: "allowed_project_ids" })
  declare allowedProjectIds: string[];

  /** What the runner (project/folder holding the task loop) told about itself: { name, host, version, defaultExec, reportedAt }. */
  @Column({ type: DataType.JSON, allowNull: true })
  declare runner: Record<string, unknown> | null;

  /** Harnesses it can run: [{ harness, models[], efforts[] }]; null/empty = unknown. */
  @Column({ type: DataType.JSON, allowNull: true })
  declare capabilities: unknown[] | null;

  /**
   * null = a full key. "consult" = a conversation runner: reads the project and answers ChatGPT's conversations
   * (openpost.consult.next / reply), nothing else (mcp/scopes.ts).
   */
  @Column({ type: DataType.STRING(16), allowNull: true })
  declare scope: string | null;

  /**
   * «Действует от моего имени»: this agent gives review verdicts and answers as its owner and may open the web
   * signed in as them (mcp/tools/owner.ts). Only the owner sets it, in the UI or on the ChatGPT consent screen —
   * never over MCP.
   */
  @Default(false)
  @Column({ type: DataType.BOOLEAN, allowNull: false, field: "acts_for_owner" })
  declare actsForOwner: boolean;

  @Column({ type: DataType.DATE, allowNull: true, field: "last_seen_at" })
  declare lastSeenAt: Date | null;

  declare createdAt: Date;
  declare updatedAt: Date;
}
