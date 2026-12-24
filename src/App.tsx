import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Eye, Plus, Sliders, X } from 'lucide-react';
import { TagTemplate, TagElement, ProductItem, FieldMapping } from './types';
import { PRESET_TEMPLATES } from './data/presetTemplates';
import { DEFAULT_SAMPLE_PRODUCTS } from './data/sampleProducts';
import { autoSuggestMappings } from './utils/excelParser';
import {
  loadTemplateFromStorage,
  saveTemplateToStorage,
  loadProductsFromStorage,
  loadProductsMeta,
  saveProductsToStorage,
  ensureUniqueProductIds,
  loadMappingsFromStorage,
  saveMappingsToStorage,
  loadPrintQueueFromStorage,
  savePrintQueueToStorage,
  rememberTemplateForSize,
  safeGetItem,
  safeSetItem,
  idbGet,
} from './utils/storage';
import { Navbar } from './components/Navbar';
import { Sidebar } from './components/Editor/Sidebar';
import { Canvas } from './components/Editor/Canvas';
import { PropertiesPanel } from './components/Editor/PropertiesPanel';
import { ImportWizard } from './components/BulkImport/ImportWizard';
import { PrintPreviewModal } from './components/PrintPreview/PrintPreviewModal';
import { TemplatesModal } from './components/TemplatesModal';
import { PresetSizesModal } from './components/PresetSizesModal';
import { ProductManagerModal } from './components/ProductManagerModal';
import { QuickPriceEditorModal } from './components/QuickPriceEditorModal';
import { StoreSettingsModal } from './components/StoreSettingsModal';
import { ScanPrintModal } from './components/ScanPrintModal';
import { QuickSearchModal } from './components/QuickSearchModal';
import { PromoFlyerModal } from './components/PromoFlyerModal';
import { AutoTemplateRulesModal } from './components/AutoTemplateRulesModal';
import { DashboardView } from './components/Dashboard/DashboardView';
import { rescaleTemplateToSize } from './utils/tagRenderer';
import { RestoreBackupResult } from './utils/backup';
import { ParsedBrochureResult } from './utils/brochureJsonParser';
import {
  loadCloudConfig,
  parseCloudInviteFromLocation,
  pullWorkspaceFromCloud,
  pushWorkspaceToCloud,
} from './utils/cloudSync';

export const App: React.FC = () => {
  // View Mode: 'dashboard' | 'editor'
  const [viewMode, setViewMode] = useState<'dashboard' | 'editor'>('editor');

  // Load initial template (loads saved template or Half A4 template immediately)
  const [template, setTemplate] = useState<TagTemplate>(() =>
    loadTemplateFromStorage(PRESET_TEMPLATES[0])
  );

  // Undo / Redo History Stack
  const [history, setHistory] = useState<TagTemplate[]>([template]);
  const [historyIndex, setHistoryIndex] = useState<number>(0);

  // Products and Mappings
  const [products, setProducts] = useState<ProductItem[]>(() =>
    loadProductsFromStorage(DEFAULT_SAMPLE_PRODUCTS)
  );

  const [mappings, setMappings] = useState<FieldMapping[]>(() =>
    loadMappingsFromStorage(
      autoSuggestMappings(
        ['product_name', 'price', 'old_price', 'barcode', 'unit', 'discount_percentage', 'origin', 'category', 'description'],
        ['اسم المنتج', 'السعر', 'السعر السابق', 'الباركود', 'الوحدة', 'بلد المنشأ', 'نسبة الخصم', 'القسم', 'المواصفات']
      )
    )
  );

  const productsHydratedRef = useRef<boolean>(false);
  const productsMutatedBeforeHydrationRef = useRef<boolean>(false);
  const isInitialProductsMountRef = useRef<boolean>(true);
  const latestProductsRef = useRef<ProductItem[]>(products);
  latestProductsRef.current = products;

  // Hydrate full products list from IndexedDB if a previous large import exceeded localStorage
  useEffect(() => {
    idbGet<ProductItem[]>('pricetag_products').then((idbProducts) => {
      productsHydratedRef.current = true;
      if (productsMutatedBeforeHydrationRef.current) return;

      const meta = loadProductsMeta();
      // If localStorage already holds the complete authoritative list (including empty `[]`), never restore old IDB items
      if (meta && !meta.truncated) return;

      if (
        Array.isArray(idbProducts) &&
        (meta?.truncated ? idbProducts.length > 0 : idbProducts.length > latestProductsRef.current.length)
      ) {
        const { items, changed } = ensureUniqueProductIds(idbProducts);
        setProducts(items);
        if (changed) {
          saveProductsToStorage(items);
        }
      }
    });
  }, []);

  const [selectedElementId, setSelectedElementId] = useState<string | null>(null);
  const [sampleProductIndex, setSampleProductIndex] = useState<number>(0);
  const [mobileEditorTab, setMobileEditorTab] = useState<'canvas' | 'elements' | 'properties'>('canvas');
  const [showElementsPanel, setShowElementsPanel] = useState<boolean>(true);
  const [showPropertiesPanel, setShowPropertiesPanel] = useState<boolean>(true);

  // Modal Open States
  const [isTemplatesOpen, setIsTemplatesOpen] = useState<boolean>(false);
  const [isBulkImportOpen, setIsBulkImportOpen] = useState<boolean>(false);
  const [isPrintPreviewOpen, setIsPrintPreviewOpen] = useState<boolean>(false);
  const [isPresetSizesOpen, setIsPresetSizesOpen] = useState<boolean>(false);
  const [isProductManagerOpen, setIsProductManagerOpen] = useState<boolean>(false);
  const [isQuickPriceOpen, setIsQuickPriceOpen] = useState<boolean>(false);
  const [isStoreSettingsOpen, setIsStoreSettingsOpen] = useState<boolean>(false);
  const [isScanPrintOpen, setIsScanPrintOpen] = useState<boolean>(false);
  const [isQuickSearchOpen, setIsQuickSearchOpen] = useState<boolean>(false);
  const [isPromoFlyerOpen, setIsPromoFlyerOpen] = useState<boolean>(false);
  const [isAutoRulesOpen, setIsAutoRulesOpen] = useState<boolean>(false);
  const [pendingBrochureImport, setPendingBrochureImport] = useState<ParsedBrochureResult | null>(null);
  const handleBrochureJsonImported = useCallback((brochure: ParsedBrochureResult) => {
    setPendingBrochureImport(brochure);
    setIsPromoFlyerOpen(true);
  }, []);
  const [quickPriceProductIndex, setQuickPriceProductIndex] = useState<number>(0);
  const [printCategoryFilter, setPrintCategoryFilter] = useState<string | undefined>(undefined);
  const [printInitialSource, setPrintInitialSource] = useState<'all' | 'queue' | 'updated'>('all');
  const [printQueue, setPrintQueue] = useState<Record<string, number>>(() =>
    loadPrintQueueFromStorage()
  );

  // Theme State: 'dark' | 'light'
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    const saved = safeGetItem('pricetag_theme');
    if (saved === 'light' || saved === 'dark') return saved;
    return 'dark';
  });

  useEffect(() => {
    safeSetItem('pricetag_theme', theme);
    if (theme === 'dark') {
      document.documentElement.classList.add('dark');
      document.documentElement.classList.remove('light');
    } else {
      document.documentElement.classList.remove('dark');
      document.documentElement.classList.add('light');
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  };

  const suppressAutoCloudPushRef = useRef<boolean>(false);

  // Auto-connect via #sync= link or auto-pull workspace/catalog from Supabase on startup
  useEffect(() => {
    const inviteCfg = parseCloudInviteFromLocation();
    const cfg = inviteCfg || loadCloudConfig();
    if (!cfg.enabled || !cfg.supabaseUrl || !cfg.supabaseAnonKey) return;
    if (!inviteCfg && !cfg.autoSync) return;

    const shouldPullProducts = Boolean(inviteCfg) || latestProductsRef.current.length <= 15;
    suppressAutoCloudPushRef.current = true;
    pullWorkspaceFromCloud(cfg, { includeProducts: shouldPullProducts })
      .then((restored) => {
        if (restored.activeTemplate) setTemplate(restored.activeTemplate);
        if (restored.mappings) setMappings(restored.mappings);
        if (restored.products) {
          productsMutatedBeforeHydrationRef.current = true;
          setProducts(restored.products);
        }
        if (restored.printQueue) setPrintQueue(restored.printQueue);
      })
      .catch(() => {})
      .finally(() => {
        window.setTimeout(() => {
          suppressAutoCloudPushRef.current = false;
        }, 1000);
      });
  }, []);

  // Debounced background sync for settings, template, mappings & print queue
  useEffect(() => {
    if (suppressAutoCloudPushRef.current) return;
    const cfg = loadCloudConfig();
    if (!cfg.enabled || !cfg.autoSync || !cfg.supabaseUrl || !cfg.supabaseAnonKey) return;

    const timer = window.setTimeout(() => {
      pushWorkspaceToCloud(cfg, {
        activeTemplate: template,
        mappings,
        printQueue,
        includeProducts: false,
      }).catch(() => {});
    }, 1800);

    return () => window.clearTimeout(timer);
  }, [template, mappings, printQueue]);

  // Save to storage safely with debounce so rapid UI interactions (dragging, price edits, large product lists) never block the main thread
  useEffect(() => {
    const timer = window.setTimeout(() => {
      saveTemplateToStorage(template);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [template]);

  useEffect(() => {
    if (isInitialProductsMountRef.current) {
      isInitialProductsMountRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      saveProductsToStorage(products);
    }, 150);
    const cloudTimer = window.setTimeout(() => {
      if (suppressAutoCloudPushRef.current) return;
      const cfg = loadCloudConfig();
      if (!cfg.enabled || !cfg.autoSync || !cfg.supabaseUrl || !cfg.supabaseAnonKey) return;
      pushWorkspaceToCloud(cfg, {
        activeTemplate: template,
        mappings,
        products,
        includeProducts: true,
        printQueue,
      }).catch(() => {});
    }, 2500);
    const flushNow = () => {
      window.clearTimeout(timer);
      saveProductsToStorage(latestProductsRef.current);
    };
    window.addEventListener('beforeunload', flushNow);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(cloudTimer);
      window.removeEventListener('beforeunload', flushNow);
    };
  }, [products]);

  const applyProductsUpdate = useCallback(
    (nextOrUpdater: ProductItem[] | ((prev: ProductItem[]) => ProductItem[])) => {
      productsMutatedBeforeHydrationRef.current = true;
      const resolvedRaw =
        typeof nextOrUpdater === 'function'
          ? nextOrUpdater(latestProductsRef.current)
          : nextOrUpdater;
      const { items } = ensureUniqueProductIds(resolvedRaw);
      latestProductsRef.current = items;
      setProducts(items);
      saveProductsToStorage(items);
      if (sampleProductIndex >= items.length) {
        setSampleProductIndex(Math.max(0, items.length - 1));
      }
      if (productsHydratedRef.current) {
        const validIds = new Set(items.map((p) => p.id));
        setPrintQueue((prev) => {
          const entries = Object.entries(prev).filter(([id]) => validIds.has(id));
          if (entries.length === Object.keys(prev).length) return prev;
          return Object.fromEntries(entries);
        });
      }
    },
    [sampleProductIndex]
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      saveMappingsToStorage(mappings);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [mappings]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      savePrintQueueToStorage(printQueue);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [printQueue]);

  const handleAddToPrintQueue = useCallback((productId: string, qty = 1) => {
    if (!productId) return;
    const validQty = Math.max(1, Math.min(999, Math.round(qty) || 1));
    setPrintQueue((prev) => ({ ...prev, [productId]: validQty }));
  }, []);

  const handleClearPrintQueue = useCallback(() => {
    setPrintQueue({});
  }, []);

  const printQueueCount = useMemo(() => Object.keys(printQueue).length, [printQueue]);

  // Update Template with history support
  const handleUpdateTemplate = useCallback(
    (newTemplate: TagTemplate, addToHistory = true) => {
      // Keep full-card uploaded template background element synced with template dimensions
      const hasTemplateBg = newTemplate.elements.some(
        (el) =>
          el.id === 'el_template_bg' &&
          (el.width !== newTemplate.widthMm || el.height !== newTemplate.heightMm)
      );
      const normalizedTemplate: TagTemplate = hasTemplateBg
        ? {
            ...newTemplate,
            elements: newTemplate.elements.map((el) =>
              el.id === 'el_template_bg'
                ? { ...el, left: 0, top: 0, width: newTemplate.widthMm, height: newTemplate.heightMm }
                : el
            ),
          }
        : newTemplate;

      setTemplate(normalizedTemplate);
      if (addToHistory) {
        setHistory((prev) => {
          const newHistory = prev.slice(0, historyIndex + 1);
          return [...newHistory, normalizedTemplate];
        });
        setHistoryIndex((prev) => prev + 1);
      }
    },
    [historyIndex]
  );

  // Undo Handler
  const handleUndo = useCallback(() => {
    if (historyIndex > 0) {
      const prevIndex = historyIndex - 1;
      setHistoryIndex(prevIndex);
      setTemplate(history[prevIndex]);
    }
  }, [historyIndex, history]);

  // Redo Handler
  const handleRedo = useCallback(() => {
    if (historyIndex < history.length - 1) {
      const nextIndex = historyIndex + 1;
      setHistoryIndex(nextIndex);
      setTemplate(history[nextIndex]);
    }
  }, [historyIndex, history]);

  // Add Element Handler
  const handleAddElement = (element: TagElement) => {
    const updated = {
      ...template,
      elements: [...template.elements, element],
    };
    handleUpdateTemplate(updated);
    setSelectedElementId(element.id);
  };

  // Keyboard Shortcuts (Ctrl+Z, Ctrl+Y, Ctrl+P, Ctrl+D, Arrow Nudge, Delete)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setIsQuickSearchOpen((prev) => !prev);
        return;
      }

      const targetTag = (e.target as HTMLElement | null)?.tagName || '';
      const isEditingInput =
        targetTag === 'INPUT' ||
        targetTag === 'TEXTAREA' ||
        targetTag === 'SELECT' ||
        (e.target as HTMLElement | null)?.isContentEditable;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        if (isEditingInput) return;
        e.preventDefault();
        handleUndo();
        return;
      }
      if (
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') ||
        ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'z')
      ) {
        if (isEditingInput) return;
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setIsPrintPreviewOpen(true);
        return;
      }

      const anyModalOpen =
        isTemplatesOpen ||
        isBulkImportOpen ||
        isPrintPreviewOpen ||
        isPresetSizesOpen ||
        isProductManagerOpen ||
        isQuickPriceOpen ||
        isStoreSettingsOpen ||
        isScanPrintOpen ||
        isQuickSearchOpen ||
        isPromoFlyerOpen ||
        isAutoRulesOpen;
      if (anyModalOpen || isEditingInput || viewMode !== 'editor' || !selectedElementId) return;

      const selectedEl = template.elements.find((el) => el.id === selectedElementId);
      if (!selectedEl) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
        e.preventDefault();
        const clone: TagElement = {
          ...selectedEl,
          id: `el_copy_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          name: `${selectedEl.name} (نسخة)`,
          left: Math.min(template.widthMm - 2, Number((selectedEl.left + 3).toFixed(1))),
          top: Math.min(template.heightMm - 2, Number((selectedEl.top + 3).toFixed(1))),
          zIndex: template.elements.length + 1,
        };
        handleUpdateTemplate({ ...template, elements: [...template.elements, clone] });
        setSelectedElementId(clone.id);
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && !selectedEl.locked) {
        e.preventDefault();
        handleUpdateTemplate({
          ...template,
          elements: template.elements.filter((el) => el.id !== selectedEl.id),
        });
        setSelectedElementId(null);
        return;
      }

      if (
        !selectedEl.locked &&
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown')
      ) {
        e.preventDefault();
        const step = e.shiftKey ? 2 : 0.5;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        handleUpdateTemplate({
          ...template,
          elements: template.elements.map((el) =>
            el.id === selectedEl.id
              ? {
                  ...el,
                  left: Number((el.left + dx).toFixed(2)),
                  top: Number((el.top + dy).toFixed(2)),
                }
              : el
          ),
        });
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    handleUndo,
    handleRedo,
    handleUpdateTemplate,
    template,
    selectedElementId,
    viewMode,
    isTemplatesOpen,
    isBulkImportOpen,
    isPrintPreviewOpen,
    isPresetSizesOpen,
    isProductManagerOpen,
    isQuickPriceOpen,
    isStoreSettingsOpen,
    isScanPrintOpen,
    isQuickSearchOpen,
    isPromoFlyerOpen,
    isAutoRulesOpen,
  ]);

  const handleOpenPrintPreview = (
    filterCategory?: string,
    source: 'all' | 'queue' | 'updated' = 'all'
  ) => {
    setPrintCategoryFilter(filterCategory);
    setPrintInitialSource(source);
    setIsPrintPreviewOpen(true);
  };

  // Products to pass to print preview (only computed when print preview is open)
  const printProducts = useMemo(() => {
    if (!isPrintPreviewOpen) return [];
    if (!printCategoryFilter) return products;
    const catLower = printCategoryFilter.toLowerCase();
    return products.filter(
      (p) =>
        p.category_id === printCategoryFilter ||
        (p.category && String(p.category).toLowerCase().includes(catLower))
    );
  }, [isPrintPreviewOpen, printCategoryFilter, products]);

  return (
    <div className="flex flex-col h-dvh w-full overflow-hidden bg-slate-100 dark:bg-slate-950 text-slate-800 dark:text-slate-100 font-sans transition-colors">
      {/* Top Navigation Bar */}
      <Navbar
        template={template}
        onUpdateTemplate={handleUpdateTemplate}
        products={products}
        currentProduct={products[sampleProductIndex]}
        mappings={mappings}
        canUndo={historyIndex > 0}
        canRedo={historyIndex < history.length - 1}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onOpenTemplates={() => setIsTemplatesOpen(true)}
        onOpenBulkImport={() => setIsBulkImportOpen(true)}
        onOpenPrintPreview={() => handleOpenPrintPreview()}
        onOpenPresetSizes={() => setIsPresetSizesOpen(true)}
        onOpenProductManager={() => setIsProductManagerOpen(true)}
        onOpenQuickPriceEditor={(idx = 0) => {
          setQuickPriceProductIndex(idx);
          setIsQuickPriceOpen(true);
        }}
        onOpenStoreSettings={() => setIsStoreSettingsOpen(true)}
        onOpenScanPrint={() => setIsScanPrintOpen(true)}
        onOpenQuickSearch={() => setIsQuickSearchOpen(true)}
        onOpenPromoFlyer={() => setIsPromoFlyerOpen(true)}
        onImportBrochureJson={handleBrochureJsonImported}
        onOpenAutoRules={() => setIsAutoRulesOpen(true)}
        printQueueCount={printQueueCount}
        onOpenPrintQueue={() => handleOpenPrintPreview(undefined, 'queue')}
        theme={theme}
        onToggleTheme={toggleTheme}
        viewMode={viewMode}
        onViewModeChange={setViewMode}
      />

      {/* Main Content: Dashboard View OR Designer Studio */}
      {viewMode === 'dashboard' ? (
        <DashboardView
          products={products}
          template={template}
          mappings={mappings}
          onUpdateProducts={applyProductsUpdate}
          onOpenDesigner={() => setViewMode('editor')}
          onOpenPrintPreview={(cat) => handleOpenPrintPreview(cat, 'all')}
          onOpenPrintUpdated={() => handleOpenPrintPreview(undefined, 'updated')}
          onOpenPrintQueue={() => handleOpenPrintPreview(undefined, 'queue')}
          printQueue={printQueue}
          onAddToPrintQueue={handleAddToPrintQueue}
          onOpenScanPrint={() => setIsScanPrintOpen(true)}
          onOpenPromoFlyer={() => setIsPromoFlyerOpen(true)}
          onOpenAutoRules={() => setIsAutoRulesOpen(true)}
          onOpenStoreSettings={() => setIsStoreSettingsOpen(true)}
          onOpenBulkImport={() => setIsBulkImportOpen(true)}
          onOpenProductManager={() => setIsProductManagerOpen(true)}
          onOpenTemplates={() => setIsTemplatesOpen(true)}
          onOpenQuickPriceEditor={(idx = 0) => {
            setQuickPriceProductIndex(idx);
            setIsQuickPriceOpen(true);
          }}
          onSelectProductForEditor={(idx) => {
            setSampleProductIndex(idx);
            setViewMode('editor');
          }}
        />
      ) : (
        <div className="flex-1 flex flex-col overflow-hidden min-h-0">
          <div className="flex-1 flex flex-col lg:flex-row overflow-hidden min-h-0">
            {/* Left Elements / Canvas Settings Sidebar (Desktop column / Mobile bottom drawer) */}
            <div
              className={`${
                mobileEditorTab === 'elements'
                  ? 'order-2 flex flex-col h-[45vh] max-h-[380px] w-full border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 z-30 shadow-2xl flex-shrink-0'
                  : 'hidden'
              } lg:order-1 ${
                showElementsPanel ? 'lg:flex' : 'lg:hidden'
              } lg:flex-col lg:h-full lg:w-auto lg:border-t-0 lg:shadow-none lg:max-h-none`}
            >
              <div className="flex lg:hidden items-center justify-between px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 flex-shrink-0">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Plus className="w-3.5 h-3.5 text-brand-500" />
                  <span>إضافة عناصر البطاقة</span>
                </span>
                <button
                  onClick={() => setMobileEditorTab('canvas')}
                  className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
                >
                  <span>إغلاق / تكبير المعاينة</span>
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-hidden">
                <Sidebar
                  template={template}
                  onUpdateTemplate={handleUpdateTemplate}
                  onAddElement={handleAddElement}
                  selectedElementId={selectedElementId}
                  onOpenPresetSizes={() => setIsPresetSizesOpen(true)}
                />
              </div>
            </div>

            {/* Central Visual Workspace (Always visible on both Mobile & Desktop) */}
            <div className="order-1 lg:order-2 flex-1 min-w-0 min-h-[220px] flex overflow-hidden">
              <Canvas
                template={template}
                onUpdateTemplate={handleUpdateTemplate}
                selectedElementId={selectedElementId}
                onSelectElement={setSelectedElementId}
                sampleProducts={products}
                currentProductIndex={sampleProductIndex}
                onSelectProductIndex={setSampleProductIndex}
                mappings={mappings}
                showElementsPanel={showElementsPanel}
                onToggleElementsPanel={() => setShowElementsPanel((prev) => !prev)}
                showPropertiesPanel={showPropertiesPanel}
                onTogglePropertiesPanel={() => setShowPropertiesPanel((prev) => !prev)}
                printQueue={printQueue}
                onAddToPrintQueue={handleAddToPrintQueue}
              />
            </div>

            {/* Right Properties & Layers Inspector (Desktop column / Mobile bottom drawer) */}
            <div
              className={`${
                mobileEditorTab === 'properties'
                  ? 'order-2 flex flex-col h-[45vh] max-h-[380px] w-full border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 z-30 shadow-2xl flex-shrink-0'
                  : 'hidden'
              } lg:order-3 ${
                showPropertiesPanel ? 'lg:flex' : 'lg:hidden'
              } lg:flex-col lg:h-full lg:w-auto lg:border-t-0 lg:shadow-none lg:max-h-none`}
            >
              <div className="flex lg:hidden items-center justify-between px-3 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 flex-shrink-0">
                <span className="text-xs font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Sliders className="w-3.5 h-3.5 text-brand-500" />
                  <span>الخصائص والأسعار</span>
                </span>
                <button
                  onClick={() => setMobileEditorTab('canvas')}
                  className="flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-200/70 dark:hover:bg-slate-800 transition-colors"
                >
                  <span>إغلاق / تكبير المعاينة</span>
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex-1 min-h-0 overflow-hidden">
                <PropertiesPanel
                  template={template}
                  onUpdateTemplate={handleUpdateTemplate}
                  selectedElementId={selectedElementId}
                  onSelectElement={setSelectedElementId}
                  onOpenPresetSizes={() => setIsPresetSizesOpen(true)}
                  currentProduct={products[sampleProductIndex]}
                  mappings={mappings}
                  onUpdateProduct={(updated) => {
                    setProducts((prev) => {
                      const next = [...prev];
                      next[sampleProductIndex] = updated;
                      return next;
                    });
                  }}
                  onOpenSaveTemplateModal={() => setIsTemplatesOpen(true)}
                />
              </div>
            </div>
          </div>

          {/* Mobile Bottom Navigation Bar (< lg) */}
          <nav className="lg:hidden flex items-center justify-around h-14 bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 px-2 z-40 flex-shrink-0">
            <button
              onClick={() => setMobileEditorTab('canvas')}
              className={`flex-1 flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-bold transition-colors ${
                mobileEditorTab === 'canvas'
                  ? 'text-brand-600 dark:text-brand-400 bg-brand-50 dark:bg-brand-950/50'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Eye className="w-4 h-4" />
              <span>معاينة البطاقة</span>
            </button>

            <button
              onClick={() => setMobileEditorTab(mobileEditorTab === 'elements' ? 'canvas' : 'elements')}
              className={`flex-1 flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-bold transition-colors ${
                mobileEditorTab === 'elements'
                  ? 'text-brand-600 dark:text-brand-400 bg-brand-50 dark:bg-brand-950/50'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <Plus className="w-4 h-4" />
              <span>إضافة عناصر</span>
            </button>

            <button
              onClick={() => setMobileEditorTab(mobileEditorTab === 'properties' ? 'canvas' : 'properties')}
              className={`relative flex-1 flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[11px] font-bold transition-colors ${
                mobileEditorTab === 'properties'
                  ? 'text-brand-600 dark:text-brand-400 bg-brand-50 dark:bg-brand-950/50'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              <div className="relative">
                <Sliders className="w-4 h-4" />
                {selectedElementId && (
                  <span className="absolute -top-0.5 -right-1 w-2 h-2 rounded-full bg-brand-500 ring-2 ring-white dark:ring-slate-900" />
                )}
              </div>
              <span>الخصائص والأسعار</span>
            </button>
          </nav>
        </div>
      )}

      {/* Modals (Conditionally mounted so closed modals consume zero CPU/memory) */}
      {isQuickSearchOpen && (
        <QuickSearchModal
          isOpen={isQuickSearchOpen}
          onClose={() => setIsQuickSearchOpen(false)}
          products={products}
          template={template}
          mappings={mappings}
          printQueue={printQueue}
          onAddToPrintQueue={handleAddToPrintQueue}
          onSelectProductIndex={(idx) => {
            setSampleProductIndex(idx);
            setViewMode('editor');
          }}
          onOpenQuickPriceEditor={(idx) => {
            setQuickPriceProductIndex(idx);
            setIsQuickPriceOpen(true);
          }}
        />
      )}

      {isQuickPriceOpen && (
        <QuickPriceEditorModal
          isOpen={isQuickPriceOpen}
          onClose={() => setIsQuickPriceOpen(false)}
          products={products}
          template={template}
          onUpdateTemplate={handleUpdateTemplate}
          mappings={mappings}
          initialProductIndex={quickPriceProductIndex}
          onUpdateProduct={(updatedProduct, index) => {
            applyProductsUpdate((prev) => {
              const next = [...prev];
              if (index >= 0 && index < next.length) {
                next[index] = updatedProduct;
              }
              return next;
            });
          }}
          printQueue={printQueue}
          onAddToPrintQueue={handleAddToPrintQueue}
          onOpenPrintQueue={() => handleOpenPrintPreview(undefined, 'queue')}
          onOpenPrintPreview={() => handleOpenPrintPreview()}
        />
      )}

      {isTemplatesOpen && (
        <TemplatesModal
          isOpen={isTemplatesOpen}
          onClose={() => setIsTemplatesOpen(false)}
          onSelectTemplate={(tpl) => {
            rememberTemplateForSize(tpl);
            handleUpdateTemplate(tpl);
            setSelectedElementId(null);
          }}
          currentTemplateId={template.id}
          activeTemplate={template}
          onImportBrochureJson={handleBrochureJsonImported}
        />
      )}

      {isBulkImportOpen && (
        <ImportWizard
          isOpen={isBulkImportOpen}
          onClose={() => setIsBulkImportOpen(false)}
          template={template}
          products={products}
          mappings={mappings}
          onApplyProducts={(newProducts, newMappings) => {
            applyProductsUpdate(newProducts);
            setMappings(newMappings);
            setSampleProductIndex(0);
          }}
        />
      )}

      {isProductManagerOpen && (
        <ProductManagerModal
          isOpen={isProductManagerOpen}
          onClose={() => setIsProductManagerOpen(false)}
          products={products}
          mappings={mappings}
          onUpdateProducts={applyProductsUpdate}
          onOpenBulkImport={() => setIsBulkImportOpen(true)}
          printQueue={printQueue}
          onAddToPrintQueue={handleAddToPrintQueue}
          onOpenPrintQueue={() => {
            setIsProductManagerOpen(false);
            handleOpenPrintPreview(undefined, 'queue');
          }}
        />
      )}

      {isPrintPreviewOpen && (
        <PrintPreviewModal
          isOpen={isPrintPreviewOpen}
          onClose={() => {
            setIsPrintPreviewOpen(false);
            setPrintCategoryFilter(undefined);
            setPrintInitialSource('all');
          }}
          template={template}
          onUpdateTemplate={handleUpdateTemplate}
          products={printProducts}
          mappings={mappings}
          printQueue={printQueue}
          initialSource={printInitialSource}
          onClearPrintQueue={handleClearPrintQueue}
        />
      )}

      {isStoreSettingsOpen && (
        <StoreSettingsModal
          isOpen={isStoreSettingsOpen}
          onClose={() => setIsStoreSettingsOpen(false)}
          template={template}
          onUpdateTemplate={handleUpdateTemplate}
          products={products}
          mappings={mappings}
          onRestoreBackup={(restored: RestoreBackupResult) => {
            if (restored.activeTemplate) handleUpdateTemplate(restored.activeTemplate);
            if (restored.mappings) setMappings(restored.mappings);
            if (restored.products) applyProductsUpdate(restored.products);
            if (restored.printQueue) setPrintQueue(restored.printQueue);
          }}
        />
      )}

      {isPresetSizesOpen && (
        <PresetSizesModal
          isOpen={isPresetSizesOpen}
          onClose={() => setIsPresetSizesOpen(false)}
          template={template}
          onSwitchToTemplate={(tpl) => {
            handleUpdateTemplate(tpl);
            setSelectedElementId(null);
          }}
          onSelectSize={(w, h, rescale = true) => {
            if (rescale) {
              handleUpdateTemplate(rescaleTemplateToSize(template, w, h));
            } else {
              handleUpdateTemplate({
                ...template,
                widthMm: w,
                heightMm: h,
              });
            }
          }}
        />
      )}

      {isScanPrintOpen && (
        <ScanPrintModal
          isOpen={isScanPrintOpen}
          onClose={() => setIsScanPrintOpen(false)}
          products={products}
          template={template}
          mappings={mappings}
          printQueue={printQueue}
          onAddToPrintQueue={handleAddToPrintQueue}
          onOpenPrintQueue={() => handleOpenPrintPreview(undefined, 'queue')}
        />
      )}

      {isPromoFlyerOpen && (
        <PromoFlyerModal
          isOpen={isPromoFlyerOpen}
          onClose={() => setIsPromoFlyerOpen(false)}
          products={products}
          mappings={mappings}
          printQueue={printQueue}
          initialBrochure={pendingBrochureImport}
          onClearInitialBrochure={() => setPendingBrochureImport(null)}
          onAddBrochureToCatalog={(items) =>
            applyProductsUpdate((prev) => [...items, ...prev])
          }
        />
      )}

      {isAutoRulesOpen && (
        <AutoTemplateRulesModal
          isOpen={isAutoRulesOpen}
          onClose={() => setIsAutoRulesOpen(false)}
          activeTemplate={template}
        />
      )}
    </div>
  );
};

export default App;

