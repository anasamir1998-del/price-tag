import { jsPDF } from 'jspdf';
import { FieldMapping, ProductItem, StoreProfile } from '../types';
import {
  buildBrandFlyerTheme,
  FLYER_THEMES,
  FlyerTheme,
  FlyerThemeId,
} from './flyerRenderer';
import { drawSaudiRiyalOnCanvas } from './saudiRiyalSymbol';
import { resolveElementText } from './tagRenderer';

export interface BookletPdfOptions {
  themeId: FlyerThemeId;
  headline: string;
  subtitle: string;
  storeProfile: StoreProfile;
  products: ProductItem[];
  mappings?: FieldMapping[];
  includeCover: boolean;
  groupByCategory: boolean;
  cardsPerPage: 6 | 8;
  pageSize?: 'a4' | 'a5';
  onProgress?: (currentPage: number, totalPages: number) => void;
}

const A4_PX_W = 1240;
const A4_PX_H = 1754;

function readField(item: ProductItem, fieldName: string, mappings?: FieldMapping[]): string {
  return resolveElementText(
    {
      id: `__booklet_${fieldName}`,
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

function wrapLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxW: number,
  maxLines = 2
): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [''];
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width <= maxW) {
      cur = next;
    } else {
      if (cur) lines.push(cur);
      cur = w;
      if (lines.length >= maxLines) break;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (lines.length === maxLines) {
    const last = lines[maxLines - 1];
    if (ctx.measureText(last).width > maxW) {
      lines[maxLines - 1] = last.slice(0, Math.max(4, last.length - 3)) + '…';
    }
  }
  return lines;
}

function loadImg(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function getDiscountPercent(item: ProductItem, mappings?: FieldMapping[]): number {
  const cur = parseFloat(readField(item, 'price', mappings));
  const old = parseFloat(readField(item, 'old_price', mappings));
  if (old > 0 && cur > 0 && old > cur) {
    return Math.round(((old - cur) / old) * 100);
  }
  const pct = parseFloat(readField(item, 'discount_percentage', mappings));
  return isNaN(pct) ? 0 : Math.round(pct);
}

function resolveTheme(themeId: FlyerThemeId, storeProfile: StoreProfile): FlyerTheme {
  if (themeId === 'brand_custom') {
    return buildBrandFlyerTheme(storeProfile.brandColors);
  }
  return FLYER_THEMES[themeId] || FLYER_THEMES.red_promo;
}

function drawProductCard(
  ctx: CanvasRenderingContext2D,
  item: ProductItem,
  x: number,
  y: number,
  w: number,
  h: number,
  theme: FlyerTheme,
  mappings?: FieldMapping[],
  productImg?: HTMLImageElement | null
) {
  ctx.save();
  ctx.shadowColor = 'rgba(15, 23, 42, 0.08)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 5;
  ctx.fillStyle = theme.cardBg;
  drawRoundedRect(ctx, x, y, w, h, 20);
  ctx.fill();
  ctx.restore();

  ctx.save();
  ctx.strokeStyle = theme.cardBorder;
  ctx.lineWidth = 2;
  drawRoundedRect(ctx, x, y, w, h, 20);
  ctx.stroke();

  const name = readField(item, 'product_name', mappings) || 'صنف عرض';
  const price = readField(item, 'price', mappings) || '0';
  const oldPrice = readField(item, 'old_price', mappings);
  const unit = readField(item, 'unit', mappings);
  const barcode = readField(item, 'barcode', mappings);
  const bundleText = readField(item, 'bundle_offer_text', mappings);
  const pct = getDiscountPercent(item, mappings);

  // Top-left Discount Ribbon
  if (pct > 0 || bundleText) {
    const label = bundleText ? '🔥 عرض كمية' : `خصم ${pct}%`;
    ctx.font = 'bold 20px Cairo, sans-serif';
    const bW = Math.min(w * 0.45, ctx.measureText(label).width + 30);
    ctx.fillStyle = theme.badgeBg;
    drawRoundedRect(ctx, x + 16, y + 14, bW, 34, 17);
    ctx.fill();
    ctx.fillStyle = theme.badgeText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x + 16 + bW / 2, y + 31);
  }

  // Top-right Unit pill
  if (unit) {
    ctx.font = 'bold 18px Tajawal, sans-serif';
    const uW = Math.min(w * 0.36, ctx.measureText(unit).width + 24);
    ctx.fillStyle = '#f1f5f9';
    drawRoundedRect(ctx, x + w - 16 - uW, y + 14, uW, 32, 10);
    ctx.fill();
    ctx.fillStyle = '#475569';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(unit, x + w - 16 - uW / 2, y + 30);
  }

  // Optional Product Photo
  const hasPhoto = Boolean(productImg && productImg.naturalWidth > 0 && productImg.naturalHeight > 0);
  if (hasPhoto && productImg) {
    const imgBoxX = x + 16;
    const imgBoxY = y + 52;
    const imgBoxW = w - 32;
    const imgBoxH = h * 0.25;
    const sc = Math.min(imgBoxW / productImg.naturalWidth, imgBoxH / productImg.naturalHeight);
    const dw = productImg.naturalWidth * sc;
    const dh = productImg.naturalHeight * sc;
    ctx.drawImage(productImg, imgBoxX + (imgBoxW - dw) / 2, imgBoxY + (imgBoxH - dh) / 2, dw, dh);
  }

  // Product Name
  ctx.font = `${hasPhoto ? '800 21px' : '800 25px'} Cairo, Tajawal, sans-serif`;
  ctx.fillStyle = '#0f172a';
  ctx.direction = 'rtl';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const lines = wrapLines(ctx, name, w - 40, hasPhoto ? 1 : 2);
  const nameStartY = hasPhoto
    ? y + h * 0.54
    : y + h * (lines.length > 1 ? 0.36 : 0.41);
  lines.forEach((line, idx) => {
    ctx.fillText(line, x + w / 2, nameStartY + idx * 33);
  });

  // Bottom Price Banner
  const pBoxY = y + h * (hasPhoto ? 0.63 : 0.61);
  const pBoxH = h * (hasPhoto ? 0.27 : 0.29);
  ctx.fillStyle = '#f8fafc';
  drawRoundedRect(ctx, x + 16, pBoxY, w - 32, pBoxH, 14);
  ctx.fill();

  const oldNum = parseFloat(oldPrice);
  if (bundleText) {
    ctx.font = '900 30px Cairo, sans-serif';
    ctx.fillStyle = theme.priceColor;
    ctx.fillText(bundleText, x + w / 2, pBoxY + pBoxH * 0.42);
    ctx.font = 'bold 17px Tajawal, sans-serif';
    ctx.fillStyle = '#64748b';
    ctx.fillText(`الحبة: ${price}`, x + w / 2, pBoxY + pBoxH * 0.78);
  } else {
    const pCenterY = pBoxY + pBoxH * (oldNum > 0 ? 0.61 : 0.52);
    if (oldNum > 0 && oldPrice) {
      ctx.font = 'bold 20px Inter, sans-serif';
      ctx.fillStyle = '#94a3b8';
      const oldText = `بدلاً من ${oldPrice}`;
      ctx.fillText(oldText, x + w / 2, pBoxY + pBoxH * 0.24);
      const oldW = ctx.measureText(oldText).width;
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x + w / 2 - oldW / 2, pBoxY + pBoxH * 0.24);
      ctx.lineTo(x + w / 2 + oldW / 2, pBoxY + pBoxH * 0.24);
      ctx.stroke();
    }

    const pFont = 44;
    if (/[\u0600-\u06FF]/.test(price)) {
      ctx.font = `900 ${Math.round(pFont * 0.74)}px Cairo, Tajawal, sans-serif`;
      ctx.fillStyle = theme.priceColor;
      ctx.direction = 'rtl';
      ctx.textAlign = 'center';
      ctx.fillText(price, x + w / 2, pCenterY, w - 52);
    } else {
      ctx.font = `900 ${pFont}px Inter, Cairo, sans-serif`;
      const numW = ctx.measureText(price).width;
      const sarSize = Math.round(pFont * 0.62);
      const totalW = numW + 10 + sarSize;
      const startLeft = x + w / 2 - totalW / 2;

      ctx.fillStyle = theme.priceColor;
      ctx.textAlign = 'left';
      ctx.fillText(price, startLeft, pCenterY);
      drawSaudiRiyalOnCanvas(ctx, startLeft + numW + 10, pCenterY - sarSize / 2, sarSize, theme.priceColor);
    }
  }

  if (barcode) {
    ctx.font = '600 13px Inter, monospace';
    ctx.fillStyle = '#94a3b8';
    ctx.textAlign = 'center';
    ctx.fillText(barcode, x + w / 2, y + h - 12);
  }

  ctx.restore();
}

export interface BookletSectionPage {
  categoryTitle: string;
  items: ProductItem[];
}

export function buildBookletSectionPages(
  products: ProductItem[],
  options: { groupByCategory: boolean; cardsPerPage: 6 | 8; mappings?: FieldMapping[] }
): BookletSectionPage[] {
  const { groupByCategory, cardsPerPage, mappings } = options;
  if (products.length === 0) return [];

  if (!groupByCategory) {
    const pages: BookletSectionPage[] = [];
    for (let i = 0; i < products.length; i += cardsPerPage) {
      pages.push({
        categoryTitle: 'العروض المختارة',
        items: products.slice(i, i + cardsPerPage),
      });
    }
    return pages;
  }

  const byCat = new Map<string, ProductItem[]>();
  for (const item of products) {
    const rawCat =
      readField(item, 'category', mappings) ||
      String(item.category || item['القسم'] || '').trim() ||
      'عروض متنوعة';
    const arr = byCat.get(rawCat) || [];
    arr.push(item);
    byCat.set(rawCat, arr);
  }

  const pages: BookletSectionPage[] = [];
  for (const [cat, list] of byCat.entries()) {
    for (let i = 0; i < list.length; i += cardsPerPage) {
      pages.push({
        categoryTitle: cat,
        items: list.slice(i, i + cardsPerPage),
      });
    }
  }
  return pages;
}

export async function renderBookletCoverCanvas(
  options: BookletPdfOptions,
  logoImg: HTMLImageElement | null,
  productImagesById?: Map<string, HTMLImageElement | null>
): Promise<HTMLCanvasElement> {
  const theme = resolveTheme(options.themeId, options.storeProfile);
  const canvas = document.createElement('canvas');
  canvas.width = A4_PX_W;
  canvas.height = A4_PX_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  // Rich Gradient Cover
  const grad = ctx.createLinearGradient(0, 0, A4_PX_W, A4_PX_H);
  grad.addColorStop(0, theme.headerGradient[0]);
  grad.addColorStop(0.55, theme.headerGradient[1]);
  grad.addColorStop(1, theme.headerGradient[0]);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, A4_PX_W, A4_PX_H);

  // Subtle decorative circles
  ctx.save();
  ctx.globalAlpha = 0.08;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(140, 180, 260, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(A4_PX_W - 120, 620, 220, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Accent bar
  ctx.fillStyle = theme.accent;
  ctx.fillRect(0, 0, A4_PX_W, 18);

  const storeName = options.storeProfile.storeName?.trim() || 'أسواقنا';
  let cursorY = 120;

  if (logoImg) {
    const logoBox = 180;
    ctx.save();
    ctx.fillStyle = '#ffffff';
    ctx.shadowColor = 'rgba(0,0,0,0.22)';
    ctx.shadowBlur = 28;
    drawRoundedRect(ctx, A4_PX_W / 2 - logoBox / 2, cursorY, logoBox, logoBox, 36);
    ctx.fill();
    ctx.restore();
    ctx.drawImage(logoImg, A4_PX_W / 2 - logoBox / 2 + 16, cursorY + 16, logoBox - 32, logoBox - 32);
    cursorY += logoBox + 44;
  } else {
    cursorY += 40;
  }

  ctx.save();
  ctx.direction = 'rtl';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Store Name
  ctx.font = 'bold 42px Cairo, sans-serif';
  ctx.fillStyle = theme.subHeaderText;
  ctx.fillText(storeName, A4_PX_W / 2, cursorY);
  cursorY += 86;

  // Main Headline
  ctx.font = '900 72px Cairo, Tajawal, sans-serif';
  ctx.fillStyle = theme.headerText;
  const hLines = wrapLines(ctx, options.headline.trim() || 'مجلة العروض الأسبوعية الكبرى', A4_PX_W - 160, 2);
  hLines.forEach((line, i) => {
    ctx.fillText(line, A4_PX_W / 2, cursorY + i * 88);
  });
  cursorY += hLines.length * 88 + 26;

  // Subtitle / Validity Pill
  const subText =
    options.subtitle.trim() || options.storeProfile.promoText?.trim() || 'العروض سارية حتى نفاد الكمية';
  ctx.font = 'bold 30px Tajawal, sans-serif';
  const pillW = Math.min(A4_PX_W - 180, ctx.measureText(subText).width + 80);
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  drawRoundedRect(ctx, A4_PX_W / 2 - pillW / 2, cursorY, pillW, 60, 30);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.fillText(subText, A4_PX_W / 2, cursorY + 30);
  cursorY += 96;

  // Stats Ribbon
  const maxPct = options.products.reduce(
    (max, item) => Math.max(max, getDiscountPercent(item, options.mappings)),
    0
  );
  const statsText =
    maxPct > 0
      ? `أكثر من ${options.products.length} عرض قوي • خصومات تصل إلى ${maxPct}%`
      : `تشكيلة مميزة تضم ${options.products.length} عرض وتوفير حقيقي`;
  ctx.font = 'bold 28px Cairo, sans-serif';
  ctx.fillStyle = theme.accent;
  ctx.fillText(statsText, A4_PX_W / 2, cursorY);
  cursorY += 64;

  // Top 4 Hero Deals Panel on Lower Half of Cover
  const heroItems = [...options.products]
    .sort((a, b) => getDiscountPercent(b, options.mappings) - getDiscountPercent(a, options.mappings))
    .slice(0, 4);

  if (heroItems.length > 0) {
    const panelX = 56;
    const panelW = A4_PX_W - 112;
    const footerH = 84;
    const panelH = A4_PX_H - cursorY - footerH - 28;

    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    drawRoundedRect(ctx, panelX, cursorY, panelW, panelH, 30);
    ctx.fill();

    ctx.font = '900 30px Cairo, sans-serif';
    ctx.fillStyle = theme.priceColor;
    ctx.fillText('⭐ أبرز عروض الغلاف ⭐', A4_PX_W / 2, cursorY + 38);

    const gridTop = cursorY + 74;
    const gap = 24;
    const cols = heroItems.length === 1 ? 1 : 2;
    const rows = heroItems.length <= 2 ? 1 : 2;
    const cardW = (panelW - 48 - gap * (cols - 1)) / cols;
    const cardH = (panelH - 96 - gap * (rows - 1)) / rows;

    for (let i = 0; i < heroItems.length; i++) {
      const r = Math.floor(i / cols);
      const c = cols - 1 - (i % cols);
      const cx = panelX + 24 + c * (cardW + gap);
      const cy = gridTop + r * (cardH + gap);
      const heroImg = productImagesById?.get(heroItems[i].id) || null;
      drawProductCard(ctx, heroItems[i], cx, cy, cardW, cardH, theme, options.mappings, heroImg);
    }
  }

  // Cover Footer
  ctx.fillStyle = 'rgba(0,0,0,0.28)';
  ctx.fillRect(0, A4_PX_H - 84, A4_PX_W, 84);
  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 24px Tajawal, sans-serif';
  const taxNote = options.storeProfile.taxNote?.trim() || 'الأسعار شاملة ضريبة القيمة المضافة';
  ctx.fillText(`${storeName} • ${taxNote} • صفحة الغلاف`, A4_PX_W / 2, A4_PX_H - 42);
  ctx.restore();

  return canvas;
}

export async function renderBookletSectionCanvas(
  section: BookletSectionPage,
  pageNumber: number,
  totalPages: number,
  options: BookletPdfOptions,
  logoImg: HTMLImageElement | null,
  productImagesById?: Map<string, HTMLImageElement | null>
): Promise<HTMLCanvasElement> {
  const theme = resolveTheme(options.themeId, options.storeProfile);
  const canvas = document.createElement('canvas');
  canvas.width = A4_PX_W;
  canvas.height = A4_PX_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  // Soft background
  const bg = ctx.createLinearGradient(0, 0, A4_PX_W, A4_PX_H);
  bg.addColorStop(0, theme.bgGradient[0]);
  bg.addColorStop(1, theme.bgGradient[1]);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, A4_PX_W, A4_PX_H);

  // Header Banner
  const headerH = 156;
  const hGrad = ctx.createLinearGradient(0, 0, A4_PX_W, headerH);
  hGrad.addColorStop(0, theme.headerGradient[0]);
  hGrad.addColorStop(1, theme.headerGradient[1]);
  ctx.fillStyle = hGrad;
  ctx.fillRect(0, 0, A4_PX_W, headerH);
  ctx.fillStyle = theme.accent;
  ctx.fillRect(0, headerH - 8, A4_PX_W, 8);

  const storeName = options.storeProfile.storeName?.trim() || 'أسواقنا';

  if (logoImg) {
    const lSize = 96;
    ctx.fillStyle = '#ffffff';
    drawRoundedRect(ctx, A4_PX_W - 44 - lSize, 26, lSize, lSize, 18);
    ctx.fill();
    ctx.drawImage(logoImg, A4_PX_W - 44 - lSize + 8, 34, lSize - 16, lSize - 16);
  }

  ctx.save();
  ctx.direction = 'rtl';
  ctx.textBaseline = 'middle';

  // Store & Headline on Right
  ctx.textAlign = 'right';
  const titleRight = logoImg ? A4_PX_W - 160 : A4_PX_W - 44;
  ctx.font = 'bold 24px Tajawal, sans-serif';
  ctx.fillStyle = theme.subHeaderText;
  ctx.fillText(storeName, titleRight, 48);

  ctx.font = '900 38px Cairo, sans-serif';
  ctx.fillStyle = theme.headerText;
  ctx.fillText(section.categoryTitle, titleRight, 98);

  // Booklet Headline Pill on Left
  ctx.textAlign = 'left';
  ctx.font = 'bold 22px Cairo, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(options.headline.trim() || 'مجلة العروض الأسبوعية', 44, 72);
  ctx.restore();

  // Cards Grid (2 columns × 3 or 4 rows)
  const cols = 2;
  const rows = options.cardsPerPage === 8 ? 4 : 3;
  const padX = 44;
  const gap = 24;
  const footerH = 74;
  const gridTop = headerH + 28;
  const gridH = A4_PX_H - gridTop - footerH - 28;
  const gridW = A4_PX_W - padX * 2;
  const cardW = (gridW - gap * (cols - 1)) / cols;
  const cardH = (gridH - gap * (rows - 1)) / rows;

  for (let i = 0; i < section.items.length; i++) {
    const r = Math.floor(i / cols);
    const c = cols - 1 - (i % cols);
    const cx = padX + c * (cardW + gap);
    const cy = gridTop + r * (cardH + gap);
    const prodImg = productImagesById?.get(section.items[i].id) || null;
    drawProductCard(ctx, section.items[i], cx, cy, cardW, cardH, theme, options.mappings, prodImg);
  }

  // Footer Bar
  ctx.save();
  ctx.fillStyle = theme.headerGradient[0];
  ctx.fillRect(0, A4_PX_H - footerH, A4_PX_W, footerH);
  ctx.direction = 'rtl';
  ctx.textBaseline = 'middle';
  ctx.font = 'bold 22px Tajawal, sans-serif';
  ctx.fillStyle = '#ffffff';

  const taxNote = options.storeProfile.taxNote?.trim() || 'الأسعار شاملة ضريبة القيمة المضافة';
  ctx.textAlign = 'right';
  ctx.fillText(`${storeName} • ${taxNote}`, A4_PX_W - 44, A4_PX_H - footerH / 2);

  ctx.textAlign = 'left';
  ctx.fillText(`صفحة ${pageNumber} من ${totalPages}`, 44, A4_PX_H - footerH / 2);
  ctx.restore();

  return canvas;
}

export async function exportBookletPdf(options: BookletPdfOptions): Promise<{
  blob: Blob;
  totalPages: number;
}> {
  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }

  const logoImg = options.storeProfile.logoDataUrl
    ? await loadImg(options.storeProfile.logoDataUrl)
    : null;

  const productImagesById = new Map<string, HTMLImageElement | null>();
  await Promise.all(
    options.products.map(async (item) => {
      const src = item.product_image || item.imageUrl || item['صورة المنتج'] || '';
      if (src) {
        productImagesById.set(item.id, await loadImg(String(src)));
      }
    })
  );

  const sections = buildBookletSectionPages(options.products, {
    groupByCategory: options.groupByCategory,
    cardsPerPage: options.cardsPerPage,
    mappings: options.mappings,
  });

  const isHalfA4 = options.pageSize === 'a5';
  const pageW = isHalfA4 ? 148 : 210;
  const pageH = isHalfA4 ? 210 : 297;
  const totalPages = (options.includeCover ? 1 : 0) + Math.max(1, sections.length);
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: isHalfA4 ? [148, 210] : 'a4',
    compress: true,
  });

  let pageCounter = 0;

  if (options.includeCover) {
    const coverCanvas = await renderBookletCoverCanvas(options, logoImg, productImagesById);
    doc.addImage(coverCanvas.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, pageW, pageH, undefined, 'FAST');
    pageCounter++;
    options.onProgress?.(pageCounter, totalPages);
  }

  const safeSections =
    sections.length > 0
      ? sections
      : [{ categoryTitle: 'العروض المختارة', items: options.products }];

  for (let i = 0; i < safeSections.length; i++) {
    if (pageCounter > 0) {
      doc.addPage(isHalfA4 ? [148, 210] : 'a4', 'portrait');
    }
    pageCounter++;
    const secCanvas = await renderBookletSectionCanvas(
      safeSections[i],
      pageCounter,
      totalPages,
      options,
      logoImg,
      productImagesById
    );
    doc.addImage(secCanvas.toDataURL('image/jpeg', 0.9), 'JPEG', 0, 0, pageW, pageH, undefined, 'FAST');
    options.onProgress?.(pageCounter, totalPages);
  }

  return {
    blob: doc.output('blob'),
    totalPages,
  };
}
