// ---------------------------------------------------------------------------
// 枚举
// ---------------------------------------------------------------------------

/** 卡片形态：文档卡 / 交互卡。 */
export type CardType = 'note' | 'interactive';

/** 血统：人类手写 / AI 工匠生成。不可洗白。 */
export type AuthorType = 'human' | 'ai_synthesized';

/**
 * 整理态（缓存列，推导结果）：
 * inbox ⇔ 归属「未归类」主库；curated ⇔ 已归入真实主库；trashed 仅内部保留。
 */
export type TriageStatus = 'inbox' | 'curated' | 'trashed';

/** 卡片引用粒度：整卡 / 区块（Section 或标题节）/ 单块 */
export type CardRefScope = 'card' | 'section' | 'block';

/** 引用密度：折叠仅标题 / 紧凑摘要 / 展开全文（属性挂在视图项上）。 */
export type DisplayMode = 'folded' | 'compact' | 'full';

/** 绑定权限：只读 / 可回写。 */
export type BindingPermission = 'read' | 'read_write';

/** 高亮块 / 状态胶囊的色调。只映射到设计 token，不承载语义以外的信息。 */
export type ToneName = 'amber' | 'jade' | 'accent' | 'rose' | 'neutral';
