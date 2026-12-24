import { ProductItem } from '../types';
import { ensureUniqueProductIds } from './storage';

export interface BrochureSectionItem {
  name?: string;
  product_name?: string;
  name_en?: string;
  brand_en?: string;
  weight?: string;
  unit?: string;
  price?: number | string;
  old_price?: number | string;
  display_price?: string;
  currency?: string;
  barcode?: string;
  product_image?: string;
  image?: string;
  imageUrl?: string;
  discount_percentage?: string;
  promo_period?: string;
  [key: string]: unknown;
}

export interface BrochureSection {
  title?: string;
  page?: string;
  items?: BrochureSectionItem[];
}

export interface BrochureJsonPayload {
  store?: string;
  store_code?: string;
  brochure_type?: string;
  promo_period?: string;
  sections?: BrochureSection[];
  items?: BrochureSectionItem[];
}

export interface ParsedBrochureResult {
  storeName?: string;
  storeCode?: string;
  brochureType?: string;
  promoPeriod?: string;
  products: ProductItem[];
  columns: string[];
}

export function isBrochureJsonObject(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  if (Array.isArray(raw)) {
    return raw.length > 0 && typeof raw[0] === 'object' && raw[0] !== null && ('name' in raw[0] || 'product_name' in raw[0]);
  }
  const obj = raw as BrochureJsonPayload;
  if (Array.isArray(obj.sections) && obj.sections.some((s) => Array.isArray(s?.items))) {
    return true;
  }
  if (Array.isArray(obj.items)) {
    return true;
  }
  return false;
}

function mapRawItemToProduct(
  rawItem: BrochureSectionItem,
  index: number,
  sectionTitle?: string,
  sectionPage?: string
): ProductItem {
  const name = String(rawItem.product_name ?? rawItem.name ?? `صنف ${index + 1}`).trim();
  const unitText = String(rawItem.unit ?? rawItem.weight ?? '').trim() || 'حبة';
  const descParts = [rawItem.brand_en, rawItem.name_en, sectionPage]
    .map((v) => (v ? String(v).trim() : ''))
    .filter(Boolean);

  const rawPrice = rawItem.price !== undefined && rawItem.price !== null ? String(rawItem.price) : '';
  const displayPrice = rawItem.display_price ? String(rawItem.display_price).trim() : '';
  const resolvedPrice =
    displayPrice && (displayPrice.includes('مجاني') || displayPrice.includes('هللة'))
      ? displayPrice
      : rawPrice || displayPrice || '0';

  const prodImg = rawItem.product_image || rawItem.imageUrl || rawItem.image;

  return {
    id: `brochure_${Date.now()}_${index + 1}`,
    product_name: name,
    price: resolvedPrice,
    numeric_price: rawItem.price !== undefined ? Number(rawItem.price) : undefined,
    display_price: displayPrice || undefined,
    old_price: rawItem.old_price !== undefined && rawItem.old_price !== null ? String(rawItem.old_price) : '',
    barcode: rawItem.barcode ? String(rawItem.barcode).trim() : '',
    unit: unitText,
    category: sectionTitle?.trim() || 'عروض الترويج',
    description: descParts.join(' • '),
    discount_percentage: rawItem.discount_percentage ? String(rawItem.discount_percentage).trim() : '',
    promo_period: rawItem.promo_period ? String(rawItem.promo_period).trim() : '',
    product_image: prodImg ? String(prodImg).trim() : undefined,
    print_quantity: 1,
    quantity: 1,
  };
}

export function parseBrochureJsonText(rawText: string): ParsedBrochureResult {
  const cleanText = rawText.replace(/^\uFEFF/, '').trim();
  const parsed = JSON.parse(cleanText) as unknown;

  if (!isBrochureJsonObject(parsed)) {
    throw new Error('صيغة JSON غير متوافقة مع قوائم الأصناف أو البروشور');
  }

  const rawProducts: ProductItem[] = [];
  let storeName: string | undefined;
  let storeCode: string | undefined;
  let brochureType: string | undefined;
  let promoPeriod: string | undefined;

  if (Array.isArray(parsed)) {
    parsed.forEach((it, idx) => {
      rawProducts.push(mapRawItemToProduct(it as BrochureSectionItem, idx));
    });
  } else {
    const obj = parsed as BrochureJsonPayload;
    storeName = obj.store ? String(obj.store).trim() : undefined;
    storeCode = obj.store_code ? String(obj.store_code).trim() : undefined;
    brochureType = obj.brochure_type ? String(obj.brochure_type).trim() : undefined;
    promoPeriod = obj.promo_period ? String(obj.promo_period).trim() : undefined;

    if (Array.isArray(obj.sections)) {
      obj.sections.forEach((sec) => {
        const title = sec?.title ? String(sec.title).trim() : 'عروض مختارة';
        const page = sec?.page ? String(sec.page).trim() : undefined;
        const items = Array.isArray(sec?.items) ? sec.items : [];
        items.forEach((it) => {
          rawProducts.push(mapRawItemToProduct(it, rawProducts.length, title, page));
        });
      });
    } else if (Array.isArray(obj.items)) {
      obj.items.forEach((it) => {
        rawProducts.push(mapRawItemToProduct(it, rawProducts.length));
      });
    }
  }

  if (rawProducts.length === 0) {
    throw new Error('ملف JSON لا يحتوي على أي أصناف');
  }

  const { items } = ensureUniqueProductIds(rawProducts);
  const columns = ['product_name', 'price', 'old_price', 'unit', 'category', 'description', 'barcode'];

  return {
    storeName,
    storeCode,
    brochureType,
    promoPeriod,
    products: items,
    columns,
  };
}
