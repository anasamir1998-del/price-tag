import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  Sparkles,
  Copy,
  Download,
  Check,
  Search,
  ShoppingCart,
  Percent,
  Trash2,
  Plus,
  Image as ImageIcon,
} from 'lucide-react';
import { FieldMapping, ProductItem, StoreProfile } from '../types';
import { loadStoreProfileFromStorage, saveStoreProfileToStorage } from '../utils/storage';
import { extractBrandPaletteFromImage } from '../utils/brandPalette';
import {
  copyPromoFlyerToClipboard,
  downloadPromoFlyerPng,
  FLYER_THEMES,
  FlyerLayout,
  FlyerThemeId,
  renderPromoFlyerToCanvas,
} from '../utils/flyerRenderer';
import { SaudiRiyalIcon } from './SaudiRiyalIcon';

interface PromoFlyerModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: ProductItem[];
  mappings: FieldMapping[];
  printQueue: Record<string, number>;
}

function normalizeArabic(text: unknown): string {
  if (text === null || text === undefined) return '';
  return String(text)
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .trim();
}

export const PromoFlyerModal: React.FC<PromoFlyerModalProps> = ({
  isOpen,
  onClose,
  products,
  mappings,
  printQueue,
}) => {
  const [storeProfile, setStoreProfile] = useState<StoreProfile>(() => loadStoreProfileFromStorage());
  const [layout, setLayout] = useState<FlyerLayout>('square');
  const [themeId, setThemeId] = useState<FlyerThemeId>('red_promo');

  useEffect(() => {
    if (!isOpen) return;
    const loaded = loadStoreProfileFromStorage();
    setStoreProfile(loaded);
    if (!loaded.brandColors && loaded.logoDataUrl) {
      extractBrandPaletteFromImage(loaded.logoDataUrl)
        .then((colors) => {
          const updated = { ...loaded, brandColors: colors };
          saveStoreProfileToStorage(updated);
          setStoreProfile(updated);
        })
        .catch(() => {});
    }
  }, [isOpen]);
  const [headline, setHeadline] = useState<string>('عروض نهاية الأسبوع الكبرى');
  const [subtitle, setSubtitle] = useState<string>(
    () => storeProfile.promoText?.trim() || 'العروض سارية حتى نفاد الكمية'
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [copyState, setCopyState] = useState<'idle' | 'working' | 'copied' | 'downloaded'>('idle');

  const productById = useMemo(() => {
    const map = new Map<string, ProductItem>();
    for (const p of products) map.set(p.id, p);
    return map;
  }, [products]);

  const selectedProducts = useMemo(
    () => selectedIds.map((id) => productById.get(id)).filter((p): p is ProductItem => Boolean(p)),
    [selectedIds, productById]
  );

  // Pre-seed up to 6 items when modal opens
  useEffect(() => {
    if (!isOpen) return;
    setCopyState('idle');
    if (selectedIds.length > 0) return;

    const queuedIds = Object.keys(printQueue)
      .filter((id) => printQueue[id] > 0 && productById.has(id))
      .slice(0, 6);
    if (queuedIds.length >= 2) {
      setSelectedIds(queuedIds);
      return;
    }

    const discounted = products
      .filter((p) => {
        const cur = parseFloat(String(p.price ?? p['السعر'] ?? 0));
        const old = parseFloat(String(p.old_price ?? p['السعر السابق'] ?? 0));
        return old > 0 && cur > 0 && old > cur;
      })
      .slice(0, 6)
      .map((p) => p.id);

    setSelectedIds(
      discounted.length > 0 ? discounted : products.slice(0, 6).map((p) => p.id)
    );
  }, [isOpen]);

  // Search top 12 matches to add
  const searchResults = useMemo(() => {
    const trimmed = normalizeArabic(searchQuery);
    if (!trimmed) return [];
    const terms = trimmed.split(/\s+/).filter(Boolean);
    const out: ProductItem[] = [];
    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      const name = String(p.product_name || p['اسم المنتج'] || p['اسم الصنف'] || '');
      const bc = String(p.barcode || p['الباركود'] || '');
      const blob = `${normalizeArabic(name)} ${bc.toLowerCase()}`;
      if (terms.every((t) => blob.includes(t))) {
        out.push(p);
        if (out.length >= 12) break;
      }
    }
    return out;
  }, [searchQuery, products]);

  // Live preview render
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    renderPromoFlyerToCanvas({
      layout,
      themeId,
      headline,
      subtitle,
      storeProfile,
      products: selectedProducts.length > 0 ? selectedProducts : products.slice(0, 4),
      mappings,
    })
      .then((canvas) => {
        if (active) setPreviewUrl(canvas.toDataURL('image/png'));
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isOpen, layout, themeId, headline, subtitle, storeProfile, selectedProducts, products, mappings]);

  if (!isOpen) return null;

  const loadFromQueue = () => {
    const ids = Object.keys(printQueue)
      .filter((id) => printQueue[id] > 0 && productById.has(id))
      .slice(0, 9);
    if (ids.length > 0) setSelectedIds(ids);
  };

  const loadDiscounted = () => {
    const ids = products
      .filter((p) => {
        const cur = parseFloat(String(p.price ?? p['السعر'] ?? 0));
        const old = parseFloat(String(p.old_price ?? p['السعر السابق'] ?? 0));
        return old > 0 && cur > 0 && old > cur;
      })
      .slice(0, 9)
      .map((p) => p.id);
    if (ids.length > 0) setSelectedIds(ids);
  };

  const toggleProduct = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= 9) return [...prev.slice(1), id];
      return [...prev, id];
    });
  };

  const handleCopyFlyer = async () => {
    setCopyState('working');
    try {
      const res = await copyPromoFlyerToClipboard({
        layout,
        themeId,
        headline,
        subtitle,
        storeProfile,
        products: selectedProducts.length > 0 ? selectedProducts : products.slice(0, 4),
        mappings,
      });
      setCopyState(res);
      window.setTimeout(() => setCopyState('idle'), 2400);
    } catch {
      setCopyState('idle');
    }
  };

  const handleDownloadFlyer = async () => {
    await downloadPromoFlyerPng({
      layout,
      themeId,
      headline,
      subtitle,
      storeProfile,
      products: selectedProducts.length > 0 ? selectedProducts : products.slice(0, 4),
      mappings,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-950/80 backdrop-blur-sm animate-fadeIn"
      dir="rtl"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-6xl h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950/70">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center">
              <ImageIcon className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
                <span>مولّد بوستر العروض الأسبوعية للواتساب والسناب</span>
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                اختر حتى 9 أصناف ليُصمّم البوستر تلقائياً بشعار متجرك وأسعار قبل وبعد
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Main Split Content */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
          {/* Right Controls Column */}
          <div className="lg:col-span-5 border-l border-slate-200 dark:border-slate-800 overflow-y-auto p-4 space-y-4">
            {/* Title & Subtitle */}
            <div className="space-y-2.5">
              <div>
                <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">
                  عنوان البوستر الرئيسي:
                </label>
                <input
                  type="text"
                  value={headline}
                  onChange={(e) => setHeadline(e.target.value)}
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-bold text-slate-900 dark:text-white outline-none focus:border-brand-500"
                />
              </div>
              <div>
                <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">
                  تاريخ / مدة العرض:
                </label>
                <input
                  type="text"
                  value={subtitle}
                  onChange={(e) => setSubtitle(e.target.value)}
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-medium text-slate-900 dark:text-white outline-none focus:border-brand-500"
                />
              </div>
            </div>

            {/* Aspect Ratio Selector */}
            <div className="space-y-1.5">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-300 block">
                مقاس البوستر:
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: 'square', label: 'مربع واتساب', sub: '1080×1080' },
                    { id: 'story', label: 'ستوري / سناب', sub: '1080×1920' },
                    { id: 'wide', label: 'منشور عريض', sub: '1600×1080' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setLayout(item.id)}
                    className={`p-2 rounded-xl border text-center transition-colors ${
                      layout === item.id
                        ? 'bg-brand-600 text-white border-brand-500 shadow-sm'
                        : 'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                    }`}
                  >
                    <div className="text-[11px] font-bold">{item.label}</div>
                    <div className="text-[9px] opacity-80 font-mono">{item.sub}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Theme Selector */}
            <div className="space-y-1.5">
              <span className="text-xs font-bold text-slate-700 dark:text-slate-300 block">
                الألوان والتصميم:
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                {(storeProfile.brandColors || storeProfile.logoDataUrl) && (
                  <button
                    type="button"
                    onClick={() => setThemeId('brand_custom')}
                    className={`col-span-2 px-2.5 py-2 rounded-xl border text-xs font-bold flex items-center justify-between gap-2 transition-all ${
                      themeId === 'brand_custom'
                        ? 'border-fuchsia-500 bg-fuchsia-50 dark:bg-fuchsia-950/30 text-fuchsia-700 dark:text-fuchsia-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-950'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="w-4 h-4 rounded-full shrink-0 border border-white shadow-sm"
                        style={{ backgroundColor: storeProfile.brandColors?.primary || '#1e293b' }}
                      />
                      <span>🎨 ألوان شعار المتجر التلقائية</span>
                    </span>
                    {storeProfile.brandColors?.secondary && (
                      <span
                        className="w-3.5 h-3.5 rounded-full border border-white shadow-sm"
                        style={{ backgroundColor: storeProfile.brandColors.secondary }}
                      />
                    )}
                  </button>
                )}
                {(Object.keys(FLYER_THEMES) as Array<Exclude<FlyerThemeId, 'brand_custom'>>).map((id) => {
                  const t = FLYER_THEMES[id];
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setThemeId(id)}
                      className={`px-2.5 py-2 rounded-xl border text-xs font-bold flex items-center gap-2 transition-all ${
                        themeId === id
                          ? 'border-brand-500 bg-brand-50 dark:bg-brand-950/30 text-brand-700 dark:text-brand-300'
                          : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-950'
                      }`}
                    >
                      <span
                        className="w-4 h-4 rounded-full shrink-0 border border-white shadow-sm"
                        style={{ backgroundColor: t.headerGradient[1] }}
                      />
                      <span className="truncate">{t.name}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Product Quick Fill & Picker */}
            <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                  الأصناف داخل البوستر ({selectedProducts.length}/9)
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={loadFromQueue}
                    className="px-2 py-1 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-bold flex items-center gap-1 hover:bg-amber-500/25"
                    title="استيراد الأصناف من سلة الطباعة"
                  >
                    <ShoppingCart className="w-3 h-3" />
                    <span>من السلة</span>
                  </button>
                  <button
                    type="button"
                    onClick={loadDiscounted}
                    className="px-2 py-1 rounded-lg bg-rose-500/15 text-rose-700 dark:text-rose-300 text-[10px] font-bold flex items-center gap-1 hover:bg-rose-500/25"
                    title="جلب أول أصناف مخفضة"
                  >
                    <Percent className="w-3 h-3" />
                    <span>المخفضة</span>
                  </button>
                  {selectedIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedIds([])}
                      className="p-1 text-slate-400 hover:text-rose-500"
                      title="تفريغ"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Search box to add items */}
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="أضف صنفاً بالاسم أو الباركود..."
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl pr-8 pl-3 py-1.5 text-xs text-slate-900 dark:text-white outline-none focus:border-brand-500"
                />
              </div>

              {searchResults.length > 0 && (
                <div className="max-h-36 overflow-y-auto border border-slate-200 dark:border-slate-700 rounded-xl divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-950">
                  {searchResults.map((p) => {
                    const added = selectedIds.includes(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => toggleProduct(p.id)}
                        className="w-full px-3 py-1.5 flex items-center justify-between text-right text-xs hover:bg-slate-50 dark:hover:bg-slate-900"
                      >
                        <span className="truncate font-bold text-slate-800 dark:text-slate-100 max-w-[200px]">
                          {p.product_name || p['اسم المنتج']}
                        </span>
                        <span className="flex items-center gap-2 shrink-0">
                          <span className="font-mono text-emerald-600 dark:text-emerald-400 font-bold">
                            {p.price || p['السعر']} <SaudiRiyalIcon className="w-3 h-3 inline" />
                          </span>
                          <Plus className={`w-3.5 h-3.5 ${added ? 'text-rose-500 rotate-45' : 'text-brand-500'}`} />
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {/* Selected chips */}
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {selectedProducts.map((p, idx) => (
                  <div
                    key={p.id}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="truncate font-semibold text-slate-800 dark:text-slate-200">
                      {idx + 1}. {p.product_name || p['اسم المنتج']}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono font-bold text-emerald-600 dark:text-emerald-400">
                        {p.price || p['السعر']}
                      </span>
                      <button
                        type="button"
                        onClick={() => toggleProduct(p.id)}
                        className="text-slate-400 hover:text-rose-500"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Left Live Preview Column */}
          <div className="lg:col-span-7 bg-slate-100 dark:bg-slate-950 flex flex-col items-center justify-between p-4 overflow-hidden">
            <div className="flex-1 min-h-0 w-full flex items-center justify-center overflow-auto p-2">
              {previewUrl ? (
                <img
                  src={previewUrl}
                  alt="معاينة بوستر العروض"
                  className="max-h-full max-w-full rounded-xl shadow-2xl border border-slate-300 dark:border-slate-700 object-contain"
                />
              ) : (
                <div className="text-xs text-slate-400">جاري تجهيز المعاينة...</div>
              )}
            </div>

            <div className="w-full pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => void handleCopyFlyer()}
                disabled={copyState === 'working'}
                className={`px-5 py-2.5 rounded-xl font-bold text-xs sm:text-sm flex items-center gap-2 shadow-md transition-all ${
                  copyState === 'copied' || copyState === 'downloaded'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-gradient-to-r from-brand-600 to-indigo-600 hover:from-brand-500 hover:to-indigo-500 text-white'
                }`}
              >
                {copyState === 'copied' || copyState === 'downloaded' ? (
                  <Check className="w-4 h-4" />
                ) : (
                  <Copy className="w-4 h-4" />
                )}
                <span>
                  {copyState === 'working'
                    ? 'جاري التجهيز...'
                    : copyState === 'copied'
                      ? 'تم النسخ للحافظة ✓ ألصقه في واتساب'
                      : copyState === 'downloaded'
                        ? 'تم تنزيل البوستر ✓'
                        : 'نسخ صورة البوستر للواتساب'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => void handleDownloadFlyer()}
                className="px-4 py-2.5 rounded-xl bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-100 font-bold text-xs sm:text-sm flex items-center gap-2 shadow-sm transition-colors"
              >
                <Download className="w-4 h-4 text-emerald-500" />
                <span>تنزيل PNG عالية الدقة</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
