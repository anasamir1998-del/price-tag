import { FieldMapping, PageConfig, ProductItem, StoreProfile, TagTemplate } from '../types';
import {
  compactTemplate,
  ensureUniqueProductIds,
  hydrateTemplate,
  loadCustomTemplatesFromStorage,
  loadMappingsFromStorage,
  loadPrintQueueFromStorage,
  loadStoreProfileFromStorage,
  safeGetItem,
  safeSetItem,
  saveCustomTemplatesToStorage,
  saveMappingsToStorage,
  savePrintQueueToStorage,
  saveProductsToStorage,
  saveStoreProfileToStorage,
  saveTemplateToStorage,
} from './storage';

export interface PriceTagBackupBundle {
  app: 'PriceTagPro';
  version: 1;
  exportedAt: string;
  activeTemplate?: TagTemplate;
  customTemplates: TagTemplate[];
  storeProfile: StoreProfile;
  mappings: FieldMapping[];
  printerConfig?: PageConfig | null;
  printQueue?: Record<string, number>;
  products?: ProductItem[];
}

export function buildFullBackupBundle(options: {
  activeTemplate: TagTemplate;
  mappings: FieldMapping[];
  products?: ProductItem[];
  includeProducts?: boolean;
}): PriceTagBackupBundle {
  let printerConfig: PageConfig | null = null;
  try {
    const rawPrinter = safeGetItem('pricetag_printer_config');
    if (rawPrinter) printerConfig = JSON.parse(rawPrinter);
  } catch (e) {}

  return {
    app: 'PriceTagPro',
    version: 1,
    exportedAt: new Date().toISOString(),
    activeTemplate: compactTemplate(options.activeTemplate),
    customTemplates: loadCustomTemplatesFromStorage().map(compactTemplate),
    storeProfile: loadStoreProfileFromStorage(),
    mappings: options.mappings,
    printerConfig,
    printQueue: loadPrintQueueFromStorage(),
    products: options.includeProducts && options.products ? options.products : undefined,
  };
}

export interface RestoreBackupResult {
  activeTemplate?: TagTemplate;
  customTemplatesCount: number;
  storeProfile?: StoreProfile;
  mappings?: FieldMapping[];
  products?: ProductItem[];
  printQueue?: Record<string, number>;
}

export function restoreFullBackupBundle(rawJson: string): RestoreBackupResult {
  const parsed = JSON.parse(rawJson) as Partial<PriceTagBackupBundle>;
  if (!parsed || parsed.app !== 'PriceTagPro' || parsed.version !== 1) {
    throw new Error('ملف النسخة الاحتياطية غير متوافق مع PriceTag Pro');
  }

  const result: RestoreBackupResult = {
    customTemplatesCount: 0,
  };

  if (parsed.storeProfile && typeof parsed.storeProfile === 'object') {
    saveStoreProfileToStorage(parsed.storeProfile);
    result.storeProfile = loadStoreProfileFromStorage();
  }

  if (Array.isArray(parsed.customTemplates)) {
    const hydrated = parsed.customTemplates
      .filter((t) => t && t.widthMm && t.heightMm && Array.isArray(t.elements))
      .map(hydrateTemplate);
    saveCustomTemplatesToStorage(hydrated);
    result.customTemplatesCount = hydrated.length;
  }

  if (
    parsed.activeTemplate &&
    parsed.activeTemplate.widthMm &&
    parsed.activeTemplate.heightMm &&
    Array.isArray(parsed.activeTemplate.elements)
  ) {
    const active = hydrateTemplate(parsed.activeTemplate);
    saveTemplateToStorage(active);
    result.activeTemplate = active;
  }

  if (Array.isArray(parsed.mappings)) {
    saveMappingsToStorage(parsed.mappings);
    result.mappings = loadMappingsFromStorage(parsed.mappings);
  }

  if (parsed.printerConfig && typeof parsed.printerConfig === 'object') {
    safeSetItem('pricetag_printer_config', JSON.stringify(parsed.printerConfig));
  }

  if (parsed.printQueue && typeof parsed.printQueue === 'object') {
    savePrintQueueToStorage(parsed.printQueue);
    result.printQueue = loadPrintQueueFromStorage();
  }

  if (Array.isArray(parsed.products) && parsed.products.length > 0) {
    const { items } = ensureUniqueProductIds(parsed.products);
    saveProductsToStorage(items);
    result.products = items;
  }

  return result;
}
