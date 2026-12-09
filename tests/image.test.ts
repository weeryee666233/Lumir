import { describe, expect, it } from 'vitest';
import {
  IMAGE_PREVIEW_WIDTH_MAX,
  IMAGE_PREVIEW_WIDTH_MIN,
  IMAGE_PREVIEW_WIDTH_PRESETS,
  IMAGE_PREVIEW_WIDTH_STEP,
  LARGE_IMAGE_PREVIEW_WIDTH,
  MAX_IMAGE_DATA_URL_LENGTH,
  MAX_IMAGE_INPUT_BYTES,
  SMALL_IMAGE_PREVIEW_WIDTH,
  buildCompressionPlan,
  clampImagePreviewWidth,
  detectImageFormatFromBytes,
  ensureImageFileName,
  fitsImageDataUrlLimit,
  formatBytes,
  formatImageDisplaySize,
  imageDisplaySizeOf,
  imageExtensionOf,
  imageFailureMessage,
  imageFileExtensionForMime,
  imageFormatOf,
  isHeicFormat,
  isImageFileLike,
  isPassthroughImageFormat,
} from '@/lib/image';

/** 构造文件头：只测纯识别，不需要真实图片。 */
function bytes(...values: number[]): Uint8Array {
  return Uint8Array.from(values);
}

function asciiBytes(text: string): Uint8Array {
  return Uint8Array.from([...text].map((char) => char.charCodeAt(0)));
}

describe('imageExtensionOf', () => {
  it('取小写扩展名，兼容 Windows 路径与大小写', () => {
    expect(imageExtensionOf('IMG_0001.JPG')).toBe('jpg');
    expect(imageExtensionOf('C:\\photos\\IMG_0001.JPEG')).toBe('jpeg');
    expect(imageExtensionOf('D:/a/b/pic.WeBp')).toBe('webp');
    expect(imageExtensionOf(' photo.heic ')).toBe('heic');
  });

  it('没有扩展名 / 点文件 / 尾点都返回空串', () => {
    expect(imageExtensionOf(undefined)).toBe('');
    expect(imageExtensionOf('')).toBe('');
    expect(imageExtensionOf('photo')).toBe('');
    expect(imageExtensionOf('.bashrc')).toBe('');
    expect(imageExtensionOf('photo.')).toBe('');
  });
});

describe('imageFormatOf / isImageFileLike', () => {
  it('Android 选择器返回空 MIME 时仍按扩展名识别', () => {
    const file = { name: 'IMG_20260101_120000.jpg', type: '' };
    expect(imageFormatOf(file)).toBe('jpeg');
    expect(isImageFileLike(file)).toBe(true);
  });

  it('MIME 不是 image/*（如 application/octet-stream）但扩展名是图片', () => {
    const file = { name: 'scan.PNG', type: 'application/octet-stream' };
    expect(imageFormatOf(file)).toBe('png');
    expect(isImageFileLike(file)).toBe(true);
  });

  it('MIME 与扩展名冲突时以扩展名优先（文件名通常是真的）', () => {
    expect(imageFormatOf({ name: 'anim.gif', type: 'image/png' })).toBe('gif');
  });

  it('HEIC / HEIF 能被识别', () => {
    expect(imageFormatOf({ name: 'IMG_0001.HEIC', type: '' })).toBe('heic');
    expect(imageFormatOf({ name: 'IMG_0001.heif', type: 'image/heif' })).toBe('heif');
    expect(isHeicFormat('heic')).toBe(true);
    expect(isHeicFormat('heif')).toBe(true);
    expect(isHeicFormat('jpeg')).toBe(false);
  });

  it('未知 image/* MIME 仍算图片候选（交给解码器判断）', () => {
    const file = { name: 'unknown.bin', type: 'image/jxl' };
    expect(imageFormatOf(file)).toBe('unknown');
    expect(isImageFileLike(file)).toBe(true);
  });

  it('PDF / 文本不会被当成图片', () => {
    expect(imageFormatOf({ name: 'a.pdf', type: 'application/pdf' })).toBe('unknown');
    expect(isImageFileLike({ name: 'a.pdf', type: 'application/pdf' })).toBe(false);
    expect(isImageFileLike({ name: 'notes.txt', type: 'text/plain' })).toBe(false);
  });

  it('GIF / SVG 走原样保留分支，其余位图走重编码', () => {
    expect(isPassthroughImageFormat('gif')).toBe(true);
    expect(isPassthroughImageFormat('svg')).toBe(true);
    expect(isPassthroughImageFormat('jpeg')).toBe(false);
    expect(isPassthroughImageFormat('png')).toBe(false);
  });
});

describe('detectImageFormatFromBytes', () => {
  it('识别 JPEG / PNG / GIF / WebP / BMP / TIFF 文件头', () => {
    expect(detectImageFormatFromBytes(bytes(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10))).toBe('jpeg');
    expect(
      detectImageFormatFromBytes(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00)),
    ).toBe('png');
    expect(detectImageFormatFromBytes(asciiBytes('GIF89a......'))).toBe('gif');
    expect(detectImageFormatFromBytes(asciiBytes('RIFF1234WEBPVP8 '))).toBe('webp');
    expect(detectImageFormatFromBytes(asciiBytes('BM123456'))).toBe('bmp');
    expect(detectImageFormatFromBytes(bytes(0x49, 0x49, 0x2a, 0x00, 0x08))).toBe('tiff');
    expect(detectImageFormatFromBytes(bytes(0x4d, 0x4d, 0x00, 0x2a, 0x00))).toBe('tiff');
  });

  it('识别 HEIC / HEIF / AVIF 的 ftyp 品牌', () => {
    expect(detectImageFormatFromBytes(asciiBytes('0000ftypheic0000'))).toBe('heic');
    expect(detectImageFormatFromBytes(asciiBytes('0000ftypheix0000'))).toBe('heic');
    expect(detectImageFormatFromBytes(asciiBytes('0000ftypmif10000'))).toBe('heif');
    expect(detectImageFormatFromBytes(asciiBytes('0000ftypavif0000'))).toBe('avif');
  });

  it('识别 SVG（含 XML 声明 / BOM / 注释）', () => {
    expect(detectImageFormatFromBytes(asciiBytes('<svg xmlns="http://www.w3.org/2000/svg">'))).toBe('svg');
    expect(
      detectImageFormatFromBytes(asciiBytes('<?xml version="1.0"?><svg viewBox="0 0 1 1">')),
    ).toBe('svg');
    expect(detectImageFormatFromBytes(asciiBytes('<!-- icon --><svg></svg>'))).toBe('svg');
  });

  it('非图片 / 太短的文件头返回 null', () => {
    expect(detectImageFormatFromBytes(bytes(0x25, 0x50, 0x44, 0x46))).toBeNull(); // %PDF
    expect(detectImageFormatFromBytes(bytes(1, 2))).toBeNull();
    expect(detectImageFormatFromBytes(asciiBytes('hello world'))).toBeNull();
  });
});

describe('buildCompressionPlan', () => {
  it('从最长边 1280 开始，先降质量、再逐步缩尺寸', () => {
    const plan = buildCompressionPlan(4000);
    expect(plan.length).toBeGreaterThan(6);
    expect(plan[0]?.edge).toBe(1280);
    // 第一轮：同尺寸两档质量
    expect(plan[0]?.quality).toBeGreaterThan(plan[1]!.quality);
    expect(plan[1]?.edge).toBe(plan[0]?.edge);
    // 之后尺寸严格下降（而不是只试一次 0.72 就放弃）
    const edges = plan.map((step) => step.edge);
    expect(new Set(edges).size).toBeGreaterThanOrEqual(3);
    for (let index = 1; index < edges.length; index += 1) {
      expect(edges[index]!).toBeLessThanOrEqual(edges[index - 1]!);
    }
    for (const step of plan) {
      expect(step.edge).toBeGreaterThanOrEqual(1);
      expect(step.quality).toBeGreaterThan(0);
      expect(step.quality).toBeLessThanOrEqual(1);
    }
  });

  it('小图不会被放大，也不会生成无意义的缩尺寸档位', () => {
    const plan = buildCompressionPlan(200);
    expect(plan[0]?.edge).toBe(200);
    expect(plan.every((step) => step.edge === 200)).toBe(true);
    expect(plan).toHaveLength(2);
  });

  it('异常输入不会让规划崩掉', () => {
    expect(buildCompressionPlan(0)[0]?.edge).toBe(1);
    expect(buildCompressionPlan(Number.NaN)[0]?.edge).toBe(1);
    expect(buildCompressionPlan(Number.POSITIVE_INFINITY)[0]?.edge).toBe(1280);
  });
});

describe('fitsImageDataUrlLimit / formatBytes', () => {
  it('2.2MB 边界', () => {
    expect(fitsImageDataUrlLimit(MAX_IMAGE_DATA_URL_LENGTH)).toBe(true);
    expect(fitsImageDataUrlLimit(MAX_IMAGE_DATA_URL_LENGTH + 1)).toBe(false);
    expect(fitsImageDataUrlLimit(0)).toBe(false);
    expect(fitsImageDataUrlLimit(Number.NaN)).toBe(false);
  });

  it('体积文案覆盖 B / KB / MB', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(3 * 1024 * 1024)).toBe('3.0 MB');
    expect(formatBytes(undefined)).toBe('0 B');
  });
});

describe('ensureImageFileName / imageFileExtensionForMime', () => {
  it('补扩展名、去掉路径与非法字符', () => {
    expect(ensureImageFileName('photo', 'image/webp')).toBe('photo.webp');
    expect(ensureImageFileName('C:\\tmp\\photo.JPG', 'image/jpeg')).toBe('photo.JPG');
    expect(ensureImageFileName('a/b:c*?.png', 'image/png')).toBe('bc.png');
    expect(ensureImageFileName('', 'image/png')).toBe('image.png');
    expect(ensureImageFileName(undefined, 'image/jpeg')).toBe('image.jpg');
    expect(imageFileExtensionForMime('image/webp')).toBe('webp');
    expect(imageFileExtensionForMime('image/heic')).toBe('heic');
    expect(imageFileExtensionForMime('text/plain')).toBe('png');
  });
});

describe('imageFailureMessage', () => {
  it('每条失败文案都带文件名，并给出下一步', () => {
    const cases = [
      { reason: 'too-large-input' as const, size: 40 * 1024 * 1024, needle: '32.0 MB' },
      { reason: 'decode-failed' as const, needle: 'JPG / PNG / WebP' },
      { reason: 'heic-unsupported' as const, needle: '自动转换组件' },
      { reason: 'heic-convert-failed' as const, needle: '导出为 JPEG' },
      { reason: 'passthrough-too-large' as const, size: 5 * 1024 * 1024, needle: 'GIF / SVG' },
      { reason: 'output-too-large' as const, needle: '2000px' },
      { reason: 'zero-size' as const, needle: '0×0' },
      { reason: 'read-failed' as const, needle: '重新选择' },
      { reason: 'unrecognized' as const, needle: '支持 JPG' },
    ];
    for (const item of cases) {
      const message = imageFailureMessage({
        name: 'IMG_0042.HEIC',
        size: item.size,
        reason: item.reason,
      });
      expect(message).toContain('IMG_0042.HEIC');
      expect(message).toContain(item.needle);
    }
  });

  it('输入上限文案与实际常量一致', () => {
    expect(MAX_IMAGE_INPUT_BYTES).toBe(32 * 1024 * 1024);
    expect(
      imageFailureMessage({ name: 'big.jpg', size: MAX_IMAGE_INPUT_BYTES + 1, reason: 'too-large-input' }),
    ).toContain('32.0 MB');
  });

  it('没文件名时用中性主语，不输出空引号', () => {
    const message = imageFailureMessage({ reason: 'decode-failed' });
    expect(message).toContain('这张图片');
    expect(message).not.toContain('「」');
  });

  it('HEIC 转换失败的文案不假装成功，明确要求导出 JPEG', () => {
    const message = imageFailureMessage({ name: 'IMG_0001.HEIC', reason: 'heic-convert-failed' });
    expect(message).toContain('HEIC / HEIF');
    expect(message).toContain('导出为 JPEG');
    expect(message).not.toContain('已转换');
  });
});

describe('图片显示宽度（v3.2：120–720 滑条 + 四档预设）', () => {
  it('常量与滑条网格一致', () => {
    expect(IMAGE_PREVIEW_WIDTH_MIN).toBe(120);
    expect(IMAGE_PREVIEW_WIDTH_MAX).toBe(720);
    expect(IMAGE_PREVIEW_WIDTH_STEP).toBe(20);
    expect([...IMAGE_PREVIEW_WIDTH_PRESETS]).toEqual([180, 300, 480, 720]);
    // 小图档从 260 降到 180（v3.2 验收项）
    expect(SMALL_IMAGE_PREVIEW_WIDTH).toBe(180);
    expect(LARGE_IMAGE_PREVIEW_WIDTH).toBe(720);
    for (const width of IMAGE_PREVIEW_WIDTH_PRESETS) {
      expect(width).toBeGreaterThanOrEqual(IMAGE_PREVIEW_WIDTH_MIN);
      expect(width).toBeLessThanOrEqual(IMAGE_PREVIEW_WIDTH_MAX);
      expect((width - IMAGE_PREVIEW_WIDTH_MIN) % IMAGE_PREVIEW_WIDTH_STEP).toBe(0);
    }
  });

  it('clamp 到 120–720 并落到 20px 网格', () => {
    expect(clampImagePreviewWidth(120)).toBe(120);
    expect(clampImagePreviewWidth(720)).toBe(720);
    expect(clampImagePreviewWidth(0)).toBe(120);
    expect(clampImagePreviewWidth(-40)).toBe(120);
    expect(clampImagePreviewWidth(5000)).toBe(720);
    expect(clampImagePreviewWidth(187)).toBe(180);
    expect(clampImagePreviewWidth(192)).toBe(200);
    expect(clampImagePreviewWidth(133)).toBe(140);
  });

  it('非法 / 缺省宽度回落到全宽（与旧文档兼容）', () => {
    expect(clampImagePreviewWidth(undefined)).toBe(720);
    expect(clampImagePreviewWidth(Number.NaN)).toBe(720);
    expect(clampImagePreviewWidth(Number.POSITIVE_INFINITY)).toBe(720);
  });

  it('旧文档里的 260 仍能落在网格里', () => {
    expect(clampImagePreviewWidth(260)).toBe(260);
  });
});

describe('imageDisplaySizeOf / formatImageDisplaySize', () => {
  it('按原始比例算等比高度', () => {
    expect(imageDisplaySizeOf(300, 1000, 500)).toEqual({ width: 300, height: 150 });
    expect(imageDisplaySizeOf(180, 800, 1200)).toEqual({ width: 180, height: 270 });
    expect(imageDisplaySizeOf(720, 4000, 3000)).toEqual({ width: 720, height: 540 });
  });

  it('宽度先 clamp 再算高度', () => {
    expect(imageDisplaySizeOf(5000, 100, 100)).toEqual({ width: 720, height: 720 });
    expect(imageDisplaySizeOf(10, 100, 50)).toEqual({ width: 120, height: 60 });
  });

  it('原始尺寸未知时返回 null（面板只显示宽度）', () => {
    expect(imageDisplaySizeOf(300, 0, 0)).toBeNull();
    expect(imageDisplaySizeOf(300, undefined, undefined)).toBeNull();
    expect(imageDisplaySizeOf(300, Number.NaN, 200)).toBeNull();
    expect(imageDisplaySizeOf(300, 100, 0)).toBeNull();
  });

  it('「宽 × 高」文案', () => {
    expect(formatImageDisplaySize({ width: 300, height: 150 })).toBe('300 × 150');
    expect(formatImageDisplaySize(null, 720)).toBe('720 × ?');
    expect(formatImageDisplaySize(null)).toBe('');
  });
});