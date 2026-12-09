/**
 * 图片 → data URL（本地优先：不上传服务器，直接进卡片文档）。
 *
 * 约束（也写进 docs/EDITOR.md）：
 * - 单张输入 ≤ 32MB；整库一次全量快照，所以落库的 data URL 目标 < 2.2MB；
 * - 位图按「尺寸 × 质量」多轮降采样到 WebP（浏览器没有 WebP 编码器时退 JPEG）；
 * - GIF / SVG 保留原样（避免把动图压成静帧），但同样受 2.2MB 上限约束；
 * - HEIC / HEIF 等 WebView 常见但浏览器未必能解码的格式：先真的尝试解码，
 *   解不开时给**可操作**的提示，而不是只改一句文案。
 *
 * 为什么这么保守：整库是"一次事务全量快照"，一张 10MB 的图会把每次自动保存都拖慢。
 *
 * 本文件顶部的纯函数（格式识别 / 规划 / 体积格式化 / 错误文案 / 文件名）不依赖 DOM，
 * 方便 tests/image.test.ts 在 node 环境直接测；只有导出函数里才碰 Canvas / FileReader。
 */

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

/** 单张输入上限：覆盖手机原图（常见 8–25MB），再大就明确要求先压。 */
export const MAX_IMAGE_INPUT_BYTES = 32 * 1024 * 1024;
/** data URL 长度上限（≈1.65MB 二进制）：与 docs/EDITOR.md 的 2.2MB 约定一致。 */
export const MAX_IMAGE_DATA_URL_LENGTH = 2_200_000;
/** 压缩后的最长边。1280 足够手机阅读，又不会让每次快照都拖库。 */
export const COMPACT_IMAGE_EDGE = 1280;

/**
 * 图片块显示宽度（写进 BlockNote image 块的 previewWidth）。
 *
 * v3.2：不再只有「小图 / 大图」两档，而是 120–720 的连续宽度（步长 20），
 * 四档预设只是滑条上的快捷键。旧文档里的任意 width（含 260）都继续按原值渲染，
 * 读态 / 导出不受影响（previewWidth 只是显示属性，不参与 Markdown 导出）。
 */
export const IMAGE_PREVIEW_WIDTH_MIN = 120;
export const IMAGE_PREVIEW_WIDTH_MAX = 720;
export const IMAGE_PREVIEW_WIDTH_STEP = 20;
/** 四档预设：小(180) / 中(300) / 大(480) / 全宽(720)。 */
export const IMAGE_PREVIEW_WIDTH_PRESETS = [180, 300, 480, 720] as const;
/** 小图档（v3.2 从 260 降到 180：手机上双列摆放更像相册缩略图）。 */
export const SMALL_IMAGE_PREVIEW_WIDTH = 180;
/** 全宽档：与正文 720 同宽，窄屏由容器 max-width 兜底成全宽。 */
export const LARGE_IMAGE_PREVIEW_WIDTH = 720;

/** 显示宽度落到滑条网格上：先 clamp 再按步长取整；非法值回落到全宽。 */
export function clampImagePreviewWidth(width: number | undefined): number {
  const numeric = typeof width === 'number' && Number.isFinite(width) ? width : IMAGE_PREVIEW_WIDTH_MAX;
  const clamped = Math.min(IMAGE_PREVIEW_WIDTH_MAX, Math.max(IMAGE_PREVIEW_WIDTH_MIN, numeric));
  const stepped =
    Math.round((clamped - IMAGE_PREVIEW_WIDTH_MIN) / IMAGE_PREVIEW_WIDTH_STEP) * IMAGE_PREVIEW_WIDTH_STEP +
    IMAGE_PREVIEW_WIDTH_MIN;
  return Math.min(IMAGE_PREVIEW_WIDTH_MAX, Math.max(IMAGE_PREVIEW_WIDTH_MIN, stepped));
}

export interface ImageDisplaySize {
  width: number;
  height: number;
}

/**
 * 已知原始像素与显示宽度时，算等比高度（用于滑条 / 拖拽手柄的实时「宽 × 高」提示）。
 * 原始尺寸未知（图片还没 load 完）时返回 null，调用方只显示宽度。
 */
export function imageDisplaySizeOf(
  previewWidth: number | undefined,
  naturalWidth: number | undefined,
  naturalHeight: number | undefined,
): ImageDisplaySize | null {
  if (
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    !naturalWidth ||
    !naturalHeight ||
    naturalWidth <= 0 ||
    naturalHeight <= 0
  ) {
    return null;
  }
  const width = clampImagePreviewWidth(previewWidth);
  return { width, height: Math.max(1, Math.round((width * naturalHeight) / naturalWidth)) };
}

/** 「宽 × 高」文案（滑条 / 拖拽手柄共用）。 */
export function formatImageDisplaySize(size: ImageDisplaySize | null, fallbackWidth?: number): string {
  if (!size) return typeof fallbackWidth === 'number' ? `${Math.round(fallbackWidth)} × ?` : '';
  return `${size.width} × ${size.height}`;
}

/**
 * 文件选择器的 accept：除 image/* 再列一遍扩展名。
 * Android 文件选择器对"没有 MIME"的照片有时只按扩展名过滤，只写 image/* 会把它们变灰。
 */
export const IMAGE_FILE_ACCEPT =
  'image/*,.jpg,.jpeg,.jpe,.jfif,.png,.webp,.gif,.bmp,.avif,.heic,.heif,.svg,.tif,.tiff';

/** 压缩档位：先同尺寸降质量，仍超限再缩尺寸（避免"一次 0.72 后失败"）。 */
const QUALITY_LADDER_FIRST = [0.86, 0.76] as const;
const QUALITY_LADDER_NEXT = [0.82, 0.72, 0.62] as const;
const COMPRESSION_ROUNDS = 7;

// ---------------------------------------------------------------------------
// 纯函数：格式识别
// ---------------------------------------------------------------------------

export type ImageFormat =
  | 'jpeg'
  | 'png'
  | 'gif'
  | 'webp'
  | 'bmp'
  | 'avif'
  | 'heic'
  | 'heif'
  | 'svg'
  | 'tiff'
  | 'unknown';

export interface ImageFileDescriptor {
  name?: string;
  type?: string;
  size?: number;
}

const EXTENSION_FORMATS: Readonly<Record<string, ImageFormat>> = {
  jpg: 'jpeg',
  jpeg: 'jpeg',
  jpe: 'jpeg',
  jfif: 'jpeg',
  png: 'png',
  apng: 'png',
  gif: 'gif',
  webp: 'webp',
  bmp: 'bmp',
  dib: 'bmp',
  avif: 'avif',
  heic: 'heic',
  heif: 'heif',
  hif: 'heif',
  svg: 'svg',
  tif: 'tiff',
  tiff: 'tiff',
};

const MIME_FORMATS: Readonly<Record<string, ImageFormat>> = {
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/pjpeg': 'jpeg',
  'image/png': 'png',
  'image/apng': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/x-ms-bmp': 'bmp',
  'image/avif': 'avif',
  'image/heic': 'heic',
  'image/heic-sequence': 'heic',
  'image/heif': 'heif',
  'image/heif-sequence': 'heif',
  'image/svg+xml': 'svg',
  'image/tiff': 'tiff',
};

/** 小写扩展名；没有扩展名返回 ''（".bashrc" 这种以点开头的名字不算扩展名）。 */
export function imageExtensionOf(name: string | undefined): string {
  if (!name) return '';
  const base = name.split(/[\\/]/).pop() ?? '';
  const trimmed = base.trim();
  if (trimmed.startsWith('.') && trimmed.indexOf('.', 1) === -1) return '';
  const dot = trimmed.lastIndexOf('.');
  if (dot <= 0 || dot === trimmed.length - 1) return '';
  return trimmed.slice(dot + 1).toLowerCase();
}

/** 归一化 MIME：去参数、小写、去首尾空白。 */
export function normalizeImageMime(type: string | undefined): string {
  if (!type) return '';
  return type.split(';')[0]!.trim().toLowerCase();
}

/**
 * 判断格式。**扩展名优先**：Android 文件选择器经常把 type 给成 ''
 * 或 application/octet-stream，但文件名通常是真的。
 */
export function imageFormatOf(file: ImageFileDescriptor): ImageFormat {
  const extensionFormat = EXTENSION_FORMATS[imageExtensionOf(file.name)];
  if (extensionFormat) return extensionFormat;
  const mimeFormat = MIME_FORMATS[normalizeImageMime(file.type)];
  if (mimeFormat) return mimeFormat;
  return 'unknown';
}

/** 是否"像图片"：已知图片扩展名，或 image/* MIME（含 image/jxl 这类未知编码）。 */
export function isImageFileLike(file: ImageFileDescriptor): boolean {
  if (EXTENSION_FORMATS[imageExtensionOf(file.name)]) return true;
  return normalizeImageMime(file.type).startsWith('image/');
}

export function isHeicFormat(format: ImageFormat): boolean {
  return format === 'heic' || format === 'heif';
}

/** GIF / SVG 必须原样保留（动图、矢量图不能被 canvas 拍成静帧）。 */
export function isPassthroughImageFormat(format: ImageFormat): boolean {
  return format === 'gif' || format === 'svg';
}

function asciiOf(bytes: Uint8Array, start = 0, end = Math.min(bytes.length, 24)): string {
  let text = '';
  for (let index = start; index < end; index += 1) {
    const code = bytes[index] ?? 0;
    text += code >= 32 && code <= 126 ? String.fromCharCode(code) : ' ';
  }
  return text;
}

/**
 * 从文件头猜格式：用于 MIME / 扩展名都靠不住的情况（无 MIME、错误扩展名、截断文件）。
 * 纯函数，传入前 512B 即可。
 */
export function detectImageFormatFromBytes(bytes: Uint8Array | ArrayLike<number>): ImageFormat | null {
  const data = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes);
  if (data.length < 4) return null;

  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpeg';
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data[1] === 0x50 &&
    data[2] === 0x4e &&
    data[3] === 0x47 &&
    data[4] === 0x0d &&
    data[5] === 0x0a &&
    data[6] === 0x1a &&
    data[7] === 0x0a
  ) {
    return 'png';
  }

  const head = asciiOf(data, 0, Math.min(data.length, 64));
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'gif';
  if (head.slice(0, 4) === 'RIFF' && head.slice(8, 12) === 'WEBP') return 'webp';
  if (head.startsWith('BM')) return 'bmp';

  if (
    (data[0] === 0x49 && data[1] === 0x49 && data[2] === 0x2a && data[3] === 0x00) ||
    (data[0] === 0x4d && data[1] === 0x4d && data[2] === 0x00 && data[3] === 0x2a)
  ) {
    return 'tiff';
  }

  if (head.slice(4, 8) === 'ftyp') {
    const brand = head.slice(8, 12);
    if (brand === 'avif' || brand === 'avis') return 'avif';
    if (brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'hevx') return 'heic';
    if (brand === 'heim' || brand === 'heis' || brand === 'hevm' || brand === 'hevs') return 'heic';
    if (brand === 'mif1' || brand === 'msf1') return 'heif';
  }

  // SVG 是文本：允许 BOM / XML 声明 / 注释在前，只在够长时检查 <svg
  const text = new TextDecoder().decode(data.slice(0, Math.min(data.length, 512))).replace(/^\uFEFF/, '').trimStart();
  if (/^<svg[\s>]/i.test(text) || (/^<(\?xml|!--)/i.test(text) && /<svg[\s>]/i.test(text))) {
    return 'svg';
  }

  return null;
}

// ---------------------------------------------------------------------------
// 纯函数：压缩规划 / 体积 / 文案
// ---------------------------------------------------------------------------

export interface CompressionStep {
  /** 目标最长边（px）。 */
  edge: number;
  /** WebP / JPEG 编码质量。 */
  quality: number;
}

/**
 * 多轮压缩计划：先按最长边 1280 试两档质量，仍超限就缩到 75% 再试三档，
 * 直到 240px 见底。真实编码循环一旦达标就提前结束。
 */
export function buildCompressionPlan(sourceLongestEdge: number): CompressionStep[] {
  const numeric = Math.floor(Number(sourceLongestEdge) || 1);
  const start = Math.max(1, Math.min(COMPACT_IMAGE_EDGE, numeric));
  const steps: CompressionStep[] = [];
  let edge = start;
  for (let round = 0; round < COMPRESSION_ROUNDS; round += 1) {
    const ladder = round === 0 ? QUALITY_LADDER_FIRST : QUALITY_LADDER_NEXT;
    for (const quality of ladder) {
      steps.push({ edge: Math.max(1, Math.round(edge)), quality });
    }
    if (edge <= 240) break;
    const next = Math.round(edge * 0.75);
    if (next >= edge) break;
    edge = next;
  }
  return steps;
}

/** data URL 是否满足"能塞进一次全量快照"的上限。 */
export function fitsImageDataUrlLimit(length: number): boolean {
  return Number.isFinite(length) && length > 0 && length <= MAX_IMAGE_DATA_URL_LENGTH;
}

export function formatBytes(bytes: number | undefined): string {
  if (!Number.isFinite(bytes) || !bytes || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) {
    const value = bytes / 1024;
    return `${value < 10 ? value.toFixed(1) : Math.round(value)} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'image/svg+xml': 'svg',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/tiff': 'tiff',
};

export function imageFileExtensionForMime(mime: string | undefined): string {
  return MIME_EXTENSIONS[normalizeImageMime(mime)] ?? 'png';
}

/** 分享 / 下载时用的安全文件名：去掉路径分隔符与控制字符，缺扩展名就按 MIME 补。 */
export function ensureImageFileName(name: string | undefined, mime: string | undefined): string {
  const fallback = `image.${imageFileExtensionForMime(mime)}`;
  const raw = (name ?? '').trim();
  if (!raw) return fallback;
  const base = (raw.split(/[\\/]/).pop() ?? raw).replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '').trim();
  if (!base) return fallback;
  const extension = imageExtensionOf(base);
  if (extension && EXTENSION_FORMATS[extension]) return base;
  return `${base}.${imageFileExtensionForMime(mime)}`;
}

export type ImageFailureReason =
  | 'unrecognized'
  | 'empty-file'
  | 'too-large-input'
  | 'read-failed'
  | 'decode-failed'
  | 'heic-unsupported'
  | 'heic-convert-failed'
  | 'zero-size'
  | 'passthrough-too-large'
  | 'output-too-large'
  | 'canvas-unavailable';

export interface ImageFailureInput {
  name?: string;
  format?: ImageFormat;
  size?: number;
  reason: ImageFailureReason;
}

function quotedName(name: string | undefined): string {
  const value = (name ?? '').trim();
  return value ? `「${value}」` : '这张图片';
}

/**
 * 统一的失败文案：一定带文件名 + **下一步能做什么**。
 * 不在这里说谎（例如把 HEIC 说成"已转换"），只给真实可行的替代方案。
 */
export function imageFailureMessage(input: ImageFailureInput): string {
  const label = quotedName(input.name);
  const size = formatBytes(input.size);
  switch (input.reason) {
    case 'unrecognized':
      return `${label}不是可识别的图片文件。支持 JPG / PNG / WebP / GIF / BMP / SVG / AVIF；HEIC 请先在系统相册里导出为 JPG 再插入。`;
    case 'empty-file':
      return `${label}是空文件（0 字节），重新选择一张图片吧。`;
    case 'too-large-input':
      return `${label}有 ${size}，超过 ${formatBytes(MAX_IMAGE_INPUT_BYTES)} 的单张上限。请先在相册里裁剪或压缩后再插入。`;
    case 'read-failed':
      return `读取${label}失败：文件可能已被移动、损坏或没有访问权限，请重新选择。`;
    case 'heic-unsupported':
      return `${label}是 HEIC / HEIF 格式，当前浏览器 / WebView 无法解码，自动转换组件也没能加载（可能是离线首次使用）。请先在系统相册里「导出为 JPEG」，或联网重试后再插入。`;
    case 'heic-convert-failed':
      return `${label}是 HEIC / HEIF 照片，浏览器解不开，自动转成 JPEG 也失败了（文件可能损坏、是实况照片，或用了不支持的 HEVC 配置）。请先在系统相册里「导出为 JPEG」或另存为 JPG 再插入。`;
    case 'decode-failed':
      return `${label}打不开：当前浏览器 / WebView 无法解码它（文件可能损坏，或格式不受支持）。请换 JPG / PNG / WebP 再试，或先用系统相册导出一次。`;
    case 'zero-size':
      return `${label}的尺寸是 0×0，没有可显示的像素。请换一张照片试试。`;
    case 'passthrough-too-large':
      return `${label}有 ${size}；GIF / SVG 必须原样保留才能动 / 保持矢量，超过 ${formatBytes(MAX_IMAGE_DATA_URL_LENGTH)} 的存储上限。请压缩动图，或改用图床链接。`;
    case 'canvas-unavailable':
      return `${label}无法压缩：当前浏览器不支持 Canvas 2D。请换一个浏览器，或改用图床链接。`;
    case 'output-too-large':
    default:
      return `${label}压缩到 ${formatBytes(MAX_IMAGE_DATA_URL_LENGTH)} 以内仍失败。请先裁剪掉多余部分、或把原图缩小到 2000px 以内再插入（显示宽度可以之后再调）。`;
  }
}

// ---------------------------------------------------------------------------
// 异步：读取 / 解码
// ---------------------------------------------------------------------------

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('FileReader 读取失败'));
    reader.readAsDataURL(file);
  });
}

async function sniffFormat(file: File): Promise<ImageFormat | null> {
  try {
    const head = new Uint8Array(await file.slice(0, 512).arrayBuffer());
    return detectImageFormatFromBytes(head);
  } catch {
    return null;
  }
}

/** 文件内容优先，扩展名 / MIME 兜底（改名文件也能得到正确格式）。 */
async function resolveImageFormat(file: File): Promise<ImageFormat> {
  const sniffed = await sniffFormat(file);
  if (sniffed) return sniffed;
  return imageFormatOf(file);
}

interface DecodedImage {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

function loadImageElement(file: File): Promise<HTMLImageElement> {
  if (typeof document === 'undefined') return Promise.reject(new Error('当前环境没有 DOM'));
  const url = URL.createObjectURL(file);
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    const finish = (action: () => void) => {
      URL.revokeObjectURL(url);
      action();
    };
    image.onload = () => {
      if (!image.naturalWidth || !image.naturalHeight) {
        finish(() => reject(new Error('图片尺寸为 0')));
        return;
      }
      finish(() => resolve(image));
    };
    image.onerror = () => finish(() => reject(new Error('HTMLImageElement 解码失败')));
    image.src = url;
  });
}

/** 解码时先 resize 的阈值：大图（手机原图）先按 2560 解码，避免 Android WebView 直接 OOM。 */
const LARGE_DECODE_RESIZE_BYTES = 4 * 1024 * 1024;
/** 解码上限边：最终压缩到 1280，解码 2560 已经有 2× 余量。 */
const DECODE_RESIZE_EDGE = 2560;

/**
 * 优先 createImageBitmap：它支持 EXIF 方向（imageOrientation: 'from-image'），
 * 也能在解码阶段直接 resize，避免超高像素照片把内存撑爆。
 * 某些 WebView 版本对 imageOrientation / resize 选项不认，所以逐级降级，最后交给 <img>。
 * 大文件把 resize 提到第一档——Android WebView 直接全尺寸解码 24MP 照片很容易 OOM。
 */
async function decodeWithBitmap(file: File): Promise<ImageBitmap | null> {
  if (typeof createImageBitmap !== 'function') return null;
  const resizeFirst: ImageBitmapOptions = {
    imageOrientation: 'from-image',
    resizeWidth: DECODE_RESIZE_EDGE,
    resizeQuality: 'high',
  };
  const plain: ImageBitmapOptions = { imageOrientation: 'from-image' };
  const attempts: ImageBitmapOptions[] =
    file.size >= LARGE_DECODE_RESIZE_BYTES ? [resizeFirst, plain, {}] : [plain, resizeFirst, {}];
  for (const options of attempts) {
    try {
      const bitmap = await createImageBitmap(file, options);
      if (bitmap.width > 0 && bitmap.height > 0) return bitmap;
      bitmap.close?.();
    } catch {
      // 换下一种解码方式
    }
  }
  return null;
}

async function decodeImage(file: File): Promise<DecodedImage> {
  const bitmap = await decodeWithBitmap(file);
  if (bitmap) {
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      release: () => bitmap.close?.(),
    };
  }
  const image = await loadImageElement(file);
  return {
    source: image,
    width: image.naturalWidth,
    height: image.naturalHeight,
    release: () => undefined,
  };
}

// ---------------------------------------------------------------------------
// 异步：HEIC / HEIF → JPEG（懒加载 heic2any）
// ---------------------------------------------------------------------------

/** heic2any 的调用签名（与包内 d.ts 对齐，避免直接依赖它的类型路径）。 */
type HeicConverter = (options: {
  blob: Blob;
  toType?: string;
  quality?: number;
  multiple?: true;
}) => Promise<Blob | Blob[]>;

/** 动态 import 失败（离线首次打开 / chunk 被拦截）用这个哨兵，文案要能区分「组件没加载」与「转换失败」。 */
const HEIC_CONVERTER_UNAVAILABLE = 'heic-converter-unavailable';

let heicConverterPromise: Promise<HeicConverter> | null = null;

/**
 * 懒加载 heic2any（约 1MB wasm + JS，只在真的遇到原生解不开的 HEIC 时才下载）。
 * 失败后清空缓存，下次插入会重试（避免一次网络抖动就永久不可用）。
 */
export async function loadHeicConverter(): Promise<HeicConverter> {
  if (!heicConverterPromise) {
    heicConverterPromise = import('heic2any')
      .then((module) => {
        const candidate = (module as { default?: unknown }).default ?? module;
        if (typeof candidate !== 'function') throw new Error(HEIC_CONVERTER_UNAVAILABLE);
        return candidate as HeicConverter;
      })
      .catch(() => {
        heicConverterPromise = null;
        throw new Error(HEIC_CONVERTER_UNAVAILABLE);
      });
  }
  return heicConverterPromise;
}

/** 是否是「转换组件没能加载」这一类失败（文案不同）。 */
export function isHeicConverterUnavailable(error: unknown): boolean {
  return error instanceof Error && error.message === HEIC_CONVERTER_UNAVAILABLE;
}

/**
 * HEIC / HEIF Blob → JPEG Blob。
 * 失败时抛错（不返回假数据），调用方决定用哪条可操作文案。
 * 100% 本地转换：libheif wasm 在浏览器里跑，不上传任何字节。
 */
export async function convertHeicBlobToJpeg(blob: Blob, quality = 0.92): Promise<Blob> {
  if (!blob || blob.size === 0) throw new Error('HEIC 文件是空的');
  const converter = await loadHeicConverter();
  let result: Blob | Blob[];
  try {
    result = await converter({ blob, toType: 'image/jpeg', quality });
  } catch (error) {
    throw error instanceof Error ? error : new Error('HEIC 转换失败');
  }
  const converted = Array.isArray(result) ? result[0] : result;
  if (!converted || converted.size === 0) throw new Error('HEIC 转换没有返回图片');
  return converted;
}

/** 转换后的 JPEG 包成 File：复用同一条压缩链路，文件名保留（便于失败文案指认）。 */
function jpegFileFromBlob(blob: Blob, originalName: string): File {
  const base = originalName.replace(/\.[^./\\]+$/, '') || 'image';
  return new File([blob], `${base}.jpg`, { type: 'image/jpeg' });
}

// ---------------------------------------------------------------------------
// 异步：编码
// ---------------------------------------------------------------------------

function createCanvas(width: number, height: number): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('canvas-unavailable');
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  return { canvas, context };
}

/**
 * 画一帧并编码。透明图优先输出 WebP（保留 alpha）；
 * 浏览器没有 WebP 编码器时才铺白底转 JPEG，避免透明区域变黑。
 */
function renderImageStep(
  source: CanvasImageSource,
  width: number,
  height: number,
  quality: number,
): string {
  const { canvas, context } = createCanvas(width, height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const webp = canvas.toDataURL('image/webp', quality);
  if (webp.startsWith('data:image/webp') && webp.length > 32) return webp;

  const flat = createCanvas(width, height);
  flat.context.fillStyle = '#ffffff';
  flat.context.fillRect(0, 0, flat.canvas.width, flat.canvas.height);
  flat.context.drawImage(source, 0, 0, flat.canvas.width, flat.canvas.height);
  const jpeg = flat.canvas.toDataURL('image/jpeg', quality);
  if (!jpeg.startsWith('data:image/jpeg') || jpeg.length <= 32) {
    throw new Error('canvas-encode-failed');
  }
  return jpeg;
}

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

/** 解码链路里的「可分类失败」：主入口据此选择真实、可操作的失败文案。 */
class ImageDecodeFailure extends Error {
  readonly reason: ImageFailureReason;

  constructor(reason: ImageFailureReason) {
    super(reason);
    this.reason = reason;
  }
}

/**
 * 解码：原生 createImageBitmap / <img> 都失败且是 HEIC / HEIF 时，
 * 懒加载 heic2any 转 JPEG 再解一次（只在必要时下载 ~1MB 转换组件）。
 */
async function decodeImageWithHeicFallback(file: File, format: ImageFormat): Promise<DecodedImage> {
  try {
    return await decodeImage(file);
  } catch {
    if (!isHeicFormat(format)) throw new ImageDecodeFailure('decode-failed');
  }

  let jpegFile: File;
  try {
    const jpegBlob = await convertHeicBlobToJpeg(file);
    jpegFile = jpegFileFromBlob(jpegBlob, file.name || '图片');
  } catch (error) {
    throw new ImageDecodeFailure(
      isHeicConverterUnavailable(error) ? 'heic-unsupported' : 'heic-convert-failed',
    );
  }

  try {
    return await decodeImage(jpegFile);
  } catch {
    throw new ImageDecodeFailure('heic-convert-failed');
  }
}

/** 解码后的位图 → 多轮降采样 data URL（达到体积上限立刻返回）。 */
function encodeDecodedImage(
  decoded: DecodedImage,
  name: string,
  format: ImageFormat,
  size: number,
): string {
  if (!decoded.width || !decoded.height) {
    throw new Error(imageFailureMessage({ name, format, size, reason: 'zero-size' }));
  }
  const longest = Math.max(decoded.width, decoded.height);
  const plan = buildCompressionPlan(longest);
  let lastLength = 0;
  let lastError: unknown = null;

  for (const step of plan) {
    const scale = Math.min(1, step.edge / longest);
    const width = Math.max(1, Math.round(decoded.width * scale));
    const height = Math.max(1, Math.round(decoded.height * scale));
    let dataUrl: string;
    try {
      dataUrl = renderImageStep(decoded.source, width, height, step.quality);
    } catch (error) {
      lastError = error;
      continue;
    }
    lastLength = dataUrl.length;
    if (fitsImageDataUrlLimit(dataUrl.length)) return dataUrl;
  }

  if (lastLength === 0) {
    // 一帧都没画出来：多半是 Canvas 被禁用 / 编码器不可用
    const reason =
      lastError instanceof Error && lastError.message === 'canvas-unavailable'
        ? 'canvas-unavailable'
        : 'decode-failed';
    throw new Error(imageFailureMessage({ name, format, size, reason }));
  }
  throw new Error(imageFailureMessage({ name, format, size, reason: 'output-too-large' }));
}

/**
 * 图片文件 → 可落库的 data URL。
 *
 * 注意：会真的尝试解码。MIME 为空 / 扩展名是图片 / 文件头是图片，都算候选；
 * 只有解码成功才插入，避免把浏览器根本显示不了的二进制塞进文档。
 * HEIC / HEIF 原生解不开时自动懒加载 heic2any 转 JPEG（本地转换，不上传）。
 */
export async function imageFileToDataUrl(file: File): Promise<string> {
  const name = file.name || '图片';
  const format = await resolveImageFormat(file);

  if (format === 'unknown' && !isImageFileLike(file)) {
    throw new Error(imageFailureMessage({ name, size: file.size, reason: 'unrecognized' }));
  }
  if (file.size === 0) {
    throw new Error(imageFailureMessage({ name, format, size: file.size, reason: 'empty-file' }));
  }
  if (file.size > MAX_IMAGE_INPUT_BYTES) {
    throw new Error(imageFailureMessage({ name, format, size: file.size, reason: 'too-large-input' }));
  }

  // 动图 / 矢量图原样保留（体积仍受 data URL 上限约束）
  if (isPassthroughImageFormat(format)) {
    let dataUrl = '';
    try {
      dataUrl = await readAsDataUrl(file);
    } catch {
      throw new Error(imageFailureMessage({ name, format, size: file.size, reason: 'read-failed' }));
    }
    if (!fitsImageDataUrlLimit(dataUrl.length)) {
      throw new Error(imageFailureMessage({ name, format, size: file.size, reason: 'passthrough-too-large' }));
    }
    return dataUrl;
  }

  let decoded: DecodedImage;
  try {
    decoded = await decodeImageWithHeicFallback(file, format);
  } catch (error) {
    const reason =
      error instanceof ImageDecodeFailure
        ? error.reason
        : isHeicFormat(format)
          ? 'heic-unsupported'
          : 'decode-failed';
    throw new Error(imageFailureMessage({ name, format, size: file.size, reason }));
  }

  try {
    return encodeDecodedImage(decoded, name, format, file.size);
  } finally {
    decoded.release();
  }
}

/** BlockNote 的 uploadFile 回调：编辑器里粘贴 / 选择图片时调用。 */
export async function uploadImageFile(file: File): Promise<string> {
  return imageFileToDataUrl(file);
}

// ---------------------------------------------------------------------------
// 剪贴板 / 分享的图片工具（DOM 依赖，但和压缩共用一套解码逻辑）
// ---------------------------------------------------------------------------

function loadImageUrl(url: string): Promise<{ source: CanvasImageSource; width: number; height: number; release: () => void }> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      if (!image.naturalWidth || !image.naturalHeight) {
        reject(new Error('图片尺寸为 0'));
        return;
      }
      resolve({
        source: image,
        width: image.naturalWidth,
        height: image.naturalHeight,
        release: () => undefined,
      });
    };
    image.onerror = () => reject(new Error('图片加载失败'));
    image.src = url;
  });
}

/** 图片 URL（data: / blob: / http）→ Blob。 */
export async function imageUrlToBlob(url: string): Promise<Blob> {
  const trimmed = (url ?? '').trim();
  if (!trimmed) throw new Error('图片地址为空');
  if (trimmed.startsWith('data:')) {
    const comma = trimmed.indexOf(',');
    if (comma < 0) throw new Error('图片数据格式不正确');
    const meta = trimmed.slice(0, comma);
    const body = trimmed.slice(comma + 1);
    if (/;base64/i.test(meta)) {
      const binary = atob(body);
      const bytes = new Uint8Array(binary.length);
      for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
      const mime = /^data:([^;,]+)/i.exec(meta)?.[1] ?? 'application/octet-stream';
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(body)], {
      type: /^data:([^;,]+)/i.exec(meta)?.[1] ?? 'text/plain',
    });
  }
  const response = await fetch(trimmed);
  if (!response.ok) throw new Error(`读取图片失败（HTTP ${response.status}）`);
  return response.blob();
}

/** 转成 PNG Blob：Clipboard API 的 image/png 兼容性最好。 */
export async function imageBlobToPngBlob(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  if (typeof document === 'undefined') throw new Error('当前环境不支持图片转换');

  const objectUrl = URL.createObjectURL(blob);
  try {
    let image: { source: CanvasImageSource; width: number; height: number; release: () => void };
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
        image = {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          release: () => bitmap.close?.(),
        };
      } catch {
        image = await loadImageUrl(objectUrl);
      }
    } else {
      image = await loadImageUrl(objectUrl);
    }
    try {
      const { canvas, context } = createCanvas(image.width, image.height);
      context.drawImage(image.source, 0, 0, canvas.width, canvas.height);
      const png = await new Promise<Blob | null>((resolve) => {
        canvas.toBlob(resolve, 'image/png');
      });
      if (!png) throw new Error('无法把图片转成 PNG');
      return png;
    } finally {
      image.release();
    }
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}