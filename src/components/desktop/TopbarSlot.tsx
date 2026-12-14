/**
 * 统一 40px 顶栏右侧上下文槽（Portal 宿主）：
 * 让「沉浸文档页」「空间画布 / 成文拼装」「Lumir AI 工作台」「知识图谱」「每日复盘」
 * 直接把该页核心控制挂载进统一顶栏，彻底消灭第二层 52px 独立页头。
 */

import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export const TOPBAR_CONTEXT_SLOT_ID = 'lumir-topbar-context-slot';

export function TopbarSlot({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(() =>
    typeof document !== 'undefined' ? document.getElementById(TOPBAR_CONTEXT_SLOT_ID) : null,
  );

  useEffect(() => {
    const el = document.getElementById(TOPBAR_CONTEXT_SLOT_ID);
    if (el && el !== target) setTarget(el);
  }, [target]);

  if (!target) return null;
  return createPortal(children, target);
}
