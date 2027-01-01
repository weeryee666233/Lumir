/**
 * 扩展插件系统核心契约（纯领域层，零 UI 依赖）。
 *
 * 设计目标：
 * - 主应用（Core / Desktop / Mobile）只依赖本契约与宿主注册表，绝不静态导入任何具体扩展代码；
 * - 即使删除全部扩展源码目录，主应用仍可正常编译、构建与运行；
 * - 兼容既有 Schema v5 偏好键（`prefs.modules[id]` 与 `prefs.enable*` 标志位），
 *   确保跨端同步与历史快照 100% 无损兼容。
 */

import { isModuleEnabled, type CoreModuleId } from './modules';
import type { CardPropertyValue, Prefs, SidebarExtensionFlag } from './types';

export type ExtensionPrefKey =
  | { kind: 'module'; moduleId: CoreModuleId }
  | { kind: 'flag'; flag: SidebarExtensionFlag };

export type ExtensionGroup = 'quick_tools' | 'workspace' | 'custom_studio_main' | 'custom_studio_widget';

export interface ExtensionText {
  zh: string;
  en: string;
}

export interface DailyNoteDraft {
  markdown: string;
  icon?: string;
  defaultProperties?: Record<string, CardPropertyValue>;
}

/** 统一读取某个扩展在当前用户偏好下是否已开启。 */
export function isExtensionPrefEnabled(
  prefs: Prefs | undefined,
  prefKey: ExtensionPrefKey,
): boolean {
  if (prefKey.kind === 'module') {
    return isModuleEnabled(prefs, prefKey.moduleId);
  }
  return prefs?.[prefKey.flag] === true;
}

/** 核心内建的极简每日日记兜底内容（当「笔记模板」扩展被卸载/删除或关闭时使用）。 */
export function buildDefaultDailyNoteDraft(day: string, lang: 'zh' | 'en'): DailyNoteDraft {
  const markdown =
    lang === 'en'
      ? `# ${day}\n\n## Focus\n- [ ] \n\n## Notes\n\n`
      : `# ${day}\n\n## 今日重点\n- [ ] \n\n## 随手记录\n\n`;
  return {
    markdown,
    icon: '📅',
    defaultProperties: { dailyDate: day, status: '进行中' },
  };
}
