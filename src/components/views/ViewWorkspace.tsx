/**
 * 视图工作区分发器：读 `view.currentView`，按 `viewType` 挂载三种画布之一。
 *
 * 布局取舍：
 * - 这一层刻意不画标题栏、不做内边距：视图标题 / 返回 / 切换由 TopHeader 负责，
 *   三个画布自己占满内容区，避免"标题栏套标题栏"；
 * - `currentView` 为 null 时返回 `null`，不渲染占位（App 只会在进入画布时挂载它，
 *   该库的视图文件列表由 LibraryHome 负责）；
 * - 只做分发、不碰数据：每种画布自己去 `useApp()` 取 state / actions，
 *   这样切换视图时 React 会按组件类型重建画布状态（相机 / 拖拽 / 连线模式）。
 *
 * 入场动效（v2.1）：
 * - 切视图（含 `viewType` / id 变化）时给内容一层 210ms 的淡入 + 5px 上移；
 * - **不用 key 重挂**：key 会连画布一起重建，白板 / 导图的相机与拖拽状态就没了。
 *   这里保持同一层 DOM，只把 `.animate-view-in` 摘掉 → 强制回流 → 挂回，
 *   让 CSS animation 在同一元素上重播，画布子树不被卸载；
 * - 用 useLayoutEffect 而不是 useEffect：重播发生在浏览器绘制之前，
 *   不会出现"画布先整块亮一下、再淡入"的一帧闪烁；
 * - 动画只是 transform / opacity，不挡指针，也不动层级。
 */

import { Suspense, lazy, useLayoutEffect, useRef } from 'react';
import { useApp } from '@/app/store';
import type { WorkspaceView } from '@/domain/types';

/** 重型空间画布与拼装导出视图按需懒加载，显著压缩首屏 JS 体积。 */
const AssembleView = lazy(() => import('./AssembleView').then((mod) => ({ default: mod.AssembleView })));
const BoardView = lazy(() => import('./BoardView').then((mod) => ({ default: mod.BoardView })));
const KanbanView = lazy(() => import('./KanbanView').then((mod) => ({ default: mod.KanbanView })));
const MindMapView = lazy(() => import('./MindMapView').then((mod) => ({ default: mod.MindMapView })));
const PdfView = lazy(() => import('./PdfView').then((mod) => ({ default: mod.PdfView })));

function CanvasFallback({ label }: { label: string }) {
  return (
    <div className="grid flex-1 place-items-center bg-paper-deep/65 text-body text-ink-400">
      {label}
    </div>
  );
}

/** 只做分发，避免把画布组件包一层会改变 flex 布局的容器 */
function renderCanvas(folder: WorkspaceView) {
  switch (folder.viewType) {
    case 'mindmap':
      return (
        <Suspense fallback={<CanvasFallback label="正在准备思维导图…" />}>
          <MindMapView activeView={folder} />
        </Suspense>
      );
    case 'board':
      return (
        <Suspense fallback={<CanvasFallback label="正在准备自由白板…" />}>
          <BoardView activeView={folder} />
        </Suspense>
      );
    case 'kanban':
      return (
        <Suspense fallback={<CanvasFallback label="正在准备看板视图…" />}>
          <KanbanView activeView={folder} />
        </Suspense>
      );
    case 'pdf':
      return (
        <Suspense fallback={<CanvasFallback label="正在准备 PDF 阅读视图…" />}>
          <PdfView activeView={folder} />
        </Suspense>
      );
    default:
      return null;
  }
}

export function ViewWorkspace() {
  const { state, view } = useApp();
  const folder = view.currentView;
  const displayMode = state.ui.viewDisplayMode;
  const hostRef = useRef<HTMLDivElement | null>(null);

  // 入场重播键：视图类型 + id + 显示模式。只用来判断"要不要重播动画"，绝不作为 DOM key。
  const motionKey = folder ? `${folder.viewType}:${folder.id}:${displayMode}` : '';

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !motionKey) return;
    host.classList.remove('animate-view-in');
    // 强制回流：同一帧里 add 回类时浏览器才会认为动画是新的
    void host.offsetWidth;
    host.classList.add('animate-view-in');
  }, [motionKey]);

  if (!folder) return null;

  return (
    <div
      ref={hostRef}
      data-view-host="true"
      className="flex min-h-0 min-w-0 flex-1 flex-col animate-view-in"
    >
      {displayMode === 'assemble' ? (
        <Suspense fallback={<CanvasFallback label="正在准备拼装成文视图…" />}>
          <AssembleView activeView={folder} />
        </Suspense>
      ) : (
        renderCanvas(folder)
      )}
    </div>
  );
}