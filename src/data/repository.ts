/**
 * 仓储接口：业务层只认它，不认 IndexedDB。
 *
 * 为什么用"整库快照"而不是逐行 diff：
 * - 本项目数据量级（万级卡片以内）一次全量写入 < 10ms，换来的是**永远不可能写出一半的状态**：
 *   视图挂载了但卡片主库没改、绑定建了但表格块没保存，这些情况结构上不可能发生；
 * - 以后换 SQLite（Capacitor / 原生）时只换实现，界面与领域层不动。
 *
 * 代价（记在这里，不装看不见）：每次编辑重写全库。到 1 万张卡时再切增量写，
 * 接口里的 put* 方法已经预留好迁移路径。
 *
 * v5（schema v5）沿用 v4 的六仓库结构（libraries / views / viewItems / cards / bindings / meta），viewItems 增加 section 多态、views 增加 config；
 * 物理库版本升到 2（老库的 maps / hubs / refs 先保留，由装载层读出后迁移，写回时清空）。
 */

import type { CrystalDb } from '@/domain/types';

export type RepositoryKind = 'tauri-fs' | 'indexeddb' | 'memory';

export interface CrystalRepository {
  readonly kind: RepositoryKind;
  init(): Promise<void>;
  /**
   * 返回磁盘上的原始快照（可能是 v1–v3 的旧结构，交给 `domain/migrate.normalizeDb` 收敛）。
   * 没有任何已初始化数据（真正首启）时返回 null。
   */
  loadAll(): Promise<unknown | null>;
  replaceAll(db: CrystalDb): Promise<void>;
  /** 可选：立刻刷盘延迟队列中的附属同步（如 Vault Markdown 增量镜像） */
  flush?(): Promise<void>;
  clear(): Promise<void>;
}

/** IndexedDB 名与版本（v3 新增旁路 assets / annotations 仓库，v4 新增 pdfTexts 文本索引缓存）。 */
export const DB_NAME = 'crystal-pkm';
export const DB_VERSION = 4;

/** v4 的核心快照对象仓库（每次自动保存原子覆写）。 */
export const STORE_NAMES = ['meta', 'libraries', 'views', 'viewItems', 'cards', 'bindings'] as const;
export type StoreName = (typeof STORE_NAMES)[number];

/** v3.3+ 旁路大文件、墨迹与 PDF 文本索引仓库：脱离 replaceAll，独立增量读写。 */
export const SIDECAR_STORE_NAMES = ['assets', 'annotations', 'pdfTexts'] as const;
export type SidecarStoreName = (typeof SIDECAR_STORE_NAMES)[number];

/**
 * v1–v3 的旧仓库（maps / hubs / refs）。
 * 物理库升级时**不删**，让装载层能读到旧数据做 v3 → v4 迁移；写回 v4 快照时在同一个事务里清空。
 */
export const LEGACY_STORE_NAMES = ['maps', 'hubs', 'refs'] as const;
export type LegacyStoreName = (typeof LEGACY_STORE_NAMES)[number];

/** v3 及更早的磁盘快照形状（只在装载迁移里用，不参与 UI）。 */
export interface LegacySnapshot {
  schemaVersion?: number;
  maps?: unknown[];
  hubs?: unknown[];
  cards?: unknown[];
  refs?: unknown[];
  bindings?: unknown[];
  prefs?: unknown;
  [key: string]: unknown;
}