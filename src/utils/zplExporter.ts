import { FieldMapping, PageConfig, ProductItem, TagTemplate } from '../types';
import {
  applyThermalMonochromeToCanvas,
  renderTagToCanvas,
  rotateCanvas,
} from './tagRenderer';

export interface LocalPrinterInfo {
  name: string;
  driverName: string;
  portName: string;
  status: string;
  isZpl: boolean;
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

/**
 * Converts a rendered tag canvas into a native ZPL II (^GFA) label command block
 * sized precisely in physical printer dots so thermal printers bypass GDI/Edge scaling.
 */
export function canvasToZplLabel(
  canvas: HTMLCanvasElement,
  options: ZplLabelOptions
): string {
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
  const ctx = outCanvas.getContext('2d');

  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    const dx = Math.round(((options.offsetXMm || 0) / 25.4) * dpi);
    const dy = Math.round(((options.offsetYMm || 0) / 25.4) * dpi);
    ctx.drawImage(rotatedSource, dx, dy, targetW, targetH);
    applyThermalMonochromeToCanvas(outCanvas);
  }

  const outCtx = outCanvas.getContext('2d');
  if (!outCtx) return '';

  const imgData = outCtx.getImageData(0, 0, targetW, targetH).data;
  const bytesPerRow = Math.ceil(targetW / 8);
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
 * Generates a complete ZPL II print stream for all items, grouping consecutive identical
 * items into single ^GFA blocks with ^PQ<copies> for instant printing.
 */
export async function buildZplBatch(
  template: TagTemplate,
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

  // Group consecutive identical products to avoid repeating bitmap data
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

  const zplCache = new Map<string, string>();
  const zplBlocks: string[] = [];
  let processed = 0;
  const total = Math.max(1, items.length);

  for (const run of runs) {
    if (zplCache.has(run.key)) {
      const cached = zplCache.get(run.key)!;
      zplBlocks.push(cached.replace(/\^PQ\d+,0,1,Y/, `^PQ${run.copies},0,1,Y`));
    } else {
      const baseCanvas = await renderTagToCanvas(template, run.item, mappings, dpi, {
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
      zplCache.set(run.key, zpl);
      zplBlocks.push(zpl);
    }

    processed += run.copies;
    if (onProgress) {
      onProgress(processed, total);
    }
  }

  return zplBlocks.join('\n');
}

export async function fetchLocalPrinters(): Promise<LocalPrinterInfo[]> {
  const res = await fetch('/api/printers');
  if (!res.ok) {
    throw new Error('تعذر جلب قائمة الطابعات من الخادم المحلي');
  }
  const json = await res.json();
  if (!json?.ok || !Array.isArray(json.printers)) {
    throw new Error(json?.error || 'تعذر قراءة الطابعات المثبتة');
  }
  return json.printers;
}

export async function sendRawZplToPrinter(printerName: string, data: string): Promise<void> {
  const res = await fetch('/api/print-raw', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ printerName, data }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json?.ok) {
    throw new Error(json?.error || 'فشل إرسال أمر الطباعة إلى الطابعة');
  }
}
