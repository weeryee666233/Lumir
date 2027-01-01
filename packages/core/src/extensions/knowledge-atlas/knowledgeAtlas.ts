/**
 * 语义缩放知识地图引擎（Knowledge Atlas · Connected Papers × Google Maps）。
 *
 * 纯领域算法层（零 DOM / 零第三方图库依赖 / 100% 离线可用 + 可选神经向量增强）：
 * 1. 混合相似度矩阵：融合 Lumir 离线 TF-IDF 稀疏概念向量 + 可选 OpenAI/Ollama 神经向量 +
 *    显式双链 / 内嵌 / 白板关系连线 / 共引邻域 / #标签 / 目录结构；
 * 2. 确定性二维流形投影：Classical / Landmark MDS（双中心 Gram 矩阵特征投影）初始化 +
 *    板块凝聚与岛屿间距力导向精修，保证语义相近的知识自然聚落且空间位置稳定可记忆；
 * 3. 多粒度层级抽象（L1 大陆版图 → L2 区域群落 → L3 知识节点 → L4 卡片明细）：
 *    模块度社区发现划分大洲、子区域细分、c-TF-IDF 自动命名、地标节点选举与跨洲主干通道；
 * 4. 制图级等高线地形（Gaussian KDE + Marching Squares + Chaikin 曲线平滑），
 *    在画布任意缩放倍率下保持矢量锐利。
 */

import {
  buildLocalSemanticVectors,
  computeContentHash,
  cosineSimilarity,
  loadVectorCache,
  localSparseCosine,
  resolveEmbeddingEndpoint,
  sharedConceptTerms,
} from '../../ai/embeddings';
import { extractDocCardRefsCached, getDbIndex } from '../../domain/dbIndex';
import { blockPlainText, cleanPreviewText } from '../../domain/richdoc';
import { selectCardTags } from '../../domain/selectors';
import {
  cardLabel,
  isNoteCard,
  isViewCardItem,
  viewEdges,
  type AiPrefs,
  type AuthorType,
  type Card,
  type CardType,
  type CrystalDb,
} from '../../domain/types';

// ---------------------------------------------------------------------------
// 公开类型定义
// ---------------------------------------------------------------------------

export type AtlasLayoutMode = 'semantic' | 'topology' | 'library';
export type AtlasColorMode = 'continent' | 'library' | 'recency';
export type AtlasVisualStyle = 'neural' | 'atlas' | 'tech';
export type AtlasZoomTier = 1 | 2 | 3 | 4;

export interface AtlasBuildOptions {
  libraryId?: string | null;
  tagFilter?: string | null;
  layoutMode?: AtlasLayoutMode;
  maxNodes?: number;
  aiSettings?: AiPrefs;
  storage?: Storage;
}

export interface AtlasSemanticNeighbor {
  cardId: string;
  score: number;
  sharedTerms: string[];
  isExplicitlyLinked: boolean;
}

export interface AtlasNode {
  id: string;
  title: string;
  excerpt: string;
  headings: string[];
  libraryId: string;
  libraryTitle: string;
  libraryIcon: string;
  folderTitle: string | null;
  cardType: CardType;
  authorType: AuthorType;
  tags: string[];
  createdAt: number;
  updatedAt: number;
  /** 0 = 最早，1 = 最新（Connected Papers 时序色彩映射） */
  recencyNorm: number;
  /** 画布世界坐标 */
  x: number;
  y: number;
  continentId: string;
  regionId: string;
  colorIndex: number;
  explicitDegree: number;
  semanticDegree: number;
  /** 0..1 归一化重要度（连接度 + 语义中心性 + 内容体量 + 置顶） */
  importance: number;
  /** 建议基础绘制半径 */
  radius: number;
  isLandmark: boolean;
  isOrphan: boolean;
  pinned: boolean;
  semanticNeighbors: AtlasSemanticNeighbor[];
}

export type AtlasEdgeKind = 'link' | 'embed' | 'board' | 'binding' | 'semantic';

export interface AtlasEdge {
  source: string;
  target: string;
  kind: AtlasEdgeKind;
  weight: number;
  label?: string;
  sharedTerms?: string[];
}

export interface AtlasContourPolyline {
  /** -1 = 浅海大陆架，0 = 海岸线（外廓），1 = 丘陵等高线，2 = 高地山脊 */
  level: -1 | 0 | 1 | 2;
  points: Array<[number, number]>;
  closed: boolean;
}

export interface AtlasRegion {
  id: string;
  continentId: string;
  label: string;
  keywords: string[];
  colorIndex: number;
  cx: number;
  cy: number;
  radius: number;
  cardIds: string[];
  landmarkId: string | null;
}

export interface AtlasContinent {
  id: string;
  label: string;
  subtitle: string;
  keywords: string[];
  colorIndex: number;
  cx: number;
  cy: number;
  radius: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number };
  cardIds: string[];
  regionIds: string[];
  landmarkIds: string[];
  contours: AtlasContourPolyline[];
  /** 科技/雷达风格用的外扩多边形战术防区边界 */
  hull: Array<[number, number]>;
  isArchipelago?: boolean;
}

export interface AtlasContinentBridge {
  fromContinentId: string;
  toContinentId: string;
  explicitCount: number;
  semanticCount: number;
  totalWeight: number;
  sampleTerms: string[];
}

export interface AtlasWorldBounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export interface KnowledgeAtlasData {
  nodes: AtlasNode[];
  edges: AtlasEdge[];
  continents: AtlasContinent[];
  regions: AtlasRegion[];
  bridges: AtlasContinentBridge[];
  worldBounds: AtlasWorldBounds;
  semanticEngine: 'neural' | 'local_tfidf';
  neuralCoverage: number;
  layoutMode: AtlasLayoutMode;
}

// ---------------------------------------------------------------------------
// 语义缩放档位（Google Maps 4 级 LOD）
// ---------------------------------------------------------------------------

export const ATLAS_ZOOM_MIN = 0.16;
export const ATLAS_ZOOM_MAX = 4.2;

export const ATLAS_TIER_THRESHOLDS = {
  regional: 0.56,
  local: 1.15,
  micro: 2.15,
} as const;

export const ATLAS_TIER_SNAP_ZOOMS: Record<AtlasZoomTier, number> = {
  1: 0.38,
  2: 0.84,
  3: 1.56,
  4: 2.65,
};

export function resolveAtlasZoomTier(zoom: number): AtlasZoomTier {
  if (zoom < ATLAS_TIER_THRESHOLDS.regional) return 1;
  if (zoom < ATLAS_TIER_THRESHOLDS.local) return 2;
  if (zoom < ATLAS_TIER_THRESHOLDS.micro) return 3;
  return 4;
}

export interface AtlasLayerAlphas {
  /** L1 大陆等高线填充与大标题 */
  continentTitle: number;
  /** 等高线地形柔和度（拉近时渐隐退为背景） */
  terrain: number;
  /** L1 跨洲通道 */
  continentBridge: number;
  /** L2 区域边界与标题 */
  regionOverlay: number;
  /** L2 地标节点标题 */
  landmarkLabel: number;
  /** L3 普通节点标题 */
  nodeLabel: number;
  /** L3 显式连接与语义桥 */
  detailEdges: number;
  /** L4 微观卡片摘要与章节大纲 */
  microCard: number;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x >= edge1 ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** 连续平滑计算各语义层的透明度，缩放过渡无生硬跳变。 */
export function computeAtlasLayerAlphas(zoom: number): AtlasLayerAlphas {
  const continentTitle = 1 - smoothstep(0.62, 1.35, zoom) * 0.72;
  const terrain = 1 - smoothstep(1.4, 2.75, zoom) * 0.55;
  const continentBridge = 1 - smoothstep(0.75, 1.45, zoom);
  const regionOverlay = smoothstep(0.52, 0.82, zoom) * (1 - smoothstep(1.85, 2.65, zoom) * 0.65);
  const landmarkLabel = smoothstep(0.58, 0.84, zoom) * (1 - smoothstep(1.95, 2.3, zoom));
  const nodeLabel = smoothstep(0.98, 1.34, zoom) * (1 - smoothstep(1.92, 2.22, zoom));
  const detailEdges = smoothstep(0.55, 1.05, zoom);
  const microCard = smoothstep(1.92, 2.32, zoom);
  return {
    continentTitle,
    terrain,
    continentBridge,
    regionOverlay,
    landmarkLabel,
    nodeLabel,
    detailEdges,
    microCard,
  };
}

// ---------------------------------------------------------------------------
// 内部数学与文本辅助
// ---------------------------------------------------------------------------

function hashToUnit(seed: string): number {
  const hex = computeContentHash(seed);
  return parseInt(hex, 16) / 0xffffffff;
}

function extractCardHeadings(card: Card): string[] {
  if (!isNoteCard(card) || !card.payload.doc?.blocks) return [];
  const headings: string[] = [];
  const walk = (blocks: readonly { type: string; content?: unknown; children?: unknown }[]) => {
    for (const block of blocks) {
      if (headings.length >= 4) return;
      if (block.type === 'heading') {
        const text = cleanPreviewText(blockPlainText(block as Parameters<typeof blockPlainText>[0])).trim();
        if (text && text.length >= 2) {
          headings.push(text.slice(0, 32));
        }
      }
      if (Array.isArray(block.children) && block.children.length > 0) {
        walk(block.children as readonly { type: string; content?: unknown; children?: unknown }[]);
      }
    }
  };
  walk(card.payload.doc.blocks);
  // 若第一个标题和卡片标题完全一致，去掉重复的第一条
  const cardTitle = cardLabel(card).trim();
  const deduped = headings.filter((h, idx) => !(idx === 0 && h === cardTitle));
  return deduped.slice(0, 3);
}

function extractCardExcerpt(card: Card, title: string): string {
  if (!isNoteCard(card)) {
    const prompt = card.payload.prompt?.trim();
    if (prompt) return prompt.slice(0, 110);
    return `交互卡 · ${card.payload.widgetType}`;
  }
  const lines = card.payload.text
    .split('\n')
    .map((line) => cleanPreviewText(line).trim())
    .filter((line) => line.length > 0);
  const rest = lines.filter((line, idx) => !(idx === 0 && line === title.trim()));
  const joined = rest.join(' · ').replace(/\s+/g, ' ').trim();
  return joined.slice(0, 120);
}

const GENERIC_LABEL_STOP = new Set([
  '笔记', '文档', '记录', '总结', '内容', '卡片', '说明', '示例', '功能', '方法', '问题',
  '如何', '怎么', '使用', '一个', '可以', '需要', '进行', '通过', '以及', '或者', '如果',
  '未归类', '富文本文档', '无标题', 'untitled', 'note', 'notes', 'guide', 'howto',
]);

function extractCleanPhrases(text: string): string[] {
  const out: string[] = [];
  // 先去掉 markdown 标记与行内 #标签
  const cleaned = text
    .replace(/#[\p{L}\p{N}_/-]+/gu, ' ')
    .replace(/[`*_~[\]()>#|]/g, ' ')
    .trim();
  const segments = cleaned.split(/[\s,，。；;：:、！？!?—\-/\\·|()（）【】「」《》"']+/).filter(Boolean);
  for (const seg of segments) {
    const t = seg.trim();
    if (t.length < 2 || t.length > 14) continue;
    if (/^\d+$/.test(t)) continue;
    if (GENERIC_LABEL_STOP.has(t.toLowerCase())) continue;
    out.push(t);
  }
  return out;
}

function jaccardSet<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const item of small) {
    if (large.has(item)) inter += 1;
  }
  if (inter === 0) return 0;
  return inter / (a.size + b.size - inter);
}

type NeighborScore = { j: number; sim: number; pureSem: number };

// 每张卡片只显示少量近邻。按得分插入，平分时保留原来的卡片顺序。
function keepTopNeighbors(
  list: NeighborScore[],
  candidate: NeighborScore,
  limit: number,
  semantic: boolean,
): void {
  let pos = list.length;
  while (pos > 0) {
    const previous = list[pos - 1];
    const delta = semantic ? candidate.pureSem - previous.pureSem : 0;
    if ((delta || candidate.sim - previous.sim) <= 0) break;
    pos -= 1;
  }
  if (pos >= limit) return;
  list.splice(pos, 0, candidate);
  if (list.length > limit) list.pop();
}

// ---------------------------------------------------------------------------
// Classical / Landmark MDS 二维确定性嵌入
// ---------------------------------------------------------------------------

function powerIterationTop2(
  matrix: Float64Array,
  n: number,
): { x: Float64Array; y: Float64Array } {
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  if (n <= 1) return { x, y };

  const runPower = (initPhase: number, orth?: Float64Array): { vec: Float64Array; eigenval: number } => {
    const v = new Float64Array(n);
    let initNorm = 0;
    for (let i = 0; i < n; i += 1) {
      v[i] = Math.sin((i + 1) * (1.6180339 + initPhase)) + Math.cos((i + 2) * (0.73 + initPhase));
      initNorm += v[i] * v[i];
    }
    initNorm = Math.sqrt(initNorm) || 1;
    for (let i = 0; i < n; i += 1) v[i] /= initNorm;

    const next = new Float64Array(n);
    let eigenval = 0;

    for (let iter = 0; iter < 32; iter += 1) {
      // 去掉均值与正交向量分量
      if (orth) {
        let dot = 0;
        for (let i = 0; i < n; i += 1) dot += v[i] * orth[i];
        for (let i = 0; i < n; i += 1) v[i] -= dot * orth[i];
      }

      let normSq = 0;
      for (let i = 0; i < n; i += 1) {
        let sum = 0;
        const rowOff = i * n;
        for (let j = 0; j < n; j += 1) {
          sum += matrix[rowOff + j] * v[j];
        }
        next[i] = sum;
        normSq += sum * sum;
      }

      if (orth) {
        let dot = 0;
        for (let i = 0; i < n; i += 1) dot += next[i] * orth[i];
        normSq = 0;
        for (let i = 0; i < n; i += 1) {
          next[i] -= dot * orth[i];
          normSq += next[i] * next[i];
        }
      }

      const norm = Math.sqrt(normSq);
      if (norm < 1e-9) break;
      eigenval = 0;
      for (let i = 0; i < n; i += 1) {
        eigenval += v[i] * next[i];
        v[i] = next[i] / norm;
      }
    }
    return { vec: v, eigenval: Math.max(0.01, eigenval) };
  };

  const first = runPower(0.11);
  const second = runPower(2.47, first.vec);
  const s1 = Math.sqrt(first.eigenval);
  const s2 = Math.sqrt(second.eigenval);

  for (let i = 0; i < n; i += 1) {
    x[i] = first.vec[i] * s1;
    y[i] = second.vec[i] * s2;
  }
  return { x, y };
}

function projectSimMatrixTo2D(
  simMatrix: Float32Array,
  n: number,
  ids: readonly string[],
): { xs: Float64Array; ys: Float64Array } {
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  if (n === 0) return { xs, ys };
  if (n === 1) return { xs, ys };
  if (n === 2) {
    const d = (1 - simMatrix[1]) * 160 + 80;
    xs[0] = -d * 0.5;
    xs[1] = d * 0.5;
    return { xs, ys };
  }

  // 小中规模直接做 Classical MDS；大规模（> 180）使用确定性 Landmark MDS 保证 <20ms
  if (n <= 180) {
    const D2 = new Float64Array(n * n);
    const rowMean = new Float64Array(n);
    let totalMean = 0;
    for (let i = 0; i < n; i += 1) {
      let rSum = 0;
      for (let j = 0; j < n; j += 1) {
        const sim = i === j ? 1 : simMatrix[i * n + j];
        const dist = Math.max(0, 1 - sim);
        const d2 = dist * dist;
        D2[i * n + j] = d2;
        rSum += d2;
      }
      rowMean[i] = rSum / n;
      totalMean += rSum;
    }
    totalMean /= n * n;

    const B = new Float64Array(n * n);
    for (let i = 0; i < n; i += 1) {
      for (let j = 0; j < n; j += 1) {
        B[i * n + j] = -0.5 * (D2[i * n + j] - rowMean[i] - rowMean[j] + totalMean);
      }
    }
    const { x, y } = powerIterationTop2(B, n);
    for (let i = 0; i < n; i += 1) {
      xs[i] = x[i];
      ys[i] = y[i];
    }
  } else {
    // Landmark MDS：均匀抽取 64 个确定性地标点
    const k = Math.min(64, n);
    const landmarks: number[] = [];
    for (let i = 0; i < k; i += 1) {
      landmarks.push(Math.floor((i * n) / k));
    }
    const D2L = new Float64Array(k * k);
    const rowMeanL = new Float64Array(k);
    let totalMeanL = 0;
    for (let a = 0; a < k; a += 1) {
      let rSum = 0;
      for (let b = 0; b < k; b += 1) {
        const sim = a === b ? 1 : simMatrix[landmarks[a] * n + landmarks[b]];
        const dist = Math.max(0, 1 - sim);
        const d2 = dist * dist;
        D2L[a * k + b] = d2;
        rSum += d2;
      }
      rowMeanL[a] = rSum / k;
      totalMeanL += rSum;
    }
    totalMeanL /= k * k;

    const BL = new Float64Array(k * k);
    for (let a = 0; a < k; a += 1) {
      for (let b = 0; b < k; b += 1) {
        BL[a * k + b] = -0.5 * (D2L[a * k + b] - rowMeanL[a] - rowMeanL[b] + totalMeanL);
      }
    }
    const { x: lx, y: ly } = powerIterationTop2(BL, k);
    let normX = 0;
    let normY = 0;
    for (let a = 0; a < k; a += 1) {
      normX += lx[a] * lx[a];
      normY += ly[a] * ly[a];
    }
    normX = Math.max(1e-6, normX);
    normY = Math.max(1e-6, normY);

    for (let i = 0; i < n; i += 1) {
      let px = 0;
      let py = 0;
      for (let a = 0; a < k; a += 1) {
        const sim = i === landmarks[a] ? 1 : simMatrix[i * n + landmarks[a]];
        const d2 = (1 - sim) * (1 - sim);
        const delta = rowMeanL[a] - d2;
        px += (lx[a] / normX) * delta * 0.5;
        py += (ly[a] / normY) * delta * 0.5;
      }
      xs[i] = px;
      ys[i] = py;
    }
  }

  // 若全部重合（完全不相关的极简测试数据），做确定性黄金角螺旋散开
  let spread = 0;
  for (let i = 0; i < n; i += 1) spread += Math.abs(xs[i]) + Math.abs(ys[i]);
  if (spread < 1e-4) {
    const golden = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i += 1) {
      const r = 120 * Math.sqrt(i + 1);
      const angle = i * golden;
      xs[i] = Math.cos(angle) * r;
      ys[i] = Math.sin(angle) * r;
    }
  } else {
    // 归一化到 [-480, 480] 并加极微确定性扰动防止完全共点
    let meanX = 0;
    let meanY = 0;
    for (let i = 0; i < n; i += 1) {
      meanX += xs[i];
      meanY += ys[i];
    }
    meanX /= n;
    meanY /= n;
    let maxR = 1e-6;
    for (let i = 0; i < n; i += 1) {
      xs[i] -= meanX;
      ys[i] -= meanY;
      const r = Math.hypot(xs[i], ys[i]);
      if (r > maxR) maxR = r;
    }
    const targetSpan = Math.min(680, 220 + Math.sqrt(n) * 42);
    const scale = targetSpan / maxR;
    for (let i = 0; i < n; i += 1) {
      const jitterAngle = hashToUnit(`pos:${ids[i]}`) * Math.PI * 2;
      xs[i] = xs[i] * scale + Math.cos(jitterAngle) * 4;
      ys[i] = ys[i] * scale + Math.sin(jitterAngle) * 4;
    }
  }

  return { xs, ys };
}

// ---------------------------------------------------------------------------
// 社区发现（Louvain 贪心模块度最大化）与子区域细分（确定性 K-Means++）
// ---------------------------------------------------------------------------

function detectCommunitiesModularity(
  n: number,
  adj: Array<Array<{ to: number; weight: number }>>,
  resolution = 1.18,
): number[] {
  const comm = Array.from({ length: n }, (_, i) => i);
  if (n <= 2) return new Array(n).fill(0);

  const deg = new Float64Array(n);
  let totalWeight2 = 0;
  for (let i = 0; i < n; i += 1) {
    let d = 0;
    for (const edge of adj[i]) d += edge.weight;
    deg[i] = d;
    totalWeight2 += d;
  }
  if (totalWeight2 <= 1e-6) return new Array(n).fill(0);

  const commTot = Float64Array.from(deg);

  for (let pass = 0; pass < 14; pass += 1) {
    let moved = false;
    for (let i = 0; i < n; i += 1) {
      const curComm = comm[i];
      const ki = deg[i];
      if (ki <= 0) continue;

      const weightsByComm = new Map<number, number>();
      for (const edge of adj[i]) {
        const c = comm[edge.to];
        weightsByComm.set(c, (weightsByComm.get(c) ?? 0) + edge.weight);
      }

      commTot[curComm] -= ki;
      const curInWeight = weightsByComm.get(curComm) ?? 0;
      const removeLoss = curInWeight - (resolution * ki * commTot[curComm]) / totalWeight2;

      let bestComm = curComm;
      let bestGain = 1e-6;

      for (const [candComm, wIn] of weightsByComm.entries()) {
        if (candComm === curComm) continue;
        const addGain = wIn - (resolution * ki * commTot[candComm]) / totalWeight2;
        const delta = addGain - removeLoss;
        if (delta > bestGain) {
          bestGain = delta;
          bestComm = candComm;
        }
      }

      comm[i] = bestComm;
      commTot[bestComm] += ki;
      if (bestComm !== curComm) moved = true;
    }
    if (!moved) break;
  }

  // 重新编号为紧凑 0..K-1
  const remap = new Map<number, number>();
  return comm.map((c) => {
    let id = remap.get(c);
    if (id === undefined) {
      id = remap.size;
      remap.set(c, id);
    }
    return id;
  });
}

function deterministicSpatialKMeans(
  indices: readonly number[],
  xs: Float64Array,
  ys: Float64Array,
  k: number,
): number[] {
  const m = indices.length;
  if (m === 0) return [];
  const count = Math.max(1, Math.min(k, m));
  if (count === 1) return new Array(m).fill(0);

  // 确定性 K-Means++：第一个中心取离质心最远的点，后续每次选离已选中心最远的点
  let mx = 0;
  let my = 0;
  for (const idx of indices) {
    mx += xs[idx];
    my += ys[idx];
  }
  mx /= m;
  my /= m;

  let first = 0;
  let maxDist = -1;
  for (let i = 0; i < m; i += 1) {
    const d = Math.hypot(xs[indices[i]] - mx, ys[indices[i]] - my);
    if (d > maxDist) {
      maxDist = d;
      first = i;
    }
  }

  const cx = new Float64Array(count);
  const cy = new Float64Array(count);
  cx[0] = xs[indices[first]];
  cy[0] = ys[indices[first]];

  for (let c = 1; c < count; c += 1) {
    let bestI = 0;
    let bestMinD = -1;
    for (let i = 0; i < m; i += 1) {
      let minD = Infinity;
      for (let prev = 0; prev < c; prev += 1) {
        const d = (xs[indices[i]] - cx[prev]) ** 2 + (ys[indices[i]] - cy[prev]) ** 2;
        if (d < minD) minD = d;
      }
      if (minD > bestMinD) {
        bestMinD = minD;
        bestI = i;
      }
    }
    cx[c] = xs[indices[bestI]];
    cy[c] = ys[indices[bestI]];
  }

  const assign = new Array<number>(m).fill(0);
  for (let iter = 0; iter < 16; iter += 1) {
    let changed = false;
    for (let i = 0; i < m; i += 1) {
      const px = xs[indices[i]];
      const py = ys[indices[i]];
      let bestC = 0;
      let bestD = Infinity;
      for (let c = 0; c < count; c += 1) {
        const d = (px - cx[c]) ** 2 + (py - cy[c]) ** 2;
        if (d < bestD) {
          bestD = d;
          bestC = c;
        }
      }
      if (assign[i] !== bestC) {
        assign[i] = bestC;
        changed = true;
      }
    }
    if (!changed) break;

    const sumX = new Float64Array(count);
    const sumY = new Float64Array(count);
    const cnt = new Int32Array(count);
    for (let i = 0; i < m; i += 1) {
      const c = assign[i];
      sumX[c] += xs[indices[i]];
      sumY[c] += ys[indices[i]];
      cnt[c] += 1;
    }
    for (let c = 0; c < count; c += 1) {
      if (cnt[c] > 0) {
        cx[c] = sumX[c] / cnt[c];
        cy[c] = sumY[c] / cnt[c];
      }
    }
  }

  return assign;
}

// ---------------------------------------------------------------------------
// Marching Squares 矢量等高线提取 + Chaikin 曲线平滑
// ---------------------------------------------------------------------------

/**
 * 16 种 Marching Squares 单元查表（顶点顺序：0=左上, 1=右上, 2=右下, 3=左下；边索引：0=上, 1=右, 2=下, 3=左）。
 */
const MS_TABLE: ReadonlyArray<ReadonlyArray<[number, number]>> = [
  [],
  [[3, 2]],
  [[2, 1]],
  [[3, 1]],
  [[0, 1]],
  [[0, 3], [2, 1]],
  [[0, 2]],
  [[0, 3]],
  [[0, 3]],
  [[0, 2]],
  [[0, 1], [3, 2]],
  [[0, 1]],
  [[3, 1]],
  [[2, 1]],
  [[3, 2]],
  [],
];

function smoothPolylineChaikin(
  points: Array<[number, number]>,
  closed: boolean,
): Array<[number, number]> {
  if (points.length < 3) return points;
  const out: Array<[number, number]> = [];
  const len = points.length;
  const limit = closed ? len : len - 1;
  if (!closed) out.push(points[0]);
  for (let i = 0; i < limit; i += 1) {
    const p0 = points[i];
    const p1 = points[(i + 1) % len];
    out.push([p0[0] * 0.75 + p1[0] * 0.25, p0[1] * 0.75 + p1[1] * 0.25]);
    out.push([p0[0] * 0.25 + p1[0] * 0.75, p0[1] * 0.25 + p1[1] * 0.75]);
  }
  if (!closed) out.push(points[len - 1]);
  return out;
}

function stitchSegmentsToPolylines(
  segments: Array<[[number, number], [number, number]]>,
): Array<{ points: Array<[number, number]>; closed: boolean }> {
  if (segments.length === 0) return [];
  const keyOf = (pt: [number, number]) => `${Math.round(pt[0] * 2)},${Math.round(pt[1] * 2)}`;

  const adjacency = new Map<string, number[]>();
  const used = new Uint8Array(segments.length);

  segments.forEach(([a, b], idx) => {
    const ka = keyOf(a);
    const kb = keyOf(b);
    const la = adjacency.get(ka);
    if (la) la.push(idx);
    else adjacency.set(ka, [idx]);
    const lb = adjacency.get(kb);
    if (lb) lb.push(idx);
    else adjacency.set(kb, [idx]);
  });

  const polylines: Array<{ points: Array<[number, number]>; closed: boolean }> = [];

  for (let startIdx = 0; startIdx < segments.length; startIdx += 1) {
    if (used[startIdx]) continue;
    used[startIdx] = 1;
    const pts: Array<[number, number]> = [segments[startIdx][0], segments[startIdx][1]];

    const extend = (atEnd: boolean) => {
      while (true) {
        const curPt = atEnd ? pts[pts.length - 1] : pts[0];
        const k = keyOf(curPt);
        const cands = adjacency.get(k);
        if (!cands) break;
        let nextSeg = -1;
        for (const segIdx of cands) {
          if (!used[segIdx]) {
            nextSeg = segIdx;
            break;
          }
        }
        if (nextSeg === -1) break;
        used[nextSeg] = 1;
        const [a, b] = segments[nextSeg];
        const nextPt = keyOf(a) === k ? b : a;
        if (atEnd) pts.push(nextPt);
        else pts.unshift(nextPt);
      }
    };

    extend(true);
    extend(false);

    const closed = pts.length >= 3 && keyOf(pts[0]) === keyOf(pts[pts.length - 1]);
    if (closed) pts.pop();
    if (pts.length >= 3) {
      polylines.push({ points: smoothPolylineChaikin(pts, closed), closed });
    }
  }

  return polylines;
}

// 确定性二维分形噪声（fBm）：为等高线注入真实的半岛、海湾与山脊起伏，告别死板椭圆
function hashGrid2D(ix: number, iy: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function valueNoise2D(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hashGrid2D(ix, iy);
  const b = hashGrid2D(ix + 1, iy);
  const c = hashGrid2D(ix, iy + 1);
  const d = hashGrid2D(ix + 1, iy + 1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm2D(x: number, y: number): number {
  return (
    valueNoise2D(x, y) * 0.58 +
    valueNoise2D(x * 2.07 + 17.3, y * 2.07 - 9.1) * 0.29 +
    valueNoise2D(x * 4.19 - 5.7, y * 4.19 + 23.4) * 0.13
  );
}

/** 计算板块外扩凸包多边形（Monotone Chain），供科技全息雷达绘制战术扇区边框。 */
export function buildPaddedHull(
  points: ReadonlyArray<{ x: number; y: number }>,
  pad = 48,
): Array<[number, number]> {
  if (points.length === 0) return [];
  if (points.length === 1) {
    const { x, y } = points[0];
    const pts: Array<[number, number]> = [];
    for (let k = 0; k < 6; k += 1) {
      const a = (k / 6) * Math.PI * 2 + Math.PI / 6;
      pts.push([x + Math.cos(a) * pad, y + Math.sin(a) * pad]);
    }
    return pts;
  }
  if (points.length === 2) {
    const [p0, p1] = points;
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const nx = -uy;
    const ny = ux;
    return [
      [p0.x - ux * pad + nx * pad * 0.72, p0.y - uy * pad + ny * pad * 0.72],
      [p1.x + ux * pad + nx * pad * 0.72, p1.y + uy * pad + ny * pad * 0.72],
      [p1.x + ux * pad * 1.12, p1.y + uy * pad * 1.12],
      [p1.x + ux * pad - nx * pad * 0.72, p1.y + uy * pad - ny * pad * 0.72],
      [p0.x - ux * pad - nx * pad * 0.72, p0.y - uy * pad - ny * pad * 0.72],
      [p0.x - ux * pad * 1.12, p0.y - uy * pad * 1.12],
    ];
  }

  const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Array<{ x: number; y: number }> = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Array<{ x: number; y: number }> = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  const hull = [...lower, ...upper];
  if (hull.length < 3) {
    return buildPaddedHull([sorted[0], sorted[sorted.length - 1]], pad);
  }

  // 沿质心放射方向外扩，形成棱角干练的战术防区多边形
  let cx = 0;
  let cy = 0;
  for (const p of hull) {
    cx += p.x;
    cy += p.y;
  }
  cx /= hull.length;
  cy /= hull.length;

  return hull.map((p) => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const d = Math.hypot(dx, dy) || 1;
    return [p.x + (dx / d) * pad, p.y + (dy / d) * pad];
  });
}

export function buildContinentContours(
  points: ReadonlyArray<{ x: number; y: number; weight: number }>,
): AtlasContourPolyline[] {
  if (points.length === 0) return [];

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }

  const span = Math.max(maxX - minX, maxY - minY, 96);
  // 核带宽紧贴节点群落形态，并叠加确定性分形噪声形成真实海岸线、海湾与半岛
  const sigma = Math.max(42, Math.min(82, span * 0.16 + 32));
  const pad = sigma * 2.25;
  const x0 = minX - pad;
  const y0 = minY - pad;
  const x1 = maxX + pad;
  const y1 = maxY + pad;

  const cols = 38;
  const rows = 38;
  const dx = (x1 - x0) / cols;
  const dy = (y1 - y0) / rows;
  const inv2SigmaSq = 1 / (2 * sigma * sigma);
  const noiseFreq = 1 / Math.max(64, sigma * 1.15);

  const field = new Float64Array((rows + 1) * (cols + 1));
  let maxVal = 0;

  for (let r = 0; r <= rows; r += 1) {
    const gy = y0 + r * dy;
    const rowOff = r * (cols + 1);
    for (let c = 0; c <= cols; c += 1) {
      const gx = x0 + c * dx;
      let val = 0;
      for (const pt of points) {
        const ddx = gx - pt.x;
        const ddy = gy - pt.y;
        const distSq = ddx * ddx + ddy * ddy;
        if (distSq > sigma * sigma * 9.5) continue;
        val += pt.weight * Math.exp(-distSq * inv2SigmaSq);
      }
      if (val > 1e-6) {
        // 乘法扰动保证在远离岛屿的深海区严格为 0，仅在海岸与山地刻画自然地形纹理
        const nVal = fbm2D(gx * noiseFreq, gy * noiseFreq);
        val *= 0.72 + nVal * 0.56;
      }
      field[rowOff + c] = val;
      if (val > maxVal) maxVal = val;
    }
  }

  if (maxVal <= 1e-9) return [];

  const thresholds: ReadonlyArray<{ level: -1 | 0 | 1 | 2; ratio: number }> =
    points.length <= 2
      ? [
          { level: -1, ratio: 0.10 },
          { level: 0, ratio: 0.26 },
          { level: 1, ratio: 0.58 },
        ]
      : [
          { level: -1, ratio: 0.08 },
          { level: 0, ratio: 0.21 },
          { level: 1, ratio: 0.47 },
          { level: 2, ratio: 0.74 },
        ];

  const contours: AtlasContourPolyline[] = [];

  for (const { level, ratio } of thresholds) {
    const iso = maxVal * ratio;
    const segments: Array<[[number, number], [number, number]]> = [];

    const interpEdge = (edge: number, c: number, r: number, v0: number, v1: number, v2: number, v3: number): [number, number] => {
      const left = x0 + c * dx;
      const top = y0 + r * dy;
      const frac = (a: number, b: number) => {
        const denom = b - a;
        if (Math.abs(denom) < 1e-9) return 0.5;
        return Math.max(0.02, Math.min(0.98, (iso - a) / denom));
      };
      switch (edge) {
        case 0:
          return [left + frac(v0, v1) * dx, top];
        case 1:
          return [left + dx, top + frac(v1, v2) * dy];
        case 2:
          return [left + frac(v3, v2) * dx, top + dy];
        default:
          return [left, top + frac(v0, v3) * dy];
      }
    };

    for (let r = 0; r < rows; r += 1) {
      const rowA = r * (cols + 1);
      const rowB = (r + 1) * (cols + 1);
      for (let c = 0; c < cols; c += 1) {
        const v0 = field[rowA + c];
        const v1 = field[rowA + c + 1];
        const v2 = field[rowB + c + 1];
        const v3 = field[rowB + c];
        const mask =
          (v0 >= iso ? 8 : 0) |
          (v1 >= iso ? 4 : 0) |
          (v2 >= iso ? 2 : 0) |
          (v3 >= iso ? 1 : 0);
        const pairs = MS_TABLE[mask];
        if (pairs.length === 0) continue;
        for (const [eA, eB] of pairs) {
          segments.push([
            interpEdge(eA, c, r, v0, v1, v2, v3),
            interpEdge(eB, c, r, v0, v1, v2, v3),
          ]);
        }
      }
    }

    for (const poly of stitchSegmentsToPolylines(segments)) {
      contours.push({ level, points: poly.points, closed: poly.closed });
    }
  }

  return contours;
}

// ---------------------------------------------------------------------------
// 主构建函数：buildKnowledgeAtlas
// ---------------------------------------------------------------------------

export function buildKnowledgeAtlas(
  db: CrystalDb,
  options: AtlasBuildOptions = {},
): KnowledgeAtlasData {
  const layoutMode: AtlasLayoutMode = options.layoutMode ?? 'semantic';
  const maxNodes = Math.max(20, Math.min(500, options.maxNodes ?? 320));
  const idx = getDbIndex(db);

  // 1. 收集候选卡片
  const rawCards = options.libraryId
    ? (idx.cardsByLibrary.get(options.libraryId) ?? [])
    : idx.visibleCards;

  const filteredCards = options.tagFilter
    ? rawCards.filter((card) => {
        const target = options.tagFilter!.replace(/^#/, '').toLowerCase();
        return selectCardTags(card).some(
          (t) => t.toLowerCase() === target || t.toLowerCase().startsWith(`${target}/`),
        );
      })
    : rawCards;

  if (filteredCards.length === 0) {
    return {
      nodes: [],
      edges: [],
      continents: [],
      regions: [],
      bridges: [],
      worldBounds: { minX: -400, minY: -300, maxX: 400, maxY: 300 },
      semanticEngine: 'local_tfidf',
      neuralCoverage: 0,
      layoutMode,
    };
  }

  // 2. 提取全部显式连接（双链 / 内嵌 / 白板连线 / 交互卡绑定）
  const candidateSet = new Set(filteredCards.map((c) => c.id));
  const explicitEdgeMap = new Map<string, AtlasEdge>();

  const addExplicitEdge = (
    a: string,
    b: string,
    kind: Exclude<AtlasEdgeKind, 'semantic'>,
    weight: number,
    label?: string,
  ) => {
    if (a === b || !candidateSet.has(a) || !candidateSet.has(b)) return;
    const [u, v] = a < b ? [a, b] : [b, a];
    const key = `${u}\0${v}`;
    const prev = explicitEdgeMap.get(key);
    if (prev) {
      prev.weight = Math.min(1, prev.weight + weight * 0.25);
      if (!prev.label && label) prev.label = label;
    } else {
      explicitEdgeMap.set(key, {
        source: u,
        target: v,
        kind,
        weight: Math.min(1, weight),
        ...(label ? { label } : {}),
      });
    }
  };

  for (const card of filteredCards) {
    if (!isNoteCard(card)) continue;
    for (const ref of extractDocCardRefsCached(card.payload.doc)) {
      addExplicitEdge(card.id, ref.cardId, ref.kind === 'embed' ? 'embed' : 'link', ref.kind === 'embed' ? 0.92 : 0.82);
    }
  }
  for (const view of idx.sortedViews) {
    if (view.viewType !== 'board') continue;
    for (const edge of viewEdges(view)) {
      const fromItem = idx.viewItemsById.get(edge.fromItemId);
      const toItem = idx.viewItemsById.get(edge.toItemId);
      if (fromItem && toItem && isViewCardItem(fromItem) && isViewCardItem(toItem)) {
        addExplicitEdge(fromItem.cardId, toItem.cardId, 'board', 0.85, edge.label);
      }
    }
  }
  for (const binding of db.bindings) {
    addExplicitEdge(binding.interactiveCardId, binding.targetCardId, 'binding', 0.8);
  }

  // 超出 maxNodes 时优先保留显式度高 + 最近更新的卡片
  let cards = filteredCards;
  if (cards.length > maxNodes) {
    const degMap = new Map<string, number>();
    for (const edge of explicitEdgeMap.values()) {
      degMap.set(edge.source, (degMap.get(edge.source) ?? 0) + 1);
      degMap.set(edge.target, (degMap.get(edge.target) ?? 0) + 1);
    }
    cards = [...cards]
      .sort((a, b) => (degMap.get(b.id) ?? 0) - (degMap.get(a.id) ?? 0) || b.updatedAt - a.updatedAt)
      .slice(0, maxNodes);
  }

  // 稳定排序（按 id），确保每次构建的确定性完全一致
  cards = [...cards].sort((a, b) => a.id.localeCompare(b.id));
  const n = cards.length;
  const indexById = new Map<string, number>();
  cards.forEach((c, i) => indexById.set(c.id, i));

  // 3. 准备语义向量（离线 TF-IDF + 可选神经 Embedding）
  const localIdx = buildLocalSemanticVectors(db);
  const endpoint = resolveEmbeddingEndpoint(options.aiSettings ?? db.prefs.ai);
  const vectorCache = endpoint ? loadVectorCache(options.storage) : null;
  const neuralVecs: Array<number[] | null> = cards.map((card) => {
    if (!endpoint || !vectorCache) return null;
    const rec = vectorCache[card.id];
    return rec && rec.model === endpoint.model && rec.vector.length > 0 ? rec.vector : null;
  });
  const neuralCount = neuralVecs.filter(Boolean).length;
  const neuralCoverage = n > 0 ? neuralCount / n : 0;
  const semanticEngine: 'neural' | 'local_tfidf' = neuralCoverage >= 0.4 ? 'neural' : 'local_tfidf';

  // 文件夹名查表与显式邻域集合（用于共引相似度）
  const folderNameByKey = new Map<string, string>();
  for (const lib of db.libraries) {
    for (const f of lib.folders ?? []) {
      folderNameByKey.set(`${lib.id}:${f.id}`, f.title);
    }
  }

  const cardTagSets = cards.map((c) => new Set(selectCardTags(c).map((t) => t.toLowerCase())));
  const explicitNeighbors: Array<Set<number>> = Array.from({ length: n }, () => new Set<number>());
  const activeExplicitEdges: AtlasEdge[] = [];

  for (const edge of explicitEdgeMap.values()) {
    const i = indexById.get(edge.source);
    const j = indexById.get(edge.target);
    if (i === undefined || j === undefined) continue;
    explicitNeighbors[i].add(j);
    explicitNeighbors[j].add(i);
    activeExplicitEdges.push(edge);
  }

  // 4. 构建混合相似度矩阵（N×N 扁平 Float32Array）
  const simMatrix = new Float32Array(n * n);
  const pureSemMatrix = new Float32Array(n * n);

  const wSem = layoutMode === 'semantic' ? 1.0 : layoutMode === 'topology' ? 0.62 : 0.72;
  const wExplicit = layoutMode === 'topology' ? 0.62 : layoutMode === 'semantic' ? 0.36 : 0.28;
  const wCoCite = layoutMode === 'topology' ? 0.32 : 0.2;
  const wTag = 0.22;
  const wFolder = layoutMode === 'library' ? 0.28 : 0.14;
  const wLibrary = layoutMode === 'library' ? 0.42 : 0.08;

  for (let i = 0; i < n; i += 1) {
    simMatrix[i * n + i] = 1;
    pureSemMatrix[i * n + i] = 1;
    const cardA = cards[i];
    const vecA = localIdx.vectors.get(cardA.id);
    const normA = localIdx.norms.get(cardA.id);
    const nVecA = neuralVecs[i];

    for (let j = i + 1; j < n; j += 1) {
      const cardB = cards[j];
      const vecB = localIdx.vectors.get(cardB.id);
      const localSim =
        vecA && vecB ? localSparseCosine(vecA, vecB, normA, localIdx.norms.get(cardB.id)) : 0;

      let semSim = localSim;
      const nVecB = neuralVecs[j];
      if (nVecA && nVecB) {
        const neuralSim = Math.max(0, cosineSimilarity(nVecA, nVecB));
        semSim = neuralSim * 0.68 + localSim * 0.32;
      }

      const tagSim = jaccardSet(cardTagSets[i], cardTagSets[j]);
      const coCiteSim = jaccardSet(explicitNeighbors[i], explicitNeighbors[j]);
      const directExplicit = explicitNeighbors[i].has(j) ? 1 : 0;
      const sameLib = cardA.libraryId === cardB.libraryId ? 1 : 0;
      const sameFolder = sameLib && cardA.folderId && cardA.folderId === cardB.folderId ? 1 : 0;

      // Connected Papers 风格：即使没有显式双链，语义 + 标签 + 共引也会把相近知识拉在一起
      const pureSem = Math.min(1, semSim * 0.85 + tagSim * 0.28);
      const combined = Math.min(
        0.99,
        semSim * wSem +
          directExplicit * wExplicit +
          coCiteSim * wCoCite +
          tagSim * wTag +
          sameFolder * wFolder +
          sameLib * wLibrary,
      );

      pureSemMatrix[i * n + j] = pureSem;
      pureSemMatrix[j * n + i] = pureSem;
      simMatrix[i * n + j] = combined;
      simMatrix[j * n + i] = combined;
    }
  }

  // 5. 构建稀疏 k-NN 语义邻接图（用于社区发现 + 语义连线 + 节点近邻推荐）
  const kNeighbors = Math.min(7, Math.max(2, Math.floor(Math.sqrt(n))));
  const knnAdj: Array<Array<{ to: number; weight: number }>> = Array.from({ length: n }, () => []);
  const semanticNeighborLists: AtlasSemanticNeighbor[][] = Array.from({ length: n }, () => []);
  const semanticEdgeSet = new Set<string>();
  const semanticEdges: AtlasEdge[] = [];

  for (let i = 0; i < n; i += 1) {
    const topK: NeighborScore[] = [];
    const topSemantic: NeighborScore[] = [];
    for (let j = 0; j < n; j += 1) {
      if (i === j) continue;
      const sim = simMatrix[i * n + j];
      const pureSem = pureSemMatrix[i * n + j];
      if (sim > 0.08 || pureSem > 0.08 || explicitNeighbors[i].has(j)) {
        const candidate = { j, sim, pureSem };
        keepTopNeighbors(topK, candidate, kNeighbors, false);
        if (pureSem >= 0.1 || sim >= 0.18) keepTopNeighbors(topSemantic, candidate, 5, true);
      }
    }
    for (const item of topK) {
      if (item.sim >= 0.12 || explicitNeighbors[i].has(item.j)) {
        knnAdj[i].push({ to: item.j, weight: item.sim });
      }
    }

    // Connected Papers 风格：记录每个节点前 5 个语义最近邻（区分是否已建立显式双链）
    const vecI = localIdx.vectors.get(cards[i].id);
    for (const nb of topSemantic) {
      const vecJ = localIdx.vectors.get(cards[nb.j].id);
      const shared = vecI && vecJ ? sharedConceptTerms(vecI, vecJ, 3) : [];
      const isLinked = explicitNeighbors[i].has(nb.j);
      const displayScore = Math.round(Math.max(nb.pureSem, nb.sim * 0.85) * 100) / 100;
      semanticNeighborLists[i].push({
        cardId: cards[nb.j].id,
        score: displayScore,
        sharedTerms: shared,
        isExplicitlyLinked: isLinked,
      });

      // 只为前 2 个较强语义近邻生成视觉语义桥（避免毛线团）
      if (!isLinked && nb.pureSem >= 0.22 && semanticNeighborLists[i].length <= 2) {
        const [u, v] = i < nb.j ? [i, nb.j] : [nb.j, i];
        const key = `${u}:${v}`;
        if (!semanticEdgeSet.has(key)) {
          semanticEdgeSet.add(key);
          semanticEdges.push({
            source: cards[u].id,
            target: cards[v].id,
            kind: 'semantic',
            weight: Math.min(0.85, nb.pureSem),
            ...(shared.length > 0 ? { sharedTerms: shared } : {}),
          });
        }
      }
    }
  }

  // 对称化 knnAdj 供模块度社区发现使用
  const symAdj: Array<Array<{ to: number; weight: number }>> = Array.from({ length: n }, () => []);
  const pairWeight = new Map<string, number>();
  for (let i = 0; i < n; i += 1) {
    for (const e of knnAdj[i]) {
      const [u, v] = i < e.to ? [i, e.to] : [e.to, i];
      const key = `${u}:${v}`;
      pairWeight.set(key, Math.max(pairWeight.get(key) ?? 0, e.weight));
    }
  }
  for (const [key, weight] of pairWeight.entries()) {
    const [uStr, vStr] = key.split(':');
    const u = Number(uStr);
    const v = Number(vStr);
    symAdj[u].push({ to: v, weight });
    symAdj[v].push({ to: u, weight });
  }

  // 6. 初始二维流形投影（Classical / Landmark MDS）
  const { xs, ys } = projectSimMatrixTo2D(
    simMatrix,
    n,
    cards.map((c) => c.id),
  );

  // 7. 划分 L1 知识板块（Continents）
  let continentAssign: number[];
  if (layoutMode === 'library') {
    const libToComm = new Map<string, number>();
    continentAssign = cards.map((c) => {
      let id = libToComm.get(c.libraryId);
      if (id === undefined) {
        id = libToComm.size;
        libToComm.set(c.libraryId, id);
      }
      return id;
    });
  } else {
    // 温和分辨率避免把知识库割成过多零碎小泡泡，自然聚出 4–8 个有呼吸感的主体大洲
    continentAssign = detectCommunitiesModularity(n, symAdj, n > 120 ? 1.04 : 0.92);

    // 统计各社区规模，把极小碎片（<= 3 张且板块过多时）并入最亲近的主体大洲
    const counts = new Map<number, number>();
    for (const c of continentAssign) counts.set(c, (counts.get(c) ?? 0) + 1);

    const minMajorSize = n >= 30 ? 4 : 2;
    const majorComms = [...counts.entries()].filter(([, cnt]) => cnt >= minMajorSize).map(([c]) => c);
    if (majorComms.length >= 2) {
      let archipelagoId = -1;
      for (let i = 0; i < n; i += 1) {
        if ((counts.get(continentAssign[i]) ?? 0) >= minMajorSize) continue;
        // 找平均相似度最高的大洲
        let bestComm = -1;
        let bestScore = 0.08;
        for (const mc of majorComms) {
          let sum = 0;
          let cCnt = 0;
          for (let j = 0; j < n; j += 1) {
            if (continentAssign[j] === mc) {
              sum += simMatrix[i * n + j];
              cCnt += 1;
            }
          }
          const avg = cCnt > 0 ? sum / cCnt : 0;
          if (avg > bestScore) {
            bestScore = avg;
            bestComm = mc;
          }
        }
        if (bestComm !== -1) {
          continentAssign[i] = bestComm;
        } else {
          if (archipelagoId === -1) archipelagoId = Math.max(...continentAssign) + 1;
          continentAssign[i] = archipelagoId;
        }
      }
    }

    // 紧缩编号
    const remap = new Map<number, number>();
    continentAssign = continentAssign.map((c) => {
      let id = remap.get(c);
      if (id === undefined) {
        id = remap.size;
        remap.set(c, id);
      }
      return id;
    });

    // 若点数 >= 12 但只聚出 1 个大洲（文本同质化高），按二维流形做空间聚类拆出 3–5 个大洲
    const uniqueCount = new Set(continentAssign).size;
    if (uniqueCount <= 1 && n >= 12) {
      const targetK = Math.min(6, Math.max(3, Math.round(Math.sqrt(n / 6))));
      const allIndices = Array.from({ length: n }, (_, i) => i);
      continentAssign = deterministicSpatialKMeans(allIndices, xs, ys, targetK);
    }
  }

  // 按大洲卡片数量降序重排编号，使最大板块色序稳定
  const commMembers = new Map<number, number[]>();
  for (let i = 0; i < n; i += 1) {
    const c = continentAssign[i];
    const list = commMembers.get(c);
    if (list) list.push(i);
    else commMembers.set(c, [i]);
  }
  const orderedComms = [...commMembers.entries()].sort((a, b) => b[1].length - a[1].length || a[0] - b[0]);
  const commOrderMap = new Map<number, number>();
  orderedComms.forEach(([oldId], newIdx) => commOrderMap.set(oldId, newIdx));
  continentAssign = continentAssign.map((c) => commOrderMap.get(c) ?? 0);
  const continentCount = orderedComms.length;

  // 8. 板块凝聚 + 岛屿海峡分离 + 无重叠力导向精修（保持 Connected Papers 语义距离感）
  const vx = new Float64Array(n);
  const vy = new Float64Array(n);

  // 如果是主库版图模式，先将各主库质心放到均匀的岛屿环上，让库间边界清晰
  if (layoutMode === 'library' && continentCount > 1) {
    const ringR = Math.min(580, 260 + continentCount * 48);
    const localCx = new Float64Array(continentCount);
    const localCy = new Float64Array(continentCount);
    const cnt = new Int32Array(continentCount);
    for (let i = 0; i < n; i += 1) {
      localCx[continentAssign[i]] += xs[i];
      localCy[continentAssign[i]] += ys[i];
      cnt[continentAssign[i]] += 1;
    }
    for (let c = 0; c < continentCount; c += 1) {
      if (cnt[c] > 0) {
        localCx[c] /= cnt[c];
        localCy[c] /= cnt[c];
      }
    }
    for (let i = 0; i < n; i += 1) {
      const c = continentAssign[i];
      const angle = (c / continentCount) * Math.PI * 2 - Math.PI / 2;
      const targetX = Math.cos(angle) * ringR;
      const targetY = Math.sin(angle) * ringR;
      xs[i] = targetX + (xs[i] - localCx[c]) * 0.42;
      ys[i] = targetY + (ys[i] - localCy[c]) * 0.42;
    }
  }

  const refineSteps = n > 200 ? 75 : 110;
  const contCx = new Float64Array(continentCount);
  const contCy = new Float64Array(continentCount);
  const contCnt = new Int32Array(continentCount);

  for (let step = 0; step < refineSteps; step += 1) {
    const alpha = Math.pow(1 - step / refineSteps, 1.35);

    contCx.fill(0);
    contCy.fill(0);
    contCnt.fill(0);
    for (let i = 0; i < n; i += 1) {
      const c = continentAssign[i];
      contCx[c] += xs[i];
      contCy[c] += ys[i];
      contCnt[c] += 1;
    }
    for (let c = 0; c < continentCount; c += 1) {
      if (contCnt[c] > 0) {
        contCx[c] /= contCnt[c];
        contCy[c] /= contCnt[c];
      }
    }

    // (a) k-NN 与显式边引力（语义越近拉得越近）
    for (let i = 0; i < n; i += 1) {
      for (const edge of symAdj[i]) {
        if (edge.to <= i) continue;
        const j = edge.to;
        const dx = xs[j] - xs[i];
        const dy = ys[j] - ys[i];
        const dist = Math.hypot(dx, dy) || 1;
        const sameCont = continentAssign[i] === continentAssign[j];
        const desired = sameCont ? 72 + (1 - edge.weight) * 95 : 220 + (1 - edge.weight) * 140;
        const strength = (sameCont ? 0.045 : 0.012) * (0.4 + edge.weight) * alpha;
        const f = (dist - desired) * strength;
        const fx = (dx / dist) * f;
        const fy = (dy / dist) * f;
        vx[i] += fx;
        vy[i] += fy;
        vx[j] -= fx;
        vy[j] -= fy;
      }
    }

    // (b) 温和的大洲向心力（使同一板块聚成自然陆块，而不是散沙）
    for (let i = 0; i < n; i += 1) {
      const c = continentAssign[i];
      const pull = (layoutMode === 'library' ? 0.036 : 0.022) * alpha;
      vx[i] += (contCx[c] - xs[i]) * pull;
      vy[i] += (contCy[c] - ys[i]) * pull;
    }

    // (c) 节点短程斥力 + 跨板块海峡推力（防止重叠并制造清晰的岛屿边界）
    const minSameGap = 78;
    const minCrossGap = 172;
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const dx = xs[j] - xs[i] || 0.05;
        const dy = ys[j] - ys[i] || 0.05;
        const distSq = dx * dx + dy * dy;
        const sameCont = continentAssign[i] === continentAssign[j];
        const cutoff = sameCont ? 155 : 250;
        if (distSq > cutoff * cutoff) continue;
        const dist = Math.sqrt(distSq) || 0.5;
        const minGap = sameCont ? minSameGap : minCrossGap;
        let push = 0;
        if (dist < minGap) {
          push = (minGap - dist) * (sameCont ? 0.28 : 0.14) * (0.45 + alpha);
        } else {
          push = ((sameCont ? 950 : 2100) * alpha) / (distSq + 64);
        }
        const fx = (dx / dist) * push;
        const fy = (dy / dist) * push;
        vx[i] -= fx;
        vy[i] -= fy;
        vx[j] += fx;
        vy[j] += fy;
      }
    }

    // (d) 轻微全局向心约束 + 阻尼积分
    for (let i = 0; i < n; i += 1) {
      vx[i] -= xs[i] * 0.002 * alpha;
      vy[i] -= ys[i] * 0.002 * alpha;
      vx[i] *= 0.72;
      vy[i] *= 0.72;
      xs[i] += Math.max(-42, Math.min(42, vx[i]));
      ys[i] += Math.max(-42, Math.min(42, vy[i]));
    }
  }

  // 最后做 12 步纯无重叠微调，保证任意两点间留足清晰间距（L3 节点与 L4 卡片不互相压盖）
  const minClearance = 68;
  for (let pass = 0; pass < 12; pass += 1) {
    for (let i = 0; i < n; i += 1) {
      for (let j = i + 1; j < n; j += 1) {
        const dx = xs[j] - xs[i] || 0.1;
        if (Math.abs(dx) >= minClearance) continue;
        const dy = ys[j] - ys[i] || 0.1;
        if (Math.abs(dy) >= minClearance) continue;
        const dist = Math.hypot(dx, dy);
        if (dist < minClearance) {
          const push = (minClearance - dist) * 0.45;
          const ux = dx / (dist || 1);
          const uy = dy / (dist || 1);
          xs[i] -= ux * push;
          ys[i] -= uy * push;
          xs[j] += ux * push;
          ys[j] += uy * push;
        }
      }
    }
  }

  // 8b. 板块海峡分离：在保持大洲相对语义方位不变的前提下，为相邻大陆留出清晰的「海峡水道」
  if (continentCount > 1) {
    const membersByCont: number[][] = Array.from({ length: continentCount }, () => []);
    for (let i = 0; i < n; i += 1) membersByCont[continentAssign[i]].push(i);

    const cX = new Float64Array(continentCount);
    const cY = new Float64Array(continentCount);
    const cRad = new Float64Array(continentCount);

    for (let c = 0; c < continentCount; c += 1) {
      const mem = membersByCont[c];
      if (mem.length === 0) continue;
      let sx = 0;
      let sy = 0;
      for (const idxItem of mem) {
        sx += xs[idxItem];
        sy += ys[idxItem];
      }
      cX[c] = sx / mem.length;
      cY[c] = sy / mem.length;
      let mr = 58;
      for (const idxItem of mem) {
        const d = Math.hypot(xs[idxItem] - cX[c], ys[idxItem] - cY[c]) + 56;
        if (d > mr) mr = d;
      }
      cRad[c] = mr;
    }

    const shiftX = new Float64Array(continentCount);
    const shiftY = new Float64Array(continentCount);
    const straitGap = 86;

    for (let iter = 0; iter < 28; iter += 1) {
      let movedAny = false;
      for (let a = 0; a < continentCount; a += 1) {
        if (membersByCont[a].length === 0) continue;
        for (let b = a + 1; b < continentCount; b += 1) {
          if (membersByCont[b].length === 0) continue;
          const ax = cX[a] + shiftX[a];
          const ay = cY[a] + shiftY[a];
          const bx = cX[b] + shiftX[b];
          const by = cY[b] + shiftY[b];
          let dx = bx - ax;
          let dy = by - ay;
          let dist = Math.hypot(dx, dy);
          if (dist < 1e-3) {
            const angle = ((a * 7 + b * 13) % 16) * ((Math.PI * 2) / 16);
            dx = Math.cos(angle);
            dy = Math.sin(angle);
            dist = 1;
          }
          const minDist = cRad[a] + cRad[b] + straitGap;
          if (dist < minDist) {
            const overlap = (minDist - dist) * 0.52;
            const ux = dx / dist;
            const uy = dy / dist;
            shiftX[a] -= ux * overlap;
            shiftY[a] -= uy * overlap;
            shiftX[b] += ux * overlap;
            shiftY[b] += uy * overlap;
            movedAny = true;
          }
        }
      }
      if (!movedAny) break;
    }

    for (let c = 0; c < continentCount; c += 1) {
      for (const idxItem of membersByCont[c]) {
        xs[idxItem] += shiftX[c];
        ys[idxItem] += shiftY[c];
      }
    }
  }

  // 居中世界坐标
  let globalMeanX = 0;
  let globalMeanY = 0;
  for (let i = 0; i < n; i += 1) {
    globalMeanX += xs[i];
    globalMeanY += ys[i];
  }
  globalMeanX /= n;
  globalMeanY /= n;
  for (let i = 0; i < n; i += 1) {
    xs[i] -= globalMeanX;
    ys[i] -= globalMeanY;
  }

  // 9. 计算节点重要度、时序归一化与自动标签提取所需的全局词频
  let minUpdated = Infinity;
  let maxUpdated = -Infinity;
  let maxExpDeg = 1;
  let maxSemDeg = 1;
  const semDegArr = new Int32Array(n);

  for (let i = 0; i < n; i += 1) {
    const u = cards[i].updatedAt || cards[i].createdAt || 0;
    if (u < minUpdated) minUpdated = u;
    if (u > maxUpdated) maxUpdated = u;
    if (explicitNeighbors[i].size > maxExpDeg) maxExpDeg = explicitNeighbors[i].size;
    let sd = 0;
    for (let j = 0; j < n; j += 1) {
      if (i !== j && pureSemMatrix[i * n + j] >= 0.22) sd += 1;
    }
    semDegArr[i] = sd;
    if (sd > maxSemDeg) maxSemDeg = sd;
  }

  const importanceArr = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const card = cards[i];
    const expScore = Math.log1p(explicitNeighbors[i].size) / Math.log1p(maxExpDeg);
    const semScore = Math.log1p(semDegArr[i]) / Math.log1p(maxSemDeg);
    const textLen = isNoteCard(card) ? card.payload.text.length : 120;
    const bodyScore = Math.min(1, Math.log1p(textLen) / Math.log1p(1800));
    const pinBonus = card.pinnedAt ? 0.14 : 0;
    importanceArr[i] = Math.min(1, expScore * 0.45 + semScore * 0.35 + bodyScore * 0.16 + pinBonus);
  }

  // 为每张卡预抽干净候选词，用于 c-TF-IDF 板块与子区域自动命名
  const cardPhrases: string[][] = cards.map((card) => {
    const title = cardLabel(card);
    const phrases = extractCleanPhrases(title);
    const headings = extractCardHeadings(card);
    for (const h of headings) phrases.push(...extractCleanPhrases(h));
    return phrases;
  });

  // 统计跨大洲词频（df），用于提升区分度
  const clusterGroups: number[][] = Array.from({ length: continentCount }, () => []);
  for (let i = 0; i < n; i += 1) clusterGroups[continentAssign[i]].push(i);

  const phraseClusterDf = new Map<string, number>();
  const tagClusterDf = new Map<string, number>();
  for (let c = 0; c < continentCount; c += 1) {
    const seenP = new Set<string>();
    const seenT = new Set<string>();
    for (const i of clusterGroups[c]) {
      for (const p of cardPhrases[i]) seenP.add(p.toLowerCase());
      for (const t of cardTagSets[i]) seenT.add(t);
    }
    for (const p of seenP) phraseClusterDf.set(p, (phraseClusterDf.get(p) ?? 0) + 1);
    for (const t of seenT) tagClusterDf.set(t, (tagClusterDf.get(t) ?? 0) + 1);
  }

  const pickClusterNames = (
    memberIndices: readonly number[],
    excludeLabels: ReadonlySet<string>,
    allowLibraryFallback: boolean,
  ): { label: string; keywords: string[] } => {
    const m = memberIndices.length;
    if (m === 0) return { label: '知识群落', keywords: [] };

    const scoreMap = new Map<string, { display: string; score: number }>();
    const addCandidate = (raw: string, score: number) => {
      const clean = raw.trim();
      if (!clean || clean.length < 2) return;
      const key = clean.toLowerCase();
      if (excludeLabels.has(key) || GENERIC_LABEL_STOP.has(key)) return;
      const prev = scoreMap.get(key);
      if (prev) prev.score += score;
      else scoreMap.set(key, { display: clean, score });
    };

    // 1. 文件夹与主库聚合度
    const folderCounts = new Map<string, number>();
    const libCounts = new Map<string, number>();
    for (const i of memberIndices) {
      const card = cards[i];
      const lib = idx.librariesById.get(card.libraryId);
      if (lib && !lib.isSystem) {
        libCounts.set(lib.title, (libCounts.get(lib.title) ?? 0) + 1);
      }
      if (card.folderId) {
        const fname = folderNameByKey.get(`${card.libraryId}:${card.folderId}`);
        if (fname) folderCounts.set(fname, (folderCounts.get(fname) ?? 0) + 1);
      }
    }

    for (const [fname, cnt] of folderCounts.entries()) {
      const ratio = cnt / m;
      if (ratio >= 0.45 && cnt >= 2) {
        addCandidate(fname, ratio * 5.2 + Math.log1p(cnt));
      }
    }
    if (allowLibraryFallback) {
      for (const [lname, cnt] of libCounts.entries()) {
        const ratio = cnt / m;
        if (ratio >= 0.6 && cnt >= 2) {
          addCandidate(lname, ratio * (layoutMode === 'library' ? 8.5 : 3.6) + Math.log1p(cnt) * 0.6);
        }
      }
    }

    // 2. #标签 c-TF-IDF
    const tagTf = new Map<string, { display: string; count: number }>();
    for (const i of memberIndices) {
      for (const rawTag of selectCardTags(cards[i])) {
        const cleanTag = rawTag.split('/').pop()?.trim() || rawTag;
        const key = cleanTag.toLowerCase();
        const prev = tagTf.get(key);
        if (prev) prev.count += 1;
        else tagTf.set(key, { display: cleanTag, count: 1 });
      }
    }
    for (const [key, info] of tagTf.entries()) {
      const df = tagClusterDf.get(key) ?? 1;
      const idf = Math.log((continentCount + 1.5) / (df + 0.5)) + 0.6;
      addCandidate(info.display, (info.count / m) * 4.5 * idf + Math.log1p(info.count));
    }

    // 3. 标题 / 小节短语 c-TF-IDF
    const phraseTf = new Map<string, { display: string; count: number }>();
    for (const i of memberIndices) {
      const uniq = new Set<string>();
      for (const p of cardPhrases[i]) {
        const key = p.toLowerCase();
        if (uniq.has(key)) continue;
        uniq.add(key);
        const prev = phraseTf.get(key);
        if (prev) prev.count += 1;
        else phraseTf.set(key, { display: p, count: 1 });
      }
    }
    for (const [key, info] of phraseTf.entries()) {
      const df = phraseClusterDf.get(key) ?? 1;
      const idf = Math.log((continentCount + 1.5) / (df + 0.5)) + 0.5;
      addCandidate(info.display, (info.count / m) * 3.4 * idf + Math.log1p(info.count) * 0.7);
    }

    // 4. 离线 TF-IDF 特征词兜底
    if (scoreMap.size < 3) {
      const termSum = new Map<string, number>();
      for (const i of memberIndices) {
        const vec = localIdx.vectors.get(cards[i].id);
        if (!vec) continue;
        for (const [term, w] of vec.entries()) {
          if (term.length < 2) continue;
          termSum.set(term, (termSum.get(term) ?? 0) + w);
        }
      }
      const topTerms = [...termSum.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
      for (const [term, score] of topTerms) {
        addCandidate(term, score * 0.25);
      }
    }

    const ranked = [...scoreMap.values()].sort((a, b) => b.score - a.score);
    // 去重子串重叠的候选词
    const picked: string[] = [];
    for (const cand of ranked) {
      const lower = cand.display.toLowerCase();
      const overlaps = picked.some((p) => {
        const pl = p.toLowerCase();
        return pl.includes(lower) || lower.includes(pl);
      });
      if (overlaps) continue;
      picked.push(cand.display);
      if (picked.length >= 4) break;
    }

    if (picked.length === 0) {
      const topCard = [...memberIndices].sort((a, b) => importanceArr[b] - importanceArr[a])[0];
      const fallback = cardLabel(cards[topCard]).slice(0, 12) || '知识板块';
      return { label: fallback, keywords: [] };
    }
    return {
      label: picked[0].slice(0, 16),
      keywords: picked.slice(1, 4),
    };
  };

  // 10. 构建 L1 大洲（Continents）+ L2 子区域（Regions）+ 等高线地形
  const continents: AtlasContinent[] = [];
  const regions: AtlasRegion[] = [];
  const nodeRegionId = new Array<string>(n).fill('');
  const nodeIsLandmark = new Uint8Array(n);
  const usedContinentLabels = new Set<string>();

  for (let c = 0; c < continentCount; c += 1) {
    const members = clusterGroups[c];
    if (members.length === 0) continue;

    const continentId = `cont_${c}`;
    const sortedByImp = [...members].sort((a, b) => importanceArr[b] - importanceArr[a]);

    // 判断是否为弱连接群岛
    let avgInternalSim = 0;
    if (members.length > 1) {
      let pairs = 0;
      for (let a = 0; a < members.length; a += 1) {
        for (let b = a + 1; b < members.length; b += 1) {
          avgInternalSim += simMatrix[members[a] * n + members[b]];
          pairs += 1;
        }
      }
      avgInternalSim /= Math.max(1, pairs);
    }
    const isArchipelago =
      layoutMode !== 'library' &&
      continentCount >= 2 &&
      members.length >= 2 &&
      avgInternalSim < 0.09 &&
      c === continentCount - 1;

    const named = isArchipelago
      ? { label: '探索群岛', keywords: ['待连接', '跨领域碎片'] }
      : pickClusterNames(members, usedContinentLabels, true);
    usedContinentLabels.add(named.label.toLowerCase());

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let cx = 0;
    let cy = 0;
    for (const i of members) {
      if (xs[i] < minX) minX = xs[i];
      if (xs[i] > maxX) maxX = xs[i];
      if (ys[i] < minY) minY = ys[i];
      if (ys[i] > maxY) maxY = ys[i];
      cx += xs[i];
      cy += ys[i];
    }
    cx /= members.length;
    cy /= members.length;
    let maxRad = 70;
    for (const i of members) {
      const r = Math.hypot(xs[i] - cx, ys[i] - cy);
      if (r + 56 > maxRad) maxRad = r + 56;
    }

    // 细分 L2 子区域（>= 5 张卡的大洲拆 2–4 个子群落，否则 1 个子区域）
    const subCount = members.length >= 14 ? 4 : members.length >= 9 ? 3 : members.length >= 5 ? 2 : 1;
    const subAssign =
      subCount > 1 ? deterministicSpatialKMeans(members, xs, ys, subCount) : new Array(members.length).fill(0);

    const subBuckets = new Map<number, number[]>();
    members.forEach((nodeIdx, pos) => {
      const s = subAssign[pos];
      const list = subBuckets.get(s);
      if (list) list.push(nodeIdx);
      else subBuckets.set(s, [nodeIdx]);
    });

    const regionIds: string[] = [];
    const landmarkIds: string[] = [];
    const usedRegionLabels = new Set<string>([named.label.toLowerCase()]);

    let regSeq = 0;
    for (const [, subMembers] of subBuckets.entries()) {
      if (subMembers.length === 0) continue;
      const regionId = `${continentId}_reg_${regSeq}`;
      regSeq += 1;
      regionIds.push(regionId);

      const subSorted = [...subMembers].sort((a, b) => importanceArr[b] - importanceArr[a]);
      const topLandmarkIdx = subSorted[0];
      nodeIsLandmark[topLandmarkIdx] = 1;
      landmarkIds.push(cards[topLandmarkIdx].id);
      if (subSorted.length >= 6) {
        nodeIsLandmark[subSorted[1]] = 1;
        landmarkIds.push(cards[subSorted[1]].id);
      }

      let rcx = 0;
      let rcy = 0;
      for (const idxItem of subMembers) {
        nodeRegionId[idxItem] = regionId;
        rcx += xs[idxItem];
        rcy += ys[idxItem];
      }
      rcx /= subMembers.length;
      rcy /= subMembers.length;
      let rRad = 52;
      for (const idxItem of subMembers) {
        const d = Math.hypot(xs[idxItem] - rcx, ys[idxItem] - rcy) + 34;
        if (d > rRad) rRad = d;
      }

      const regNamed =
        subBuckets.size === 1
          ? { label: named.keywords[0] || named.label, keywords: named.keywords.slice(1) }
          : pickClusterNames(subMembers, usedRegionLabels, false);
      usedRegionLabels.add(regNamed.label.toLowerCase());

      regions.push({
        id: regionId,
        continentId,
        label: regNamed.label,
        keywords: regNamed.keywords,
        colorIndex: c,
        cx: rcx,
        cy: rcy,
        radius: rRad,
        cardIds: subMembers.map((i) => cards[i].id),
        landmarkId: cards[topLandmarkIdx].id,
      });
    }

    // 生成该大洲的 Marching Squares 矢量分形等高线与科技防区凸包
    const contourPoints = members.map((i) => ({
      x: xs[i],
      y: ys[i],
      weight: 0.75 + importanceArr[i] * 0.65,
    }));
    const contours = buildContinentContours(contourPoints);
    const hull = buildPaddedHull(contourPoints, 52);

    // 副标题拼出最具信息量的关键词
    const subtitle =
      named.keywords.length > 0
        ? named.keywords.slice(0, 3).join(' · ')
        : cardLabel(cards[sortedByImp[0]]).slice(0, 18);

    continents.push({
      id: continentId,
      label: named.label,
      subtitle,
      keywords: named.keywords,
      colorIndex: c,
      cx,
      cy,
      radius: maxRad,
      bounds: {
        minX: minX - 72,
        minY: minY - 72,
        maxX: maxX + 72,
        maxY: maxY + 72,
      },
      cardIds: members.map((i) => cards[i].id),
      regionIds,
      landmarkIds: Array.from(new Set(landmarkIds)),
      contours,
      hull,
      ...(isArchipelago ? { isArchipelago: true } : {}),
    });
  }

  // 11. 汇总跨洲主干通道（AtlasContinentBridge）
  const bridgeMap = new Map<
    string,
    { from: string; to: string; explicitCount: number; semanticCount: number; totalWeight: number; terms: Map<string, number> }
  >();
  const allEdges: AtlasEdge[] = [...activeExplicitEdges, ...semanticEdges];

  for (const edge of allEdges) {
    const i = indexById.get(edge.source);
    const j = indexById.get(edge.target);
    if (i === undefined || j === undefined) continue;
    const cA = continentAssign[i];
    const cB = continentAssign[j];
    if (cA === cB) continue;
    const [uC, vC] = cA < cB ? [cA, cB] : [cB, cA];
    const key = `${uC}:${vC}`;
    let rec = bridgeMap.get(key);
    if (!rec) {
      rec = {
        from: `cont_${uC}`,
        to: `cont_${vC}`,
        explicitCount: 0,
        semanticCount: 0,
        totalWeight: 0,
        terms: new Map<string, number>(),
      };
      bridgeMap.set(key, rec);
    }
    if (edge.kind === 'semantic') rec.semanticCount += 1;
    else rec.explicitCount += 1;
    rec.totalWeight += edge.weight;
    for (const term of edge.sharedTerms ?? []) {
      rec.terms.set(term, (rec.terms.get(term) ?? 0) + 1);
    }
    if (edge.label) rec.terms.set(edge.label, (rec.terms.get(edge.label) ?? 0) + 2);
  }

  const bridges: AtlasContinentBridge[] = [...bridgeMap.values()]
    .sort((a, b) => b.totalWeight - a.totalWeight)
    .slice(0, 24)
    .map((b) => ({
      fromContinentId: b.from,
      toContinentId: b.to,
      explicitCount: b.explicitCount,
      semanticCount: b.semanticCount,
      totalWeight: Math.round(b.totalWeight * 100) / 100,
      sampleTerms: [...b.terms.entries()]
        .sort((a, b2) => b2[1] - a[1])
        .slice(0, 2)
        .map(([term]) => term),
    }));

  // 12. 组装最终节点表与世界边界
  const updatedSpan = Math.max(1, maxUpdated - minUpdated);
  let wMinX = Infinity;
  let wMaxX = -Infinity;
  let wMinY = Infinity;
  let wMaxY = -Infinity;

  const nodes: AtlasNode[] = cards.map((card, i) => {
    const title = cardLabel(card);
    const lib = idx.librariesById.get(card.libraryId);
    const folderTitle = card.folderId ? (folderNameByKey.get(`${card.libraryId}:${card.folderId}`) ?? null) : null;
    const ts = card.updatedAt || card.createdAt || 0;
    const recencyNorm = maxUpdated === minUpdated ? 0.65 : (ts - minUpdated) / updatedSpan;
    const imp = importanceArr[i];
    const radius = 6.5 + imp * 9.5;
    const x = Math.round(xs[i] * 10) / 10;
    const y = Math.round(ys[i] * 10) / 10;
    if (x < wMinX) wMinX = x;
    if (x > wMaxX) wMaxX = x;
    if (y < wMinY) wMinY = y;
    if (y > wMaxY) wMaxY = y;

    const expDeg = explicitNeighbors[i].size;
    return {
      id: card.id,
      title,
      excerpt: extractCardExcerpt(card, title),
      headings: extractCardHeadings(card),
      libraryId: card.libraryId,
      libraryTitle: lib?.title ?? '未归类',
      libraryIcon: lib?.icon ?? '📥',
      folderTitle,
      cardType: card.cardType,
      authorType: card.authorType,
      tags: selectCardTags(card),
      createdAt: card.createdAt,
      updatedAt: card.updatedAt,
      recencyNorm: Math.round(recencyNorm * 1000) / 1000,
      x,
      y,
      continentId: `cont_${continentAssign[i]}`,
      regionId: nodeRegionId[i],
      colorIndex: continentAssign[i],
      explicitDegree: expDeg,
      semanticDegree: semDegArr[i],
      importance: Math.round(imp * 1000) / 1000,
      radius: Math.round(radius * 10) / 10,
      isLandmark: nodeIsLandmark[i] === 1,
      isOrphan: expDeg === 0 && semDegArr[i] === 0,
      pinned: Boolean(card.pinnedAt),
      semanticNeighbors: semanticNeighborLists[i],
    };
  });

  // 合并等高线边界确保 fitAll 完整包住海岸线
  for (const cont of continents) {
    if (cont.bounds.minX < wMinX) wMinX = cont.bounds.minX;
    if (cont.bounds.maxX > wMaxX) wMaxX = cont.bounds.maxX;
    if (cont.bounds.minY < wMinY) wMinY = cont.bounds.minY;
    if (cont.bounds.maxY > wMaxY) wMaxY = cont.bounds.maxY;
  }

  return {
    nodes,
    edges: allEdges,
    continents,
    regions,
    bridges,
    worldBounds: {
      minX: wMinX - 80,
      minY: wMinY - 80,
      maxX: wMaxX + 80,
      maxY: wMaxY + 80,
    },
    semanticEngine,
    neuralCoverage: Math.round(neuralCoverage * 100) / 100,
    layoutMode,
  };
}
