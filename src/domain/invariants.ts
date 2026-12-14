/**
 * 不变量：数据模型的验收条款（schema v5）。
 *
 * 在三个地方跑：单元测试、种子数据装载、每次从 IndexedDB 读出全库后（开发期）。
 * 任何一条不过 → 数据是坏的，宁可整体报错也不要画出一个"看起来正常"的错误界面。
 *
 * v5 的硬约束（见 docs/MODEL.md）：
 * - 卡片唯一主库；跨库靠视图项软引用；
 * - 视图项分 node / card / section 三态，三种视图各自只能出现合法的项；
 * - 导图恰好一个根分支；看板列（config.columns）非空且卡片列名命中；白板坐标非负；
 * - 白板 Section：仅白板、同视图 id 唯一、标题非空、坐标 / 尺寸 / 色板合法、不参与父子层级；
 *   卡片 parentItemId 必须指向同视图 Section（空 = 自由卡片）；
 * - 白板连线（config.edges）：端点存在且为同视图卡片、无自环、无重复无序对、锚点 / 关系词合法；
 * - 画布视口（config.viewport）有限且 zoom 合理；
 * - 整理态是推导结果（inbox ⇔ 未归类），不手工赋值。
 */

import { isValidOrder } from './order';
import { docHasContent, isRichDoc, listTableBlocks } from './richdoc';
import {
  BOARD_CARD_MAX_WIDTH,
  BOARD_CARD_MIN_WIDTH,
  MINDMAP_BG_COLORS,
  MINDMAP_BG_PATTERNS,
  MINDMAP_DENSITIES,
  MINDMAP_FONT_FAMILIES,
  MINDMAP_GLOBAL_NODE_SHAPES,
  MINDMAP_LAYOUT_MODES,
  MINDMAP_LINE_STYLES,
  MINDMAP_LINE_WIDTHS,
  MINDMAP_THEMES,
  NODE_COLORS,
  NODE_FONT_SIZES,
  NODE_MARKERS,
  NODE_SHAPES,
  SECTION_COLORS,
  SECTION_MAX_DEPTH,
  UNCATEGORIZED_LIB_ID,
  isInteractiveCard,
  isNoteCard,
  isTodoColumn,
  isViewCardItem,
  isViewNodeItem,
  isViewSectionItem,
  SCHEMA_VERSION,
  viewColumns,
  viewEdges,
  type BoardAnchor,
  type Card,
  type CrystalDb,
  type ViewCardItem,
  type ViewNodeItem,
  type ViewSectionItem,
  type ViewType,
  type WorkspaceView,
} from './types';

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
const KNOWN_WIDGETS = new Set([
  'vram_calculator',
  'decision_simulator',
  'weighted_matrix',
  'formula_calculator',
  'flashcard_deck',
]);
const KNOWN_VIEW_TYPES = new Set<ViewType>(['mindmap', 'board', 'kanban', 'pdf']);

/** Section 约束（与 ops 的收敛口径一致，验收时用同一组数字）。 */
const SECTION_MIN_WIDTH = 160;
const SECTION_MAX_WIDTH = 2400;
const SECTION_MIN_HEIGHT = 80;
const SECTION_MAX_HEIGHT = 2000;
/** 关系词上限（字符数）。 */
const EDGE_LABEL_MAX_LENGTH = 24;
/** 视口缩放区间。 */
const VIEWPORT_MIN_ZOOM = 0.2;
const VIEWPORT_MAX_ZOOM = 3;
const BOARD_ANCHORS = new Set<BoardAnchor>(['top', 'right', 'bottom', 'left']);

function duplicates(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) dup.add(id);
    seen.add(id);
  }
  return [...dup];
}

export function checkPayload(card: Card): string[] {
  const errors: string[] = [];
  if (isNoteCard(card)) {
    if (typeof card.payload.text !== 'string') errors.push(`卡片 ${card.id}：文档载荷缺少 text`);
    if (card.payload.md !== undefined && typeof card.payload.md !== 'string') {
      errors.push(`卡片 ${card.id}：文档载荷 md 不是字符串`);
    }
    if (!isRichDoc(card.payload.doc)) {
      errors.push(`卡片 ${card.id}：富文本文档结构非法`);
    } else if (!docHasContent(card.payload.doc)) {
      errors.push(`卡片 ${card.id}：富文本文档没有正文`);
    }
  }
  if (isInteractiveCard(card)) {
    const payload = card.payload;
    if (!payload.title) errors.push(`卡片 ${card.id}：交互卡缺少标题`);
    if (!KNOWN_WIDGETS.has(payload.widgetType)) {
      errors.push(`卡片 ${card.id}：未知交互组件 '${payload.widgetType}'`);
    }
    if (!payload.state || typeof payload.state !== 'object') {
      errors.push(`卡片 ${card.id}：交互卡缺少 state`);
    }
  }
  return errors;
}

/** 视图项的基本合法性（不管所属视图形态）。 */
function checkViewItemBase(item: { id: string; viewId: string; sortOrder: string }): string[] {
  const errors: string[] = [];
  if (!item.id) errors.push('存在无 id 的视图项');
  if (!isValidOrder(item.sortOrder)) {
    errors.push(`视图项 ${item.id}：sortOrder 非法 '${item.sortOrder}'`);
  }
  return errors;
}

/** 导图节点树：同视图父子、单根、无环、兄弟排序键唯一。 */
function checkMindmapNodes(view: WorkspaceView, nodes: readonly ViewNodeItem[]): string[] {
  const errors: string[] = [];
  const nodeIds = new Set(nodes.map((node) => node.id));
  const roots = nodes.filter((node) => !node.parentItemId);
  if (roots.length !== 1) {
    errors.push(`导图 ${view.id}：根分支应有且只有 1 个，实际 ${roots.length} 个`);
  }
  const parentOf = new Map<string, string | null>();
  for (const node of nodes) {
    if (!node.title.trim()) errors.push(`导图分支 ${node.id}：标题为空`);
    if (node.color !== undefined && !NODE_COLORS.includes(node.color)) {
      errors.push(`导图分支 ${node.id}：颜色非法 '${String(node.color)}'`);
    }
    if (node.shape !== undefined && !NODE_SHAPES.includes(node.shape)) {
      errors.push(`导图分支 ${node.id}：形状非法 '${String(node.shape)}'`);
    }
    if (node.fontSize !== undefined && !NODE_FONT_SIZES.includes(node.fontSize)) {
      errors.push(`导图分支 ${node.id}：字号非法 '${String(node.fontSize)}'`);
    }
    if (node.marker !== undefined && !NODE_MARKERS.includes(node.marker)) {
      errors.push(`导图分支 ${node.id}：标记非法 '${String(node.marker)}'`);
    }
    if (node.freeOffset !== undefined) {
      if (
        node.parentItemId === null ||
        !node.freeOffset ||
        typeof node.freeOffset !== 'object' ||
        !Number.isFinite(node.freeOffset.x) ||
        !Number.isFinite(node.freeOffset.y)
      ) {
        errors.push(`导图分支 ${node.id}：自由布局偏移非法`);
      }
    }
    if (node.freeSide !== undefined && (node.parentItemId === null || (node.freeSide !== 'left' && node.freeSide !== 'right'))) {
      errors.push(`导图分支 ${node.id}：自由布局侧向非法 '${String(node.freeSide)}'`);
    }
    parentOf.set(node.id, node.parentItemId);
    if (node.parentItemId && !nodeIds.has(node.parentItemId)) {
      errors.push(`导图分支 ${node.id}：父分支不存在 ${node.parentItemId}`);
    }
  }
  // 兄弟排序键唯一（分组 = 同一父分支）
  const groups = new Map<string, ViewNodeItem[]>();
  for (const node of nodes) {
    const key = node.parentItemId ?? '__root__';
    const bucket = groups.get(key);
    if (bucket) bucket.push(node);
    else groups.set(key, [node]);
  }
  for (const [key, siblings] of groups) {
    const keys = siblings.map((node) => node.sortOrder);
    if (new Set(keys).size !== keys.length) errors.push(`导图分支组 ${view.id}::${key}：排序键重复`);
  }
  // 环检测
  for (const node of nodes) {
    let cursor: string | null | undefined = node.parentItemId;
    let hops = 0;
    while (cursor) {
      if (cursor === node.id) {
        errors.push(`导图分支 ${node.id}：父子关系成环`);
        break;
      }
      hops += 1;
      if (hops > nodes.length + 1) {
        errors.push(`导图分支 ${node.id}：父子关系超过节点数，疑似成环`);
        break;
      }
      cursor = parentOf.get(cursor) ?? null;
    }
  }
  return errors;
}

/**
 * v5+ 白板分区：仅白板允许 section 项；同视图 id 唯一、标题非空、坐标 / 尺寸合法、色板命中；
 * 支持同视图嵌套（parentItemId 必须指向同视图另一 Section、无自指、无成环、深度 ≤ SECTION_MAX_DEPTH）。
 */
function checkBoardSections(view: WorkspaceView, sections: readonly ViewSectionItem[]): string[] {
  const errors: string[] = [];
  const seenIds = new Set<string>();
  const byId = new Map<string, ViewSectionItem>();
  for (const section of sections) {
    if (seenIds.has(section.id)) errors.push(`白板 ${view.id}：分区 id 重复 ${section.id}`);
    seenIds.add(section.id);
    byId.set(section.id, section);
    if (!section.title.trim()) errors.push(`白板分区 ${section.id}：标题为空`);
    for (const [axis, value] of [
      ['posX', section.posX],
      ['posY', section.posY],
    ] as const) {
      if (!Number.isFinite(value) || value < 0) errors.push(`白板分区 ${section.id}：${axis} 非法 '${value}'`);
    }
    for (const [axis, value, min, max] of [
      ['width', section.width, SECTION_MIN_WIDTH, SECTION_MAX_WIDTH],
      ['height', section.height, SECTION_MIN_HEIGHT, SECTION_MAX_HEIGHT],
    ] as const) {
      if (value === undefined) continue;
      if (!Number.isFinite(value) || value < min || value > max) {
        errors.push(`白板分区 ${section.id}：${axis} 越界 '${value}'（应在 ${min}–${max}）`);
      }
    }
    if (section.color !== undefined && !SECTION_COLORS.includes(section.color)) {
      errors.push(`白板分区 ${section.id}：色板非法 '${section.color}'`);
    }
    if (section.collapsed !== undefined && typeof section.collapsed !== 'boolean') {
      errors.push(`白板分区 ${section.id}：collapsed 必须为布尔值`);
    }
  }
  for (const section of sections) {
    if (!section.parentItemId) continue;
    if (section.parentItemId === section.id) {
      errors.push(`白板分区 ${section.id}：父分区不能指向自己`);
      continue;
    }
    if (!byId.has(section.parentItemId)) {
      errors.push(`白板分区 ${section.id}：父分区不存在 ${section.parentItemId}`);
      continue;
    }
    const visited = new Set<string>([section.id]);
    let cursor: string | null | undefined = section.parentItemId;
    let depth = 1;
    while (cursor) {
      if (visited.has(cursor)) {
        errors.push(`白板分区 ${section.id}：嵌套层级成环`);
        break;
      }
      visited.add(cursor);
      depth += 1;
      cursor = byId.get(cursor)?.parentItemId;
    }
    if (depth > SECTION_MAX_DEPTH) {
      errors.push(`白板分区 ${section.id}：嵌套超过 ${SECTION_MAX_DEPTH} 层`);
    }
  }
  return errors;
}

/**
 * v5 白板连线（存在 `views.config.edges`）：
 * 端点必须是同一视图里的卡片项、不同卡片、无序对不重复；id 唯一；
 * 锚点只能是 top / right / bottom / left；关系词不超过 24 字。
 */
function checkBoardEdges(view: WorkspaceView, cardItemIds: ReadonlySet<string>): string[] {
  const errors: string[] = [];
  if (view.config?.edges !== undefined && !Array.isArray(view.config.edges)) {
    return [`白板 ${view.id}：连线配置不是数组`];
  }
  const seenPairs = new Set<string>();
  const seenIds = new Set<string>();
  for (const edge of viewEdges(view)) {
    const label = edge.id ? `白板 ${view.id}：连线 ${edge.id}` : `白板 ${view.id}：连线`;
    if (typeof edge.id !== 'string' || !edge.id) errors.push(`白板 ${view.id}：连线缺少 id`);
    else {
      if (seenIds.has(edge.id)) errors.push(`白板 ${view.id}：连线 id 重复 ${edge.id}`);
      seenIds.add(edge.id);
    }
    if (!cardItemIds.has(edge.fromItemId)) {
      errors.push(`${label} 起点不存在 ${edge.fromItemId}`);
    }
    if (!cardItemIds.has(edge.toItemId)) {
      errors.push(`${label} 终点不存在 ${edge.toItemId}`);
    }
    if (edge.fromItemId === edge.toItemId) {
      errors.push(`${label} 不能指向自己 ${edge.fromItemId}`);
    }
    const pair = [edge.fromItemId, edge.toItemId].sort().join('::');
    if (seenPairs.has(pair)) errors.push(`${label} 重复 ${pair}`);
    seenPairs.add(pair);
    for (const [field, anchor] of [
      ['fromAnchor', edge.fromAnchor],
      ['toAnchor', edge.toAnchor],
    ] as const) {
      if (anchor !== undefined && !BOARD_ANCHORS.has(anchor)) {
        errors.push(`${label} ${field} 非法 '${anchor}'`);
      }
    }
    if (edge.label !== undefined) {
      if (typeof edge.label !== 'string' || !edge.label.trim()) errors.push(`${label} 关系词为空`);
      else if (edge.label.length > EDGE_LABEL_MAX_LENGTH) {
        errors.push(`${label} 关系词超过 ${EDGE_LABEL_MAX_LENGTH} 字`);
      }
    }
  }
  return errors;
}

export function checkInvariants(db: CrystalDb): string[] {
  const errors: string[] = [];

  if (db.schemaVersion !== SCHEMA_VERSION) {
    errors.push(`schemaVersion 不匹配：${db.schemaVersion}（期望 ${SCHEMA_VERSION}）`);
  }

  // --- id 唯一 ---
  for (const [label, ids] of [
    ['主库', db.libraries.map((library) => library.id)],
    ['视图', db.views.map((view) => view.id)],
    ['视图项', db.viewItems.map((item) => item.id)],
    ['卡片', db.cards.map((card) => card.id)],
  ] as const) {
    for (const id of duplicates(ids)) errors.push(`${label} id 重复：${id}`);
  }

  // --- 主库 ---
  const libraryIds = new Set(db.libraries.map((library) => library.id));
  const folderIdsByLibrary = new Map<string, Set<string>>();
  const systemLibraries = db.libraries.filter((library) => library.isSystem);
  if (systemLibraries.length !== 1) {
    errors.push(`系统主库「未归类」应有且只有 1 个，实际 ${systemLibraries.length} 个`);
  }
  if (!libraryIds.has(UNCATEGORIZED_LIB_ID)) {
    errors.push(`缺少系统主库 ${UNCATEGORIZED_LIB_ID}`);
  }
  for (const library of db.libraries) {
    if (!library.title.trim()) errors.push(`主库 ${library.id}：标题为空`);
    if (!isValidOrder(library.sortOrder)) errors.push(`主库 ${library.id}：sortOrder 非法 '${library.sortOrder}'`);
    if (library.id === UNCATEGORIZED_LIB_ID && !library.isSystem) {
      errors.push(`系统主库 ${UNCATEGORIZED_LIB_ID}：isSystem 必须为 true`);
    }
    if (library.isSystem && library.id !== UNCATEGORIZED_LIB_ID) {
      errors.push(`主库 ${library.id}：只有「未归类」可以是系统库`);
    }
    // v10+：库内树状文件夹（id 唯一、标题非空、排序键合法且库内不重复、parentId 合法无环）
    const folderIds = new Set<string>();
    const folderParentMap = new Map<string, string | null>();
    for (const folder of library.folders ?? []) {
      if (folderIds.has(folder.id)) errors.push(`主库 ${library.id}：文件夹 id 重复 ${folder.id}`);
      folderIds.add(folder.id);
      folderParentMap.set(folder.id, folder.parentId ?? null);
      if (!folder.title.trim()) errors.push(`主库 ${library.id} / 文件夹 ${folder.id}：标题为空`);
      if (!isValidOrder(folder.sortOrder)) {
        errors.push(`主库 ${library.id} / 文件夹 ${folder.id}：sortOrder 非法 '${folder.sortOrder}'`);
      }
    }
    for (const folder of library.folders ?? []) {
      if (!folder.parentId) continue;
      if (folder.parentId === folder.id) {
        errors.push(`主库 ${library.id} / 文件夹 ${folder.id}：不能把自己设为父文件夹`);
        continue;
      }
      if (!folderIds.has(folder.parentId)) {
        errors.push(`主库 ${library.id} / 文件夹 ${folder.id}：父文件夹不存在 ${folder.parentId}`);
        continue;
      }
      const seen = new Set<string>([folder.id]);
      let cur: string | null = folder.parentId;
      while (cur) {
        if (seen.has(cur)) {
          errors.push(`主库 ${library.id} / 文件夹 ${folder.id}：父子层级成环`);
          break;
        }
        seen.add(cur);
        cur = folderParentMap.get(cur) ?? null;
      }
    }
    const folderOrders = (library.folders ?? []).map((folder) => folder.sortOrder);
    if (new Set(folderOrders).size !== folderOrders.length) {
      errors.push(`主库 ${library.id}：文件夹排序键重复`);
    }
    folderIdsByLibrary.set(library.id, folderIds);
  }
  {
    const keys = db.libraries.map((library) => library.sortOrder);
    if (new Set(keys).size !== keys.length) errors.push('主库排序键重复');
  }

  // --- 视图 ---
  const viewsById = new Map(db.views.map((view) => [view.id, view]));
  for (const view of db.views) {
    if (!libraryIds.has(view.libraryId)) errors.push(`视图 ${view.id}：所属主库不存在 ${view.libraryId}`);
    if (view.folderId && !folderIdsByLibrary.get(view.libraryId)?.has(view.folderId)) {
      errors.push(`视图 ${view.id}：所属文件夹不存在或不属于该主库 ${view.folderId}`);
    }
    if (!view.title.trim()) errors.push(`视图 ${view.id}：标题为空`);
    if (!KNOWN_VIEW_TYPES.has(view.viewType)) {
      errors.push(`视图 ${view.id}：未知形态 '${view.viewType}'`);
    }
    if (!isValidOrder(view.sortOrder)) errors.push(`视图 ${view.id}：sortOrder 非法 '${view.sortOrder}'`);

    // v5：列 / 连线 / 视口都在 config 里，按视图形态校验归属
    if (view.viewType === 'kanban') {
      const configColumns = view.config?.columns;
      if (configColumns !== undefined) {
        if (!Array.isArray(configColumns) || configColumns.length === 0) {
          errors.push(`看板 ${view.id}：列定义不能为空`);
        } else {
          if (new Set(configColumns).size !== configColumns.length) {
            errors.push(`看板 ${view.id}：列名重复`);
          }
          for (const column of configColumns) {
            if (typeof column !== 'string' || !column.trim()) errors.push(`看板 ${view.id}：存在空列名`);
          }
        }
      }
    }
    if (view.viewType !== 'board' && view.config?.edges !== undefined && view.config.edges.length > 0) {
      errors.push(`视图 ${view.id}：只有白板可以有 edges`);
    }
    if (view.viewType !== 'kanban' && view.config?.columns !== undefined && view.config.columns.length > 0) {
      errors.push(`视图 ${view.id}：只有看板可以有 columns`);
    }

    // v3.2：看板列元信息（待办列）只允许命中列、只允许 kind='todo'
    if (view.viewType === 'kanban') {
      const meta = view.config?.columnMeta;
      if (meta !== undefined) {
        const columns = new Set(viewColumns(view));
        for (const [key, value] of Object.entries(meta)) {
          if (!columns.has(key)) errors.push(`看板 ${view.id}：列元信息指向不存在的列 '${key}'`);
          if (value?.kind !== undefined && value.kind !== 'todo') {
            errors.push(`看板 ${view.id}：未知列类型 '${String(value.kind)}'`);
          }
        }
      }
    } else if (view.config?.columnMeta !== undefined) {
      errors.push(`视图 ${view.id}：只有看板可以有 columnMeta`);
    }

    // v3.2：导图叶片比例 0.7–1.4，只属于导图
    if (view.config?.mindmapCardScale !== undefined) {
      const scale = view.config.mindmapCardScale;
      if (
        view.viewType !== 'mindmap' ||
        !Number.isFinite(scale) ||
        scale < 0.7 ||
        scale > 1.4
      ) {
        errors.push(`视图 ${view.id}：导图叶片比例非法 '${String(scale)}'`);
      }
    }

    // 导图布局模式：只属于导图，值必须在 MINDMAP_LAYOUT_MODES 内
    if (view.config?.mindmapLayout !== undefined) {
      const layoutMode = view.config.mindmapLayout;
      if (
        view.viewType !== 'mindmap' ||
        !(MINDMAP_LAYOUT_MODES as readonly string[]).includes(layoutMode)
      ) {
        errors.push(`视图 ${view.id}：导图布局模式非法 '${String(layoutMode)}'`);
      }
    }

    // 导图画布样式：只属于导图，每个子字段必须在合法枚举内
    if (view.config?.mindmapStyle !== undefined) {
      const style = view.config.mindmapStyle;
      if (view.viewType !== 'mindmap' || !style || typeof style !== 'object') {
        errors.push(`视图 ${view.id}：导图画布样式非法`);
      } else {
        if (style.theme !== undefined && !MINDMAP_THEMES.includes(style.theme)) {
          errors.push(`视图 ${view.id}：导图主题非法 '${String(style.theme)}'`);
        }
        if (style.lineStyle !== undefined && !MINDMAP_LINE_STYLES.includes(style.lineStyle)) {
          errors.push(`视图 ${view.id}：导图连线样式非法 '${String(style.lineStyle)}'`);
        }
        if (style.lineWidth !== undefined && !MINDMAP_LINE_WIDTHS.includes(style.lineWidth)) {
          errors.push(`视图 ${view.id}：导图连线粗细非法 '${String(style.lineWidth)}'`);
        }
        if (style.bgPattern !== undefined && !MINDMAP_BG_PATTERNS.includes(style.bgPattern)) {
          errors.push(`视图 ${view.id}：导图背景样式非法 '${String(style.bgPattern)}'`);
        }
        if (style.bgColor !== undefined && !MINDMAP_BG_COLORS.includes(style.bgColor)) {
          errors.push(`视图 ${view.id}：导图背景色非法 '${String(style.bgColor)}'`);
        }
        if (style.density !== undefined && !MINDMAP_DENSITIES.includes(style.density)) {
          errors.push(`视图 ${view.id}：导图密度非法 '${String(style.density)}'`);
        }
        if (style.nodeShape !== undefined && !MINDMAP_GLOBAL_NODE_SHAPES.includes(style.nodeShape)) {
          errors.push(`视图 ${view.id}：导图全局节点形状非法 '${String(style.nodeShape)}'`);
        }
        if (style.fontSize !== undefined && !NODE_FONT_SIZES.includes(style.fontSize)) {
          errors.push(`视图 ${view.id}：导图全局字号非法 '${String(style.fontSize)}'`);
        }
        if (style.fontFamily !== undefined && !MINDMAP_FONT_FAMILIES.includes(style.fontFamily)) {
          errors.push(`视图 ${view.id}：导图全局字体非法 '${String(style.fontFamily)}'`);
        }
        if (style.rainbowBranches !== undefined && typeof style.rainbowBranches !== 'boolean') {
          errors.push(`视图 ${view.id}：导图彩虹分支开关非法`);
        }
        if (style.freeBranchLayout !== undefined && typeof style.freeBranchLayout !== 'boolean') {
          errors.push(`视图 ${view.id}：导图自由布局开关非法`);
        }
        if (style.autoNumbering !== undefined && typeof style.autoNumbering !== 'boolean') {
          errors.push(`视图 ${view.id}：导图自动编号开关非法`);
        }
      }
    }

    // v3.3：PDF 视图配置（旁路资产引用 + 页数 + 当前页）
    if (view.viewType === 'pdf') {
      const pdf = view.config?.pdf;
      if (!pdf || typeof pdf.assetId !== 'string' || !pdf.assetId.trim()) {
        errors.push(`PDF 视图 ${view.id}：缺少资产引用 config.pdf.assetId`);
      }
      if (!pdf || typeof pdf.fileName !== 'string' || !pdf.fileName.trim()) {
        errors.push(`PDF 视图 ${view.id}：缺少文件名 config.pdf.fileName`);
      }
      if (!pdf || !Number.isInteger(pdf.pageCount) || pdf.pageCount < 1) {
        errors.push(`PDF 视图 ${view.id}：pageCount 非法 '${String(pdf?.pageCount)}'`);
      } else if (
        pdf.currentPage !== undefined &&
        (!Number.isInteger(pdf.currentPage) || pdf.currentPage < 1 || pdf.currentPage > pdf.pageCount)
      ) {
        errors.push(`PDF 视图 ${view.id}：currentPage 越界 '${String(pdf.currentPage)}'`);
      }
    } else if (view.config?.pdf !== undefined) {
      errors.push(`视图 ${view.id}：只有 PDF 视图可以有 config.pdf`);
    }

    // v5：旧字段只读兼容，装载时 migrate / normalize 负责收进 config（这里只做兜底提醒）
    if (view.viewType !== 'board' && view.edges && view.edges.length > 0) {
      errors.push(`视图 ${view.id}：旧 edges 字段只属于白板且应已迁移进 config`);
    }
    if (view.viewType !== 'kanban' && view.columns && view.columns.length > 0) {
      errors.push(`视图 ${view.id}：旧 columns 字段只属于看板且应已迁移进 config`);
    }

    // v5：视口必须是有限数，zoom 收敛在 0.2–3（白板 / 导图共用）
    const viewport = view.config?.viewport;
    if (viewport !== undefined) {
      if (!Number.isFinite(viewport.x) || !Number.isFinite(viewport.y)) {
        errors.push(`视图 ${view.id}：视口坐标非法`);
      }
      if (
        !Number.isFinite(viewport.zoom) ||
        viewport.zoom < VIEWPORT_MIN_ZOOM ||
        viewport.zoom > VIEWPORT_MAX_ZOOM
      ) {
        errors.push(`视图 ${view.id}：视口 zoom 非法 '${viewport.zoom}'`);
      }
      if (view.viewType === 'kanban') {
        errors.push(`视图 ${view.id}：看板不需要画布视口`);
      }
    }
  }
  // 同一主库内视图排序键唯一
  const viewsByLibrary = new Map<string, WorkspaceView[]>();
  for (const view of db.views) {
    const bucket = viewsByLibrary.get(view.libraryId);
    if (bucket) bucket.push(view);
    else viewsByLibrary.set(view.libraryId, [view]);
  }
  for (const [libraryId, views] of viewsByLibrary) {
    const keys = views.map((view) => view.sortOrder);
    if (new Set(keys).size !== keys.length) errors.push(`主库 ${libraryId}：视图排序键重复`);
  }

  // --- 视图项 ---
  const itemsByView = new Map<string, typeof db.viewItems>();
  for (const item of db.viewItems) {
    const bucket = itemsByView.get(item.viewId);
    if (bucket) bucket.push(item);
    else itemsByView.set(item.viewId, [item]);
  }

  const cardPairs = new Set<string>();
  for (const view of db.views) {
    const items = itemsByView.get(view.id) ?? [];
    const nodes = items.filter(isViewNodeItem);
    const cards = items.filter(isViewCardItem);

    for (const item of items) {
      errors.push(...checkViewItemBase(item));
      if (!viewsById.has(item.viewId)) errors.push(`视图项 ${item.id}：所属视图不存在 ${item.viewId}`);
      if (item.itemKind === 'node' && view.viewType !== 'mindmap') {
        errors.push(`视图项 ${item.id}：只有导图可以有 node 项`);
      }
      if (item.itemKind === 'section' && view.viewType !== 'board') {
        errors.push(`视图项 ${item.id}：只有白板可以有 section 项`);
      }
    }

    // mindmap：节点树 + 卡片挂在节点上
    if (view.viewType === 'mindmap') {
      errors.push(...checkMindmapNodes(view, nodes));
      const nodeIds = new Set(nodes.map((node) => node.id));
      for (const item of cards) {
        if (!item.parentItemId) {
          errors.push(`导图卡片项 ${item.id}：缺少所属分支 parentItemId`);
        } else if (!nodeIds.has(item.parentItemId)) {
          errors.push(`导图卡片项 ${item.id}：分支不存在 ${item.parentItemId}`);
        }
      }
      // 同一分支下的卡片排序键唯一
      const byParent = new Map<string, ViewCardItem[]>();
      for (const item of cards) {
        const key = item.parentItemId ?? '__orphan__';
        const bucket = byParent.get(key);
        if (bucket) bucket.push(item);
        else byParent.set(key, [item]);
      }
      for (const [parentId, siblings] of byParent) {
        const keys = siblings.map((item) => item.sortOrder);
        if (new Set(keys).size !== keys.length) {
          errors.push(`导图分支 ${view.id}::${parentId}：卡片排序键重复`);
        }
      }
    }

    // board：分区 + 坐标 + 层级 + 连线
    if (view.viewType === 'board') {
      const sections = items.filter(isViewSectionItem);
      errors.push(...checkBoardSections(view, sections));
      const sectionIds = new Set(sections.map((section) => section.id));
      const itemIds = new Set(cards.map((item) => item.id));
      for (const item of cards) {
        for (const [axis, value] of [
          ['posX', item.posX],
          ['posY', item.posY],
        ] as const) {
          if (value !== undefined && (!Number.isFinite(value) || value < 0)) {
            errors.push(`白板卡片项 ${item.id}：${axis} 非法 '${value}'`);
          }
        }
        // v5：卡片 parentItemId 必须指向同视图 Section（空 = 自由卡片）
        if (item.parentItemId && !sectionIds.has(item.parentItemId)) {
          errors.push(`白板卡片项 ${item.id}：所属分区不存在 ${item.parentItemId}`);
        }
        if (
          item.width !== undefined &&
          (!Number.isFinite(item.width) || item.width < BOARD_CARD_MIN_WIDTH || item.width > BOARD_CARD_MAX_WIDTH)
        ) {
          errors.push(
            `白板卡片项 ${item.id}：width 越界 '${item.width}'（应在 ${BOARD_CARD_MIN_WIDTH}–${BOARD_CARD_MAX_WIDTH}）`,
          );
        }
        if (
          item.displayMode !== undefined &&
          item.displayMode !== 'folded' &&
          item.displayMode !== 'compact' &&
          item.displayMode !== 'full'
        ) {
          errors.push(`白板卡片项 ${item.id}：displayMode 非法 '${String(item.displayMode)}'`);
        }
      }
      errors.push(...checkBoardEdges(view, itemIds));
    }

    // kanban：列名命中（v5 读 config.columns，缺省回落默认三列，见 viewColumns）
    if (view.viewType === 'kanban') {
      const columns = viewColumns(view);
      const columnSet = new Set(columns);
      for (const item of cards) {
        if (!item.columnKey) {
          errors.push(`看板卡片项 ${item.id}：缺少 columnKey`);
        } else if (!columnSet.has(item.columnKey)) {
          errors.push(`看板卡片项 ${item.id}：列名不存在 '${item.columnKey}'`);
        }
        // v3.2：完成态只属于待办列，且必须是有限正数时间戳
        if (item.doneAt !== undefined) {
          const column = item.columnKey && columnSet.has(item.columnKey) ? item.columnKey : columns[0];
          if (!isTodoColumn(view, column)) {
            errors.push(`看板卡片项 ${item.id}：非待办列不允 doneAt`);
          } else if (!Number.isFinite(item.doneAt) || item.doneAt <= 0) {
            errors.push(`看板卡片项 ${item.id}：doneAt 非法 '${String(item.doneAt)}'`);
          }
        }
      }
    }

    // v3.3：PDF 视图里的挂载卡（可选 page 与归一化 anchorRect）
    if (view.viewType === 'pdf') {
      const maxPage = view.config?.pdf?.pageCount ?? 1;
      for (const item of cards) {
        if (item.page !== undefined) {
          if (!Number.isInteger(item.page) || item.page < 1 || item.page > maxPage) {
            errors.push(`PDF 卡片项 ${item.id}：page 越界 '${String(item.page)}'`);
          }
        }
        if (item.anchorRect !== undefined) {
          const { x, y, width, height } = item.anchorRect;
          const valid =
            Number.isFinite(x) &&
            Number.isFinite(y) &&
            Number.isFinite(width) &&
            Number.isFinite(height) &&
            x >= 0 &&
            x <= 1 &&
            y >= 0 &&
            y <= 1 &&
            width > 0 &&
            width <= 1 &&
            height > 0 &&
            height <= 1;
          if (!valid) {
            errors.push(`PDF 卡片项 ${item.id}：anchorRect 越界`);
          }
        }
      }
    }

    // 同一张卡在同一个视图里最多一次
    for (const item of cards) {
      const pair = `${view.id}::${item.cardId}`;
      if (cardPairs.has(pair)) errors.push(`视图 ${view.id}：卡片重复挂载 ${item.cardId}`);
      cardPairs.add(pair);
    }
  }

  // --- 卡片 ---
  const cardIds = new Set(db.cards.map((card) => card.id));
  for (const card of db.cards) {
    if (!card.id) errors.push('存在无 id 的卡片');
    if (!libraryIds.has(card.libraryId)) errors.push(`卡片 ${card.id}：主库不存在 ${card.libraryId}`);
    if (card.folderId && !folderIdsByLibrary.get(card.libraryId)?.has(card.folderId)) {
      errors.push(`卡片 ${card.id}：文件夹不存在或不属于该主库 ${card.folderId}`);
    }
    if (!DATE_KEY_RE.test(card.capturedDate.slice(0, 10))) {
      errors.push(`卡片 ${card.id}：capturedDate 非法 '${card.capturedDate}'`);
    } else if (!TIMESTAMP_RE.test(card.capturedDate)) {
      errors.push(`卡片 ${card.id}：capturedDate 缺少时分 '${card.capturedDate}'`);
    }
    if (card.authorType === 'ai_synthesized') {
      if (!card.aiMeta?.prompt) errors.push(`卡片 ${card.id}：AI 卡缺少 aiMeta.prompt（血统不可丢失）`);
      if (!card.aiMeta?.model) errors.push(`卡片 ${card.id}：AI 卡缺少 aiMeta.model`);
    }
    if (
      card.pinnedAt !== undefined &&
      (typeof card.pinnedAt !== 'number' || !Number.isFinite(card.pinnedAt) || card.pinnedAt <= 0)
    ) {
      errors.push(`卡片 ${card.id}：pinnedAt 非法 '${String(card.pinnedAt)}'`);
    }
    errors.push(...checkPayload(card));
  }

  // 视图项引用的卡片必须存在
  for (const item of db.viewItems) {
    if (isViewCardItem(item) && !cardIds.has(item.cardId)) {
      errors.push(`视图项 ${item.id}：卡片不存在 ${item.cardId}`);
    }
  }

  // --- 整理态是推导结果 ---
  for (const card of db.cards) {
    if (card.triageStatus === 'trashed') continue;
    const expected = card.libraryId === UNCATEGORIZED_LIB_ID ? 'inbox' : 'curated';
    if (card.triageStatus !== expected) {
      errors.push(`卡片 ${card.id}：triageStatus='${card.triageStatus}'，按主库应为 '${expected}'`);
    }
  }

  // --- 绑定 ---
  const cardsById = new Map(db.cards.map((card) => [card.id, card]));
  const bindingPairs = new Set<string>();
  for (const binding of db.bindings) {
    const source = cardsById.get(binding.interactiveCardId);
    const target = cardsById.get(binding.targetCardId);
    if (!source || !isInteractiveCard(source)) {
      errors.push(`绑定：交互卡不存在或形态不对 ${binding.interactiveCardId}`);
    }
    if (!target || !isNoteCard(target)) {
      errors.push(`绑定：目标文档卡不存在 ${binding.targetCardId}`);
      continue;
    }
    const tables = listTableBlocks(target.payload.doc.blocks);
    if (tables.length === 0) {
      errors.push(`绑定：目标文档里没有表格块 ${binding.targetCardId}`);
    } else if (binding.targetBlockId && !tables.some((block) => block.id === binding.targetBlockId)) {
      errors.push(`绑定：targetBlockId 不是目标文档里的表格块 ${binding.targetBlockId}`);
    }
    if (binding.permission !== 'read' && binding.permission !== 'read_write') {
      errors.push(`绑定：权限非法 '${binding.permission}'`);
    }
    const pair = `${binding.interactiveCardId}::${binding.targetCardId}`;
    if (bindingPairs.has(pair)) errors.push(`绑定重复：${pair}`);
    bindingPairs.add(pair);
  }

  return errors;
}

export function assertInvariants(db: CrystalDb): void {
  const errors = checkInvariants(db);
  if (errors.length > 0) {
    throw new Error(`数据不变量校验失败（${errors.length} 条）：\n- ${errors.join('\n- ')}`);
  }
}