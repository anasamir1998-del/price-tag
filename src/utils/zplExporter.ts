import { FieldMapping, PageConfig, ProductItem, TagTemplate } from '../types';
import {
  applyThermalMonochromeToCanvas,
  renderTagToCanvas,
  rotateCanvas,
} from './tagRenderer';

export const PRINT_AGENT_BASE_URL = 'http://127.0.0.1:18421';

export interface LocalPrinterInfo {
  name: string;
  driverName: string;
  portName: string;
  status: string;
  isZpl: boolean;
  isLabel?: boolean;
  protocol?: 'zpl' | 'tspl' | 'standard';
}

export interface PrintBridgeStatus {
  connected: boolean;
  source: 'agent' | 'none';
  version?: string;
  port?: number;
}

export interface ZplLabelOptions {
  widthMm: number;
  heightMm: number;
  dpi: 203 | 300;
  darkness?: number;
  copies?: number;
  offsetXMm?: number;
  offsetYMm?: number;
  rotation?: 0 | 90 | 180 | 270;
}

function prepareMonochromeBitmap(
  canvas: HTMLCanvasElement,
  options: ZplLabelOptions
): { targetW: number; targetH: number; bytesPerRow: number; imgData: Uint8ClampedArray } | null {
  const dpi = options.dpi || 203;
  const rotation = options.rotation || 0;
  const swap = rotation === 90 || rotation === 270;

  const baseWidthDots = Math.max(8, Math.round((options.widthMm / 25.4) * dpi));
  const baseHeightDots = Math.max(8, Math.round((options.heightMm / 25.4) * dpi));

  const targetW = swap ? baseHeightDots : baseWidthDots;
  const targetH = swap ? baseWidthDots : baseHeightDots;

  const rotatedSource = rotation ? rotateCanvas(canvas, rotation) : canvas;

  const outCanvas = document.createElement('canvas');
  outCanvas.width = targetW;
  outCanvas.height = targetH;
  const ctx = outCanvas.getContext('2d', { willReadFrequently: true });

  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    const dx = Math.round(((options.offsetXMm || 0) / 25.4) * dpi);
    const dy = Math.round(((options.offsetYMm || 0) / 25.4) * dpi);
    ctx.drawImage(rotatedSource, dx, dy, targetW, targetH);
    applyThermalMonochromeToCanvas(outCanvas);
  }

  const outCtx = outCanvas.getContext('2d', { willReadFrequently: true });
  if (!outCtx) return null;

  const imgData = outCtx.getImageData(0, 0, targetW, targetH).data;
  const bytesPerRow = Math.ceil(targetW / 8);
  return { targetW, targetH, bytesPerRow, imgData };
}

/**
 * Converts a rendered tag canvas into a native ZPL II (^GFA) label command block
 * sized precisely in physical printer dots so thermal printers bypass GDI/Edge scaling.
 */
export function canvasToZplLabel(
  canvas: HTMLCanvasElement,
  options: ZplLabelOptions
): string {
  const prepared = prepareMonochromeBitmap(canvas, options);
  if (!prepared) return '';
  const { targetW, targetH, bytesPerRow, imgData } = prepared;
  const totalBytes = bytesPerRow * targetH;

  const hexRows: string[] = [];
  for (let y = 0; y < targetH; y++) {
    let rowHex = '';
    for (let b = 0; b < bytesPerRow; b++) {
      let byteVal = 0;
      for (let bit = 0; bit < 8; bit++) {
        const x = b * 8 + bit;
        if (x < targetW) {
          const idx = (y * targetW + x) * 4;
          if (imgData[idx] < 128) {
            byteVal |= 1 << (7 - bit);
          }
        }
      }
      rowHex += byteVal.toString(16).padStart(2, '0').toUpperCase();
    }
    hexRows.push(rowHex);
  }

  const darkness = String(Math.max(0, Math.min(30, Math.round(options.darkness ?? 22)))).padStart(
    2,
    '0'
  );
  const copies = Math.max(1, Math.round(options.copies || 1));

  return [
    '^XA',
    `~SD${darkness}`,
    `^PW${targetW}`,
    `^LL${targetH}`,
    '^LH0,0',
    `^FO0,0^GFA,${totalBytes},${totalBytes},${bytesPerRow},${hexRows.join('')}^FS`,
    `^PQ${copies},0,1,Y`,
    '^XZ',
  ].join('\n');
}

/**
 * Converts a rendered tag canvas into a native TSPL2 BITMAP command stream (binary Uint8Array)
 * for TSC, Xprinter, Gainscha, Gprinter, Rongta, Godex (TSPL), etc.
 * Note: TSPL BITMAP treats bit 0 as black dot and bit 1 as white dot.
 */
export function canvasToTsplBytes(
  canvas: HTMLCanvasElement,
  options: ZplLabelOptions
): Uint8Array {
  const prepared = prepareMonochromeBitmap(canvas, options);
  if (!prepared) return new Uint8Array(0);
  const { targetW, targetH, bytesPerRow, imgData } = prepared;

  const rotation = options.rotation || 0;
  const swap = rotation === 90 || rotation === 270;
  const tsplW = Math.round((swap ? options.heightMm : options.widthMm) * 10) / 10;
  const tsplH = Math.round((swap ? options.widthMm : options.heightMm) * 10) / 10;
  const density = Math.max(1, Math.min(15, Math.round(((options.darkness ?? 22) / 30) * 15)));
  const copies = Math.max(1, Math.round(options.copies || 1));

  const encoder = new TextEncoder();
  const header = encoder.encode(
    `SIZE ${tsplW} mm, ${tsplH} mm\r\n` +
      `GAP 2 mm, 0 mm\r\n` +
      `DIRECTION 1\r\n` +
      `DENSITY ${density}\r\n` +
      `CLS\r\n` +
      `BITMAP 0,0,${bytesPerRow},${targetH},0,`
  );

  const bitmapData = new Uint8Array(bytesPerRow * targetH);
  // TSPL: 1 = white (unheated), 0 = black (heated)
  bitmapData.fill(0xff);
  for (let y = 0; y < targetH; y++) {
    for (let b = 0; b < bytesPerRow; b++) {
      let byteVal = 0xff;
      for (let bit = 0; bit < 8; bit++) {
        const x = b * 8 + bit;
        if (x < targetW) {
          const idx = (y * targetW + x) * 4;
          if (imgData[idx] < 128) {
            byteVal &= ~(1 << (7 - bit));
          }
        }
      }
      bitmapData[y * bytesPerRow + b] = byteVal;
    }
  }

  const footer = encoder.encode(`\r\nPRINT ${copies},1\r\n`);
  const combined = new Uint8Array(header.length + bitmapData.length + footer.length);
  combined.set(header, 0);
  combined.set(bitmapData, header.length);
  combined.set(footer, header.length + bitmapData.length);
  return combined;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode.apply(null, slice as unknown as number[]));
  }
  return btoa(parts.join(''));
}

function groupConsecutiveItems(items: ProductItem[]): { item: ProductItem; key: string; copies: number }[] {
  const runs: { item: ProductItem; key: string; copies: number }[] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const key = item?.id || JSON.stringify(item);
    const prev = runs[runs.length - 1];
    if (prev && prev.key === key) {
      prev.copies += 1;
    } else {
      runs.push({ item, key, copies: 1 });
    }
  }
  return runs;
}

/**
 * Generates a complete ZPL II print stream for all items, grouping consecutive identical
 * items into single ^GFA blocks with ^PQ<copies> for instant printing.
 */
export async function buildZplBatch(
  template: TagTemplate | ((item: ProductItem) => TagTemplate),
  items: ProductItem[],
  mappings: FieldMapping[],
  pageConfig: PageConfig,
  onProgress?: (current: number, total: number) => void
): Promise<string> {
  const isPortrait = pageConfig.orientation === 'portrait';
  const labelWidthMm = isPortrait ? pageConfig.widthMm : pageConfig.heightMm;
  const labelHeightMm = isPortrait ? pageConfig.heightMm : pageConfig.widthMm;
  const dpi = (pageConfig.printDpi === 300 ? 300 : 203) as 203 | 300;
  const darkness = pageConfig.thermalDarkness ?? 22;
  const offsetXMm = pageConfig.printOffsetXMm || 0;
  const offsetYMm = pageConfig.printOffsetYMm || 0;
  const rotation = pageConfig.printRotation || 0;
  const resolveTpl = typeof template === 'function' ? template : () => template;

  const runs = groupConsecutiveItems(items);
  const zplCache = new Map<string, string>();
  const zplBlocks: string[] = [];
  let processed = 0;
  const total = Math.max(1, items.length);

  for (const run of runs) {
    const itemTemplate = resolveTpl(run.item);
    const cacheKey = `${itemTemplate.id}:${run.key}`;
    if (zplCache.has(cacheKey)) {
      const cached = zplCache.get(cacheKey)!;
      zplBlocks.push(cached.replace(/\^PQ\d+,0,1,Y/, `^PQ${run.copies},0,1,Y`));
    } else {
      const baseCanvas = await renderTagToCanvas(itemTemplate, run.item, mappings, dpi, {
        thermalMonochrome: true,
      });
      const zpl = canvasToZplLabel(baseCanvas, {
        widthMm: labelWidthMm,
        heightMm: labelHeightMm,
        dpi,
        darkness,
        copies: run.copies,
        offsetXMm,
        offsetYMm,
        rotation,
      });
      zplCache.set(cacheKey, zpl);
      zplBlocks.push(zpl);
    }

    processed += run.copies;
    if (onProgress) {
      onProgress(processed, total);
    }
  }

  return zplBlocks.join('\n');
}

/**
 * Generates a Base64-encoded TSPL2 binary print batch for Xprinter/TSC-compatible label printers.
 */
export async function buildTsplBatchBase64(
  template: TagTemplate | ((item: ProductItem) => TagTemplate),
  items: ProductItem[],
  mappings: FieldMapping[],
  pageConfig: PageConfig,
  onProgress?: (current: number, total: number) => void
): Promise<string> {
  const isPortrait = pageConfig.orientation === 'portrait';
  const labelWidthMm = isPortrait ? pageConfig.widthMm : pageConfig.heightMm;
  const labelHeightMm = isPortrait ? pageConfig.heightMm : pageConfig.widthMm;
  const dpi = (pageConfig.printDpi === 300 ? 300 : 203) as 203 | 300;
  const darkness = pageConfig.thermalDarkness ?? 22;
  const offsetXMm = pageConfig.printOffsetXMm || 0;
  const offsetYMm = pageConfig.printOffsetYMm || 0;
  const rotation = pageConfig.printRotation || 0;
  const resolveTpl = typeof template === 'function' ? template : () => template;

  const runs = groupConsecutiveItems(items);
  const canvasCache = new Map<string, HTMLCanvasElement>();
  const chunks: Uint8Array[] = [];
  let totalLen = 0;
  let processed = 0;
  const total = Math.max(1, items.length);

  for (const run of runs) {
    const itemTemplate = resolveTpl(run.item);
    const cacheKey = `${itemTemplate.id}:${run.key}`;
    let baseCanvas = canvasCache.get(cacheKey);
    if (!baseCanvas) {
      baseCanvas = await renderTagToCanvas(itemTemplate, run.item, mappings, dpi, {
        thermalMonochrome: true,
      });
      canvasCache.set(cacheKey, baseCanvas);
    }

    const bytes = canvasToTsplBytes(baseCanvas, {
      widthMm: labelWidthMm,
      heightMm: labelHeightMm,
      dpi,
      darkness,
      copies: run.copies,
      offsetXMm,
      offsetYMm,
      rotation,
    });
    chunks.push(bytes);
    totalLen += bytes.length;

    processed += run.copies;
    if (onProgress) {
      onProgress(processed, total);
    }
  }

  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }

  return uint8ArrayToBase64(merged);
}

export function resolveEffectiveProtocol(
  printer?: LocalPrinterInfo,
  preferred?: 'auto' | 'zpl' | 'tspl'
): 'zpl' | 'tspl' {
  if (preferred === 'zpl' || preferred === 'tspl') return preferred;
  if (printer?.protocol === 'tspl') return 'tspl';
  return 'zpl';
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 1500
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function detectPrintBridge(): Promise<PrintBridgeStatus> {
  try {
    const res = await fetchWithTimeout(`${PRINT_AGENT_BASE_URL}/health`, {}, 1200);
    if (res.ok) {
      const json = await res.json().catch(() => null);
      if (json?.ok) {
        return {
          connected: true,
          source: 'agent',
          version: typeof json.version === 'string' ? json.version : undefined,
          port: typeof json.port === 'number' ? json.port : 18421,
        };
      }
    }
  } catch {
    // Agent not running or unreachable
  }

  return { connected: false, source: 'none' };
}

export async function fetchPrintersWithSource(): Promise<{
  printers: LocalPrinterInfo[];
  bridge: PrintBridgeStatus;
}> {
  try {
    const res = await fetchWithTimeout(`${PRINT_AGENT_BASE_URL}/printers`, {}, 1800);
    if (res.ok) {
      const json = await res.json().catch(() => null);
      if (json?.ok && Array.isArray(json.printers)) {
        return {
          printers: json.printers,
          bridge: { connected: true, source: 'agent', port: 18421 },
        };
      }
    }
  } catch {
    // Agent unreachable
  }

  return {
    printers: [],
    bridge: { connected: false, source: 'none' },
  };
}

export async function fetchLocalPrinters(): Promise<LocalPrinterInfo[]> {
  const { printers, bridge } = await fetchPrintersWithSource();
  if (!bridge.connected) {
    throw new Error('برنامج الطباعة المساعد غير متصل حالياً على هذا الجهاز');
  }
  return printers;
}

export async function sendRawZplToPrinter(
  printerName: string,
  data: string,
  encoding: 'utf8' | 'base64' = 'utf8'
): Promise<void> {
  const payload = JSON.stringify({ printerName, data, encoding });

  try {
    const res = await fetch(`${PRINT_AGENT_BASE_URL}/print-raw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
    });
    const json = await res.json().catch(() => null);
    if (res.ok && json?.ok) {
      return;
    }
    throw new Error(json?.error || 'فشل إرسال أمر الطباعة إلى الطابعة عبر البرنامج المساعد');
  } catch (err: any) {
    if (err instanceof Error && err.message && !err.message.includes('Failed to fetch')) {
      throw err;
    }
    throw new Error(
      'برنامج الطباعة المساعد غير متصل. تأكد من تشغيل PriceTagPrintAgent.exe للطباعة المباشرة.'
    );
  }
}
