import { BrandColors, FieldMapping, ProductItem, StoreProfile } from '../types';
import { drawSaudiRiyalOnCanvas } from './saudiRiyalSymbol';
import { resolveElementText } from './tagRenderer';
import { downloadFile } from './fileDownloader';
import { contrastTextColor, ensureReadableOnWhite, mixHex } from './brandPalette';

export type FlyerLayout = 'square' | 'story' | 'wide' | 'half_a4' | 'full_a4';
export type FlyerThemeId = 'brand_custom' | 'red_promo' | 'royal_gold' | 'fresh_green' | 'dark_luxury';

export interface FlyerTheme {
  id: FlyerThemeId;
  name: string;
  bgGradient: [string, string];
  headerGradient: [string, string];
  accent: string;
  priceColor: string;
  badgeBg: string;
  badgeText: string;
  headerText: string;
  subHeaderText: string;
  cardBg: string;
  cardBorder: string;
}

export const FLYER_THEMES: Record<Exclude<FlyerThemeId, 'brand_custom'>, FlyerTheme> = {
  red_promo: {
    id: 'red_promo',
    name: 'عروض حمراء نارية',
    bgGradient: ['#fff1f2', '#ffe4e6'],
    headerGradient: ['#b91c1c', '#dc2626'],
    accent: '#f59e0b',
    priceColor: '#dc2626',
    badgeBg: '#dc2626',
    badgeText: '#ffffff',
    headerText: '#ffffff',
    subHeaderText: '#fef08a',
    cardBg: '#ffffff',
    cardBorder: '#fecdd3',
  },
  royal_gold: {
    id: 'royal_gold',
    name: 'كحلي ملكي وذهبي',
    bgGradient: ['#f8fafc', '#e2e8f0'],
    headerGradient: ['#0f172a', '#1e293b'],
    accent: '#f59e0b',
    priceColor: '#b91c1c',
    badgeBg: '#d97706',
    badgeText: '#ffffff',
    headerText: '#facc15',
    subHeaderText: '#e2e8f0',
    cardBg: '#ffffff',
    cardBorder: '#cbd5e1',
  },
  fresh_green: {
    id: 'fresh_green',
    name: 'أخضر طازج للسوبرماركت',
    bgGradient: ['#f0fdf4', '#dcfce7'],
    headerGradient: ['#065f46', '#059669'],
    accent: '#fbbf24',
    priceColor: '#047857',
    badgeBg: '#059669',
    badgeText: '#ffffff',
    headerText: '#ffffff',
    subHeaderText: '#fde68a',
    cardBg: '#ffffff',
    cardBorder: '#bbf7d0',
  },
  dark_luxury: {
    id: 'dark_luxury',
    name: 'فخم ليلي وذهبي',
    bgGradient: ['#0f172a', '#020617'],
    headerGradient: ['#1e1b4b', '#312e81'],
    accent: '#fbbf24',
    priceColor: '#b91c1c',
    badgeBg: '#f59e0b',
    badgeText: '#0f172a',
    headerText: '#fef08a',
    subHeaderText: '#cbd5e1',
    cardBg: '#ffffff',
    cardBorder: '#475569',
  },
};

export interface PromoFlyerOptions {
  layout: FlyerLayout;
  themeId: FlyerThemeId;
  headline: string;
  subtitle: string;
  storeProfile: StoreProfile;
  products: ProductItem[];
  mappings?: FieldMapping[];
}

function getDimensions(layout: FlyerLayout): { width: number; height: number } {
  if (layout === 'story') return { width: 1080, height: 1920 };
  if (layout === 'wide') return { width: 1600, height: 1080 };
  if (layout === 'half_a4') return { width: 1050, height: 1488 };
  if (layout === 'full_a4') return { width: 1240, height: 1754 };
  return { width: 1080, height: 1080 };
}

function readProductVal(item: ProductItem, fieldName: string, mappings?: FieldMapping[]): string {
  return resolveElementText(
    {
      id: `__flyer_${fieldName}`,
      type: 'text',
      name: fieldName,
      left: 0,
      top: 0,
      width: 10,
      height: 10,
      zIndex: 1,
      isDynamic: true,
      fieldName,
      fallbackValue: '',
    },
    item,
    mappings
  );
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function wrapArabicLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines = 2
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [''];
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word;
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  if (lines.length === maxLines && words.length > 1) {
    const last = lines[maxLines - 1];
    if (ctx.measureText(last).width > maxWidth) {
      lines[maxLines - 1] = last.slice(0, Math.max(4, last.length - 3)) + '…';
    }
  }
  return lines;
}

function loadImageSafe(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

export function buildBrandFlyerTheme(brandColors?: BrandColors): FlyerTheme {
  const primary = brandColors?.primary || '#1e293b';
  const secondary = brandColors?.secondary || '#d97706';
  const accent = brandColors?.accent || '#f59e0b';
  return {
    id: 'brand_custom',
    name: 'ألوان شعار المتجر',
    bgGradient: [mixHex(primary, '#ffffff', 0.94), mixHex(secondary, '#ffffff', 0.88)],
    headerGradient: [mixHex(primary, '#000000', 0.18), primary],
    accent,
    priceColor: ensureReadableOnWhite(primary),
    badgeBg: secondary,
    badgeText: contrastTextColor(secondary),
    headerText: contrastTextColor(primary),
    subHeaderText: mixHex(contrastTextColor(primary), accent, 0.45),
    cardBg: '#ffffff',
    cardBorder: mixHex(primary, '#ffffff', 0.72),
  };
}

export async function renderPromoFlyerToCanvas(
  options: PromoFlyerOptions
): Promise<HTMLCanvasElement> {
  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }

  const { width, height } = getDimensions(options.layout);
  const theme =
    options.themeId === 'brand_custom'
      ? buildBrandFlyerTheme(options.storeProfile.brandColors)
      : FLYER_THEMES[options.themeId] || FLYER_THEMES.red_promo;
  const items = options.products.slice(0, 9);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas context unavailable');

  // Background gradient
  const bgGrad = ctx.createLinearGradient(0, 0, width, height);
  bgGrad.addColorStop(0, theme.bgGradient[0]);
  bgGrad.addColorStop(1, theme.bgGradient[1]);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  // Header height scales cleanly with layout
  const headerH = options.layout === 'story' ? 270 : 210;
  const footerH = 72;
  const outerPad = 38;

  const hGrad = ctx.createLinearGradient(0, 0, width, headerH);
  hGrad.addColorStop(0, theme.headerGradient[0]);
  hGrad.addColorStop(1, theme.headerGradient[1]);
  ctx.fillStyle = hGrad;
  ctx.fillRect(0, 0, width, headerH);

  // Accent bottom stripe on header
  ctx.fillStyle = theme.accent;
  ctx.fillRect(0, headerH - 8, width, 8);

  // Optional store logo
  let logoImg: HTMLImageElement | null = null;
  if (options.storeProfile.logoDataUrl) {
    logoImg = await loadImageSafe(options.storeProfile.logoDataUrl);
  }

  ctx.save();
  if (logoImg) {
    const logoSize = options.layout === 'story' ? 120 : 104;
    const lx = width - outerPad - logoSize;
    const ly = (headerH - 8 - logoSize) / 2;
    ctx.fillStyle = '#ffffff';
    drawRoundedRect(ctx, lx, ly, logoSize, logoSize, 22);
    ctx.fill();
    ctx.drawImage(logoImg, lx + 8, ly + 8, logoSize - 16, logoSize - 16);
  }

  const textCenterX = logoImg ? (width - (outerPad + 130)) / 2 + 20 : width / 2;
  const storeTitle = options.storeProfile.storeName?.trim() || 'أسواقنا';

  ctx.direction = 'rtl';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Store name pill
  ctx.font = 'bold 26px Cairo, Tajawal, sans-serif';
  ctx.fillStyle = theme.subHeaderText;
  ctx.fillText(storeTitle, textCenterX, headerH * 0.24);

  // Main Headline
  ctx.font = `900 ${options.layout === 'story' ? 54 : 48}px Cairo, Tajawal, sans-serif`;
  ctx.fillStyle = theme.headerText;
  ctx.fillText(
    options.headline.trim() || 'عروض نهاية الأسبوع الكبرى',
    textCenterX,
    headerH * 0.54
  );

  // Subtitle / Validity pill
  const subText =
    options.subtitle.trim() ||
    options.storeProfile.promoText?.trim() ||
    'العرض ساري حتى نفاد الكمية';
  ctx.font = 'bold 23px Tajawal, sans-serif';
  const subW = Math.min(width - 140, ctx.measureText(subText).width + 52);
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  drawRoundedRect(ctx, textCenterX - subW / 2, headerH * 0.72, subW, 42, 21);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.fillText(subText, textCenterX, headerH * 0.72 + 21);
  ctx.restore();

  // Preload product photos if provided
  const itemImages = await Promise.all(
    items.map((item) => {
      const src = item.product_image || item.imageUrl || item['صورة المنتج'] || '';
      return src ? loadImageSafe(String(src)) : Promise.resolve(null);
    })
  );

  // Grid geometry
  const count = Math.max(1, items.length);
  let cols = 2;
  let rows = 2;
  const isTallLayout =
    options.layout === 'story' || options.layout === 'half_a4' || options.layout === 'full_a4';

  if (isTallLayout) {
    if (count === 1) {
      cols = 1;
      rows = 1;
    } else if (count === 2) {
      cols = 1;
      rows = 2;
    } else if (count <= 4) {
      cols = 2;
      rows = 2;
    } else if (count <= 6) {
      cols = 2;
      rows = 3;
    } else {
      cols = 3;
      rows = 3;
    }
  } else {
    if (count <= 2) {
      cols = count;
      rows = 1;
    } else if (count <= 4) {
      cols = 2;
      rows = 2;
    } else if (count <= 6) {
      cols = 3;
      rows = 2;
    } else {
      cols = 3;
      rows = 3;
    }
  }

  const gap = 24;
  const gridTop = headerH + 26;
  const gridHeight = height - gridTop - footerH - 22;
  const gridWidth = width - outerPad * 2;
  const cardW = (gridWidth - gap * (cols - 1)) / cols;
  const cardH = (gridHeight - gap * (rows - 1)) / rows;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const prodImg = itemImages[i];
    const row = Math.floor(i / cols);
    // Right-to-left column placement
    const col = cols - 1 - (i % cols);
    const x = outerPad + col * (cardW + gap);
    const y = gridTop + row * (cardH + gap);

    // Card Shadow & Background
    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.10)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 6;
    ctx.fillStyle = theme.cardBg;
    drawRoundedRect(ctx, x, y, cardW, cardH, 22);
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.strokeStyle = theme.cardBorder;
    ctx.lineWidth = 2;
    drawRoundedRect(ctx, x, y, cardW, cardH, 22);
    ctx.stroke();

    const name = readProductVal(item, 'product_name', options.mappings) || 'صنف عرض';
    const price = readProductVal(item, 'price', options.mappings) || '0';
    const oldPrice = readProductVal(item, 'old_price', options.mappings);
    const unit = readProductVal(item, 'unit', options.mappings);
    const discount = readProductVal(item, 'discount_percentage', options.mappings);
    const bundleText = readProductVal(item, 'bundle_offer_text', options.mappings);

    const priceNum = parseFloat(price);
    const oldNum = parseFloat(oldPrice);
    const pctText =
      discount ||
      (oldNum > 0 && priceNum > 0 && oldNum > priceNum
        ? `${Math.round(((oldNum - priceNum) / oldNum) * 100)}%`
        : '');

    // Top Discount / Offer Ribbon
    if (pctText || bundleText) {
      const badgeLabel = bundleText ? '🔥 عرض كمية' : `خصم ${pctText}`;
      ctx.font = 'bold 20px Cairo, sans-serif';
      const bW = Math.min(cardW * 0.52, ctx.measureText(badgeLabel).width + 28);
      ctx.fillStyle = theme.badgeBg;
      drawRoundedRect(ctx, x + 14, y + 12, bW, 34, 17);
      ctx.fill();
      ctx.fillStyle = theme.badgeText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(badgeLabel, x + 14 + bW / 2, y + 29);
    }

    // Unit badge top-right
    if (unit) {
      ctx.font = 'bold 18px Tajawal, sans-serif';
      const uW = Math.min(cardW * 0.42, ctx.measureText(unit).width + 22);
      ctx.fillStyle = '#f1f5f9';
      drawRoundedRect(ctx, x + cardW - 14 - uW, y + 12, uW, 32, 10);
      ctx.fill();
      ctx.fillStyle = '#475569';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(unit, x + cardW - 14 - uW / 2, y + 28);
    }

    // Optional Product Photo showcase
    if (prodImg && prodImg.naturalWidth > 0 && prodImg.naturalHeight > 0) {
      const imgAreaX = x + 18;
      const imgAreaY = y + 52;
      const imgAreaW = cardW - 36;
      const imgAreaH = cardH * 0.30;
      const scale = Math.min(imgAreaW / prodImg.naturalWidth, imgAreaH / prodImg.naturalHeight);
      const dw = prodImg.naturalWidth * scale;
      const dh = prodImg.naturalHeight * scale;
      ctx.drawImage(
        prodImg,
        imgAreaX + (imgAreaW - dw) / 2,
        imgAreaY + (imgAreaH - dh) / 2,
        dw,
        dh
      );
    }

    // Product Name
    const nameFontSize =
      prodImg ? (rows >= 3 ? 21 : 24) : rows >= 3 && !isTallLayout ? 24 : 28;
    ctx.font = `800 ${nameFontSize}px Cairo, Tajawal, sans-serif`;
    ctx.fillStyle = '#0f172a';
    ctx.direction = 'rtl';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const lines = wrapArabicLines(ctx, name, cardW - 36, prodImg ? 1 : 2);
    const nameStartY = prodImg
      ? y + cardH * 0.56
      : y + cardH * (lines.length > 1 ? 0.36 : 0.41);
    const lineStep = nameFontSize * 1.25;
    lines.forEach((line, li) => {
      ctx.fillText(line, x + cardW / 2, nameStartY + li * lineStep);
    });

    // Price Box near bottom
    const priceAreaY = y + cardH * (prodImg ? 0.65 : 0.61);
    const priceAreaH = cardH * (prodImg ? 0.28 : 0.31);
    ctx.fillStyle = '#f8fafc';
    drawRoundedRect(ctx, x + 18, priceAreaY, cardW - 36, priceAreaH, 16);
    ctx.fill();

    // Bundle Offer OR Standard Price Display
    if (bundleText) {
      ctx.font = `900 ${Math.min(34, Math.round(cardW * 0.095))}px Cairo, sans-serif`;
      ctx.fillStyle = theme.priceColor;
      ctx.fillText(`${bundleText}`, x + cardW / 2, priceAreaY + priceAreaH * 0.42);
      ctx.font = 'bold 18px Tajawal, sans-serif';
      ctx.fillStyle = '#64748b';
      ctx.fillText(`الحبة العادية: ${price}`, x + cardW / 2, priceAreaY + priceAreaH * 0.78);
    } else {
      const priceCenterY = priceAreaY + priceAreaH * (oldNum > 0 ? 0.60 : 0.52);

      // Old price strikethrough above main price
      if (oldNum > 0 && oldPrice) {
        ctx.font = 'bold 21px Inter, sans-serif';
        ctx.fillStyle = '#94a3b8';
        const oldStr = `بدلاً من ${oldPrice}`;
        ctx.fillText(oldStr, x + cardW / 2, priceAreaY + priceAreaH * 0.24);
        const oldW = ctx.measureText(oldStr).width;
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(x + cardW / 2 - oldW / 2, priceAreaY + priceAreaH * 0.24);
        ctx.lineTo(x + cardW / 2 + oldW / 2, priceAreaY + priceAreaH * 0.24);
        ctx.stroke();
      }

      // Big Main Price + Saudi Riyal SVG Icon (or crisp Arabic text for "99 هللة" / "مجاني")
      const pFontSize = rows >= 3 && !isTallLayout ? 42 : 52;
      if (/[\u0600-\u06FF]/.test(price)) {
        ctx.font = `900 ${Math.round(pFontSize * 0.72)}px Cairo, Tajawal, sans-serif`;
        ctx.fillStyle = theme.priceColor;
        ctx.direction = 'rtl';
        ctx.textAlign = 'center';
        ctx.fillText(price, x + cardW / 2, priceCenterY, cardW - 52);
      } else {
        ctx.font = `900 ${pFontSize}px Inter, Cairo, sans-serif`;
        const numWidth = ctx.measureText(price).width;
        const sarSize = Math.round(pFontSize * 0.62);
        const totalPriceW = numWidth + 10 + sarSize;
        const startLeft = x + cardW / 2 - totalPriceW / 2;

        ctx.fillStyle = theme.priceColor;
        ctx.textAlign = 'left';
        ctx.fillText(price, startLeft, priceCenterY);
        drawSaudiRiyalOnCanvas(
          ctx,
          startLeft + numWidth + 10,
          priceCenterY - sarSize / 2,
          sarSize,
          theme.priceColor
        );
      }
    }

    ctx.restore();
  }

  // Footer
  ctx.save();
  ctx.fillStyle = theme.headerGradient[0];
  ctx.fillRect(0, height - footerH, width, footerH);
  ctx.fillStyle = '#ffffff';
  ctx.direction = 'rtl';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 23px Tajawal, sans-serif';
  const taxNote = options.storeProfile.taxNote?.trim() || 'الأسعار شاملة ضريبة القيمة المضافة';
  ctx.fillText(`${storeTitle} • ${taxNote}`, width / 2, height - footerH / 2);
  ctx.restore();

  return canvas;
}

export async function exportPromoFlyerBlob(options: PromoFlyerOptions): Promise<Blob> {
  const canvas = await renderPromoFlyerToCanvas(options);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('PNG export failed'))),
      'image/png',
      1.0
    );
  });
}

export async function copyPromoFlyerToClipboard(
  options: PromoFlyerOptions
): Promise<'copied' | 'downloaded'> {
  const blob = await exportPromoFlyerBlob(options);
  const ClipboardItemCtor = (window as unknown as { ClipboardItem?: typeof ClipboardItem })
    .ClipboardItem;

  if (navigator.clipboard && navigator.clipboard.write && ClipboardItemCtor) {
    try {
      await navigator.clipboard.write([new ClipboardItemCtor({ 'image/png': blob })]);
      return 'copied';
    } catch {
      // Fallback to download
    }
  }

  const stamp = new Date().toISOString().slice(0, 10);
  downloadFile(blob, `Promo_Flyer_${stamp}.png`, 'image/png');
  return 'downloaded';
}

export async function downloadPromoFlyerPng(options: PromoFlyerOptions): Promise<void> {
  const blob = await exportPromoFlyerBlob(options);
  const stamp = new Date().toISOString().slice(0, 10);
  downloadFile(blob, `Promo_Flyer_${stamp}.png`, 'image/png');
}
