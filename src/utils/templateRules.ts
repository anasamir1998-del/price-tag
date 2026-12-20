import { FieldMapping, ProductItem, TagTemplate } from '../types';
import { PRESET_TEMPLATES } from '../data/presetTemplates';
import { loadCustomTemplatesFromStorage, safeGetItem, safeSetItem } from './storage';
import { rescaleTemplateToSize, resolveElementText } from './tagRenderer';

export interface AutoTemplateRulesConfig {
  enabled: boolean;
  promoTemplateId: string;
  bundleTemplateId: string;
  weightTemplateId: string;
  cartonTemplateId: string;
  defaultTemplateId: string;
}

const STORAGE_KEY = 'pricetag_auto_template_rules';

export const DEFAULT_AUTO_TEMPLATE_RULES: AutoTemplateRulesConfig = {
  enabled: false,
  promoTemplateId: 'tpl_supermarket_promo_60x40',
  bundleTemplateId: 'tpl_multibuy_offer_80x40',
  weightTemplateId: 'tpl_scale_weight_60x40',
  cartonTemplateId: 'tpl_supermarket_regular_100x70',
  defaultTemplateId: '',
};

export function loadAutoTemplateRules(): AutoTemplateRulesConfig {
  try {
    const raw = safeGetItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_AUTO_TEMPLATE_RULES };
    const parsed = JSON.parse(raw) as Partial<AutoTemplateRulesConfig>;
    return {
      ...DEFAULT_AUTO_TEMPLATE_RULES,
      ...parsed,
      enabled: Boolean(parsed.enabled),
    };
  } catch {
    return { ...DEFAULT_AUTO_TEMPLATE_RULES };
  }
}

export function saveAutoTemplateRules(rules: AutoTemplateRulesConfig): void {
  safeSetItem(STORAGE_KEY, JSON.stringify(rules));
}

export function getAllAvailableTemplates(activeTemplate?: TagTemplate): TagTemplate[] {
  const custom = loadCustomTemplatesFromStorage();
  const seen = new Set<string>();
  const list: TagTemplate[] = [];

  if (activeTemplate?.id && !seen.has(activeTemplate.id)) {
    seen.add(activeTemplate.id);
    list.push(activeTemplate);
  }
  for (const t of custom) {
    if (t?.id && !seen.has(t.id)) {
      seen.add(t.id);
      list.push(t);
    }
  }
  for (const t of PRESET_TEMPLATES) {
    if (t?.id && !seen.has(t.id)) {
      seen.add(t.id);
      list.push(t);
    }
  }
  return list;
}

function readProductText(item: ProductItem, fieldName: string, mappings?: FieldMapping[]): string {
  return resolveElementText(
    {
      id: `__rule_${fieldName}`,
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

export type MatchedRuleKind = 'bundle' | 'promo' | 'weight' | 'carton' | 'default';

export function classifyProductTemplateKind(
  item: ProductItem,
  mappings?: FieldMapping[]
): MatchedRuleKind {
  const hasBundle =
    Boolean(item.bundle_offer_text) ||
    (Number(item.bundle_qty || 0) > 1 && Number(item.bundle_price || 0) > 0);
  if (hasBundle) return 'bundle';

  const priceNum = parseFloat(readProductText(item, 'price', mappings));
  const oldPriceNum = parseFloat(readProductText(item, 'old_price', mappings));
  const discountRaw = readProductText(item, 'discount_percentage', mappings);
  if ((oldPriceNum > 0 && priceNum > 0 && oldPriceNum > priceNum) || parseFloat(discountRaw) > 0) {
    return 'promo';
  }

  const unitText = readProductText(item, 'unit', mappings);
  if (
    Number(item.pack_weight_grams || 0) > 0 ||
    Boolean(item.price_per_kg) ||
    /(كيلو|كجم|جرام|وزن|\bkg\b|\bgm\b|\bg\b)/i.test(unitText)
  ) {
    return 'weight';
  }

  if (/(كرتون|درزن|شد|صندوق|جملة|باكت|عبوة كبيرة|carton|box|case)/i.test(unitText)) {
    return 'carton';
  }

  return 'default';
}

export function resolveTemplateForProduct(
  item: ProductItem,
  mappings: FieldMapping[] | undefined,
  rules: AutoTemplateRulesConfig,
  availableTemplates: TagTemplate[],
  fallbackTemplate: TagTemplate,
  targetSize?: { widthMm: number; heightMm: number }
): TagTemplate {
  if (!rules.enabled) return fallbackTemplate;

  const kind = classifyProductTemplateKind(item, mappings);
  let targetId = '';
  if (kind === 'bundle') targetId = rules.bundleTemplateId;
  else if (kind === 'promo') targetId = rules.promoTemplateId;
  else if (kind === 'weight') targetId = rules.weightTemplateId;
  else if (kind === 'carton') targetId = rules.cartonTemplateId;

  if (!targetId) {
    targetId = rules.defaultTemplateId || '';
  }

  const matched =
    (targetId ? availableTemplates.find((t) => t.id === targetId) : undefined) || fallbackTemplate;

  if (
    targetSize &&
    targetSize.widthMm > 0 &&
    targetSize.heightMm > 0 &&
    (Math.abs(matched.widthMm - targetSize.widthMm) > 0.5 ||
      Math.abs(matched.heightMm - targetSize.heightMm) > 0.5)
  ) {
    return rescaleTemplateToSize(matched, targetSize.widthMm, targetSize.heightMm);
  }

  return matched;
}
