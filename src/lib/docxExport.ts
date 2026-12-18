/**
 * 出版级 Word (.docx) 导出器（P0-2）。
 *
 * 通过动态 `import('docx')` 懒加载，零首屏体积负担；
 * 支持将整篇 AssembledDocument 或单张 Card 转换为标准 OpenXML `.docx` 文件：
 * - 标题（H1–H4）、正文与加粗/斜体/下划线/删除线/行内代码/超链接；
 * - 无序 / 有序 / 待办列表、引用块、高亮块（浅底色 + 左侧色条）、分割线；
 * - 表格块、嵌入图片（支持 data:image/*）。
 */

import type { AssembledDocument } from '@/domain/assemble';
import {
  isNoteCard,
  type Card,
  type RichBlock,
  type RichInline,
  type RichTableCell,
  type RichTableContent,
} from '@/domain/types';
import { safeLinkHref } from '@/domain/richdoc';
import {
  cardTitleOf,
  downloadFile,
  fileNameFor,
  interactiveCardSummary,
} from '@/lib/share';

/** 剥离 XML 1.0 非法控制字符（如 PDF 复制粘入的 \x00-\x08 / \x0B / \x0C / \x0E-\x1F），防止 Word 报文件损坏。 */
function cleanXmlText(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
}

type DocxModule = typeof import('docx');
type DocxBlockChild = InstanceType<DocxModule['Paragraph']> | InstanceType<DocxModule['Table']>;

function dataUrlToUint8Array(dataUrl: string): { bytes: Uint8Array; type: 'png' | 'jpg' | 'gif' | 'bmp' } | null {
  const match = dataUrl.match(/^data:image\/(png|jpe?g|gif|bmp);base64,(.+)$/i);
  if (!match) return null;
  const rawExt = match[1].toLowerCase();
  const type = rawExt === 'jpeg' ? 'jpg' : (rawExt as 'png' | 'jpg' | 'gif' | 'bmp');
  try {
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return { bytes, type };
  } catch {
    return null;
  }
}

function buildTextRuns(
  docx: DocxModule,
  content: RichInline[] | string | undefined,
): Array<InstanceType<DocxModule['TextRun']> | InstanceType<DocxModule['ExternalHyperlink']>> {
  if (!content) return [];
  if (typeof content === 'string') {
    const clean = cleanXmlText(content);
    return clean ? [new docx.TextRun({ text: clean })] : [];
  }
  const runs: Array<InstanceType<DocxModule['TextRun']> | InstanceType<DocxModule['ExternalHyperlink']>> = [];
  for (const item of content) {
    if (item.type === 'link' && item.href) {
      const safeHref = safeLinkHref(item.href);
      const innerText = cleanXmlText(
        typeof item.content === 'string'
          ? item.content
          : Array.isArray(item.content)
            ? item.content.map((c) => c.text ?? '').join('')
            : item.href,
      );
      if (safeHref) {
        runs.push(
          new docx.ExternalHyperlink({
            link: cleanXmlText(safeHref),
            children: [
              new docx.TextRun({
                text: innerText || cleanXmlText(safeHref),
                style: 'Hyperlink',
              }),
            ],
          }),
        );
      } else if (innerText) {
        runs.push(new docx.TextRun({ text: innerText }));
      }
      continue;
    }
    if (item.type === 'inlineMath') {
      const latex = cleanXmlText((item as { props?: { latex?: string } }).props?.latex ?? '').trim();
      if (latex) {
        runs.push(
          new docx.TextRun({
            text: latex,
            italics: true,
            font: 'Cambria Math',
          }),
        );
      }
      continue;
    }
    if (item.type === 'cardLink') {
      const props = (item as { props?: { label?: string; anchorLabel?: string } }).props;
      const base = cleanXmlText(props?.label || item.text || '引用卡片');
      const anchor = props?.anchorLabel?.trim() ? ` › ${cleanXmlText(props.anchorLabel.trim())}` : '';
      runs.push(
        new docx.TextRun({
          text: `[[${base}${anchor}]]`,
          bold: true,
          color: '4F46E5',
        }),
      );
      continue;
    }
    const text = cleanXmlText(item.text ?? '');
    if (!text) continue;
    const st = item.styles ?? {};
    runs.push(
      new docx.TextRun({
        text,
        bold: Boolean(st.bold),
        italics: Boolean(st.italic),
        underline: st.underline ? {} : undefined,
        strike: Boolean(st.strike),
        font: st.code ? 'Consolas' : undefined,
        shading: st.code ? { fill: 'F3F4F6' } : undefined,
      }),
    );
  }
  return runs;
}

function cellText(cell: RichTableCell | RichInline[]): string {
  const list = Array.isArray(cell) ? cell : Array.isArray(cell.content) ? cell.content : [];
  return cleanXmlText(list.map((i) => i.text ?? '').join(''));
}

function buildTable(docx: DocxModule, content: RichTableContent): InstanceType<DocxModule['Table']> | null {
  const validRows = content.rows.filter((row) => Array.isArray(row.cells) && row.cells.length > 0);
  if (validRows.length === 0) return null;
  const rows = validRows.map((row, rowIdx) => {
    const isHeader = rowIdx < (content.headerRows ?? 1);
    return new docx.TableRow({
      tableHeader: isHeader,
      children: row.cells.map(
        (cell) =>
          new docx.TableCell({
            shading: isHeader ? { fill: 'F5F3EE' } : undefined,
            children: [
              new docx.Paragraph({
                children: [
                  new docx.TextRun({
                    text: cellText(cell),
                    bold: isHeader,
                  }),
                ],
              }),
            ],
          }),
      ),
    });
  });

  return new docx.Table({
    width: { size: 100, type: docx.WidthType.PERCENTAGE },
    rows,
  });
}

function blocksToDocxChildren(docx: DocxModule, blocks: readonly RichBlock[], depth = 0): DocxBlockChild[] {
  const out: DocxBlockChild[] = [];
  const headingMap = [
    docx.HeadingLevel.HEADING_1,
    docx.HeadingLevel.HEADING_2,
    docx.HeadingLevel.HEADING_3,
    docx.HeadingLevel.HEADING_4,
  ];

  for (const block of blocks) {
    const props = block.props ?? {};

    if (block.type === 'heading') {
      const lvl = Math.min(4, Math.max(1, Math.round(Number(props.level) || 2)));
      out.push(
        new docx.Paragraph({
          heading: headingMap[lvl - 1],
          spacing: { before: 220, after: 100 },
          children: buildTextRuns(docx, block.content as RichInline[] | string | undefined),
        }),
      );
    } else if (block.type === 'section') {
      const lvl = Math.min(4, Math.max(2, depth + 2));
      out.push(
        new docx.Paragraph({
          heading: headingMap[lvl - 1],
          indent: depth > 0 ? { left: 240 * depth } : undefined,
          border: {
            left: {
              style: docx.BorderStyle.SINGLE,
              size: 16,
              color: '6366F1',
              space: 8,
            },
          },
          shading: { fill: 'F8F7F4' },
          spacing: { before: 200, after: 80 },
          children: buildTextRuns(docx, block.content as RichInline[] | string | undefined),
        }),
      );
    } else if (block.type === 'bulletListItem') {
      out.push(
        new docx.Paragraph({
          bullet: { level: Math.min(3, depth) },
          spacing: { after: 60 },
          children: buildTextRuns(docx, block.content as RichInline[] | string | undefined),
        }),
      );
    } else if (block.type === 'numberedListItem') {
      out.push(
        new docx.Paragraph({
          indent: { left: 360 * (depth + 1) },
          spacing: { after: 60 },
          children: [
            new docx.TextRun({ text: '• ' }),
            ...buildTextRuns(docx, block.content as RichInline[] | string | undefined),
          ],
        }),
      );
    } else if (block.type === 'checkListItem') {
      const checked = props.checked === true;
      out.push(
        new docx.Paragraph({
          indent: { left: 320 * (depth + 1) },
          spacing: { after: 60 },
          children: [
            new docx.TextRun({ text: checked ? '☑ ' : '☐ ' }),
            ...buildTextRuns(docx, block.content as RichInline[] | string | undefined),
          ],
        }),
      );
    } else if (block.type === 'quote' || block.type === 'callout') {
      out.push(
        new docx.Paragraph({
          indent: { left: 360 },
          border: {
            left: {
              style: docx.BorderStyle.SINGLE,
              size: 12,
              color: block.type === 'callout' ? '6366F1' : 'A8A29E',
              space: 8,
            },
          },
          shading: block.type === 'callout' ? { fill: 'F6F5FF' } : { fill: 'FAF9F6' },
          spacing: { before: 100, after: 120 },
          children: buildTextRuns(docx, block.content as RichInline[] | string | undefined),
        }),
      );
    } else if (block.type === 'codeBlock') {
      out.push(
        new docx.Paragraph({
          shading: { fill: 'F3F4F6' },
          spacing: { before: 100, after: 120 },
          children: [
            new docx.TextRun({
              text: cleanXmlText(
                typeof block.content === 'string'
                  ? block.content
                  : Array.isArray(block.content)
                    ? block.content.map((c) => c.text ?? '').join('')
                    : '',
              ),
              font: 'Consolas',
              size: 20,
            }),
          ],
        }),
      );
    } else if (block.type === 'table' && block.content && typeof block.content === 'object' && 'rows' in block.content) {
      const table = buildTable(docx, block.content as RichTableContent);
      if (table) out.push(table);
    } else if (block.type === 'divider' || block.type === 'pageBreak') {
      out.push(
        new docx.Paragraph({
          border: {
            bottom: {
              style: docx.BorderStyle.SINGLE,
              size: 6,
              color: 'D6D3CD',
              space: 4,
            },
          },
          spacing: { before: 100, after: 100 },
          children: [],
        }),
      );
    } else if (block.type === 'cardEmbed') {
      const lbl = cleanXmlText(typeof props.label === 'string' && props.label.trim() ? props.label.trim() : '引用卡片');
      out.push(
        new docx.Paragraph({
          shading: { fill: 'F5F3FF' },
          spacing: { before: 80, after: 100 },
          children: [new docx.TextRun({ text: `[[内嵌卡片：${lbl}]]`, bold: true, color: '4F46E5' })],
        }),
      );
    } else if (block.type === 'image' && typeof props.url === 'string') {
      const decoded = dataUrlToUint8Array(props.url);
      if (decoded) {
        out.push(
          new docx.Paragraph({
            spacing: { before: 100, after: 120 },
            children: [
              new docx.ImageRun({
                data: decoded.bytes,
                type: decoded.type,
                transformation: { width: 460, height: 280 },
              }),
            ],
          }),
        );
      }
    } else if (block.type === 'math') {
      const latex = cleanXmlText(typeof props.latex === 'string' ? props.latex.trim() : '');
      if (latex) {
        out.push(
          new docx.Paragraph({
            alignment: docx.AlignmentType.CENTER,
            shading: { fill: 'FAF9F6' },
            spacing: { before: 120, after: 140 },
            children: [
              new docx.TextRun({
                text: latex,
                font: 'Cambria Math',
                size: 22,
              }),
            ],
          }),
        );
      }
    } else if (block.type === 'ink') {
      const caption = cleanXmlText(typeof props.caption === 'string' && props.caption.trim() ? props.caption.trim() : '手写画布');
      out.push(
        new docx.Paragraph({
          spacing: { before: 80, after: 100 },
          children: [new docx.TextRun({ text: `[手写批注：${caption}]`, italics: true, color: '6B7280' })],
        }),
      );
    } else {
      const runs = buildTextRuns(docx, block.content as RichInline[] | string | undefined);
      if (runs.length > 0) {
        out.push(
          new docx.Paragraph({
            spacing: { after: 110, line: 340 },
            children: runs,
          }),
        );
      }
    }

    if (block.children && block.children.length > 0) {
      out.push(...blocksToDocxChildren(docx, block.children, depth + 1));
    }
  }

  return out;
}

export async function buildAssembledDocxBlob(assembled: AssembledDocument): Promise<Blob> {
  const docx = await import('docx');
  const children: DocxBlockChild[] = [
    new docx.Paragraph({
      heading: docx.HeadingLevel.TITLE,
      spacing: { after: 120 },
      children: [new docx.TextRun({ text: cleanXmlText(assembled.title), bold: true })],
    }),
    new docx.Paragraph({
      spacing: { after: 240 },
      children: [
        new docx.TextRun({
          text: cleanXmlText(`${assembled.subtitle} · ${assembled.totalCards} 张卡片 · 约 ${assembled.totalChars} 字`),
          color: '6B7280',
          size: 20,
        }),
      ],
    }),
  ];

  const headingByLevel = (level: number) =>
    level <= 2 ? docx.HeadingLevel.HEADING_2 : level === 3 ? docx.HeadingLevel.HEADING_3 : docx.HeadingLevel.HEADING_4;

  for (const sec of assembled.sections) {
    children.push(
      new docx.Paragraph({
        heading: headingByLevel(sec.headingLevel),
        spacing: { before: 280, after: 120 },
        children: [new docx.TextRun({ text: sec.title })],
      }),
    );

    for (const entry of sec.entries) {
      const card = entry.card;
      const prefix = entry.done === true ? '✅ ' : entry.done === false ? '☐ ' : '';
      if (isNoteCard(card)) {
        const firstIsHeading = card.payload.doc.blocks[0]?.type === 'heading';
        if (!firstIsHeading) {
          children.push(
            new docx.Paragraph({
              heading: headingByLevel(sec.headingLevel + 1),
              spacing: { before: 180, after: 80 },
              children: [new docx.TextRun({ text: `${prefix}${cardTitleOf(card)}` })],
            }),
          );
        }
        children.push(...blocksToDocxChildren(docx, card.payload.doc.blocks));
      } else {
        children.push(
          new docx.Paragraph({
            shading: { fill: 'F5F3FF' },
            spacing: { before: 120, after: 120 },
            children: [
              new docx.TextRun({
                text: `${prefix}交互卡「${card.payload.title}」：${interactiveCardSummary(card)}`,
                bold: true,
              }),
            ],
          }),
        );
      }
    }
  }

  const document = new docx.Document({
    creator: 'Lumir',
    title: assembled.title,
    sections: [{ children }],
  });

  return docx.Packer.toBlob(document);
}

export async function exportAssembledToDocx(assembled: AssembledDocument): Promise<void> {
  const blob = await buildAssembledDocxBlob(assembled);
  downloadFile(blob, fileNameFor(assembled.title, 'docx', 'lumir-article'));
}

export async function exportCardToDocx(card: Card): Promise<void> {
  const docx = await import('docx');
  const title = cardTitleOf(card);
  const children: DocxBlockChild[] = isNoteCard(card)
    ? blocksToDocxChildren(docx, card.payload.doc.blocks)
    : [
        new docx.Paragraph({
          heading: docx.HeadingLevel.TITLE,
          children: [new docx.TextRun({ text: title })],
        }),
        new docx.Paragraph({
          children: [new docx.TextRun({ text: interactiveCardSummary(card) })],
        }),
      ];

  const document = new docx.Document({
    creator: 'Lumir',
    title,
    sections: [{ children }],
  });
  const blob = await docx.Packer.toBlob(document);
  downloadFile(blob, fileNameFor(title, 'docx', 'lumir-card'));
}
