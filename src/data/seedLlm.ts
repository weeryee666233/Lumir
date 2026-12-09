/**
 * 种子扩展：「LLM 原理」主库——两张大白板（Transformer 架构图 / 训练到推理全景）、
 * 一块学习进度看板，以及模拟日常使用的笔记卡（Attention 层、FFN、KV Cache……）。
 * 数据形状与 seed.ts 里对应数组一致，由 seed.ts 直接展开拼接。
 * 白板卡片坐标 = 分区左上角 + 16 内边距，每格 248 宽 + 16 间距；分区宽度 = 卡数 × 264 + 16。
 */
import type { BoardAnchor, SectionColor } from '@/domain/types';

export const LLM_LIB_ID = 'lib_llm';

export const LLM_LIBRARY = {
  id: LLM_LIB_ID,
  title: 'LLM 原理',
  icon: '🧠',
  folders: [
    { id: 'fold_llm_arch', title: '模型结构', sortOrder: 'a0', createdAt: 0, updatedAt: 0 },
    { id: 'fold_llm_train', title: '训练与部署', sortOrder: 'a1', createdAt: 0, updatedAt: 0 },
    { id: 'fold_llm_daily', title: '日常碎片', sortOrder: 'a2', createdAt: 0, updatedAt: 0 },
  ],
};

export const LLM_VIEWS = [
  {
    id: 'view_llm_arch',
    libraryId: LLM_LIB_ID,
    title: 'Transformer 架构图',
    viewType: 'board' as const,
    viewport: { x: 16, y: 40, zoom: 0.6 },
  },
  {
    id: 'view_llm_pipe',
    libraryId: LLM_LIB_ID,
    title: '训练到推理全景',
    viewType: 'board' as const,
    viewport: { x: 16, y: 40, zoom: 0.6 },
  },
  {
    id: 'view_llm_kanban',
    libraryId: LLM_LIB_ID,
    title: 'LLM 学习进度',
    viewType: 'kanban' as const,
    columns: ['待读', '在读', '已吃透'],
  },
];

const sec = (
  id: string,
  viewId: string,
  title: string,
  posX: number,
  posY: number,
  width: number,
  height: number,
  color: SectionColor,
) => ({ id, viewId, title, posX, posY, width, height, color });

export const LLM_SECTIONS = [
  // 架构图：输入 → Block ×N → 输出 + 效率优化
  sec('sec_llm_in', 'view_llm_arch', '① 输入层', 24, 24, 808, 320, 'slate'),
  sec('sec_llm_block', 'view_llm_arch', '② Transformer Block × N', 24, 384, 1080, 320, 'indigo'),
  sec('sec_llm_out', 'view_llm_arch', '③ 输出层', 24, 744, 808, 320, 'emerald'),
  sec('sec_llm_opt', 'view_llm_arch', '④ 效率优化', 856, 744, 544, 320, 'amber'),
  // 全景：预训练 / 后训练 / 部署 / 应用
  sec('sec_llm_pre', 'view_llm_pipe', '① 预训练', 24, 24, 808, 320, 'slate'),
  sec('sec_llm_post', 'view_llm_pipe', '② 后训练', 856, 24, 544, 320, 'indigo'),
  sec('sec_llm_deploy', 'view_llm_pipe', '③ 推理部署', 24, 384, 808, 320, 'emerald'),
  sec('sec_llm_app', 'view_llm_pipe', '④ 应用层', 856, 384, 544, 320, 'amber'),
];

interface Note {
  id: string;
  offset: number;
  time: string;
  libraryId: string;
  text?: string;
  markdown?: string;
}

const note = (id: string, offset: number, time: string, markdown: string): Note => ({
  id,
  offset,
  time,
  libraryId: LLM_LIB_ID,
  markdown,
});

export const LLM_NOTES: Note[] = [
  // ---- ① 输入层 ----
  note('crd_llm_tok', 0, '09:05', [
    '# Tokenizer：文本 → token ID',
    '',
    '- 主流是 BPE / SentencePiece，词表 3 万–15 万',
    '- 中文常被切成 1–2 个字一个 token，同样内容比英文更费 token',
    '- 数字、代码的切法会直接影响算术和编程能力',
    '',
    '> 上下文长度、计费、速度都以 token 为单位。 #LLM #输入',
  ].join('\n')),
  note('crd_llm_emb', 0, '09:12', [
    '# Embedding：ID → 向量',
    '',
    '- 形状 `[vocab, d_model]`，查表即可',
    '- 输入 Embedding 和输出 LM Head 常常共享权重（weight tying）',
    '- d_model：7B ≈ 4096，70B ≈ 8192',
    '',
    '> 语义相近的词，向量也相近。 #LLM #输入',
  ].join('\n')),
  note('crd_llm_rope', 0, '09:20', [
    '# 位置编码：RoPE',
    '',
    '- 注意力本身不知道顺序，必须注入位置信息',
    '- RoPE 把 Q、K 按位置做旋转，点积只和相对距离有关',
    '- 长上下文外推：NTK-aware、YaRN 等缩放 `θ` 的做法',
    '',
    '> 位置编码是长上下文的第一道关。 #LLM #输入',
  ].join('\n')),

  // ---- ② Transformer Block ----
  note('crd_llm_attn', 0, '10:02', [
    '# Self-Attention 层：QKV',
    '',
    '- 每个 token 投影出 Q、K、V：`Q=XWq, K=XWk, V=XWv`',
    '- 打分：`softmax(QKᵀ / √d_k)`，再对 V 加权求和',
    '- 因果掩码：只能看自己和之前的 token',
    '- 复杂度 `O(n²)`，序列越长越贵',
    '',
    '- [x] 手推一遍 shape',
    '- [ ] 搞清楚为什么要除以 √d_k',
    '',
    '> Attention 就是「按相关性从上下文里取信息」。 #LLM #Attention',
  ].join('\n')),
  note('crd_llm_mha', 0, '10:20', [
    '# 多头注意力：MHA / MQA / GQA',
    '',
    '| 方案 | K/V 头数 | KV Cache | 质量 |',
    '| --- | --- | --- | --- |',
    '| MHA | = Q 头数 | 最大 | 最好 |',
    '| GQA | 分组共享 | 中等 | 接近 MHA |',
    '| MQA | 1 | 最小 | 略降 |',
    '',
    '> 现在的开源模型大多用 GQA，省显存又不太掉点。 #LLM #Attention',
  ].join('\n')),
  note('crd_llm_norm', 0, '10:35', [
    '# Add & Norm：残差 + RMSNorm',
    '',
    '- 残差连接：`x + Sublayer(x)`，梯度能直通到底层',
    '- Pre-Norm：先归一化再进子层，深层训练更稳',
    '- RMSNorm 去掉均值，比 LayerNorm 更省',
    '',
    '> 每个 Block 里有两处：Attention 后一处，FFN 后一处。 #LLM #Block',
  ].join('\n')),
  note('crd_llm_ffn', 0, '10:48', [
    '# FFN 层：SwiGLU',
    '',
    '- 先升维到约 `8/3 · d_model`，再降回来',
    '- `SwiGLU(x) = (Swish(xW1) ⊙ xW3) W2`',
    '- 参数量占整个 Block 的约 2/3，知识大多存在这里',
    '',
    '> Attention 负责搬运信息，FFN 负责加工和记忆。 #LLM #Block',
  ].join('\n')),

  // ---- ③ 输出层 ----
  note('crd_llm_head', 0, '11:10', [
    '# LM Head：向量 → 词表 logits',
    '',
    '- 最后一层先过 RMSNorm，再乘 `[d_model, vocab]`',
    '- 只取最后一个位置的 logits 来预测下一个 token',
    '',
    '> 整个模型的目标只有一个：预测下一个 token。 #LLM #输出',
  ].join('\n')),
  note('crd_llm_sample', 0, '11:22', [
    '# 解码与采样',
    '',
    '- Greedy：每步取最大，稳定但呆板',
    '- Temperature：越高越发散；Top-k / Top-p 截断长尾',
    '- 重复惩罚、束搜索、投机解码',
    '',
    '> 同一个模型换采样参数，风格会差很多。 #LLM #输出',
  ].join('\n')),
  note('crd_llm_kv', 0, '11:35', [
    '# KV Cache',
    '',
    '- 生成时已算过的 K、V 缓存起来，每步只算新 token',
    '- 显存 ≈ `2 · 层数 · KV头数 · 头维度 · 序列长 · 字节数`',
    '- 长上下文的瓶颈往往是 KV Cache，而不是权重',
    '',
    '> 这就是 GQA、PagedAttention、KV 量化要解决的事。 #LLM #推理',
  ].join('\n')),

  // ---- ④ 效率优化 ----
  note('crd_llm_flash', 0, '14:05', [
    '# FlashAttention',
    '',
    '- 分块计算，不把 `n×n` 的分数矩阵写回显存',
    '- 结果和标准 Attention 完全一致，只是更快、更省显存',
    '- 瓶颈是显存带宽，不是算力',
    '',
    '> IO-aware：少搬数据比少算更重要。 #LLM #优化',
  ].join('\n')),
  note('crd_llm_moe', 0, '14:20', [
    '# MoE：稀疏专家',
    '',
    '- 把 FFN 换成多个专家，路由器每个 token 只选 top-k 个',
    '- 总参数很大，激活参数很小（如 8 选 2）',
    '- 难点：负载均衡、通信开销',
    '',
    '> 用更多参数换更低的单 token 计算。 #LLM #优化',
  ].join('\n')),

  // ---- 全景：预训练 ----
  note('crd_llm_data', -1, '20:10', [
    '# 数据：清洗、去重、配比',
    '',
    '- 网页、书籍、代码、数学；质量过滤 + MinHash 去重',
    '- 配比（代码 / 数学占比）会明显影响推理能力',
    '- 万亿级 token，数据质量往往比数量更重要',
    '',
    '> #LLM #预训练',
  ].join('\n')),
  note('crd_llm_pretrain', -1, '20:25', [
    '# 预训练：Next-Token Prediction',
    '',
    '- 损失：交叉熵，预测下一个 token',
    '- AdamW + 余弦学习率 + warmup；bf16 混合精度',
    '- 并行：数据 / 张量 / 流水线 / ZeRO 组合使用',
    '',
    '> 得到的是「会续写的基座」，还不会听指令。 #LLM #预训练',
  ].join('\n')),
  note('crd_llm_scaling', -1, '20:40', [
    '# Scaling Law',
    '',
    '- 损失随参数量 N、数据量 D、算力 C 呈幂律下降',
    '- Chinchilla：最优大约每个参数配 20 个 token',
    '- 现在倾向「过训练」小模型，推理时更便宜',
    '',
    '> #LLM #预训练',
  ].join('\n')),

  // ---- 全景：后训练 ----
  note('crd_llm_sft', -1, '21:00', [
    '# SFT：指令微调',
    '',
    '- 用「指令 → 回答」数据继续训练，只对回答部分算损失',
    '- 数据要少而精，几千到几万条高质量样本就有效',
    '- LoRA / QLoRA：只训练低秩增量，单卡也能做',
    '',
    '> #LLM #后训练',
  ].join('\n')),
  note('crd_llm_rlhf', -1, '21:15', [
    '# 偏好对齐：RLHF / DPO',
    '',
    '- RLHF：奖励模型 + PPO，流程重、不稳定',
    '- DPO：直接用偏好对优化，不需要奖励模型',
    '- 推理模型再用可验证奖励做强化学习（GRPO 等）',
    '',
    '> #LLM #后训练',
  ].join('\n')),

  // ---- 全景：推理部署 ----
  note('crd_llm_quant', -2, '19:30', [
    '# 量化：INT8 / INT4',
    '',
    '- 权重量化：GPTQ、AWQ；KV Cache 也可以量化',
    '- 7B 模型：FP16 ≈ 14GB，INT4 ≈ 4GB',
    '- 精度损失在小模型和长推理上更明显',
    '',
    '> #LLM #部署',
  ].join('\n')),
  note('crd_llm_serve', -2, '19:45', [
    '# 推理服务：vLLM',
    '',
    '- PagedAttention：像操作系统分页一样管理 KV Cache',
    '- Continuous Batching：请求随到随进，GPU 不空转',
    '- 指标：TTFT（首字延迟）、TPOT（每字耗时）、吞吐',
    '',
    '> #LLM #部署',
  ].join('\n')),
  note('crd_llm_eval', -2, '20:00', [
    '# 评测',
    '',
    '- 通用：MMLU、GSM8K、HumanEval；对话：Arena 排名',
    '- 公开基准容易被污染，要自建小评测集',
    '- 线上看人工抽检 + 回归集',
    '',
    '> #LLM #评测',
  ].join('\n')),

  // ---- 全景：应用层 ----
  note('crd_llm_rag', -3, '18:20', [
    '# RAG：检索增强生成',
    '',
    '- 流程：切块 → 向量化 → 召回 → 重排 → 拼进提示词',
    '- 解决知识过时和幻觉，不改模型权重',
    '- 难点在切块策略和召回质量，不在生成',
    '',
    '> #LLM #应用',
  ].join('\n')),
  note('crd_llm_agent', -3, '18:40', [
    '# Agent：工具调用循环',
    '',
    '- 循环：思考 → 调用工具 → 观察结果 → 再思考',
    '- 关键是工具描述要准、参数要少、出错能自我修正',
    '- 上下文会越滚越长，需要摘要和记忆',
    '',
    '> #LLM #应用',
  ].join('\n')),

  // ---- 日常碎片（模拟日常记录，不挂在架构图上）----
  note('crd_llm_q1', 0, '22:10', '读 Attention 时的疑问：为什么 QKᵀ 要除以 √d_k？维度大了点积方差变大，softmax 会饱和、梯度变小。 #LLM #疑问'),
  note('crd_llm_q2', 0, '22:25', '想验证：GQA 把 KV 头数从 32 降到 8，KV Cache 就只剩 1/4，70B 模型 32k 上下文能省多少显存？ #LLM #待验证'),
  note('crd_llm_paper', -1, '23:00', [
    '# 论文笔记：Attention Is All You Need',
    '',
    '- 去掉 RNN，只用注意力，训练可以并行',
    '- 原版是 Encoder-Decoder，现在主流 LLM 只用 Decoder',
    '- 位置编码原版是正弦，现在多用 RoPE',
    '',
    '- [x] 读完正文',
    '- [ ] 对照 LLaMA 结构图再读一遍',
    '',
    '> 2017 年的结构，今天依然是骨架。 #LLM #论文',
  ].join('\n')),
  note('crd_llm_misc1', -2, '23:10', '今天在本地跑 7B 的 INT4，显存占 5GB 左右，首字延迟约 300ms。 #LLM #实验'),
  note('crd_llm_misc2', -4, '08:50', '读书清单：《Deep Learning》第 10 章（序列模型）、Karpathy 的 nanoGPT 视频。 #LLM #待读'),
];

/** 卡片 → 库内文件夹。 */
export const LLM_CARD_FOLDERS: Record<string, string> = {
  crd_llm_tok: 'fold_llm_arch',
  crd_llm_emb: 'fold_llm_arch',
  crd_llm_rope: 'fold_llm_arch',
  crd_llm_attn: 'fold_llm_arch',
  crd_llm_mha: 'fold_llm_arch',
  crd_llm_norm: 'fold_llm_arch',
  crd_llm_ffn: 'fold_llm_arch',
  crd_llm_head: 'fold_llm_arch',
  crd_llm_sample: 'fold_llm_arch',
  crd_llm_kv: 'fold_llm_arch',
  crd_llm_flash: 'fold_llm_arch',
  crd_llm_moe: 'fold_llm_arch',
  crd_llm_data: 'fold_llm_train',
  crd_llm_pretrain: 'fold_llm_train',
  crd_llm_scaling: 'fold_llm_train',
  crd_llm_sft: 'fold_llm_train',
  crd_llm_rlhf: 'fold_llm_train',
  crd_llm_quant: 'fold_llm_train',
  crd_llm_serve: 'fold_llm_train',
  crd_llm_eval: 'fold_llm_train',
  crd_llm_rag: 'fold_llm_train',
  crd_llm_agent: 'fold_llm_train',
  crd_llm_q1: 'fold_llm_daily',
  crd_llm_q2: 'fold_llm_daily',
  crd_llm_paper: 'fold_llm_daily',
  crd_llm_misc1: 'fold_llm_daily',
  crd_llm_misc2: 'fold_llm_daily',
};

interface Mount {
  viewId: string;
  cardId: string;
  columnKey?: string;
  doneMinutesAgo?: number;
  sectionId?: string;
  slot?: number;
  posX?: number;
  posY?: number;
}

const A = 'view_llm_arch';
const P = 'view_llm_pipe';
const K = 'view_llm_kanban';
const m = (viewId: string, cardId: string, sectionId: string, slot: number): Mount => ({
  viewId,
  cardId,
  sectionId,
  slot,
});

export const LLM_MOUNTS: Mount[] = [
  m(A, 'crd_llm_tok', 'sec_llm_in', 0),
  m(A, 'crd_llm_emb', 'sec_llm_in', 1),
  m(A, 'crd_llm_rope', 'sec_llm_in', 2),
  m(A, 'crd_llm_attn', 'sec_llm_block', 0),
  m(A, 'crd_llm_mha', 'sec_llm_block', 1),
  m(A, 'crd_llm_norm', 'sec_llm_block', 2),
  m(A, 'crd_llm_ffn', 'sec_llm_block', 3),
  m(A, 'crd_llm_head', 'sec_llm_out', 0),
  m(A, 'crd_llm_sample', 'sec_llm_out', 1),
  m(A, 'crd_llm_kv', 'sec_llm_out', 2),
  m(A, 'crd_llm_flash', 'sec_llm_opt', 0),
  m(A, 'crd_llm_moe', 'sec_llm_opt', 1),
  // 自由卡：读书时的疑问，散落在画布右上角
  { viewId: A, cardId: 'crd_llm_q1', posX: 880, posY: 40 },
  { viewId: A, cardId: 'crd_llm_paper', posX: 1160, posY: 40 },

  m(P, 'crd_llm_data', 'sec_llm_pre', 0),
  m(P, 'crd_llm_pretrain', 'sec_llm_pre', 1),
  m(P, 'crd_llm_scaling', 'sec_llm_pre', 2),
  m(P, 'crd_llm_sft', 'sec_llm_post', 0),
  m(P, 'crd_llm_rlhf', 'sec_llm_post', 1),
  m(P, 'crd_llm_quant', 'sec_llm_deploy', 0),
  m(P, 'crd_llm_serve', 'sec_llm_deploy', 1),
  m(P, 'crd_llm_eval', 'sec_llm_deploy', 2),
  m(P, 'crd_llm_rag', 'sec_llm_app', 0),
  m(P, 'crd_llm_agent', 'sec_llm_app', 1),

  { viewId: K, cardId: 'crd_llm_misc2', columnKey: '待读' },
  { viewId: K, cardId: 'crd_llm_q2', columnKey: '待读' },
  { viewId: K, cardId: 'crd_llm_moe', columnKey: '待读' },
  { viewId: K, cardId: 'crd_llm_paper', columnKey: '在读' },
  { viewId: K, cardId: 'crd_llm_mha', columnKey: '在读' },
  { viewId: K, cardId: 'crd_llm_attn', columnKey: '在读' },
  { viewId: K, cardId: 'crd_llm_tok', columnKey: '已吃透' },
  { viewId: K, cardId: 'crd_llm_emb', columnKey: '已吃透' },
];

const e = (
  viewId: string,
  from: string,
  to: string,
  label: string,
  fromAnchor: BoardAnchor,
  toAnchor: BoardAnchor,
) => ({ viewId, from, to, label, fromAnchor, toAnchor });

export const LLM_EDGES = [
  e(A, 'crd_llm_tok', 'crd_llm_emb', 'ID→向量', 'right', 'left'),
  e(A, 'crd_llm_emb', 'crd_llm_rope', '注入位置', 'right', 'left'),
  e(A, 'crd_llm_rope', 'crd_llm_attn', '送入 Block', 'bottom', 'top'),
  e(A, 'crd_llm_attn', 'crd_llm_mha', '拆成多头', 'right', 'left'),
  e(A, 'crd_llm_mha', 'crd_llm_norm', '残差', 'right', 'left'),
  e(A, 'crd_llm_norm', 'crd_llm_ffn', '加工', 'right', 'left'),
  e(A, 'crd_llm_ffn', 'crd_llm_head', '堆叠 N 层后', 'bottom', 'top'),
  e(A, 'crd_llm_head', 'crd_llm_sample', 'logits', 'right', 'left'),
  e(A, 'crd_llm_sample', 'crd_llm_kv', '循环生成', 'right', 'left'),
  e(A, 'crd_llm_flash', 'crd_llm_kv', '配合', 'left', 'right'),
  e(A, 'crd_llm_q1', 'crd_llm_attn', '疑问', 'bottom', 'top'),

  e(P, 'crd_llm_data', 'crd_llm_pretrain', '喂入', 'right', 'left'),
  e(P, 'crd_llm_pretrain', 'crd_llm_scaling', '指导', 'right', 'left'),
  e(P, 'crd_llm_scaling', 'crd_llm_sft', '基座模型', 'right', 'left'),
  e(P, 'crd_llm_sft', 'crd_llm_rlhf', '再对齐', 'right', 'left'),
  e(P, 'crd_llm_rlhf', 'crd_llm_rag', '落地', 'bottom', 'top'),
  e(P, 'crd_llm_quant', 'crd_llm_serve', '部署', 'right', 'left'),
  e(P, 'crd_llm_serve', 'crd_llm_eval', '回归', 'right', 'left'),
  e(P, 'crd_llm_rag', 'crd_llm_agent', '升级', 'right', 'left'),
];
