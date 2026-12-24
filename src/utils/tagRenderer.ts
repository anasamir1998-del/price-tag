import { TagTemplate, TagElement, ProductItem, FieldMapping, StoreProfile } from '../types';
import { mmToPx, PRINT_DPI, SCREEN_DPI } from './dimensions';
import { generateBarcodeDataUrl } from './barcodeGenerator';
import { downloadFile } from './fileDownloader';
import {
  containsSaudiRiyalToken,
  drawSaudiRiyalOnCanvas,
  getSaudiRiyalSvgGroup,
  isStandaloneSaudiRiyal,
  SAR_ASPECT_RATIO,
  splitSaudiRiyalTokens,
} from './saudiRiyalSymbol';
import { getCachedStoreProfile } from './storage';

const OPTIONAL_DYNAMIC_FIELDS = new Set([
  'old_price',
  'discount_percentage',
  'price_per_kg',
  'pack_weight_label',
  'bundle_offer_text',
  'unit_price_in_bundle',
  'savings_amount',
]);
const OLD_PRICE_COLUMN_KEYWORDS = ['سابق', 'قبل', 'قديم', 'old', 'before', 'was', 'prev', 'original'];

function isValidMappedColumnForField(field: string, fileColumn: string): boolean {
  const normalized = String(fileColumn || '').trim().toLowerCase();
  if (!normalized) return false;
  const isOldCol = OLD_PRICE_COLUMN_KEYWORDS.some((kw) => normalized.includes(kw));
  if (field === 'old_price') return isOldCol;
  if (field === 'price') return !isOldCol;
  return true;
}

function isZeroOrEmptyOptionalValue(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '-') return true;
  return /^-?\d+(\.\d+)?%?$/.test(trimmed) && parseFloat(trimmed) <= 0;
}

/**
 * Checks whether a tag element represents the optional "price before discount" field.
 */
export function isOldPriceElement(element: TagElement): boolean {
  return Boolean(element.isDynamic && element.fieldName === 'old_price');
}

/**
 * Returns a template copy with updated optional old-price visibility.
 */
export function withOldPriceVisibility(template: TagTemplate, showOldPrice: boolean): TagTemplate {
  return template.showOldPrice === showOldPrice ? template : { ...template, showOldPrice };
}

/**
 * Determines whether a tag element should be rendered/printed given template settings and active item.
 */
export function shouldRenderTagElement(
  element: TagElement,
  template: TagTemplate,
  item?: ProductItem,
  mappings?: FieldMapping[]
): boolean {
  if (element.hidden) return false;
  if (template.showOldPrice === false && isOldPriceElement(element)) {
    return false;
  }
  if (item && element.isDynamic && element.fieldName && OPTIONAL_DYNAMIC_FIELDS.has(element.fieldName)) {
    if (!resolveElementText(element, item, mappings)) {
      return false;
    }
  }
  return true;
}

/**
 * Computes updated product fields (price, old_price, discount_percentage, quantity, name)
 * while synchronizing mapped columns and common Arabic alias keys.
 */
export function buildUpdatedProductPrices(
  product: ProductItem,
  updates: {
    price?: string;
    oldPrice?: string;
    costPrice?: string;
    printQuantity?: number;
    productName?: string;
    unit?: string;
    packWeightGrams?: number | null;
    pricePerKg?: string;
    bundleQty?: number | null;
    bundlePrice?: string;
  },
  mappings?: FieldMapping[]
): ProductItem {
  const updated: ProductItem = { ...product };

  const syncAliasKeys = (field: string, value: string, aliases: string[]) => {
    updated[field] = value;
    for (const key of aliases) {
      if (key in updated) {
        updated[key] = value;
      }
    }
    const mappedCol = mappings?.find((m) => m.templateField === field)?.fileColumn;
    if (mappedCol && isValidMappedColumnForField(field, mappedCol) && mappedCol in updated) {
      updated[mappedCol] = value;
    }
  };

  const prevPrice = String(product.price ?? product['السعر'] ?? '').trim();
  const prevOldPrice = String(product.old_price ?? product['السعر السابق'] ?? '').trim();

  if (updates.productName !== undefined) {
    syncAliasKeys('product_name', updates.productName, ['اسم المنتج', 'اسم الصنف', 'المنتج', 'name']);
  }
  if (updates.price !== undefined) {
    syncAliasKeys('price', updates.price, ['السعر', 'سعر البيع']);
    updated['السعر'] = updates.price;
    if (String(updates.price).trim() !== prevPrice) {
      updated.previousPrice = prevPrice;
      updated.priceUpdatedAt = new Date().toISOString();
    }
  }
  if (updates.oldPrice !== undefined) {
    syncAliasKeys('old_price', updates.oldPrice, ['السعر السابق', 'السعر قبل الخصم']);
    updated['السعر السابق'] = updates.oldPrice;
    if (String(updates.oldPrice).trim() !== prevOldPrice) {
      updated.priceUpdatedAt = new Date().toISOString();
    }
  }
  if (updates.costPrice !== undefined) {
    syncAliasKeys('cost_price', updates.costPrice, ['سعر التكلفة', 'التكلفة', 'سعر الشراء']);
  }
  if (updates.printQuantity !== undefined) {
    updated.print_quantity = updates.printQuantity;
    updated.quantity = updates.printQuantity;
  }
  if (updates.unit !== undefined) {
    syncAliasKeys('unit', updates.unit, ['الوحدة']);
  }
  if (updates.packWeightGrams !== undefined) {
    if (updates.packWeightGrams && updates.packWeightGrams > 0) {
      updated.pack_weight_grams = updates.packWeightGrams;
      updated.pack_weight_label =
        updates.packWeightGrams >= 1000 && updates.packWeightGrams % 1000 === 0
          ? `${updates.packWeightGrams / 1000} كجم`
          : `${updates.packWeightGrams} جم`;
    } else {
      delete updated.pack_weight_grams;
      delete updated.pack_weight_label;
    }
  }
  if (updates.pricePerKg !== undefined) {
    if (updates.pricePerKg.trim()) {
      updated.price_per_kg = updates.pricePerKg.trim();
    } else {
      delete updated.price_per_kg;
    }
  }
  if (updates.bundleQty !== undefined || updates.bundlePrice !== undefined) {
    const qty = updates.bundleQty !== undefined ? updates.bundleQty : Number(updated.bundle_qty || 0);
    const bPriceStr = updates.bundlePrice !== undefined ? updates.bundlePrice : String(updated.bundle_price || '');
    const bPrice = parseFloat(bPriceStr);
    if (qty && qty > 1 && bPrice > 0) {
      updated.bundle_qty = qty;
      updated.bundle_price = bPriceStr.trim();
      const unitLabel = String(updated.unit || updated['الوحدة'] || 'حبة').trim() || 'حبة';
      updated.bundle_offer_text = `${qty} ${unitLabel} بـ ${bPriceStr.trim()}`;
      updated.unit_price_in_bundle = (bPrice / qty).toFixed(2);
      const singleP = parseFloat(String(updated.price ?? updated['السعر'] ?? 0));
      if (singleP > 0 && singleP * qty > bPrice) {
        updated.savings_amount = (singleP * qty - bPrice).toFixed(2);
      } else {
        delete updated.savings_amount;
      }
    } else {
      delete updated.bundle_qty;
      delete updated.bundle_price;
      delete updated.bundle_offer_text;
      delete updated.unit_price_in_bundle;
      delete updated.savings_amount;
    }
  }

  if (updates.price !== undefined || updates.oldPrice !== undefined) {
    const currentP = parseFloat(String(updated.price ?? updated['السعر'] ?? 0));
    const oldP = parseFloat(String(updated.old_price ?? updated['السعر السابق'] ?? 0));
    const calculatedDiscount =
      oldP > 0 && currentP > 0 && oldP > currentP ? `${Math.round(((oldP - currentP) / oldP) * 100)}%` : '';
    syncAliasKeys('discount_percentage', calculatedDiscount, ['نسبة الخصم', 'discount']);
  }

  return updated;
}

/**
 * Resolves the effective image source for an image element (supports dynamic product_image binding).
 */
export function resolveElementImageUrl(
  element: TagElement,
  item?: ProductItem,
  mappings?: FieldMapping[]
): string | undefined {
  if (element.isDynamic && (!element.fieldName || element.fieldName === 'product_image' || element.fieldName === 'image')) {
    if (item) {
      const mappedCol = mappings?.find((m) => m.templateField === 'product_image')?.fileColumn;
      const fromMapped = mappedCol ? item[mappedCol] : undefined;
      const candidate =
        item.product_image ||
        item.imageUrl ||
        item['صورة المنتج'] ||
        item['الصورة'] ||
        fromMapped;
      if (candidate && String(candidate).trim()) {
        return String(candidate).trim();
      }
    }
  }
  return element.imageUrl;
}

/**
 * Replaces dynamic variables in element text with actual product item values
 */
export function resolveElementText(
  element: TagElement,
  item?: ProductItem,
  mappings?: FieldMapping[]
): string {
  if (!element.isDynamic && element.text !== undefined) {
    return element.text;
  }

  if (!item) {
    return element.fallbackValue || element.text || '';
  }

  const fieldName = element.fieldName || '';
  let val = '';

  if (fieldName === 'old_price') {
    if (item.old_price !== undefined && item.old_price !== null) {
      val = String(item.old_price);
    } else {
      const mapping = mappings?.find((m) => m.templateField === 'old_price');
      if (
        mapping &&
        isValidMappedColumnForField('old_price', mapping.fileColumn) &&
        item[mapping.fileColumn] !== undefined &&
        item[mapping.fileColumn] !== null
      ) {
        val = String(item[mapping.fileColumn]);
      } else if (item['السعر السابق'] !== undefined && item['السعر السابق'] !== null) {
        val = String(item['السعر السابق']);
      } else if (item['السعر قبل الخصم'] !== undefined && item['السعر قبل الخصم'] !== null) {
        val = String(item['السعر قبل الخصم']);
      }
    }
  } else if (fieldName === 'price') {
    if (item.price !== undefined && item.price !== null && String(item.price) !== '') {
      val = String(item.price);
    } else {
      const mapping = mappings?.find((m) => m.templateField === 'price');
      if (
        mapping &&
        isValidMappedColumnForField('price', mapping.fileColumn) &&
        item[mapping.fileColumn] !== undefined &&
        item[mapping.fileColumn] !== null
      ) {
        val = String(item[mapping.fileColumn]);
      } else if (item['السعر'] !== undefined && item['السعر'] !== null) {
        val = String(item['السعر']);
      } else if (item['سعر البيع'] !== undefined && item['سعر البيع'] !== null) {
        val = String(item['سعر البيع']);
      }
    }
  } else {
    // Look up mapped column name first
    if (mappings && mappings.length > 0) {
      const mapping = mappings.find((m) => m.templateField === fieldName);
      if (
        mapping &&
        isValidMappedColumnForField(fieldName, mapping.fileColumn) &&
        item[mapping.fileColumn] !== undefined &&
        item[mapping.fileColumn] !== null
      ) {
        val = String(item[mapping.fileColumn]);
      }
    }

    // Fallback to direct key matching
    if (!val && item[fieldName] !== undefined && item[fieldName] !== null) {
      val = String(item[fieldName]);
    }

    // Fallback to common Arabic keys if not found
    if (!val) {
      if (fieldName === 'product_name' && (item['اسم المنتج'] || item['اسم الصنف'] || item['المنتج'] || item['name'])) {
        val = String(item['اسم المنتج'] || item['اسم الصنف'] || item['المنتج'] || item['name']);
      } else if (fieldName === 'barcode' && (item['الباركود'] || item['كود'] || item['barcode'])) {
        val = String(item['الباركود'] || item['كود'] || item['barcode']);
      } else if (fieldName === 'unit' && (item['الوحدة'] || item['unit'])) {
        val = String(item['الوحدة'] || item['unit']);
      } else if (fieldName === 'category' && (item['القسم'] || item['التصنيف'] || item['category'] || item['category_id'])) {
        val = String(item['القسم'] || item['التصنيف'] || item['category'] || item['category_id']);
      } else if (fieldName === 'origin' && (item['بلد المنشأ'] || item['المنشأ'] || item['origin'])) {
        val = String(item['بلد المنشأ'] || item['المنشأ'] || item['origin']);
      } else if (fieldName === 'discount_percentage' && (item['نسبة الخصم'] || item['discount'])) {
        val = String(item['نسبة الخصم'] || item['discount']);
      } else if (fieldName === 'description' && (item['المواصفات'] || item['الوصف'] || item['description'])) {
        val = String(item['المواصفات'] || item['الوصف'] || item['description']);
      } else if (fieldName === 'promo_period') {
        val = String(
          item['تاريخ العرض'] ||
            item['نهاية العرض'] ||
            item['promo_period'] ||
            getCachedStoreProfile().promoText ||
            ''
        );
      } else if (fieldName === 'price_per_kg') {
        if (item.price_per_kg) {
          val = String(item.price_per_kg);
        } else {
          const grams = Number(item.pack_weight_grams || 0);
          const curP = parseFloat(String(item.price ?? item['السعر'] ?? 0));
          if (grams > 0 && curP > 0) {
            val = ((curP / grams) * 1000).toFixed(2);
          }
        }
      } else if (fieldName === 'pack_weight_label') {
        if (item.pack_weight_label) {
          val = String(item.pack_weight_label);
        } else if (Number(item.pack_weight_grams || 0) > 0) {
          const g = Number(item.pack_weight_grams);
          val = g >= 1000 && g % 1000 === 0 ? `${g / 1000} كجم` : `${g} جم`;
        }
      } else if (fieldName === 'bundle_offer_text') {
        if (item.bundle_offer_text) {
          val = String(item.bundle_offer_text);
        } else if (Number(item.bundle_qty || 0) > 1 && Number(item.bundle_price || 0) > 0) {
          const unitLbl = String(item.unit || item['الوحدة'] || 'حبة').trim() || 'حبة';
          val = `${item.bundle_qty} ${unitLbl} بـ ${item.bundle_price}`;
        }
      } else if (fieldName === 'unit_price_in_bundle') {
        if (item.unit_price_in_bundle) {
          val = String(item.unit_price_in_bundle);
        } else if (Number(item.bundle_qty || 0) > 1 && Number(item.bundle_price || 0) > 0) {
          val = (Number(item.bundle_price) / Number(item.bundle_qty)).toFixed(2);
        }
      } else if (fieldName === 'savings_amount') {
        if (item.savings_amount) {
          val = String(item.savings_amount);
        } else {
          const bQty = Number(item.bundle_qty || 0);
          const bPrice = Number(item.bundle_price || 0);
          const curP = parseFloat(String(item.price ?? item['السعر'] ?? 0));
          const oldP = parseFloat(String(item.old_price ?? item['السعر السابق'] ?? 0));
          if (bQty > 1 && bPrice > 0 && curP > 0 && curP * bQty > bPrice) {
            val = (curP * bQty - bPrice).toFixed(2);
          } else if (oldP > 0 && curP > 0 && oldP > curP) {
            val = (oldP - curP).toFixed(2);
          }
        }
      }
    }
  }

  if (fieldName === 'promo_period' && !val) {
    val = getCachedStoreProfile().promoText || '';
  }

  if (OPTIONAL_DYNAMIC_FIELDS.has(fieldName)) {
    if (isZeroOrEmptyOptionalValue(val)) {
      return '';
    }
  } else if (!val) {
    val = element.fallbackValue || element.text || '';
  }

  const prefix = element.prefix || '';
  const suffix = element.suffix || '';
  return `${prefix}${val}${suffix}`;
}

/**
 * Parses a price string into integer part, decimal part, prefix and suffix.
 * Handles formats like: "12.50", "ر.س 12.50", "12.50 ريال", etc.
 */
function parsePriceWithDecimals(text: string): {
  prefix: string;
  intPart: string;
  decPart: string;
  suffix: string;
} | null {
  // Remove extra whitespace
  const trimmed = text.trim();
  if (!trimmed) return null;

  // Match a number with decimals, possibly surrounded by prefix/suffix text
  const match = trimmed.match(/^(.*?)(\d[\d,]*)[.,](\d{1,2})(.*?)$/);
  if (!match) return null;

  const prefix = match[1].trim();
  const intPart = match[2].replace(/,/g, '');
  const decPart = match[3];
  const suffix = match[4].trim();

  return {
    prefix: prefix ? prefix + ' ' : '',
    intPart,
    decPart,
    suffix: suffix ? ' ' + suffix : '',
  };
}

function measureRichRiyalWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  iconHeightPx: number
): number {
  const segments = splitSaudiRiyalTokens(text);
  const iconW = iconHeightPx * SAR_ASPECT_RATIO;
  const iconPad = iconHeightPx * 0.06;
  let total = 0;
  for (const seg of segments) {
    if (seg.type === 'sar') {
      total += iconW + iconPad * 2;
    } else {
      total += ctx.measureText(seg.value).width;
    }
  }
  return total;
}

function drawRichRiyalText(
  ctx: CanvasRenderingContext2D,
  text: string,
  anchorX: number,
  centerY: number,
  iconHeightPx: number,
  color: string,
  direction: 'ltr' | 'rtl',
  align: 'left' | 'center' | 'right',
  maxWidth?: number
): { startX: number; renderedWidth: number } {
  const segments = splitSaudiRiyalTokens(text);
  const iconW = iconHeightPx * SAR_ASPECT_RATIO;
  const iconPad = iconHeightPx * 0.06;
  const rawW = measureRichRiyalWidth(ctx, text, iconHeightPx);
  const scaleX = maxWidth && rawW > maxWidth && rawW > 0 ? maxWidth / rawW : 1;
  const renderedWidth = rawW * scaleX;

  let startX = anchorX;
  if (align === 'center') startX = anchorX - renderedWidth / 2;
  else if (align === 'right') startX = anchorX - renderedWidth;

  ctx.save();
  if (scaleX < 1) {
    ctx.translate(anchorX, centerY);
    ctx.scale(scaleX, scaleX);
    ctx.translate(-anchorX, -centerY);
  }

  let unscaledStartX = anchorX;
  if (align === 'center') unscaledStartX = anchorX - rawW / 2;
  else if (align === 'right') unscaledStartX = anchorX - rawW;

  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';

  if (direction === 'ltr') {
    ctx.direction = 'ltr';
    ctx.textAlign = 'left';
    let curX = unscaledStartX;
    for (const seg of segments) {
      if (seg.type === 'sar') {
        drawSaudiRiyalOnCanvas(ctx, curX + iconPad, centerY, iconHeightPx, color);
        curX += iconW + iconPad * 2;
      } else {
        ctx.fillText(seg.value, curX, centerY);
        curX += ctx.measureText(seg.value).width;
      }
    }
  } else {
    ctx.direction = 'rtl';
    ctx.textAlign = 'right';
    let curRightX = unscaledStartX + rawW;
    for (const seg of segments) {
      if (seg.type === 'sar') {
        const segW = iconW + iconPad * 2;
        drawSaudiRiyalOnCanvas(ctx, curRightX - segW + iconPad, centerY, iconHeightPx, color);
        curRightX -= segW;
      } else {
        const segW = ctx.measureText(seg.value).width;
        ctx.fillText(seg.value, curRightX, centerY);
        curRightX -= segW;
      }
    }
  }

  ctx.restore();
  return { startX, renderedWidth };
}

let svgMeasureCtx: CanvasRenderingContext2D | null = null;

function measureSvgTextWidth(text: string, font: string, fontSizePx: number): number {
  if (typeof document !== 'undefined') {
    if (!svgMeasureCtx) {
      const c = document.createElement('canvas');
      svgMeasureCtx = c.getContext('2d');
    }
    if (svgMeasureCtx) {
      svgMeasureCtx.font = font;
      return svgMeasureCtx.measureText(text).width;
    }
  }
  return text.length * fontSizePx * 0.55;
}

/**
 * Render a complete price tag to an HTML5 Canvas at target DPI
 */
export async function renderTagToCanvas(
  template: TagTemplate,
  item?: ProductItem,
  mappings?: FieldMapping[],
  dpi: number = PRINT_DPI,
  options?: { thermalMonochrome?: boolean }
): Promise<HTMLCanvasElement> {
  const effectiveTemplate = options?.thermalMonochrome
    ? toThermalMonochromeTemplate(template)
    : template;

  const canvas = document.createElement('canvas');
  const widthPx = Math.round(mmToPx(effectiveTemplate.widthMm, dpi));
  const heightPx = Math.round(mmToPx(effectiveTemplate.heightMm, dpi));

  canvas.width = widthPx;
  canvas.height = heightPx;

  const ctx = canvas.getContext('2d', options?.thermalMonochrome ? { willReadFrequently: true } : undefined);
  if (!ctx) return canvas;

  // Smoothing
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  // 1. Render Background
  ctx.save();
  const cardRadiusPx = effectiveTemplate.borderRadius ? mmToPx(effectiveTemplate.borderRadius, dpi) : 0;
  if (cardRadiusPx > 0) {
    ctx.beginPath();
    ctx.roundRect(0, 0, widthPx, heightPx, cardRadiusPx);
    ctx.clip();
  }

  ctx.fillStyle = effectiveTemplate.backgroundColor || '#ffffff';
  ctx.fillRect(0, 0, widthPx, heightPx);

  // Background Watermark Image if present
  if (effectiveTemplate.backgroundImage) {
    try {
      const bgImg = new Image();
      bgImg.src = effectiveTemplate.backgroundImage;
      const scale = effectiveTemplate.watermarkScale !== undefined ? effectiveTemplate.watermarkScale : 0.7;
      if (bgImg.complete) {
        ctx.save();
        ctx.globalAlpha = effectiveTemplate.watermarkOpacity !== undefined ? effectiveTemplate.watermarkOpacity : 0.15;
        const imgRatio = bgImg.width / (bgImg.height || 1);
        let dw = widthPx * scale;
        let dh = dw / imgRatio;
        if (dh > heightPx * scale) {
          dh = heightPx * scale;
          dw = dh * imgRatio;
        }
        const dx = (widthPx - dw) / 2;
        const dy = (heightPx - dh) / 2;
        ctx.drawImage(bgImg, dx, dy, dw, dh);
        ctx.restore();
      } else {
        await new Promise<void>((resolve) => {
          bgImg.onload = () => {
            ctx.save();
            ctx.globalAlpha = effectiveTemplate.watermarkOpacity !== undefined ? effectiveTemplate.watermarkOpacity : 0.15;
            const imgRatio = bgImg.width / (bgImg.height || 1);
            let dw = widthPx * scale;
            let dh = dw / imgRatio;
            if (dh > heightPx * scale) {
              dh = heightPx * scale;
              dw = dh * imgRatio;
            }
            const dx = (widthPx - dw) / 2;
            const dy = (heightPx - dh) / 2;
            ctx.drawImage(bgImg, dx, dy, dw, dh);
            ctx.restore();
            resolve();
          };
          bgImg.onerror = () => resolve();
        });
      }
    } catch (e) {}
  }
  ctx.restore();

  // 2. Sort Elements by zIndex
  const sortedElements = [...effectiveTemplate.elements]
    .filter((el) => shouldRenderTagElement(el, effectiveTemplate, item, mappings))
    .sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));

  // 3. Render Each Element
  for (const el of sortedElements) {
    ctx.save();

    const leftPx = mmToPx(el.left, dpi);
    const topPx = mmToPx(el.top, dpi);
    const widthElPx = mmToPx(el.width, dpi);
    const heightElPx = mmToPx(el.height, dpi);

    // Apply Opacity
    if (el.opacity !== undefined) {
      ctx.globalAlpha = el.opacity;
    }

    // Apply Rotation
    if (el.rotation) {
      ctx.translate(leftPx + widthElPx / 2, topPx + heightElPx / 2);
      ctx.rotate((el.rotation * Math.PI) / 180);
      ctx.translate(-(leftPx + widthElPx / 2), -(topPx + heightElPx / 2));
    }

    // Apply Shadow
    if (el.shadow) {
      ctx.shadowColor = el.shadow.color;
      ctx.shadowBlur = mmToPx(el.shadow.blur, dpi);
      ctx.shadowOffsetX = mmToPx(el.shadow.offsetX, dpi);
      ctx.shadowOffsetY = mmToPx(el.shadow.offsetY, dpi);
    }

    switch (el.type) {
      case 'shape':
      case 'badge': {
        const radiusPx = el.borderRadius ? mmToPx(el.borderRadius, dpi) : 0;
        ctx.fillStyle = el.fillColor || (el.type === 'badge' ? '#ef4444' : '#f1f5f9');
        ctx.beginPath();
        if (el.shapeType === 'circle') {
          ctx.ellipse(
            leftPx + widthElPx / 2,
            topPx + heightElPx / 2,
            widthElPx / 2,
            heightElPx / 2,
            0,
            0,
            2 * Math.PI
          );
        } else {
          ctx.roundRect(leftPx, topPx, widthElPx, heightElPx, radiusPx);
        }
        ctx.fill();

        if (el.borderWidth && el.borderWidth > 0) {
          ctx.lineWidth = mmToPx(el.borderWidth, dpi);
          ctx.strokeStyle = el.borderColor || '#000000';
          ctx.stroke();
        }

        // If badge with text
        if (el.type === 'badge' && el.text) {
          ctx.fillStyle = el.textColor || '#ffffff';
          const fontSizePx = mmToPx((el.fontSize || 10) * 0.35, dpi);
          ctx.font = `${el.fontWeight || 'bold'} ${fontSizePx}px ${el.fontFamily || 'Tajawal, sans-serif'}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.direction = 'rtl';
          ctx.fillText(el.text, leftPx + widthElPx / 2, topPx + heightElPx / 2);
        }
        break;
      }

      case 'line': {
        ctx.lineWidth = el.borderWidth ? mmToPx(el.borderWidth, dpi) : mmToPx(0.5, dpi);
        ctx.strokeStyle = el.borderColor || el.fillColor || '#cbd5e1';
        ctx.beginPath();
        ctx.moveTo(leftPx, topPx + heightElPx / 2);
        ctx.lineTo(leftPx + widthElPx, topPx + heightElPx / 2);
        ctx.stroke();
        break;
      }

      case 'text':
      case 'price': {
        const textToDraw = resolveElementText(el, item, mappings);
        if (!textToDraw) break;

        // Container background if any
        if (el.fillColor && el.fillColor !== 'transparent') {
          ctx.fillStyle = el.fillColor;
          const radiusPx = el.borderRadius ? mmToPx(el.borderRadius, dpi) : 0;
          ctx.beginPath();
          ctx.roundRect(leftPx, topPx, widthElPx, heightElPx, radiusPx);
          ctx.fill();
        }

        if (el.borderWidth && el.borderWidth > 0) {
          ctx.lineWidth = mmToPx(el.borderWidth, dpi);
          ctx.strokeStyle = el.borderColor || '#000000';
          const radiusPx = el.borderRadius ? mmToPx(el.borderRadius, dpi) : 0;
          ctx.beginPath();
          ctx.roundRect(leftPx, topPx, widthElPx, heightElPx, radiusPx);
          ctx.stroke();
        }

        let fontSizePx = mmToPx((el.fontSize || 14) * 0.35, dpi);
        const weight = el.fontWeight || 'normal';
        const style = el.fontStyle || 'normal';
        const family = el.fontFamily || 'Tajawal, Cairo, sans-serif';

        const isPriceWithDecimals = (el.type === 'price' || el.smallDecimals) && el.smallDecimals !== false;
        const parsedPrice = isPriceWithDecimals ? parsePriceWithDecimals(textToDraw) : null;

        const shouldAutoShrink =
          el.autoFit === true ||
          (el.autoFit !== false && el.type === 'text' && el.isDynamic && el.fieldName === 'product_name');

        if (!parsedPrice && shouldAutoShrink && widthElPx > 4) {
          const maxW = Math.max(4, widthElPx * 0.96);
          const maxH = Math.max(4, heightElPx * 0.88);
          let candidatePx = el.autoFit === true ? Math.min(maxH, fontSizePx * 1.35) : fontSizePx;
          candidatePx = Math.min(candidatePx, maxH);
          ctx.font = `${style} ${weight} ${candidatePx}px ${family}`;
          const measuredW = containsSaudiRiyalToken(textToDraw)
            ? measureRichRiyalWidth(ctx, textToDraw, candidatePx * 0.9)
            : ctx.measureText(textToDraw).width;
          if (measuredW > maxW && measuredW > 0) {
            candidatePx = Math.max(mmToPx(1.8, dpi), candidatePx * (maxW / measuredW));
          }
          fontSizePx = candidatePx;
        }

        ctx.font = `${style} ${weight} ${fontSizePx}px ${family}`;
        ctx.fillStyle = el.textColor || '#0f172a';
        ctx.textBaseline = 'middle';
        const posY = topPx + heightElPx / 2;

        if (parsedPrice) {
          const mainFont = `${style} ${weight} ${fontSizePx}px ${family}`;
          const decFont = `${style} ${weight} ${fontSizePx * 0.48}px ${family}`;
          const subFont = `${style} ${weight} ${fontSizePx * 0.55}px ${family}`;

          ctx.font = mainFont;
          const intW = ctx.measureText(parsedPrice.intPart).width;

          ctx.font = decFont;
          const decW = ctx.measureText('.' + parsedPrice.decPart).width;

          const subIconH = fontSizePx * 0.55 * 0.9;
          ctx.font = subFont;
          const prefW = parsedPrice.prefix ? measureRichRiyalWidth(ctx, parsedPrice.prefix, subIconH) : 0;
          const suffW = parsedPrice.suffix ? measureRichRiyalWidth(ctx, parsedPrice.suffix, subIconH) : 0;

          const totalW = prefW + intW + decW + suffW;

          let startX = leftPx;
          if (el.textAlign === 'center') {
            startX = leftPx + (widthElPx - totalW) / 2;
          } else if (el.textAlign === 'left') {
            startX = leftPx;
          } else {
            startX = leftPx + widthElPx - totalW;
          }

          ctx.direction = 'ltr';
          ctx.textAlign = 'left';
          let curX = startX;

          if (parsedPrice.prefix) {
            ctx.font = subFont;
            if (containsSaudiRiyalToken(parsedPrice.prefix)) {
              drawRichRiyalText(
                ctx,
                parsedPrice.prefix,
                curX,
                posY,
                subIconH,
                el.textColor || '#0f172a',
                'ltr',
                'left'
              );
            } else {
              ctx.fillText(parsedPrice.prefix, curX, posY);
            }
            curX += prefW;
          }

          // Main Integer Part
          ctx.font = mainFont;
          ctx.fillText(parsedPrice.intPart, curX, posY);
          curX += intW;

          // Decimals (Halalas) - smaller font & shifted upwards
          ctx.font = decFont;
          const decY = posY - fontSizePx * 0.22;
          ctx.fillText('.' + parsedPrice.decPart, curX, decY);
          curX += decW;

          if (parsedPrice.suffix) {
            ctx.font = subFont;
            if (containsSaudiRiyalToken(parsedPrice.suffix)) {
              drawRichRiyalText(
                ctx,
                parsedPrice.suffix,
                curX,
                posY,
                subIconH,
                el.textColor || '#0f172a',
                'ltr',
                'left'
              );
            } else {
              ctx.fillText(parsedPrice.suffix, curX, posY);
            }
            curX += suffW;
          }

          // Strikethrough if old_price / line-through
          if (el.textDecoration === 'line-through') {
            ctx.lineWidth = Math.max(1.5, fontSizePx * 0.08);
            ctx.strokeStyle = el.textColor || '#ef4444';
            ctx.beginPath();
            ctx.moveTo(startX - 2, posY);
            ctx.lineTo(startX + totalW + 2, posY);
            ctx.stroke();
          }
        } else {
          // Auto text align & x position
          let posX = leftPx;
          if (el.textAlign === 'center') {
            ctx.textAlign = 'center';
            posX = leftPx + widthElPx / 2;
          } else if (el.textAlign === 'left') {
            ctx.textAlign = 'left';
            posX = leftPx;
          } else {
            ctx.textAlign = 'right';
            posX = leftPx + widthElPx;
          }

          ctx.direction = 'rtl';

          if (containsSaudiRiyalToken(textToDraw)) {
            const { startX: lineStart, renderedWidth } = drawRichRiyalText(
              ctx,
              textToDraw,
              posX,
              posY,
              fontSizePx * 0.9,
              el.textColor || '#0f172a',
              'rtl',
              el.textAlign || 'right',
              widthElPx
            );

            if (el.textDecoration === 'line-through') {
              ctx.lineWidth = Math.max(1.5, fontSizePx * 0.08);
              ctx.strokeStyle = el.textColor || '#ef4444';
              ctx.beginPath();
              ctx.moveTo(lineStart - 2, posY);
              ctx.lineTo(lineStart + renderedWidth + 2, posY);
              ctx.stroke();
            }
          } else {
            // Measure & wrap or fit text
            ctx.fillText(textToDraw, posX, posY, widthElPx);

            // Strikethrough if old_price / line-through
            if (el.textDecoration === 'line-through') {
              const metrics = ctx.measureText(textToDraw);
              const textW = Math.min(metrics.width, widthElPx);
              let startLineX = posX;
              if (el.textAlign === 'center') startLineX = posX - textW / 2;
              else if (el.textAlign === 'right') startLineX = posX - textW;

              ctx.lineWidth = Math.max(1.5, fontSizePx * 0.08);
              ctx.strokeStyle = el.textColor || '#ef4444';
              ctx.beginPath();
              ctx.moveTo(startLineX - 2, posY);
              ctx.lineTo(startLineX + textW + 2, posY);
              ctx.stroke();
            }
          }
        }
        break;
      }

      case 'barcode':
      case 'qrcode': {
        const codeText = resolveElementText(el, item, mappings) || (el.barcodeType === 'qrcode' ? 'https://example.com' : '628100123456');
        try {
          const imgUrl = await generateBarcodeDataUrl(codeText, el.barcodeType || 'code128', {
            includeText: el.includeBarcodeText ?? true,
            color: el.barcodeColor || el.textColor || '#000000',
            bgColor: el.barcodeBgColor || el.fillColor || 'transparent',
            scale: 3,
          });

          if (imgUrl) {
            await new Promise<void>((res) => {
              const img = new Image();
              img.onload = () => {
                ctx.drawImage(img, leftPx, topPx, widthElPx, heightElPx);
                res();
              };
              img.onerror = () => res();
              img.src = imgUrl;
            });
          }
        } catch (e) {
          console.warn('Barcode render canvas error:', e);
        }
        break;
      }

      case 'image': {
        const resolvedImgSrc = resolveElementImageUrl(el, item, mappings);
        if (resolvedImgSrc) {
          await new Promise<void>((res) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => {
              ctx.save();
              const radiusPx = el.borderRadius ? mmToPx(el.borderRadius, dpi) : 0;
              if (radiusPx > 0) {
                ctx.beginPath();
                ctx.roundRect(leftPx, topPx, widthElPx, heightElPx, radiusPx);
                ctx.clip();
              }

              if (el.fillColor && el.fillColor !== 'transparent') {
                ctx.fillStyle = el.fillColor;
                ctx.fillRect(leftPx, topPx, widthElPx, heightElPx);
              }

              const fit = el.imageFit || 'contain';
              if (fit === 'fill' || !img.naturalWidth || !img.naturalHeight) {
                ctx.drawImage(img, leftPx, topPx, widthElPx, heightElPx);
              } else {
                const scale =
                  fit === 'cover'
                    ? Math.max(widthElPx / img.naturalWidth, heightElPx / img.naturalHeight)
                    : Math.min(widthElPx / img.naturalWidth, heightElPx / img.naturalHeight);
                const drawW = img.naturalWidth * scale;
                const drawH = img.naturalHeight * scale;
                const drawX = leftPx + (widthElPx - drawW) / 2;
                const drawY = topPx + (heightElPx - drawH) / 2;
                if (fit === 'cover') {
                  ctx.beginPath();
                  ctx.rect(leftPx, topPx, widthElPx, heightElPx);
                  ctx.clip();
                }
                ctx.drawImage(img, drawX, drawY, drawW, drawH);
              }

              if (el.borderWidth && el.borderWidth > 0) {
                ctx.lineWidth = mmToPx(el.borderWidth, dpi);
                ctx.strokeStyle = el.borderColor || '#000000';
                ctx.beginPath();
                if (radiusPx > 0) {
                  ctx.roundRect(leftPx, topPx, widthElPx, heightElPx, radiusPx);
                } else {
                  ctx.rect(leftPx, topPx, widthElPx, heightElPx);
                }
                ctx.stroke();
              }

              ctx.restore();
              res();
            };
            img.onerror = () => res();
            img.src = resolvedImgSrc;
          });
        }
        break;
      }
    }

    ctx.restore();
  }

  // 4. Outer Card Border drawn on top so rounded borders stay crisp and uncovered
  if (effectiveTemplate.borderWidth && effectiveTemplate.borderWidth > 0) {
    const borderWidthPx = mmToPx(effectiveTemplate.borderWidth, dpi);
    ctx.save();
    ctx.lineWidth = borderWidthPx;
    ctx.strokeStyle = effectiveTemplate.borderColor || '#e2e8f0';
    ctx.beginPath();
    if (cardRadiusPx > 0) {
      ctx.roundRect(
        borderWidthPx / 2,
        borderWidthPx / 2,
        Math.max(0, widthPx - borderWidthPx),
        Math.max(0, heightPx - borderWidthPx),
        Math.max(0, cardRadiusPx - borderWidthPx / 2)
      );
    } else {
      ctx.rect(
        borderWidthPx / 2,
        borderWidthPx / 2,
        Math.max(0, widthPx - borderWidthPx),
        Math.max(0, heightPx - borderWidthPx)
      );
    }
    ctx.stroke();
    ctx.restore();
  }

  if (options?.thermalMonochrome) {
    applyThermalMonochromeToCanvas(canvas);
  }

  return canvas;
}

function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function getSvgImageAspectRatio(fit?: 'contain' | 'cover' | 'fill'): string {
  if (fit === 'fill') return 'none';
  if (fit === 'cover') return 'xMidYMid slice';
  return 'xMidYMid meet';
}

/**
 * Render a complete price tag template as a scalable SVG string
 */
export async function renderTagToSvg(
  template: TagTemplate,
  item?: ProductItem,
  mappings?: FieldMapping[]
): Promise<string> {
  const widthPx = Math.round(mmToPx(template.widthMm, SCREEN_DPI));
  const heightPx = Math.round(mmToPx(template.heightMm, SCREEN_DPI));
  const cardRadiusPx = template.borderRadius ? mmToPx(template.borderRadius, SCREEN_DPI) : 0;

  const defsParts: string[] = [
    `<style type="text/css">
      @import url('https://fonts.googleapis.com/css2?family=Almarai:wght@400;700;800&amp;family=Amiri:wght@400;700&amp;family=Cairo:wght@400;600;700;800;900&amp;family=Inter:wght@400;600;700;800&amp;family=Readex+Pro:wght@400;600;700&amp;family=Tajawal:wght@400;500;700;800;900&amp;display=swap');
    </style>`,
  ];

  if (cardRadiusPx > 0) {
    defsParts.push(
      `<clipPath id="card-clip"><rect x="0" y="0" width="${widthPx}" height="${heightPx}" rx="${cardRadiusPx}" ry="${cardRadiusPx}" /></clipPath>`
    );
  }

  const bodyParts: string[] = [];

  // Card background
  bodyParts.push(
    `<rect x="0" y="0" width="${widthPx}" height="${heightPx}" rx="${cardRadiusPx}" ry="${cardRadiusPx}" fill="${escapeXml(template.backgroundColor || '#ffffff')}" />`
  );

  // Background watermark image if present
  if (template.backgroundImage) {
    const scale = template.watermarkScale !== undefined ? template.watermarkScale : 0.7;
    const wmOpacity = template.watermarkOpacity !== undefined ? template.watermarkOpacity : 0.15;
    const wmW = widthPx * scale;
    const wmH = heightPx * scale;
    const wmX = (widthPx - wmW) / 2;
    const wmY = (heightPx - wmH) / 2;
    const safeWmUrl = escapeXml(template.backgroundImage);
    bodyParts.push(
      `<image href="${safeWmUrl}" xlink:href="${safeWmUrl}" x="${wmX}" y="${wmY}" width="${wmW}" height="${wmH}" opacity="${wmOpacity}" preserveAspectRatio="xMidYMid meet" />`
    );
  }

  // Sort visible elements by zIndex
  const sortedElements = [...template.elements]
    .filter((el) => shouldRenderTagElement(el, template, item, mappings))
    .sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));

  for (let i = 0; i < sortedElements.length; i++) {
    const el = sortedElements[i];
    const leftPx = mmToPx(el.left, SCREEN_DPI);
    const topPx = mmToPx(el.top, SCREEN_DPI);
    const widthElPx = mmToPx(el.width, SCREEN_DPI);
    const heightElPx = mmToPx(el.height, SCREEN_DPI);
    const cx = leftPx + widthElPx / 2;
    const cy = topPx + heightElPx / 2;

    const gAttrs: string[] = [];
    if (el.opacity !== undefined && el.opacity !== 1) {
      gAttrs.push(`opacity="${el.opacity}"`);
    }
    if (el.rotation) {
      gAttrs.push(`transform="rotate(${el.rotation} ${cx} ${cy})"`);
    }

    const innerParts: string[] = [];

    switch (el.type) {
      case 'shape':
      case 'badge': {
        const radiusPx = el.borderRadius ? mmToPx(el.borderRadius, SCREEN_DPI) : 0;
        const fill = escapeXml(el.fillColor || (el.type === 'badge' ? '#ef4444' : '#f1f5f9'));
        const strokeAttr =
          el.borderWidth && el.borderWidth > 0
            ? ` stroke="${escapeXml(el.borderColor || '#000000')}" stroke-width="${mmToPx(el.borderWidth, SCREEN_DPI)}"`
            : '';

        if (el.shapeType === 'circle') {
          innerParts.push(
            `<ellipse cx="${cx}" cy="${cy}" rx="${widthElPx / 2}" ry="${heightElPx / 2}" fill="${fill}"${strokeAttr} />`
          );
        } else {
          innerParts.push(
            `<rect x="${leftPx}" y="${topPx}" width="${widthElPx}" height="${heightElPx}" rx="${radiusPx}" ry="${radiusPx}" fill="${fill}"${strokeAttr} />`
          );
        }

        if (el.type === 'badge' && el.text) {
          const fontSizePx = mmToPx((el.fontSize || 10) * 0.35, SCREEN_DPI);
          const fontFamily = escapeXml(el.fontFamily || 'Tajawal, sans-serif');
          const fontWeight = escapeXml(el.fontWeight || 'bold');
          const textColor = escapeXml(el.textColor || '#ffffff');
          innerParts.push(
            `<text x="${cx}" y="${cy}" fill="${textColor}" font-family="${fontFamily}" font-size="${fontSizePx}" font-weight="${fontWeight}" text-anchor="middle" dominant-baseline="central" direction="rtl">${escapeXml(el.text)}</text>`
          );
        }
        break;
      }

      case 'line': {
        const strokeWidth = el.borderWidth ? mmToPx(el.borderWidth, SCREEN_DPI) : mmToPx(0.5, SCREEN_DPI);
        const strokeColor = escapeXml(el.borderColor || el.fillColor || '#cbd5e1');
        innerParts.push(
          `<line x1="${leftPx}" y1="${cy}" x2="${leftPx + widthElPx}" y2="${cy}" stroke="${strokeColor}" stroke-width="${strokeWidth}" />`
        );
        break;
      }

      case 'text':
      case 'price': {
        const textToDraw = resolveElementText(el, item, mappings);
        const radiusPx = el.borderRadius ? mmToPx(el.borderRadius, SCREEN_DPI) : 0;

        if (el.fillColor && el.fillColor !== 'transparent') {
          innerParts.push(
            `<rect x="${leftPx}" y="${topPx}" width="${widthElPx}" height="${heightElPx}" rx="${radiusPx}" ry="${radiusPx}" fill="${escapeXml(el.fillColor)}" />`
          );
        }
        if (el.borderWidth && el.borderWidth > 0) {
          innerParts.push(
            `<rect x="${leftPx}" y="${topPx}" width="${widthElPx}" height="${heightElPx}" rx="${radiusPx}" ry="${radiusPx}" fill="none" stroke="${escapeXml(el.borderColor || '#000000')}" stroke-width="${mmToPx(el.borderWidth, SCREEN_DPI)}" />`
          );
        }

        if (textToDraw) {
          const fontSizePx = mmToPx((el.fontSize || 14) * 0.35, SCREEN_DPI);
          const rawFontFamily = el.fontFamily || 'Tajawal, Cairo, sans-serif';
          const fontFamily = escapeXml(rawFontFamily);
          const rawWeight = el.fontWeight || 'normal';
          const fontWeight = escapeXml(rawWeight);
          const rawStyle = el.fontStyle || 'normal';
          const fontStyle = escapeXml(rawStyle);
          const rawColor = el.textColor || '#0f172a';
          const textColor = escapeXml(rawColor);
          const textDecoration = el.textDecoration === 'line-through' ? ' text-decoration="line-through"' : '';

          if (containsSaudiRiyalToken(textToDraw)) {
            const iconH = fontSizePx * 0.9;
            const iconW = iconH * SAR_ASPECT_RATIO;

            if (isStandaloneSaudiRiyal(textToDraw)) {
              let iconX = cx - iconW / 2;
              if (el.textAlign === 'left') iconX = leftPx + 2;
              else if (el.textAlign !== 'center') iconX = leftPx + widthElPx - iconW - 2;
              innerParts.push(getSaudiRiyalSvgGroup(iconX, cy, iconH, rawColor));
            } else {
              const fontCss = `${rawStyle} ${rawWeight} ${fontSizePx}px ${rawFontFamily}`;
              const segments = splitSaudiRiyalTokens(textToDraw);
              const iconPad = iconH * 0.06;
              const segWidths = segments.map((seg) =>
                seg.type === 'sar'
                  ? iconW + iconPad * 2
                  : measureSvgTextWidth(seg.value, fontCss, fontSizePx)
              );
              const totalW = segWidths.reduce((sum, w) => sum + w, 0);

              let startX = leftPx + widthElPx - 2 - totalW;
              if (el.textAlign === 'center') startX = cx - totalW / 2;
              else if (el.textAlign === 'left') startX = leftPx + 2;

              let curRightX = startX + totalW;
              for (let s = 0; s < segments.length; s++) {
                const seg = segments[s];
                const segW = segWidths[s];
                if (seg.type === 'sar') {
                  innerParts.push(
                    getSaudiRiyalSvgGroup(curRightX - segW + iconPad, cy, iconH, rawColor)
                  );
                } else {
                  innerParts.push(
                    `<text x="${curRightX.toFixed(2)}" y="${cy}" fill="${textColor}" font-family="${fontFamily}" font-size="${fontSizePx}" font-weight="${fontWeight}" font-style="${fontStyle}" text-anchor="start" dominant-baseline="central" direction="rtl">${escapeXml(seg.value)}</text>`
                  );
                }
                curRightX -= segW;
              }

              if (el.textDecoration === 'line-through') {
                innerParts.push(
                  `<line x1="${(startX - 2).toFixed(2)}" y1="${cy}" x2="${(startX + totalW + 2).toFixed(2)}" y2="${cy}" stroke="${textColor}" stroke-width="${Math.max(1.2, fontSizePx * 0.08).toFixed(2)}" />`
                );
              }
            }
          } else {
            let textX = leftPx + widthElPx - 2;
            let textAnchor = 'start';
            if (el.textAlign === 'center') {
              textX = cx;
              textAnchor = 'middle';
            } else if (el.textAlign === 'left') {
              textX = leftPx + 2;
              textAnchor = 'end';
            }

            innerParts.push(
              `<text x="${textX}" y="${cy}" fill="${textColor}" font-family="${fontFamily}" font-size="${fontSizePx}" font-weight="${fontWeight}" font-style="${fontStyle}" text-anchor="${textAnchor}" dominant-baseline="central" direction="rtl"${textDecoration}>${escapeXml(textToDraw)}</text>`
            );
          }
        }
        break;
      }

      case 'barcode':
      case 'qrcode': {
        const codeText =
          resolveElementText(el, item, mappings) ||
          (el.barcodeType === 'qrcode' ? 'https://example.com' : '628100123456');
        const radiusPx = el.borderRadius ? mmToPx(el.borderRadius, SCREEN_DPI) : 0;
        const bgColor =
          el.barcodeBgColor && el.barcodeBgColor !== 'transparent'
            ? el.barcodeBgColor
            : el.fillColor && el.fillColor !== 'transparent'
            ? el.fillColor
            : '';

        if (bgColor) {
          innerParts.push(
            `<rect x="${leftPx}" y="${topPx}" width="${widthElPx}" height="${heightElPx}" rx="${radiusPx}" ry="${radiusPx}" fill="${escapeXml(bgColor)}" />`
          );
        }

        try {
          const imgUrl = await generateBarcodeDataUrl(codeText, el.barcodeType || 'code128', {
            includeText: el.includeBarcodeText ?? true,
            color: el.barcodeColor || el.textColor || '#000000',
            bgColor: el.barcodeBgColor || el.fillColor || 'transparent',
            scale: 3,
          });
          if (imgUrl) {
            const safeUrl = escapeXml(imgUrl);
            innerParts.push(
              `<image href="${safeUrl}" xlink:href="${safeUrl}" x="${leftPx}" y="${topPx}" width="${widthElPx}" height="${heightElPx}" preserveAspectRatio="xMidYMid meet" />`
            );
          }
        } catch (e) {
          console.warn('Barcode render svg error:', e);
        }

        if (el.borderWidth && el.borderWidth > 0) {
          innerParts.push(
            `<rect x="${leftPx}" y="${topPx}" width="${widthElPx}" height="${heightElPx}" rx="${radiusPx}" ry="${radiusPx}" fill="none" stroke="${escapeXml(el.borderColor || '#000000')}" stroke-width="${mmToPx(el.borderWidth, SCREEN_DPI)}" />`
          );
        }
        break;
      }

      case 'image': {
        const resolvedImgSrc = resolveElementImageUrl(el, item, mappings);
        if (resolvedImgSrc) {
          const radiusPx = el.borderRadius ? mmToPx(el.borderRadius, SCREEN_DPI) : 0;
          let clipAttr = '';
          if (radiusPx > 0) {
            const clipId = `img-clip-${i}`;
            defsParts.push(
              `<clipPath id="${clipId}"><rect x="${leftPx}" y="${topPx}" width="${widthElPx}" height="${heightElPx}" rx="${radiusPx}" ry="${radiusPx}" /></clipPath>`
            );
            clipAttr = ` clip-path="url(#${clipId})"`;
          }

          if (el.fillColor && el.fillColor !== 'transparent') {
            innerParts.push(
              `<rect x="${leftPx}" y="${topPx}" width="${widthElPx}" height="${heightElPx}" rx="${radiusPx}" ry="${radiusPx}" fill="${escapeXml(el.fillColor)}" />`
            );
          }

          const safeImgUrl = escapeXml(resolvedImgSrc);
          innerParts.push(
            `<image href="${safeImgUrl}" xlink:href="${safeImgUrl}" x="${leftPx}" y="${topPx}" width="${widthElPx}" height="${heightElPx}" preserveAspectRatio="${getSvgImageAspectRatio(el.imageFit)}"${clipAttr} />`
          );

          if (el.borderWidth && el.borderWidth > 0) {
            innerParts.push(
              `<rect x="${leftPx}" y="${topPx}" width="${widthElPx}" height="${heightElPx}" rx="${radiusPx}" ry="${radiusPx}" fill="none" stroke="${escapeXml(el.borderColor || '#000000')}" stroke-width="${mmToPx(el.borderWidth, SCREEN_DPI)}" />`
            );
          }
        }
        break;
      }
    }

    if (innerParts.length > 0) {
      const attrStr = gAttrs.length > 0 ? ` ${gAttrs.join(' ')}` : '';
      bodyParts.push(`<g${attrStr}>${innerParts.join('')}</g>`);
    }
  }

  // Outer card border rendered last so it stays crisp around edges
  const outerBorderPart =
    template.borderWidth && template.borderWidth > 0
      ? (() => {
          const bw = mmToPx(template.borderWidth, SCREEN_DPI);
          return `<rect x="${bw / 2}" y="${bw / 2}" width="${Math.max(0, widthPx - bw)}" height="${Math.max(0, heightPx - bw)}" rx="${cardRadiusPx}" ry="${cardRadiusPx}" fill="none" stroke="${escapeXml(template.borderColor || '#e2e8f0')}" stroke-width="${bw}" />`;
        })()
      : '';

  const clippedContent =
    cardRadiusPx > 0
      ? `<g clip-path="url(#card-clip)">\n    ${bodyParts.join('\n    ')}\n  </g>`
      : bodyParts.join('\n  ');

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${template.widthMm}mm" height="${template.heightMm}mm" viewBox="0 0 ${widthPx} ${heightPx}" dir="rtl">
  <defs>
    ${defsParts.join('\n    ')}
  </defs>
  ${clippedContent}
  ${outerBorderPart}
</svg>`;
}

/**
 * Generate and download the current price tag template as an .svg file
 */
export async function downloadTemplateSvg(
  template: TagTemplate,
  item?: ProductItem,
  mappings?: FieldMapping[]
): Promise<void> {
  const svgContent = await renderTagToSvg(template, item, mappings);
  const safeName = (template.name || 'template').replace(/[/\\?%*:|"<>]/g, '_');
  downloadFile(svgContent, `${safeName}.svg`, 'image/svg+xml;charset=utf-8');
}

function isLightHexColor(color?: string): boolean {
  if (!color || color === 'transparent') return true;
  const hex = color.trim().replace('#', '');
  if (!/^[0-9a-fA-F]{3,6}$/.test(hex)) return false;
  const full =
    hex.length === 3
      ? hex
          .split('')
          .map((c) => c + c)
          .join('')
      : hex.slice(0, 6);
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.72;
}

const BAYER_4X4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/**
 * Converts a rendered canvas in-place into pure 1-bit black & white (#000000 / #ffffff)
 * using ordered Bayer dithering for mid-light grays so all graphics, borders, and images
 * print crisply on 1-bit thermal barcode/label printers.
 */
export function applyThermalMonochromeToCanvas(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  try {
    const w = canvas.width;
    const h = canvas.height;
    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;

    for (let y = 0; y < h; y++) {
      const bayerRow = BAYER_4X4[y & 3];
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const alpha = data[idx + 3];
        let isBlack = false;

        if (alpha >= 64) {
          const a = alpha / 255;
          const r = data[idx] * a + 255 * (1 - a);
          const g = data[idx + 1] * a + 255 * (1 - a);
          const b = data[idx + 2] * a + 255 * (1 - a);
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;

          if (lum <= 165) {
            isBlack = true;
          } else if (lum < 242) {
            const darkness = (242 - lum) / (242 - 165);
            const threshold = (bayerRow[x & 3] + 0.5) / 16;
            isBlack = darkness > threshold;
          }
        }

        const val = isBlack ? 0 : 255;
        data[idx] = val;
        data[idx + 1] = val;
        data[idx + 2] = val;
        data[idx + 3] = 255;
      }
    }

    ctx.putImageData(imgData, 0, 0);
  } catch (e) {
    // Ignore tainted canvas errors if an external cross-origin image was used
  }
}

/**
 * Converts a color template into a high-contrast pure black-and-white version
 * optimized for direct thermal barcode/label printers (203 / 300 DPI) without gray dithering.
 */
export function toThermalMonochromeTemplate(template: TagTemplate): TagTemplate {
  const hasCardBorder = Boolean(template.borderWidth && template.borderWidth > 0);
  const keepWatermark = Boolean(
    template.backgroundImage && (template.watermarkOpacity ?? 0.15) >= 0.35
  );

  return {
    ...template,
    backgroundColor: '#ffffff',
    backgroundImage: keepWatermark ? template.backgroundImage : undefined,
    borderWidth: hasCardBorder ? Math.max(0.6, template.borderWidth || 0.6) : template.borderWidth,
    borderColor: hasCardBorder ? '#000000' : template.borderColor,
    elements: template.elements.map((el) => {
      if (el.type === 'barcode' || el.type === 'qrcode') {
        return {
          ...el,
          barcodeColor: '#000000',
          barcodeBgColor: '#ffffff',
          textColor: '#000000',
          borderColor: el.borderWidth ? '#000000' : undefined,
          borderWidth: el.borderWidth ? Math.max(0.5, el.borderWidth) : el.borderWidth,
        };
      }

      if (el.type === 'line') {
        return {
          ...el,
          borderColor: '#000000',
          fillColor: '#000000',
          borderWidth: Math.max(0.5, el.borderWidth || 0.5),
        };
      }

      const hasFill = Boolean(el.fillColor && el.fillColor !== 'transparent');
      const lightFill = isLightHexColor(el.fillColor);

      if (el.type === 'shape' || el.type === 'badge') {
        if (hasFill && lightFill) {
          return {
            ...el,
            fillColor: '#ffffff',
            borderColor: '#000000',
            borderWidth: Math.max(0.6, el.borderWidth || 0.6),
            textColor: '#000000',
          };
        }
        if (hasFill && !lightFill) {
          return {
            ...el,
            fillColor: '#000000',
            borderColor: el.borderWidth ? '#000000' : el.borderColor,
            borderWidth: el.borderWidth ? Math.max(0.6, el.borderWidth) : el.borderWidth,
            textColor: '#ffffff',
          };
        }
        return {
          ...el,
          borderColor: el.borderWidth ? '#000000' : el.borderColor,
          borderWidth: el.borderWidth ? Math.max(0.6, el.borderWidth) : el.borderWidth,
          textColor: '#000000',
        };
      }

      if (el.type === 'text' || el.type === 'price') {
        // Check if text sits over a dark shape in the template
        const elCenterX = el.left + el.width / 2;
        const elCenterY = el.top + el.height / 2;
        const overDarkShape = template.elements.some(
          (other) =>
            other.id !== el.id &&
            !other.hidden &&
            (other.type === 'shape' || other.type === 'badge') &&
            (other.zIndex || 0) <= (el.zIndex || 0) &&
            other.fillColor &&
            other.fillColor !== 'transparent' &&
            !isLightHexColor(other.fillColor) &&
            elCenterX >= other.left &&
            elCenterX <= other.left + other.width &&
            elCenterY >= other.top &&
            elCenterY <= other.top + other.height
        );

        const ownDarkFill = hasFill && !lightFill;

        if (hasFill && lightFill) {
          return {
            ...el,
            fillColor: '#ffffff',
            borderColor: '#000000',
            borderWidth: Math.max(0.5, el.borderWidth || 0.5),
            textColor: overDarkShape ? '#ffffff' : '#000000',
          };
        }

        return {
          ...el,
          fillColor: ownDarkFill ? '#000000' : el.fillColor,
          borderColor: el.borderWidth ? '#000000' : el.borderColor,
          borderWidth: el.borderWidth ? Math.max(0.5, el.borderWidth) : el.borderWidth,
          textColor: ownDarkFill || overDarkShape ? '#ffffff' : '#000000',
        };
      }

      return el;
    }),
  };
}

/**
 * Returns a new canvas rotated clockwise by 90 / 180 / 270 degrees.
 */
export function rotateCanvas(source: HTMLCanvasElement, degrees: number): HTMLCanvasElement {
  const deg = ((Math.round(degrees / 90) * 90) % 360 + 360) % 360;
  if (deg === 0) return source;
  const swap = deg === 90 || deg === 270;
  const out = document.createElement('canvas');
  out.width = swap ? source.height : source.width;
  out.height = swap ? source.width : source.height;
  const ctx = out.getContext('2d');
  if (!ctx) return source;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return out;
}

/**
 * Proportionally rescales a template and all its elements to new physical dimensions (in mm).
 */
export function rescaleTemplateToSize(
  template: TagTemplate,
  targetWidthMm: number,
  targetHeightMm: number
): TagTemplate {
  const safeW = Math.max(10, Number(targetWidthMm) || template.widthMm);
  const safeH = Math.max(10, Number(targetHeightMm) || template.heightMm);
  if (safeW === template.widthMm && safeH === template.heightMm) {
    return template;
  }

  const scaleX = safeW / (template.widthMm || 1);
  const scaleY = safeH / (template.heightMm || 1);
  const uniformScale = Math.min(scaleX, scaleY);

  return {
    ...template,
    widthMm: safeW,
    heightMm: safeH,
    orientation: safeW >= safeH ? 'landscape' : 'portrait',
    borderWidth: template.borderWidth
      ? Number(Math.max(0.3, template.borderWidth * uniformScale).toFixed(2))
      : template.borderWidth,
    borderRadius: template.borderRadius
      ? Number((template.borderRadius * uniformScale).toFixed(1))
      : template.borderRadius,
    elements: template.elements.map((el) => {
      if (el.id === 'el_template_bg') {
        return { ...el, left: 0, top: 0, width: safeW, height: safeH };
      }
      return {
        ...el,
        left: Number((el.left * scaleX).toFixed(1)),
        top: Number((el.top * scaleY).toFixed(1)),
        width: Number(Math.max(2, el.width * scaleX).toFixed(1)),
        height: Number(Math.max(2, el.height * scaleY).toFixed(1)),
        fontSize: el.fontSize ? Math.max(5, Math.round(el.fontSize * uniformScale * 10) / 10) : el.fontSize,
        borderWidth: el.borderWidth
          ? Number(Math.max(0.3, el.borderWidth * uniformScale).toFixed(2))
          : el.borderWidth,
        borderRadius: el.borderRadius
          ? Number((el.borderRadius * uniformScale).toFixed(1))
          : el.borderRadius,
      };
    }),
  };
}

/**
 * Applies saved StoreProfile (logo, store name, VAT/tax note) non-destructively to a template.
 */
export function applyStoreProfileToTemplate(
  template: TagTemplate,
  profile: StoreProfile,
  options: { applyLogo?: boolean; applyStoreName?: boolean; applyTaxNote?: boolean } = {
    applyLogo: true,
    applyStoreName: true,
    applyTaxNote: true,
  }
): TagTemplate {
  let nextElements = [...template.elements];
  let nextBgImage = template.backgroundImage;

  if (options.applyLogo && profile.logoDataUrl) {
    const logoIdx = nextElements.findIndex(
      (el) =>
        el.type === 'image' &&
        el.id !== 'el_template_bg' &&
        (el.id.startsWith('el_store_logo') || el.name.includes('شعار'))
    );
    if (logoIdx >= 0) {
      nextElements[logoIdx] = {
        ...nextElements[logoIdx],
        imageUrl: profile.logoDataUrl,
      };
    } else {
      const logoW = Number(Math.min(template.widthMm * 0.35, 18).toFixed(1));
      const logoH = Number(Math.min(template.heightMm * 0.2, 10).toFixed(1));
      nextElements.push({
        id: `el_store_logo_${Date.now()}`,
        type: 'image',
        name: 'شعار المتجر الافتراضي',
        imageUrl: profile.logoDataUrl,
        imageFit: 'contain',
        left: Number(((template.widthMm - logoW) / 2).toFixed(1)),
        top: 1.5,
        width: logoW,
        height: logoH,
        zIndex: nextElements.length + 1,
      });
    }
    if (nextBgImage) {
      nextBgImage = profile.logoDataUrl;
    }
  }

  if (options.applyStoreName && profile.storeName.trim()) {
    nextElements = nextElements.map((el) => {
      if (
        (el.type === 'text' || el.type === 'badge') &&
        !el.isDynamic &&
        (el.id.includes('store_name') || el.name.includes('اسم المتجر') || el.name.includes('العلامة'))
      ) {
        return { ...el, text: profile.storeName.trim() };
      }
      return el;
    });
  }

  if (options.applyTaxNote && profile.taxNote.trim()) {
    const taxIdx = nextElements.findIndex(
      (el) =>
        el.type === 'text' &&
        !el.isDynamic &&
        (el.id.includes('tax') || (el.text || '').includes('الضريبة') || el.name.includes('ضريب'))
    );
    if (taxIdx >= 0) {
      nextElements[taxIdx] = {
        ...nextElements[taxIdx],
        text: profile.taxNote.trim(),
      };
    } else {
      const noteW = Number((template.widthMm * 0.7).toFixed(1));
      nextElements.push({
        id: `el_tax_note_${Date.now()}`,
        type: 'text',
        name: 'ملاحظة الضريبة',
        isDynamic: false,
        text: profile.taxNote.trim(),
        left: Number(((template.widthMm - noteW) / 2).toFixed(1)),
        top: Number(Math.max(1, template.heightMm - 5).toFixed(1)),
        width: noteW,
        height: 4,
        fontSize: 6.5,
        fontWeight: '500',
        textColor: '#475569',
        textAlign: 'center',
        fontFamily: 'Tajawal, sans-serif',
        zIndex: nextElements.length + 1,
      });
    }
  }

  return {
    ...template,
    backgroundImage: nextBgImage,
    elements: nextElements,
  };
}

/**
 * Render a price tag at 300 DPI and convert to a crisp PNG Blob (ideal for WhatsApp / social sharing).
 */
export async function renderTagToPngBlob(
  template: TagTemplate,
  item?: ProductItem,
  mappings?: FieldMapping[],
  dpi = 300
): Promise<Blob> {
  const cleanTpl = withOldPriceVisibility(template, template.showOldPrice !== false);
  const canvas = await renderTagToCanvas(cleanTpl, item, mappings, dpi);
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('تعذر توليد صورة PNG'));
    }, 'image/png');
  });
}

export async function downloadTagAsPng(
  template: TagTemplate,
  item?: ProductItem,
  mappings?: FieldMapping[]
): Promise<void> {
  const blob = await renderTagToPngBlob(template, item, mappings, 300);
  const prodName = item ? String(item.product_name || item['اسم المنتج'] || '') : '';
  const safeBase = (prodName || template.name || 'PriceTag').replace(/[/\\?%*:|"<>]/g, '_');
  downloadFile(blob, `${safeBase}.png`, 'image/png');
}

export async function copyTagAsPngToClipboard(
  template: TagTemplate,
  item?: ProductItem,
  mappings?: FieldMapping[]
): Promise<'copied' | 'downloaded'> {
  const blob = await renderTagToPngBlob(template, item, mappings, 300);
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      return 'copied';
    } catch {
      // Fallback to download if clipboard write is blocked
    }
  }
  const prodName = item ? String(item.product_name || item['اسم المنتج'] || '') : '';
  const safeBase = (prodName || template.name || 'PriceTag').replace(/[/\\?%*:|"<>]/g, '_');
  downloadFile(blob, `${safeBase}.png`, 'image/png');
  return 'downloaded';
}
