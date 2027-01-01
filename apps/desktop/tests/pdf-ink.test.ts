import { describe, expect, it } from 'vitest';
import { MemoryAssetStore } from '@lumir/core/data/assets';
import { buildSeedDb } from '@/data/seed';
import { checkInvariants } from '@lumir/core/domain/invariants';
import { normalizeDb } from '@lumir/core/domain/migrate';
import {
  createPdfExcerptCard,
  createView,
  deleteView,
  mountCardToView,
  normalizeViewItems,
  setPdfViewPage,
} from '@lumir/core/domain/ops';
import { docHasContent, markdownFromDoc, normalizeRichDoc, plainTextFromDoc } from '@lumir/core/domain/richdoc';
import { selectPdfViewCardsByPage, selectViewCardCount } from '@lumir/core/domain/selectors';
import type { InkStroke, PdfViewConfig } from '@lumir/core/domain/types';
import {
  compactInkPoints,
  hitTestStroke,
  hitTestStrokeSegment,
  parseStrokes,
  serializeStrokes,
  strokeToSvgPath,
} from '@lumir/core/lib/ink';
import { viewMarkdown, viewOutlineText } from '@/lib/share';

function samplePdfConfig(overrides: Partial<PdfViewConfig> = {}): PdfViewConfig {
  return {
    assetId: 'asset_demo_1',
    fileName: 'attention-is-all-you-need.pdf',
    fileSize: 2_450_000,
    pageCount: 15,
    currentPage: 1,
    ...overrides,
  };
}

function sampleStroke(id = 'st_1'): InkStroke {
  return {
    id,
    tool: 'pen',
    color: '#4f46e5',
    size: 3.5,
    opacity: 1,
    points: [
      [10, 10, 0.5],
      [25, 18, 0.7],
      [50, 30, 0.6],
      [80, 42, 0.5],
    ],
  };
}

describe('旁路二进制资产与墨迹仓储（MemoryAssetStore）', () => {
  it('支持存取 PDF ArrayBuffer（返回独立副本）与按页增删墨迹', async () => {
    const store = new MemoryAssetStore();
    const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]).buffer; // %PDF-

    await store.putAsset({
      id: 'asset_pdf_1',
      kind: 'pdf',
      name: 'paper.pdf',
      mimeType: 'application/pdf',
      size: 5,
      data: bytes,
      createdAt: 1000,
      updatedAt: 1000,
    });

    const fetched = await store.getAsset('asset_pdf_1');
    expect(fetched).not.toBeNull();
    expect(fetched!.name).toBe('paper.pdf');
    expect(new Uint8Array(fetched!.data)).toEqual(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]));

    // 确认返回副本不会被外部修改污染仓内数据
    new Uint8Array(fetched!.data)[0] = 0;
    const fetchedAgain = await store.getAsset('asset_pdf_1');
    expect(new Uint8Array(fetchedAgain!.data)[0]).toBe(0x25);

    // 按页读写墨迹（page = 0 给白板，page >= 1 给 PDF）
    await store.putPageStrokes('view_pdf_1', 3, [sampleStroke('st_a')]);
    await store.putPageStrokes('view_pdf_1', 1, [sampleStroke('st_b')]);
    expect(await store.listViewAnnotatedPages('view_pdf_1')).toEqual([1, 3]);
    expect((await store.getPageStrokes('view_pdf_1', 3)).length).toBe(1);

    // 写空数组自动清理该页记录
    await store.putPageStrokes('view_pdf_1', 1, []);
    expect(await store.listViewAnnotatedPages('view_pdf_1')).toEqual([3]);

    // 删整个视图的墨迹
    await store.deleteViewAnnotations('view_pdf_1');
    expect(await store.listViewAnnotatedPages('view_pdf_1')).toEqual([]);

    await store.clear();
    expect(await store.listAssetIds()).toEqual([]);
  });
});

describe('手写墨迹引擎（lib/ink.ts）', () => {
  it('点压缩、序列化/反序列化、SVG 轮廓与橡皮命中检测', () => {
    const dense: Array<[number, number, number]> = [
      [0, 0, 0.5],
      [0.2, 0.2, 0.5], // 过近应合并
      [10, 10, 0.8],
      [20, 20, 0.4],
    ];
    const compact = compactInkPoints(dense, 1.2);
    expect(compact.length).toBe(3);

    const stroke = sampleStroke();
    const json = serializeStrokes([stroke]);
    const parsed = parseStrokes(json);
    expect(parsed.length).toBe(1);
    expect(parsed[0].color).toBe('#4f46e5');
    expect(parsed[0].points.length).toBe(stroke.points.length);

    const svgPath = strokeToSvgPath(parsed[0], 1);
    expect(svgPath.startsWith('M ')).toBe(true);
    expect(svgPath.endsWith('Z')).toBe(true);
    // 闭合二次贝塞尔中点样条只使用显式 Q 控制点，不出现会引发反射尖刺的 T 命令
    expect(svgPath.includes(' Q ')).toBe(true);
    expect(svgPath.includes(' T ')).toBe(false);

    // 橡皮命中笔画线段中点，远离时未命中
    expect(hitTestStroke(stroke, 25, 18, 8)).toBe(true);
    expect(hitTestStroke(stroke, 200, 200, 8)).toBe(false);

    // 快速横扫橡皮擦：两端都在笔画外侧但轨迹穿过了笔画，仍能精准命中
    expect(hitTestStrokeSegment(stroke, 25, -40, 25, 80, 6)).toBe(true);
    expect(hitTestStrokeSegment(stroke, 150, 0, 200, 50, 6)).toBe(false);
  });
});

describe('RichDoc 手写块（ink block）', () => {
  it('纯手写块文档视为非空，并正确生成纯文本与 Markdown 投影', () => {
    const strokesJson = serializeStrokes([sampleStroke()]);
    const doc = normalizeRichDoc({
      version: 1,
      blocks: [
        {
          type: 'ink',
          props: { strokes: strokesJson, width: 640, height: 280, caption: '矩阵乘法推导' },
        },
      ],
    });
    expect(doc).toBeDefined();
    expect(docHasContent(doc)).toBe(true);
    expect(plainTextFromDoc(doc)).toContain('矩阵乘法推导');
    expect(markdownFromDoc(doc)).toContain('[手写笔记 · 矩阵乘法推导]');
  });

  it('新建空白手写块也合法（立即可保存后进入编辑）', () => {
    const doc = normalizeRichDoc({
      version: 1,
      blocks: [{ type: 'ink', props: { strokes: '[]', width: 640, height: 280, caption: '' } }],
    });
    expect(docHasContent(doc)).toBe(true);
  });
});

describe('PDF 视图领域操作、不变量、迁移与导出', () => {
  it('新建 PDF 视图 → 翻页 → 摘录手写卡 → 跨视图复用全链路通过不变量', () => {
    const seed = buildSeedDb();
    const lib = seed.libraries.find((l) => !l.isSystem)!;

    const created = createView(seed, {
      libraryId: lib.id,
      title: 'Attention 精读',
      viewType: 'pdf',
      pdf: samplePdfConfig(),
    });
    expect(created.view.viewType).toBe('pdf');
    expect(created.view.config?.pdf?.pageCount).toBe(15);
    expect(checkInvariants(created.db)).toEqual([]);

    // 翻页钳制到 1..pageCount
    const paged = setPdfViewPage(created.db, created.view.id, 99);
    expect(paged.views.find((v) => v.id === created.view.id)?.config?.pdf?.currentPage).toBe(15);
    expect(checkInvariants(paged)).toEqual([]);

    // 在第 5 页创建一张手写摘录卡（带归一化 anchorRect）
    const excerpt = createPdfExcerptCard(paged, {
      viewId: created.view.id,
      page: 5,
      anchorRect: { x: 0.1, y: 0.2, width: 0.5, height: 0.25 },
      doc: {
        version: 1,
        blocks: [
          {
            type: 'ink',
            props: {
              strokes: serializeStrokes([sampleStroke()]),
              width: 640,
              height: 280,
              caption: 'Self-Attention 推导',
            },
          },
        ],
      },
    });
    expect(excerpt).not.toBeNull();
    expect(excerpt!.card.libraryId).toBe(lib.id);
    expect(excerpt!.item.page).toBe(5);
    expect(excerpt!.item.anchorRect).toEqual({ x: 0.1, y: 0.2, width: 0.5, height: 0.25 });
    expect(checkInvariants(excerpt!.db)).toEqual([]);
    expect(selectViewCardCount(excerpt!.db, created.view.id)).toBe(1);

    // 同一张手写摘录卡可以直接跨视图挂载到现有白板，一卡多视图零复制
    const board = excerpt!.db.views.find((v) => v.viewType === 'board')!;
    const mountedToBoard = mountCardToView(excerpt!.db, board.id, excerpt!.card.id);
    expect(mountedToBoard.reason).toBe('ok');
    expect(checkInvariants(mountedToBoard.db)).toEqual([]);

    // 按页分组查询 + Markdown/大纲导出
    const groups = selectPdfViewCardsByPage(mountedToBoard.db, created.view.id);
    expect(groups.length).toBe(1);
    expect(groups[0].page).toBe(5);

    const pdfView = mountedToBoard.db.views.find((v) => v.id === created.view.id)!;
    const md = viewMarkdown(mountedToBoard.db, pdfView);
    expect(md).toContain('## 第 5 页');
    expect(md).toContain('Self-Attention 推导');
    expect(viewOutlineText(mountedToBoard.db, pdfView)).toContain('- 第 5 页');

    // normalizeDb & normalizeViewItems 完整保留 PDF 视图与页码锚点
    const migrated = normalizeDb(structuredClone(mountedToBoard.db));
    expect(checkInvariants(migrated)).toEqual([]);
    const restoredItem = migrated.viewItems.find((i) => i.id === excerpt!.item.id);
    expect(restoredItem?.itemKind === 'card' && restoredItem.page).toBe(5);

    const normalized = normalizeViewItems(migrated);
    expect(checkInvariants(normalized)).toEqual([]);

    // 删除 PDF 视图：卡片仍在主库与白板里
    const afterDelete = deleteView(mountedToBoard.db, created.view.id);
    expect(checkInvariants(afterDelete)).toEqual([]);
    expect(afterDelete.cards.some((c) => c.id === excerpt!.card.id)).toBe(true);
  });

  it('不变量准确拦截非法 PDF 配置与越界页码/锚点', () => {
    const seed = buildSeedDb();
    const lib = seed.libraries.find((l) => !l.isSystem)!;
    expect(() =>
      createView(seed, { libraryId: lib.id, title: '坏 PDF', viewType: 'pdf' }),
    ).toThrow();

    const created = createView(seed, {
      libraryId: lib.id,
      title: '测试 PDF',
      viewType: 'pdf',
      pdf: samplePdfConfig({ pageCount: 3 }),
    });
    const excerpt = createPdfExcerptCard(created.db, {
      viewId: created.view.id,
      page: 2,
      doc: { version: 1, blocks: [{ type: 'paragraph', content: [{ type: 'text', text: '要点' }] }] },
    })!;

    // 伪造越界 page
    const broken = structuredClone(excerpt.db);
    const badItem = broken.viewItems.find((i) => i.id === excerpt.item.id)!;
    if (badItem.itemKind === 'card') badItem.page = 99;
    expect(checkInvariants(broken).some((e) => e.includes('page 越界'))).toBe(true);

    // 伪造越界 anchorRect
    const brokenRect = structuredClone(excerpt.db);
    const badRectItem = brokenRect.viewItems.find((i) => i.id === excerpt.item.id)!;
    if (badRectItem.itemKind === 'card') {
      badRectItem.anchorRect = { x: -0.2, y: 0, width: 2, height: 0.5 };
    }
    expect(checkInvariants(brokenRect).some((e) => e.includes('anchorRect 越界'))).toBe(true);
  });
});
