/**
 * Vault 本地 Markdown 镜像生成器（纯函数，无 Tauri 依赖，可独立单测）。
 *
 * 将权威快照 CrystalDb 映射为人类可读的 `notes/<主库>/<文件夹>/<标题>__<短id>.md` 文件集：
 * - 带标准 YAML Frontmatter（id / library / folder / tags / createdAt / updatedAt），方便 Obsidian / VS Code / Git 检索；
 * - 同一目录下文件名去重，短 ID 保证改标题后仍具唯一性且不覆盖其它卡片；
 * - 忽略已移入回收站（trashed）的卡片。
 */

import { cardMarkdown, cardTitleOf, sanitizeFileName } from '@/lib/share';
import { selectCardTags } from '@/domain/selectors';
import type { CrystalDb } from '@/domain/types';

export interface MarkdownMirrorFile {
  /** 相对于 `<vault>/notes/` 的正斜杠路径 */
  relativePath: string;
  content: string;
}

function yamlEscape(value: string): string {
  const cleaned = value.replace(/\r?\n/g, ' ').trim();
  if (!cleaned) return '""';
  if (/[:#[\]{}&*!|>'"%@`,-]|^\s|\s$/.test(cleaned)) {
    return JSON.stringify(cleaned);
  }
  return cleaned;
}

function shortIdOf(id: string): string {
  const alnum = id.replace(/[^a-zA-Z0-9]/g, '');
  return (alnum.slice(-6) || 'card').toLowerCase();
}

export function buildVaultMarkdownMirrors(db: CrystalDb): MarkdownMirrorFile[] {
  const libMap = new Map(db.libraries.map((lib) => [lib.id, lib]));
  const usedPaths = new Set<string>();
  const files: MarkdownMirrorFile[] = [];

  for (const card of db.cards) {
    if (card.triageStatus === 'trashed') continue;

    const lib = libMap.get(card.libraryId);
    const libSegment = sanitizeFileName(lib?.title || '未归类', 'library');
    const folder = lib?.folders?.find((f) => f.id === card.folderId);
    const folderSegment = folder ? sanitizeFileName(folder.title, 'folder') : null;

    const title = sanitizeFileName(cardTitleOf(card), 'card').slice(0, 48);
    const shortId = shortIdOf(card.id);
    const dirPrefix = folderSegment ? `${libSegment}/${folderSegment}` : libSegment;

    let relativePath = `${dirPrefix}/${title}__${shortId}.md`;
    let suffix = 2;
    while (usedPaths.has(relativePath.toLowerCase())) {
      relativePath = `${dirPrefix}/${title}__${shortId}_${suffix}.md`;
      suffix += 1;
    }
    usedPaths.add(relativePath.toLowerCase());

    const tags = selectCardTags(card);
    const frontmatterLines = [
      '---',
      `id: ${yamlEscape(card.id)}`,
      `type: ${card.cardType}`,
      `library: ${yamlEscape(lib?.title || '未归类')}`,
      ...(folder ? [`folder: ${yamlEscape(folder.title)}`] : []),
      ...(tags.length > 0 ? [`tags: [${tags.map((t) => yamlEscape(t)).join(', ')}]`] : []),
      `captured: ${yamlEscape(card.capturedDate)}`,
      `updatedAt: ${new Date(card.updatedAt).toISOString()}`,
      '---',
      '',
    ];

    const body = cardMarkdown(card);
    files.push({
      relativePath,
      content: `${frontmatterLines.join('\n')}${body}\n`,
    });
  }

  return files;
}
