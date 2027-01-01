/**
 * 领域模型（唯一事实源）。
 *
 * v4（schema v4）起是「主库唯一归属 + 视图多态投影」四表模型，v5 起视图项增加白板 Section 空间分区：
 *
 * 1. **主库（Library）**：卡片的家。每张卡恰好归属一个主库；新建默认进系统库「未归类」。
 * 2. **卡片（Card）**：内容原子。两种形态不变——note（文档卡）/ interactive（交互卡）。
 * 3. **视图（WorkspaceView）**：主库之下的一层投影，三种形态——导图 / 白板 / 看板。
 * 4. **视图项（ViewItem）**：视图里的东西。`node` 是导图分支（只有导图有），
 *    `card` 是卡片在该视图里的一次挂载——卡片可以挂在**别的库**的视图里，这就是跨库软引用。
 *
 * 关键约束（`domain/invariants.ts` 验收）：
 * - 卡片只存一份内容；视图项只存"投影参数"（父分支 / 坐标 / 列 / Section 归属），改一处全局同步；
 * - 同一张卡在同一个视图里最多出现一次；
 * - 导图视图恰好一个根分支；白板的卡片可以归入 Section 分区框（v5 起取代 clusterTag）；
 * - 整理态是推导结果：`inbox ⇔ 归属「未归类」`，不手工赋值。
 *
 * v5（Crystal PKM v8）变更：
 * - 白板新增 `section` 视图项：空间磁吸分区框，`item_kind: 'section'`，卡片用 `parentItemId` 指过去；
 * - 白板连线升级为 `BoardEdge`（带锚点方位与关系语义词），存进 `views.config.edges`；
 * - 看板列定义与画布视口也收进 `views.config`（`columns` / `viewport`），旧字段只读兼容。
 */

// ---------------------------------------------------------------------------
// 富文本块结构（最小契约，不依赖任何编辑器）
// ---------------------------------------------------------------------------

export interface RichTextStyles {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  textColor?: string;
  backgroundColor?: string;
}

export interface RichInline {
  type?: string;
  /** 文本内联内容的正文；链接等容器用 content 承载子节点 */
  text?: string;
  styles?: RichTextStyles;
  href?: string;
  /** 自定义内联节点的属性（例如 cardLink: { cardId, label }） */
  props?: Record<string, unknown>;
  content?: RichInline[] | string;
}

export interface RichTableCell {
  type?: string;
  props?: Record<string, unknown>;
  content?: RichInline[] | string;
}

export interface RichTableContent {
  type: 'tableContent';
  headerRows?: number;
  headerCols?: number;
  columnWidths?: Array<number | undefined>;
  rows: Array<{ cells: Array<RichTableCell | RichInline[]> }>;
}

export interface RichBlock {
  /** 块 id（编辑器生成；读态渲染不依赖它，目录跳转 / 表格编辑依赖） */
  id?: string;
  type: string;
  props?: Record<string, unknown>;
  content?: RichInline[] | RichTableContent | string;
  children?: RichBlock[];
}

export interface RichDoc {
  version: 1;
  blocks: RichBlock[];
}
