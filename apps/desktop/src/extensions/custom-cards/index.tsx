import { lazy } from 'react';
import type { DesktopExtension, ExtensionWorkspaceProps } from '@/extension-host/types';
import { DecisionSimulator } from './widgets/DecisionSimulator';
import { FlashcardDeckWidget } from './widgets/FlashcardDeckWidget';
import { FormulaCalculatorWidget } from './widgets/FormulaCalculatorWidget';
import { VramCalculator } from './widgets/VramCalculator';
import { WeightedMatrixWidget } from './widgets/WeightedMatrixWidget';

const CustomCardStudioView = lazy(() =>
  import('./CustomCardStudioView').then((mod) => ({
    default: mod.CustomCardStudioView,
  })),
);

function CustomCardStudioWorkspace({ route }: ExtensionWorkspaceProps) {
  if (route.kind !== 'module' || route.moduleId !== 'custom_card_studio') return null;
  return <CustomCardStudioView />;
}

export const extensions: readonly DesktopExtension[] = [
  {
    id: 'custom_card_studio',
    order: 200,
    group: 'custom_studio_main',
    name: { zh: '自定义卡片工坊', en: 'Custom Card Studio' },
    description: {
      zh: '可视化配置参数滑块与安全公式，实时预览交互卡，并支持 JSON 模板导入导出分享。',
      en: 'Visually configure sliders and safe formulas, preview interactive cards, and share JSON templates.',
    },
    icon: 'puzzle',
    defaultEnabled: false,
    prefKey: { kind: 'module', moduleId: 'custom_card_studio' },
    onOpenFromSettings: (actions) => actions.openModuleView('custom_card_studio'),
    matchesRoute: (route) => route.kind === 'module' && route.moduleId === 'custom_card_studio',
    Workspace: CustomCardStudioWorkspace,
    widgets: [
      {
        widgetType: 'decision_simulator',
        Renderer: DecisionSimulator,
      },
    ],
    sidebar: {
      section: 'extension',
      label: { zh: '自定义卡片工坊', en: 'Custom Card Studio' },
      icon: 'puzzle',
      activeRouteKinds: ['module'],
      activeModuleId: 'custom_card_studio',
      activeTone: 'accent',
      badgeTone: 'muted',
      badge: (db) => {
        const count = db.prefs.customCardTemplates?.length ?? 0;
        return count > 0 ? count : null;
      },
      onOpen: (actions) => actions.openModuleView('custom_card_studio'),
    },
    commands: ({ actions }) => [
      {
        id: 'cmd-module-custom-cards',
        label: '打开自定义卡片工坊',
        keywords: '自定义 卡片 工坊 模板 公式 custom card builder studio template',
        icon: 'puzzle',
        run: () => actions.openModuleView('custom_card_studio'),
      },
    ],
  },
  {
    id: 'widget_flashcards',
    order: 210,
    group: 'custom_studio_widget',
    name: { zh: '主动回忆抽认卡', en: 'Active Recall Flashcards' },
    description: {
      zh: '支持正反面翻转与掌握度标记的复习卡组，可挂载到白板与思维导图。',
      en: 'Flip flashcards with mastery tracking, mountable on boards and mindmaps.',
    },
    icon: 'flip',
    defaultEnabled: false,
    prefKey: { kind: 'module', moduleId: 'widget_flashcards' },
    widgets: [
      {
        widgetType: 'flashcard_deck',
        Renderer: FlashcardDeckWidget,
        preset: {
          id: 'flashcard_deck',
          label: { zh: '主动回忆抽认卡', en: 'Active Recall Flashcards' },
          icon: 'flip',
          accent: true,
        },
      },
    ],
    commands: ({ actions }) => [
      {
        id: 'cmd-flashcards',
        label: '新建主动回忆抽认卡组',
        keywords: '抽认卡 记忆 复习 交互卡 flashcard study quiz',
        icon: 'flip',
        run: () => actions.createInteractiveCard('flashcard_deck'),
      },
    ],
  },
  {
    id: 'widget_formula',
    order: 220,
    group: 'custom_studio_widget',
    name: { zh: '公式参数计算器', en: 'Formula Calculator' },
    description: {
      zh: '基于无 eval 安全表达式引擎的多参数实时测算卡，适合估算模型与指标推导。',
      en: 'Multi-parameter live calculator powered by a safe, eval-free expression engine.',
    },
    icon: 'sparkle',
    defaultEnabled: false,
    prefKey: { kind: 'module', moduleId: 'widget_formula' },
    widgets: [
      {
        widgetType: 'formula_calculator',
        Renderer: FormulaCalculatorWidget,
        preset: {
          id: 'formula_calculator',
          label: { zh: '自定义公式计算器', en: 'Formula Calculator' },
          icon: 'sparkle',
        },
      },
    ],
    commands: ({ actions }) => [
      {
        id: 'cmd-formula',
        label: '新建公式参数计算器',
        keywords: '公式 参数 计算器 测算 交互卡 formula calculator',
        icon: 'sparkle',
        run: () => actions.createInteractiveCard('formula_calculator'),
      },
    ],
  },
  {
    id: 'widget_matrix',
    order: 230,
    group: 'custom_studio_widget',
    name: { zh: '多维决策评估矩阵', en: 'Weighted Decision Matrix' },
    description: {
      zh: '自定义多个评分维度与权重滑条，自动对多个候选方案加权排序。',
      en: 'Customize scoring criteria and weight sliders to rank candidate options.',
    },
    icon: 'target',
    defaultEnabled: false,
    prefKey: { kind: 'module', moduleId: 'widget_matrix' },
    widgets: [
      {
        widgetType: 'weighted_matrix',
        Renderer: WeightedMatrixWidget,
        preset: {
          id: 'weighted_matrix',
          label: { zh: '多维方案评估矩阵', en: 'Weighted Decision Matrix' },
          icon: 'target',
        },
      },
    ],
    commands: ({ actions }) => [
      {
        id: 'cmd-matrix',
        label: '新建多维决策评估矩阵',
        keywords: '矩阵 决策 评估 权重 对比 交互卡 matrix weighted',
        icon: 'target',
        run: () => actions.createInteractiveCard('weighted_matrix'),
      },
    ],
  },
  {
    id: 'widget_vram',
    order: 240,
    group: 'custom_studio_widget',
    name: { zh: '显存与算力测算卡', en: 'VRAM & Compute Calculator' },
    description: {
      zh: '面向大模型训练与推理的显存占用和量化精度快速估算卡。',
      en: 'Estimate GPU VRAM footprint and quantization budgets for LLM training & inference.',
    },
    icon: 'calculator',
    defaultEnabled: false,
    prefKey: { kind: 'module', moduleId: 'widget_vram' },
    widgets: [
      {
        widgetType: 'vram_calculator',
        Renderer: VramCalculator,
        preset: {
          id: 'vram_calculator',
          label: { zh: '显存与算力测算卡', en: 'VRAM Calculator' },
          icon: 'calculator',
        },
      },
    ],
    commands: ({ actions }) => [
      {
        id: 'cmd-vram',
        label: '新建显存与算力测算卡',
        keywords: '显存 算力 gpu vram llm 交互卡 calculator',
        icon: 'calculator',
        run: () => actions.createInteractiveCard('vram_calculator'),
      },
    ],
  },
];
