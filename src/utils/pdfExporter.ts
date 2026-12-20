import { jsPDF } from 'jspdf';
import { TagTemplate, ProductItem, FieldMapping, PageConfig, GridConfig } from '../types';
import { renderTagToCanvas, rotateCanvas, toThermalMonochromeTemplate } from './tagRenderer';
import { calculateGrid } from './gridCalculator';
import { PRINT_DPI } from './dimensions';

/**
 * Export products to high-resolution print-ready PDF
 */
export async function exportToPdf(
  template: TagTemplate | ((item: ProductItem) => TagTemplate),
  items: ProductItem[],
  mappings: FieldMapping[],
  pageConfig: PageConfig,
  gridConfig: GridConfig,
  onProgress?: (progress: number, total: number) => void
): Promise<Blob> {
  const grid = calculateGrid(pageConfig, gridConfig);

  const isSingleLabel =
    pageConfig.pageSize.startsWith('Label_') || pageConfig.printerType === 'thermal_label';

  // Rotation & calibration offsets only apply to dedicated single-label printers
  const rotation = isSingleLabel ? pageConfig.printRotation || 0 : 0;
  const swap = rotation === 90 || rotation === 270;
  const offX = isSingleLabel ? pageConfig.printOffsetXMm || 0 : 0;
  const offY = isSingleLabel ? pageConfig.printOffsetYMm || 0 : 0;

  const pageWidthMm = swap ? grid.pageHeightMm : grid.pageWidthMm;
  const pageHeightMm = swap ? grid.pageWidthMm : grid.pageHeightMm;
  const pdfOrientation = pageWidthMm >= pageHeightMm ? 'landscape' : 'portrait';

  const effectiveDpi = pageConfig.printDpi || PRINT_DPI;
  const resolveRawTpl = typeof template === 'function' ? template : () => template;

  const drawWidthMm = isSingleLabel ? grid.gridWidthMm : gridConfig.tagWidthMm;
  const drawHeightMm = isSingleLabel ? grid.gridHeightMm : gridConfig.tagHeightMm;

  const totalItems = Math.max(1, items.length);
  const totalPages = Math.max(1, Math.ceil(totalItems / grid.tagsPerPage));

  const doc = new jsPDF({
    orientation: pdfOrientation,
    unit: 'mm',
    format: [pageWidthMm, pageHeightMm],
    compress: true,
  });

  let currentItemIndex = 0;
  const renderedCache = new Map<string, string>();

  for (let pageIdx = 0; pageIdx < totalPages; pageIdx++) {
    if (pageIdx > 0) {
      doc.addPage([pageWidthMm, pageHeightMm], pdfOrientation);
    }

    for (let r = 0; r < grid.rows; r++) {
      for (let c = 0; c < grid.columns; c++) {
        if (currentItemIndex >= totalItems) break;

        const item = items[currentItemIndex];
        let posX = grid.offsetX + c * (drawWidthMm + gridConfig.gapXMm);
        let posY = grid.offsetY + r * (drawHeightMm + gridConfig.gapYMm);
        let imgW = drawWidthMm;
        let imgH = drawHeightMm;

        if (swap) {
          posX = grid.offsetY;
          posY = grid.offsetX;
          imgW = drawHeightMm;
          imgH = drawWidthMm;
        }
        posX += offX;
        posY += offY;

        const rawTpl = resolveRawTpl(item);
        const effectiveTemplate = pageConfig.thermalMonochrome
          ? toThermalMonochromeTemplate(rawTpl)
          : rawTpl;
        const cacheKey = `${effectiveTemplate.id}:${item?.id || JSON.stringify(item)}`;
        let tagImgData = renderedCache.get(cacheKey);
        if (!tagImgData) {
          const tagCanvas = await renderTagToCanvas(effectiveTemplate, item, mappings, effectiveDpi, {
            thermalMonochrome: Boolean(pageConfig.thermalMonochrome),
          });
          const finalCanvas = rotation ? rotateCanvas(tagCanvas, rotation) : tagCanvas;
          tagImgData = finalCanvas.toDataURL('image/png');
          renderedCache.set(cacheKey, tagImgData);
        }

        doc.addImage(tagImgData, 'PNG', posX, posY, imgW, imgH, undefined, 'FAST');

        if (gridConfig.cropMarks && !isSingleLabel) {
          drawCropMarks(doc, posX, posY, imgW, imgH, gridConfig);
        }

        currentItemIndex++;
        if (onProgress) {
          onProgress(currentItemIndex, totalItems);
        }
      }
      if (currentItemIndex >= totalItems) break;
    }
  }

  return doc.output('blob');
}

/**
 * Draw professional subtle crop marks at the corners of each tag
 */
function drawCropMarks(
  doc: jsPDF,
  x: number,
  y: number,
  w: number,
  h: number,
  gridConfig: GridConfig
) {
  const markLen = gridConfig.cropMarkLengthMm || 3;
  const gap = 1;

  doc.setDrawColor(gridConfig.cropMarkColor || '#94a3b8');
  doc.setLineWidth(0.15);

  doc.line(x - gap - markLen, y, x - gap, y);
  doc.line(x, y - gap - markLen, x, y - gap);

  doc.line(x + w + gap, y, x + w + gap + markLen, y);
  doc.line(x + w, y - gap - markLen, x + w, y - gap);

  doc.line(x - gap - markLen, y + h, x - gap, y + h);
  doc.line(x, y + h + gap, x, y + h + gap + markLen);

  doc.line(x + w + gap, y + h, x + w + gap + markLen, y + h);
  doc.line(x + w, y + h + gap, x + w, y + h + gap + markLen);
}
