import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Search,
  X,
  Printer,
  ShoppingCart,
  DollarSign,
  Camera,
  Check,
  Edit3,
  Barcode,
  Loader2,
  AlertCircle,
  Plus,
  Minus,
  Layers,
} from 'lucide-react';
import { PageConfig, ProductItem, TagTemplate, FieldMapping } from '../types';
import { copyTagAsPngToClipboard, resolveElementText } from '../utils/tagRenderer';
import { safeGetItem } from '../utils/storage';
import {
  buildTsplBatchBase64,
  buildZplBatch,
  fetchPrintersWithSource,
  LocalPrinterInfo,
  resolveEffectiveProtocol,
  sendRawZplToPrinter,
} from '../utils/zplExporter';
import { SaudiRiyalIcon } from './SaudiRiyalIcon';

interface QuickSearchModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: ProductItem[];
  template: TagTemplate;
  mappings: FieldMapping[];
  printQueue: Record<string, number>;
  onAddToPrintQueue: (productId: string, qty?: number) => void;
  onSelectProductIndex: (index: number) => void;
  onOpenQuickPriceEditor: (index: number) => void;
}

interface IndexedProduct {
  index: number;
  item: ProductItem;
  name: string;
  price: string;
  oldPrice: string;
  barcode: string;
  unit: string;
  normName: string;
  normBarcode: string;
  searchBlob: string;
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

function readField(item: ProductItem, fieldName: string, mappings: FieldMapping[]): string {
  return resolveElementText(
    {
      id: `__qs_${fieldName}`,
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

function loadThermalPageConfig(template: TagTemplate): PageConfig {
  const defaultCfg: PageConfig = {
    pageSize: 'Label_60x40',
    orientation: template.widthMm >= template.heightMm ? 'landscape' : 'portrait',
    widthMm: Math.min(template.widthMm || 60, template.heightMm || 40),
    heightMm: Math.max(template.widthMm || 60, template.heightMm || 40),
    margins: { top: 0, bottom: 0, left: 0, right: 0 },
    printerType: 'thermal_label',
    labelLanguage: 'auto',
    thermalMonochrome: true,
    thermalDarkness: 18,
    printDpi: 203,
    thermalDpiExplicit: false,
    printRotation: 0,
    printOffsetXMm: 0,
    printOffsetYMm: 0,
  };

  try {
    const raw = safeGetItem('pricetag_printer_config');
    if (!raw) return defaultCfg;
    const parsed = JSON.parse(raw) as PageConfig;
    const printDpi: 203 | 300 =
      parsed.printDpi === 300 && !parsed.thermalDpiExplicit
        ? 203
        : parsed.printDpi === 300
          ? 300
          : 203;
    const widthMm = parsed.widthMm || defaultCfg.widthMm;
    const heightMm = parsed.heightMm || defaultCfg.heightMm;
    return {
      ...defaultCfg,
      ...parsed,
      printerType: 'thermal_label',
      widthMm,
      heightMm,
      printDpi,
      margins: parsed.margins || { top: 0, bottom: 0, left: 0, right: 0 },
    };
  } catch {
    return defaultCfg;
  }
}

export const QuickSearchModal: React.FC<QuickSearchModalProps> = ({
  isOpen,
  onClose,
  products,
  template,
  mappings,
  printQueue,
  onAddToPrintQueue,
  onSelectProductIndex,
  onOpenQuickPriceEditor,
}) => {
  const [query, setQuery] = useState('');
  const [activePos, setActivePos] = useState(0);
  const [copyCount, setCopyCount] = useState(1);
  const [printers, setPrinters] = useState<LocalPrinterInfo[]>([]);
  const [selectedPrinter, setSelectedPrinter] = useState<string>('');
  const [actionStatus, setActionStatus] = useState<{
    type: 'idle' | 'working' | 'success' | 'error';
    message?: string;
  }>({ type: 'idle' });
  const [pngStatus, setPngStatus] = useState<'idle' | 'copying' | 'copied' | 'downloaded'>('idle');

  const inputRef = useRef<HTMLInputElement>(null);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Pre-build normalized search index once when catalog or mappings change (fast across 25k+ SKUs)
  const indexedProducts = useMemo<IndexedProduct[]>(() => {
    return products.map((item, index) => {
      const name = readField(item, 'product_name', mappings) || `صنف #${index + 1}`;
      const price = readField(item, 'price', mappings);
      const oldPrice = readField(item, 'old_price', mappings);
      const barcode = readField(item, 'barcode', mappings);
      const unit = readField(item, 'unit', mappings);
      const normName = normalizeArabic(name);
      const normBarcode = barcode.trim().toLowerCase();
      return {
        index,
        item,
        name,
        price,
        oldPrice,
        barcode,
        unit,
        normName,
        normBarcode,
        searchBlob: `${normName} ${normBarcode} ${normalizeArabic(unit)} ${price.toLowerCase()}`,
      };
    });
  }, [products, mappings]);

  // Filter top 25 matches instantaneously
  const results = useMemo<IndexedProduct[]>(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      // Show queued / recently updated items first, then first entries
      const queued: IndexedProduct[] = [];
      const rest: IndexedProduct[] = [];
      for (let i = 0; i < indexedProducts.length; i++) {
        const entry = indexedProducts[i];
        if (printQueue[entry.item.id] > 0 || entry.item.priceUpdatedAt) {
          queued.push(entry);
        } else if (rest.length < 20) {
          rest.push(entry);
        }
        if (queued.length >= 20) break;
      }
      return [...queued, ...rest].slice(0, 20);
    }

    const normQuery = normalizeArabic(trimmed);
    const terms = normQuery.split(/\s+/).filter(Boolean);
    if (terms.length === 0) return indexedProducts.slice(0, 20);

    const exactBarcode: IndexedProduct[] = [];
    const prefixMatches: IndexedProduct[] = [];
    const containsMatches: IndexedProduct[] = [];
    const MAX_RESULTS = 25;

    for (let i = 0; i < indexedProducts.length; i++) {
      const entry = indexedProducts[i];
      let matched = true;
      for (let t = 0; t < terms.length; t++) {
        if (!entry.searchBlob.includes(terms[t])) {
          matched = false;
          break;
        }
      }
      if (!matched) continue;

      if (entry.normBarcode && entry.normBarcode === normQuery) {
        exactBarcode.push(entry);
      } else if (
        entry.normName.startsWith(normQuery) ||
        (entry.normBarcode && entry.normBarcode.startsWith(normQuery))
      ) {
        prefixMatches.push(entry);
      } else if (exactBarcode.length + prefixMatches.length + containsMatches.length < MAX_RESULTS * 2) {
        containsMatches.push(entry);
      }

      if (exactBarcode.length >= MAX_RESULTS) break;
    }

    return [...exactBarcode, ...prefixMatches, ...containsMatches].slice(0, MAX_RESULTS);
  }, [query, indexedProducts, printQueue]);

  // Focus input & load available printers when opened
  useEffect(() => {
    if (!isOpen) return;
    setActionStatus({ type: 'idle' });
    setPngStatus('idle');
    setActivePos(0);
    setCopyCount(1);

    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 30);

    fetchPrintersWithSource()
      .then(({ printers: list }) => {
        setPrinters(list);
        const cfg = loadThermalPageConfig(template);
        const preferred =
          (cfg.printerName && list.find((p) => p.name === cfg.printerName)?.name) ||
          list.find((p) => /xprinter|zebra|tsc|godex|bixolon|thermal|label|gp-/i.test(p.name))?.name ||
          list[0]?.name ||
          '';
        setSelectedPrinter(preferred);
      })
      .catch(() => {
        setPrinters([]);
      });

    return () => window.clearTimeout(timer);
  }, [isOpen, template]);

  // Keep activePos inside current results range
  useEffect(() => {
    setActivePos((prev) => (results.length === 0 ? 0 : Math.min(prev, results.length - 1)));
  }, [results.length]);

  // Scroll selected row into view smoothly
  useEffect(() => {
    rowRefs.current[activePos]?.scrollIntoView({ block: 'nearest' });
  }, [activePos]);

  const activeEntry = results[activePos] || null;

  const handleQueueItem = () => {
    if (!activeEntry) return;
    const count = Math.max(1, copyCount);
    onAddToPrintQueue(activeEntry.item.id, count);
    setActionStatus({
      type: 'success',
      message: `أُضيف للسلة (${count} ملصق)`,
    });
    window.setTimeout(() => setActionStatus({ type: 'idle' }), 1800);
  };

  const handleDirectPrint = async () => {
    if (!activeEntry) return;
    const printerName = selectedPrinter;
    if (!printerName) {
      setActionStatus({
        type: 'error',
        message: 'شغّل جسر الطباعة PriceTagPrintAgent أو اختر طابعة حرارية',
      });
      return;
    }

    setActionStatus({ type: 'working', message: 'جاري الإرسال للطابعة...' });
    try {
      const cfg = loadThermalPageConfig(template);
      const count = Math.max(1, Math.min(200, copyCount));
      const itemsToPrint: ProductItem[] = Array.from({ length: count }, () => activeEntry.item);
      const printerInfo = printers.find((p) => p.name === printerName);
      const protocol = resolveEffectiveProtocol(printerInfo, cfg.labelLanguage || 'auto');

      if (protocol === 'tspl') {
        const b64 = await buildTsplBatchBase64(template, itemsToPrint, mappings, cfg);
        await sendRawZplToPrinter(printerName, b64, 'base64');
      } else {
        const zpl = await buildZplBatch(template, itemsToPrint, mappings, cfg);
        await sendRawZplToPrinter(printerName, zpl, 'utf8');
      }

      setActionStatus({
        type: 'success',
        message: `تم إرسال ${count} ملصق إلى ${printerName}`,
      });
      window.setTimeout(() => setActionStatus({ type: 'idle' }), 2400);
    } catch (err) {
      setActionStatus({
        type: 'error',
        message: err instanceof Error ? err.message : 'تعذر الإرسال للطابعة الحرارية',
      });
    }
  };

  const handleCopyPng = async () => {
    if (!activeEntry || pngStatus === 'copying') return;
    setPngStatus('copying');
    try {
      const res = await copyTagAsPngToClipboard(template, activeEntry.item, mappings);
      setPngStatus(res);
      window.setTimeout(() => setPngStatus('idle'), 2000);
    } catch {
      setPngStatus('idle');
      setActionStatus({ type: 'error', message: 'تعذر تجهيز صورة البطاقة' });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (results.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActivePos((prev) => (prev + 1) % results.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActivePos((prev) => (prev - 1 + results.length) % results.length);
    } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void handleDirectPrint();
    } else if (e.key === 'Enter' && e.shiftKey) {
      e.preventDefault();
      if (activeEntry) {
        onClose();
        onOpenQuickPriceEditor(activeEntry.index);
      }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      handleQueueItem();
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-10 sm:pt-16 px-3 bg-slate-950/75 backdrop-blur-sm animate-fadeIn"
      dir="rtl"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={handleKeyDown}
    >
      <div className="w-full max-w-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700/80 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[82vh]">
        {/* Top Search Input */}
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60">
          <Search className="w-5 h-5 text-brand-500 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActivePos(0);
            }}
            placeholder={`بحث فوري بالاسم أو الباركود أو السعر (${products.length.toLocaleString()} صنف)...`}
            className="flex-1 bg-transparent text-slate-900 dark:text-white placeholder:text-slate-400 text-sm sm:text-base font-medium outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white rounded-lg"
              title="مسح البحث"
            >
              <X className="w-4 h-4" />
            </button>
          )}
          <span className="hidden sm:inline-flex items-center px-2 py-0.5 text-[10px] font-mono font-bold text-slate-500 dark:text-slate-400 bg-slate-200/70 dark:bg-slate-800 rounded border border-slate-300 dark:border-slate-700">
            ESC
          </span>
          <button
            type="button"
            onClick={onClose}
            className="sm:hidden p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-white rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Results List */}
        <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
          {results.length === 0 ? (
            <div className="py-12 px-4 text-center text-slate-400">
              <Search className="w-10 h-10 mx-auto mb-2 opacity-30" />
              <p className="text-sm font-bold text-slate-600 dark:text-slate-300">
                لا توجد أصناف مطابقة لـ "{query}"
              </p>
              <p className="text-xs mt-1">جرّب جزءاً من اسم الصنف أو امسح الباركود مباشرة</p>
            </div>
          ) : (
            results.map((entry, idx) => {
              const isSelected = idx === activePos;
              const queuedQty = printQueue[entry.item.id] || 0;
              return (
                <button
                  key={`${entry.item.id}_${entry.index}`}
                  ref={(el) => {
                    rowRefs.current[idx] = el;
                  }}
                  type="button"
                  onClick={() => setActivePos(idx)}
                  onDoubleClick={() => {
                    onClose();
                    onOpenQuickPriceEditor(entry.index);
                  }}
                  className={`w-full px-4 py-2.5 flex items-center justify-between gap-3 text-right transition-colors ${
                    isSelected
                      ? 'bg-brand-50 dark:bg-brand-500/15 border-r-4 border-brand-500'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/50 border-r-4 border-transparent'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold text-slate-800 dark:text-slate-100 truncate max-w-[360px]">
                        {entry.name}
                      </span>
                      {entry.unit && (
                        <span className="px-1.5 py-0.5 text-[10px] font-bold rounded bg-slate-200/70 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          {entry.unit}
                        </span>
                      )}
                      {queuedQty > 0 && (
                        <span className="px-1.5 py-0.5 text-[10px] font-bold rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                          في السلة ({queuedQty})
                        </span>
                      )}
                    </div>
                    {entry.barcode && (
                      <div className="flex items-center gap-1 mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                        <Barcode className="w-3 h-3 opacity-70" />
                        <span>{entry.barcode}</span>
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {entry.oldPrice && (
                      <span className="text-xs font-mono text-slate-400 line-through">
                        {entry.oldPrice}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 font-mono font-black text-sm border border-emerald-500/20">
                      <span>{entry.price || '0'}</span>
                      <SaudiRiyalIcon className="w-3.5 h-3.5" />
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Sticky Active Item Action Bar */}
        {activeEntry && (
          <div className="border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/90 p-3 space-y-2.5">
            {/* Status Alert */}
            {actionStatus.type !== 'idle' && actionStatus.message && (
              <div
                className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-2 ${
                  actionStatus.type === 'error'
                    ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300 border border-rose-500/30'
                    : actionStatus.type === 'success'
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
                      : 'bg-brand-500/15 text-brand-700 dark:text-brand-300 border border-brand-500/30'
                }`}
              >
                {actionStatus.type === 'working' && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
                {actionStatus.type === 'success' && <Check className="w-3.5 h-3.5 shrink-0" />}
                {actionStatus.type === 'error' && <AlertCircle className="w-3.5 h-3.5 shrink-0" />}
                <span className="truncate">{actionStatus.message}</span>
              </div>
            )}

            {/* Controls Row: Quantity + Printer Selector */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <span className="text-slate-500 dark:text-slate-400 font-bold flex items-center gap-1">
                  <Layers className="w-3.5 h-3.5" />
                  الكمية:
                </span>
                <div className="flex items-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setCopyCount((c) => Math.max(1, c - 1))}
                    className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <input
                    type="number"
                    min={1}
                    max={500}
                    value={copyCount}
                    onChange={(e) => setCopyCount(Math.max(1, parseInt(e.target.value, 10) || 1))}
                    className="w-11 text-center font-mono font-bold text-slate-800 dark:text-white bg-transparent outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setCopyCount((c) => Math.min(500, c + 1))}
                    className="p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </div>
              </div>

              {printers.length > 0 && (
                <select
                  value={selectedPrinter}
                  onChange={(e) => setSelectedPrinter(e.target.value)}
                  className="max-w-[230px] px-2.5 py-1 rounded-lg text-xs font-medium bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 outline-none truncate"
                  title="الطابعة الحرارية للطباعة المباشرة"
                >
                  {printers.map((p) => (
                    <option key={p.name} value={p.name}>
                      🖨️ {p.name}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleQueueItem}
                className="flex-1 min-w-[115px] py-2 px-3 rounded-xl bg-amber-500 hover:bg-amber-600 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-sm transition-colors"
                title="إضافة إلى سلة الطباعة (Enter)"
              >
                <ShoppingCart className="w-3.5 h-3.5" />
                <span>+ للسلة</span>
              </button>

              <button
                type="button"
                onClick={() => void handleDirectPrint()}
                disabled={actionStatus.type === 'working'}
                className="flex-1 min-w-[125px] py-2 px-3 rounded-xl bg-brand-600 hover:bg-brand-500 disabled:opacity-60 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-sm transition-colors"
                title="طباعة فورية على الطابعة الحرارية (Ctrl+Enter)"
              >
                <Printer className="w-3.5 h-3.5" />
                <span>طباعة مباشرة</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenQuickPriceEditor(activeEntry.index);
                }}
                className="py-2 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center justify-center gap-1.5 shadow-sm transition-colors"
                title="تعديل سعر هذا الصنف (Shift+Enter)"
              >
                <DollarSign className="w-3.5 h-3.5" />
                <span>تعديل السعر</span>
              </button>

              <button
                type="button"
                onClick={() => void handleCopyPng()}
                disabled={pngStatus === 'copying'}
                className={`py-2 px-3 rounded-xl font-bold text-xs flex items-center justify-center gap-1.5 border transition-colors ${
                  pngStatus === 'copied' || pngStatus === 'downloaded'
                    ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                    : 'bg-white dark:bg-slate-900 hover:bg-indigo-500/10 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                }`}
                title="نسخ البطاقة كصورة جاهزة للواتساب"
              >
                {pngStatus === 'copied' || pngStatus === 'downloaded' ? (
                  <Check className="w-3.5 h-3.5" />
                ) : (
                  <Camera className="w-3.5 h-3.5" />
                )}
                <span>
                  {pngStatus === 'copying'
                    ? 'جاري...'
                    : pngStatus === 'copied'
                      ? 'تم النسخ ✓'
                      : pngStatus === 'downloaded'
                        ? 'تم التنزيل ✓'
                        : 'صورة PNG'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  onSelectProductIndex(activeEntry.index);
                  onClose();
                }}
                className="py-2 px-2.5 rounded-xl bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold text-xs flex items-center justify-center gap-1 transition-colors"
                title="معاينة الصنف داخل المصمم"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>بالمصمم</span>
              </button>
            </div>

            {/* Subtle Keyboard Legend */}
            <div className="hidden sm:flex items-center justify-between text-[10px] text-slate-400 pt-0.5">
              <span>↑↓ للتنقل • Enter إضافة للسلة • Shift+Enter تعديل السعر • Ctrl+Enter طباعة فورية</span>
              <span className="font-mono">Ctrl + K</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
