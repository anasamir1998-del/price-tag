import { FieldMapping, ProductItem } from '../types';
import { buildUpdatedProductPrices } from './tagRenderer';

export interface ProductAuditFlags {
  zeroPrice: boolean;
  priceAboveOld: boolean;
  belowCost: boolean;
  missingBarcode: boolean;
  hasAnyIssue: boolean;
}

export interface CatalogAuditSummary {
  zeroPriceIds: Set<string>;
  priceAboveOldIds: Set<string>;
  belowCostIds: Set<string>;
  missingBarcodeIds: Set<string>;
  allIssueIds: Set<string>;
  totalWithIssues: number;
  byProductId: Map<string, ProductAuditFlags>;
}

function resolveRawField(
  item: ProductItem,
  field: 'price' | 'old_price' | 'cost_price' | 'barcode',
  mappings?: FieldMapping[]
): string {
  if (item[field] !== undefined && item[field] !== null && String(item[field]).trim() !== '') {
    return String(item[field]).trim();
  }
  const col = mappings?.find((m) => m.templateField === field)?.fileColumn;
  if (col && item[col] !== undefined && item[col] !== null && String(item[col]).trim() !== '') {
    return String(item[col]).trim();
  }
  if (field === 'price') {
    return String(item['السعر'] ?? item['سعر البيع'] ?? '').trim();
  }
  if (field === 'old_price') {
    return String(item['السعر السابق'] ?? item['السعر قبل الخصم'] ?? '').trim();
  }
  if (field === 'cost_price') {
    return String(item['سعر التكلفة'] ?? item['التكلفة'] ?? item['سعر الشراء'] ?? '').trim();
  }
  return String(item['الباركود'] ?? item['كود'] ?? '').trim();
}

function parseNumericPrice(raw: string): number {
  if (!raw) return NaN;
  const cleaned = raw.replace(/[^\d.,-]/g, '').replace(/,/g, '');
  return parseFloat(cleaned);
}

export function auditProductsCatalog(
  products: ProductItem[],
  mappings?: FieldMapping[]
): CatalogAuditSummary {
  const zeroPriceIds = new Set<string>();
  const priceAboveOldIds = new Set<string>();
  const belowCostIds = new Set<string>();
  const missingBarcodeIds = new Set<string>();
  const allIssueIds = new Set<string>();
  const byProductId = new Map<string, ProductAuditFlags>();

  for (let i = 0; i < products.length; i++) {
    const p = products[i];
    if (!p?.id) continue;

    const rawPrice = resolveRawField(p, 'price', mappings);
    const rawOldPrice = resolveRawField(p, 'old_price', mappings);
    const rawCost = resolveRawField(p, 'cost_price', mappings);
    const rawBarcode = resolveRawField(p, 'barcode', mappings);

    const priceNum = parseNumericPrice(rawPrice);
    const oldPriceNum = parseNumericPrice(rawOldPrice);
    const costNum = parseNumericPrice(rawCost);

    const zeroPrice = !rawPrice || isNaN(priceNum) || priceNum <= 0;
    const priceAboveOld =
      Boolean(rawOldPrice) && !isNaN(oldPriceNum) && oldPriceNum > 0 && !isNaN(priceNum) && priceNum >= oldPriceNum;
    const belowCost =
      Boolean(rawCost) && !isNaN(costNum) && costNum > 0 && !isNaN(priceNum) && priceNum < costNum;
    const missingBarcode = !rawBarcode;
    const hasAnyIssue = zeroPrice || priceAboveOld || belowCost || missingBarcode;

    if (hasAnyIssue) {
      allIssueIds.add(p.id);
      if (zeroPrice) zeroPriceIds.add(p.id);
      if (priceAboveOld) priceAboveOldIds.add(p.id);
      if (belowCost) belowCostIds.add(p.id);
      if (missingBarcode) missingBarcodeIds.add(p.id);
      byProductId.set(p.id, { zeroPrice, priceAboveOld, belowCost, missingBarcode, hasAnyIssue });
    }
  }

  return {
    zeroPriceIds,
    priceAboveOldIds,
    belowCostIds,
    missingBarcodeIds,
    allIssueIds,
    totalWithIssues: allIssueIds.size,
    byProductId,
  };
}

function computeEan13CheckDigit(twelveDigits: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const d = parseInt(twelveDigits[i], 10) || 0;
    sum += i % 2 === 0 ? d : d * 3;
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * Populate valid unique EAN-13 internal barcodes (200xxxxxxxxxC) for any product missing a barcode.
 */
export function generateMissingBarcodes(
  products: ProductItem[],
  mappings?: FieldMapping[]
): { updatedProducts: ProductItem[]; fixedCount: number } {
  const existing = new Set<string>();
  const bcCol = mappings?.find((m) => m.templateField === 'barcode')?.fileColumn;

  for (const p of products) {
    const val = resolveRawField(p, 'barcode', mappings);
    if (val) existing.add(val);
  }

  let seq = 100000001;
  let fixedCount = 0;

  const updatedProducts = products.map((p) => {
    const current = resolveRawField(p, 'barcode', mappings);
    if (current) return p;

    let code = '';
    while (!code || existing.has(code)) {
      const base12 = `200${String(seq).padStart(9, '0')}`;
      seq++;
      code = `${base12}${computeEan13CheckDigit(base12)}`;
    }
    existing.add(code);
    fixedCount++;

    const next: ProductItem = { ...p, barcode: code };
    if ('الباركود' in next || bcCol === 'الباركود') next['الباركود'] = code;
    if (bcCol && bcCol in next) next[bcCol] = code;
    return next;
  });

  return { updatedProducts, fixedCount };
}

export interface BulkDiscountOptions {
  mode: 'percent' | 'fixed';
  value: number;
  rounding?: 'none' | '0.95' | '0.50' | 'integer';
}

function formatPriceString(num: number): string {
  const rounded = Math.round(num * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0$/, '');
}

/**
 * Apply percentage or fixed discount to selected products, moving old price -> old_price automatically.
 */
export function applyBulkDiscountToProducts(
  products: ProductItem[],
  targetIds: Set<string>,
  options: BulkDiscountOptions,
  mappings?: FieldMapping[]
): { updatedProducts: ProductItem[]; updatedCount: number } {
  const val = Number(options.value);
  if (!isFinite(val) || val <= 0 || targetIds.size === 0) {
    return { updatedProducts: products, updatedCount: 0 };
  }

  let updatedCount = 0;

  const updatedProducts = products.map((p) => {
    if (!targetIds.has(p.id)) return p;

    const rawPrice = resolveRawField(p, 'price', mappings);
    const curPrice = parseNumericPrice(rawPrice);
    if (isNaN(curPrice) || curPrice <= 0) return p;

    let nextPrice =
      options.mode === 'percent'
        ? curPrice * Math.max(0.01, 1 - val / 100)
        : Math.max(0.05, curPrice - val);

    if (options.rounding === '0.95') {
      const candidate = Math.floor(nextPrice) + 0.95;
      nextPrice = candidate < curPrice ? candidate : Math.max(0.95, Math.floor(nextPrice) - 0.05);
    } else if (options.rounding === '0.50') {
      nextPrice = Math.max(0.5, Math.round(nextPrice * 2) / 2);
      if (nextPrice >= curPrice) nextPrice = Math.max(0.05, curPrice - 0.5);
    } else if (options.rounding === 'integer') {
      nextPrice = Math.max(1, Math.round(nextPrice));
      if (nextPrice >= curPrice) nextPrice = Math.max(1, Math.floor(curPrice));
    }

    if (nextPrice >= curPrice) return p;

    const existingOldNum = parseNumericPrice(resolveRawField(p, 'old_price', mappings));
    const finalOldNum =
      !isNaN(existingOldNum) && existingOldNum > curPrice ? existingOldNum : curPrice;

    const pct = Math.max(1, Math.round(((finalOldNum - nextPrice) / finalOldNum) * 100));
    const patched = buildUpdatedProductPrices(
      p,
      {
        price: formatPriceString(nextPrice),
        oldPrice: formatPriceString(finalOldNum),
      },
      mappings
    );

    const discStr = `${pct}%`;
    patched.discount_percentage = discStr;
    if ('نسبة الخصم' in patched) patched['نسبة الخصم'] = discStr;

    updatedCount++;
    return patched;
  });

  return { updatedProducts, updatedCount };
}

const AUTO_CATEGORY_RULES: Array<{ category: string; keywords: string[] }> = [
  {
    category: 'الألبان والأجبان',
    keywords: ['حليب', 'لبن', 'زبادي', 'جبن', 'قشطة', 'زبدة', 'سمن', 'لبنة', 'milk', 'cheese', 'yogurt'],
  },
  {
    category: 'الزيوت والمواد الغذائية',
    keywords: ['زيت', 'أرز', 'ارز', 'تونة', 'مكرونة', 'صلصة', 'معجون', 'فول', 'عدس', 'دقيق', 'سكر', 'ملح', 'توابل', 'بهارات', 'قرفة', 'هيل', 'مرقة'],
  },
  {
    category: 'المشروبات والعصائر',
    keywords: ['عصير', 'شاي', 'قهوة', 'نسكافيه', 'كولا', 'بيبسي', 'ماء', 'مياه', 'مشروب', 'juice', 'coffee', 'tea'],
  },
  {
    category: 'المخبوزات والحلويات',
    keywords: ['خبز', 'توست', 'كعك', 'بسكويت', 'شوكولاتة', 'كيك', 'كرواسون', 'حلوى', 'ويفر', 'bakery'],
  },
  {
    category: 'المنظفات والعناية المنزلية',
    keywords: ['مسحوق', 'صابون', 'كلور', 'منظف', 'تايد', 'اريال', 'فيري', 'مناديل', 'سائل غسيل', 'معطر جو'],
  },
  {
    category: 'العناية الشخصية والصيدلية',
    keywords: ['شامبو', 'بلسم', 'معجون اسنان', 'فرشاة', 'كريم', 'مزيل عرق', 'غسول', 'عطر', 'فيتامين'],
  },
  {
    category: 'اللحوم والدواجن والأسماك',
    keywords: ['دجاج', 'لحم', 'سمك', 'فيليه', 'برجر', 'ناجتس', 'نقانق', 'روبيان'],
  },
  {
    category: 'الخضار والفواكه',
    keywords: ['طماطم', 'بطاطس', 'بصل', 'خيار', 'تفاح', 'موز', 'برتقال', 'ليمون', 'تمر', 'فراولة'],
  },
];

function inferCategoryFromName(name: string): string {
  const normalized = name.trim().toLowerCase();
  if (!normalized) return '';
  for (const rule of AUTO_CATEGORY_RULES) {
    if (rule.keywords.some((kw) => normalized.includes(kw))) {
      return rule.category;
    }
  }
  return '';
}

export interface CatalogCleanupStats {
  updatedProducts: ProductItem[];
  cleanedBarcodes: number;
  clearedInvalidOldPrices: number;
  autoCategorized: number;
  totalTouched: number;
}

/**
 * Clean dirty Excel barcodes (quotes/whitespace), remove inverted old_price values,
 * and auto-fill missing categories from product names.
 */
export function cleanupCatalogProducts(
  products: ProductItem[],
  mappings?: FieldMapping[]
): CatalogCleanupStats {
  const bcCol = mappings?.find((m) => m.templateField === 'barcode')?.fileColumn;
  const catCol = mappings?.find((m) => m.templateField === 'category')?.fileColumn;
  const oldCol = mappings?.find((m) => m.templateField === 'old_price')?.fileColumn;

  let cleanedBarcodes = 0;
  let clearedInvalidOldPrices = 0;
  let autoCategorized = 0;
  let totalTouched = 0;

  const updatedProducts = products.map((p) => {
    let next: ProductItem | null = null;
    const ensureClone = () => {
      if (!next) next = { ...p };
      return next;
    };

    // 1. Clean barcode stray apostrophes/quotes/spaces (e.g. "6281100113355'" or bare "'")
    const rawBc = resolveRawField(p, 'barcode', mappings);
    if (rawBc) {
      const cleanedBc = rawBc.replace(/^[\s'"`]+|[\s'"`]+$/g, '').replace(/\s+/g, '');
      if (cleanedBc !== rawBc) {
        const clone = ensureClone();
        clone.barcode = cleanedBc;
        if ('الباركود' in clone || bcCol === 'الباركود') clone['الباركود'] = cleanedBc;
        if (bcCol && bcCol in clone) clone[bcCol] = cleanedBc;
        cleanedBarcodes++;
      }
    }

    // 2. Remove invalid old_price if <= price
    const rawPrice = resolveRawField(p, 'price', mappings);
    const rawOld = resolveRawField(p, 'old_price', mappings);
    const priceNum = parseNumericPrice(rawPrice);
    const oldNum = parseNumericPrice(rawOld);
    if (rawOld && !isNaN(priceNum) && priceNum > 0 && !isNaN(oldNum) && oldNum <= priceNum) {
      const clone = ensureClone();
      clone.old_price = '';
      if ('السعر السابق' in clone || oldCol === 'السعر السابق') clone['السعر السابق'] = '';
      if (oldCol && oldCol in clone) clone[oldCol] = '';
      clearedInvalidOldPrices++;
    }

    // 3. Auto-fill missing category
    const rawCat = String(
      p.category ?? (catCol ? p[catCol] : undefined) ?? p['القسم'] ?? ''
    ).trim();
    if (!rawCat || rawCat === '-') {
      const prodName = String(p.product_name || p['اسم المنتج'] || '');
      const inferred = inferCategoryFromName(prodName);
      if (inferred) {
        const clone = ensureClone();
        clone.category = inferred;
        if ('القسم' in clone || catCol === 'القسم') clone['القسم'] = inferred;
        if (catCol && catCol in clone) clone[catCol] = inferred;
        autoCategorized++;
      }
    }

    if (next) {
      totalTouched++;
      return next;
    }
    return p;
  });

  return {
    updatedProducts,
    cleanedBarcodes,
    clearedInvalidOldPrices,
    autoCategorized,
    totalTouched,
  };
}
