/**
 * 编辑导图分支名称弹层（同时承担"删除这个分支"的二次确认）。
 *
 * 删除做二次确认而不是 `window.confirm`：
 * - window.confirm 会打断手势、样式不可控，手机上和整个应用的弹层语言也不一致；
 * - 契约也明确禁止 confirm / alert。
 * 删除按钮第一次点只换成"再点一次确认删除"，第二次才真正执行；关掉弹层即视为放弃。
 *
 * 根分支不给删除入口：整张导图的生命周期归主库 / 视图管理，
 * 这里删根只会让导图失去唯一的根节点（违反不变量），用户却以为"导图没了"。
 */

import { useMemo, useState } from 'react';
import { useApp } from '@/app/store';
import { Sheet } from '@/components/Sheet';
import { Button, Input } from '@/components/ui';
import { selectViewNode, selectViewNodePath } from '@/domain/selectors';
import type { ViewNodeItem } from '@/domain/types';

export function RenameNodeSheet() {
  const { state } = useApp();
  const itemId = state.ui.renamingItemId;
  const node = itemId ? selectViewNode(state.db, itemId) : undefined;

  // 节点被删 / id 失效时不渲染；key 保证换一个节点时输入框重新初始化
  if (!node) return null;
  return <RenameNodePanel key={node.id} node={node} />;
}

function RenameNodePanel({ node }: { node: ViewNodeItem }) {
  const { state, actions } = useApp();
  const [draft, setDraft] = useState(node.title);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const isRoot = node.parentItemId === null;

  // 面包屑：重命名时最怕改错层级，先把路径摆出来（不含自身）
  const path = useMemo(
    () =>
      selectViewNodePath(state.db, node.id)
        .slice(0, -1)
        .map((item) => item.title),
    [state.db, node.id],
  );

  const save = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    actions.renameViewNode(node.id, trimmed);
  };

  const handleDelete = () => {
    if (!confirmingDelete) {
      setConfirmingDelete(true);
      return;
    }
    actions.deleteViewNode(node.id);
  };

  return (
    <Sheet
      open
      onClose={actions.closeRenameItem}
      size="sm"
      title="编辑导图分支名称"
      subtitle={isRoot ? '根分支' : path.length > 0 ? path.join(' › ') : undefined}
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={actions.closeRenameItem}>
            取消
          </Button>
          <Button variant="accent" size="sm" onClick={save} disabled={!draft.trim()}>
            保存
          </Button>
        </div>
      }
    >
      <div className="space-y-3 px-5 py-4">
        <Input
          autoFocus
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            // isComposing：中文输入法回车是在确认候选词，不该直接保存
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              save();
            }
          }}
          aria-label="分支名称"
          className="h-9"
        />

        {!isRoot ? (
          <div className="rounded-xl border border-rose-100 bg-rose-50/70 p-3">
            <p className="text-caption font-semibold text-rose-600">危险操作</p>
            <Button
              variant="danger"
              size="sm"
              block
              className="mt-2 h-9"
              onClick={handleDelete}
              aria-label={confirmingDelete ? '再点一次确认删除分支' : '删除这个分支'}
            >
              {confirmingDelete ? '再点一次确认删除' : '删除这个分支'}
            </Button>
            <p className="mt-2 text-micro text-ink-400">
              删除分支不会删除卡片，子分支会提升到上一级。
            </p>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}