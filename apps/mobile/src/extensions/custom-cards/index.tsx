import { lazy } from 'react';
import type { MobileExtension } from '@/extension-host/types';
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

function CustomCardStudioScreen() {
  return <CustomCardStudioView />;
}

export const extensions: readonly MobileExtension[] = [
  {
    id: 'custom_card_studio',
    order: 200,
    group: 'custom_studio_main',
    name: { zh: '自定义卡片工坊', en: 'Custom Card Studio' },
    description: {
      zh: '可视化配置参数滑块与安全公式，实时预览交互卡，并支持 JSON 模板导入导出分享。',
      en: 'Build formula-driven interactive cards and share JSON templates.',
    },
    icon: 'puzzle',
    defaultEnabled: false,
    prefKey: { kind: 'module', moduleId: 'custom_card_studio' },
    isScreenOpen: (state) => state.ui.customStudioOpen,
    Screen: CustomCardStudioScreen,
    widgets: [
      {
        widgetType: 'decision_simulator',
        Renderer: DecisionSimulator,
      },
    ],
    meEntry: {
      label: { zh: '自定义卡片工坊', en: 'Custom Card Studio' },
      description: {
        zh: '可视化配置参数滑块与安全计算公式',
        en: 'Build formula-driven interactive cards',
      },
      icon: 'puzzle',
      badgeTone: 'muted',
      badge: (db) => {
        const count = db.prefs.customCardTemplates?.length ?? 0;
        return count > 0 ? count : null;
      },
      onOpen: (actions) => actions.openCustomStudio(),
    },
    commands: ({ actions }) => [
      {
        id: 'cmd-custom-studio',
        label: '打开自定义卡片工坊',
        keywords: '自定义 卡片 工坊 模板 公式 custom card studio',
        icon: 'puzzle',
        run: () => actions.openCustomStudio(),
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
  },
];
