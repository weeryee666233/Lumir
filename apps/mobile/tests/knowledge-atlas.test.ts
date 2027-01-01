import { describe, expect, it } from 'vitest';
import {
  buildContinentContours,
  buildKnowledgeAtlas,
  buildPaddedHull,
  computeAtlasLayerAlphas,
  resolveAtlasZoomTier,
} from '@lumir/core/extensions/knowledge-atlas/knowledgeAtlas';
import { normalizeDb } from '@lumir/core/domain/migrate';
import { createLibrary, emptyDb, insertCard, makeRichNoteCard } from '@lumir/core/domain/ops';
import { buildSeedDb } from '@/data/seed';

describe('Knowledge Atlas · Semantic-Zoom Engine', () => {
  it('handles empty and single-card databases gracefully without NaNs', () => {
    const empty = buildKnowledgeAtlas(emptyDb());
    expect(empty.nodes).toHaveLength(0);
    expect(empty.continents).toHaveLength(0);
    expect(empty.regions).toHaveLength(0);
    expect(empty.semanticEngine).toBe('local_tfidf');

    let db = emptyDb();
    const card = makeRichNoteCard({
      markdown: '# 唯一卡片\n\n## 背景\n这是一张孤立的知识卡片 #架构',
    });
    db = insertCard(db, card);
    const single = buildKnowledgeAtlas(db);
    expect(single.nodes).toHaveLength(1);
    expect(single.continents).toHaveLength(1);
    expect(single.regions).toHaveLength(1);
    expect(Number.isFinite(single.nodes[0].x)).toBe(true);
    expect(Number.isFinite(single.nodes[0].y)).toBe(true);
    expect(single.nodes[0].headings).toContain('背景');
    expect(single.continents[0].contours.length).toBeGreaterThan(0);
  });

  it('produces deterministic semantic coordinates, continents, regions, and contours on seed db', () => {
    const db = normalizeDb(buildSeedDb(new Date('2026-06-01T10:00:00Z')));
    const runA = buildKnowledgeAtlas(db, { layoutMode: 'semantic' });
    const runB = buildKnowledgeAtlas(db, { layoutMode: 'semantic' });

    expect(runA.nodes.length).toBeGreaterThan(15);
    expect(runA.continents.length).toBeGreaterThanOrEqual(2);
    expect(runA.regions.length).toBeGreaterThanOrEqual(runA.continents.length);

    // 确定性空间稳定性：同数据多次构建坐标完全一致
    expect(runA.nodes.map((n) => [n.id, n.x, n.y, n.continentId])).toEqual(
      runB.nodes.map((n) => [n.id, n.x, n.y, n.continentId]),
    );

    // 每个大洲都有有效名称、等高线与边界
    for (const cont of runA.continents) {
      expect(cont.label.length).toBeGreaterThan(0);
      expect(cont.contours.length).toBeGreaterThan(0);
      expect(Number.isFinite(cont.cx)).toBe(true);
      expect(Number.isFinite(cont.cy)).toBe(true);
      for (const poly of cont.contours) {
        expect(poly.points.length).toBeGreaterThanOrEqual(3);
        for (const [px, py] of poly.points) {
          expect(Number.isFinite(px)).toBe(true);
          expect(Number.isFinite(py)).toBe(true);
        }
      }
    }
  });

  it('clusters semantically similar unlinked notes closer than unrelated topics (Connected Papers property)', () => {
    let db = emptyDb();
    const libRes = createLibrary(db, { title: '研究笔记', icon: '🔬' });
    db = libRes.db;
    const libId = libRes.library.id;

    const add = (markdown: string) => {
      const card = makeRichNoteCard({ markdown, libraryId: libId });
      db = insertCard(db, card);
      return card.id;
    };

    const ml1 = add('# Transformer 注意力机制与 KV Cache 优化\n\n大模型推理中 KV Cache 显存占用与 FlashAttention 算子优化 #LLM');
    const ml2 = add('# 大模型量化与显存压缩实践\n\nFP8 与 INT4 量化减少 Transformer 推理显存占用与 KV Cache 瓶颈 #LLM');
    const ml3 = add('# 投机解码与推测采样加速推理\n\n使用草稿模型加速 Transformer 大模型推理吞吐量与 KV Cache 复用 #LLM');
    const cook1 = add('# 意式浓缩咖啡萃取曲线与研磨度\n\n咖啡豆浅烘与深烘水温压力曲线影响浓缩萃取风味 #咖啡');
    const cook2 = add('# 手冲咖啡滤杯水流与粉水比\n\n手冲咖啡注水节奏与咖啡豆研磨粗细对风味层次的影响 #咖啡');
    const cook3 = add('# 拿铁拉花奶泡打发温度控制\n\n牛奶蛋白质发泡温度与意式浓缩咖啡融合口感 #咖啡');

    const atlas = buildKnowledgeAtlas(db, { layoutMode: 'semantic' });
    const byId = new Map(atlas.nodes.map((n) => [n.id, n]));

    const dist = (a: string, b: string) => {
      const na = byId.get(a)!;
      const nb = byId.get(b)!;
      return Math.hypot(na.x - nb.x, na.y - nb.y);
    };

    // 即使零显式 [[双链]]，同主题语义距离应显著小于跨主题距离
    const intraMl = (dist(ml1, ml2) + dist(ml1, ml3) + dist(ml2, ml3)) / 3;
    const intraCoffee = (dist(cook1, cook2) + dist(cook1, cook3) + dist(cook2, cook3)) / 3;
    const cross = (dist(ml1, cook1) + dist(ml2, cook2) + dist(ml3, cook3)) / 3;

    expect(intraMl).toBeLessThan(cross);
    expect(intraCoffee).toBeLessThan(cross);

    // 并且能为 ml1 发现未双链的语义近邻 ml2 / ml3
    const ml1Node = byId.get(ml1)!;
    const neighborIds = ml1Node.semanticNeighbors.map((nb) => nb.cardId);
    expect(neighborIds.some((id) => id === ml2 || id === ml3)).toBe(true);
    expect(ml1Node.semanticNeighbors[0].isExplicitlyLinked).toBe(false);
  });

  it('supports library layout mode, library filtering, and Marching Squares contour extraction', () => {
    const db = normalizeDb(buildSeedDb(new Date('2026-06-01T10:00:00Z')));
    const libAtlas = buildKnowledgeAtlas(db, { layoutMode: 'library' });
    expect(libAtlas.layoutMode).toBe('library');
    expect(libAtlas.continents.length).toBeGreaterThanOrEqual(2);

    const singleLib = buildKnowledgeAtlas(db, { libraryId: 'lib_tutorial' });
    expect(singleLib.nodes.every((n) => n.libraryId === 'lib_tutorial')).toBe(true);

    const contours = buildContinentContours([
      { x: 0, y: 0, weight: 1 },
      { x: 90, y: 15, weight: 1.2 },
      { x: 45, y: 80, weight: 0.9 },
    ]);
    expect(contours.some((c) => c.level === -1)).toBe(true);
    expect(contours.some((c) => c.level === 0)).toBe(true);
    expect(contours.some((c) => c.level === 1)).toBe(true);

    const hull = buildPaddedHull([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 50, y: 80 },
      { x: 45, y: 30 },
    ]);
    expect(hull.length).toBe(3);
    expect(libAtlas.continents.every((c) => c.hull.length >= 3)).toBe(true);
  });

  it('maps Google Maps semantic zoom tiers and layer alphas monotonically', () => {
    expect(resolveAtlasZoomTier(0.35)).toBe(1);
    expect(resolveAtlasZoomTier(0.85)).toBe(2);
    expect(resolveAtlasZoomTier(1.5)).toBe(3);
    expect(resolveAtlasZoomTier(2.6)).toBe(4);

    const l1 = computeAtlasLayerAlphas(0.35);
    const l2 = computeAtlasLayerAlphas(0.85);
    const l3 = computeAtlasLayerAlphas(1.55);
    const l4 = computeAtlasLayerAlphas(2.7);

    expect(l1.continentTitle).toBeGreaterThan(l4.continentTitle);
    expect(l1.microCard).toBe(0);
    expect(l2.regionOverlay).toBeGreaterThan(l1.regionOverlay);
    expect(l3.nodeLabel).toBeGreaterThan(l1.nodeLabel);
    expect(l4.microCard).toBe(1);
  });

  it('preserves enableKnowledgeAtlas preference during migration round-trip', () => {
    const db = normalizeDb(buildSeedDb(new Date('2026-06-01T10:00:00Z')));
    db.prefs.enableKnowledgeAtlas = false;
    const migrated = normalizeDb(JSON.parse(JSON.stringify(db)));
    expect(migrated.prefs.enableKnowledgeAtlas).toBe(false);
  });

  it('computes a 220-card knowledge atlas within interactive budget (< 600ms)', () => {
    let db = emptyDb();
    const libRes = createLibrary(db, { title: '大型知识库', icon: '🧭' });
    db = libRes.db;
    const libId = libRes.library.id;
    const topics = [
      '分布式系统 共识算法 Raft Paxos 容错 复制状态机',
      '前端渲染 Canvas WebGL 动画 帧率 虚拟列表 交互体验',
      '量子力学 波函数 纠缠 测量 退相干 哈密顿量',
      '经济学 货币政策 通胀 利率 流动性 资产定价',
      '认知心理学 空间记忆 间隔重复 主动回忆 知识内化',
    ];
    for (let i = 0; i < 220; i += 1) {
      const topic = topics[i % topics.length];
      const card = makeRichNoteCard({
        markdown: `# 主题卡片 ${i} ${topic.split(' ')[0]}\n\n## 核心要点\n${topic} 笔记编号 ${i} #领域${i % 5}`,
        libraryId: libId,
      });
      db = insertCard(db, card);
    }

    const t0 = performance.now();
    const atlas = buildKnowledgeAtlas(db, { maxNodes: 260 });
    const elapsed = performance.now() - t0;

    expect(atlas.nodes).toHaveLength(220);
    expect(atlas.continents.length).toBeGreaterThanOrEqual(3);
    expect(elapsed).toBeLessThan(600);
  });
});
