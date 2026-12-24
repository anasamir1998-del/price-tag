import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  BookOpen,
  FileDown,
  ChevronRight,
  ChevronLeft,
  Loader2,
  FileJson,
} from 'lucide-react';
import { FieldMapping, ProductItem, StoreProfile } from '../types';
import { loadStoreProfileFromStorage, saveStoreProfileToStorage } from '../utils/storage';
import { extractBrandPaletteFromImage } from '../utils/brandPalette';
import { downloadFile } from '../utils/fileDownloader';
import { ParsedBrochureResult, parseBrochureJsonText } from '../utils/brochureJsonParser';
import {
  buildBookletSectionPages,
  exportBookletPdf,
  renderBookletCoverCanvas,
  renderBookletSectionCanvas,
} from '../utils/bookletPdfExporter';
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
  initialBrochure?: ParsedBrochureResult | null;
  onClearInitialBrochure?: () => void;
  onAddBrochureToCatalog?: (items: ProductItem[]) => void;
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
  initialBrochure,
  onClearInitialBrochure,
  onAddBrochureToCatalog,
}) => {
  const [storeProfile, setStoreProfile] = useState<StoreProfile>(() => loadStoreProfileFromStorage());
  const [exportMode, setExportMode] = useState<'flyer' | 'booklet'>('flyer');
  const [layout, setLayout] = useState<FlyerLayout>('square');
  const [themeId, setThemeId] = useState<FlyerThemeId>('red_promo');
  const [includeCover, setIncludeCover] = useState<boolean>(true);
  const [groupByCategory, setGroupByCategory] = useState<boolean>(true);
  const [cardsPerPage, setCardsPerPage] = useState<6 | 8>(6);
  const [bookletPageSize, setBookletPageSize] = useState<'a4' | 'a5'>('a4');
  const [bookletPreviewPage, setBookletPreviewPage] = useState<number>(0);
  const [pdfExporting, setPdfExporting] = useState<boolean>(false);
  const [pdfProgress, setPdfProgress] = useState<{ cur: number; total: number }>({ cur: 0, total: 0 });
  const [brochureProducts, setBrochureProducts] = useState<ProductItem[]>([]);
  const jsonInputRef = useRef<HTMLInputElement>(null);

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

  const allSelectableProducts = useMemo(() => {
    if (brochureProducts.length === 0) return products;
    const seen = new Set(brochureProducts.map((p) => p.id));
    return [...brochureProducts, ...products.filter((p) => !seen.has(p.id))];
  }, [brochureProducts, products]);

  const productById = useMemo(() => {
    const map = new Map<string, ProductItem>();
    for (const p of allSelectableProducts) map.set(p.id, p);
    return map;
  }, [allSelectableProducts]);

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

  const effectiveProducts = useMemo(
    () => (selectedProducts.length > 0 ? selectedProducts : products.slice(0, exportMode === 'booklet' ? 12 : 4)),
    [selectedProducts, products, exportMode]
  );

  const bookletSections = useMemo(
    () =>
      buildBookletSectionPages(effectiveProducts, {
        groupByCategory,
        cardsPerPage,
        mappings,
      }),
    [effectiveProducts, groupByCategory, cardsPerPage, mappings]
  );

  const totalBookletPages = (includeCover ? 1 : 0) + Math.max(1, bookletSections.length);

  useEffect(() => {
    setBookletPreviewPage((p) => Math.max(0, Math.min(p, totalBookletPages - 1)));
  }, [totalBookletPages]);

  // Live preview render (single flyer OR active booklet page)
  useEffect(() => {
    if (!isOpen) return;
    let active = true;

    if (exportMode === 'flyer') {
      renderPromoFlyerToCanvas({
        layout,
        themeId,
        headline,
        subtitle,
        storeProfile,
        products: effectiveProducts.slice(0, 9),
        mappings,
      })
        .then((canvas) => {
          if (active) setPreviewUrl(canvas.toDataURL('image/png'));
        })
        .catch(() => {});
    } else {
      const renderBookletPreview = async () => {
        let logoImg: HTMLImageElement | null = null;
        if (storeProfile.logoDataUrl) {
          logoImg = await new Promise<HTMLImageElement | null>((res) => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => res(img);
            img.onerror = () => res(null);
            img.src = storeProfile.logoDataUrl!;
          });
        }
        const opts = {
          themeId,
          headline,
          subtitle,
          storeProfile,
          products: effectiveProducts,
          mappings,
          includeCover,
          groupByCategory,
          cardsPerPage,
          pageSize: bookletPageSize,
        };
        const productImagesById = new Map<string, HTMLImageElement | null>();
        await Promise.all(
          effectiveProducts.slice(0, 24).map(async (item) => {
            const src = item.product_image || item.imageUrl || item['صورة المنتج'] || '';
            if (src) {
              const img = await new Promise<HTMLImageElement | null>((res) => {
                const el = new Image();
                el.crossOrigin = 'anonymous';
                el.onload = () => res(el);
                el.onerror = () => res(null);
                el.src = String(src);
              });
              productImagesById.set(item.id, img);
            }
          })
        );
        const safeSections =
          bookletSections.length > 0
            ? bookletSections
            : [{ categoryTitle: 'العروض المختارة', items: effectiveProducts }];

        const canvas =
          includeCover && bookletPreviewPage === 0
            ? await renderBookletCoverCanvas(opts, logoImg, productImagesById)
            : await renderBookletSectionCanvas(
                safeSections[includeCover ? Math.max(0, bookletPreviewPage - 1) : bookletPreviewPage] || safeSections[0],
                bookletPreviewPage + 1,
                totalBookletPages,
                opts,
                logoImg,
                productImagesById
              );
        if (active) setPreviewUrl(canvas.toDataURL('image/jpeg', 0.88));
      };
      void renderBookletPreview().catch(() => {});
    }

    return () => {
      active = false;
    };
  }, [
    isOpen,
    exportMode,
    layout,
    themeId,
    headline,
    subtitle,
    storeProfile,
    effectiveProducts,
    mappings,
    includeCover,
    groupByCategory,
    cardsPerPage,
    bookletPreviewPage,
    bookletSections,
    totalBookletPages,
  ]);

  if (!isOpen) return null;

  const maxLimit = exportMode === 'booklet' ? 60 : 9;

  const loadFromQueue = () => {
    const ids = Object.keys(printQueue)
      .filter((id) => printQueue[id] > 0 && productById.has(id))
      .slice(0, maxLimit);
    if (ids.length > 0) setSelectedIds(ids);
  };

  const loadDiscounted = () => {
    const ids = products
      .filter((p) => {
        const cur = parseFloat(String(p.price ?? p['السعر'] ?? 0));
        const old = parseFloat(String(p.old_price ?? p['السعر السابق'] ?? 0));
        return old > 0 && cur > 0 && old > cur;
      })
      .slice(0, maxLimit)
      .map((p) => p.id);
    if (ids.length > 0) setSelectedIds(ids);
  };

  const toggleProduct = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length >= maxLimit) return [...prev.slice(1), id];
      return [...prev, id];
    });
  };

  const handleDownloadBookletPdf = async () => {
    if (pdfExporting) return;
    setPdfExporting(true);
    setPdfProgress({ cur: 0, total: totalBookletPages });
    try {
      const { blob, totalPages } = await exportBookletPdf({
        themeId,
        headline,
        subtitle,
        storeProfile,
        products: effectiveProducts,
        mappings,
        includeCover,
        groupByCategory,
        cardsPerPage,
        pageSize: bookletPageSize,
        onProgress: (cur, total) => setPdfProgress({ cur, total }),
      });
      const stamp = new Date().toISOString().slice(0, 10);
      const sizeTag = bookletPageSize === 'a5' ? 'HalfA4' : 'FullA4';
      downloadFile(blob, `Promo_Booklet_${sizeTag}_${totalPages}Pages_${stamp}.pdf`, 'application/pdf');
    } catch {
      alert('تعذر إنشاء مجلة العروض PDF');
    } finally {
      setPdfExporting(false);
    }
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

  const [brochureSavedNotice, setBrochureSavedNotice] = useState<boolean>(false);

  const applyParsedBrochure = (parsed: ParsedBrochureResult) => {
    if (parsed.storeName) {
      setStoreProfile((prev) => ({ ...prev, storeName: parsed.storeName! }));
    }
    if (parsed.brochureType) {
      setHeadline(`${parsed.storeName ? `${parsed.storeName} • ` : ''}عروض ${parsed.brochureType}`);
    }
    if (parsed.promoPeriod) {
      setSubtitle(parsed.promoPeriod);
    }
    setBrochureProducts(parsed.products);
    setBrochureSavedNotice(false);
    setSelectedIds(parsed.products.slice(0, 60).map((p) => p.id));
    if (parsed.products.length > 9) {
      setExportMode('booklet');
      setGroupByCategory(true);
    }
  };

  useEffect(() => {
    if (isOpen && initialBrochure) {
      applyParsedBrochure(initialBrochure);
      onClearInitialBrochure?.();
    }
  }, [isOpen, initialBrochure]);

  const handleImportBrochureJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      const text = await file.text();
      applyParsedBrochure(parseBrochureJsonText(text));
    } catch (err: any) {
      alert(err?.message || 'تعذر قراءة ملف JSON');
    }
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
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-slate-950/70">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-rose-500/15 text-rose-600 dark:text-rose-400 flex items-center justify-center">
              {exportMode === 'booklet' ? <BookOpen className="w-5 h-5" /> : <ImageIcon className="w-5 h-5" />}
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-black text-slate-900 dark:text-white flex items-center gap-2">
                <span>
                  {exportMode === 'booklet'
                    ? 'مولّد مجلة العروض الأسبوعية (PDF A4)'
                    : 'مولّد بوستر العروض الأسبوعية للواتساب والسناب'}
                </span>
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {exportMode === 'booklet'
                  ? 'اختر حتى 60 صنفاً لتوليد كتيب عروض متعدد الصفحات بالغلاف والأقسام جاهزاً للواتساب'
                  : 'اختر حتى 9 أصناف ليُصمّم البوستر تلقائياً بشعار متجرك وأسعار قبل وبعد'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center bg-slate-200/80 dark:bg-slate-800 p-1 rounded-xl border border-slate-300 dark:border-slate-700 text-xs font-bold">
              <button
                type="button"
                onClick={() => setExportMode('flyer')}
                className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-all ${
                  exportMode === 'flyer'
                    ? 'bg-white dark:bg-slate-900 text-rose-600 dark:text-rose-400 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <ImageIcon className="w-3.5 h-3.5" />
                <span>بوستر صورة</span>
              </button>
              <button
                type="button"
                onClick={() => setExportMode('booklet')}
                className={`px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition-all ${
                  exportMode === 'booklet'
                    ? 'bg-white dark:bg-slate-900 text-brand-600 dark:text-brand-400 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>مجلة PDF متعددة</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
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

            {/* Layout OR Booklet Options */}
            {exportMode === 'flyer' ? (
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
                      { id: 'half_a4', label: 'نصف A4 للتوزيع', sub: '148×210 مم' },
                      { id: 'full_a4', label: 'A4 كامل للتوزيع', sub: '210×297 مم' },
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
            ) : (
              <div className="p-3 rounded-xl bg-brand-50/60 dark:bg-brand-950/20 border border-brand-200 dark:border-brand-800/60 space-y-2.5">
                <div className="flex items-center justify-between text-xs font-bold text-brand-900 dark:text-brand-200">
                  <span>إعدادات نشرة / مجلة التوزيع</span>
                  <span className="px-2 py-0.5 rounded-full bg-brand-600 text-white text-[10px]">
                    {totalBookletPages} صفحات
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5 text-xs">
                  {(
                    [
                      { id: 'a4', label: 'حجم A4 كامل (210×297 مم)' },
                      { id: 'a5', label: 'حجم نص A4 للتوزيع (148×210)' },
                    ] as const
                  ).map((sz) => (
                    <button
                      key={sz.id}
                      type="button"
                      onClick={() => setBookletPageSize(sz.id)}
                      className={`py-1.5 px-2 rounded-lg font-bold border text-[11px] transition-colors ${
                        bookletPageSize === sz.id
                          ? 'bg-brand-600 text-white border-brand-500'
                          : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      {sz.label}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-3 text-xs">
                  <label className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeCover}
                      onChange={(e) => setIncludeCover(e.target.checked)}
                      className="rounded border-slate-300 text-brand-600"
                    />
                    <span>صفحة غلاف رسمية</span>
                  </label>
                  <label className="flex items-center gap-1.5 font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={groupByCategory}
                      onChange={(e) => setGroupByCategory(e.target.checked)}
                      className="rounded border-slate-300 text-brand-600"
                    />
                    <span>تقسيم حسب الأقسام</span>
                  </label>
                </div>
                <div className="flex items-center justify-between text-xs pt-1">
                  <span className="text-slate-600 dark:text-slate-400 font-semibold">عدد الأصناف بكل صفحة:</span>
                  <div className="flex gap-1.5">
                    {([6, 8] as const).map((n) => (
                      <button
                        key={n}
                        type="button"
                        onClick={() => setCardsPerPage(n)}
                        className={`px-3 py-1 rounded-lg font-mono font-bold border ${
                          cardsPerPage === n
                            ? 'bg-brand-600 text-white border-brand-500'
                            : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                        }`}
                      >
                        {n} أصناف
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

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
                  الأصناف ({selectedProducts.length}/{maxLimit})
                </span>
                <div className="flex items-center gap-1 flex-wrap">
                  <input
                    ref={jsonInputRef}
                    type="file"
                    accept=".json,application/json"
                    onChange={handleImportBrochureJson}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => jsonInputRef.current?.click()}
                    className="px-2 py-1 rounded-lg bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 text-[10px] font-bold flex items-center gap-1 hover:bg-indigo-500/25"
                    title="استيراد ملف عروض بصيغة JSON (sections / items)"
                  >
                    <FileJson className="w-3 h-3" />
                    <span>استيراد JSON</span>
                  </button>
                  {brochureProducts.length > 0 && onAddBrochureToCatalog && (
                    <button
                      type="button"
                      onClick={() => {
                        onAddBrochureToCatalog(brochureProducts);
                        setBrochureSavedNotice(true);
                        window.setTimeout(() => setBrochureSavedNotice(false), 2500);
                      }}
                      className="px-2 py-1 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-bold flex items-center gap-1 hover:bg-emerald-500/25"
                      title="إضافة أصناف البروشور المستوردة إلى قائمة الأصناف الرئيسية"
                    >
                      {brochureSavedNotice ? <Check className="w-3 h-3" /> : <Plus className="w-3 h-3" />}
                      <span>{brochureSavedNotice ? 'تم الحفظ' : 'حفظ بالقائمة'}</span>
                    </button>
                  )}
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
              {exportMode === 'flyer' ? (
                <>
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
                </>
              ) : (
                <>
                  <div className="flex items-center gap-1.5 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-2 py-1 text-xs font-bold">
                    <button
                      type="button"
                      disabled={bookletPreviewPage <= 0}
                      onClick={() => setBookletPreviewPage((p) => Math.max(0, p - 1))}
                      className="p-1 text-slate-600 dark:text-slate-300 disabled:opacity-30"
                      title="الصفحة السابقة"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                    <span className="px-2 font-mono text-slate-700 dark:text-slate-200">
                      صفحة {bookletPreviewPage + 1} / {totalBookletPages}
                    </span>
                    <button
                      type="button"
                      disabled={bookletPreviewPage >= totalBookletPages - 1}
                      onClick={() => setBookletPreviewPage((p) => Math.min(totalBookletPages - 1, p + 1))}
                      className="p-1 text-slate-600 dark:text-slate-300 disabled:opacity-30"
                      title="الصفحة التالية"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                  </div>

                  <button
                    type="button"
                    disabled={pdfExporting}
                    onClick={() => void handleDownloadBookletPdf()}
                    className="px-5 py-2.5 rounded-xl bg-gradient-to-r from-rose-600 to-amber-600 hover:from-rose-500 hover:to-amber-500 disabled:opacity-60 text-white font-bold text-xs sm:text-sm flex items-center gap-2 shadow-md transition-all"
                  >
                    {pdfExporting ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <FileDown className="w-4 h-4" />
                    )}
                    <span>
                      {pdfExporting
                        ? `جاري إنشاء PDF (${pdfProgress.cur}/${pdfProgress.total})...`
                        : `تحميل مجلة العروض PDF (${totalBookletPages} صفحات)`}
                    </span>
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
