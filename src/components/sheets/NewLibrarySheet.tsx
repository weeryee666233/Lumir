/**
 * 新建主库弹层。
 *
 * 为什么把「带入已选卡片」做成一句话提示而不是勾选框：
 * 这个意图在打开弹层前已经通过入口决定了（从框选工具条进来是"带卡新建"，从选库抽屉进来是"空白新建"），
 * 弹层里再给一次勾选容易让人反复确认，提示当前会发生什么就够。
 *
 * 打开时清空标题：避免上一次输入了一半的名字残留，误建出同名主库。
 */

import { useEffect, useState } from 'react';
import { useApp } from '@/app/store';
import { Sheet } from '@/components/Sheet';
import { Button, Input } from '@/components/ui';

export function NewLibrarySheet() {
  const { state, actions } = useApp();
  const open = state.ui.newLibraryOpen;
  const [title, setTitle] = useState('');

  const moveSelected = state.ui.newLibraryMoveSelected;
  const selectedCount = state.ui.selectedCardIds.length;

  useEffect(() => {
    if (open) setTitle('');
  }, [open]);

  const submit = () => {
    const trimmed = title.trim();
    if (!trimmed) return;
    actions.createLibrary(trimmed, moveSelected);
  };

  return (
    <Sheet
      open={open}
      onClose={actions.closeNewLibrarySheet}
      size="sm"
      title="新建主库"
      subtitle="主库是卡片的家；每张卡片只归属一个主库"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={actions.closeNewLibrarySheet}>
            取消
          </Button>
          <Button variant="accent" size="sm" onClick={submit} disabled={!title.trim()}>
            创建主库
          </Button>
        </div>
      }
    >
      <div className="space-y-3 px-5 py-4">
        <Input
          autoFocus
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            // isComposing：中文输入法回车是在确认候选词，不该直接创建
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
          placeholder="输入主库名称，如：2026 个人副业规划"
          aria-label="主库名称"
          className="h-9"
        />
        {moveSelected && selectedCount > 0 ? (
          <p className="text-caption font-medium text-accent-600">
            将把已选中的 {selectedCount} 张卡片归入此新主库
          </p>
        ) : null}
        <p className="text-micro text-ink-400">
          建好后自带「整理白板」「知识导图」两个视图，可继续按需增加看板。
        </p>
      </div>
    </Sheet>
  );
}