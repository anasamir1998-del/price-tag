import { TagTemplate, TagElement, ProductItem, FieldMapping, StoreProfile } from '../types';
import { SUPERMARKET_LOGO } from '../data/supermarketLogo';

const LOGO_PLACEHOLDER = '__SUPERMARKET_LOGO__';
const IDB_NAME = 'PriceTagProDB';
const IDB_STORE = 'kv_store';
const IDB_VERSION = 1;

/**
 * Replace heavy built-in base64 logo with a tiny token before saving to storage
 */
export function compactTemplate(template: TagTemplate): TagTemplate {
  if (!template) return template;
  return {
    ...template,
    backgroundImage:
      template.backgroundImage === SUPERMARKET_LOGO
        ? LOGO_PLACEHOLDER
        : template.backgroundImage,
    elements: Array.isArray(template.elements)
      ? template.elements.map((el) =>
          el.imageUrl === SUPERMARKET_LOGO
            ? { ...el, imageUrl: LOGO_PLACEHOLDER }
            : el
        )
      : [],
  };
}

/**
 * Restore built-in base64 logo from token when loading from storage
 */
export function hydrateTemplate(template: TagTemplate): TagTemplate {
  if (!template) return template;
  return {
    ...template,
    backgroundImage:
      template.backgroundImage === LOGO_PLACEHOLDER
        ? SUPERMARKET_LOGO
        : template.backgroundImage,
    elements: Array.isArray(template.elements)
      ? template.elements.map((el) =>
          el.imageUrl === LOGO_PLACEHOLDER
            ? { ...el, imageUrl: LOGO_PLACEHOLDER === '__SUPERMARKET_LOGO__' ? SUPERMARKET_LOGO : el.imageUrl }
            : el
        )
      : [],
  };
}

/**
 * Compact existing localStorage keys in-place to free up megabytes of space
 */
export function compactExistingLocalStorage(): void {
  try {
    const rawTpl = localStorage.getItem('pricetag_template');
    if (rawTpl && rawTpl.includes(SUPERMARKET_LOGO.slice(0, 64))) {
      const parsed = JSON.parse(rawTpl);
      localStorage.setItem('pricetag_template', JSON.stringify(compactTemplate(parsed)));
    }
  } catch (e) {}

  try {
    const rawSaved = localStorage.getItem('pricetag_saved_custom_templates');
    if (rawSaved && rawSaved.includes(SUPERMARKET_LOGO.slice(0, 64))) {
      const parsed = JSON.parse(rawSaved);
      if (Array.isArray(parsed)) {
        localStorage.setItem(
          'pricetag_saved_custom_templates',
          JSON.stringify(parsed.map(compactTemplate))
        );
      }
    }
  } catch (e) {}
}

// Run compaction immediately on module load
compactExistingLocalStorage();

/**
 * Open IndexedDB for unlimited fallback storage
 */
function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB not supported'));
      return;
    }
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const idbWriteQueues = new Map<string, Promise<void>>();

export function idbSet<T>(key: string, val: T): Promise<void> {
  const prev = idbWriteQueues.get(key) || Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      try {
        const db = await openDB();
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put(val, key);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });
      } catch (e) {
        // Ignore IDB errors silently
      }
    });
  idbWriteQueues.set(key, next);
  return next;
}

export async function idbGet<T>(key: string): Promise<T | undefined> {
  try {
    const db = await openDB();
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(req.result as T | undefined);
      req.onerror = () => reject(req.error);
    });
  } catch (e) {
    return undefined;
  }
}

/**
 * Safely write a string to localStorage without ever throwing QuotaExceededError
 */
export function safeSetItem(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    // Step 1: Compact existing template keys that might contain duplicate base64 logos
    compactExistingLocalStorage();
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (err2) {
      console.warn(`[Storage] Quota exceeded for key "${key}". Data is stored in IndexedDB.`);
      return false;
    }
  }
}

export function safeGetItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch (e) {
    return null;
  }
}

/**
 * Save & Load Helpers for Template, Products, Mappings, and Custom Templates
 */
export function loadTemplateFromStorage(fallback: TagTemplate): TagTemplate {
  const saved = safeGetItem('pricetag_template');
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (parsed && parsed.widthMm && parsed.heightMm && Array.isArray(parsed.elements)) {
        return hydrateTemplate(parsed);
      }
    } catch (e) {}
  }
  return fallback;
}

export function saveTemplateToStorage(template: TagTemplate): void {
  const compacted = compactTemplate(template);
  idbSet('pricetag_template', compacted);
  safeSetItem('pricetag_template', JSON.stringify(compacted));
}

export interface ProductsStorageMeta {
  count: number;
  truncated: boolean;
}

const PRODUCTS_META_KEY = 'pricetag_products_meta';

/**
 * Guarantee every ProductItem has a strictly unique non-empty `id` so React list keys,
 * queue maps, edits, and single-item deletions never collide or affect other items.
 */
export function ensureUniqueProductIds(items: ProductItem[]): {
  items: ProductItem[];
  changed: boolean;
} {
  if (!Array.isArray(items) || items.length === 0) {
    return { items: [], changed: false };
  }
  const seen = new Set<string>();
  let changed = false;
  let seq = 1;

  const fixed = items.map((item, idx) => {
    const rawId = typeof item.id === 'string' ? item.id.trim() : '';
    if (rawId && !seen.has(rawId)) {
      seen.add(rawId);
      return item;
    }
    changed = true;
    let candidate = rawId ? `${rawId}_u${seq}` : `item_u${idx + 1}`;
    while (seen.has(candidate)) {
      seq++;
      candidate = rawId ? `${rawId}_u${seq}` : `item_u${idx + 1}_${seq}`;
    }
    seen.add(candidate);
    return { ...item, id: candidate };
  });

  return { items: changed ? fixed : items, changed };
}

export function loadProductsMeta(): ProductsStorageMeta | null {
  try {
    const raw = safeGetItem(PRODUCTS_META_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.count === 'number') {
      return { count: parsed.count, truncated: Boolean(parsed.truncated) };
    }
  } catch (e) {}
  return null;
}

export function loadProductsFromStorage(fallback: ProductItem[]): ProductItem[] {
  const saved = safeGetItem('pricetag_products');
  if (saved !== null) {
    try {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) {
        return ensureUniqueProductIds(parsed).items;
      }
    } catch (e) {}
  }
  return ensureUniqueProductIds(fallback).items;
}

export function saveProductsToStorage(products: ProductItem[]): void {
  // Always persist full list sequentially in IndexedDB (supports 50,000+ products cleanly)
  idbSet('pricetag_products', products);

  const saveMeta = (truncated: boolean) => {
    safeSetItem(
      PRODUCTS_META_KEY,
      JSON.stringify({ count: products.length, truncated } as ProductsStorageMeta)
    );
  };

  // Avoid triggering 5MB localStorage QuotaExceededError for large catalogs (store fast boot slice + full IDB)
  if (products.length > 800) {
    safeSetItem('pricetag_products', JSON.stringify(products.slice(0, 250)));
    saveMeta(true);
    return;
  }

  const json = JSON.stringify(products);
  if (json.length > 2_500_000) {
    safeSetItem('pricetag_products', JSON.stringify(products.slice(0, 250)));
    saveMeta(true);
    return;
  }

  const ok = safeSetItem('pricetag_products', json);
  if (!ok && products.length > 250) {
    safeSetItem('pricetag_products', JSON.stringify(products.slice(0, 250)));
    saveMeta(true);
  } else {
    saveMeta(!ok);
  }
}

const OLD_PRICE_COL_KEYWORDS = ['سابق', 'قبل', 'قديم', 'old', 'before', 'was', 'prev', 'original'];

function hasOldPriceColKeyword(col: string): boolean {
  const normalized = String(col || '').trim().toLowerCase();
  return OLD_PRICE_COL_KEYWORDS.some((kw) => normalized.includes(kw));
}

export function sanitizeMappings(mappings: FieldMapping[]): FieldMapping[] {
  if (!Array.isArray(mappings)) return [];
  const filtered = mappings.filter((m) => {
    if (!m || !m.templateField || !m.fileColumn) return false;
    if (m.templateField === 'old_price' && !hasOldPriceColKeyword(m.fileColumn)) {
      return false;
    }
    if (m.templateField === 'price' && hasOldPriceColKeyword(m.fileColumn)) {
      return false;
    }
    return true;
  });

  const priceCol = filtered.find((m) => m.templateField === 'price')?.fileColumn;
  if (!priceCol) return filtered;

  return filtered.filter(
    (m) => !(m.templateField === 'old_price' && m.fileColumn === priceCol)
  );
}

export function loadMappingsFromStorage(fallback: FieldMapping[]): FieldMapping[] {
  const saved = safeGetItem('pricetag_mappings');
  if (saved) {
    try {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed)) return sanitizeMappings(parsed);
    } catch (e) {}
  }
  return sanitizeMappings(fallback);
}

export function saveMappingsToStorage(mappings: FieldMapping[]): void {
  const sanitized = sanitizeMappings(mappings);
  safeSetItem('pricetag_mappings', JSON.stringify(sanitized));
  idbSet('pricetag_mappings', sanitized);
}

export function loadCustomTemplatesFromStorage(): TagTemplate[] {
  const raw = safeGetItem('pricetag_saved_custom_templates');
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map(hydrateTemplate);
      }
    } catch (e) {}
  }
  return [];
}

export function saveCustomTemplatesToStorage(templates: TagTemplate[]): void {
  const compacted = templates.map(compactTemplate);
  idbSet('pricetag_saved_custom_templates', compacted);
  safeSetItem('pricetag_saved_custom_templates', JSON.stringify(compacted));
}

export const DEFAULT_STORE_PROFILE: StoreProfile = {
  storeName: 'متجري',
  taxNote: 'شامل ضريبة القيمة المضافة 15%',
  promoText: 'يسري العرض حتى نفاذ الكمية',
  autoApplyOnTemplateUpload: true,
};

let cachedStoreProfile: StoreProfile | null = null;

export function loadStoreProfileFromStorage(): StoreProfile {
  const raw = safeGetItem('pricetag_store_profile');
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const resolved: StoreProfile = {
          ...DEFAULT_STORE_PROFILE,
          ...parsed,
          logoDataUrl:
            parsed.logoDataUrl === LOGO_PLACEHOLDER ? SUPERMARKET_LOGO : parsed.logoDataUrl,
        };
        cachedStoreProfile = resolved;
        return resolved;
      }
    } catch (e) {}
  }
  const fallback: StoreProfile = { ...DEFAULT_STORE_PROFILE };
  cachedStoreProfile = fallback;
  return fallback;
}

export function getCachedStoreProfile(): StoreProfile {
  if (cachedStoreProfile) return cachedStoreProfile;
  return loadStoreProfileFromStorage();
}

export function saveStoreProfileToStorage(profile: StoreProfile): void {
  cachedStoreProfile = { ...DEFAULT_STORE_PROFILE, ...profile };
  const compacted: StoreProfile = {
    ...profile,
    logoDataUrl: profile.logoDataUrl === SUPERMARKET_LOGO ? LOGO_PLACEHOLDER : profile.logoDataUrl,
  };
  idbSet('pricetag_store_profile', compacted);
  safeSetItem('pricetag_store_profile', JSON.stringify(compacted));
}

const SIZE_TEMPLATE_MAP_KEY = 'pricetag_last_template_by_size';

function getSizeKey(widthMm: number, heightMm: number): string {
  return `${Math.round(widthMm)}x${Math.round(heightMm)}`;
}

export function rememberTemplateForSize(template: TagTemplate): void {
  if (!template?.id || !template.widthMm || !template.heightMm) return;
  try {
    const raw = safeGetItem(SIZE_TEMPLATE_MAP_KEY);
    const map: Record<string, string> = raw ? JSON.parse(raw) : {};
    map[getSizeKey(template.widthMm, template.heightMm)] = template.id;
    safeSetItem(SIZE_TEMPLATE_MAP_KEY, JSON.stringify(map));
  } catch (e) {}
}

export function getRememberedTemplateForSize(
  widthMm: number,
  heightMm: number,
  presetTemplates: TagTemplate[]
): TagTemplate | null {
  try {
    const raw = safeGetItem(SIZE_TEMPLATE_MAP_KEY);
    if (!raw) return null;
    const map: Record<string, string> = JSON.parse(raw);
    const tplId = map[getSizeKey(widthMm, heightMm)];
    if (!tplId) return null;
    const customMatch = loadCustomTemplatesFromStorage().find((t) => t.id === tplId);
    if (customMatch) return customMatch;
    const presetMatch = presetTemplates.find((t) => t.id === tplId);
    if (presetMatch) return presetMatch;
  } catch (e) {}
  return null;
}

export function loadPrintQueueFromStorage(): Record<string, number> {
  const raw = safeGetItem('pricetag_print_queue');
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const clean: Record<string, number> = {};
        for (const [k, v] of Object.entries(parsed)) {
          const n = Math.max(0, Math.round(Number(v) || 0));
          if (n > 0) clean[k] = n;
        }
        return clean;
      }
    } catch (e) {}
  }
  return {};
}

export function savePrintQueueToStorage(queue: Record<string, number>): void {
  const clean: Record<string, number> = {};
  for (const [k, v] of Object.entries(queue)) {
    const n = Math.max(0, Math.round(Number(v) || 0));
    if (n > 0) clean[k] = n;
  }
  idbSet('pricetag_print_queue', clean);
  safeSetItem('pricetag_print_queue', JSON.stringify(clean));
}

/**
 * Compress uploaded raster images (PNG/JPEG/WebP) so custom logos/templates don't bloat storage
 */
export function readAndCompressImageFile(
  file: File,
  maxDimension = 1200
): Promise<{ dataUrl: string; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = (err) => reject(err);
    reader.onload = (event) => {
      const dataUrl = event.target?.result as string;
      if (!dataUrl) {
        reject(new Error('Empty file'));
        return;
      }

      // Do not rasterize SVG vector files
      if (file.type === 'image/svg+xml' || dataUrl.startsWith('data:image/svg+xml')) {
        resolve({ dataUrl, width: 800, height: 600 });
        return;
      }

      const img = new Image();
      img.onload = () => {
        const origW = img.width || 800;
        const origH = img.height || 600;
        let width = origW;
        let height = origH;

        if (width <= maxDimension && height <= maxDimension && dataUrl.length < 180_000) {
          resolve({ dataUrl, width: origW, height: origH });
          return;
        }

        if (width > maxDimension || height > maxDimension) {
          const ratio = Math.min(maxDimension / width, maxDimension / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({ dataUrl, width: origW, height: origH });
          return;
        }

        ctx.drawImage(img, 0, 0, width, height);
        // Use JPEG for large opaque photos/templates, or PNG if transparency might be needed and file is small
        const outMime = file.type === 'image/png' && dataUrl.length < 500_000 ? 'image/png' : 'image/jpeg';
        const compressed = canvas.toDataURL(outMime, 0.85);
        resolve({
          dataUrl: compressed.length < dataUrl.length ? compressed : dataUrl,
          width: origW,
          height: origH,
        });
      };
      img.onerror = () => resolve({ dataUrl, width: 800, height: 600 });
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Create a complete TagTemplate from an uploaded template design image
 */
export function createTemplateFromUploadedImage(options: {
  imageUrl: string;
  name: string;
  widthMm: number;
  heightMm: number;
  category?: string;
  includeDynamicFields?: boolean;
}): TagTemplate {
  const {
    imageUrl,
    name,
    widthMm,
    heightMm,
    category = 'supermarket',
    includeDynamicFields = true,
  } = options;

  const scaleFactor = Math.min(widthMm, heightMm) / 60; // relative to 60mm standard tag

  const elements: TagElement[] = [
    {
      id: 'el_template_bg',
      type: 'image',
      name: 'خلفية القالب المرفوع',
      imageUrl,
      imageFit: 'fill',
      left: 0,
      top: 0,
      width: widthMm,
      height: heightMm,
      zIndex: 0,
      locked: true,
      opacity: 1,
    },
  ];

  if (includeDynamicFields) {
    const padX = Number((widthMm * 0.08).toFixed(1));
    const contentW = Number((widthMm - padX * 2).toFixed(1));
    const storeProfile = loadStoreProfileFromStorage();

    if (storeProfile.autoApplyOnTemplateUpload !== false && storeProfile.logoDataUrl) {
      elements.push({
        id: `el_store_logo_${Date.now()}`,
        type: 'image',
        name: 'شعار المتجر الافتراضي',
        imageUrl: storeProfile.logoDataUrl,
        imageFit: 'contain',
        left: Number((widthMm / 2 - Math.min(widthMm * 0.25, 12)).toFixed(1)),
        top: Number((heightMm * 0.04).toFixed(1)),
        width: Number(Math.min(widthMm * 0.5, 24).toFixed(1)),
        height: Number(Math.min(heightMm * 0.2, 12).toFixed(1)),
        zIndex: 2,
      });
    }

    elements.push(
      {
        id: `el_prod_name_${Date.now()}`,
        type: 'text',
        name: 'اسم المنتج',
        isDynamic: true,
        fieldName: 'product_name',
        fallbackValue: 'اسم المنتج هنا',
        left: padX,
        top: Number((heightMm * 0.28).toFixed(1)),
        width: contentW,
        height: Number((heightMm * 0.14).toFixed(1)),
        fontSize: Math.max(9, Math.round(11 * scaleFactor)),
        fontWeight: 'bold',
        textColor: '#0f172a',
        textAlign: 'center',
        fontFamily: 'Tajawal, Cairo, sans-serif',
        zIndex: 3,
      },
      {
        id: `el_price_${Date.now()}`,
        type: 'price',
        name: 'السعر الحالي',
        isDynamic: true,
        fieldName: 'price',
        fallbackValue: '29.95',
        suffix: ' ⃀',
        left: Number((widthMm * 0.15).toFixed(1)),
        top: Number((heightMm * 0.45).toFixed(1)),
        width: Number((widthMm * 0.7).toFixed(1)),
        height: Number((heightMm * 0.22).toFixed(1)),
        fontSize: Math.max(14, Math.round(22 * scaleFactor)),
        fontWeight: '900',
        textColor: '#dc2626',
        textAlign: 'center',
        fontFamily: 'Arial, sans-serif',
        zIndex: 4,
      },
      {
        id: `el_old_price_${Date.now()}`,
        type: 'text',
        name: 'السعر السابق',
        isDynamic: true,
        fieldName: 'old_price',
        prefix: 'بدلاً من: ',
        suffix: ' ⃀',
        fallbackValue: '39.00',
        left: Number((widthMm * 0.2).toFixed(1)),
        top: Number((heightMm * 0.69).toFixed(1)),
        width: Number((widthMm * 0.6).toFixed(1)),
        height: Number((heightMm * 0.08).toFixed(1)),
        fontSize: Math.max(7, Math.round(8.5 * scaleFactor)),
        fontWeight: 'bold',
        textColor: '#475569',
        textAlign: 'center',
        textDecoration: 'line-through',
        fontFamily: 'Tajawal, sans-serif',
        zIndex: 3,
      },
      {
        id: `el_barcode_${Date.now()}`,
        type: 'barcode',
        name: 'الباركود',
        isDynamic: true,
        fieldName: 'barcode',
        fallbackValue: '628100123456',
        barcodeType: 'code128',
        includeBarcodeText: true,
        barcodeBgColor: 'transparent',
        left: Number((widthMm * 0.2).toFixed(1)),
        top: Number((heightMm * 0.8).toFixed(1)),
        width: Number((widthMm * 0.6).toFixed(1)),
        height: Number((heightMm * 0.15).toFixed(1)),
        zIndex: 5,
      }
    );
  }

  return {
    id: `uploaded_tpl_${Date.now()}`,
    name: name.trim() || 'قالب مرفوع مخصص',
    category,
    description: 'قالب مرفوع من الجهاز جاهز للطباعة وتعديل الأسعار',
    widthMm,
    heightMm,
    orientation: widthMm >= heightMm ? 'landscape' : 'portrait',
    backgroundColor: '#ffffff',
    borderWidth: 0,
    borderRadius: 0,
    isLocked: false,
    elements,
  };
}

export interface PrintHistoryEntry {
  id: string;
  timestamp: string;
  templateName: string;
  sizeLabel: string;
  method: 'zpl' | 'tspl' | 'browser' | 'pdf' | 'docx';
  totalLabels: number;
  uniqueItems: number;
  itemNames: string[];
  quantitiesById: Record<string, number>;
}

const PRINT_HISTORY_KEY = 'pricetag_print_history';

export function loadPrintHistoryFromStorage(): PrintHistoryEntry[] {
  const raw = safeGetItem(PRINT_HISTORY_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function appendPrintHistoryEntry(entry: Omit<PrintHistoryEntry, 'id' | 'timestamp'>): PrintHistoryEntry[] {
  const existing = loadPrintHistoryFromStorage();
  const nextEntry: PrintHistoryEntry = {
    ...entry,
    id: `ph_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
  };
  const updated = [nextEntry, ...existing].slice(0, 25);
  safeSetItem(PRINT_HISTORY_KEY, JSON.stringify(updated));
  return updated;
}

export function clearPrintHistoryStorage(): void {
  try {
    localStorage.removeItem(PRINT_HISTORY_KEY);
  } catch {}
}

export interface ThermalCalibrationProfile {
  labelLanguage?: 'auto' | 'zpl' | 'tspl';
  thermalDarkness?: number;
  printDpi?: 203 | 300;
  thermalDpiExplicit?: boolean;
  printRotation?: 0 | 90 | 180 | 270;
  printOffsetXMm?: number;
  printOffsetYMm?: number;
}

const PRINTER_PROFILES_KEY = 'pricetag_printer_profiles';

function buildCalibrationKey(printerName: string | undefined, pageSize: string): string {
  return `${(printerName || 'default').trim().toLowerCase()}__${pageSize}`;
}

export function loadPrinterCalibrationProfile(
  printerName: string | undefined,
  pageSize: string
): ThermalCalibrationProfile | null {
  try {
    const raw = safeGetItem(PRINTER_PROFILES_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, ThermalCalibrationProfile>;
    return (
      map[buildCalibrationKey(printerName, pageSize)] ||
      map[buildCalibrationKey(undefined, pageSize)] ||
      null
    );
  } catch {
    return null;
  }
}

export function savePrinterCalibrationProfile(
  printerName: string | undefined,
  pageSize: string,
  profile: ThermalCalibrationProfile
): void {
  if (!pageSize) return;
  try {
    const raw = safeGetItem(PRINTER_PROFILES_KEY);
    const map: Record<string, ThermalCalibrationProfile> = raw ? JSON.parse(raw) : {};
    map[buildCalibrationKey(printerName, pageSize)] = profile;
    if (printerName) {
      map[buildCalibrationKey(undefined, pageSize)] = profile;
    }
    safeSetItem(PRINTER_PROFILES_KEY, JSON.stringify(map));
  } catch {}
}
