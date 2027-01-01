/**
 * 共享领域命令切片宿主契约（CommandHost）。
 *
 * 屏蔽 Desktop 与 Mobile UI 壳层差异：命令切片只依赖 `getDb / commit / patchPrefs / Toast`
 * 及少量可选 UI 生命周期回调，实现双端 + MCP 100% 共享业务编排。
 */

import type { CrystalDb, Prefs } from '@lumir/core/domain/types';
import type { CommitOptions } from '../kernel';

export interface DomainCommandHost {
  getDb(): CrystalDb;
  commit(nextDb: CrystalDb, pushHistory?: boolean, options?: CommitOptions): void;
  patchPrefs(patch: Partial<Prefs>): void;
  issueToast(message: string, undoable?: boolean): void;
  errorToast(message: string): void;
  /** 可选 UI 钩子：清空多选态（成组分区、批量移出视图时触发） */
  clearSelection?(): void;
  /** 可选 UI 钩子：关闭白板连线文字编辑浮层 */
  onEdgeEditDismissed?(): void;
  /** 可选 UI 钩子：清空画布当前激活白板项 */
  onBoardItemsUnmounted?(): void;
  /** 可选 UI 钩子：导图节点新建时打开重命名弹窗 */
  onRequestRenameItem?(itemId: string): void;
  /** 可选 UI 钩子：导图节点改名/删除后关闭重命名弹窗 */
  onDismissRenameItem?(): void;
}
