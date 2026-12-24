import React, { useState, useMemo } from 'react';
import {
  X,
  Plus,
  Trash2,
  Edit2,
  FileSpreadsheet,
  RotateCcw,
  CheckCircle2,
  Package,
  Barcode,
  Sparkles,
  Save,
  Search,
  ShoppingCart,
  Download,
  Percent,
  Wand2,
} from 'lucide-react';
import { FieldMapping, ProductItem } from '../types';
import { DEFAULT_SAMPLE_PRODUCTS } from '../data/sampleProducts';
import { buildUpdatedProductPrices } from '../utils/tagRenderer';
import { readAndCompressImageFile } from '../utils/storage';
import { SaudiRiyalIcon } from './SaudiRiyalIcon';
import {
  auditProductsCatalog,
  generateMissingBarcodes,
  applyBulkDiscountToProducts,
  cleanupCatalogProducts,
} from '../utils/productAudit';
import { exportProductsToExcel } from '../utils/excelParser';

interface ProductManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: ProductItem[];
  mappings?: FieldMapping[];
  onUpdateProducts: (newProducts: ProductItem[]) => void;
  onOpenBulkImport: () => void;
  printQueue?: Record<string, number>;
  onAddToPrintQueue?: (productId: string, qty?: number) => void;
  onOpenPrintQueue?: () => void;
}

export const ProductManagerModal: React.FC<ProductManagerModalProps> = ({
  isOpen,
  onClose,
  products,
  mappings,
  onUpdateProducts,
  onOpenBulkImport,
  printQueue = {},
  onAddToPrintQueue,
  onOpenPrintQueue,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [quickFilter, setQuickFilter] = useState<'all' | 'updated' | 'queue' | 'issues'>('all');
  const [editingProduct, setEditingProduct] = useState<ProductItem | null>(null);
  const [isAddingNew, setIsAddingNew] = useState(false);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const PAGE_SIZE = 50;

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showDiscountPanel, setShowDiscountPanel] = useState<boolean>(false);
  const [discountMode, setDiscountMode] = useState<'percent' | 'fixed'>('percent');
  const [discountValue, setDiscountValue] = useState<string>('15');
  const [discountRounding, setDiscountRounding] = useState<'none' | '0.95' | '0.50' | 'integer'>('0.95');
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [inlineEdit, setInlineEdit] = useState<{
    id: string;
    field: 'price' | 'qty';
    value: string;
  } | null>(null);

  // New/Edit Form State
  const [formData, setFormData] = useState<Partial<ProductItem>>({
    product_name: '',
    price: '',
    old_price: '',
    cost_price: '',
    product_image: '',
    barcode: '',
    unit: 'حبة',
    print_quantity: 1,
    origin: '',
    category: '',
  });

  if (!isOpen) return null;

  const handleStartAdd = () => {
    setIsAddingNew(true);
    setEditingProduct(null);
    setFormData({
      product_name: '',
      price: '',
      old_price: '',
      cost_price: '',
      product_image: '',
      barcode: `628${Math.floor(1000000000 + Math.random() * 9000000000)}`,
      unit: 'حبة',
      print_quantity: 1,
      origin: '',
      category: '',
    });
  };

  const handleStartEdit = (product: ProductItem) => {
    setEditingProduct(product);
    setIsAddingNew(false);
    setFormData({
      product_name: product.product_name || product['اسم المنتج'] || '',
      price: product.price || product['السعر'] || '',
      old_price: product.old_price || product['السعر السابق'] || '',
      cost_price: product.cost_price ?? product['سعر التكلفة'] ?? product['التكلفة'] ?? '',
      product_image: product.product_image || product.imageUrl || product['صورة المنتج'] || '',
      barcode: product.barcode || product['الباركود'] || '',
      unit: product.unit || product['الوحدة'] || 'حبة',
      print_quantity: product.print_quantity || product.quantity || 1,
      origin: product.origin || product['بلد المنشأ'] || '',
      category: product.category || product['القسم'] || '',
    });
  };

  const handleSaveProduct = (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.product_name?.trim()) {
      alert('يرجى كتابة اسم المنتج');
      return;
    }

    if (isAddingNew) {
      const existingIds = new Set(products.map((p) => p.id));
      let newId = `prod_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      while (existingIds.has(newId)) {
        newId = `prod_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      }
      const newProd: ProductItem = {
        id: newId,
        product_name: formData.product_name.trim(),
        price: formData.price || '0.00',
        old_price: formData.old_price || '',
        cost_price: formData.cost_price !== undefined ? String(formData.cost_price) : '',
        product_image: formData.product_image || undefined,
        barcode: formData.barcode || '',
        unit: formData.unit || 'حبة',
        print_quantity: Math.max(1, Number(formData.print_quantity) || 1),
        quantity: Math.max(1, Number(formData.print_quantity) || 1),
        origin: formData.origin || '',
        category: formData.category || '',
      };
      onUpdateProducts([...products, newProd]);
      setIsAddingNew(false);
    } else if (editingProduct) {
      const updated = products.map((p) => {
        if (p.id !== editingProduct.id) return p;
        const patched = buildUpdatedProductPrices(
          p,
          {
            productName: formData.product_name?.trim() || '',
            price: formData.price || '',
            oldPrice: formData.old_price || '',
            costPrice: formData.cost_price !== undefined ? String(formData.cost_price) : '',
            printQuantity: Math.max(1, Number(formData.print_quantity) || 1),
          },
          mappings
        );
        return {
          ...patched,
          barcode: formData.barcode || '',
          unit: formData.unit || '',
          origin: formData.origin || '',
          category: formData.category || '',
          product_image: formData.product_image || undefined,
        };
      });
      onUpdateProducts(updated);
      setEditingProduct(null);
    }
  };

  const handleDelete = (id: string) => {
    if (confirm('هل أنت متأكد من حذف هذا الصنف من القائمة؟')) {
      onUpdateProducts(products.filter((p) => p.id !== id));
    }
  };

  const handleClearAll = () => {
    if (confirm('هل أنت متأكد من مسح جميع الأصناف والبدء بقائمة فارغة؟')) {
      onUpdateProducts([]);
    }
  };

  const handleResetDemo = () => {
    if (confirm('هل تريد استعادة قائمة الأصناف التجريبية (8 منتجات)؟')) {
      onUpdateProducts(DEFAULT_SAMPLE_PRODUCTS);
      setSelectedIds(new Set());
    }
  };

  const handleGenerateMissingBarcodes = () => {
    const { updatedProducts, fixedCount } = generateMissingBarcodes(products, mappings);
    if (fixedCount === 0) {
      setActionNotice('جميع الأصناف تحتوي بالفعل على باركود.');
      return;
    }
    onUpdateProducts(updatedProducts);
    setActionNotice(`تم توليد باركود EAN-13 فريد لـ ${fixedCount} صنف بنجاح.`);
  };

  const handleDeleteSelected = () => {
    if (selectedIds.size === 0) return;
    if (confirm(`هل أنت متأكد من حذف ${selectedIds.size} صنف محدد؟`)) {
      onUpdateProducts(products.filter((p) => !selectedIds.has(p.id)));
      setActionNotice(`تم حذف ${selectedIds.size} صنف.`);
      setSelectedIds(new Set());
    }
  };

  const handleAddSelectedToQueue = () => {
    if (!onAddToPrintQueue || selectedIds.size === 0) return;
    let added = 0;
    for (const p of products) {
      if (selectedIds.has(p.id)) {
        const q = Math.max(1, Number(p.print_quantity || p.quantity) || 1);
        onAddToPrintQueue(p.id, q);
        added++;
      }
    }
    setActionNotice(`تمت إضافة ${added} صنف إلى سلة الطباعة.`);
    setSelectedIds(new Set());
  };

  const toggleSelectRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCleanupCatalog = () => {
    const stats = cleanupCatalogProducts(products, mappings);
    if (stats.totalTouched === 0) {
      setActionNotice('البيانات نظيفة بالفعل ولا توجد قيم شاذة للتصحيح.');
      return;
    }
    onUpdateProducts(stats.updatedProducts);
    setActionNotice(
      `تم تنظيف ${stats.totalTouched} صنف (باركود: ${stats.cleanedBarcodes}، أسعار سابقة معكوسة: ${stats.clearedInvalidOldPrices}، تصنيف تلقائي: ${stats.autoCategorized}).`
    );
  };

  const commitInlineEdit = () => {
    if (!inlineEdit) return;
    const { id, field, value } = inlineEdit;
    setInlineEdit(null);
    const trimmed = value.trim();
    if (!trimmed) return;

    const updated = products.map((p) => {
      if (p.id !== id) return p;
      if (field === 'price') {
        return buildUpdatedProductPrices(p, { price: trimmed }, mappings);
      }
      const nextQty = Math.max(0, Math.min(9999, parseInt(trimmed, 10) || 1));
      return buildUpdatedProductPrices(p, { printQuantity: nextQty }, mappings);
    });
    onUpdateProducts(updated);
  };

  const updatedCount = useMemo(
    () => products.filter((p) => Boolean(p.priceUpdatedAt)).length,
    [products]
  );
  const queueCount = useMemo(
    () => products.filter((p) => (printQueue[p.id] || 0) > 0).length,
    [products, printQueue]
  );
  const catalogAudit = useMemo(
    () => auditProductsCatalog(products, mappings),
    [products, mappings]
  );

  const filtered = useMemo(() => {
    const baseList =
      quickFilter === 'updated'
        ? products.filter((p) => Boolean(p.priceUpdatedAt))
        : quickFilter === 'queue'
        ? products.filter((p) => (printQueue[p.id] || 0) > 0)
        : quickFilter === 'issues'
        ? products.filter((p) => catalogAudit.allIssueIds.has(p.id))
        : products;

    if (!searchQuery.trim()) return baseList;
    const q = searchQuery
      .toLowerCase()
      .replace(/[أإآ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/[\u064B-\u065F\u0670]/g, '')
      .trim();

    return baseList.filter((p) => {
      const primary = `${p.product_name || ''} ${p['اسم المنتج'] || ''} ${p.barcode || ''} ${p['الباركود'] || ''} ${p.price || ''} ${p['السعر'] || ''} ${p.category || ''} ${p['القسم'] || ''}`
        .toLowerCase()
        .replace(/[أإآ]/g, 'ا')
        .replace(/ة/g, 'ه')
        .replace(/ى/g, 'ي')
        .replace(/[\u064B-\u065F\u0670]/g, '');
      if (primary.includes(q)) return true;

      return Object.entries(p).some(([key, val]) => {
        if (key === 'id') return false;
        const valStr = String(val || '')
          .toLowerCase()
          .replace(/[أإآ]/g, 'ا')
          .replace(/ة/g, 'ه')
          .replace(/ى/g, 'ي')
          .replace(/[\u064B-\u065F\u0670]/g, '')
          .trim();
        return valStr.includes(q);
      });
    });
  }, [products, searchQuery, quickFilter, printQueue, catalogAudit]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedFiltered = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filtered.slice(start, start + PAGE_SIZE);
  }, [filtered, safePage]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-md animate-fadeIn">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-5xl h-[88vh] flex flex-col shadow-2xl overflow-hidden transition-colors">
        {/* Header */}
        <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950/70">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-blue-600 dark:text-blue-400">
              <Package className="w-4 h-4" />
            </div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-white">قائمة الأصناف والمنتجات</h2>
            <span className="text-[11px] px-2 py-0.5 rounded-full bg-blue-50 dark:bg-blue-500/20 text-blue-600 dark:text-blue-300 font-bold font-mono border border-blue-200 dark:border-blue-500/30">
              {products.length} صنف
            </span>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Action Toolbar & Compact Filters */}
        <div className="px-5 py-2.5 bg-slate-50/50 dark:bg-slate-950/50 border-b border-slate-200 dark:border-slate-800 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[200px] max-w-md">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="بحث بالاسم أو الباركود أو السعر..."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl pr-8 pl-3 py-1.5 text-xs text-slate-900 dark:text-white placeholder-slate-400 focus:border-brand-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                onClick={handleStartAdd}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-brand-600 hover:bg-brand-500 text-white text-xs font-bold shadow-sm transition-all"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>إضافة</span>
              </button>

              <button
                onClick={() => {
                  onClose();
                  onOpenBulkImport();
                }}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 hover:bg-emerald-100 dark:hover:bg-emerald-900/70 border border-emerald-200 dark:border-emerald-700/60 text-emerald-700 dark:text-emerald-300 text-xs font-bold transition-all"
                title="استيراد ملف إكسل"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>استيراد</span>
              </button>

              {products.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    exportProductsToExcel(
                      selectedIds.size > 0
                        ? products.filter((p) => selectedIds.has(p.id))
                        : filtered,
                      mappings
                    )
                  }
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition-all"
                  title="تصدير الأصناف الحالية إلى ملف إكسل"
                >
                  <Download className="w-3.5 h-3.5 text-sky-500" />
                  <span className="hidden sm:inline">تصدير</span>
                </button>
              )}

              {products.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowDiscountPanel((prev) => !prev)}
                  className={`flex items-center gap-1 px-2.5 py-1.5 rounded-xl border text-xs font-bold transition-all ${
                    showDiscountPanel
                      ? 'bg-amber-500 text-slate-950 border-amber-400'
                      : 'bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 border-amber-200 dark:border-amber-800/60 text-amber-800 dark:text-amber-300'
                  }`}
                  title="تطبيق خصم جماعي على المحدد أو المعروض"
                >
                  <Percent className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">خصم جماعي</span>
                </button>
              )}

              {products.length > 0 ? (
                <button
                  onClick={handleClearAll}
                  className="flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/50 border border-rose-200 dark:border-rose-800/50 text-rose-600 dark:text-rose-300 text-xs font-semibold transition-all"
                  title="تفريغ كل الأصناف"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              ) : (
                <button
                  onClick={handleResetDemo}
                  className="flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold border border-slate-200 dark:border-slate-700 transition-all"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>بيانات تجريبية</span>
                </button>
              )}
            </div>
          </div>

          {/* Single Clean Filter Tabs Row */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setQuickFilter('all');
                  setCurrentPage(1);
                }}
                className={`px-2.5 py-1 rounded-lg font-bold border transition-colors ${
                  quickFilter === 'all'
                    ? 'bg-brand-600 text-white border-brand-500'
                    : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                }`}
              >
                الكل ({products.length})
              </button>
              {updatedCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setQuickFilter('updated');
                    setCurrentPage(1);
                  }}
                  className={`px-2.5 py-1 rounded-lg font-bold border transition-colors ${
                    quickFilter === 'updated'
                      ? 'bg-rose-600 text-white border-rose-500'
                      : 'bg-white dark:bg-slate-900 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/50'
                  }`}
                >
                  المحدّث ({updatedCount})
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setQuickFilter('queue');
                  setCurrentPage(1);
                }}
                className={`px-2.5 py-1 rounded-lg font-bold border transition-colors flex items-center gap-1 ${
                  quickFilter === 'queue'
                    ? 'bg-amber-500 text-slate-950 border-amber-400'
                    : 'bg-white dark:bg-slate-900 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800/50'
                }`}
              >
                <ShoppingCart className="w-3 h-3" />
                <span>السلة ({queueCount})</span>
              </button>
              {catalogAudit.totalWithIssues > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setQuickFilter('issues');
                    setCurrentPage(1);
                  }}
                  className={`px-2.5 py-1 rounded-lg font-bold border transition-colors ${
                    quickFilter === 'issues'
                      ? 'bg-rose-600 text-white border-rose-500'
                      : 'bg-white dark:bg-slate-900 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800/50'
                  }`}
                >
                  تنبيهات ({catalogAudit.totalWithIssues})
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 flex-wrap">
              {products.length > 0 && (
                <button
                  type="button"
                  onClick={handleCleanupCatalog}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg font-bold bg-teal-50 dark:bg-teal-950/50 hover:bg-teal-100 dark:hover:bg-teal-900/60 text-teal-700 dark:text-teal-300 border border-teal-200 dark:border-teal-800/60 transition-colors"
                  title="تنظيف الباركود من الرموز الزائدة وإزالة الأسعار السابقة المقلوبة وتصنيف الأصناف تلقائياً"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>تنظيف تلقائي</span>
                </button>
              )}
              {catalogAudit.missingBarcodeIds.size > 0 && (
                <button
                  type="button"
                  onClick={handleGenerateMissingBarcodes}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg font-bold bg-indigo-50 dark:bg-indigo-950/50 hover:bg-indigo-100 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800/60 transition-colors"
                  title="توليد باركود EAN-13 تلقائي للأصناف التي لا تملك باركود"
                >
                  <Wand2 className="w-3 h-3" />
                  <span>إكمال الباركود ({catalogAudit.missingBarcodeIds.size})</span>
                </button>
              )}
            </div>
          </div>

          {/* Collapsible Bulk Discount Calculator */}
          {showDiscountPanel && (
            <div className="p-2.5 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800/60 flex flex-wrap items-center justify-between gap-2 text-xs animate-fadeIn">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold text-amber-900 dark:text-amber-200">
                  خصم على {selectedIds.size > 0 ? `${selectedIds.size} صنف محدد` : `نتائج الفلتر (${filtered.length})`}:
                </span>
                <select
                  value={discountMode}
                  onChange={(e) => setDiscountMode(e.target.value as 'percent' | 'fixed')}
                  className="bg-white dark:bg-slate-900 border border-amber-300 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-bold text-slate-900 dark:text-white"
                >
                  <option value="percent">نسبة مئوية (%)</option>
                  <option value="fixed">مبلغ ثابت (ر.س)</option>
                </select>
                <input
                  type="number"
                  min="1"
                  max={discountMode === 'percent' ? 95 : 9999}
                  step="0.5"
                  value={discountValue}
                  onChange={(e) => setDiscountValue(e.target.value)}
                  className="w-20 bg-white dark:bg-slate-900 border border-amber-300 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-mono font-bold text-center text-slate-900 dark:text-white"
                />
                <select
                  value={discountRounding}
                  onChange={(e) =>
                    setDiscountRounding(e.target.value as 'none' | '0.95' | '0.50' | 'integer')
                  }
                  className="bg-white dark:bg-slate-900 border border-amber-300 dark:border-slate-700 rounded-lg px-2 py-1 text-xs text-slate-800 dark:text-slate-200"
                >
                  <option value="0.95">تقريب إلى .95</option>
                  <option value="0.50">تقريب إلى .50</option>
                  <option value="integer">رقم صحيح</option>
                  <option value="none">بدون تقريب</option>
                </select>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const targetSet =
                      selectedIds.size > 0
                        ? selectedIds
                        : new Set(filtered.map((p) => p.id));
                    const { updatedProducts, updatedCount: cnt } = applyBulkDiscountToProducts(
                      products,
                      targetSet,
                      {
                        mode: discountMode,
                        value: Number(discountValue) || 0,
                        rounding: discountRounding,
                      },
                      mappings
                    );
                    if (cnt > 0) {
                      onUpdateProducts(updatedProducts);
                      setActionNotice(`تم تطبيق الخصم على ${cnt} صنف ونقل السعر القديم إلى "السعر السابق".`);
                      setShowDiscountPanel(false);
                    } else {
                      setActionNotice('لم يتم تعديل أي صنف (تأكد من قيمة الخصم والأسعار).');
                    }
                  }}
                  className="px-3 py-1 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold transition-colors"
                >
                  تطبيق الخصم
                </button>
                <button
                  type="button"
                  onClick={() => setShowDiscountPanel(false)}
                  className="px-2 py-1 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-amber-100 dark:hover:bg-slate-800 font-semibold"
                >
                  إغلاق
                </button>
              </div>
            </div>
          )}

          {/* Contextual Multi-Select Bar */}
          {selectedIds.size > 0 && (
            <div className="p-2 rounded-xl bg-brand-50 dark:bg-brand-950/40 border border-brand-300 dark:border-brand-800 flex flex-wrap items-center justify-between gap-2 text-xs animate-fadeIn">
              <div className="flex items-center gap-2">
                <span className="font-bold text-brand-800 dark:text-brand-200">
                  تم تحديد {selectedIds.size} صنف
                </span>
                {filtered.length > selectedIds.size && (
                  <button
                    type="button"
                    onClick={() => setSelectedIds(new Set(filtered.map((p) => p.id)))}
                    className="text-[11px] font-bold text-brand-600 dark:text-brand-400 hover:underline"
                  >
                    تحديد كل النتائج ({filtered.length})
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {onAddToPrintQueue && (
                  <button
                    type="button"
                    onClick={handleAddSelectedToQueue}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold"
                  >
                    <ShoppingCart className="w-3 h-3" />
                    <span>إضافة للسلة</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleDeleteSelected}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-500 text-white font-bold"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>حذف المحدد</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="px-2 py-1 rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-800 font-semibold"
                >
                  إلغاء
                </button>
              </div>
            </div>
          )}

          {actionNotice && (
            <div className="px-3 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 text-emerald-800 dark:text-emerald-200 text-[11px] font-bold flex items-center justify-between">
              <span>✓ {actionNotice}</span>
              <button type="button" onClick={() => setActionNotice(null)} className="text-xs opacity-70 hover:opacity-100">
                ✕
              </button>
            </div>
          )}
        </div>

        {/* Modal Body: Products Table */}
        <div className="flex-1 overflow-y-auto p-6">
          {/* Products List Table */}
          {products.length === 0 ? (
            <div className="py-16 text-center space-y-4">
              <div className="w-16 h-16 rounded-2xl bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 mx-auto flex items-center justify-center text-slate-400">
                <Package className="w-8 h-8" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">قائمة الأصناف فارغة حالياً</h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto mt-1">
                  يمكنك إضافة أصنافك الخاصة يدوياً واحداً تلو الآخر، أو استيراد مئات الأصناف دفعة واحدة من ملف Excel.
                </p>
              </div>
              <div className="flex items-center justify-center gap-3 pt-2">
                <button
                  onClick={handleStartAdd}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white text-xs font-bold"
                >
                  <Plus className="w-4 h-4" />
                  <span>إضافة أول صنف يدوياً</span>
                </button>
                <button
                  onClick={() => {
                    onClose();
                    onOpenBulkImport();
                  }}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
                >
                  <FileSpreadsheet className="w-4 h-4" />
                  <span>استيراد ملف Excel</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto shadow-sm">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 dark:text-slate-400 uppercase tracking-wider sticky top-0 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3 w-12">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={
                            paginatedFiltered.length > 0 &&
                            paginatedFiltered.every((p) => selectedIds.has(p.id))
                          }
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setSelectedIds((prev) => {
                              const next = new Set(prev);
                              for (const item of paginatedFiltered) {
                                if (checked) next.add(item.id);
                                else next.delete(item.id);
                              }
                              return next;
                            });
                          }}
                          className="rounded border-slate-300 text-brand-600 focus:ring-0"
                          title="تحديد كل أصناف الصفحة"
                        />
                        <span>#</span>
                      </label>
                    </th>
                    <th className="py-2.5 px-3">المنتج</th>
                    <th className="py-2.5 px-3">السعر</th>
                    <th className="py-2.5 px-3">الباركود / الوحدة</th>
                    <th className="py-2.5 px-3 text-center">الكمية</th>
                    <th className="py-2.5 px-3 text-center">إجراءات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800/60 bg-white dark:bg-slate-900/40">
                  {paginatedFiltered.map((p, idx) => {
                    const rowNum = (safePage - 1) * PAGE_SIZE + idx + 1;
                    const isRowSelected = selectedIds.has(p.id);
                    const name = p.product_name || p['اسم المنتج'] || '-';
                    const price = p.price || p['السعر'] || '-';
                    const oldPrice = p.old_price || p['السعر السابق'] || '';
                    const barcode = p.barcode || p['الباركود'] || '-';
                    const unit = p.unit || p['الوحدة'] || '';
                    const qty = p.print_quantity || p.quantity || 1;
                    const cat = p.category || p['القسم'] || p.origin || p['بلد المنشأ'] || '';
                    const issueFlags = catalogAudit.byProductId.get(p.id);

                    return (
                      <tr
                        key={p.id || rowNum}
                        className={`transition-colors ${
                          isRowSelected
                            ? 'bg-brand-50/60 dark:bg-brand-950/30'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="py-2.5 px-3 text-slate-400 font-mono text-[11px]">
                          <label className="inline-flex items-center gap-1.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={isRowSelected}
                              onChange={() => toggleSelectRow(p.id)}
                              className="rounded border-slate-300 text-brand-600 focus:ring-0"
                            />
                            <span>{rowNum}</span>
                          </label>
                        </td>
                        <td className="py-2.5 px-3 font-semibold text-slate-900 dark:text-white max-w-xs">
                          <div>{name}</div>
                          {cat && cat !== '-' && (
                            <div className="text-[10px] text-slate-400 font-normal mt-0.5">{cat}</div>
                          )}
                          {issueFlags && (
                            <div className="flex flex-wrap gap-1 mt-1 text-[10px] font-bold">
                              {issueFlags.zeroPrice && (
                                <span className="px-1.5 py-0.2 rounded bg-rose-500/15 text-rose-600 dark:text-rose-300">
                                  سعر صفر/ناقص
                                </span>
                              )}
                              {issueFlags.belowCost && (
                                <span className="px-1.5 py-0.2 rounded bg-rose-600 text-white">
                                  خسارة: أقل من التكلفة!
                                </span>
                              )}
                              {issueFlags.priceAboveOld && (
                                <span className="px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                  السعر أعلى من السابق
                                </span>
                              )}
                              {issueFlags.missingBarcode && (
                                <span className="px-1.5 py-0.2 rounded bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                                  بدون باركود
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          {inlineEdit?.id === p.id && inlineEdit.field === 'price' ? (
                            <input
                              type="text"
                              autoFocus
                              value={inlineEdit.value}
                              onChange={(e) =>
                                setInlineEdit({ ...inlineEdit, value: e.target.value })
                              }
                              onBlur={commitInlineEdit}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitInlineEdit();
                                else if (e.key === 'Escape') setInlineEdit(null);
                              }}
                              className="w-20 bg-white dark:bg-slate-950 border-2 border-emerald-500 rounded-lg px-2 py-0.5 text-xs font-mono font-bold text-emerald-700 dark:text-emerald-300 focus:outline-none text-center"
                            />
                          ) : (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  setInlineEdit({
                                    id: p.id,
                                    field: 'price',
                                    value: String(price === '-' ? '' : price),
                                  })
                                }
                                title="انقر لتعديل السعر مباشرة"
                                className="text-emerald-600 dark:text-emerald-400 font-bold inline-flex items-center gap-1 hover:underline decoration-dashed cursor-text"
                              >
                                {price} <SaudiRiyalIcon />
                              </button>
                              {oldPrice && (
                                <span className="text-[11px] text-slate-400 line-through inline-flex items-center gap-0.5">
                                  {oldPrice} <SaudiRiyalIcon />
                                </span>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-mono text-[11px] text-slate-700 dark:text-slate-300">{barcode}</div>
                          {unit && unit !== '-' && (
                            <div className="text-[10px] text-slate-400">{unit}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          {inlineEdit?.id === p.id && inlineEdit.field === 'qty' ? (
                            <input
                              type="number"
                              min="0"
                              max="9999"
                              autoFocus
                              value={inlineEdit.value}
                              onChange={(e) =>
                                setInlineEdit({ ...inlineEdit, value: e.target.value })
                              }
                              onBlur={commitInlineEdit}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitInlineEdit();
                                else if (e.key === 'Escape') setInlineEdit(null);
                              }}
                              className="w-16 bg-white dark:bg-slate-950 border-2 border-brand-500 rounded-lg px-1.5 py-0.5 text-xs font-mono font-bold text-slate-900 dark:text-white focus:outline-none text-center"
                            />
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                setInlineEdit({
                                  id: p.id,
                                  field: 'qty',
                                  value: String(qty),
                                })
                              }
                              title="انقر لتعديل الكمية مباشرة"
                              className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-brand-50 dark:hover:bg-brand-950/50 text-slate-700 dark:text-slate-200 font-mono font-bold text-xs border border-slate-200 dark:border-slate-700 hover:border-brand-400 transition-colors cursor-text"
                            >
                              {qty}
                            </button>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center justify-center gap-1.5">
                            {onAddToPrintQueue && (
                              <button
                                type="button"
                                onClick={() => onAddToPrintQueue(p.id, Number(qty) || 1)}
                                className={`p-1.5 rounded-lg transition-colors ${
                                  printQueue[p.id]
                                    ? 'bg-amber-500/20 text-amber-700 dark:text-amber-300'
                                    : 'text-slate-500 dark:text-slate-400 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/40'
                                }`}
                                title={
                                  printQueue[p.id]
                                    ? `في سلة الطباعة (${printQueue[p.id]})`
                                    : 'إضافة لسلة الطباعة'
                                }
                              >
                                <ShoppingCart className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              onClick={() => handleStartEdit(p)}
                              className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-brand-600 dark:hover:text-brand-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
                              title="تعديل الصنف"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => handleDelete(p.id)}
                              className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
                              title="حذف من القائمة"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 flex flex-wrap items-center justify-between gap-3">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            عرض {paginatedFiltered.length} من {filtered.length} صنف
          </span>
          {totalPages > 1 && (
            <div className="flex items-center gap-2 text-xs">
              <button
                onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                disabled={safePage <= 1}
                className="px-3 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold disabled:opacity-40"
              >
                السابق
              </button>
              <span className="font-mono font-bold text-slate-700 dark:text-slate-300">
                صفحة {safePage} / {totalPages}
              </span>
              <button
                onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                disabled={safePage >= totalPages}
                className="px-3 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 font-bold disabled:opacity-40"
              >
                التالي
              </button>
            </div>
          )}
          <div className="flex items-center gap-2">
            {onOpenPrintQueue && queueCount > 0 && (
              <button
                type="button"
                onClick={onOpenPrintQueue}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-bold shadow-sm transition-all"
              >
                <ShoppingCart className="w-3.5 h-3.5" />
                <span>طباعة السلة ({queueCount})</span>
              </button>
            )}
            <button
              onClick={onClose}
              className="flex items-center gap-1.5 px-5 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white text-xs font-bold shadow-md shadow-brand-600/30 transition-all"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>حفظ وإغلاق</span>
            </button>
          </div>
        </div>
      </div>

      {/* Floating Add / Edit Product Modal Overlay */}
      {(isAddingNew || editingProduct) && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-3 sm:p-5 bg-slate-950/70 backdrop-blur-sm animate-fadeIn"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setIsAddingNew(false);
              setEditingProduct(null);
            }
          }}
        >
          <form
            onSubmit={handleSaveProduct}
            className="w-full max-w-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]"
          >
            {/* Floating Form Header */}
            <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950/70">
              <h3 className="text-sm font-black text-slate-900 dark:text-white flex items-center gap-2 truncate">
                <Sparkles className="w-4 h-4 text-amber-500 shrink-0" />
                <span className="truncate">
                  {isAddingNew ? 'إضافة صنف جديد' : `تعديل صنف: ${editingProduct?.product_name || ''}`}
                </span>
              </h3>
              <button
                type="button"
                onClick={() => {
                  setIsAddingNew(false);
                  setEditingProduct(null);
                }}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
                title="إغلاق"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Floating Form Body */}
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5 text-xs">
                <div className="sm:col-span-2">
                  <label className="block text-slate-600 dark:text-slate-400 mb-1 font-semibold">اسم المنتج *</label>
                  <input
                    type="text"
                    required
                    autoFocus
                    placeholder="مثال: زيت زيتون بكر ممتاز 1 لتر"
                    value={formData.product_name}
                    onChange={(e) => setFormData({ ...formData, product_name: e.target.value })}
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-900 dark:text-white focus:border-brand-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1 font-semibold flex items-center gap-1">
                    <span>السعر الحالي (</span>
                    <SaudiRiyalIcon />
                    <span>) *</span>
                  </label>
                  <input
                    type="text"
                    required
                    inputMode="decimal"
                    placeholder="مثال: 34.50"
                    value={formData.price}
                    onChange={(e) => setFormData({ ...formData, price: e.target.value })}
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-900 dark:text-white font-bold text-emerald-600 dark:text-emerald-400 focus:border-brand-500 focus:outline-none text-center font-mono"
                  />
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1 font-semibold">السعر السابق (اختياري)</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="مثال: 45.00"
                    value={formData.old_price}
                    onChange={(e) => setFormData({ ...formData, old_price: e.target.value })}
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-900 dark:text-white focus:border-brand-500 focus:outline-none font-mono"
                  />
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1 font-semibold">
                    سعر التكلفة 🔒 (خاص لا يُطبع)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="اختياري لحساب هامش الربح"
                    value={String(formData.cost_price ?? '')}
                    onChange={(e) => setFormData({ ...formData, cost_price: e.target.value })}
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-900 dark:text-white font-mono focus:border-brand-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1 font-semibold">رقم الباركود</label>
                  <div className="flex gap-1">
                    <input
                      type="text"
                      placeholder="مثال: 6281001234567"
                      value={formData.barcode}
                      onChange={(e) => setFormData({ ...formData, barcode: e.target.value })}
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-900 dark:text-white font-mono focus:border-brand-500 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setFormData({
                          ...formData,
                          barcode: `628${Math.floor(1000000000 + Math.random() * 9000000000)}`,
                        })
                      }
                      className="px-2.5 bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 rounded-xl border border-slate-300 dark:border-slate-700 text-[10px] font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap"
                      title="توليد باركود عشوائي"
                    >
                      توليد
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1 font-semibold">الوحدة / الحجم</label>
                  <input
                    type="text"
                    placeholder="مثال: حبة / كيس / كجم"
                    value={formData.unit}
                    onChange={(e) => setFormData({ ...formData, unit: e.target.value })}
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-900 dark:text-white focus:border-brand-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1 font-semibold">عدد الملصقات للطباعة</label>
                  <input
                    type="number"
                    min="1"
                    max="999"
                    value={formData.print_quantity}
                    onChange={(e) =>
                      setFormData({ ...formData, print_quantity: Math.max(1, parseInt(e.target.value, 10) || 1) })
                    }
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-900 dark:text-white font-bold text-center focus:border-brand-500 focus:outline-none font-mono"
                  />
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1 font-semibold">القسم / التصنيف</label>
                  <select
                    value={formData.category}
                    onChange={(e) => setFormData({ ...formData, category: e.target.value })}
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-900 dark:text-white focus:border-brand-500 focus:outline-none"
                  >
                    <option value="">-- اختر القسم --</option>
                    <option value="سوبرماركت ومواد غذائية">🛒 سوبرماركت ومواد غذائية</option>
                    <option value="مخبوزات وحلويات">🥐 مخبوزات وحلويات</option>
                    <option value="خضار وفواكه طازجة">🥦 خضار وفواكه طازجة</option>
                    <option value="لحوم ودواجن وأسماك">🥩 لحوم ودواجن وأسماك</option>
                    <option value="إلكترونيات وأجهزة ذكية">📱 إلكترونيات وأجهزة ذكية</option>
                    <option value="أزياء وملابس وأحذية">👕 أزياء وملابس وأحذية</option>
                    <option value="صيدلية وعناية صحية">💊 صيدلية وعناية صحية</option>
                    <option value="عطور وتجميل وعناية">🌸 عطور وتجميل وعناية</option>
                    <option value="عروض وتخفيضات موسمية">🏷️ عروض وتخفيضات موسمية</option>
                    <option value="ملصقات حرارية وطابعات باركود">🖨️ ملصقات حرارية وطابعات باركود</option>
                    <option value="عام / أقسام أخرى">📦 عام / أقسام أخرى</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1 font-semibold">بلد المنشأ</label>
                  <input
                    type="text"
                    placeholder="مثال: السعودية"
                    value={formData.origin}
                    onChange={(e) => setFormData({ ...formData, origin: e.target.value })}
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-900 dark:text-white focus:border-brand-500 focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2 md:col-span-3">
                  <label className="block text-slate-600 dark:text-slate-400 mb-1 font-semibold">
                    صورة المنتج (اختياري — تظهر تلقائياً في بوسترات العروض والمجلة)
                  </label>
                  <div className="flex flex-wrap items-center gap-3 p-2.5 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700">
                    {formData.product_image && (
                      <img
                        src={formData.product_image}
                        alt="صورة المنتج"
                        className="w-12 h-12 rounded-lg object-contain bg-white border border-slate-200 dark:border-slate-700"
                      />
                    )}
                    <label className="px-3 py-1.5 rounded-lg bg-brand-600 hover:bg-brand-500 text-white text-xs font-bold cursor-pointer transition-colors">
                      <span>{formData.product_image ? 'تغيير الصورة' : 'اختيار صورة للمنتج'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          e.target.value = '';
                          try {
                            const { dataUrl } = await readAndCompressImageFile(file, 700);
                            if (dataUrl) setFormData((prev) => ({ ...prev, product_image: dataUrl }));
                          } catch {}
                        }}
                      />
                    </label>
                    <input
                      type="url"
                      dir="ltr"
                      placeholder="أو الصق رابط الصورة https://..."
                      value={formData.product_image?.startsWith('data:') ? '' : formData.product_image || ''}
                      onChange={(e) => setFormData({ ...formData, product_image: e.target.value })}
                      className="flex-1 min-w-[160px] bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-900 dark:text-white outline-none focus:border-brand-500"
                    />
                    {formData.product_image && (
                      <button
                        type="button"
                        onClick={() => setFormData({ ...formData, product_image: '' })}
                        className="text-xs font-bold text-rose-500 hover:underline"
                      >
                        مسح الصورة
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Live Margin Feedback when Cost is filled */}
              {(() => {
                const sell = parseFloat(String(formData.price ?? ''));
                const cost = parseFloat(String(formData.cost_price ?? ''));
                if (!isNaN(sell) && sell > 0 && !isNaN(cost) && cost > 0) {
                  const diff = sell - cost;
                  const pct = (diff / sell) * 100;
                  return (
                    <div
                      className={`p-2.5 rounded-xl text-xs font-bold flex items-center justify-between border ${
                        diff < 0
                          ? 'bg-rose-500/15 border-rose-500 text-rose-700 dark:text-rose-300'
                          : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                      }`}
                    >
                      <span>
                        {diff < 0
                          ? `⚠️ تحذير: السعر أقل من التكلفة بخسارة ${Math.abs(diff).toFixed(2)} ر.س`
                          : `✅ صافي الربح المتوقع: +${diff.toFixed(2)} ر.س`}
                      </span>
                      <span className="font-mono">{pct.toFixed(1)}%</span>
                    </div>
                  );
                }
                return null;
              })()}
            </div>

            {/* Floating Form Footer */}
            <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setIsAddingNew(false);
                  setEditingProduct(null);
                }}
                className="px-4 py-2 rounded-xl bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-semibold"
              >
                إلغاء
              </button>
              <button
                type="submit"
                className="flex items-center gap-1.5 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-md shadow-emerald-600/30"
              >
                <Save className="w-4 h-4" />
                <span>حفظ الصنف</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
