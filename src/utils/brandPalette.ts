import { BrandColors, TagElement, TagTemplate } from '../types';

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

export function hexToRgb(hex: string): Rgb {
  const clean = (hex || '').replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return { r: 30, g: 41, b: 59 };
  return { r: (num >> 16) & 255, g: (num >> 8) & 255, b: num & 255 };
}

export function rgbToHex({ r, g, b }: Rgb): string {
  const toHex = (n: number) => clampByte(n).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function getRelativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  const channel = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

export function mixHex(hexA: string, hexB: string, ratioB = 0.5): string {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const t = Math.max(0, Math.min(1, ratioB));
  return rgbToHex({
    r: a.r * (1 - t) + b.r * t,
    g: a.g * (1 - t) + b.g * t,
    b: a.b * (1 - t) + b.b * t,
  });
}

export function contrastTextColor(bgHex: string): string {
  return getRelativeLuminance(bgHex) > 0.36 ? '#0f172a' : '#ffffff';
}

export function ensureReadableOnWhite(hex: string): string {
  if (getRelativeLuminance(hex) <= 0.34) return hex;
  // Darken vivid/light brand colors slightly so prices and text print crisply on white paper
  return mixHex(hex, '#0f172a', 0.42);
}

function colorDistance(a: Rgb, b: Rgb): number {
  return Math.sqrt(
    Math.pow(a.r - b.r, 2) + Math.pow(a.g - b.g, 2) + Math.pow(a.b - b.b, 2)
  );
}

function saturationScore({ r, g, b }: Rgb): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  return max === 0 ? 0 : (max - min) / max;
}

/**
 * Extracts dominant brand palette (primary, secondary, accent, swatches) from a logo Data URL.
 */
export async function extractBrandPaletteFromImage(imageDataUrl: string): Promise<BrandColors> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.crossOrigin = 'anonymous';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('تعذر تحميل صورة الشعار'));
    el.src = imageDataUrl;
  });

  const canvas = document.createElement('canvas');
  const size = 96;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { primary: '#1e293b', secondary: '#d97706', accent: '#f59e0b', swatches: ['#1e293b', '#d97706'] };
  }

  ctx.clearRect(0, 0, size, size);
  ctx.drawImage(img, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size).data;

  interface Bucket {
    count: number;
    sumR: number;
    sumG: number;
    sumB: number;
    score: number;
  }

  const step = 24;
  const buckets = new Map<string, Bucket>();

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a < 130) continue;

    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];

    // Skip near-white backgrounds
    if (r > 236 && g > 236 && b > 236) continue;

    const qr = Math.round(r / step) * step;
    const qg = Math.round(g / step) * step;
    const qb = Math.round(b / step) * step;
    const key = `${qr},${qg},${qb}`;

    const sat = saturationScore({ r, g, b });
    const isNearBlack = r < 24 && g < 24 && b < 24;
    const weight = isNearBlack ? 0.35 : 1 + sat * 2.4;

    const bucket = buckets.get(key) || { count: 0, sumR: 0, sumG: 0, sumB: 0, score: 0 };
    bucket.count += 1;
    bucket.sumR += r;
    bucket.sumG += g;
    bucket.sumB += b;
    bucket.score += weight;
    buckets.set(key, bucket);
  }

  const ranked = Array.from(buckets.values())
    .map((b) => {
      const rgb: Rgb = {
        r: Math.round(b.sumR / b.count),
        g: Math.round(b.sumG / b.count),
        b: Math.round(b.sumB / b.count),
      };
      return { rgb, hex: rgbToHex(rgb), score: b.score };
    })
    .sort((a, b) => b.score - a.score);

  if (ranked.length === 0) {
    return {
      primary: '#1e293b',
      secondary: '#d97706',
      accent: '#f59e0b',
      swatches: ['#1e293b', '#d97706', '#059669'],
    };
  }

  const chosen: Array<{ rgb: Rgb; hex: string }> = [ranked[0]];
  for (const cand of ranked.slice(1)) {
    if (chosen.every((c) => colorDistance(c.rgb, cand.rgb) >= 58)) {
      chosen.push(cand);
      if (chosen.length >= 5) break;
    }
  }

  const primary = chosen[0].hex;
  const secondary =
    chosen[1]?.hex ||
    (getRelativeLuminance(primary) > 0.35
      ? mixHex(primary, '#0f172a', 0.45)
      : mixHex(primary, '#f59e0b', 0.55));
  const accent =
    chosen[2]?.hex ||
    (getRelativeLuminance(secondary) > 0.25 ? secondary : mixHex(primary, '#ffffff', 0.35));

  return {
    primary,
    secondary,
    accent,
    swatches: chosen.map((c) => c.hex),
  };
}

function isRectInside(inner: TagElement, outer: TagElement): boolean {
  const cx = inner.left + inner.width / 2;
  const cy = inner.top + inner.height / 2;
  return (
    cx >= outer.left - 1 &&
    cx <= outer.left + outer.width + 1 &&
    cy >= outer.top - 1 &&
    cy <= outer.top + outer.height + 1
  );
}

/**
 * Applies extracted store brand colors cleanly to a template while maintaining high print readability.
 */
export function applyBrandPaletteToTemplate(
  template: TagTemplate,
  palette: BrandColors
): TagTemplate {
  const primary = palette.primary || '#1e293b';
  const secondary = palette.secondary || '#d97706';
  const accent = palette.accent || secondary;
  const readablePriceColor = ensureReadableOnWhite(primary);
  const softFill = mixHex(secondary, '#ffffff', 0.89);

  // Identify colored banner/box shapes so we can recolor overlapping text for contrast
  const recoloredBanners: Array<{ rect: TagElement; newBg: string }> = [];

  const nextElements = template.elements.map((el) => {
    if (el.id === 'el_template_bg' || el.type === 'barcode' || el.type === 'qrcode' || el.type === 'image') {
      return el;
    }

    if (el.type === 'shape') {
      const fill = (el.fillColor || '').toLowerCase();
      const isTransparent = !fill || fill === 'transparent';
      const isVeryLightBg =
        !isTransparent &&
        fill !== '#ffffff' &&
        getRelativeLuminance(fill) > 0.78;

      if (fill === '#ffffff') {
        return el;
      }

      // Soft tinted price box -> switch fill & border to subtle secondary tint
      if (isVeryLightBg) {
        const updated: TagElement = {
          ...el,
          fillColor: softFill,
          borderColor: el.borderColor ? secondary : el.borderColor,
        };
        recoloredBanners.push({ rect: updated, newBg: softFill });
        return updated;
      }

      // Solid banner / header / accent bar
      if (!isTransparent) {
        const isSmallAccent = el.height <= 3 || el.width <= 3;
        const nextBg = isSmallAccent ? secondary : primary;
        const updated: TagElement = {
          ...el,
          fillColor: nextBg,
          borderColor: el.borderColor ? secondary : el.borderColor,
        };
        recoloredBanners.push({ rect: updated, newBg: nextBg });
        return updated;
      }

      // Outline-only shape
      if (el.borderColor) {
        return { ...el, borderColor: primary };
      }
      return el;
    }

    if (el.type === 'line') {
      return {
        ...el,
        fillColor: secondary,
        borderColor: secondary,
      };
    }

    if (el.type === 'badge') {
      return {
        ...el,
        badgeBgColor: secondary,
        badgeTextColor: contrastTextColor(secondary),
        fillColor: secondary,
        textColor: contrastTextColor(secondary),
      };
    }

    if (el.type === 'price' || el.fieldName === 'price') {
      return {
        ...el,
        textColor: readablePriceColor,
      };
    }

    return el;
  });

  // Second pass: ensure text sitting inside any recolored banner remains legible
  const contrastFixedElements = nextElements.map((el) => {
    if (el.type !== 'text') return el;
    const host = recoloredBanners.find(
      (b) => b.rect.zIndex <= el.zIndex && isRectInside(el, b.rect)
    );
    if (!host) return el;

    const isDarkHost = getRelativeLuminance(host.newBg) <= 0.36;
    const desiredColor =
      isDarkHost && (el.id.includes('store_name') || el.name.includes('المتجر'))
        ? getRelativeLuminance(accent) > 0.42
          ? accent
          : '#fef08a'
        : contrastTextColor(host.newBg);

    return {
      ...el,
      textColor: desiredColor,
    };
  });

  return {
    ...template,
    borderColor: template.borderWidth ? primary : template.borderColor,
    elements: contrastFixedElements,
  };
}
