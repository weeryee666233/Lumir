/**
 * Vault 本地 Markdown 镜像生成器（纯函数，无 Tauri 依赖，可独立单测）。
 *
 * 将权威快照 CrystalDb 映射为人类可读的 `notes/<主库>/<文件夹>/<标题>__<短id>.md` 文件集：
 * - 带标准 YAML Frontmatter（id / library / folder / tags / createdAt / updatedAt），方便 Obsidian / VS Code / Git 检索；
 * - 同一目录下文件名去重，短 ID 保证改标题后仍具唯一性且不覆盖其它卡片；
 * - 忽略已移入回收站（trashed）的卡片。
 */

import { cardMarkdown, cardTitleOf, sanitizeFileName } from '@/lib/share';
import { selectCardTags, selectFolderPath } from '@/domain/selectors';
import type { Card, CrystalDb, Library } from '@/domain/types';

export interface MarkdownMirrorFile {
  /** 相对于 `<vault>/notes/` 的正斜杠路径 */
  relativePath: string;
  content: string;
}

interface CachedMirrorEntry {
  card: Card;
  libTitle: string;
  folderTitle: string | null;
  basePath: string;
  relativePath: string;
}

export interface MarkdownMirrorIndex {
  entries: Map<string, CachedMirrorEntry>;
}

export interface MarkdownMirrorDelta {
  upserts: MarkdownMirrorFile[];
  removes: string[];
  /** 首次同步或索引重置时为 true，通知后端做全量对账并清理遗留孤儿文件 */
  fullSync: boolean;
  nextIndex: MarkdownMirrorIndex;
}

const YAML_RESERVED_SCALAR_RE = /^(?:true|false|null|yes|no|on|off|~|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/i;

function yamlEscape(value: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = String(value ?? '').replace(/[\r\n\u0085\u2028\u2029\u0000-\u001f\u007f]+/g, ' ').trim();
  if (!cleaned) return '""';
  if (/[:#?[\]{}&*!|>'"%@`,-]|^\s|\s$/.test(cleaned) || YAML_RESERVED_SCALAR_RE.test(cleaned)) {
    return JSON.stringify(cleaned);
  }
  return cleaned;
}

function shortIdOf(id: string): string {
  const alnum = id.replace(/[^a-zA-Z0-9]/g, '');
  return (alnum.slice(-6) || 'card').toLowerCase();
}

function buildCardBasePath(card: Card, libTitle: string, folderSegments: string[]): string {
  const libSegment = sanitizeFileName(libTitle || '未归类', 'library');
  const safeFolders = folderSegments.map((seg) => sanitizeFileName(seg, 'folder')).filter(Boolean);
  const rawTitle = sanitizeFileName(cardTitleOf(card), 'card');
  const title = Array.from(rawTitle).slice(0, 48).join('').replace(/^[.\s]+|[.\s]+$/g, '') || 'card';
  const shortId = shortIdOf(card.id);
  const dirPrefix = safeFolders.length > 0 ? `${libSegment}/${safeFolders.join('/')}` : libSegment;
  return `${dirPrefix}/${title}__${shortId}`;
}

function allocateUniqueRelativePath(basePath: string, usedPaths: Set<string>): string {
  let relativePath = `${basePath}.md`;
  let suffix = 2;
  while (usedPaths.has(relativePath.toLowerCase())) {
    relativePath = `${basePath}_${suffix}.md`;
    suffix += 1;
  }
  usedPaths.add(relativePath.toLowerCase());
  return relativePath;
}

function renderCardMirrorContent(card: Card, lib: Library | undefined, folderPathLabel: string | null): string {
  const tags = selectCardTags(card);
  const frontmatterLines = [
    '---',
    `id: ${yamlEscape(card.id)}`,
    `type: ${card.cardType}`,
    `library: ${yamlEscape(lib?.title || '未归类')}`,
    ...(folderPathLabel ? [`folder: ${yamlEscape(folderPathLabel)}`] : []),
    ...(tags.length > 0 ? [`tags: [${tags.map((t) => yamlEscape(t)).join(', ')}]`] : []),
    `captured: ${yamlEscape(card.capturedDate)}`,
    `updatedAt: ${new Date(Number.isFinite(card.updatedAt) ? card.updatedAt : Date.now()).toISOString()}`,
    '---',
    '',
  ];
  const body = cardMarkdown(card);
  return `${frontmatterLines.join('\n')}${body}\n`;
}

/**
 * 增量计算 Markdown 镜像差异：
 * - `prevIndex` 为 null（首次同步或切换 Vault）时返回 `fullSync = true` 与全部文件，用于对账并清理遗留文件；
 * - 后续保存借助不可变 `Card` 对象引用相等，仅对内容、归属库/文件夹或路径发生变化的卡片重新渲染 Markdown，
 *   未改动卡片完全跳过 `cardMarkdown()` 序列化与磁盘写入；
 * - 若卡片被删除、移入回收站或改名/移动目录，旧路径会自动进入 `removes`。
 */
export function diffVaultMarkdownMirrors(
  prevIndex: MarkdownMirrorIndex | null,
  db: CrystalDb,
): MarkdownMirrorDelta {
  const libMap = new Map(db.libraries.map((lib) => [lib.id, lib]));
  const usedPaths = new Set<string>();
  const usedExactPaths = new Set<string>();
  const nextEntries = new Map<string, CachedMirrorEntry>();
  const upserts: MarkdownMirrorFile[] = [];
  const fullSync = prevIndex === null;

  for (const card of db.cards) {
    if (card.triageStatus === 'trashed') continue;

    const lib = libMap.get(card.libraryId);
    const libTitle = lib?.title || '未归类';
    const folderPath = card.folderId ? selectFolderPath(db, card.libraryId, card.folderId) : [];
    const folderSegments = folderPath.map((f) => f.title);
    const folderTitle = folderSegments.length > 0 ? folderSegments.join('/') : null;

    const prev = prevIndex?.entries.get(card.id);
    const unchangedMeta =
      prev !== undefined &&
      prev.card === card &&
      prev.libTitle === libTitle &&
      prev.folderTitle === folderTitle;

    const basePath = unchangedMeta ? prev.basePath : buildCardBasePath(card, libTitle, folderSegments);
    const relativePath = allocateUniqueRelativePath(basePath, usedPaths);
    usedExactPaths.add(relativePath);

    nextEntries.set(card.id, {
      card,
      libTitle,
      folderTitle,
      basePath,
      relativePath,
    });

    if (fullSync || !unchangedMeta || prev.relativePath !== relativePath) {
      upserts.push({
        relativePath,
        content: renderCardMirrorContent(card, lib, folderTitle),
      });
    }
  }

  const removes: string[] = [];
  if (prevIndex) {
    for (const prev of prevIndex.entries.values()) {
      if (!usedExactPaths.has(prev.relativePath)) {
        removes.push(prev.relativePath);
      }
    }
  }

  return {
    upserts,
    removes,
    fullSync,
    nextIndex: { entries: nextEntries },
  };
}

export function buildVaultMarkdownMirrors(db: CrystalDb): MarkdownMirrorFile[] {
  return diffVaultMarkdownMirrors(null, db).upserts;
}
