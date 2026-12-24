import React, { useEffect, useRef, useState } from 'react';
import {
  LayoutTemplate,
  FileSpreadsheet,
  Printer,
  Download,
  Upload,
  Undo2,
  Redo2,
  Maximize2,
  FileDown,
  Tag,
  Package,
  DollarSign,
  Sun,
  Moon,
  MoreVertical,
  ChevronDown,
  Store,
  ShoppingCart,
  ScanBarcode,
  Search,
  Image as ImageIcon,
  Wand2,
} from 'lucide-react';
import { TagTemplate, ProductItem, FieldMapping } from '../types';
import { downloadSampleExcel } from '../utils/excelParser';
import { downloadFile } from '../utils/fileDownloader';
import {
  isBrochureJsonObject,
  parseBrochureJsonText,
  ParsedBrochureResult,
} from '../utils/brochureJsonParser';
import { downloadTemplateSvg } from '../utils/tagRenderer';
import {
  readAndCompressImageFile,
  createTemplateFromUploadedImage,
  loadCustomTemplatesFromStorage,
  saveCustomTemplatesToStorage,
} from '../utils/storage';

interface NavbarProps {
  template: TagTemplate;
  onUpdateTemplate: (template: TagTemplate) => void;
  products: ProductItem[];
  currentProduct?: ProductItem;
  mappings?: FieldMapping[];
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onOpenTemplates: () => void;
  onOpenBulkImport: () => void;
  onOpenPrintPreview: () => void;
  onOpenPresetSizes: () => void;
  onOpenProductManager: () => void;
  onOpenQuickPriceEditor?: (productIndex?: number) => void;
  onOpenStoreSettings?: () => void;
  onOpenScanPrint?: () => void;
  onOpenQuickSearch?: () => void;
  onOpenPromoFlyer?: () => void;
  onImportBrochureJson?: (brochure: ParsedBrochureResult) => void;
  onOpenAutoRules?: () => void;
  printQueueCount?: number;
  onOpenPrintQueue?: () => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  viewMode: 'dashboard' | 'editor';
  onViewModeChange: (mode: 'dashboard' | 'editor') => void;
}

export const Navbar: React.FC<NavbarProps> = ({
  template,
  onUpdateTemplate,
  products,
  currentProduct,
  mappings,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onOpenTemplates,
  onOpenBulkImport,
  onOpenPrintPreview,
  onOpenPresetSizes,
  onOpenProductManager,
  onOpenQuickPriceEditor,
  onOpenStoreSettings,
  onOpenScanPrint,
  onOpenQuickSearch,
  onOpenPromoFlyer,
  onImportBrochureJson,
  onOpenAutoRules,
  printQueueCount = 0,
  onOpenPrintQueue,
  theme,
  onToggleTheme,
  viewMode,
  onViewModeChange,
}) => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  useEffect(() => {
    if (!moreMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEsc);
    };
  }, [moreMenuOpen]);

  // Export template as JSON file
  const handleExportJson = () => {
    const jsonStr = JSON.stringify(template, null, 2);
    const safeName = (template.name || 'template').replace(/[/\\?%*:|"<>]/g, '_');
    downloadFile(jsonStr, `${safeName}.json`, 'application/json;charset=utf-8');
  };

  // Import template from JSON or Image file
  const handleImportJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';

    // 1. JSON Template File or Brochure/Offers JSON File
    if (file.name.toLowerCase().endsWith('.json') || file.type === 'application/json') {
      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          const rawText = String(event.target?.result || '').replace(/^\uFEFF/, '');
          const parsed = JSON.parse(rawText);
          if (parsed.widthMm && parsed.heightMm && Array.isArray(parsed.elements)) {
            const imported: TagTemplate = {
              ...parsed,
              id: parsed.id || `imported_${Date.now()}`,
              name: parsed.name || file.name.replace(/\.json$/i, ''),
            };
            const existing = loadCustomTemplatesFromStorage();
            saveCustomTemplatesToStorage([imported, ...existing.filter((t) => t.id !== imported.id)]);
            onUpdateTemplate(imported);
          } else if (isBrochureJsonObject(parsed) && onImportBrochureJson) {
            onImportBrochureJson(parseBrochureJsonText(rawText));
          } else {
            alert('ملف JSON غير متوافق (يُقبل: قالب بطاقة أسعار أو ملف عروض/بروشور JSON)');
          }
        } catch (err) {
          alert('حدث خطأ أثناء قراءة ملف JSON');
        }
      };
      reader.readAsText(file);
      return;
    }

    // 2. Image Template File (PNG, JPG, WEBP, SVG)
    if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|svg)$/i.test(file.name)) {
      try {
        const { dataUrl, width, height } = await readAndCompressImageFile(file, 1200);
        const ratio = width / (height || 1);
        const widthMm = ratio > 1.15 ? 210 : 148;
        const heightMm = ratio > 1.15 ? 148 : 210;
        const cleanName = file.name.replace(/\.[^/.]+$/, '');
        const newTemplate = createTemplateFromUploadedImage({
          imageUrl: dataUrl,
          name: cleanName ? `قالب: ${cleanName}` : 'قالب مرفوع من جهازي',
          widthMm,
          heightMm,
          category: 'عروض وتخفيضات',
          includeDynamicFields: true,
        });
        const existing = loadCustomTemplatesFromStorage();
        saveCustomTemplatesToStorage([newTemplate, ...existing]);
        onUpdateTemplate(newTemplate);
      } catch (err) {
        alert('تعذر قراءة ملف صورة القالب');
      }
    }
  };

  return (
    <header className="h-14 border-b border-slate-200 dark:border-slate-800 bg-white/95 dark:bg-slate-900/95 backdrop-blur-md px-3 sm:px-4 flex flex-nowrap items-center justify-between gap-2 sticky top-0 z-40 transition-colors">
      {/* Right Group: Brand, Mode Switch, Active Size */}
      <div className="flex items-center gap-2 sm:gap-3 min-w-0">
        <div className="flex items-center gap-2 flex-shrink-0">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-tr from-brand-600 to-indigo-500 flex items-center justify-center shadow-md shadow-brand-500/20">
            <Tag className="w-4 h-4 text-white" />
          </div>
          <span className="font-bold text-sm tracking-tight text-slate-900 dark:text-white hidden sm:inline">
            PriceTag<span className="text-brand-500 dark:text-brand-400">Pro</span>
          </span>
        </div>

        {/* View Mode Switcher: Dashboard vs Designer */}
        <div className="flex items-center bg-slate-100 dark:bg-slate-950 p-0.5 rounded-xl border border-slate-200 dark:border-slate-800 flex-shrink-0">
          <button
            onClick={() => onViewModeChange('dashboard')}
            className={`flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] sm:text-xs font-bold transition-all ${
              viewMode === 'dashboard'
                ? 'bg-white dark:bg-slate-800 text-brand-600 dark:text-brand-400 shadow-sm border border-slate-200 dark:border-slate-700'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Package className="w-3.5 h-3.5" />
            <span>لوحة التحكم</span>
          </button>

          <button
            onClick={() => onViewModeChange('editor')}
            className={`flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] sm:text-xs font-bold transition-all ${
              viewMode === 'editor'
                ? 'bg-white dark:bg-slate-800 text-brand-600 dark:text-brand-400 shadow-sm border border-slate-200 dark:border-slate-700'
                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <Tag className="w-3.5 h-3.5" />
            <span>المصمم</span>
          </button>
        </div>

        {/* Compact Active Card Size Badge */}
        <button
          onClick={onOpenPresetSizes}
          className="hidden xl:flex items-center gap-1 text-xs bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 px-2.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 transition-colors flex-shrink-0"
          title="تغيير مقاس البطاقة"
        >
          <Maximize2 className="w-3.5 h-3.5 text-brand-500 dark:text-brand-400" />
          <span className="font-mono font-bold">
            {template.widthMm}×{template.heightMm} مم
          </span>
        </button>
      </div>

      {/* Center Group: Core Everyday Actions */}
      <div className="flex items-center gap-1 sm:gap-1.5 flex-shrink-0">
        {viewMode === 'editor' && (
          <div className="flex items-center gap-0.5 ml-0.5">
            <button
              onClick={onUndo}
              disabled={!canUndo}
              className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
              title="تراجع (Ctrl+Z)"
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              onClick={onRedo}
              disabled={!canRedo}
              className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
              title="إعادة (Ctrl+Y)"
            >
              <Redo2 className="w-4 h-4" />
            </button>
            <div className="h-4 w-px bg-slate-200 dark:bg-slate-800 mx-1 hidden sm:block" />
          </div>
        )}

        <button
          onClick={onOpenTemplates}
          className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 transition-colors"
          title="مكتبة القوالب الجاهزة"
        >
          <LayoutTemplate className="w-4 h-4 text-amber-500 dark:text-amber-400" />
          <span className="hidden md:inline">القوالب</span>
        </button>

        <button
          onClick={onOpenProductManager}
          className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold rounded-lg bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/70 text-blue-600 dark:text-blue-300 border border-blue-200 dark:border-blue-800/60 transition-colors"
          title="إدارة الأصناف والمنتجات"
        >
          <Package className="w-4 h-4 text-blue-500 dark:text-blue-400" />
          <span className="hidden sm:inline">الأصناف</span>
          <span className="text-[11px] font-mono">({products.length})</span>
        </button>

        {onOpenQuickPriceEditor && (
          <button
            onClick={() => onOpenQuickPriceEditor()}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 transition-colors"
            title="تعديل السعر قبل وبعد لجميع الأصناف"
          >
            <DollarSign className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
            <span className="hidden md:inline">تعديل الأسعار</span>
          </button>
        )}

        {onOpenScanPrint && (
          <button
            onClick={onOpenScanPrint}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold rounded-lg bg-teal-500/10 hover:bg-teal-500/20 text-teal-700 dark:text-teal-300 border border-teal-500/30 transition-colors"
            title="وضع المسح والطباعة الفورية بقارئ الباركود USB"
          >
            <ScanBarcode className="w-4 h-4 text-teal-600 dark:text-teal-400" />
            <span className="hidden lg:inline">مسح USB</span>
          </button>
        )}

        {onOpenPromoFlyer && (
          <button
            type="button"
            onClick={onOpenPromoFlyer}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-bold rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-700 dark:text-rose-300 border border-rose-500/30 transition-colors"
            title="مولّد بوستر الواتساب ومجلة العروض PDF"
          >
            <ImageIcon className="w-4 h-4 text-rose-600 dark:text-rose-400" />
            <span className="hidden md:inline">بوستر ومجلة</span>
          </button>
        )}
      </div>

      {/* Left Group: Primary Print CTA + Secondary Overflow Menu + Theme Icon */}
      <div className="flex items-center gap-1.5 flex-shrink-0">
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,image/png,image/jpeg,image/webp,image/svg+xml"
          onChange={handleImportJson}
          className="hidden"
        />

        {/* Secondary Actions Dropdown ("المزيد") */}
        <div className="relative" ref={moreMenuRef}>
          <button
            type="button"
            onClick={() => setMoreMenuOpen((prev) => !prev)}
            className={`flex items-center gap-1 px-2.5 py-1.5 text-xs font-bold rounded-xl border transition-colors ${
              moreMenuOpen
                ? 'bg-slate-200 dark:bg-slate-800 border-slate-300 dark:border-slate-600 text-slate-900 dark:text-white'
                : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800/80 dark:hover:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
            }`}
            title="خيارات الاستيراد والتصدير والقوالب"
          >
            <MoreVertical className="w-4 h-4 sm:hidden" />
            <span className="hidden sm:inline">المزيد</span>
            <ChevronDown className={`w-3.5 h-3.5 hidden sm:inline transition-transform ${moreMenuOpen ? 'rotate-180' : ''}`} />
          </button>

          {moreMenuOpen && (
            <div className="absolute left-0 mt-2 w-60 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl py-1.5 z-50 text-right animate-fadeIn">
              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  onOpenBulkImport();
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-emerald-50 dark:hover:bg-emerald-950/50 hover:text-emerald-700 dark:hover:text-emerald-300 transition-colors"
              >
                <FileSpreadsheet className="w-4 h-4 text-emerald-500" />
                <span>استيراد ملف إكسل</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  downloadSampleExcel();
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <FileDown className="w-4 h-4 text-slate-500" />
                <span>تحميل نموذج إكسل تجريبي</span>
              </button>

              <div className="my-1 border-t border-slate-200 dark:border-slate-800" />

              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  fileInputRef.current?.click();
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-brand-50 dark:hover:bg-brand-950/50 hover:text-brand-700 dark:hover:text-brand-300 transition-colors"
              >
                <Upload className="w-4 h-4 text-brand-500" />
                <span>رفع قالب (صورة / JSON)</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  handleExportJson();
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Download className="w-4 h-4 text-slate-500" />
                <span>تصدير القالب (JSON)</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMoreMenuOpen(false);
                  downloadTemplateSvg(template, currentProduct || products[0], mappings);
                }}
                className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-teal-50 dark:hover:bg-teal-950/50 hover:text-teal-700 dark:hover:text-teal-300 transition-colors"
              >
                <Download className="w-4 h-4 text-teal-500" />
                <span>تحميل القالب (SVG)</span>
              </button>

              {(onOpenPromoFlyer || onOpenAutoRules || onOpenStoreSettings) && (
                <div className="my-1 border-t border-slate-200 dark:border-slate-800" />
              )}

              {onOpenPromoFlyer && (
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenPromoFlyer();
                  }}
                  className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-rose-50 dark:hover:bg-rose-950/50 hover:text-rose-700 dark:hover:text-rose-300 transition-colors"
                >
                  <ImageIcon className="w-4 h-4 text-rose-500" />
                  <span>بوستر ومجلة العروض (PNG / PDF)</span>
                </button>
              )}

              {onOpenAutoRules && (
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenAutoRules();
                  }}
                  className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-fuchsia-50 dark:hover:bg-fuchsia-950/50 hover:text-fuchsia-700 dark:hover:text-fuchsia-300 transition-colors"
                >
                  <Wand2 className="w-4 h-4 text-fuchsia-500" />
                  <span>قواعد القوالب التلقائية</span>
                </button>
              )}

              {onOpenStoreSettings && (
                <button
                  type="button"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    onOpenStoreSettings();
                  }}
                  className="w-full flex items-center gap-2.5 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-amber-50 dark:hover:bg-amber-950/50 hover:text-amber-700 dark:hover:text-amber-300 transition-colors"
                >
                  <Store className="w-4 h-4 text-amber-500" />
                  <span>هوية المتجر والسحابة والنسخ الاحتياطي</span>
                </button>
              )}
            </div>
          )}
        </div>

        {/* Theme Toggle Icon */}
        <button
          onClick={onToggleTheme}
          className="p-1.5 sm:p-2 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 transition-colors"
          title={theme === 'dark' ? 'التبديل إلى الوضع الفاتح' : 'التبديل إلى الوضع الليلي'}
        >
          {theme === 'dark' ? (
            <Sun className="w-4 h-4 text-amber-400" />
          ) : (
            <Moon className="w-4 h-4 text-indigo-500" />
          )}
        </button>

        {/* Quick Global Search (Ctrl+K) */}
        {onOpenQuickSearch && (
          <button
            type="button"
            onClick={onOpenQuickSearch}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition-colors"
            title="البحث الشامل الفوري عن أي صنف (Ctrl + K)"
          >
            <Search className="w-3.5 h-3.5 text-brand-500" />
            <span className="hidden lg:inline">بحث سريع</span>
            <kbd className="hidden xl:inline-block px-1 py-0.5 text-[9px] font-mono bg-white/80 dark:bg-slate-900 rounded border border-slate-300 dark:border-slate-600 text-slate-500 dark:text-slate-400">
              Ctrl+K
            </kbd>
          </button>
        )}

        {/* Print Queue Quick Pill (Always visible so user can access the cart anytime) */}
        {onOpenPrintQueue && (
          <button
            type="button"
            onClick={onOpenPrintQueue}
            className={`flex items-center gap-1 px-2.5 py-1.5 rounded-xl border text-xs font-bold transition-colors ${
              printQueueCount > 0
                ? 'bg-amber-500/15 hover:bg-amber-500/25 border-amber-500/40 text-amber-800 dark:text-amber-300'
                : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
            }`}
            title="فتح سلة الطباعة للأصناف المحددة"
          >
            <ShoppingCart className="w-3.5 h-3.5" />
            <span className="hidden md:inline">السلة</span>
            <span className="font-mono font-black">({printQueueCount})</span>
          </button>
        )}

        {/* Primary CTA: Print & Export */}
        <button
          onClick={onOpenPrintPreview}
          className="flex items-center gap-1.5 px-3 sm:px-4 py-1.5 sm:py-2 rounded-xl bg-gradient-to-r from-brand-600 to-indigo-600 hover:from-brand-500 hover:to-indigo-500 text-white text-xs sm:text-sm font-bold shadow-md shadow-brand-600/25 hover:scale-[1.02] active:scale-[0.98] transition-all"
        >
          <Printer className="w-4 h-4" />
          <span className="sm:hidden">طباعة</span>
          <span className="hidden sm:inline">طباعة وتصدير</span>
        </button>
      </div>
    </header>
  );
};
