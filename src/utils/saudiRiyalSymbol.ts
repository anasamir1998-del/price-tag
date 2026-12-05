export const SAUDI_RIYAL_CHAR = '\u20C0'; // Unicode U+20C0 Saudi Riyal Sign (⃀)

export const SAR_VIEWBOX = '0 0 1124.14 1256.39';
export const SAR_VB_WIDTH = 1124.14;
export const SAR_VB_HEIGHT = 1256.39;
export const SAR_ASPECT_RATIO = SAR_VB_WIDTH / SAR_VB_HEIGHT;

export const SAR_SVG_PATHS: readonly string[] = [
  'M699.62,1113.02h0c-20.06,44.48-33.32,92.75-38.4,143.37l424.51-90.24c20.06-44.47,33.31-92.75,38.4-143.37l-424.51,90.24Z',
  'M1085.73,895.8c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.33v-135.2l292.27-62.11c20.06-44.47,33.32-92.75,38.4-143.37l-330.68,70.27V66.13c-50.67,28.45-95.67,66.32-132.25,110.99v403.35l-132.25,28.11V0c-50.67,28.44-95.67,66.32-132.25,110.99v525.69l-295.91,62.88c-20.06,44.47-33.33,92.75-38.42,143.37l334.33-71.05v170.26l-358.3,76.14c-20.06,44.47-33.32,92.75-38.4,143.37l375.04-79.7c30.53-6.35,56.77-24.4,73.83-49.24l68.78-101.97v-.02c7.14-10.55,11.3-23.27,11.3-36.97v-149.98l132.25-28.11v270.4l424.53-90.28Z',
];

const CURRENCY_TOKEN_REGEX = /(\u20C0|ر\.س\.?)/g;
const EXACT_CURRENCY_TOKEN_REGEX = /^(?:\u20C0|ر\.س\.?)$/;

export function containsSaudiRiyalToken(text: string): boolean {
  if (!text) return false;
  return /\u20C0|ر\.س\.?/.test(text);
}

export function isStandaloneSaudiRiyal(text: string): boolean {
  return EXACT_CURRENCY_TOKEN_REGEX.test(String(text || '').trim());
}

export interface SaudiRiyalSegment {
  type: 'text' | 'sar';
  value: string;
}

export function splitSaudiRiyalTokens(text: string): SaudiRiyalSegment[] {
  if (!text) return [];
  const parts = String(text).split(CURRENCY_TOKEN_REGEX);
  const result: SaudiRiyalSegment[] = [];
  for (const part of parts) {
    if (!part) continue;
    if (EXACT_CURRENCY_TOKEN_REGEX.test(part)) {
      result.push({ type: 'sar', value: SAUDI_RIYAL_CHAR });
    } else {
      result.push({ type: 'text', value: part });
    }
  }
  return result;
}

let cachedPaths: Path2D[] | null = null;

function getSarPath2Ds(): Path2D[] | null {
  if (typeof Path2D === 'undefined') return null;
  if (!cachedPaths) {
    cachedPaths = SAR_SVG_PATHS.map((d) => new Path2D(d));
  }
  return cachedPaths;
}

/**
 * Draws the official SAMA Saudi Riyal symbol at (x, centerY) with height heightPx and returns rendered width.
 */
export function drawSaudiRiyalOnCanvas(
  ctx: CanvasRenderingContext2D,
  x: number,
  centerY: number,
  heightPx: number,
  color: string
): number {
  const safeH = Math.max(1, heightPx);
  const widthPx = safeH * SAR_ASPECT_RATIO;
  const paths = getSarPath2Ds();
  if (!paths) return widthPx;

  const scale = safeH / SAR_VB_HEIGHT;
  const topY = centerY - safeH / 2;

  ctx.save();
  ctx.translate(x, topY);
  ctx.scale(scale, scale);
  ctx.fillStyle = color || '#0f172a';
  for (const p of paths) {
    ctx.fill(p);
  }
  ctx.restore();

  return widthPx;
}

function escapeAttr(val: string): string {
  return String(val)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Generates an inline SVG <g> containing the official SAMA Saudi Riyal symbol centered vertically at centerY.
 */
export function getSaudiRiyalSvgGroup(
  x: number,
  centerY: number,
  heightPx: number,
  color: string
): string {
  const safeH = Math.max(1, heightPx);
  const scale = safeH / SAR_VB_HEIGHT;
  const topY = centerY - safeH / 2;
  const safeColor = escapeAttr(color || '#0f172a');
  const pathsMarkup = SAR_SVG_PATHS.map((d) => `<path d="${d}" />`).join('');
  return `<g transform="translate(${x.toFixed(2)} ${topY.toFixed(2)}) scale(${scale.toFixed(5)})" fill="${safeColor}">${pathsMarkup}</g>`;
}
