import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  ScanBarcode,
  Printer,
  ShoppingCart,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  Volume2,
  VolumeX,
  Search,
} from 'lucide-react';
import { FieldMapping, PageConfig, ProductItem, TagTemplate } from '../types';
import { safeGetItem } from '../utils/storage';
import {
  buildTsplBatchBase64,
  buildZplBatch,
  fetchPrintersWithSource,
  LocalPrinterInfo,
  PrintBridgeStatus,
  resolveEffectiveProtocol,
  sendRawZplToPrinter,
} from '../utils/zplExporter';
import { renderTagToCanvas, withOldPriceVisibility } from '../utils/tagRenderer';
import { SaudiRiyalIcon } from './SaudiRiyalIcon';

interface ScanPrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: ProductItem[];
  template: TagTemplate;
  mappings: FieldMapping[];
  printQueue: Record<string, number>;
  onAddToPrintQueue: (productId: string, qty?: number) => void;
  onOpenPrintQueue: () => void;
}

interface ScanLogEntry {
  id: string;
  time: string;
  name: string;
  barcode: string;
  price: string;
  copies: number;
  action: 'printed' | 'queued' | 'error';
  detail?: string;
}

function playBeep(success: boolean) {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = success ? 1040 : 280;
    gain.gain.value = 0.08;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (success ? 0.09 : 0.22));
  } catch {
    // Ignore audio restriction errors
  }
}

export const ScanPrintModal: React.FC<ScanPrintModalProps> = ({
  isOpen,
  onClose,
  products,
  template,
  mappings,
  printQueue,
  onAddToPrintQueue,
  onOpenPrintQueue,
}) => {
  const [scanInput, setScanInput] = useState('');
  const [scanMode, setScanMode] = useState<'print_now' | 'add_to_queue'>('print_now');
  const [copies, setCopies] = useState<number>(1);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);
  const [lastMatched, setLastMatched] = useState<ProductItem | null>(null);
  const [lastPreviewUrl, setLastPreviewUrl] = useState<string>('');
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [scanLog, setScanLog] = useState<ScanLogEntry[]>([]);
  const [busy, setBusy] = useState<boolean>(false);

  const [printers, setPrinters] = useState<LocalPrinterInfo[]>([]);
  const [bridge, setBridge] = useState<PrintBridgeStatus>({ connected: false, source: 'none' });
  const [selectedPrinterName, setSelectedPrinterName] = useState<string>('');

  const inputRef = useRef<HTMLInputElement>(null);

  const pageConfig = useMemo<PageConfig>(() => {
    try {
      const saved = safeGetItem('pricetag_printer_config');
      if (saved) {
        const parsed = JSON.parse(saved);
        const isSavedLabel =
          parsed &&
          (String(parsed.pageSize || '').startsWith('Label_') ||
            parsed.printerType === 'thermal_label');
        if (isSavedLabel && parsed.widthMm && parsed.heightMm) {
          const safeDpi =
            parsed.printDpi === 300 && !parsed.thermalDpiExplicit ? 203 : parsed.printDpi || 203;
          return { ...parsed, printDpi: safeDpi } as PageConfig;
        }
      }
    } catch {}
    return {
      pageSize: 'Label_60x40',
      orientation: 'landscape',
      widthMm: 40,
      heightMm: 60,
      margins: { top: 0, bottom: 0, left: 0, right: 0 },
      printerType: 'thermal_label',
      thermalMonochrome: true,
      printDpi: 203,
      thermalDarkness: 22,
    };
  }, [isOpen]);

  // O(1) barcode lookup map for 25k+ SKUs
  const barcodeMap = useMemo(() => {
    const map = new Map<string, ProductItem>();
    const bcCol = mappings.find((m) => m.templateField === 'barcode')?.fileColumn;
    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      const raw = String(
        (bcCol ? p[bcCol] : undefined) ?? p.barcode ?? p['الباركود'] ?? p['كود'] ?? ''
      )
        .trim()
        .toLowerCase();
      if (raw && !map.has(raw)) {
        map.set(raw, p);
      }
    }
    return map;
  }, [products, mappings]);

  // Quick manual suggestions when typing >= 2 chars
  const suggestions = useMemo(() => {
    const q = scanInput.trim().toLowerCase();
    if (q.length < 2) return [];
    const results: ProductItem[] = [];
    for (let i = 0; i < products.length && results.length < 8; i++) {
      const p = products[i];
      const name = String(p.product_name || p['اسم المنتج'] || '').toLowerCase();
      const bc = String(p.barcode || p['الباركود'] || '').toLowerCase();
      if (bc.includes(q) || name.includes(q)) {
        results.push(p);
      }
    }
    return results;
  }, [scanInput, products]);

  const loadPrinters = async () => {
    try {
      const res = await fetchPrintersWithSource();
      setBridge(res.bridge);
      setPrinters(res.printers);
      if (res.printers.length > 0) {
        const savedName = pageConfig.printerName;
        const foundSaved = savedName && res.printers.find((p) => p.name === savedName);
        const preferred = foundSaved || res.printers.find((p) => p.isLabel || p.isZpl) || res.printers[0];
        if (preferred) setSelectedPrinterName(preferred.name);
      }
    } catch {
      setBridge({ connected: false, source: 'none' });
    }
  };

  useEffect(() => {
    if (isOpen) {
      loadPrinters();
      setStatusMsg(null);
      setTimeout(() => inputRef.current?.focus(), 80);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const selectedPrinterObj = printers.find((p) => p.name === selectedPrinterName);

  const renderPreviewFor = async (item: ProductItem) => {
    try {
      const cleanTpl = withOldPriceVisibility(template, template.showOldPrice !== false);
      const canvas = await renderTagToCanvas(cleanTpl, item, mappings, 150, {
        thermalMonochrome: Boolean(pageConfig.thermalMonochrome),
      });
      setLastPreviewUrl(canvas.toDataURL('image/png'));
    } catch {}
  };

  const processMatchedItem = async (item: ProductItem) => {
    const name = String(item.product_name || item['اسم المنتج'] || 'صنف');
    const barcode = String(item.barcode || item['الباركود'] || '-');
    const price = String(item.price || item['السعر'] || '0');
    const timeStr = new Date().toLocaleTimeString('ar-SA', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    setLastMatched(item);
    renderPreviewFor(item);

    if (scanMode === 'add_to_queue') {
      onAddToPrintQueue(item.id, copies);
      if (soundEnabled) playBeep(true);
      setStatusMsg({
        type: 'success',
        text: `🛒 تمت إضافة "${name}" (${copies} ملصق) إلى سلة الطباعة`,
      });
      setScanLog((prev) => [
        { id: `${Date.now()}`, time: timeStr, name, barcode, price, copies, action: 'queued' },
        ...prev.slice(0, 14),
      ]);
      return;
    }

    // Direct print immediately via Print Agent or Vite local bridge
    const targetPrinter = selectedPrinterName || selectedPrinterObj?.name;
    if (!targetPrinter) {
      if (soundEnabled) playBeep(false);
      onAddToPrintQueue(item.id, copies);
      setStatusMsg({
        type: 'info',
        text: `⚠️ لم تتصل طابعة مباشرة — تمت إضافة "${name}" للسلة تلقائياً للطباعة لاحقاً`,
      });
      setScanLog((prev) => [
        { id: `${Date.now()}`, time: timeStr, name, barcode, price, copies, action: 'queued' },
        ...prev.slice(0, 14),
      ]);
      return;
    }

    setBusy(true);
    try {
      const batchItems = Array.from({ length: copies }, () => item);
      const cleanTpl = withOldPriceVisibility(template, template.showOldPrice !== false);
      const protocol = resolveEffectiveProtocol(selectedPrinterObj, pageConfig.labelLanguage);
      if (protocol === 'tspl') {
        const b64 = await buildTsplBatchBase64(cleanTpl, batchItems, mappings, pageConfig);
        await sendRawZplToPrinter(targetPrinter, b64, 'base64');
      } else {
        const zpl = await buildZplBatch(cleanTpl, batchItems, mappings, pageConfig);
        await sendRawZplToPrinter(targetPrinter, zpl, 'utf8');
      }
      if (soundEnabled) playBeep(true);
      setStatusMsg({
        type: 'success',
        text: `🖨️ تمت طباعة "${name}" (${copies} ملصق) مباشرة على "${targetPrinter}"`,
      });
      setScanLog((prev) => [
        { id: `${Date.now()}`, time: timeStr, name, barcode, price, copies, action: 'printed' },
        ...prev.slice(0, 14),
      ]);
    } catch (err: any) {
      if (soundEnabled) playBeep(false);
      setStatusMsg({
        type: 'error',
        text: `❌ فشل الطباعة المباشرة: ${err?.message || 'تحقق من توصيل الطابعة وبرنامج الطباعة المساعد'}`,
      });
      setScanLog((prev) => [
        {
          id: `${Date.now()}`,
          time: timeStr,
          name,
          barcode,
          price,
          copies,
          action: 'error',
          detail: err?.message,
        },
        ...prev.slice(0, 14),
      ]);
    } finally {
      setBusy(false);
      setTimeout(() => inputRef.current?.focus(), 40);
    }
  };

  const handleScanSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const raw = scanInput.trim().toLowerCase();
    if (!raw) return;

    const exact = barcodeMap.get(raw) || suggestions[0];
    setScanInput('');

    if (!exact) {
      if (soundEnabled) playBeep(false);
      setStatusMsg({
        type: 'error',
        text: `لم يتم العثور على صنف بالباركود "${raw}"`,
      });
      setTimeout(() => inputRef.current?.focus(), 30);
      return;
    }

    await processMatchedItem(exact);
  };

  const queueCount = Object.keys(printQueue).length;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-sm animate-fadeIn">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-4xl max-h-[92vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950/70">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
              <ScanBarcode className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                وضع المسح والطباعة الفورية (سكانر الباركود USB)
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                امسح باركود أي صنف ليتم طباعته فوراً على الطابعة الحرارية أو إضافته لسلة الطباعة
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSoundEnabled((s) => !s)}
              className="p-2 rounded-lg text-slate-500 hover:bg-slate-200/70 dark:hover:bg-slate-800"
              title={soundEnabled ? 'كتم صوت التنبيه' : 'تفعيل صوت التنبيه'}
            >
              {soundEnabled ? <Volume2 className="w-4 h-4 text-emerald-500" /> : <VolumeX className="w-4 h-4" />}
            </button>

            {queueCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenPrintQueue();
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold shadow-sm"
              >
                <ShoppingCart className="w-3.5 h-3.5" />
                <span>السلة ({queueCount})</span>
              </button>
            )}

            <button
              onClick={onClose}
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Right Controls & Scanner Input */}
          <div className="lg:col-span-7 space-y-4">
            {/* Mode + Printer Status Row */}
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-1 bg-white dark:bg-slate-900 p-1 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold">
                <button
                  type="button"
                  onClick={() => {
                    setScanMode('print_now');
                    inputRef.current?.focus();
                  }}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors ${
                    scanMode === 'print_now'
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>طباعة فورية عند المسح</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setScanMode('add_to_queue');
                    inputRef.current?.focus();
                  }}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md transition-colors ${
                    scanMode === 'add_to_queue'
                      ? 'bg-amber-500 text-slate-950'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <ShoppingCart className="w-3.5 h-3.5" />
                  <span>إضافة للسلة فقط</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5 text-[11px]">
                {bridge.connected ? (
                  <select
                    value={selectedPrinterName}
                    onChange={(e) => setSelectedPrinterName(e.target.value)}
                    className="bg-white dark:bg-slate-900 border border-emerald-400/60 rounded-lg px-2 py-1 font-bold text-slate-800 dark:text-slate-100 max-w-[190px]"
                  >
                    {printers.map((p) => (
                      <option key={p.name} value={p.name}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="px-2 py-1 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 font-bold">
                    الطابعة المباشرة غير متصلة
                  </span>
                )}
                <button
                  type="button"
                  onClick={loadPrinters}
                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-brand-600"
                  title="تحديث الطابعات"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Scanner Input Form */}
            <form onSubmit={handleScanSubmit} className="space-y-3">
              <div className="relative">
                <ScanBarcode className="w-5 h-5 text-emerald-500 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={inputRef}
                  type="text"
                  autoFocus
                  value={scanInput}
                  onChange={(e) => setScanInput(e.target.value)}
                  placeholder="وجّه قارئ الباركود هنا (أو اكتب رقم الباركود / اسم الصنف + Enter)..."
                  className="w-full bg-white dark:bg-slate-950 border-2 border-emerald-500/70 focus:border-emerald-500 rounded-2xl pr-11 pl-24 py-3.5 text-sm font-bold text-slate-900 dark:text-white font-mono shadow-sm focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={busy || !scanInput.trim()}
                  className="absolute left-2 top-1/2 -translate-y-1/2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold transition-colors"
                >
                  {scanMode === 'print_now' ? 'طباعة' : 'إضافة'}
                </button>
              </div>

              {/* Manual Typeahead Suggestions */}
              {suggestions.length > 0 && (
                <div className="border border-slate-200 dark:border-slate-700 rounded-xl bg-white dark:bg-slate-950 shadow-lg max-h-48 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                  {suggestions.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setScanInput('');
                        processMatchedItem(item);
                      }}
                      className="w-full px-3.5 py-2 flex items-center justify-between text-right hover:bg-emerald-50 dark:hover:bg-emerald-950/30 transition-colors"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                          {item.product_name || item['اسم المنتج']}
                        </div>
                        <div className="text-[10px] font-mono text-slate-400">
                          {item.barcode || item['الباركود']}
                        </div>
                      </div>
                      <span className="text-xs font-black text-emerald-600 font-mono flex items-center gap-1">
                        {item.price || item['السعر']} <SaudiRiyalIcon />
                      </span>
                    </button>
                  ))}
                </div>
              )}

              {/* Copies Count Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-1">
                <span className="text-xs font-bold text-slate-700 dark:text-slate-300">
                  عدد النسخ عند كل مسحة:
                </span>
                <div className="flex items-center gap-1.5">
                  {[1, 2, 3, 5].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => {
                        setCopies(n);
                        inputRef.current?.focus();
                      }}
                      className={`px-2.5 py-1 rounded-lg text-xs font-mono font-bold border transition-colors ${
                        copies === n
                          ? 'bg-brand-600 text-white border-brand-500'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                      }`}
                    >
                      ×{n}
                    </button>
                  ))}
                </div>
              </div>
            </form>

            {/* Status Feedback */}
            {statusMsg && (
              <div
                className={`p-3 rounded-xl text-xs font-bold flex items-center gap-2 border ${
                  statusMsg.type === 'success'
                    ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                    : statusMsg.type === 'error'
                    ? 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
                    : 'bg-amber-50 dark:bg-amber-950/50 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
                }`}
              >
                {statusMsg.type === 'success' ? (
                  <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                ) : (
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                )}
                <span>{statusMsg.text}</span>
              </div>
            )}

            {/* Recent Scans Log */}
            <div className="space-y-1.5">
              <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 block">
                سجل المسح في هذه الجلسة ({scanLog.length}):
              </span>
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl max-h-44 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 bg-slate-50/50 dark:bg-slate-950/40">
                {scanLog.length === 0 ? (
                  <div className="py-6 text-center text-xs text-slate-400 flex items-center justify-center gap-1.5">
                    <Search className="w-3.5 h-3.5" />
                    <span>في انتظار مسح أول باركود...</span>
                  </div>
                ) : (
                  scanLog.map((entry) => (
                    <div key={entry.id} className="px-3 py-2 flex items-center justify-between text-xs gap-2">
                      <div className="min-w-0">
                        <div className="font-bold text-slate-800 dark:text-slate-100 truncate">
                          {entry.name}
                        </div>
                        <div className="text-[10px] text-slate-400 font-mono">
                          {entry.barcode} • {entry.time}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <span className="font-mono font-bold text-emerald-600 inline-flex items-center gap-0.5">
                          {entry.price} <SaudiRiyalIcon />
                        </span>
                        <span
                          className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${
                            entry.action === 'printed'
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                              : entry.action === 'queued'
                              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                              : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                          }`}
                        >
                          {entry.action === 'printed'
                            ? `طُبع ×${entry.copies}`
                            : entry.action === 'queued'
                            ? `بالسلة ×${entry.copies}`
                            : 'خطأ'}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Left Live Preview of Last Scanned Tag */}
          <div className="lg:col-span-5 flex flex-col items-center justify-center p-4 rounded-2xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
            <span className="text-xs font-bold text-slate-600 dark:text-slate-300 mb-3">
              معاينة آخر ملصق ممسوح
            </span>
            {lastMatched && lastPreviewUrl ? (
              <div className="space-y-3 flex flex-col items-center w-full">
                <img
                  src={lastPreviewUrl}
                  alt="Scanned Label"
                  className="max-w-full max-h-64 rounded-lg shadow-xl border border-slate-300 dark:border-slate-700 bg-white"
                />
                <div className="text-center text-xs space-y-0.5">
                  <div className="font-bold text-slate-900 dark:text-white">
                    {lastMatched.product_name || lastMatched['اسم المنتج']}
                  </div>
                  <div className="text-[11px] font-mono text-slate-500">
                    {lastMatched.barcode || lastMatched['الباركود'] || '-'}{' '}
                    {(lastMatched.unit || lastMatched['الوحدة']) &&
                      `• ${lastMatched.unit || lastMatched['الوحدة']}`}
                  </div>
                </div>

                {/* Sibling Unit Quick Action (e.g., حبة ↔ كرتون with matching product name) */}
                {(() => {
                  const baseName = String(lastMatched.product_name || lastMatched['اسم المنتج'] || '')
                    .trim()
                    .toLowerCase();
                  if (!baseName) return null;
                  const siblings = products
                    .filter((p) => {
                      if (p.id === lastMatched.id) return false;
                      const nm = String(p.product_name || p['اسم المنتج'] || '')
                        .trim()
                        .toLowerCase();
                      return nm === baseName;
                    })
                    .slice(0, 3);
                  if (siblings.length === 0) return null;
                  return (
                    <div className="w-full pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                      <span className="text-[10px] font-bold text-slate-500 dark:text-slate-400 block text-center">
                        وحدات أخرى لنفس الصنف (حبة / كرتون):
                      </span>
                      <div className="flex flex-col gap-1">
                        {siblings.map((sib) => (
                          <button
                            key={sib.id}
                            type="button"
                            disabled={busy}
                            onClick={() => processMatchedItem(sib)}
                            className="w-full px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 border border-slate-200 dark:border-slate-700 flex items-center justify-between text-[11px] transition-colors"
                          >
                            <span className="font-bold text-slate-800 dark:text-slate-200">
                              {sib.unit || sib['الوحدة'] || 'وحدة بديلة'} ({sib.price || sib['السعر']} ⃀)
                            </span>
                            <span className="font-bold text-emerald-600 dark:text-emerald-400">
                              {scanMode === 'print_now' ? 'طباعة الآن 🖨️' : '+ للسلة'}
                            </span>
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })()}
              </div>
            ) : (
              <div className="text-center py-12 space-y-2 text-slate-400">
                <ScanBarcode className="w-12 h-12 mx-auto opacity-30" />
                <p className="text-xs">ستظهر هنا صورة الملصق فور مسح الباركود</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
