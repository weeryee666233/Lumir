import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_CARD_TEMPLATES,
  LUMIR_CARD_TEMPLATE_FORMAT,
  createBlankTemplateDraft,
  defaultStateForFormula,
  normalizeCustomCardTemplates,
  parseCardTemplateJson,
  serializeCardTemplate,
  validateCustomCardTemplate,
} from '@lumir/core/extensions/custom-cards/customCardTemplates';
import {
  SHORTCUT_MODULES,
  isShortcutCommandVisible,
  getEnabledModules,
  isModuleEnabled,
  isWidgetModuleEnabled,
  normalizeModulePrefs,
  toggleModuleInPrefs,
} from '@lumir/core/domain/modules';
import { normalizeDb } from '@lumir/core/domain/migrate';
import { buildSeedDb, buildStarterDb } from '@/data/seed';
import {
  getActiveExtensionCommands,
  getActiveSidebarExtensions,
  getActiveWidgetPresets,
  getAllExtensions,
  hasAnyInstalledExtension,
} from '@/extension-host/registry';
import type { AppActions, AppState } from '@/app/store';

function collectSourceFiles(dir: string, skipDirNames: Set<string>): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (skipDirNames.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      out.push(...collectSourceFiles(full, skipDirNames));
    } else if (/\.(ts|tsx)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

describe('内置扩展宿主与解耦架构（extension-host & extensions）', () => {
  it('默认保持工作台克制：可选扩展与 4 类交互卡组件均默认关闭', () => {
    expect(hasAnyInstalledExtension()).toBe(true);
    expect(getAllExtensions().length).toBeGreaterThanOrEqual(11);
    expect(isModuleEnabled(undefined, 'custom_card_studio')).toBe(false);
    expect(isModuleEnabled(undefined, 'widget_flashcards')).toBe(false);
    expect(isModuleEnabled(undefined, 'widget_formula')).toBe(false);
    expect(isModuleEnabled(undefined, 'widget_matrix')).toBe(false);
    expect(isModuleEnabled(undefined, 'widget_vram')).toBe(false);
    expect(isModuleEnabled(undefined, 'web_clipper')).toBe(false);
    expect(isModuleEnabled(undefined, 'note_templates')).toBe(false);
    expect(isModuleEnabled(undefined, 'ai_gardener')).toBe(false);
    expect(isModuleEnabled(undefined, 'toolbar_ai')).toBe(true);

    expect(getActiveSidebarExtensions(undefined)).toHaveLength(0);
    expect(getActiveWidgetPresets(undefined)).toHaveLength(0);
  });

  it('开启 / 关闭模块后，侧边栏入口、新建菜单与 ⌘K 命令动态联动', () => {
    const mkCtx = (prefs: ReturnType<typeof toggleModuleInPrefs>) => ({
      state: { db: { prefs }, ui: { route: { kind: 'start' } } } as unknown as AppState,
      actions: {} as AppActions,
      lang: 'zh' as const,
      t: (zh: string) => zh,
    });

    let prefs = toggleModuleInPrefs({}, 'custom_card_studio', true);
    expect(isModuleEnabled(prefs, 'custom_card_studio')).toBe(true);
    expect(getActiveSidebarExtensions(prefs).map((s) => s.extension.id)).toEqual(['custom_card_studio']);
    expect(getActiveExtensionCommands(mkCtx(prefs)).some((c) => c.id === 'cmd-module-custom-cards')).toBe(true);

    prefs = toggleModuleInPrefs(prefs, 'widget_vram', true);
    expect(isWidgetModuleEnabled(prefs, 'vram_calculator')).toBe(true);
    expect(getActiveWidgetPresets(prefs).map((w) => w.preset)).toEqual(['vram_calculator']);
    expect(getActiveExtensionCommands(mkCtx(prefs)).some((c) => c.id === 'cmd-vram')).toBe(true);

    prefs = toggleModuleInPrefs(prefs, 'widget_vram', false);
    expect(isWidgetModuleEnabled(prefs, 'vram_calculator')).toBe(false);
    expect(getActiveWidgetPresets(prefs).some((w) => w.preset === 'vram_calculator')).toBe(false);
    expect(getActiveExtensionCommands(mkCtx(prefs)).some((c) => c.id === 'cmd-vram')).toBe(false);
    expect(getEnabledModules(prefs).map((m) => m.id)).toEqual(['toolbar_ai', 'custom_card_studio']);
  });

  it('架构守卫：主程序与核心层源码零静态导入 extensions/ 目录，确保删除扩展代码不影响主功能', () => {
    const desktopSrc = resolve(__dirname, '../src');
    const coreSrc = resolve(__dirname, '../../../packages/core/src');
    const desktopCoreFiles = collectSourceFiles(desktopSrc, new Set(['extensions']));
    const coreCoreFiles = collectSourceFiles(coreSrc, new Set(['extensions']));
    const forbidden = /(?:from\s+['"]|import\s*\(\s*['"])(?:@\/extensions\/|\.\.?\/extensions\/|@lumir\/core\/extensions\/)/;

    const violations: string[] = [];
    for (const file of [...desktopCoreFiles, ...coreCoreFiles]) {
      const content = readFileSync(file, 'utf8');
      if (forbidden.test(content)) {
        violations.push(file);
      }
    }
    expect(violations).toEqual([]);
  });

  it('normalizeModulePrefs 会过滤未知模块名与非布尔脏数据', () => {
    expect(
      normalizeModulePrefs({
        custom_card_studio: true,
        widget_vram: false,
        unknown_plugin: true,
        widget_matrix: 'yes',
      }),
    ).toEqual({
      custom_card_studio: true,
      widget_vram: false,
    });
    expect(normalizeModulePrefs(null)).toBeUndefined();
    expect(normalizeModulePrefs([])).toBeUndefined();
  });
});

describe('自定义卡片模板校验与 JSON 导入导出', () => {
  it('所有官方内置预设模板与空白草稿均通过校验并可生成合法初始 state', () => {
    for (const tpl of BUILTIN_CARD_TEMPLATES) {
      const res = validateCustomCardTemplate(tpl);
      expect(res.valid, `${tpl.title}: ${res.errors.join('; ')}`).toBe(true);
      const state = defaultStateForFormula(tpl.formula);
      for (const field of tpl.formula.inputs) {
        expect(state[field.key]).toBeGreaterThanOrEqual(field.min);
        expect(state[field.key]).toBeLessThanOrEqual(field.max);
      }
    }
    const blank = createBlankTemplateDraft();
    expect(validateCustomCardTemplate(blank).valid).toBe(true);
  });

  it('拦截非法变量名、重复键、错误范围与危险/语法错误公式', () => {
    const bad = validateCustomCardTemplate({
      title: '',
      formula: {
        inputs: [
          { key: '1bad', label: '非法名', min: 10, max: 5, step: 0, defaultValue: 1 },
          { key: 'a', label: '正常', min: 0, max: 10, step: 1, defaultValue: 5 },
          { key: 'a', label: '重复', min: 0, max: 10, step: 1, defaultValue: 5 },
        ],
        outputs: [
          { label: '恶意函数', formula: 'eval(a)' },
          { label: '语法错', formula: '(a + 1' },
        ],
      },
    });
    expect(bad.valid).toBe(false);
    expect(bad.errors.length).toBeGreaterThanOrEqual(5);
    expect(bad.inputErrors[0]).toContain('无效');
    expect(bad.inputErrors[2]).toContain('重复');
    expect(bad.outputErrors[0]).toContain('未知公式函数');
    expect(bad.outputErrors[1]).toContain('括号');

    const reservedFormula = validateCustomCardTemplate({
      title: '保留字测试',
      formula: {
        inputs: [{ key: 'a', label: 'A', min: 0, max: 10, step: 1, defaultValue: 2 }],
        outputs: [{ label: '危险', formula: '__proto__ + constructor' }],
      },
    });
    expect(reservedFormula.valid).toBe(false);
    expect(reservedFormula.outputErrors[0]).toContain('保留关键字');
  });

  it('serializeCardTemplate 与 parseCardTemplateJson 往返无损并拒绝损坏 JSON', () => {
    const sample = BUILTIN_CARD_TEMPLATES[0];
    const json = serializeCardTemplate(sample);
    expect(json).toContain(LUMIR_CARD_TEMPLATE_FORMAT);

    const parsed = parseCardTemplateJson(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.template.title).toBe(sample.title);
      expect(parsed.template.icon).toBe(sample.icon);
      expect(parsed.template.formula.inputs).toEqual(sample.formula.inputs);
      expect(parsed.template.formula.outputs).toEqual(sample.formula.outputs);
    }

    expect(parseCardTemplateJson('{bad json').ok).toBe(false);
    expect(parseCardTemplateJson(JSON.stringify({ format: 'other.v9', template: {} })).ok).toBe(false);
    expect(
      parseCardTemplateJson(
        JSON.stringify({
          title: '危险公式',
          formula: {
            inputs: [{ key: 'x', label: 'X', min: 0, max: 10, step: 1, defaultValue: 1 }],
            outputs: [{ label: 'R', formula: 'alert(x)' }],
          },
        }),
      ).ok,
    ).toBe(false);
  });

  it('normalizeDb 持久装载时保留 prefs.modules 与 prefs.customCardTemplates 并清理脏项', () => {
    const db = buildSeedDb();
    const validTpl = {
      ...BUILTIN_CARD_TEMPLATES[1],
      id: 'tpl_user_1',
    };
    const mutated = {
      ...db,
      prefs: {
        ...db.prefs,
        modules: {
          custom_card_studio: true,
          widget_vram: false,
          bogus: true,
        },
        customCardTemplates: [
          validTpl,
          { id: 'bad', title: '', formula: { inputs: [], outputs: [] } },
        ],
      },
    };
    const normalized = normalizeDb(mutated);
    expect(normalized.prefs.modules).toEqual({
      custom_card_studio: true,
      widget_vram: false,
    });
    expect(normalized.prefs.customCardTemplates?.length).toBe(1);
    expect(normalized.prefs.customCardTemplates?.[0].id).toBe('tpl_user_1');
    expect(normalizeCustomCardTemplates([])).toBeUndefined();
  });
});


describe('快捷工具偏好', () => {
  it('新库默认仅开启顶栏 AI 按钮，其余快捷扩展默认关闭', () => {
    const starter = normalizeDb(buildStarterDb());
    for (const tool of SHORTCUT_MODULES) {
      expect(isModuleEnabled({}, tool.id)).toBe(tool.id === 'toolbar_ai');
      expect(isModuleEnabled(starter.prefs, tool.id)).toBe(tool.id === 'toolbar_ai');
    }
  });

  it.each(SHORTCUT_MODULES)('$name 独立开关并在重载后保留', tool => {
    const db = buildStarterDb();
    const prefs = toggleModuleInPrefs({ ...db.prefs, modules: { widget_vram: false } }, tool.id, false);
    const reloaded = normalizeDb(JSON.parse(JSON.stringify({ ...db, prefs })));
    expect(isModuleEnabled(reloaded.prefs, tool.id)).toBe(false);
    expect(isModuleEnabled(reloaded.prefs, 'widget_vram')).toBe(false);
    expect(reloaded.cards.map(c => c.id)).toEqual(db.cards.map(c => c.id));
    expect(isShortcutCommandVisible(reloaded.prefs, 'cmd-ai')).toBe(true);
    if (tool.command) {
      expect(isShortcutCommandVisible(reloaded.prefs, tool.command)).toBe(false);
      const enabled = toggleModuleInPrefs(reloaded.prefs, tool.id, true);
      expect(isShortcutCommandVisible(enabled, tool.command)).toBe(true);
    }
  });
});
