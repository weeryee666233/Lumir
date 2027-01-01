import {
  BOARD_CARD_MAX_WIDTH,
  BOARD_CARD_MIN_WIDTH,
  BOARD_EDGE_ARROWS,
  BOARD_EDGE_STYLES,
  DEFAULT_SECTION_HEIGHT,
  DEFAULT_SECTION_WIDTH,
  MINDMAP_CARD_SCALE_MAX,
  MINDMAP_CARD_SCALE_MIN,
  MINDMAP_LAYOUT_MODES,
  NODE_COLORS,
  NODE_FONT_SIZES,
  NODE_MARKERS,
  NODE_SHAPES,
  SECTION_COLORS,
  SECTION_MAX_DEPTH,
  SECTION_PADDING,
  UNCATEGORIZED_LIB_ID,
  isTodoColumn,
  isViewCardItem,
  isViewSectionItem,
  viewColumns,
  type BoardEdge,
  type Card,
  type CardBinding,
  type Library,
  type LibraryFolder,
  type MindmapLayoutMode,
  type NodeColor,
  type NodeFontSize,
  type NodeMarker,
  type NodeShape,
  type PdfAnchorRect,
  type PdfViewConfig,
  type Prefs,
  type SectionColor,
  type ViewCardItem,
  type ViewConfig,
  type ViewItem,
  type ViewNodeItem,
  type ViewSectionItem,
  type ViewType,
  type WorkspaceView,
} from '../types';
import {
  normalizeModulePrefs,
} from '../modules';
import {
  normalizeCustomCardTemplates,
} from '../customCardSchema';
import {
  isValidThemeMode,
  normalizeCustomThemes,
} from '../themes';
import {
  orderFromNumber,
  sortByOrder,
} from '../order';
import {
  listTableBlocks,
} from '../richdoc';
import {
  ASSUMED_BOARD_CARD_HEIGHT,
  ASSUMED_BOARD_CARD_WIDTH,
  KNOWN_VIEW_TYPES,
  SECTION_CONTENT_PADDING,
  SECTION_DEFAULT_POS,
  SECTION_MAX_HEIGHT,
  SECTION_MAX_WIDTH,
  SECTION_MIN_HEIGHT,
  SECTION_MIN_POS,
  SECTION_MIN_WIDTH,
  asArray,
  asRecord,
  asString,
  asTimestamp,
  isNonEmptyString,
  nextId,
  normalizeAiPrefs,
  rawShape,
  repairOrders,
  sortLegacy,
  type LegacyHub,
  type LegacyMap,
  type LegacyRef,
  type RawBinding,
  type RawDb,
} from './legacy';
import {
  asFiniteOrNull,
  clampNumber,
  isFiniteNonNegative,
  nextEdgeId,
  normalizeBoardAnchor,
  normalizeBoardEdges,
  normalizeBoardTextNodes,
  normalizeColumnList,
  normalizeColumnMeta,
  normalizeMindmapBoundaries,
  normalizeMindmapRelations,
  normalizeMindmapStyle,
  normalizeMindmapSummaries,
  normalizePropertySchema,
  normalizeSectionColor,
  normalizeSectionPos,
  normalizeSectionSize,
  normalizeViewport,
} from './viewConfig';
import { normalizeCard } from './cards';

// ---------------------------------------------------------------------------
// 主库 / 视图 / 视图项 normalizer
// ---------------------------------------------------------------------------

/** v3.2+：外观主题 / 字体 / 排版 / 简洁模式 / 标签筛选 / 内置扩展模块与模板是浏览偏好，装载时必须保留。 */
function v32PrefsFrom(
  rawPrefs: Record<string, unknown>,
): Pick<
  Prefs,
  | 'language'
  | 'fontMode'
  | 'themeMode'
  | 'editorFontSize'
  | 'headingAlign'
  | 'headingFontSize'
  | 'colorfulHeadings'
  | 'readingWidth'
  | 'uiMode'
  | 'tagFilter'
  | 'modules'
  | 'enableTasksHub'
  | 'enableCalendarView'
  | 'enableFlashcardsReview'
  | 'showTagTreeInSidebar'
  | 'showNotesInSidebarTree'
  | 'showAiInSidebar'
  | 'enableDailyReview'
  | 'enableGraphView'
  | 'enableKnowledgeAtlas'
  | 'enableDatabaseViews'
  | 'customCardTemplates'
  | 'customThemes'
> {
  const modules = normalizeModulePrefs(rawPrefs.modules);
  const customCardTemplates = normalizeCustomCardTemplates(rawPrefs.customCardTemplates);
  const customThemes = normalizeCustomThemes(rawPrefs.customThemes);
  return {
    ...(rawPrefs.language === 'zh' || rawPrefs.language === 'en'
      ? { language: rawPrefs.language }
      : {}),
    ...(rawPrefs.fontMode === 'crystal' || rawPrefs.fontMode === 'system' || rawPrefs.fontMode === 'serif'
      ? { fontMode: rawPrefs.fontMode }
      : {}),
    ...(isValidThemeMode(rawPrefs.themeMode)
      ? { themeMode: rawPrefs.themeMode }
      : {}),
    ...(rawPrefs.editorFontSize === 'sm' ||
    rawPrefs.editorFontSize === 'md' ||
    rawPrefs.editorFontSize === 'lg'
      ? { editorFontSize: rawPrefs.editorFontSize }
      : {}),
    ...(rawPrefs.headingAlign === 'left' || rawPrefs.headingAlign === 'center'
      ? { headingAlign: rawPrefs.headingAlign }
      : {}),
    ...(rawPrefs.headingFontSize === 'sm' ||
    rawPrefs.headingFontSize === 'md' ||
    rawPrefs.headingFontSize === 'lg'
      ? { headingFontSize: rawPrefs.headingFontSize }
      : {}),
    ...(typeof rawPrefs.colorfulHeadings === 'boolean'
      ? { colorfulHeadings: rawPrefs.colorfulHeadings }
      : {}),
    ...(rawPrefs.readingWidth === 'narrow' ||
    rawPrefs.readingWidth === 'standard' ||
    rawPrefs.readingWidth === 'wide'
      ? { readingWidth: rawPrefs.readingWidth }
      : {}),
    ...(rawPrefs.uiMode === 'standard' || rawPrefs.uiMode === 'concise'
      ? { uiMode: rawPrefs.uiMode }
      : {}),
    ...(typeof rawPrefs.tagFilter === 'string' && rawPrefs.tagFilter.trim()
      ? { tagFilter: rawPrefs.tagFilter.trim() }
      : {}),
    ...(modules ? { modules } : {}),
    ...(typeof rawPrefs.enableTasksHub === 'boolean'
      ? { enableTasksHub: rawPrefs.enableTasksHub }
      : {}),
    ...(typeof rawPrefs.enableCalendarView === 'boolean'
      ? { enableCalendarView: rawPrefs.enableCalendarView }
      : {}),
    ...(typeof rawPrefs.enableFlashcardsReview === 'boolean'
      ? { enableFlashcardsReview: rawPrefs.enableFlashcardsReview }
      : {}),
    ...(typeof rawPrefs.showTagTreeInSidebar === 'boolean'
      ? { showTagTreeInSidebar: rawPrefs.showTagTreeInSidebar }
      : {}),
    ...(typeof rawPrefs.showNotesInSidebarTree === 'boolean'
      ? { showNotesInSidebarTree: rawPrefs.showNotesInSidebarTree }
      : {}),
    ...(typeof rawPrefs.showAiInSidebar === 'boolean'
      ? { showAiInSidebar: rawPrefs.showAiInSidebar }
      : {}),
    ...(typeof rawPrefs.enableDailyReview === 'boolean'
      ? { enableDailyReview: rawPrefs.enableDailyReview }
      : {}),
    ...(typeof rawPrefs.enableGraphView === 'boolean'
      ? { enableGraphView: rawPrefs.enableGraphView }
      : {}),
    ...(typeof rawPrefs.enableKnowledgeAtlas === 'boolean'
      ? { enableKnowledgeAtlas: rawPrefs.enableKnowledgeAtlas }
      : {}),
    ...(typeof rawPrefs.enableDatabaseViews === 'boolean'
      ? { enableDatabaseViews: rawPrefs.enableDatabaseViews }
      : {}),
    ...(customCardTemplates ? { customCardTemplates } : {}),
    ...(customThemes ? { customThemes } : {}),
  };
}

/**
 * v10+：库内树状文件夹的宽松修复（支持多层嵌套）。
 * - id 必填且库内唯一；缺 id / 重复直接丢弃（卡片与视图引用的 folderId 会在外层一起清掉）；
 * - parentId 必须指向同库已存在的其它文件夹且不能成环，否则回落顶层（清空 parentId）；
 * - 标题 trim 后为空回落「未命名文件夹」；
 * - sortOrder 重排成合法递增序列（保住原相对顺序）。
 */
function normalizeLibraryFolders(raw: unknown): LibraryFolder[] {
  const used = new Set<string>();
  const folders: LibraryFolder[] = [];
  for (const item of asArray(raw)) {
    const record = asRecord(item);
    const id = asString(record.id, '');
    if (!id || used.has(id)) continue;
    used.add(id);
    const rawParentId = isNonEmptyString(record.parentId) ? record.parentId : undefined;
    folders.push({
      id,
      title: asString(record.title, '').trim() || '未命名文件夹',
      ...(rawParentId && rawParentId !== id ? { parentId: rawParentId } : {}),
      sortOrder: asString(record.sortOrder, ''),
      createdAt: asTimestamp(record.createdAt, Date.now()),
      updatedAt: asTimestamp(record.updatedAt, Date.now()),
    });
  }
  // 丢弃指向不存在文件夹的 parentId，并确定性地断开任何环路
  const parentMap = new Map<string, string | null>();
  for (const folder of folders) {
    const validParent = folder.parentId && used.has(folder.parentId) && folder.parentId !== folder.id
      ? folder.parentId
      : null;
    parentMap.set(folder.id, validParent);
  }
  for (const folder of folders) {
    let cur = parentMap.get(folder.id) ?? null;
    const seen = new Set<string>([folder.id]);
    while (cur) {
      if (seen.has(cur)) {
        parentMap.set(folder.id, null);
        break;
      }
      seen.add(cur);
      cur = parentMap.get(cur) ?? null;
    }
  }
  const cleaned = folders.map((folder) => {
    const parentId = parentMap.get(folder.id) ?? null;
    if (parentId) return { ...folder, parentId };
    const { parentId: _dropped, ...rest } = folder;
    void _dropped;
    return rest;
  });
  return repairOrders(cleaned);
}

function normalizeLibrary(raw: unknown, index: number, fallbackIcon: string): Library {
  const record = asRecord(raw);
  const isSystem = record.id === UNCATEGORIZED_LIB_ID;
  const folders = normalizeLibraryFolders(record.folders);
  const rawId = asString(record.id, '').trim();
  const propertySchema = normalizePropertySchema(record.propertySchema);
  return {
    id: rawId || `lib_mig_${index + 1}`,
    title: isSystem ? '未归类' : asString(record.title, '').trim() || '未命名主库',
    icon: isSystem ? '📥' : asString(record.icon, '').trim() || fallbackIcon,
    ...(isSystem ? { isSystem: true } : {}),
    sortOrder: asString(record.sortOrder, ''),
    ...(folders.length > 0 ? { folders } : {}),
    ...(propertySchema ? { propertySchema } : {}),
    createdAt: asTimestamp(record.createdAt, Date.now()),
  };
}

/**
 * 视图宽松修复（v5）：
 * - 旧 `edges`（v4 `{from,to}[]`）/ `columns`（v4 `string[]`）收进 `config`，输出对象不再保留旧字段；
 * - 白板连线升级成 BoardEdge（补 id / 锚点 / 关系词，重复项与自环丢弃）；
 * - 看板列 trim / 去空 / 去重，空数组不写（读取侧回落默认三列）；
 * - 画布视口（白板 / 导图）校验后保留；zoom 钳到 0.2–3。
 */
function normalizePdfConfig(raw: unknown): PdfViewConfig | undefined {
  const record = asRecord(raw);
  const assetId = asString(record.assetId, '').trim();
  if (!assetId) return undefined;
  const fileName = asString(record.fileName, '').trim() || '文档.pdf';
  const rawCount = typeof record.pageCount === 'number' && Number.isFinite(record.pageCount) ? Math.floor(record.pageCount) : 1;
  const pageCount = Math.max(1, rawCount);
  const rawCurrent =
    typeof record.currentPage === 'number' && Number.isFinite(record.currentPage)
      ? Math.floor(record.currentPage)
      : undefined;
  const currentPage = rawCurrent !== undefined ? Math.min(pageCount, Math.max(1, rawCurrent)) : undefined;
  const fileSize =
    typeof record.fileSize === 'number' && Number.isFinite(record.fileSize) && record.fileSize >= 0
      ? Math.round(record.fileSize)
      : undefined;
  return {
    assetId,
    fileName,
    pageCount,
    ...(fileSize !== undefined ? { fileSize } : {}),
    ...(currentPage !== undefined ? { currentPage } : {}),
  };
}

function normalizeAnchorRect(raw: unknown): PdfAnchorRect | undefined {
  const record = asRecord(raw);
  const x = asFiniteOrNull(record.x);
  const y = asFiniteOrNull(record.y);
  const width = asFiniteOrNull(record.width);
  const height = asFiniteOrNull(record.height);
  if (x === null || y === null || width === null || height === null) return undefined;
  const cx = clampNumber(x, 0, 1);
  const cy = clampNumber(y, 0, 1);
  const cw = clampNumber(width, 0.005, 1);
  const ch = clampNumber(height, 0.005, 1);
  return { x: cx, y: cy, width: cw, height: ch };
}

function normalizeView(raw: unknown, index: number, libraryIds: Set<string>): WorkspaceView | null {
  const record = asRecord(raw);
  const id = asString(record.id, '');
  if (!id) return null;
  const libraryId = asString(record.libraryId, '');
  if (!libraryIds.has(libraryId)) return null;
  const candidate = asString(record.viewType, 'mindmap');
  const viewType: ViewType = KNOWN_VIEW_TYPES.has(candidate as ViewType)
    ? (candidate as ViewType)
    : 'mindmap';
  const configRaw = asRecord(record.config);
  const config: ViewConfig = {};

  if (viewType === 'board') {
    // v5 的 config.edges 是权威数据；只有它不是一个数组时才去读 v4 旧字段 edges（只兜底一次）
    const rawEdges = Array.isArray(configRaw.edges) ? configRaw.edges : record.edges;
    config.edges = normalizeBoardEdges(rawEdges);
    const textNodes = normalizeBoardTextNodes(configRaw.boardTextNodes);
    if (textNodes) config.boardTextNodes = textNodes;
    if (configRaw.boardLocked === true) config.boardLocked = true;
  }

  if (viewType === 'kanban') {
    // v5 的 config.columns 是权威数据；只有它不是一个数组时才去读 v4 旧字段 columns（只兜底一次）
    const rawColumns = Array.isArray(configRaw.columns) ? configRaw.columns : record.columns;
    const columns = normalizeColumnList(rawColumns);
    // 空列不写：读取侧 `viewColumns()` 会回落默认三列
    if (columns.length > 0) config.columns = columns;

    // v3.2+ 看板列元信息
    const effectiveColumns = columns.length > 0 ? columns : viewColumns({ viewType: 'kanban' } as WorkspaceView);
    const columnMeta = normalizeColumnMeta(configRaw.columnMeta, effectiveColumns);
    if (columnMeta) config.columnMeta = columnMeta;
    if (typeof configRaw.kanbanShowCover === 'boolean') config.kanbanShowCover = configRaw.kanbanShowCover;
    const visProps = asArray(configRaw.kanbanVisibleProps).filter((k): k is string => typeof k === 'string' && k.trim().length > 0);
    if (visProps.length > 0) config.kanbanVisibleProps = Array.from(new Set(visProps)).slice(0, 12);
  }

  if (viewType === 'board' || viewType === 'mindmap') {
    const viewport = normalizeViewport(configRaw.viewport);
    if (viewport) config.viewport = viewport;
  }

  // v3.2+ 导图配置：比例、布局、样式、跨分支关联、概要与外框
  if (viewType === 'mindmap') {
    const rawScale = configRaw.mindmapCardScale;
    if (typeof rawScale === 'number' && Number.isFinite(rawScale)) {
      config.mindmapCardScale = Math.round(
        Math.min(MINDMAP_CARD_SCALE_MAX, Math.max(MINDMAP_CARD_SCALE_MIN, rawScale)) * 100,
      ) / 100;
    }
    const rawLayout = configRaw.mindmapLayout;
    if (typeof rawLayout === 'string' && (MINDMAP_LAYOUT_MODES as readonly string[]).includes(rawLayout)) {
      config.mindmapLayout = rawLayout as MindmapLayoutMode;
    }
    const mindmapStyle = normalizeMindmapStyle(configRaw.mindmapStyle);
    if (mindmapStyle) config.mindmapStyle = mindmapStyle;
    const mindmapRelations = normalizeMindmapRelations(configRaw.mindmapRelations);
    if (mindmapRelations) config.mindmapRelations = mindmapRelations;
    const mindmapSummaries = normalizeMindmapSummaries(configRaw.mindmapSummaries);
    if (mindmapSummaries) config.mindmapSummaries = mindmapSummaries;
    const mindmapBoundaries = normalizeMindmapBoundaries(configRaw.mindmapBoundaries);
    if (mindmapBoundaries) config.mindmapBoundaries = mindmapBoundaries;
  }

  // v3.3 PDF 视图配置：缺少 assetId 时说明是坏视图，直接丢弃避免破坏不变量
  if (viewType === 'pdf') {
    const pdf = normalizePdfConfig(configRaw.pdf);
    if (!pdf) return null;
    config.pdf = pdf;
  }

  const rawFolderId = isNonEmptyString(record.folderId) ? record.folderId : undefined;
  return {
    id,
    libraryId,
    ...(rawFolderId ? { folderId: rawFolderId } : {}),
    title: asString(record.title, '').trim() || '未命名视图',
    viewType,
    sortOrder: asString(record.sortOrder, '') || orderFromNumber(orderIndexSeed(index)),
    ...(Object.keys(config).length > 0 ? { config } : {}),
    createdAt: asTimestamp(record.createdAt, Date.now()),
    updatedAt: asTimestamp(record.updatedAt, Date.now()),
  };
}

/** Section 视图项：只属于白板；标题 / 坐标 / 尺寸 / 色板全部收敛到合法值；保留嵌套 parentItemId 与锁定态。 */
function normalizeSectionItem(
  record: Record<string, unknown>,
  base: { id: string; viewId: string; sortOrder: string; createdAt: number; updatedAt: number },
): ViewSectionItem {
  const parentItemId = isNonEmptyString(record.parentItemId) ? record.parentItemId : null;
  return {
    ...base,
    itemKind: 'section',
    title: asString(record.title, '').trim() || '分区',
    posX: normalizeSectionPos(record.posX),
    posY: normalizeSectionPos(record.posY),
    width: normalizeSectionSize(record.width, DEFAULT_SECTION_WIDTH, SECTION_MIN_WIDTH, SECTION_MAX_WIDTH),
    height: normalizeSectionSize(record.height, DEFAULT_SECTION_HEIGHT, SECTION_MIN_HEIGHT, SECTION_MAX_HEIGHT),
    color: normalizeSectionColor(record.color),
    parentItemId,
    ...(record.locked === true ? { locked: true } : {}),
    ...(record.collapsed === true ? { collapsed: true } : {}),
  };
}

/** 单条视图项（还不做跨项约束修复）。v5 起支持白板 Section。 */
function normalizeViewItem(
  raw: unknown,
  view: WorkspaceView,
  cardIds: Set<string>,
): ViewItem | null {
  const record = asRecord(raw);
  const id = asString(record.id, '');
  const viewId = asString(record.viewId, '');
  if (!id || viewId !== view.id) return null;
  const itemKind = asString(record.itemKind, '');
  const base = {
    id,
    viewId,
    sortOrder: asString(record.sortOrder, '') || orderFromNumber(orderIndexSeed(0)),
    createdAt: asTimestamp(record.createdAt, Date.now()),
    updatedAt: asTimestamp(record.updatedAt, Date.now()),
  };

  // v5：白板 Section 分区框（其它视图形态没有 section，直接丢弃）
  if (itemKind === 'section') {
    return view.viewType === 'board' ? normalizeSectionItem(record, base) : null;
  }

  const cardId = asString(record.cardId, '');
  const parentItemId = isNonEmptyString(record.parentItemId) ? record.parentItemId : undefined;

  if (itemKind === 'node' && view.viewType === 'mindmap') {
    const rawColor = record.color;
    const color =
      typeof rawColor === 'string' && (NODE_COLORS as readonly string[]).includes(rawColor)
        ? (rawColor as NodeColor)
        : undefined;
    const rawShape = record.shape;
    const shape =
      typeof rawShape === 'string' && (NODE_SHAPES as readonly string[]).includes(rawShape)
        ? (rawShape as NodeShape)
        : undefined;
    const rawFontSize = record.fontSize;
    const fontSize =
      typeof rawFontSize === 'string' && (NODE_FONT_SIZES as readonly string[]).includes(rawFontSize)
        ? (rawFontSize as NodeFontSize)
        : undefined;
    const rawMarker = record.marker;
    const marker =
      typeof rawMarker === 'string' && (NODE_MARKERS as readonly string[]).includes(rawMarker)
        ? (rawMarker as NodeMarker)
        : undefined;
    const rawFreeOffset = asRecord(record.freeOffset);
    const fx = asFiniteOrNull(rawFreeOffset.x);
    const fy = asFiniteOrNull(rawFreeOffset.y);
    const freeOffset =
      parentItemId && fx !== null && fy !== null && (Math.round(fx) !== 0 || Math.round(fy) !== 0)
        ? {
            x: Math.round(clampNumber(fx, -4000, 4000)),
            y: Math.round(clampNumber(fy, -4000, 4000)),
          }
        : undefined;
    const freeSide =
      parentItemId && (record.freeSide === 'left' || record.freeSide === 'right')
        ? record.freeSide
        : undefined;
    const markers = asArray(record.markers).filter(
      (m): m is NodeMarker => typeof m === 'string' && (NODE_MARKERS as readonly string[]).includes(m),
    );
    const uniqueMarkers = markers.length > 0 ? Array.from(new Set(markers)).slice(0, 6) : undefined;
    const task = record.task === 'todo' || record.task === 'done' ? record.task : undefined;
    const note = isNonEmptyString(record.note) ? record.note.trim().slice(0, 2000) : undefined;
    const labels = asArray(record.labels)
      .filter((l): l is string => typeof l === 'string' && l.trim().length > 0)
      .map((l) => l.trim().slice(0, 24));
    const uniqueLabels = labels.length > 0 ? Array.from(new Set(labels)).slice(0, 8) : undefined;
    const callout = isNonEmptyString(record.callout) ? record.callout.trim().slice(0, 120) : undefined;
    const hyperlink = isNonEmptyString(record.hyperlink) ? record.hyperlink.trim().slice(0, 500) : undefined;
    const isFloating = record.isFloating === true && !parentItemId ? true : undefined;
    const rawFloatingPos = asRecord(record.floatingPos);
    const flx = asFiniteOrNull(rawFloatingPos.x);
    const fly = asFiniteOrNull(rawFloatingPos.y);
    const floatingPos =
      isFloating && flx !== null && fly !== null
        ? { x: Math.round(clampNumber(flx, -8000, 8000)), y: Math.round(clampNumber(fly, -8000, 8000)) }
        : undefined;
    const structure =
      typeof record.structure === 'string' && (MINDMAP_LAYOUT_MODES as readonly string[]).includes(record.structure)
        ? (record.structure as MindmapLayoutMode)
        : undefined;
    const node: ViewNodeItem = {
      ...base,
      itemKind: 'node',
      parentItemId: parentItemId ?? null,
      title: asString(record.title, '').trim() || '未命名分支',
      ...(record.isCollapsed === true ? { isCollapsed: true } : {}),
      ...(color ? { color } : {}),
      ...(shape ? { shape } : {}),
      ...(fontSize ? { fontSize } : {}),
      ...(record.bold === true ? { bold: true } : {}),
      ...(record.italic === true ? { italic: true } : {}),
      ...(record.strike === true ? { strike: true } : {}),
      ...(marker ? { marker } : {}),
      ...(uniqueMarkers ? { markers: uniqueMarkers } : {}),
      ...(task ? { task } : {}),
      ...(note ? { note } : {}),
      ...(uniqueLabels ? { labels: uniqueLabels } : {}),
      ...(callout ? { callout } : {}),
      ...(hyperlink ? { hyperlink } : {}),
      ...(isFloating ? { isFloating: true } : {}),
      ...(floatingPos ? { floatingPos } : {}),
      ...(structure ? { structure } : {}),
      ...(freeOffset ? { freeOffset } : {}),
      ...(freeSide ? { freeSide } : {}),
    };
    return node;
  }

  if (itemKind === 'card' && cardIds.has(cardId)) {
    const cardItem: ViewCardItem = {
      ...base,
      itemKind: 'card',
      cardId,
    };
    if (view.viewType === 'mindmap') {
      if (parentItemId) cardItem.parentItemId = parentItemId;
      if (record.displayMode === 'compact' || record.displayMode === 'full') {
        cardItem.displayMode = record.displayMode;
      }
      return cardItem;
    }
    if (view.viewType === 'board') {
      if (isFiniteNonNegative(record.posX)) cardItem.posX = record.posX;
      if (isFiniteNonNegative(record.posY)) cardItem.posY = record.posY;
      if (
        record.displayMode === 'folded' ||
        record.displayMode === 'compact' ||
        record.displayMode === 'full'
      ) {
        cardItem.displayMode = record.displayMode;
      }
      if (typeof record.width === 'number' && Number.isFinite(record.width)) {
        cardItem.width = Math.round(clampNumber(record.width, BOARD_CARD_MIN_WIDTH, BOARD_CARD_MAX_WIDTH));
      }
      if (typeof record.cardColor === 'string' && (SECTION_COLORS as readonly string[]).includes(record.cardColor)) {
        cardItem.cardColor = record.cardColor as SectionColor;
      }
      if (record.locked === true) cardItem.locked = true;
      // clusterTag 是 v4 旧字段：先留着，等 `migrateClusterTagsToSections` 聚成 Section 后再删
      if (isNonEmptyString(record.clusterTag)) cardItem.clusterTag = record.clusterTag;
      // 指向 Section 的挂载先收下，`repairViewItems` 里再校验 Section 是否真的存在
      if (parentItemId) cardItem.parentItemId = parentItemId;
      return cardItem;
    }
    if (view.viewType === 'pdf') {
      const maxPage = view.config?.pdf?.pageCount ?? 1;
      if (typeof record.page === 'number' && Number.isFinite(record.page)) {
        cardItem.page = Math.min(maxPage, Math.max(1, Math.floor(record.page)));
      }
      const rect = normalizeAnchorRect(record.anchorRect);
      if (rect) cardItem.anchorRect = rect;
      if (
        record.highlightColor === 'amber' ||
        record.highlightColor === 'jade' ||
        record.highlightColor === 'accent' ||
        record.highlightColor === 'rose'
      ) {
        cardItem.highlightColor = record.highlightColor;
      }
      return cardItem;
    }
    // kanban：列定义读 config.columns，缺省回落默认三列
    const columns = viewColumns(view);
    const columnKey = isNonEmptyString(record.columnKey) && columns.includes(record.columnKey)
      ? record.columnKey
      : columns[0];
    cardItem.columnKey = columnKey;
    // v3.2：待办列的完成时刻（非待办列 / 非法值丢弃；最终由 ops.normalizeViewItems 再兜一层）
    if (isTodoColumn(view, columnKey) && typeof record.doneAt === 'number' && Number.isFinite(record.doneAt) && record.doneAt > 0) {
      cardItem.doneAt = record.doneAt;
    }
    return cardItem;
  }

  return null;
}

/**
 * 白板项修复（v5+）：
 * - 只保留 section / card（node 属于导图，混进白板直接丢）；
 * - Section 嵌套关系：parentItemId 必须指向同视图另一 Section、不成环、深度 ≤ SECTION_MAX_DEPTH，否则归顶层；
 * - 卡片 `parentItemId` 必须命中本视图的 Section，否则清空归属（卡片留在白板上当自由卡）；
 * - 整视图排序键重排保序。
 */
function repairBoardItems(items: readonly ViewItem[]): ViewItem[] {
  const rawSections = items.filter(isViewSectionItem);
  const sectionById = new Map(rawSections.map((section) => [section.id, section]));
  const sections: ViewSectionItem[] = rawSections.map((section) => {
    const pid = section.parentItemId;
    if (!pid) return section.parentItemId === null ? section : { ...section, parentItemId: null };
    if (pid === section.id || !sectionById.has(pid)) {
      return { ...section, parentItemId: null };
    }
    const visited = new Set<string>([section.id]);
    let cursor: string | null | undefined = pid;
    let depth = 1;
    let valid = true;
    while (cursor) {
      if (visited.has(cursor)) {
        valid = false;
        break;
      }
      visited.add(cursor);
      depth += 1;
      if (depth > SECTION_MAX_DEPTH) {
        valid = false;
        break;
      }
      cursor = sectionById.get(cursor)?.parentItemId;
    }
    return valid ? section : { ...section, parentItemId: null };
  });
  const sectionIds = new Set(sections.map((section) => section.id));
  const cards: ViewCardItem[] = [];
  for (const item of items) {
    if (!isViewCardItem(item)) continue;
    if (!item.parentItemId || sectionIds.has(item.parentItemId)) {
      cards.push(item);
      continue;
    }
    // 指向不存在的 Section（或导图分支）：清空归属，卡片不自带坏指针
    const { parentItemId: _invalidParent, ...rest } = item;
    cards.push(rest);
  }
  return repairOrders([...sections, ...cards]);
}

/**
 * 修复一个视图的 viewItems：去重、修正悬空、补齐导图根、排序键去重。
 * 返回该视图下合法的项（调用方负责写回 db）。
 */
function repairViewItems(
  view: WorkspaceView,
  rawItems: ViewItem[],
  cardIds: Set<string>,
  libraryTitle: string,
): ViewItem[] {
  const usedIds = new Set<string>();
  const items: ViewItem[] = [];
  for (const item of rawItems) {
    if (usedIds.has(item.id)) continue;
    // 同一张卡在同一视图最多出现一次
    if (
      item.itemKind === 'card' &&
      items.some((existing) => existing.itemKind === 'card' && existing.cardId === item.cardId)
    ) {
      continue;
    }
    usedIds.add(item.id);
    items.push(item);
  }

  // 白板：section + card（node 一律丢弃）；看板 / PDF：只有 card
  if (view.viewType === 'board') return repairBoardItems(items);
  if (view.viewType === 'pdf') {
    return repairOrders(
      items
        .filter((item): item is ViewCardItem => item.itemKind === 'card')
        .map((item) => {
          const {
            parentItemId: _ignoredParent,
            clusterTag: _ignoredTag,
            columnKey: _ignoredColumn,
            doneAt: _ignoredDoneAt,
            ...rest
          } = item;
          return rest;
        }),
    );
  }
  if (view.viewType === 'kanban') {
    return repairOrders(
      items
        .filter((item): item is ViewCardItem => item.itemKind === 'card')
        .map((item) => {
          // 看板没有 Section / 聚类标签这类空间归属，脏数据里带的字段直接摘掉
          const { parentItemId: _ignoredParent, clusterTag: _ignoredTag, ...rest } = item;
          return rest;
        }),
    );
  }

  // --- 导图：先修节点树（保留 1 个中心根 + 0..N 个自由主题根）---
  const nodes = items.filter((item): item is ViewNodeItem => item.itemKind === 'node');
  const cards = items.filter((item): item is ViewCardItem => item.itemKind === 'card');
  const byId = new Map(nodes.map((node) => [node.id, node]));

  let root = sortByOrder(nodes.filter((node) => !node.parentItemId && !node.isFloating))[0];
  if (!root) {
    const id = nextId('vi_root', usedIds);
    root = {
      id,
      viewId: view.id,
      itemKind: 'node',
      parentItemId: null,
      title: libraryTitle || view.title,
      sortOrder: orderFromNumber(orderIndexSeed(0)),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    byId.set(id, root);
  }

  // 多余非自由根 / 悬空父 / 成环 → 挂到中心根下（自由主题根保留 parentItemId = null）
  const attachToRoot = (node: ViewNodeItem) => {
    const { isFloating: _f, floatingPos: _fp, ...rest } = node;
    void _f;
    void _fp;
    byId.set(node.id, { ...rest, parentItemId: root!.id });
  };
  for (const node of nodes) {
    if (node.id === root.id) continue;
    if (!node.parentItemId) {
      if (node.isFloating) continue;
      attachToRoot(node);
      continue;
    }
    if (!byId.has(node.parentItemId)) {
      attachToRoot(node);
    }
  }
  const parentOf = new Map<string, string | null>();
  for (const node of byId.values()) parentOf.set(node.id, node.parentItemId);
  for (const node of byId.values()) {
    let cursor = node.parentItemId;
    let hops = 0;
    while (cursor && cursor !== root!.id) {
      hops += 1;
      if (cursor === node.id || hops > byId.size + 1) {
        byId.set(node.id, { ...node, parentItemId: root!.id });
        break;
      }
      cursor = parentOf.get(cursor) ?? null;
    }
  }

  // 兄弟分组重排 sortOrder
  const nodeGroups = new Map<string, ViewNodeItem[]>();
  for (const node of byId.values()) {
    const key = node.parentItemId ?? '__root__';
    const bucket = nodeGroups.get(key);
    if (bucket) bucket.push(node);
    else nodeGroups.set(key, [node]);
  }
  const orderedNodes: ViewNodeItem[] = [];
  for (const group of nodeGroups.values()) {
    for (const node of repairOrders(group)) {
      orderedNodes.push(node);
      byId.set(node.id, node);
    }
  }

  // 卡片：父节点必须存在；排序键按父分组合法化
  const nodeIds = new Set(byId.keys());
  const fixedCards = cards.map((card) => {
    const parentItemId =
      card.parentItemId && nodeIds.has(card.parentItemId) ? card.parentItemId : root!.id;
    return { ...card, parentItemId };
  });
  const cardGroups = new Map<string, ViewCardItem[]>();
  for (const card of fixedCards) {
    const key = card.parentItemId ?? '__root__';
    const bucket = cardGroups.get(key);
    if (bucket) bucket.push(card);
    else cardGroups.set(key, [card]);
  }
  const orderedCards: ViewCardItem[] = [];
  for (const group of cardGroups.values()) orderedCards.push(...repairOrders(group));

  return [...orderedNodes, ...orderedCards];
}

/**
 * v4 `clusterTag` → v5 Section 迁移（幂等）。
 *
 * 白板上仍带非空 `clusterTag` 的卡片按 tag（trim 后）分组，每组生成一个 Section：
 * - 分区左上角 = 组内卡片包围盒左上角 - `SECTION_PADDING`（不小于 12）；
 * - 分区宽高至少覆盖组内卡片右下角 + 24 留白，且不低于默认 320×240；
 * - 色板按 `SECTION_COLORS` 轮转；分区 `sortOrder` 取组内首项的排序键；
 * - 组内卡片 `parentItemId` 指向新 Section，`clusterTag` 字段从卡片上删掉（v5 不再落盘该字段）。
 *
 * 没有 clusterTag 时 no-op；id 按已用集合确定性生成，同一个库重复迁移结果稳定。
 */
export function migrateClusterTagsToSections(
  view: WorkspaceView,
  items: readonly ViewItem[],
  usedIds: Set<string>,
): ViewItem[] {
  if (view.viewType !== 'board') return [...items];

  const kept: ViewItem[] = [];
  const cards: ViewCardItem[] = [];
  for (const item of items) {
    if (isViewCardItem(item)) cards.push(item);
    else kept.push(item);
  }

  const groups = new Map<string, ViewCardItem[]>();
  const strippedCards: ViewCardItem[] = [];
  let hadClusterTag = false;
  for (const card of cards) {
    const { clusterTag, ...rest } = card;
    if (typeof clusterTag === 'string') hadClusterTag = true;
    strippedCards.push(rest);
    const tag = typeof clusterTag === 'string' ? clusterTag.trim() : '';
    if (!tag) continue;
    const bucket = groups.get(tag);
    if (bucket) bucket.push(rest);
    else groups.set(tag, [rest]);
  }
  // 没有 clusterTag 就完全不动（幂等）；只有空 tag 也要把字段清干净
  if (!hadClusterTag) return [...items];
  if (groups.size === 0) return [...kept, ...strippedCards];

  const sectionByCard = new Map<string, string>();
  const sections: ViewSectionItem[] = [];
  let colorIndex = 0;
  for (const [tag, groupCards] of groups) {
    const sectionId = nextId('sec', usedIds);
    // 组内坐标：缺省 24（与 normalizeViewItem 同口径）；包围盒右下按假定卡片尺寸算
    const rects = groupCards.map((card) => ({
      x: isFiniteNonNegative(card.posX) ? card.posX : SECTION_DEFAULT_POS,
      y: isFiniteNonNegative(card.posY) ? card.posY : SECTION_DEFAULT_POS,
    }));
    const minX = Math.min(...rects.map((rect) => rect.x));
    const minY = Math.min(...rects.map((rect) => rect.y));
    const maxRight = Math.max(...rects.map((rect) => rect.x + ASSUMED_BOARD_CARD_WIDTH));
    const maxBottom = Math.max(...rects.map((rect) => rect.y + ASSUMED_BOARD_CARD_HEIGHT));
    const posX = Math.max(SECTION_MIN_POS, minX - SECTION_PADDING);
    const posY = Math.max(SECTION_MIN_POS, minY - SECTION_PADDING);
    const first = groupCards[0];
    const timestamp = first?.createdAt ?? Date.now();
    sections.push({
      id: sectionId,
      viewId: view.id,
      itemKind: 'section',
      title: tag,
      posX,
      posY,
      width: normalizeSectionSize(
        maxRight + SECTION_CONTENT_PADDING - posX,
        DEFAULT_SECTION_WIDTH,
        SECTION_MIN_WIDTH,
        SECTION_MAX_WIDTH,
      ),
      height: normalizeSectionSize(
        maxBottom + SECTION_CONTENT_PADDING - posY,
        DEFAULT_SECTION_HEIGHT,
        SECTION_MIN_HEIGHT,
        SECTION_MAX_HEIGHT,
      ),
      color: SECTION_COLORS[colorIndex % SECTION_COLORS.length],
      parentItemId: null,
      sortOrder: first?.sortOrder ?? orderFromNumber(orderIndexSeed(0)),
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    colorIndex += 1;
    for (const card of groupCards) sectionByCard.set(card.id, sectionId);
  }

  const nextCards = strippedCards.map((card) => {
    const sectionId = sectionByCard.get(card.id);
    return sectionId ? { ...card, parentItemId: sectionId } : card;
  });
  return [...kept, ...nextCards, ...sections];
}

/**
 * 视图配置收口（v5）：
 * - 白板：只保留本视图卡片项之间的合法连线（去悬空 / 自环 / 无序重复），id 去重补全；
 *   始终写 `config.edges`（哪怕空数组），UI 不必处理 undefined；
 * - 看板：config 只留 columns + v3.2 的 columnMeta（待办列）；
 * - 导图：config 只留 viewport + v3.2 的 mindmapCardScale；不属于该形态的字段一律摘掉。
 */
export function repairEdges(view: WorkspaceView, items: readonly ViewItem[]): WorkspaceView {
  if (view.viewType === 'kanban') {
    const columns = normalizeColumnList(view.config?.columns);
    const effectiveColumns = columns.length > 0 ? columns : viewColumns({ viewType: 'kanban' } as WorkspaceView);
    const columnMeta = normalizeColumnMeta(view.config?.columnMeta, effectiveColumns);
    const visProps = Array.isArray(view.config?.kanbanVisibleProps)
      ? Array.from(new Set(view.config.kanbanVisibleProps.filter((k) => typeof k === 'string' && k.trim()))).slice(0, 12)
      : undefined;
    return withConfig(view, {
      ...(columns.length > 0 ? { columns } : {}),
      ...(columnMeta ? { columnMeta } : {}),
      ...(typeof view.config?.kanbanShowCover === 'boolean' ? { kanbanShowCover: view.config.kanbanShowCover } : {}),
      ...(visProps && visProps.length > 0 ? { kanbanVisibleProps: visProps } : {}),
    });
  }

  if (view.viewType === 'mindmap') {
    const viewport = normalizeViewport(view.config?.viewport);
    const rawScale = view.config?.mindmapCardScale;
    const cardScale =
      typeof rawScale === 'number' && Number.isFinite(rawScale)
        ? Math.round(Math.min(MINDMAP_CARD_SCALE_MAX, Math.max(MINDMAP_CARD_SCALE_MIN, rawScale)) * 100) / 100
        : undefined;
    const rawLayout = view.config?.mindmapLayout;
    const mindmapLayout =
      typeof rawLayout === 'string' && (MINDMAP_LAYOUT_MODES as readonly string[]).includes(rawLayout)
        ? (rawLayout as MindmapLayoutMode)
        : undefined;
    const mindmapStyle = normalizeMindmapStyle(view.config?.mindmapStyle);
    const nodeIds = new Set(
      items
        .filter((item): item is ViewNodeItem => item.viewId === view.id && item.itemKind === 'node')
        .map((item) => item.id),
    );
    const mindmapRelations = normalizeMindmapRelations(view.config?.mindmapRelations, nodeIds);
    const mindmapSummaries = normalizeMindmapSummaries(view.config?.mindmapSummaries, nodeIds);
    const mindmapBoundaries = normalizeMindmapBoundaries(view.config?.mindmapBoundaries, nodeIds);
    return withConfig(view, {
      ...(viewport ? { viewport } : {}),
      ...(cardScale !== undefined ? { mindmapCardScale: cardScale } : {}),
      ...(mindmapLayout ? { mindmapLayout } : {}),
      ...(mindmapStyle ? { mindmapStyle } : {}),
      ...(mindmapRelations ? { mindmapRelations } : {}),
      ...(mindmapSummaries ? { mindmapSummaries } : {}),
      ...(mindmapBoundaries ? { mindmapBoundaries } : {}),
    });
  }

  if (view.viewType === 'pdf') {
    const pdf = normalizePdfConfig(view.config?.pdf);
    const viewport = normalizeViewport(view.config?.viewport);
    return withConfig(view, {
      ...(pdf ? { pdf } : {}),
      ...(viewport ? { viewport } : {}),
    });
  }

  if (view.viewType !== 'board') {
    const viewport = normalizeViewport(view.config?.viewport);
    return withConfig(view, viewport ? { viewport } : undefined);
  }

  const cardItemIds = new Set(
    items
      .filter(
        (item): item is ViewCardItem =>
          item.viewId === view.id && item.itemKind === 'card',
      )
      .map((item) => item.id),
  );
  const edges: BoardEdge[] = [];
  const usedIds = new Set<string>();
  const seenPairs = new Set<string>();
  for (const edge of view.config?.edges ?? []) {
    if (!cardItemIds.has(edge.fromItemId) || !cardItemIds.has(edge.toItemId)) continue;
    if (edge.fromItemId === edge.toItemId) continue;
    const pairKey = [edge.fromItemId, edge.toItemId].sort().join('::');
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    const id = edge.id && !usedIds.has(edge.id) ? edge.id : nextEdgeId(usedIds);
    usedIds.add(id);
    const fromAnchor = normalizeBoardAnchor(edge.fromAnchor);
    const toAnchor = normalizeBoardAnchor(edge.toAnchor);
    const label = typeof edge.label === 'string' ? edge.label.trim().slice(0, 24) : '';
    const style =
      typeof edge.style === 'string' && (BOARD_EDGE_STYLES as readonly string[]).includes(edge.style)
        ? edge.style
        : undefined;
    const arrow =
      typeof edge.arrow === 'string' && (BOARD_EDGE_ARROWS as readonly string[]).includes(edge.arrow)
        ? edge.arrow
        : undefined;
    const color =
      typeof edge.color === 'string' && (SECTION_COLORS as readonly string[]).includes(edge.color)
        ? edge.color
        : undefined;
    edges.push({
      id,
      fromItemId: edge.fromItemId,
      toItemId: edge.toItemId,
      ...(fromAnchor ? { fromAnchor } : {}),
      ...(toAnchor ? { toAnchor } : {}),
      ...(label ? { label } : {}),
      ...(style && style !== 'curve' ? { style } : {}),
      ...(edge.dashed === true ? { dashed: true } : {}),
      ...(arrow && arrow !== 'end' ? { arrow } : {}),
      ...(color ? { color } : {}),
    });
  }
  const viewport = normalizeViewport(view.config?.viewport);
  const boardTextNodes = normalizeBoardTextNodes(view.config?.boardTextNodes);
  return withConfig(view, {
    edges,
    ...(boardTextNodes ? { boardTextNodes } : {}),
    ...(viewport ? { viewport } : {}),
    ...(view.config?.boardLocked === true ? { boardLocked: true } : {}),
  });
}

/** 写回 config：空配置则把 config 字段整个摘掉，落盘数据保持干净。 */
function withConfig(view: WorkspaceView, config: ViewConfig | undefined): WorkspaceView {
  if (config && Object.keys(config).length > 0) return { ...view, config };
  const { config: _ignored, ...rest } = view;
  return rest;
}

/** 只用于给缺失 sortOrder 的项补一个确定性的合法键。 */
function orderIndexSeed(index: number): number {
  // ORDER_START 的近似锚点：62^6；这里只要求 8 位合法递增
  return 62 ** 6 + index * 62 ** 3;
}

// ---------------------------------------------------------------------------
// v3 → v4：旧导图 / 专题 / 引用合成为主库 + 视图项
// ---------------------------------------------------------------------------

export function migrateLegacyV3(raw: RawDb, usedCardIds: Set<string>): {
  libraries: Library[];
  views: WorkspaceView[];
  viewItems: ViewItem[];
  cards: Card[];
  bindings: CardBinding[];
  prefs: Prefs;
} {
  const timestamp = Date.now();
  const legacyMaps = asArray(raw.maps)
    .map((item) => asRecord(item) as LegacyMap)
    .filter((map): map is LegacyMap & { id: string } => isNonEmptyString(map.id));
  const legacyHubs = asArray(raw.hubs)
    .map((item) => asRecord(item) as LegacyHub)
    .filter((hub) => isNonEmptyString(hub.id) && isNonEmptyString(hub.mapId));
  const legacyRefs = asArray(raw.refs)
    .map((item) => asRecord(item) as LegacyRef)
    .filter((ref) => isNonEmptyString(ref.hubId) && isNonEmptyString(ref.cardId));

  const cards = asArray(raw.cards)
    .map((item, index) => normalizeCard(item, index, usedCardIds))
    .filter((card): card is Card => card !== null);
  const cardIds = new Set(cards.map((card) => card.id));

  // ---- 主库：一张导图一个库 ----
  const usedLibraryIds = new Set<string>();
  const libraries: Library[] = [];
  const mapToLibrary = new Map<string, Library>();
  for (const map of sortLegacy(legacyMaps)) {
    let id = `lib_${map.id}`;
    let suffix = 2;
    while (usedLibraryIds.has(id)) id = `lib_${map.id}_${suffix++}`;
    usedLibraryIds.add(id);
    const library: Library = {
      id,
      title: asString(map.title, '').trim() || '未命名主库',
      icon: asString(map.icon, '').trim() || '📚',
      sortOrder: asString(map.sortOrder, '') || orderFromNumber(orderIndexSeed(libraries.length)),
      createdAt: asTimestamp(map.createdAt, timestamp),
    };
    libraries.push(library);
    mapToLibrary.set(map.id, library);
  }

  // ---- 视图：一张导图一个导图视图 ----
  // 系统库「未归类」始终存在：旧库里没有引用任何导图的卡都要落到这里。
  if (!libraries.some((library) => library.id === UNCATEGORIZED_LIB_ID)) {
    libraries.unshift({
      id: UNCATEGORIZED_LIB_ID,
      title: '未归类',
      icon: '📥',
      isSystem: true,
      sortOrder: orderFromNumber(1),
      createdAt: timestamp,
    });
    usedLibraryIds.add(UNCATEGORIZED_LIB_ID);
  }

  // 旧 sortOrder 可能重复 / 非法：统一重排一遍（保住相对顺序），并把 map → library 引用换成新对象
  {
    const repaired = repairOrders(libraries);
    libraries.length = 0;
    libraries.push(...repaired);
    for (const [mapId, library] of [...mapToLibrary.entries()]) {
      const updated = libraries.find((item) => item.id === library.id);
      if (updated) mapToLibrary.set(mapId, updated);
    }
  }

  const usedViewIds = new Set<string>();
  const views: WorkspaceView[] = [];
  const mapToView = new Map<string, WorkspaceView>();
  for (const map of sortLegacy(legacyMaps)) {
    const library = mapToLibrary.get(map.id);
    if (!library) continue;
    let id = `view_${map.id}`;
    let suffix = 2;
    while (usedViewIds.has(id)) id = `view_${map.id}_${suffix++}`;
    usedViewIds.add(id);
    const view: WorkspaceView = {
      id,
      libraryId: library.id,
      title: library.title,
      viewType: 'mindmap',
      sortOrder: library.sortOrder,
      createdAt: library.createdAt,
      updatedAt: timestamp,
    };
    views.push(view);
    mapToView.set(map.id, view);
  }

  // ---- 导图分支：hub → view node ----
  const usedItemIds = new Set<string>();
  const nodesByMap = new Map<string, ViewNodeItem[]>();
  for (const hub of sortLegacy(legacyHubs)) {
    const mapId = hub.mapId as string;
    const view = mapToView.get(mapId);
    if (!view) continue;
    const node: ViewNodeItem = {
      id: `vi_${hub.id}`,
      viewId: view.id,
      itemKind: 'node',
      parentItemId:
        isNonEmptyString(hub.parentId) && legacyHubs.some((item) => item.id === hub.parentId)
          ? `vi_${hub.parentId}`
          : null,
      title: asString(hub.title, '').trim() || '未命名分支',
      ...(hub.isCollapsed === true ? { isCollapsed: true } : {}),
      sortOrder: asString(hub.sortOrder, '') || orderFromNumber(orderIndexSeed(0)),
      createdAt: asTimestamp(hub.createdAt, timestamp),
      updatedAt: asTimestamp(hub.updatedAt, timestamp),
    };
    if (usedItemIds.has(node.id)) continue;
    usedItemIds.add(node.id);
    const bucket = nodesByMap.get(mapId);
    if (bucket) bucket.push(node);
    else nodesByMap.set(mapId, [node]);
  }

  // ---- 卡片主库：最早被引用（按导图顺序，再按引用顺序） ----
  const mapRank = new Map(
    sortLegacy(legacyMaps).map((map, index) => [map.id, index] as const),
  );
  const hubToMap = new Map<string, string>();
  for (const hub of legacyHubs) {
    if (isNonEmptyString(hub.id) && isNonEmptyString(hub.mapId)) hubToMap.set(hub.id, hub.mapId);
  }
  const primaryRefByCard = new Map<string, { mapRank: number; refRank: number; mapId: string }>();
  const orderedRefs = sortLegacy(legacyRefs);
  for (const ref of orderedRefs) {
    const cardId = ref.cardId as string;
    const mapId = hubToMap.get(ref.hubId as string);
    if (!mapId) continue;
    const rank = mapRank.get(mapId) ?? Number.MAX_SAFE_INTEGER;
    const refRank = orderedRefs.indexOf(ref);
    const current = primaryRefByCard.get(cardId);
    if (
      !current ||
      rank < current.mapRank ||
      (rank === current.mapRank && refRank < current.refRank)
    ) {
      primaryRefByCard.set(cardId, { mapRank: rank, refRank, mapId });
    }
  }
  const cardLibraryId = new Map<string, string>();
  for (const card of cards) {
    const primary = primaryRefByCard.get(card.id);
    const library = primary ? mapToLibrary.get(primary.mapId) : undefined;
    cardLibraryId.set(card.id, library?.id ?? UNCATEGORIZED_LIB_ID);
  }

  // ---- 引用：ref → view card item ----
  const refsByMap = new Map<string, LegacyRef[]>();
  for (const ref of legacyRefs) {
    const mapId = hubToMap.get(ref.hubId as string);
    if (!mapId) continue;
    const bucket = refsByMap.get(mapId);
    if (bucket) bucket.push(ref);
    else refsByMap.set(mapId, [ref]);
  }
  const cardItemsByMap = new Map<string, ViewCardItem[]>();
  for (const [mapId, refs] of refsByMap) {
    const view = mapToView.get(mapId);
    if (!view) continue;
    const cardItems: ViewCardItem[] = [];
    const mountedCards = new Set<string>();
    for (const ref of sortLegacy(refs)) {
      const cardId = ref.cardId as string;
      if (!cardIds.has(cardId) || mountedCards.has(cardId)) continue;
      mountedCards.add(cardId);
      let id = `vi_${mapId}_${String(ref.hubId)}_${cardId}`;
      let suffix = 2;
      while (usedItemIds.has(id)) id = `${id}_${suffix++}`;
      usedItemIds.add(id);
      const cardItem: ViewCardItem = {
        id,
        viewId: view.id,
        itemKind: 'card',
        cardId,
        parentItemId: `vi_${String(ref.hubId)}`,
        ...(ref.displayMode === 'compact' ? { displayMode: 'compact' as const } : {}),
        sortOrder: asString(ref.sortOrder, '') || orderFromNumber(orderIndexSeed(cardItems.length)),
        createdAt: asTimestamp(ref.addedAt, timestamp),
        updatedAt: asTimestamp(ref.addedAt, timestamp),
      };
      cardItems.push(cardItem);
    }
    cardItemsByMap.set(mapId, cardItems);
  }

  // ---- 每个视图合并节点 + 卡片，并修复导图结构 ----
  const viewItems: ViewItem[] = [];
  for (const view of views) {
    const originalMapId = [...mapToView.entries()].find(([, item]) => item.id === view.id)?.[0];
    if (!originalMapId) continue;
    const nodes = nodesByMap.get(originalMapId) ?? [];
    const cardItems = cardItemsByMap.get(originalMapId) ?? [];
    const repaired = repairViewItems(
      view,
      [...nodes, ...cardItems],
      cardIds,
      libraries.find((library) => library.id === view.libraryId)?.title ?? view.title,
    );
    viewItems.push(...repaired);
  }

  // ---- 卡片归库 + 整理态 ----
  const normalizedCards = cards.map((card) => ({
    ...card,
    libraryId: card.libraryId && usedLibraryIds.has(card.libraryId)
      ? card.libraryId
      : (cardLibraryId.get(card.id) || ''),
  }));

  // ---- 绑定迁移 ----
  const cardById = new Map(normalizedCards.map((card) => [card.id, card]));
  const bindings = migrateBindings(asArray(raw.bindings), cardById);

  // ---- 导航偏好 ----
  const prefs = asRecord(raw.prefs);
  const activeMapId = asString(prefs.activeMapId, '');
  const activeView = mapToView.get(activeMapId);
  const selectedHubId = asString(prefs.selectedHubId, '');
  const nextPrefs: Prefs = {
    // v9：导图时代没有三栏导航；有视图就落在「视图」Tab，否则回「卡片」
    activeTab: activeView ? 'views' : 'cards',
    activeFolderId: null,
    activeLibraryId: activeView?.libraryId ?? UNCATEGORIZED_LIB_ID,
    activeViewId: activeView?.id ?? null,
    selectedNodeId: selectedHubId && nodesByMap.get(activeMapId)?.some((node) => node.id === `vi_${selectedHubId}`)
      ? `vi_${selectedHubId}`
      : activeView
        ? (viewItems.find(
            (item) =>
              item.itemKind === 'node' &&
              item.viewId === activeView.id &&
              item.parentItemId === null,
          )?.id ?? null)
        : null,
    selectedDateFilter: isNonEmptyString(prefs.selectedDateFilter) ? prefs.selectedDateFilter : null,
    captureTarget: 'vault',
    ...(prefs.previewWidth === 'sm' || prefs.previewWidth === 'md' || prefs.previewWidth === 'tablet'
      ? { previewWidth: prefs.previewWidth }
      : {}),
    ...v32PrefsFrom(prefs),
    ai: normalizeAiPrefs(prefs.ai),
  };

  return {
    libraries,
    views,
    viewItems,
    cards: normalizedCards,
    bindings,
    prefs: nextPrefs,
  };
}

// ---------------------------------------------------------------------------
// 绑定迁移
// ---------------------------------------------------------------------------

function migrateBindings(rawBindings: unknown[], cardById: Map<string, Card>): CardBinding[] {
  const bindings: CardBinding[] = [];
  const seen = new Set<string>();
  for (const raw of rawBindings) {
    const record = asRecord(raw) as RawBinding;
    const interactiveCardId = asString(record.interactiveCardId, '');
    const targetCardId = asString(record.targetCardId, '');
    const source = cardById.get(interactiveCardId);
    const target = cardById.get(targetCardId);
    if (!source || source.cardType !== 'interactive') continue;
    if (!target || target.cardType !== 'note') continue;
    const tables = listTableBlocks(target.payload.doc.blocks);
    if (tables.length === 0) continue;
    const pair = `${interactiveCardId}::${targetCardId}`;
    if (seen.has(pair)) continue;
    seen.add(pair);
    const requested = asString(record.targetBlockId, '');
    const resolved =
      requested && tables.some((block) => block.id === requested)
        ? requested
        : tables.find((block) => block.id)?.id;
    bindings.push({
      interactiveCardId,
      targetCardId,
      ...(resolved ? { targetBlockId: resolved } : {}),
      permission: record.permission === 'read' ? 'read' : 'read_write',
    });
  }
  return bindings;
}

// ---------------------------------------------------------------------------
// v4 / v5 数据 normalizer（逐集合宽松修复）
//
// 规则：
// - v4 的 `edges` / `columns` 读进 config；v5 的 config 原样收敛（重复 / 悬空 / 非法项丢弃）；
// - 白板 `clusterTag` 聚成 Section（见 migrateClusterTagsToSections），迁移后不再保留该字段；
// - 输出始终是 schema v5 的形状，schemaVersion 在 normalizeDb 出口统一写。
// ---------------------------------------------------------------------------

export function normalizeV4(raw: RawDb, usedCardIds: Set<string>): {
  libraries: Library[];
  views: WorkspaceView[];
  viewItems: ViewItem[];
  cards: Card[];
  bindings: CardBinding[];
  prefs: Prefs;
} {
  const timestamp = Date.now();

  // ---- 主库 ----
  const usedLibraryIds = new Set<string>();
  const parsedLibraries: Library[] = [];
  for (const [index, item] of asArray(raw.libraries).entries()) {
    const library = normalizeLibrary(item, index, '📚');
    if (usedLibraryIds.has(library.id)) continue;
    usedLibraryIds.add(library.id);
    parsedLibraries.push(library);
  }
  if (!parsedLibraries.some((library) => library.id === UNCATEGORIZED_LIB_ID)) {
    parsedLibraries.unshift(normalizeLibrary({ id: UNCATEGORIZED_LIB_ID }, 0, '📥'));
  }
  const repairedLibraries = repairOrders(
    parsedLibraries.map((library): Library => {
      if (library.id === UNCATEGORIZED_LIB_ID) {
        return { ...library, title: '未归类', icon: '📥', isSystem: true };
      }
      if (!library.isSystem) return library;
      const { isSystem: _ignored, ...rest } = library;
      return rest;
    }),
  );
  const libraryIds = new Set(repairedLibraries.map((library) => library.id));
  const folderIdsByLibrary = new Map<string, Set<string>>(
    repairedLibraries.map((library) => [
      library.id,
      new Set((library.folders ?? []).map((folder) => folder.id)),
    ]),
  );

  // ---- 视图 ----
  const usedViewIds = new Set<string>();
  const views: WorkspaceView[] = [];
  for (const [index, item] of asArray(raw.views).entries()) {
    const view = normalizeView(item, index, libraryIds);
    if (!view || usedViewIds.has(view.id)) continue;
    usedViewIds.add(view.id);
    // 悬空 / 跨库的 folderId 直接丢弃：视图保留在主库根下
    if (view.folderId && !folderIdsByLibrary.get(view.libraryId)?.has(view.folderId)) {
      const { folderId: _dropped, ...rest } = view;
      void _dropped;
      views.push(rest);
    } else {
      views.push(view);
    }
  }
  // 同一主库内 sortOrder 修复
  const viewsByLibrary = new Map<string, WorkspaceView[]>();
  for (const view of views) {
    const bucket = viewsByLibrary.get(view.libraryId);
    if (bucket) bucket.push(view);
    else viewsByLibrary.set(view.libraryId, [view]);
  }
  const repairedViews: WorkspaceView[] = [];
  for (const group of viewsByLibrary.values()) repairedViews.push(...repairOrders(group));

  // ---- 卡片 ----
  const cards = asArray(raw.cards)
    .map((item, index) => normalizeCard(item, index, usedCardIds))
    .filter((card): card is Card => card !== null);
  const cardIds = new Set(cards.map((card) => card.id));
  const normalizedCards = cards.map((card) => {
    const libraryId = card.libraryId && libraryIds.has(card.libraryId) ? card.libraryId : UNCATEGORIZED_LIB_ID;
    const folderId =
      card.folderId && folderIdsByLibrary.get(libraryId)?.has(card.folderId) ? card.folderId : undefined;
    if (folderId) return { ...card, libraryId, folderId };
    // 悬空 / 跨库的 folderId 直接丢弃：卡片保留，只是回到「未分组」
    const { folderId: _dropped, ...rest } = card;
    void _dropped;
    return { ...rest, libraryId };
  });

  // ---- 视图项 ----
  const usedItemIds = new Set<string>();
  const itemsByView = new Map<string, ViewItem[]>();
  for (const rawItem of asArray(raw.viewItems)) {
    const record = asRecord(rawItem);
    const viewId = asString(record.viewId, '');
    const view = repairedViews.find((item) => item.id === viewId);
    if (!view) continue;
    const item = normalizeViewItem(rawItem, view, cardIds);
    if (!item || usedItemIds.has(item.id)) continue;
    usedItemIds.add(item.id);
    const bucket = itemsByView.get(view.id);
    if (bucket) bucket.push(item);
    else itemsByView.set(view.id, [item]);
  }
  const viewItems: ViewItem[] = [];
  for (const view of repairedViews) {
    const rawItems = itemsByView.get(view.id) ?? [];
    const repaired = repairViewItems(
      view,
      rawItems,
      cardIds,
      repairedLibraries.find((library) => library.id === view.libraryId)?.title ?? view.title,
    );
    // v4 → v5：白板的 clusterTag 聚成 Section，卡片 parentItemId 改指 Section。
    // 这一步放在 viewItems 生成之后（normalizeV4 的收尾动作），没有 clusterTag 时 no-op。
    const withSections =
      view.viewType === 'board'
        ? migrateClusterTagsToSections(view, repaired, usedItemIds)
        : repaired;
    for (const item of withSections) usedItemIds.add(item.id);
    viewItems.push(...withSections);
  }
  // 连边修复（必须在视图项修复之后）
  const finalViews = repairedViews.map((view) => repairEdges(view, viewItems));

  // ---- 绑定 ----
  const cardById = new Map(normalizedCards.map((card) => [card.id, card]));
  const bindings = migrateBindings(asArray(raw.bindings), cardById);

  // ---- 偏好 ----
  // v9：导航从「日志 / 库 / 视图」三层换成「卡片 / 视图 / 我的」三栏。
  // 旧快照没有 activeTab，按老 navMode 推导一次；此后 activeTab 就是唯一真源。
  const rawPrefs = asRecord(raw.prefs);
  const explicitTab =
    rawPrefs.activeTab === 'cards' || rawPrefs.activeTab === 'views' || rawPrefs.activeTab === 'me'
      ? rawPrefs.activeTab
      : null;
  const legacyNavMode =
    rawPrefs.navMode === 'library' || rawPrefs.navMode === 'all_stream' || rawPrefs.navMode === 'libraries'
      ? rawPrefs.navMode
      : 'all_stream';
  const activeTab = explicitTab ?? (legacyNavMode === 'all_stream' ? 'cards' : 'views');

  let activeLibraryId = asString(rawPrefs.activeLibraryId, '');
  if (!libraryIds.has(activeLibraryId)) {
    activeLibraryId =
      repairedLibraries.find((library) => !library.isSystem)?.id ?? UNCATEGORIZED_LIB_ID;
  }
  // 旧快照停在「待归库」分段：升级后直接落在未归类的收集箱，不把人丢进陌生主库
  if (!explicitTab && legacyNavMode === 'all_stream' && rawPrefs.streamFilter === 'inbox') {
    activeLibraryId = UNCATEGORIZED_LIB_ID;
  }

  const requestedViewId = asString(rawPrefs.activeViewId, '');
  const viewCandidate = finalViews.find(
    (view) => view.id === requestedViewId && view.libraryId === activeLibraryId,
  );
  // 新快照的文件夹上下文与所在 Tab 无关（卡片页筛选 / 视图页画布共用）；
  // 旧快照只有 navMode === 'library' 时才恢复上次打开的视图。
  const activeViewId: string | null =
    explicitTab || legacyNavMode === 'library' ? (viewCandidate?.id ?? null) : null;

  let selectedNodeId: string | null = null;
  const activeView = finalViews.find((view) => view.id === activeViewId);
  if (activeView?.viewType === 'mindmap') {
    const wantedNode = asString(rawPrefs.selectedNodeId, '');
    const nodeOk =
      wantedNode &&
      viewItems.some(
        (item) => item.itemKind === 'node' && item.id === wantedNode && item.viewId === activeView.id,
      );
    selectedNodeId = nodeOk
      ? wantedNode
      : (viewItems.find(
          (item) =>
            item.itemKind === 'node' &&
            item.viewId === activeView.id &&
            item.parentItemId === null,
        )?.id ?? null);
  }
  const selectedDateFilter = isNonEmptyString(rawPrefs.selectedDateFilter)
    ? rawPrefs.selectedDateFilter
    : null;
  // v10：卡片页选中的库内文件夹；只接受当前库里真实存在的文件夹
  const requestedFolderId = asString(rawPrefs.activeFolderId, '');
  const activeFolderId =
    requestedFolderId &&
    repairedLibraries
      .find((library) => library.id === activeLibraryId)
      ?.folders?.some((folder) => folder.id === requestedFolderId)
      ? requestedFolderId
      : null;
  const prefs: Prefs = {
    activeTab,
    activeLibraryId,
    activeViewId,
    activeFolderId,
    selectedNodeId,
    selectedDateFilter,
    captureTarget: rawPrefs.captureTarget === 'inbox' ? 'inbox' : 'vault',
    ...(rawPrefs.previewWidth === 'sm' || rawPrefs.previewWidth === 'md' || rawPrefs.previewWidth === 'tablet'
      ? { previewWidth: rawPrefs.previewWidth }
      : {}),
    ...v32PrefsFrom(rawPrefs),
    ai: normalizeAiPrefs(rawPrefs.ai),
  };
  void timestamp;

  return {
    libraries: repairedLibraries,
    views: finalViews,
    viewItems,
    cards: normalizedCards,
    bindings,
    prefs,
  };
}
