/**
 * 新建视图弹层：在当前主库里长出新的整理或阅读维度。
 *
 * 四种形态（v3.3 新增 PDF 阅读空间）：
 * - 自由白板：空间聚类 + 连线 + 自由墨迹，适合发散对照；
 * - 思维导图：树状体系拆解，适合把一个大主题拆成层级；
 * - 多列看板：列 = 阶段，适合推进流程；
 * - PDF 阅读：导入本地 PDF（存旁路大文件仓），页上手写批注 + 框选/手写沉淀为卡片。
 *
 * 打开时清空标题与选中文件：避免上一次输入残留。
 */

import { useEffect, useRef, useState } from 'react';
import { useApp } from '@/app/store';
import { Sheet } from '@/components/Sheet';
import { Icon, type IconName } from '@/components/Icon';
import { Button, Input, cn } from '@/components/ui';
import { formatBytes, importPdfFileToAsset, stripPdfExtension } from '@/lib/pdf';
import { selectLibraryFolderTree } from '@/domain/selectors';
import type { ViewType } from '@/domain/types';

interface ViewTypeOption {
  type: ViewType;
  icon: IconName;
  title: string;
  description: string;
}

const VIEW_TYPE_OPTIONS: ViewTypeOption[] = [
  { type: 'board', icon: 'board', title: '自由白板', description: '空间聚类连线与手写' },
  { type: 'mindmap', icon: 'mindmap', title: '思维导图', description: '树状体系拆解' },
  { type: 'kanban', icon: 'kanban', title: '多列看板', description: '推进与横向对照' },
  { type: 'pdf', icon: 'pdf', title: 'PDF 阅读', description: '批注与摘录成卡' },
];

export function NewViewSheet() {
  const { state, actions, view } = useApp();
  const open = state.ui.newViewOpen;
  const [title, setTitle] = useState('');
  const [viewType, setViewType] = useState<ViewType>('board');
  const [folderId, setFolderId] = useState<string>('');
  const [pdfFile, setPdfFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const library = view.currentVault;
  const folderTree = selectLibraryFolderTree(state.db, library.id);

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setViewType(state.ui.newViewDefaultType ?? 'board');
    setFolderId(state.ui.newViewDefaultFolderId ?? '');
    setPdfFile(null);
    setBusy(false);
    setDragOver(false);
  }, [open, state.ui.newViewDefaultType, state.ui.newViewDefaultFolderId]);

  const pickPdfFile = (picked: File | null) => {
    setPdfFile(picked);
    if (picked && !title.trim()) {
      setTitle(stripPdfExtension(picked.name));
    }
  };

  const canSubmit = viewType === 'pdf' ? Boolean(pdfFile && title.trim() && !busy) : Boolean(title.trim() && !busy);

  const submit = async () => {
    const trimmed = title.trim();
    if (!trimmed || busy) return;
    if (viewType === 'pdf') {
      if (!pdfFile) return;
      setBusy(true);
      try {
        const { pdf } = await importPdfFileToAsset(pdfFile);
        actions.createView(trimmed, 'pdf', pdf, library.id, folderId || null);
      } catch (err) {
        actions.reportError(err instanceof Error ? err.message : '导入 PDF 失败');
      } finally {
        setBusy(false);
      }
      return;
    }
    actions.createView(trimmed, viewType, undefined, library.id, folderId || null);
  };

  return (
    <Sheet
      open={open}
      onClose={actions.closeNewViewSheet}
      size="md"
      title={`在「${library.title}」新建视图`}
      subtitle="同一批卡片可按不同维度投影为白板、导图、看板，或导入 PDF 边读边摘录"
      footer={
        <div className="flex items-center justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={actions.closeNewViewSheet}>
            取消
          </Button>
          <Button variant="solid" size="sm" onClick={() => void submit()} disabled={!canSubmit}>
            {busy ? '正在解析 PDF…' : viewType === 'pdf' ? '导入并打开 PDF' : '创建并进入视图'}
          </Button>
        </div>
      }
    >
      <div className="space-y-3 px-5 py-4">
        <div role="radiogroup" aria-label="视图类型" className="grid grid-cols-2 gap-2">
          {VIEW_TYPE_OPTIONS.map((option) => {
            const selected = option.type === viewType;
            return (
              <button
                key={option.type}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => setViewType(option.type)}
                aria-label={`${option.title}：${option.description}`}
                className={cn(
                  'press min-h-[72px] rounded-xl border p-2.5 text-left transition-colors',
                  selected
                    ? 'border-accent-500 bg-accent-50 text-accent-700'
                    : 'border-line bg-paper-deep/70 text-ink-700 hover:bg-paper-deep',
                )}
              >
                <Icon
                  name={option.icon}
                  className={cn('mb-1 h-4 w-4', selected ? 'text-accent-600' : 'text-ink-400')}
                />
                <span className="block text-caption font-bold">{option.title}</span>
                <span className="mt-0.5 block text-micro text-ink-400">{option.description}</span>
              </button>
            );
          })}
        </div>

        {viewType === 'pdf' ? (
          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              className="hidden"
              onChange={(event) => pickPdfFile(event.target.files?.[0] ?? null)}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(event) => {
                event.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragOver(false);
                const dropped = event.dataTransfer.files?.[0] ?? null;
                if (dropped) pickPdfFile(dropped);
              }}
              className={cn(
                'press flex w-full items-center gap-3 rounded-xl border border-dashed px-3.5 py-3 text-left transition-colors',
                dragOver
                  ? 'border-accent-500 bg-accent-50/70 text-ink-900'
                  : pdfFile
                    ? 'border-rose-300 bg-rose-50/60 text-ink-800'
                    : 'border-line-strong bg-paper-deep/60 text-ink-500 hover:border-accent-400 hover:bg-accent-50/40',
              )}
            >
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-rose-50 text-rose-600">
                <Icon name="pdf" className="h-4.5 w-4.5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body font-medium text-ink-800">
                  {pdfFile ? pdfFile.name : '点击或拖拽本地 PDF 文件到此处'}
                </span>
                <span className="block truncate text-micro text-ink-400">
                  {pdfFile
                    ? `${formatBytes(pdfFile.size)} · 点击可重新选择`
                    : '最高支持 120MB，存于本机旁路仓库，不拖慢笔记保存'}
                </span>
              </span>
            </button>
          </div>
        ) : null}

        <Input
          autoFocus={viewType !== 'pdf'}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            // isComposing：中文输入法回车是在确认候选词，不该直接创建
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }}
          placeholder={
            viewType === 'pdf'
              ? '输入阅读视图名称（选择文件后自动填充）'
              : '输入视图名称，如：架构对比白板'
          }
          aria-label="视图名称"
          className="h-10 text-body-lg"
        />

        {folderTree.length > 0 ? (
          <div className="flex items-center gap-2">
            <label htmlFor="new-view-folder-select" className="shrink-0 text-caption font-medium text-ink-500">
              放入文件夹
            </label>
            <select
              id="new-view-folder-select"
              value={folderId}
              onChange={(event) => setFolderId(event.target.value)}
              className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-paper px-2.5 text-caption text-ink-800 outline-none focus:border-accent-400"
            >
              <option value="">{library.icon} 主库根目录</option>
              {folderTree.map((node) => (
                <option key={node.id} value={node.id}>
                  {'　'.repeat(node.depth)}{node.depth > 0 ? '└ ' : ''}{node.title}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <p className="text-micro text-ink-400">
          {viewType === 'mindmap'
            ? '导图会自动生成一个以主库名命名的根分支，卡片挂在分支上。'
            : viewType === 'kanban'
              ? '看板默认三列：待梳理 / 推进中 / 已沉淀，列可以随时增删。'
              : viewType === 'pdf'
                ? 'PDF 原件与页上零碎涂鸦存在独立旁路仓；框选摘录和手写便签卡会沉淀到当前主库，可跨视图复用。'
                : '白板里的卡片可以自由拖动位置、连线，并支持自由手写墨迹层。'}
        </p>
      </div>
    </Sheet>
  );
}