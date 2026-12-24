import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  X,
  Upload,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Sparkles,
  Download,
  Trash2,
} from 'lucide-react';
import { ProductItem, FieldMapping, TagTemplate } from '../../types';
import { parseExcelFile, autoSuggestMappings, downloadSampleExcel } from '../../utils/excelParser';
import { parseBrochureJsonText } from '../../utils/brochureJsonParser';
import { DEFAULT_SAMPLE_PRODUCTS } from '../../data/sampleProducts';
import { ensureUniqueProductIds } from '../../utils/storage';

const INTERNAL_PRODUCT_KEYS = new Set([
  'id',
  'category_id',
  'quantity',
  'priceUpdatedAt',
  'previousPrice',
  'isNewImport',
]);

const BASE_CATALOG_FIELDS = [
  'product_name',
  'price',
  'old_price',
  'cost_price',
  'barcode',
  'unit',
  'category',
  'discount_percentage',
  'origin',
  'description',
  'promo_period',
];

function extractColumnsFromProducts(items: ProductItem[]): string[] {
  const cols: string[] = [];
  const seen = new Set<string>();
  const sampleLimit = Math.min(items.length, 50);
  for (let i = 0; i < sampleLimit; i++) {
    const row = items[i];
    if (!row) continue;
    for (const key of Object.keys(row)) {
      if (!INTERNAL_PRODUCT_KEYS.has(key) && !seen.has(key)) {
        seen.add(key);
        cols.push(key);
      }
    }
  }
  return cols;
}

interface ImportWizardProps {
  isOpen: boolean;
  onClose: () => void;
  template: TagTemplate;
  products: ProductItem[];
  mappings: FieldMapping[];
  onApplyProducts: (newProducts: ProductItem[], newMappings: FieldMapping[]) => void;
}

function normalizeLookupKey(val: unknown): string {
  return String(val ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function normalizePriceCompare(val: unknown): string {
  const s = String(val ?? '').trim();
  if (!s) return '';
  const n = parseFloat(s);
  return isNaN(n) ? s : n.toFixed(2);
}

export const ImportWizard: React.FC<ImportWizardProps> = ({
  isOpen,
  onClose,
  template,
  products,
  mappings,
  onApplyProducts,
}) => {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [file, setFile] = useState<File | null>(null);
  const [fileColumns, setFileColumns] = useState<string[]>(() =>
    extractColumnsFromProducts(products)
  );
  const [tempProducts, setTempProducts] = useState<ProductItem[]>(products);
  const [currentMappings, setCurrentMappings] = useState<FieldMapping[]>(mappings);
  const [importMode, setImportMode] = useState<'replace' | 'merge'>('replace');
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [previewPage, setPreviewPage] = useState<number>(1);
  const PAGE_SIZE = 50;

  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setStep(1);
    setFile(null);
    setErrorMessage(null);
    setPreviewPage(1);
    setTempProducts(products);
    setCurrentMappings(mappings);
    setFileColumns(extractColumnsFromProducts(products));
  }, [isOpen]);

  const templateDynamicSet = useMemo(
    () =>
      new Set(
        template.elements
          .filter((el) => el.isDynamic && el.fieldName)
          .map((el) => el.fieldName!)
      ),
    [template.elements]
  );

  if (!isOpen) return null;

  // Always show active template dynamic fields first, followed by all standard catalog fields
  const templateDynamicFields = Array.from(templateDynamicSet);
  const targetFields = Array.from(new Set([...templateDynamicFields, ...BASE_CATALOG_FIELDS]));

  const fieldLabels: Record<string, string> = {
    product_name: 'اسم المنتج (product_name)',
    price: 'السعر الحالي (price)',
    old_price: 'السعر السابق (old_price)',
    cost_price: 'سعر التكلفة - خاص لا يُطبع (cost_price)',
    barcode: 'الباركود (barcode)',
    unit: 'الوحدة / الحجم (unit)',
    print_quantity: 'عدد النسخ / الكمية (print_quantity)',
    discount_percentage: 'نسبة الخصم (discount_percentage)',
    origin: 'بلد المنشأ (origin)',
    category: 'القسم (category)',
    description: 'المواصفات والوصف (description)',
    promo_period: 'فترة العرض (promo_period)',
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const uploadedFile = e.target.files?.[0];
    if (!uploadedFile) return;

    setLoading(true);
    setErrorMessage(null);

    try {
      let rows: ProductItem[] = [];
      let columns: string[] = [];

      if (uploadedFile.name.toLowerCase().endsWith('.json') || uploadedFile.type === 'application/json') {
        const text = await uploadedFile.text();
        const parsedJson = parseBrochureJsonText(text);
        rows = parsedJson.products;
        columns = parsedJson.columns;
      } else {
        const parsed = await parseExcelFile(uploadedFile);
        rows = parsed.rows;
        columns = parsed.columns;
      }

      if (rows.length === 0) {
        setErrorMessage('الملف فارغ أو لا يحتوي على صفوف بيانات صالحة.');
        return;
      }
      setFile(uploadedFile);
      setFileColumns(columns);
      setTempProducts(rows);

      // Auto suggest mapping
      const suggested = autoSuggestMappings([...targetFields, 'print_quantity'], columns);
      setCurrentMappings(suggested);

      setStep(2);
    } catch (err: any) {
      setErrorMessage(
        err?.message || 'فشل في قراءة الملف. تأكد من أن الملف بصيغة Excel أو CSV أو JSON صالحة.'
      );
    } finally {
      setLoading(false);
      e.target.value = '';
    }
  };

  const handleUseDemoData = () => {
    setFile(null);
    setFileColumns(['اسم المنتج', 'السعر', 'السعر السابق', 'الباركود', 'الوحدة', 'عدد الملصقات', 'بلد المنشأ', 'نسبة الخصم', 'القسم', 'المواصفات']);
    setTempProducts(DEFAULT_SAMPLE_PRODUCTS);

    const suggested = autoSuggestMappings([...targetFields, 'print_quantity'], [
      'اسم المنتج',
      'السعر',
      'السعر السابق',
      'الباركود',
      'الوحدة',
      'عدد الملصقات',
      'بلد المنشأ',
      'نسبة الخصم',
      'القسم',
      'المواصفات',
    ]);
    setCurrentMappings(suggested);
    setStep(2);
  };

  const handleUpdateMapping = (templateField: string, fileColumn: string) => {
    setCurrentMappings((prev) => {
      const filtered = prev.filter((m) => m.templateField !== templateField);
      if (fileColumn) {
        return [...filtered, { templateField, fileColumn }];
      }
      return filtered;
    });
  };

  const handleQuantityChange = (id: string, qty: number) => {
    const validQty = Math.max(1, Math.min(9999, qty || 1));
    setTempProducts((prev) =>
      prev.map((p) => (p.id === id ? { ...p, print_quantity: validQty, quantity: validQty } : p))
    );
  };

  const handleSetAllQuantities = (qty: number) => {
    const validQty = Math.max(1, Math.min(9999, qty || 1));
    setTempProducts((prev) =>
      prev.map((p) => ({ ...p, print_quantity: validQty, quantity: validQty }))
    );
  };

  const totalStickersCount = tempProducts.reduce((sum, p) => {
    const qMap = currentMappings.find((m) => m.templateField === 'print_quantity')?.fileColumn;
    const rawVal = qMap ? p[qMap] : (p.print_quantity || p.quantity || 1);
    const parsed = parseInt(String(rawVal), 10);
    return sum + (isNaN(parsed) || parsed < 1 ? 1 : parsed);
  }, 0);

  const totalPreviewPages = Math.max(1, Math.ceil(tempProducts.length / PAGE_SIZE));
  const safePreviewPage = Math.min(previewPage, totalPreviewPages);
  const paginatedTempProducts = tempProducts.slice(
    (safePreviewPage - 1) * PAGE_SIZE,
    safePreviewPage * PAGE_SIZE
  );

  const buildDiffResult = () => {
    const getCol = (field: string) => currentMappings.find((m) => m.templateField === field)?.fileColumn;
    const nameCol = getCol('product_name');
    const priceCol = getCol('price');
    const oldPriceCol = getCol('old_price');
    const costCol = getCol('cost_price');
    const barcodeCol = getCol('barcode');
    const unitCol = getCol('unit');
    const catCol = getCol('category');
    const originCol = getCol('origin');
    const descCol = getCol('description');
    const discountCol = getCol('discount_percentage');
    const promoCol = getCol('promo_period');
    const qMap = getCol('print_quantity');

    const byBarcode = new Map<string, ProductItem>();
    const byName = new Map<string, ProductItem>();
    for (const prevItem of products) {
      const bc = normalizeLookupKey(prevItem.barcode ?? prevItem['الباركود']);
      const nm = normalizeLookupKey(prevItem.product_name ?? prevItem['اسم المنتج']);
      if (bc) byBarcode.set(bc, prevItem);
      if (nm) byName.set(nm, prevItem);
    }

    const nowIso = new Date().toISOString();
    let priceChangedCount = 0;
    let newItemsCount = 0;
    const matchedPrevIds = new Set<string>();

    const resolvedProducts: ProductItem[] = tempProducts.map((p) => {
      const rawVal = qMap ? p[qMap] : (p.print_quantity || p.quantity || 1);
      const parsed = parseInt(String(rawVal), 10);
      const finalQty = isNaN(parsed) || parsed < 1 ? 1 : parsed;

      const resolvedName =
        (nameCol ? p[nameCol] : undefined) ?? p.product_name ?? p['اسم المنتج'] ?? p['اسم الصنف'] ?? '';
      const resolvedPrice = (priceCol ? p[priceCol] : undefined) ?? p.price ?? p['السعر'] ?? '';
      const resolvedOldPrice =
        (oldPriceCol ? p[oldPriceCol] : undefined) ?? p.old_price ?? p['السعر السابق'] ?? '';
      const resolvedBarcode = (barcodeCol ? p[barcodeCol] : undefined) ?? p.barcode ?? p['الباركود'] ?? '';

      const bcKey = normalizeLookupKey(resolvedBarcode);
      const nmKey = normalizeLookupKey(resolvedName);
      const existing = (bcKey ? byBarcode.get(bcKey) : undefined) || (nmKey ? byName.get(nmKey) : undefined);

      let priceUpdatedAt: string | undefined = existing?.priceUpdatedAt;
      let previousPrice: string | undefined = existing?.previousPrice;
      let isNewImport = false;

      if (!existing) {
        isNewImport = products.length > 0;
        if (isNewImport) {
          priceUpdatedAt = nowIso;
          newItemsCount++;
        }
      } else {
        matchedPrevIds.add(existing.id);
        const oldCurPrice = normalizePriceCompare(existing.price ?? existing['السعر']);
        const newCurPrice = normalizePriceCompare(resolvedPrice);
        const oldPrevPrice = normalizePriceCompare(existing.old_price ?? existing['السعر السابق']);
        const newPrevPrice = normalizePriceCompare(resolvedOldPrice);
        if (newCurPrice !== oldCurPrice || newPrevPrice !== oldPrevPrice) {
          priceUpdatedAt = nowIso;
          previousPrice = String(existing.price ?? existing['السعر'] ?? '');
          priceChangedCount++;
        }
      }

      return {
        ...p,
        id: existing?.id || p.id,
        product_name: resolvedName,
        price: resolvedPrice,
        old_price: resolvedOldPrice,
        cost_price:
          (costCol ? p[costCol] : undefined) ??
          p.cost_price ??
          p['سعر التكلفة'] ??
          p['التكلفة'] ??
          '',
        barcode: resolvedBarcode,
        unit: (unitCol ? p[unitCol] : undefined) ?? p.unit ?? p['الوحدة'] ?? '',
        category: (catCol ? p[catCol] : undefined) ?? p.category ?? p['القسم'] ?? '',
        origin: (originCol ? p[originCol] : undefined) ?? p.origin ?? p['بلد المنشأ'] ?? '',
        description: (descCol ? p[descCol] : undefined) ?? p.description ?? p['المواصفات'] ?? '',
        discount_percentage:
          (discountCol ? p[discountCol] : undefined) ?? p.discount_percentage ?? p['نسبة الخصم'] ?? '',
        promo_period:
          (promoCol ? p[promoCol] : undefined) ?? p.promo_period ?? p['فترة العرض'] ?? '',
        print_quantity: finalQty,
        quantity: finalQty,
        priceUpdatedAt,
        previousPrice,
        isNewImport,
      };
    });

    const rawFinalList =
      importMode === 'merge'
        ? [...resolvedProducts, ...products.filter((p) => !matchedPrevIds.has(p.id))]
        : resolvedProducts;
    const { items: finalList } = ensureUniqueProductIds(rawFinalList);

    return { finalList, priceChangedCount, newItemsCount };
  };

  const diffSummary = step === 3 ? buildDiffResult() : { finalList: tempProducts, priceChangedCount: 0, newItemsCount: 0 };

  const handleFinish = () => {
    const { finalList } = buildDiffResult();
    onApplyProducts(finalList, currentMappings);
    onClose();
  };

  const handleDeleteRow = (id: string) => {
    setTempProducts((prev) => prev.filter((p) => p.id !== id));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-fadeIn">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-4xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden transition-colors">
        {/* Modal Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950/60">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">معالج استيراد بيانات المنتجات والكميات (Excel / CSV)</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">توليد مئات بطاقات الأسعار مع التحكم في عدد الملصقات لكل صنف</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Steps Progress Bar */}
        <div className="px-6 py-3 bg-slate-50/50 dark:bg-slate-950/30 border-b border-slate-200 dark:border-slate-800 flex items-center justify-center gap-8">
          <div className={`flex items-center gap-2 text-xs font-bold ${step >= 1 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`}>
            <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs ${step >= 1 ? 'bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 font-bold' : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400'}`}>
              1
            </span>
            <span>رفع الملف</span>
          </div>
          <div className="w-12 h-px bg-slate-300 dark:bg-slate-800" />
          <div className={`flex items-center gap-2 text-xs font-bold ${step >= 2 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`}>
            <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs ${step >= 2 ? 'bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 font-bold' : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400'}`}>
              2
            </span>
            <span>ربط الحقول والكميات</span>
          </div>
          <div className="w-12 h-px bg-slate-300 dark:bg-slate-800" />
          <div className={`flex items-center gap-2 text-xs font-bold ${step >= 3 ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'}`}>
            <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs ${step >= 3 ? 'bg-emerald-600 dark:bg-emerald-500 text-white dark:text-slate-950 font-bold' : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400'}`}>
              3
            </span>
            <span>معاينة وتعديل الكميات</span>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-6">
          {/* STEP 1: Upload File */}
          {step === 1 && (
            <div className="space-y-6">
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-slate-300 dark:border-slate-700 hover:border-emerald-500 bg-slate-50 dark:bg-slate-950/50 hover:bg-emerald-50 dark:hover:bg-emerald-950/10 rounded-2xl p-10 flex flex-col items-center justify-center text-center cursor-pointer transition-all group"
              >
                <div className="w-16 h-16 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-600 dark:text-emerald-400 mb-4 group-hover:scale-110 transition-transform">
                  <Upload className="w-8 h-8" />
                </div>
                <h3 className="text-base font-bold text-slate-900 dark:text-white mb-1">انقر لاختيار ملف Excel أو CSV أو JSON أو اسحبه هنا</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md">
                  يدعم صيغ <span className="text-emerald-600 dark:text-emerald-400 font-mono">.xlsx</span> و <span className="text-emerald-600 dark:text-emerald-400 font-mono">.xls</span> و <span className="text-emerald-600 dark:text-emerald-400 font-mono">.csv</span> و <span className="text-emerald-600 dark:text-emerald-400 font-mono">.json</span>
                </p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx, .xls, .csv, .json, application/json"
                  onChange={handleFileUpload}
                  className="hidden"
                />
              </div>

              {errorMessage && (
                <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                  <span>{errorMessage}</span>
                </div>
              )}

              <div className="flex items-center justify-between pt-4 border-t border-slate-200 dark:border-slate-800">
                <button
                  onClick={downloadSampleExcel}
                  className="flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400 hover:text-emerald-800 dark:hover:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 px-4 py-2 rounded-xl border border-emerald-200 dark:border-emerald-800/50 transition-colors"
                >
                  <Download className="w-4 h-4" />
                  <span>تحميل نموذج إكسل مع عمود الكميات (.xlsx)</span>
                </button>

                <button
                  onClick={handleUseDemoData}
                  className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200 hover:text-slate-900 dark:hover:text-white bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 px-4 py-2 rounded-xl border border-slate-300 dark:border-slate-700 transition-colors"
                >
                  <Sparkles className="w-4 h-4 text-amber-500 dark:text-amber-400" />
                  <span>استخدام البيانات التجريبية (8 منتجات)</span>
                </button>
              </div>
            </div>
          )}

          {/* STEP 2: Field Mapping Wizard */}
          {step === 2 && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white">مطابقة أعمدة الملف بمتغيرات القالب والكمية</h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">حدد العمود المقابل لكل متغير، بما في ذلك عمود عدد النسخ والملصقات</p>
                </div>
                <div className="flex items-center gap-2 text-xs">
                  <span className="px-3 py-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-slate-700 dark:text-slate-300">
                    الأعمدة: <span className="font-bold text-brand-600 dark:text-brand-400">{fileColumns.length}</span>
                  </span>
                  <span className="px-3 py-1 bg-slate-100 dark:bg-slate-800 rounded-lg text-slate-700 dark:text-slate-300">
                    الصفوف: <span className="font-bold text-emerald-600 dark:text-emerald-400">{tempProducts.length}</span>
                  </span>
                </div>
              </div>

              {fileColumns.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 p-2.5 rounded-xl bg-slate-100/70 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
                  <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 ml-1">
                    أعمدة الملف:
                  </span>
                  {fileColumns.map((col) => (
                    <span
                      key={col}
                      className="px-2 py-0.5 rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-300"
                    >
                      {col}
                    </span>
                  ))}
                </div>
              )}

              <div className="space-y-3 bg-slate-50 dark:bg-slate-950/60 p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                {Array.from(new Set([...targetFields, 'print_quantity'])).map((tField) => {
                  const currentMapping = currentMappings.find((m) => m.templateField === tField);
                  const selectedCol = currentMapping ? currentMapping.fileColumn : '';

                  const isQty = tField === 'print_quantity';
                  const isInTemplate = templateDynamicSet.has(tField);

                  return (
                    <div
                      key={tField}
                      className={`flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2.5 rounded-lg border ${
                        isQty
                          ? 'bg-emerald-50 dark:bg-emerald-950/20 border-emerald-300 dark:border-emerald-800/60'
                          : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800/80 shadow-sm'
                      }`}
                    >
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`w-2 h-2 rounded-full ${isQty ? 'bg-emerald-500' : isInTemplate ? 'bg-brand-500' : 'bg-slate-400'}`} />
                        <span className={`text-xs font-bold ${isQty ? 'text-emerald-800 dark:text-emerald-300' : 'text-slate-800 dark:text-slate-200'}`}>
                          {fieldLabels[tField] || tField}
                        </span>
                        {isInTemplate && !isQty && (
                          <span className="text-[10px] bg-brand-500/15 text-brand-700 dark:text-brand-300 px-1.5 py-0.5 rounded font-bold">
                            في القالب
                          </span>
                        )}
                        {isQty && (
                          <span className="text-[10px] bg-emerald-100 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-400 px-1.5 py-0.5 rounded font-mono font-bold">
                            اختياري (الافتراضي 1)
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <span className="text-xs text-slate-500 hidden sm:inline">يقابله عمود:</span>
                        <select
                          value={selectedCol}
                          onChange={(e) => handleUpdateMapping(tField, e.target.value)}
                          className="bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-900 dark:text-white focus:border-brand-500 focus:outline-none min-w-[200px]"
                        >
                          <option value="">-- {isQty ? 'نسخة واحدة لكل صنف (1)' : 'غير مربوط'} --</option>
                          {fileColumns.map((col) => (
                            <option key={col} value={col}>
                              {col}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* STEP 3: Live Table Preview & Quantity Editor */}
          {step === 3 && (
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-slate-50 dark:bg-slate-950/60 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800">
                <div>
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white flex items-center gap-2">
                    <span>قائمة المنتجات والكميات المراد طباعتها</span>
                    <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-500/20 text-emerald-800 dark:text-emerald-300 font-mono font-bold">
                      {totalStickersCount} ملصق إجمالي
                    </span>
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">يمكنك تعديل عدد الاستيكرات لكل منتج مباشرة من الجدول</p>
                </div>

                {/* Bulk Quantity Set */}
                <div className="flex items-center gap-2 text-xs">
                  <span className="text-slate-500 dark:text-slate-400">تعيين كمية للكل:</span>
                  <div className="flex items-center gap-1">
                    {[1, 2, 5, 10].map((num) => (
                      <button
                        key={num}
                        onClick={() => handleSetAllQuantities(num)}
                        className="px-2 py-1 rounded bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-mono font-bold border border-slate-300 dark:border-slate-700 hover:border-emerald-500 transition-colors"
                      >
                        {num}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Price-Change Detection & Merge Mode Bar */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800/50 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-amber-900 dark:text-amber-200">
                    كشف التعديلات التلقائي:
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-700 dark:text-rose-300 font-bold">
                    {diffSummary.priceChangedCount} تغيّر سعره
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-bold">
                    {diffSummary.newItemsCount} صنف جديد
                  </span>
                </div>
                <div className="flex items-center gap-1 bg-white dark:bg-slate-900 p-1 rounded-lg border border-amber-200 dark:border-slate-700">
                  <button
                    type="button"
                    onClick={() => setImportMode('replace')}
                    className={`px-2.5 py-1 rounded text-[11px] font-bold transition-colors ${
                      importMode === 'replace'
                        ? 'bg-brand-600 text-white'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    استبدال الكل
                  </button>
                  <button
                    type="button"
                    onClick={() => setImportMode('merge')}
                    className={`px-2.5 py-1 rounded text-[11px] font-bold transition-colors ${
                      importMode === 'merge'
                        ? 'bg-brand-600 text-white'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    دمج مع الأصناف الحالية
                  </button>
                </div>
              </div>

              <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto max-h-[350px]">
                <table className="w-full text-right text-xs">
                  <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400 uppercase tracking-wider sticky top-0 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="p-3">#</th>
                      <th className="p-3">اسم المنتج</th>
                      <th className="p-3">السعر</th>
                      <th className="p-3">الباركود</th>
                      <th className="p-3 text-center">عدد الملصقات (الكمية)</th>
                      <th className="p-3">الوحدة</th>
                      <th className="p-3">إجراءات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800/60 bg-white dark:bg-slate-900/40">
                    {paginatedTempProducts.map((p, idx) => {
                      const rowNum = (safePreviewPage - 1) * PAGE_SIZE + idx + 1;
                      const nameMap = currentMappings.find((m) => m.templateField === 'product_name')?.fileColumn;
                      const priceMap = currentMappings.find((m) => m.templateField === 'price')?.fileColumn;
                      const barcodeMap = currentMappings.find((m) => m.templateField === 'barcode')?.fileColumn;
                      const unitMap = currentMappings.find((m) => m.templateField === 'unit')?.fileColumn;
                      const qMap = currentMappings.find((m) => m.templateField === 'print_quantity')?.fileColumn;

                      const rawQty = qMap ? p[qMap] : (p.print_quantity || p.quantity || 1);
                      const currentQty = parseInt(String(rawQty), 10) || 1;

                      return (
                        <tr key={p.id || rowNum} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors">
                          <td className="p-3 text-slate-400 font-mono">{rowNum}</td>
                          <td className="p-3 font-semibold text-slate-900 dark:text-white">
                            {nameMap ? p[nameMap] || p['product_name'] || '-' : p['product_name'] || '-'}
                          </td>
                          <td className="p-3 text-emerald-600 dark:text-emerald-400 font-bold">
                            {priceMap ? p[priceMap] || p['price'] || '-' : p['price'] || '-'}
                          </td>
                          <td className="p-3 font-mono text-slate-600 dark:text-slate-300">
                            {barcodeMap ? p[barcodeMap] || p['barcode'] || '-' : p['barcode'] || '-'}
                          </td>
                          <td className="p-3">
                            <div className="flex items-center justify-center gap-1">
                              <button
                                onClick={() => handleQuantityChange(p.id, currentQty - 1)}
                                className="w-6 h-6 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 flex items-center justify-center text-slate-700 dark:text-slate-300 font-bold text-xs"
                              >
                                -
                              </button>
                              <input
                                type="number"
                                min="1"
                                max="9999"
                                value={currentQty}
                                onChange={(e) => handleQuantityChange(p.id, parseInt(e.target.value, 10))}
                                className="w-14 bg-slate-50 dark:bg-slate-950 border border-emerald-500/50 rounded text-center text-emerald-700 dark:text-emerald-300 font-bold text-xs py-1 focus:outline-none focus:border-emerald-500"
                              />
                              <button
                                onClick={() => handleQuantityChange(p.id, currentQty + 1)}
                                className="w-6 h-6 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 flex items-center justify-center text-slate-700 dark:text-slate-300 font-bold text-xs"
                              >
                                +
                              </button>
                            </div>
                          </td>
                          <td className="p-3 text-slate-600 dark:text-slate-300">
                            {unitMap ? p[unitMap] || p['unit'] || '-' : p['unit'] || '-'}
                          </td>
                          <td className="p-3">
                            <button
                              onClick={() => handleDeleteRow(p.id)}
                              className="p-1 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 transition-colors"
                              title="حذف من القائمة"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {totalPreviewPages > 1 && (
                <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 px-1">
                  <span>
                    عرض {paginatedTempProducts.length} من أصل {tempProducts.length} صنف
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setPreviewPage((p) => Math.max(1, p - 1))}
                      disabled={safePreviewPage <= 1}
                      className="px-3 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 font-bold disabled:opacity-40"
                    >
                      السابق
                    </button>
                    <span className="font-mono font-bold text-slate-700 dark:text-slate-300">
                      صفحة {safePreviewPage} / {totalPreviewPages}
                    </span>
                    <button
                      onClick={() => setPreviewPage((p) => Math.min(totalPreviewPages, p + 1))}
                      disabled={safePreviewPage >= totalPreviewPages}
                      className="px-3 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-300 dark:border-slate-700 font-bold disabled:opacity-40"
                    >
                      التالي
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Modal Footer Controls */}
        <div className="px-6 py-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 flex items-center justify-between">
          {step > 1 ? (
            <button
              onClick={() => setStep((prev) => (prev - 1) as any)}
              className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold transition-colors"
            >
              <ArrowRight className="w-4 h-4" />
              <span>السابق</span>
            </button>
          ) : (
            <div />
          )}

          {step < 3 ? (
            <button
              onClick={() => setStep((prev) => (prev + 1) as any)}
              disabled={tempProducts.length === 0}
              className="flex items-center gap-1.5 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white text-xs font-bold shadow-lg shadow-emerald-600/20 transition-all"
            >
              <span>التالي</span>
              <ArrowLeft className="w-4 h-4" />
            </button>
          ) : (
            <button
              onClick={handleFinish}
              className="flex items-center gap-2 px-6 py-2.5 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold shadow-lg shadow-emerald-600/30 transition-all hover:scale-[1.02]"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>تطبيق وتوليد {totalStickersCount} ملصق ({tempProducts.length} صنف)</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
