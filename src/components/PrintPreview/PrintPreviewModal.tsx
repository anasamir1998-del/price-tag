import React, { useState, useEffect, useRef, useMemo } from 'react';
import {
  X,
  Printer,
  FileDown,
  FileType,
  Settings,
  ChevronLeft,
  ChevronRight,
  Eye,
  CheckCircle2,
  AlertCircle,
  Scissors,
  Layers,
  Sparkles,
  Maximize2,
  Copy,
  Hash,
  Search,
  CheckSquare,
  Square,
  RefreshCw,
  Download,
  ChevronDown,
  History,
  Trash2,
  Wand2,
} from 'lucide-react';
import { AutoTemplateRulesModal } from '../AutoTemplateRulesModal';
import {
  AutoTemplateRulesConfig,
  getAllAvailableTemplates,
  loadAutoTemplateRules,
  resolveTemplateForProduct,
  saveAutoTemplateRules,
} from '../../utils/templateRules';
import {
  TagTemplate,
  ProductItem,
  FieldMapping,
  PageConfig,
  GridConfig,
  PageSize,
  CalculatedGrid,
} from '../../types';
import { calculateGrid, calculatePageCount } from '../../utils/gridCalculator';
import { STANDARD_PAGE_SIZES, mmToPx } from '../../utils/dimensions';
import { exportToPdf } from '../../utils/pdfExporter';
import { exportToDocx } from '../../utils/docxExporter';
import {
  renderTagToCanvas,
  rescaleTemplateToSize,
  rotateCanvas,
  toThermalMonochromeTemplate,
  withOldPriceVisibility,
} from '../../utils/tagRenderer';
import { downloadFile } from '../../utils/fileDownloader';
import {
  appendPrintHistoryEntry,
  clearPrintHistoryStorage,
  loadPrinterCalibrationProfile,
  loadPrintHistoryFromStorage,
  PrintHistoryEntry,
  safeGetItem,
  safeSetItem,
  savePrinterCalibrationProfile,
} from '../../utils/storage';
import {
  buildTsplBatchBase64,
  buildZplBatch,
  fetchPrintersWithSource,
  LocalPrinterInfo,
  PrintBridgeStatus,
  resolveEffectiveProtocol,
  sendRawZplToPrinter,
} from '../../utils/zplExporter';
import { SaudiRiyalIcon } from '../SaudiRiyalIcon';

interface PrintPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  template: TagTemplate;
  onUpdateTemplate?: (template: TagTemplate) => void;
  products: ProductItem[];
  mappings: FieldMapping[];
  printQueue?: Record<string, number>;
  initialSource?: 'all' | 'queue' | 'updated';
  onClearPrintQueue?: () => void;
}

export const PrintPreviewModal: React.FC<PrintPreviewModalProps> = ({
  isOpen,
  onClose,
  template,
  onUpdateTemplate,
  products,
  mappings,
  printQueue = {},
  initialSource = 'all',
  onClearPrintQueue,
}) => {
  // Active Sidebar Tab: 'quantities' | 'layout'
  const [activeTab, setActiveTab] = useState<'quantities' | 'layout'>('quantities');
  const [sourceFilter, setSourceFilter] = useState<'all' | 'queue' | 'updated'>(initialSource);
  const [clearQueueAfterPrint, setClearQueueAfterPrint] = useState<boolean>(true);
  const [exportMenuOpen, setExportMenuOpen] = useState<boolean>(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);
  const [includeOldPrice, setIncludeOldPrice] = useState<boolean>(template.showOldPrice !== false);
  const [autoRules, setAutoRules] = useState<AutoTemplateRulesConfig>(() => loadAutoTemplateRules());
  const [isAutoRulesOpen, setIsAutoRulesOpen] = useState<boolean>(false);

  useEffect(() => {
    setIncludeOldPrice(template.showOldPrice !== false);
  }, [isOpen, template.showOldPrice]);

  useEffect(() => {
    if (isOpen) {
      setSourceFilter(initialSource || 'all');
      setDefaultOverrideQty(null);
      setItemQuantities({});
      setSidebarPage(1);
      setCurrentPageIndex(0);
      setExportMenuOpen(false);
      setAutoRules(loadAutoTemplateRules());
    }
  }, [isOpen, initialSource]);

  useEffect(() => {
    if (!exportMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [exportMenuOpen]);

  const handleSwitchSource = (nextSource: 'all' | 'queue' | 'updated') => {
    setSourceFilter(nextSource);
    setDefaultOverrideQty(null);
    setItemQuantities({});
    setSidebarPage(1);
    setCurrentPageIndex(0);
  };

  const queueProductsCount = useMemo(
    () => products.filter((p) => (printQueue[p.id] || 0) > 0).length,
    [products, printQueue]
  );
  const updatedProductsCount = useMemo(
    () => products.filter((p) => Boolean(p.priceUpdatedAt)).length,
    [products]
  );

  const sourceProducts = useMemo(() => {
    if (sourceFilter === 'queue') {
      return products.filter((p) => (printQueue[p.id] || 0) > 0);
    }
    if (sourceFilter === 'updated') {
      return products.filter((p) => Boolean(p.priceUpdatedAt));
    }
    return products;
  }, [products, sourceFilter, printQueue]);

  const handleToggleOldPrice = (checked: boolean) => {
    setIncludeOldPrice(checked);
    onUpdateTemplate?.(withOldPriceVisibility(template, checked));
  };

  // Quantity Control Settings
  const [quantityMode, setQuantityMode] = useState<'custom' | 'uniform'>('custom');
  const [globalCopies, setGlobalCopies] = useState<number>(1);
  const [itemQuantities, setItemQuantities] = useState<Record<string, number>>({});
  const [defaultOverrideQty, setDefaultOverrideQty] = useState<number | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sidebarPage, setSidebarPage] = useState<number>(1);
  const SIDEBAR_PAGE_SIZE = 50;
  const [showHistoryPanel, setShowHistoryPanel] = useState<boolean>(false);
  const [printHistory, setPrintHistory] = useState<PrintHistoryEntry[]>(() =>
    loadPrintHistoryFromStorage()
  );

  const recordBatchHistory = (
    method: 'zpl' | 'tspl' | 'browser' | 'pdf' | 'docx',
    items: ProductItem[]
  ) => {
    if (!items || items.length === 0) return;
    const quantitiesById: Record<string, number> = {};
    const namesSet: string[] = [];
    const seenNames = new Set<string>();
    for (const item of items) {
      if (!item?.id) continue;
      quantitiesById[item.id] = (quantitiesById[item.id] || 0) + 1;
      const nm = String(item.product_name || item['اسم المنتج'] || '').trim();
      if (nm && !seenNames.has(nm) && namesSet.length < 5) {
        seenNames.add(nm);
        namesSet.push(nm);
      }
    }
    const wMm = pageConfig.orientation === 'portrait' ? pageConfig.widthMm : pageConfig.heightMm;
    const hMm = pageConfig.orientation === 'portrait' ? pageConfig.heightMm : pageConfig.widthMm;
    const updated = appendPrintHistoryEntry({
      templateName: template.name || 'قالب',
      sizeLabel: `${wMm}×${hMm} مم`,
      method,
      totalLabels: items.length,
      uniqueItems: Object.keys(quantitiesById).length,
      itemNames: namesSet,
      quantitiesById,
    });
    setPrintHistory(updated);
  };

  const handleRestoreHistoryBatch = (entry: PrintHistoryEntry) => {
    setSourceFilter('all');
    setQuantityMode('custom');
    setDefaultOverrideQty(0);
    setItemQuantities(entry.quantitiesById || {});
    setSidebarPage(1);
    setCurrentPageIndex(0);
    setShowHistoryPanel(false);
    setPrintBanner({
      type: 'success',
      text: `✅ تم استرجاع دفعة "${entry.templateName}" (${entry.totalLabels} ملصق) — جاهزة لإعادة الطباعة.`,
    });
  };

  const getProductQty = (prod: ProductItem): number => {
    if (itemQuantities[prod.id] !== undefined) return itemQuantities[prod.id];
    if (defaultOverrideQty !== null) return defaultOverrideQty;
    if (sourceFilter === 'queue' && printQueue[prod.id] !== undefined) {
      return printQueue[prod.id];
    }
    const rawQty = prod.print_quantity !== undefined ? prod.print_quantity : prod.quantity;
    const parsed = parseInt(String(rawQty), 10);
    return isNaN(parsed) || parsed < 0 ? 1 : parsed;
  };

  // Page Settings (persisted so user's preferred printer & 60×40 paper setup stays remembered)
  const [pageConfig, setPageConfig] = useState<PageConfig>(() => {
    try {
      const saved = safeGetItem('pricetag_printer_config');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed && parsed.pageSize && parsed.widthMm && parsed.heightMm && parsed.margins) {
          const isSavedLabel =
            String(parsed.pageSize).startsWith('Label_') || parsed.printerType === 'thermal_label';
          const normalizedDpi =
            isSavedLabel && parsed.printDpi === 300 && !parsed.thermalDpiExplicit
              ? 203
              : parsed.printDpi;
          return {
            ...parsed,
            printDpi: normalizedDpi ?? (isSavedLabel ? 203 : 300),
            thermalMonochrome:
              parsed.thermalMonochrome !== undefined ? parsed.thermalMonochrome : isSavedLabel,
          } as PageConfig;
        }
      }
    } catch (e) {}

    if (template.widthMm === 60 && template.heightMm === 40) {
      return {
        pageSize: 'Label_60x40',
        orientation: 'landscape',
        widthMm: 40,
        heightMm: 60,
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        printerType: 'thermal_label',
        thermalMonochrome: true,
        printDpi: 203,
      };
    }

    return {
      pageSize: 'A4',
      orientation: 'portrait',
      widthMm: 210,
      heightMm: 297,
      margins: { top: 10, bottom: 10, left: 10, right: 10 },
      printerType: 'standard',
      thermalMonochrome: false,
      printDpi: 300,
    };
  });

  useEffect(() => {
    safeSetItem('pricetag_printer_config', JSON.stringify(pageConfig));
    const isThermal =
      pageConfig.pageSize.startsWith('Label_') || pageConfig.printerType === 'thermal_label';
    if (isThermal) {
      savePrinterCalibrationProfile(pageConfig.printerName, pageConfig.pageSize, {
        labelLanguage: pageConfig.labelLanguage,
        thermalDarkness: pageConfig.thermalDarkness,
        printDpi: pageConfig.printDpi,
        thermalDpiExplicit: pageConfig.thermalDpiExplicit,
        printRotation: pageConfig.printRotation,
        printOffsetXMm: pageConfig.printOffsetXMm,
        printOffsetYMm: pageConfig.printOffsetYMm,
      });
    }
  }, [pageConfig]);

  const handleSelectPrinterName = (nextPrinter: string) => {
    setPageConfig((prev) => {
      const isThermal =
        prev.pageSize.startsWith('Label_') || prev.printerType === 'thermal_label';
      const saved = isThermal
        ? loadPrinterCalibrationProfile(nextPrinter, prev.pageSize)
        : null;
      if (saved) {
        return {
          ...prev,
          printerName: nextPrinter,
          ...saved,
          printDpi: saved.thermalDpiExplicit ? saved.printDpi || 203 : 203,
        };
      }
      return { ...prev, printerName: nextPrinter };
    });
  };

  const isSingleLabelMode =
    pageConfig.pageSize.startsWith('Label_') || pageConfig.printerType === 'thermal_label';

  const renderTemplate = useMemo(() => {
    const base = withOldPriceVisibility(template, includeOldPrice);
    return pageConfig.thermalMonochrome ? toThermalMonochromeTemplate(base) : base;
  }, [template, includeOldPrice, pageConfig.thermalMonochrome]);

  const availableTemplatesList = useMemo(
    () => getAllAvailableTemplates(template),
    [template, isOpen, isAutoRulesOpen]
  );

  // Grid & Spacing Settings
  const [gridConfig, setGridConfig] = useState<GridConfig>(() => {
    const isLabel =
      pageConfig.pageSize.startsWith('Label_') || pageConfig.printerType === 'thermal_label';
    const initW = pageConfig.orientation === 'portrait' ? pageConfig.widthMm : pageConfig.heightMm;
    const initH = pageConfig.orientation === 'portrait' ? pageConfig.heightMm : pageConfig.widthMm;
    return {
      tagWidthMm: isLabel ? initW : template.widthMm,
      tagHeightMm: isLabel ? initH : template.heightMm,
      gapXMm: isLabel ? 0 : 2,
      gapYMm: isLabel ? 0 : 2,
      cropMarks: !isLabel,
      cropMarkColor: '#94a3b8',
      cropMarkLengthMm: 3,
      centerGridOnPage: true,
    };
  });

  // Current preview page index
  const [currentPageIndex, setCurrentPageIndex] = useState<number>(0);

  const resolveRawTemplateForItem = (item: ProductItem): TagTemplate => {
    if (!autoRules.enabled) return withOldPriceVisibility(template, includeOldPrice);
    const targetW = isSingleLabelMode
      ? pageConfig.orientation === 'portrait'
        ? pageConfig.widthMm
        : pageConfig.heightMm
      : gridConfig.tagWidthMm;
    const targetH = isSingleLabelMode
      ? pageConfig.orientation === 'portrait'
        ? pageConfig.heightMm
        : pageConfig.widthMm
      : gridConfig.tagHeightMm;
    const resolved = resolveTemplateForProduct(
      item,
      mappings,
      autoRules,
      availableTemplatesList,
      template,
      { widthMm: targetW, heightMm: targetH }
    );
    return withOldPriceVisibility(resolved, includeOldPrice);
  };

  const resolveRenderTemplateForItem = (item: ProductItem): TagTemplate => {
    const raw = resolveRawTemplateForItem(item);
    return pageConfig.thermalMonochrome ? toThermalMonochromeTemplate(raw) : raw;
  };

  // Rendered Tag Canvases cache for sheet preview
  const [renderedTags, setRenderedTags] = useState<string[]>([]);
  const [loadingPreview, setLoadingPreview] = useState<boolean>(true);

  // Export Progress State
  const [exporting, setExporting] = useState<boolean>(false);
  const [exportType, setExportType] = useState<'pdf' | 'docx' | 'print' | 'zpl' | null>(null);
  const [progress, setProgress] = useState<{ current: number; total: number }>({ current: 0, total: 0 });

  // Local Windows Printers & Silent Print Agent State
  const [localPrinters, setLocalPrinters] = useState<LocalPrinterInfo[]>([]);
  const [bridgeStatus, setBridgeStatus] = useState<PrintBridgeStatus>({
    connected: false,
    source: 'none',
  });
  const [loadingPrinters, setLoadingPrinters] = useState<boolean>(false);
  const [printBanner, setPrintBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const baseUrl = (import.meta as unknown as { env?: { BASE_URL?: string } }).env?.BASE_URL || '/';
  const agentZipUrl = `${baseUrl}downloads/PriceTagPrintAgent.zip`;

  const refreshPrinters = async () => {
    setLoadingPrinters(true);
    try {
      const { printers, bridge } = await fetchPrintersWithSource();
      setBridgeStatus(bridge);
      setLocalPrinters(printers);
      if (printers.length > 0) {
        setPageConfig((prev) => {
          const exists = prev.printerName && printers.some((p) => p.name === prev.printerName);
          if (exists) return prev;
          const preferredLabel = printers.find((p) => p.isLabel || p.isZpl);
          if (!preferredLabel) return prev;
          return { ...prev, printerName: preferredLabel.name };
        });
      }
    } catch (e) {
      setBridgeStatus({ connected: false, source: 'none' });
    } finally {
      setLoadingPrinters(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setPrintBanner(null);
      refreshPrinters();
    }
  }, [isOpen]);

  // Synchronize grid tag width/height when template dimensions change (in multi-tag sheet mode)
  useEffect(() => {
    if (isSingleLabelMode) return;
    setGridConfig((prev) => ({
      ...prev,
      tagWidthMm: template.widthMm,
      tagHeightMm: template.heightMm,
    }));
  }, [template.widthMm, template.heightMm, isSingleLabelMode]);

  // Expanded list of items according to chosen quantities
  const expandedProducts = useMemo<ProductItem[]>(() => {
    const list: ProductItem[] = [];

    if (!sourceProducts || sourceProducts.length === 0) {
      if (sourceFilter !== 'all') {
        return [];
      }
      // Single template printing mode (e.g. no products imported)
      const count = Math.max(1, globalCopies);
      for (let i = 0; i < count; i++) {
        list.push({ id: `single_${i}`, product_name: template.name || 'بطاقة سعر' });
      }
      return list;
    }

    sourceProducts.forEach((prod) => {
      let count = 1;
      if (quantityMode === 'uniform') {
        count = Math.max(0, globalCopies);
      } else {
        count = Math.max(0, getProductQty(prod));
      }

      for (let i = 0; i < count; i++) {
        list.push(prod);
      }
    });

    return list;
  }, [
    sourceProducts,
    sourceFilter,
    itemQuantities,
    defaultOverrideQty,
    quantityMode,
    globalCopies,
    template.name,
    printQueue,
  ]);

  // Filtered products for UI search in quantity manager
  const filteredProducts = useMemo(() => {
    if (!searchQuery.trim()) return sourceProducts;
    const q = searchQuery.toLowerCase().trim();
    return sourceProducts.filter((p) => {
      const name = String(p.product_name || p['اسم المنتج'] || '').toLowerCase();
      const code = String(p.barcode || p['الباركود'] || '').toLowerCase();
      const category = String(p.category || p['القسم'] || '').toLowerCase();
      return name.includes(q) || code.includes(q) || category.includes(q);
    });
  }, [sourceProducts, searchQuery]);

  const totalSidebarPages = Math.max(1, Math.ceil(filteredProducts.length / SIDEBAR_PAGE_SIZE));
  const safeSidebarPage = Math.min(sidebarPage, totalSidebarPages);
  const paginatedSidebarProducts = useMemo(() => {
    const start = (safeSidebarPage - 1) * SIDEBAR_PAGE_SIZE;
    return filteredProducts.slice(start, start + SIDEBAR_PAGE_SIZE);
  }, [filteredProducts, safeSidebarPage]);

  // Quantity Management Helpers
  const handleUpdateItemQty = (id: string, qty: number) => {
    const validQty = Math.max(0, Math.min(9999, isNaN(qty) ? 0 : qty));
    setItemQuantities((prev) => ({ ...prev, [id]: validQty }));
  };

  const handleSetAllQuantities = (qty: number) => {
    const validQty = Math.max(0, Math.min(9999, qty));
    setDefaultOverrideQty(validQty);
    setItemQuantities({});
  };

  const handleSelectAll = () => {
    setDefaultOverrideQty(null);
    setItemQuantities({});
  };

  const handleDeselectAll = () => {
    setDefaultOverrideQty(0);
    setItemQuantities({});
  };

  // Grid and Pagination
  const calculatedGrid = calculateGrid(pageConfig, gridConfig);
  const totalItems = Math.max(1, expandedProducts.length);
  const totalPages = Math.max(1, calculatePageCount(totalItems, calculatedGrid.tagsPerPage));

  // Reset page index if out of bounds
  useEffect(() => {
    if (currentPageIndex >= totalPages) {
      setCurrentPageIndex(Math.max(0, totalPages - 1));
    }
  }, [totalPages, currentPageIndex]);

  // Handle Page Size Preset Change
  const handlePageSizeChange = (size: PageSize) => {
    if (size === 'Custom') {
      setPageConfig((prev) => ({
        ...prev,
        pageSize: 'Custom',
      }));
      return;
    }

    const sizeDef = STANDARD_PAGE_SIZES[size];
    if (sizeDef) {
      const { widthMm, heightMm, defaultOrientation, isSingleLabel } = sizeDef;
      const nextOrientation = defaultOrientation || 'portrait';
      const effW = nextOrientation === 'portrait' ? widthMm : heightMm;
      const effH = nextOrientation === 'portrait' ? heightMm : widthMm;

      if (isSingleLabel) {
        setPageConfig((prev) => {
          const savedProfile = loadPrinterCalibrationProfile(prev.printerName, size);
          const defaultDpi =
            prev.printerType === 'thermal_label' && prev.thermalDpiExplicit
              ? prev.printDpi || 203
              : 203;
          return {
            ...prev,
            pageSize: size,
            orientation: nextOrientation,
            widthMm,
            heightMm,
            margins: { top: 0, bottom: 0, left: 0, right: 0 },
            printerType: 'thermal_label',
            thermalMonochrome: true,
            ...(savedProfile || {}),
            printDpi: savedProfile
              ? savedProfile.thermalDpiExplicit
                ? savedProfile.printDpi || 203
                : 203
              : defaultDpi,
          };
        });
        setGridConfig((prev) => ({
          ...prev,
          tagWidthMm: effW,
          tagHeightMm: effH,
          gapXMm: 0,
          gapYMm: 0,
          cropMarks: false,
          centerGridOnPage: true,
        }));
      } else {
        const isRoll = size.startsWith('Roll_');
        setPageConfig((prev) => ({
          ...prev,
          pageSize: size,
          orientation: nextOrientation,
          widthMm,
          heightMm,
          margins: isRoll
            ? { top: 2, bottom: 2, left: 2, right: 2 }
            : { top: 10, bottom: 10, left: 10, right: 10 },
          printerType: 'standard',
          thermalMonochrome: false,
          printDpi: 300,
        }));
        setGridConfig((prev) => ({
          ...prev,
          tagWidthMm: template.widthMm,
          tagHeightMm: template.heightMm,
          gapXMm: 2,
          gapYMm: 2,
          cropMarks: !isRoll,
          centerGridOnPage: true,
        }));
      }
    }
  };

  // Quick 1-click preset: 60 × 40 mm dedicated label/barcode printer
  const apply60x40LabelPrinterPreset = () => {
    setPageConfig((prev) => {
      const savedProfile = loadPrinterCalibrationProfile(prev.printerName, 'Label_60x40');
      const defaultDpi =
        prev.printerType === 'thermal_label' && prev.thermalDpiExplicit
          ? prev.printDpi || 203
          : 203;
      return {
        ...prev,
        pageSize: 'Label_60x40',
        orientation: 'landscape',
        widthMm: 40,
        heightMm: 60,
        margins: { top: 0, bottom: 0, left: 0, right: 0 },
        printerType: 'thermal_label',
        thermalMonochrome: true,
        ...(savedProfile || {}),
        printDpi: savedProfile
          ? savedProfile.thermalDpiExplicit
            ? savedProfile.printDpi || 203
            : 203
          : defaultDpi,
      };
    });
    setGridConfig((prev) => ({
      ...prev,
      tagWidthMm: 60,
      tagHeightMm: 40,
      gapXMm: 0,
      gapYMm: 0,
      cropMarks: false,
      centerGridOnPage: true,
    }));
  };

  // Quick 1-click preset: Print 60 × 40 mm cards tiled on A4 sheet (18 per page)
  const apply60x40OnA4SheetPreset = () => {
    setPageConfig({
      pageSize: 'A4',
      orientation: 'portrait',
      widthMm: 210,
      heightMm: 297,
      margins: { top: 8, bottom: 8, left: 8, right: 8 },
      printerType: 'standard',
      thermalMonochrome: false,
      printDpi: 300,
    });
    setGridConfig((prev) => ({
      ...prev,
      tagWidthMm: 60,
      tagHeightMm: 40,
      gapXMm: 2,
      gapYMm: 2,
      cropMarks: true,
      centerGridOnPage: true,
    }));
  };

  const applyCustomSheetDimensions = (newSheetW: number, newSheetH: number) => {
    const safeW = Math.max(15, Math.min(600, newSheetW || 60));
    const safeH = Math.max(15, Math.min(1200, newSheetH || 40));
    const nextOrientation = safeW >= safeH ? 'landscape' : 'portrait';
    const minDim = Math.min(safeW, safeH);
    const maxDim = Math.max(safeW, safeH);

    setPageConfig((prev) => ({
      ...prev,
      pageSize: 'Custom',
      orientation: nextOrientation,
      widthMm: minDim,
      heightMm: maxDim,
    }));

    if (isSingleLabelMode) {
      setGridConfig((prev) => ({
        ...prev,
        tagWidthMm: Math.max(5, safeW - (pageConfig.margins.left + pageConfig.margins.right)),
        tagHeightMm: Math.max(5, safeH - (pageConfig.margins.top + pageConfig.margins.bottom)),
      }));
    }
  };

  // Pre-render preview tags for current page
  useEffect(() => {
    if (!isOpen) return;

    let isMounted = true;
    const generatePreviewImages = async () => {
      setLoadingPreview(true);
      const images: string[] = [];

      const startIndex = currentPageIndex * calculatedGrid.tagsPerPage;
      const endIndex = Math.min(totalItems, startIndex + calculatedGrid.tagsPerPage);

      for (let i = startIndex; i < endIndex; i++) {
        const item = expandedProducts[i] || sourceProducts[0] || { id: 'default' };
        const itemTpl = autoRules.enabled ? resolveRenderTemplateForItem(item) : renderTemplate;
        const canvas = await renderTagToCanvas(itemTpl, item, mappings, 150, {
          thermalMonochrome: Boolean(pageConfig.thermalMonochrome),
        }); // Fast 150 DPI for UI preview
        images.push(canvas.toDataURL('image/png'));
      }

      if (isMounted) {
        setRenderedTags(images);
        setLoadingPreview(false);
      }
    };

    generatePreviewImages();
    return () => {
      isMounted = false;
    };
  }, [isOpen, currentPageIndex, pageConfig, gridConfig, renderTemplate, expandedProducts, mappings, calculatedGrid.tagsPerPage, totalItems, autoRules]);

  if (!isOpen) return null;

  // Handle PDF Export
  const handleExportPdf = async () => {
    if (expandedProducts.length === 0) {
      alert('الرجاء تحديد كمية ملصق واحد على الأقل للطباعة');
      return;
    }

    setExporting(true);
    setExportType('pdf');
    setProgress({ current: 0, total: totalItems });

    try {
      const blob = await exportToPdf(
        autoRules.enabled ? resolveRawTemplateForItem : renderTemplate,
        expandedProducts,
        mappings,
        pageConfig,
        gridConfig,
        (current, total) => setProgress({ current, total })
      );
      const safeName = (template.name || 'PriceTags').replace(/[/\\?%*:|"<>]/g, '_');
      downloadFile(blob, `${safeName}_${expandedProducts.length}Tags_PrintReady.pdf`, 'application/pdf');
    } catch (err) {
      console.error(err);
      alert('حدث خطأ أثناء تصدير ملف PDF');
    } finally {
      setExporting(false);
      setExportType(null);
    }
  };

  // Handle Word (.docx) Export
  const handleExportDocx = async () => {
    if (expandedProducts.length === 0) {
      alert('الرجاء تحديد كمية ملصق واحد على الأقل للطباعة');
      return;
    }

    setExporting(true);
    setExportType('docx');
    setProgress({ current: 0, total: totalItems });

    try {
      const blob = await exportToDocx(
        renderTemplate,
        expandedProducts,
        mappings,
        pageConfig,
        gridConfig,
        (current, total) => setProgress({ current, total })
      );
      const safeName = (template.name || 'PriceTags').replace(/[/\\?%*:|"<>]/g, '_');
      downloadFile(
        blob,
        `${safeName}_${expandedProducts.length}Tags.docx`,
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      );
    } catch (err) {
      console.error(err);
      alert('حدث خطأ أثناء تصدير مستند Word');
    } finally {
      setExporting(false);
      setExportType(null);
    }
  };

  const selectedPrinterObj = useMemo(
    () =>
      localPrinters.find((p) => p.name === pageConfig.printerName) ||
      localPrinters.find((p) => p.isLabel || p.isZpl),
    [localPrinters, pageConfig.printerName]
  );

  const printZplOrTsplItems = async (itemsToPrint: ProductItem[], isTestLabel = false) => {
    const targetPrinter = pageConfig.printerName || selectedPrinterObj?.name;
    if (!targetPrinter) {
      setPrintBanner({
        type: 'error',
        text: 'لم يتم العثور على طابعة متصلة. ثبّت برنامج الطباعة المساعد أو تأكد من توصيل الطابعة واضغط تحديث.',
      });
      return;
    }

    const activeProtocol = resolveEffectiveProtocol(selectedPrinterObj, pageConfig.labelLanguage);

    setExporting(true);
    setExportType('zpl');
    setPrintBanner(null);
    setProgress({ current: 0, total: Math.max(1, itemsToPrint.length) });

    try {
      const tplInput = autoRules.enabled ? resolveRenderTemplateForItem : renderTemplate;
      if (activeProtocol === 'tspl') {
        const tsplBase64 = await buildTsplBatchBase64(
          tplInput,
          itemsToPrint,
          mappings,
          pageConfig,
          (current, total) => setProgress({ current, total })
        );
        await sendRawZplToPrinter(targetPrinter, tsplBase64, 'base64');
      } else {
        const zplData = await buildZplBatch(
          tplInput,
          itemsToPrint,
          mappings,
          pageConfig,
          (current, total) => setProgress({ current, total })
        );
        await sendRawZplToPrinter(targetPrinter, zplData, 'utf8');
      }

      if (!isTestLabel) {
        recordBatchHistory(activeProtocol, itemsToPrint);
        if (sourceFilter === 'queue' && clearQueueAfterPrint) {
          onClearPrintQueue?.();
        }
      }

      setPrintBanner({
        type: 'success',
        text: isTestLabel
          ? `✅ تم إرسال ملصق تجريبي واحد (1) إلى طابعة "${targetPrinter}" (${activeProtocol.toUpperCase()}) للمعاينة.`
          : `✅ تم إرسال ${itemsToPrint.length} ملصق مباشرة (${activeProtocol.toUpperCase()}) إلى طابعة "${targetPrinter}" بمقاس ${sheetWidthMm}×${sheetHeightMm} مم.`,
      });
    } catch (err: any) {
      console.error(err);
      setPrintBanner({
        type: 'error',
        text: `⚠️ تعذر الإرسال المباشر إلى الطابعة "${targetPrinter}": ${err?.message || 'تأكد من تشغيل برنامج الطباعة المساعد على الويندوز وأن الطابعة متصلة'}`,
      });
    } finally {
      setExporting(false);
      setExportType(null);
    }
  };

  // Direct Native ZPL II / TSPL RAW Printing (Bypasses Edge Dialog & Windows GDI Driver Completely)
  const handleDirectZplPrint = async () => {
    if (expandedProducts.length === 0) {
      alert('الرجاء تحديد كمية ملصق واحد على الأقل للطباعة');
      return;
    }
    await printZplOrTsplItems(expandedProducts, false);
  };

  // Print exactly 1 test label for alignment & heat verification before a large batch
  const handleTestSingleLabelPrint = async () => {
    const sampleItem =
      expandedProducts[0] ||
      sourceProducts[0] || { id: 'test_label', product_name: template.name || 'ملصق تجريبي' };
    await printZplOrTsplItems([sampleItem], true);
  };

  // Download Raw ZPL File (.zpl)
  const handleDownloadZpl = async () => {
    if (expandedProducts.length === 0) {
      alert('الرجاء تحديد كمية ملصق واحد على الأقل للتصدير');
      return;
    }

    setExporting(true);
    setExportType('zpl');
    setProgress({ current: 0, total: totalItems });

    try {
      const zplData = await buildZplBatch(
        renderTemplate,
        expandedProducts,
        mappings,
        pageConfig,
        (current, total) => setProgress({ current, total })
      );
      const safeName = (template.name || 'PriceTags').replace(/[/\\?%*:|"<>]/g, '_');
      downloadFile(
        zplData,
        `${safeName}_${expandedProducts.length}Tags_${sheetWidthMm}x${sheetHeightMm}.zpl`,
        'text/plain;charset=utf-8'
      );
    } catch (err) {
      console.error(err);
      alert('حدث خطأ أثناء إنشاء ملف ZPL');
    } finally {
      setExporting(false);
      setExportType(null);
    }
  };

  // Handle Direct Browser Print with Exact @page Millimeter Sizing (Ideal for Standard A4 Printers)
  const handleBrowserPrint = async () => {
    if (expandedProducts.length === 0) {
      alert('الرجاء تحديد كمية ملصق واحد على الأقل للطباعة');
      return;
    }

    setExporting(true);
    setExportType('print');
    setProgress({ current: 0, total: totalItems });

    try {
      const targetDpi = pageConfig.printDpi || 300;
      const drawWidthMm = isSingleLabelMode ? calculatedGrid.gridWidthMm : gridConfig.tagWidthMm;
      const drawHeightMm = isSingleLabelMode ? calculatedGrid.gridHeightMm : gridConfig.tagHeightMm;
      const rotation = isSingleLabelMode ? pageConfig.printRotation || 0 : 0;
      const swapAxes = rotation === 90 || rotation === 270;
      const offX = isSingleLabelMode ? pageConfig.printOffsetXMm || 0 : 0;
      const offY = isSingleLabelMode ? pageConfig.printOffsetYMm || 0 : 0;
      const pageW = swapAxes ? calculatedGrid.pageHeightMm : calculatedGrid.pageWidthMm;
      const pageH = swapAxes ? calculatedGrid.pageWidthMm : calculatedGrid.pageHeightMm;

      // Render unique products once and reuse data URLs for multiple copies
      const renderedByKey = new Map<string, string>();
      const itemDataUrls: string[] = [];

      for (let i = 0; i < totalItems; i++) {
        const item = expandedProducts[i] || products[0] || { id: `default_${i}` };
        const itemTpl = autoRules.enabled ? resolveRenderTemplateForItem(item) : renderTemplate;
        const cacheKey = `${itemTpl.id}:${item.id || JSON.stringify(item)}`;
        let dataUrl = renderedByKey.get(cacheKey);
        if (!dataUrl) {
          const canvas = await renderTagToCanvas(itemTpl, item, mappings, targetDpi, {
            thermalMonochrome: Boolean(pageConfig.thermalMonochrome),
          });
          const finalCanvas = rotation ? rotateCanvas(canvas, rotation) : canvas;
          dataUrl = finalCanvas.toDataURL('image/png');
          renderedByKey.set(cacheKey, dataUrl);
        }
        itemDataUrls.push(dataUrl);
        setProgress({ current: i + 1, total: totalItems });
      }

      const pagesHtml: string[] = [];
      let itemIdx = 0;

      for (let p = 0; p < totalPages; p++) {
        const tagsHtml: string[] = [];
        for (let r = 0; r < calculatedGrid.rows; r++) {
          for (let c = 0; c < calculatedGrid.columns; c++) {
            if (itemIdx >= totalItems) break;
            let posX = calculatedGrid.offsetX + c * (drawWidthMm + gridConfig.gapXMm);
            let posY = calculatedGrid.offsetY + r * (drawHeightMm + gridConfig.gapYMm);
            let imgW = drawWidthMm;
            let imgH = drawHeightMm;
            if (swapAxes) {
              posX = calculatedGrid.offsetY;
              posY = calculatedGrid.offsetX;
              imgW = drawHeightMm;
              imgH = drawWidthMm;
            }
            posX += offX;
            posY += offY;
            const cropBorder =
              gridConfig.cropMarks && !isSingleLabelMode
                ? `outline: 0.15mm dashed ${gridConfig.cropMarkColor || '#94a3b8'};`
                : '';

            tagsHtml.push(
              `<img src="${itemDataUrls[itemIdx]}" alt="" style="position:absolute;left:${posX}mm;top:${posY}mm;width:${imgW}mm;height:${imgH}mm;object-fit:fill;display:block;${cropBorder}" />`
            );
            itemIdx++;
          }
          if (itemIdx >= totalItems) break;
        }
        pagesHtml.push(`<div class="print-sheet">${tagsHtml.join('')}</div>`);
      }

      const printHtml = `<!doctype html>
<html dir="ltr">
<head>
  <meta charset="utf-8" />
  <title></title>
  <style>
    @page {
      size: ${pageW}mm ${pageH}mm;
      margin: 0;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    html, body {
      width: ${pageW}mm;
      margin: 0;
      padding: 0;
      background: #ffffff;
    }
    .print-sheet {
      position: relative;
      width: ${pageW}mm;
      height: ${pageH}mm;
      overflow: hidden;
      background: #ffffff;
      page-break-after: always;
      break-after: page;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .print-sheet:last-child {
      page-break-after: auto;
      break-after: auto;
    }
  </style>
</head>
<body>
  ${pagesHtml.join('\n  ')}
</body>
</html>`;

      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = 'none';
      iframe.style.visibility = 'hidden';
      document.body.appendChild(iframe);

      const iframeDoc = iframe.contentWindow?.document;
      if (!iframeDoc || !iframe.contentWindow) {
        throw new Error('Print iframe unavailable');
      }

      iframeDoc.open();
      iframeDoc.write(printHtml);
      iframeDoc.close();

      // Wait for all high-res images inside print iframe to finish decoding
      const imgs = Array.from(iframeDoc.images);
      await Promise.all(
        imgs.map((img) =>
          img.complete
            ? Promise.resolve()
            : new Promise<void>((res) => {
                img.onload = () => res();
                img.onerror = () => res();
              })
        )
      );
      await new Promise((res) => setTimeout(res, 60));

      setExporting(false);
      setExportType(null);
      recordBatchHistory('browser', expandedProducts);

      iframe.contentWindow.focus();
      iframe.contentWindow.print();

      setTimeout(() => {
        try {
          document.body.removeChild(iframe);
        } catch (err) {}
      }, 60000);
    } catch (err) {
      console.error(err);
      alert('حدث خطأ أثناء تجهيز ورقة الطباعة');
      setExporting(false);
      setExportType(null);
    }
  };

  const isPortrait = pageConfig.orientation === 'portrait';
  const sheetWidthMm = isPortrait ? pageConfig.widthMm : pageConfig.heightMm;
  const sheetHeightMm = isPortrait ? pageConfig.heightMm : pageConfig.widthMm;

  // Active distinct products count
  const activeProductsCount = useMemo(
    () => sourceProducts.filter((p) => getProductQty(p) > 0).length,
    [sourceProducts, itemQuantities, defaultOverrideQty, sourceFilter, printQueue]
  );

  const hasLabelSizeMismatch =
    isSingleLabelMode &&
    (Math.round(template.widthMm) !== Math.round(sheetWidthMm) ||
      Math.round(template.heightMm) !== Math.round(sheetHeightMm));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-md animate-fadeIn">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-6xl h-[94vh] flex flex-col shadow-2xl overflow-hidden transition-colors">
        {/* Compact Header */}
        <div className="px-5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950/70">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-brand-500/10 border border-brand-500/20 flex items-center justify-center text-brand-600 dark:text-brand-400">
              <Printer className="w-4 h-4" />
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">معاينة والطباعة</h2>
              <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 font-bold border border-emerald-200 dark:border-emerald-500/30 font-mono">
                {expandedProducts.length} ملصق • {totalPages} صفحة
              </span>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {printHistory.length > 0 && (
              <button
                type="button"
                onClick={() => setShowHistoryPanel((prev) => !prev)}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors ${
                  showHistoryPanel
                    ? 'bg-brand-600 text-white border-brand-500'
                    : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:border-brand-400'
                }`}
                title="سجل دفعات الطباعة الأخيرة"
              >
                <History className="w-3.5 h-3.5" />
                <span>السجل ({printHistory.length})</span>
              </button>
            )}
            <button
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Collapsible Print History Drawer */}
        {showHistoryPanel && (
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-100/90 dark:bg-slate-950/90 space-y-2 animate-fadeIn">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-brand-500" />
                <span>آخر دفعات الطباعة ({printHistory.length})</span>
              </span>
              <div className="flex items-center gap-2">
                {printHistory.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      clearPrintHistoryStorage();
                      setPrintHistory([]);
                      setShowHistoryPanel(false);
                    }}
                    className="text-[11px] font-bold text-rose-600 dark:text-rose-400 hover:underline flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>مسح السجل</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowHistoryPanel(false)}
                  className="text-[11px] text-slate-500 hover:text-slate-900 dark:hover:text-white font-bold"
                >
                  إغلاق ✕
                </button>
              </div>
            </div>
            <div className="max-h-44 overflow-y-auto grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
              {printHistory.map((entry) => {
                const dt = new Date(entry.timestamp);
                const timeStr = isNaN(dt.getTime())
                  ? ''
                  : dt.toLocaleString('ar-SA', {
                      month: 'short',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    });
                return (
                  <div
                    key={entry.id}
                    className="p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2 text-[11px]"
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 dark:text-white truncate">
                        {entry.templateName} • {entry.totalLabels} ملصق
                      </div>
                      <div className="text-[10px] text-slate-400 truncate">
                        {timeStr} • {entry.sizeLabel} ({entry.method.toUpperCase()})
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRestoreHistoryBatch(entry)}
                      className="px-2.5 py-1 rounded-lg bg-brand-600 hover:bg-brand-500 text-white text-[10px] font-bold whitespace-nowrap flex-shrink-0"
                    >
                      استرجاع
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Single-Row Paper Type & Direct Printer Bar */}
        <div className="px-4 py-2 border-b border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/80 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={apply60x40LabelPrinterPreset}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all ${
                pageConfig.pageSize === 'Label_60x40' && isSingleLabelMode
                  ? 'bg-brand-600 text-white border-brand-500 shadow-sm'
                  : 'bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:border-brand-400'
              }`}
            >
              <Printer className="w-3.5 h-3.5" />
              <span>رول ملصقات (60×40)</span>
            </button>

            <button
              type="button"
              onClick={apply60x40OnA4SheetPreset}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all ${
                pageConfig.pageSize === 'A4' &&
                !isSingleLabelMode &&
                gridConfig.tagWidthMm === 60 &&
                gridConfig.tagHeightMm === 40
                  ? 'bg-brand-600 text-white border-brand-500 shadow-sm'
                  : 'bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:border-brand-400'
              }`}
            >
              <Layers className="w-3.5 h-3.5" />
              <span>A4 مقسم (60×40)</span>
            </button>

            <button
              type="button"
              onClick={() => handlePageSizeChange('A4')}
              className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all ${
                pageConfig.pageSize === 'A4' &&
                !isSingleLabelMode &&
                (gridConfig.tagWidthMm !== 60 || gridConfig.tagHeightMm !== 40 || (template.widthMm === 60 && template.heightMm === 40))
                  ? 'bg-slate-800 dark:bg-slate-700 text-white border-slate-700'
                  : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700 hover:border-slate-400'
              }`}
            >
              <span>ورق A4 ({template.widthMm}×{template.heightMm})</span>
            </button>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => {
                  const next = { ...autoRules, enabled: !autoRules.enabled };
                  saveAutoTemplateRules(next);
                  setAutoRules(next);
                }}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-all ${
                  autoRules.enabled
                    ? 'bg-fuchsia-600 text-white border-fuchsia-500 shadow-sm'
                    : 'bg-white dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:border-fuchsia-400'
                }`}
                title="التبديل التلقائي للقالب حسب نوع كل صنف (عرض / ميزان / كرتون)"
              >
                <Wand2 className="w-3.5 h-3.5" />
                <span>قوالب تلقائية {autoRules.enabled ? '✓' : ''}</span>
              </button>
              <button
                type="button"
                onClick={() => setIsAutoRulesOpen(true)}
                className="p-1 rounded-lg text-[11px] bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 text-slate-500 hover:text-fuchsia-600 dark:hover:text-fuchsia-400"
                title="إعداد قواعد القوالب التلقائية"
              >
                <Settings className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {isSingleLabelMode && (
            <div className="flex items-center gap-1.5">
              {bridgeStatus.source === 'agent' ? (
                <span
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-bold"
                  title="برنامج الطباعة المساعد يعمل في الخلفية على 127.0.0.1:18421"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">متصل ✓</span>
                </span>
              ) : (
                <a
                  href={agentZipUrl}
                  download="PriceTagPrintAgent.zip"
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-bold shadow-sm transition-all"
                  title="تحميل برنامج الطباعة الصامت لويندوز"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>تحميل برنامج الطباعة</span>
                </a>
              )}

              <div className="flex items-center gap-1 bg-white dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-1">
                <select
                  value={pageConfig.printerName || selectedPrinterObj?.name || ''}
                  onChange={(e) => handleSelectPrinterName(e.target.value)}
                  className="bg-transparent text-[11px] font-bold text-slate-800 dark:text-slate-100 focus:outline-none max-w-[190px]"
                >
                  {localPrinters.length === 0 ? (
                    <option value="">غير متصل — شغّل برنامج الطباعة</option>
                  ) : (
                    localPrinters.map((p) => (
                      <option key={p.name} value={p.name} className="bg-white dark:bg-slate-900">
                        {p.isLabel || p.isZpl ? '🏷️ ' : '🖨️ '}
                        {p.name}
                      </option>
                    ))
                  )}
                </select>
                <button
                  type="button"
                  onClick={refreshPrinters}
                  disabled={loadingPrinters}
                  className="p-0.5 text-slate-500 hover:text-brand-600 dark:hover:text-brand-400 transition-colors"
                  title="تحديث قائمة الطابعات"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loadingPrinters ? 'animate-spin' : ''}`} />
                </button>
              </div>

              <button
                type="button"
                onClick={() =>
                  setPageConfig((prev) => ({
                    ...prev,
                    printDpi: prev.printDpi === 300 ? 203 : 300,
                    thermalDpiExplicit: true,
                  }))
                }
                title="دقة رأس الطابعة الحرارية (BIXOLON / Xprinter / Zebra تعمل بدقة 203 DPI)"
                className={`px-2 py-1 rounded-lg text-[10px] font-mono font-bold border transition-all ${
                  pageConfig.printDpi === 300
                    ? 'bg-rose-500/15 border-rose-500/40 text-rose-700 dark:text-rose-300'
                    : 'bg-white dark:bg-slate-950 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-amber-400'
                }`}
              >
                {pageConfig.printDpi === 300 ? '300 DPI ⚠' : '203 DPI ✓'}
              </button>
            </div>
          )}
        </div>

        {/* Content Body: Sidebar Settings + Interactive Sheet Preview */}
        <div className="flex-1 flex flex-col lg:flex-row overflow-hidden">
          {/* Clean Settings Sidebar */}
          <div className="w-full lg:w-80 xl:w-96 border-l border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/50 flex flex-col overflow-hidden">
            {/* Sidebar Tabs */}
            <div className="flex items-center border-b border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 p-1.5 gap-1 select-none">
              <button
                onClick={() => setActiveTab('quantities')}
                className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  activeTab === 'quantities'
                    ? 'bg-brand-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Hash className="w-3.5 h-3.5" />
                <span>الأصناف والكميات ({expandedProducts.length})</span>
              </button>
              <button
                onClick={() => setActiveTab('layout')}
                className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded-lg text-xs font-bold transition-all ${
                  activeTab === 'layout'
                    ? 'bg-brand-600 text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Settings className="w-3.5 h-3.5" />
                <span>إعدادات الطباعة</span>
              </button>
            </div>

            {/* Tab 1: Quantities & Sticker Counts */}
            {activeTab === 'quantities' && (
              <div className="flex-1 flex flex-col p-3 overflow-hidden space-y-2.5">
                {/* Print Source Switcher (All / Print Queue / Updated Prices) */}
                <div className="space-y-1">
                  <div className="grid grid-cols-3 gap-1 bg-slate-100 dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-800 text-[11px] font-bold">
                    <button
                      type="button"
                      onClick={() => handleSwitchSource('all')}
                      className={`py-1 rounded-lg transition-colors ${
                        sourceFilter === 'all'
                          ? 'bg-white dark:bg-slate-800 text-brand-600 dark:text-brand-300 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      الكل ({products.length})
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSwitchSource('queue')}
                      className={`py-1 rounded-lg transition-colors ${
                        sourceFilter === 'queue'
                          ? 'bg-amber-500 text-slate-950 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      السلة ({queueProductsCount})
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSwitchSource('updated')}
                      className={`py-1 rounded-lg transition-colors ${
                        sourceFilter === 'updated'
                          ? 'bg-rose-600 text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      المحدّث ({updatedProductsCount})
                    </button>
                  </div>

                  {sourceFilter === 'queue' && (
                    <div className="flex items-center justify-between px-1 text-[10px] text-slate-600 dark:text-slate-400">
                      <label className="flex items-center gap-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={clearQueueAfterPrint}
                          onChange={(e) => setClearQueueAfterPrint(e.target.checked)}
                          className="rounded border-slate-300 text-amber-600 focus:ring-0"
                        />
                        <span>تفريغ تلقائي بعد الطباعة</span>
                      </label>
                      {queueProductsCount > 0 && onClearPrintQueue && (
                        <button
                          type="button"
                          onClick={onClearPrintQueue}
                          className="text-rose-500 hover:underline font-bold"
                        >
                          تفريغ السلة
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Compact Summary + Mode Row */}
                <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-[11px]">
                  <span className="font-bold text-emerald-600 dark:text-emerald-400 font-mono">
                    {activeProductsCount}/{sourceProducts.length} صنف ({expandedProducts.length} ملصق)
                  </span>
                  <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-950 p-0.5 rounded-lg border border-slate-200 dark:border-slate-800 font-bold">
                    <button
                      type="button"
                      onClick={() => setQuantityMode('custom')}
                      className={`px-2 py-0.5 rounded text-[10px] transition-colors ${
                        quantityMode === 'custom'
                          ? 'bg-brand-600 text-white'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      تخصيص
                    </button>
                    <button
                      type="button"
                      onClick={() => setQuantityMode('uniform')}
                      className={`px-2 py-0.5 rounded text-[10px] transition-colors ${
                        quantityMode === 'uniform'
                          ? 'bg-brand-600 text-white'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      موحدة
                    </button>
                  </div>
                </div>

                {/* Mode: Uniform Copies Multiplier */}
                {quantityMode === 'uniform' && (
                  <div className="p-4 rounded-xl bg-white dark:bg-slate-900/80 border border-slate-200 dark:border-slate-800 space-y-3 shadow-sm">
                    <div className="flex items-center justify-between">
                      <label className="text-xs font-bold text-slate-800 dark:text-slate-200">
                        عدد النسخ لكل ملصق / منتج:
                      </label>
                      <span className="text-xs text-brand-600 dark:text-brand-400 font-mono font-bold">
                        × {globalCopies}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setGlobalCopies((prev) => Math.max(1, prev - 1))}
                        className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 flex items-center justify-center text-slate-800 dark:text-white font-bold text-base transition-colors"
                      >
                        -
                      </button>
                      <input
                        type="number"
                        min="1"
                        max="999"
                        value={globalCopies}
                        onChange={(e) => setGlobalCopies(Math.max(1, parseInt(e.target.value, 10) || 1))}
                        className="flex-1 bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl py-2 text-center text-slate-900 dark:text-white font-bold text-sm focus:border-brand-500 focus:outline-none"
                      />
                      <button
                        onClick={() => setGlobalCopies((prev) => Math.min(999, prev + 1))}
                        className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 flex items-center justify-center text-slate-800 dark:text-white font-bold text-base transition-colors"
                      >
                        +
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-1 pt-1">
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">خيارات سريعة:</span>
                      <div className="flex items-center gap-1">
                        {[1, 2, 5, 10, 20].map((num) => (
                          <button
                            key={num}
                            onClick={() => setGlobalCopies(num)}
                            className={`px-2 py-1 rounded text-xs font-mono font-bold border transition-colors ${
                              globalCopies === num
                                ? 'bg-brand-600 border-brand-500 text-white'
                                : 'bg-slate-100 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-800'
                            }`}
                          >
                            {num}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {/* Mode: Custom Quantity Per Product */}
                {quantityMode === 'custom' && (
                  <div className="flex-1 flex flex-col min-h-0 space-y-2.5">
                    {/* Toolbar: Search + Bulk actions */}
                    <div className="flex items-center gap-2">
                      <div className="relative flex-1">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder="بحث عن منتج بالاسم أو الباركود..."
                          className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-800 rounded-xl pr-8 pl-3 py-1.5 text-xs text-slate-900 dark:text-white placeholder-slate-400 focus:border-brand-500 focus:outline-none"
                        />
                      </div>
                    </div>

                    {/* Quick Selection Buttons */}
                    <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 px-0.5">
                      <div className="flex items-center gap-2">
                        <button
                          onClick={handleSelectAll}
                          className="hover:text-emerald-600 dark:hover:text-emerald-400 transition-colors flex items-center gap-1"
                        >
                          <CheckSquare className="w-3 h-3 text-emerald-500 dark:text-emerald-400" />
                          <span>تحديد الكل</span>
                        </button>
                        <span className="text-slate-300 dark:text-slate-700">|</span>
                        <button
                          onClick={handleDeselectAll}
                          className="hover:text-rose-600 dark:hover:text-rose-400 transition-colors flex items-center gap-1"
                        >
                          <Square className="w-3 h-3 text-rose-500 dark:text-rose-400" />
                          <span>تصفير</span>
                        </button>
                      </div>

                      <div className="flex items-center gap-1">
                        <span>تعيين للكل:</span>
                        {[1, 2, 5].map((n) => (
                          <button
                            key={n}
                            onClick={() => handleSetAllQuantities(n)}
                            className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-900 hover:bg-slate-200 dark:hover:bg-slate-800 text-[11px] font-mono text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-800"
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Scrollable Product List */}
                    <div className="flex-1 overflow-y-auto space-y-2 pr-0.5">
                      {filteredProducts.length === 0 ? (
                        <div className="py-8 text-center text-slate-400 dark:text-slate-500 text-xs">
                          لا توجد منتجات مطابقة لنتيجة البحث
                        </div>
                      ) : (
                        paginatedSidebarProducts.map((p) => {
                          const name = p.product_name || p['اسم المنتج'] || 'منتج';
                          const price = p.price || p['السعر'] || '';
                          const barcode = p.barcode || p['الباركود'] || '';
                          const currentQty = getProductQty(p);

                          const isSelected = currentQty > 0;

                          return (
                            <div
                              key={p.id}
                              className={`p-2.5 rounded-xl border transition-all flex items-center justify-between gap-2 ${
                                isSelected
                                  ? 'bg-white dark:bg-slate-900/90 border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 shadow-sm'
                                  : 'bg-slate-50 dark:bg-slate-950/40 border-slate-200 dark:border-slate-900/60 opacity-60'
                              }`}
                            >
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className={`w-1.5 h-1.5 rounded-full ${isSelected ? 'bg-emerald-500 dark:bg-emerald-400' : 'bg-slate-300 dark:bg-slate-600'}`} />
                                  <h4 className="text-xs font-semibold text-slate-800 dark:text-slate-200 truncate">
                                    {name}
                                  </h4>
                                </div>
                                <div className="flex items-center gap-2 mt-0.5 text-[10px] text-slate-500 dark:text-slate-400">
                                  {price && (
                                    <span className="text-emerald-600 dark:text-emerald-400 font-bold inline-flex items-center gap-0.5">
                                      {price} <SaudiRiyalIcon />
                                    </span>
                                  )}
                                  {barcode && <span className="font-mono text-slate-400 dark:text-slate-500 truncate max-w-[120px]">{barcode}</span>}
                                </div>
                              </div>

                              {/* Interactive Counter */}
                              <div className="flex items-center gap-1 flex-shrink-0">
                                <button
                                  onClick={() => handleUpdateItemQty(p.id, currentQty - 1)}
                                  className="w-6 h-6 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 flex items-center justify-center text-slate-700 dark:text-slate-300 font-bold text-xs transition-colors"
                                >
                                  -
                                </button>
                                <input
                                  type="number"
                                  min="0"
                                  max="999"
                                  value={currentQty}
                                  onChange={(e) => handleUpdateItemQty(p.id, parseInt(e.target.value, 10))}
                                  className={`w-11 bg-slate-50 dark:bg-slate-950 border rounded-lg text-center font-bold text-xs py-1 focus:outline-none ${
                                    isSelected
                                      ? 'border-emerald-500/50 text-emerald-700 dark:text-emerald-300'
                                      : 'border-slate-300 dark:border-slate-800 text-slate-400 dark:text-slate-500'
                                  }`}
                                />
                                <button
                                  onClick={() => handleUpdateItemQty(p.id, currentQty + 1)}
                                  className="w-6 h-6 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 flex items-center justify-center text-slate-700 dark:text-slate-300 font-bold text-xs transition-colors"
                                >
                                  +
                                </button>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>

                    {totalSidebarPages > 1 && (
                      <div className="flex items-center justify-between pt-2 border-t border-slate-200 dark:border-slate-800 text-[11px] text-slate-500 dark:text-slate-400">
                        <button
                          onClick={() => setSidebarPage((p) => Math.max(1, p - 1))}
                          disabled={safeSidebarPage <= 1}
                          className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-bold disabled:opacity-40"
                        >
                          السابق
                        </button>
                        <span className="font-mono font-bold text-slate-700 dark:text-slate-300">
                          صفحة {safeSidebarPage} / {totalSidebarPages}
                        </span>
                        <button
                          onClick={() => setSidebarPage((p) => Math.min(totalSidebarPages, p + 1))}
                          disabled={safeSidebarPage >= totalSidebarPages}
                          className="px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 font-bold disabled:opacity-40"
                        >
                          التالي
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* Tab 2: Layout & Paper Settings */}
            {activeTab === 'layout' && (
              <div className="flex-1 p-4 overflow-y-auto space-y-4 select-none">
                <label className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 cursor-pointer text-xs font-bold text-slate-700 dark:text-slate-200">
                  <span>طباعة السعر قبل الخصم</span>
                  <input
                    type="checkbox"
                    checked={includeOldPrice}
                    onChange={(e) => handleToggleOldPrice(e.target.checked)}
                    className="rounded border-slate-300 dark:border-slate-700 text-brand-600 focus:ring-0"
                  />
                </label>

                {/* Printer Type Selector */}
                <div className="space-y-2">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block">
                    نوع الطابعة المستخدمة
                  </label>
                  <div className="grid grid-cols-2 gap-2 bg-slate-100 dark:bg-slate-900 p-1 rounded-xl border border-slate-200 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={apply60x40LabelPrinterPreset}
                      className={`py-2 px-2 text-[11px] font-bold rounded-lg transition-all ${
                        isSingleLabelMode
                          ? 'bg-brand-600 text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      🏷️ طابعة ملصقات / باركود
                    </button>
                    <button
                      type="button"
                      onClick={() => handlePageSizeChange('A4')}
                      className={`py-2 px-2 text-[11px] font-bold rounded-lg transition-all ${
                        !isSingleLabelMode
                          ? 'bg-brand-600 text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      🖨️ طابعة ورق عادي (A4)
                    </button>
                  </div>
                </div>

                {/* Target Paper Selection */}
                <div className="space-y-2.5">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block">
                    قياس ورقة / ملصق الطابعة
                  </label>
                  <select
                    value={pageConfig.pageSize}
                    onChange={(e) => handlePageSizeChange(e.target.value as PageSize)}
                    className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-xs font-semibold text-slate-900 dark:text-white focus:border-brand-500 focus:outline-none"
                  >
                    <optgroup label="ملصقات طابعات الباركود والحرارية (ملصق لكل صفحة)">
                      <option value="Label_60x40">ملصق 60 × 40 مم (الأكثر شيوعاً للسوبرماركت)</option>
                      <option value="Label_50x30">ملصق 50 × 30 مم</option>
                      <option value="Label_50x25">ملصق 50 × 25 مم</option>
                      <option value="Label_40x30">ملصق 40 × 30 مم</option>
                      <option value="Label_70x50">ملصق 70 × 50 مم</option>
                      <option value="Label_80x50">ملصق 80 × 50 مم</option>
                    </optgroup>
                    <optgroup label="ورق قياسي (توزيع عدة بطاقات في الورقة)">
                      <option value="A4">A4 (210 × 297 مم)</option>
                      <option value="A5">A5 (148 × 210 مم)</option>
                      <option value="A3">A3 (297 × 420 مم)</option>
                      <option value="Letter">Letter (216 × 279 مم)</option>
                    </optgroup>
                    <optgroup label="رول حراري مستمر">
                      <option value="Roll_58mm">رول حراري 58 مم</option>
                      <option value="Roll_80mm">رول حراري 80 مم</option>
                      <option value="Roll_100mm">رول حراري 100 مم</option>
                    </optgroup>
                    <optgroup label="مقاس خاص">
                      <option value="Custom">مقاس ورق مخصص (تحديد العرض والارتفاع بالمليمتر)</option>
                    </optgroup>
                  </select>

                  {/* Custom Paper Size Inputs */}
                  {pageConfig.pageSize === 'Custom' && (
                    <div className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-brand-300 dark:border-brand-800/60 space-y-2">
                      <span className="text-[11px] font-bold text-brand-700 dark:text-brand-300 block">
                        أبعاد الورق المخصص (مم):
                      </span>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <span className="text-[10px] text-slate-500 block mb-0.5">العرض (مم):</span>
                          <input
                            type="number"
                            min="15"
                            max="600"
                            value={sheetWidthMm}
                            onChange={(e) =>
                              applyCustomSheetDimensions(Number(e.target.value), sheetHeightMm)
                            }
                            className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1 text-xs font-mono font-bold text-slate-900 dark:text-white"
                          />
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-500 block mb-0.5">الارتفاع (مم):</span>
                          <input
                            type="number"
                            min="15"
                            max="1200"
                            value={sheetHeightMm}
                            onChange={(e) =>
                              applyCustomSheetDimensions(sheetWidthMm, Number(e.target.value))
                            }
                            className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1 text-xs font-mono font-bold text-slate-900 dark:text-white"
                          />
                        </div>
                      </div>
                      <label className="flex items-center gap-2 text-[11px] text-slate-700 dark:text-slate-300 pt-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={pageConfig.printerType === 'thermal_label'}
                          onChange={(e) => {
                            const asSingle = e.target.checked;
                            setPageConfig((prev) => ({
                              ...prev,
                              printerType: asSingle ? 'thermal_label' : 'standard',
                              margins: asSingle
                                ? { top: 0, bottom: 0, left: 0, right: 0 }
                                : prev.margins,
                            }));
                            if (asSingle) {
                              setGridConfig((prev) => ({
                                ...prev,
                                tagWidthMm: sheetWidthMm,
                                tagHeightMm: sheetHeightMm,
                                gapXMm: 0,
                                gapYMm: 0,
                                cropMarks: false,
                              }));
                            }
                          }}
                          className="rounded border-slate-300 text-brand-600 focus:ring-0"
                        />
                        <span>ملصق مستقل واحد لكل صفحة (طابعة ملصقات)</span>
                      </label>
                    </div>
                  )}

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        const nextW = pageConfig.widthMm;
                        const nextH = pageConfig.heightMm;
                        setPageConfig((prev) => ({ ...prev, orientation: 'portrait' }));
                        if (isSingleLabelMode) {
                          setGridConfig((prev) => ({
                            ...prev,
                            tagWidthMm: Math.max(
                              5,
                              nextW - (pageConfig.margins.left + pageConfig.margins.right)
                            ),
                            tagHeightMm: Math.max(
                              5,
                              nextH - (pageConfig.margins.top + pageConfig.margins.bottom)
                            ),
                          }));
                        }
                      }}
                      className={`flex-1 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                        pageConfig.orientation === 'portrait'
                          ? 'bg-brand-600 border-brand-500 text-white'
                          : 'bg-slate-100 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      رأسي ({pageConfig.widthMm}×{pageConfig.heightMm})
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const nextW = pageConfig.heightMm;
                        const nextH = pageConfig.widthMm;
                        setPageConfig((prev) => ({ ...prev, orientation: 'landscape' }));
                        if (isSingleLabelMode) {
                          setGridConfig((prev) => ({
                            ...prev,
                            tagWidthMm: Math.max(
                              5,
                              nextW - (pageConfig.margins.left + pageConfig.margins.right)
                            ),
                            tagHeightMm: Math.max(
                              5,
                              nextH - (pageConfig.margins.top + pageConfig.margins.bottom)
                            ),
                          }));
                        }
                      }}
                      className={`flex-1 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${
                        pageConfig.orientation === 'landscape'
                          ? 'bg-brand-600 border-brand-500 text-white'
                          : 'bg-slate-100 dark:bg-slate-900 border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      أفقي ({pageConfig.heightMm}×{pageConfig.widthMm})
                    </button>
                  </div>
                </div>

                {/* Thermal / Barcode Printer Specific Settings */}
                {isSingleLabelMode && (
                  <div className="p-3.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-amber-900 dark:text-amber-200">
                        إعدادات طابعة الملصقات ({sheetWidthMm} × {sheetHeightMm} مم)
                      </span>
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-amber-500/20 text-amber-800 dark:text-amber-300 font-bold">
                        1 ملصق / ورقة
                      </span>
                    </div>

                    {/* Windows Silent Print Agent Status & 1-Click Installer */}
                    {bridgeStatus.source === 'none' ? (
                      <div className="p-2.5 rounded-lg bg-white dark:bg-slate-950 border border-amber-300 dark:border-amber-700/70 space-y-2">
                        <div className="flex items-center gap-1.5 text-[11px] font-bold text-amber-800 dark:text-amber-300">
                          <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                          <span>برنامج الطباعة المساعد غير متصل على هذا الجهاز</span>
                        </div>
                        <p className="text-[10px] text-slate-600 dark:text-slate-400 leading-relaxed">
                          لتعمل الطباعة المباشرة فوراً من الموقع (محلياً أو أونلاين) بدون تنزيل ملفات ZPL في كل مرة، نزّل البرنامج وشغّله بنقرتين مرة واحدة فقط — يعمل بصمت تام في الخلفية مع ويندوز.
                        </p>
                        <div className="flex items-center gap-1.5">
                          <a
                            href={agentZipUrl}
                            download="PriceTagPrintAgent.zip"
                            className="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 text-[11px] font-bold transition-colors"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>تحميل برنامج الطباعة (ويندوز)</span>
                          </a>
                          <button
                            type="button"
                            onClick={refreshPrinters}
                            disabled={loadingPrinters}
                            className="py-1.5 px-2.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-200"
                          >
                            تحديث
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {/* Installed Printer & Darkness Controls */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300">
                          طابعة الملصقات المثبتة (Direct RAW):
                        </span>
                        <button
                          type="button"
                          onClick={refreshPrinters}
                          disabled={loadingPrinters}
                          className="text-[10px] font-bold text-brand-600 dark:text-brand-400 hover:underline flex items-center gap-1"
                        >
                          <RefreshCw className={`w-3 h-3 ${loadingPrinters ? 'animate-spin' : ''}`} />
                          <span>تحديث</span>
                        </button>
                      </div>
                      <select
                        value={pageConfig.printerName || selectedPrinterObj?.name || ''}
                        onChange={(e) =>
                          setPageConfig((prev) => ({ ...prev, printerName: e.target.value }))
                        }
                        className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1.5 text-xs font-bold text-slate-900 dark:text-white focus:border-brand-500 focus:outline-none"
                      >
                        {localPrinters.length === 0 ? (
                          <option value="">لم يتم العثور على طابعات محلية</option>
                        ) : (
                          localPrinters.map((p) => (
                            <option key={p.name} value={p.name}>
                              {p.protocol === 'tspl'
                                ? '🏷️ [TSPL] '
                                : p.isZpl
                                  ? '🏷️ [ZPL] '
                                  : '🖨️ '}
                              {p.name} ({p.portName})
                            </option>
                          ))
                        )}
                      </select>
                    </div>

                    {/* Label Printer Command Language (ZPL II vs TSPL) */}
                    <div className="space-y-1.5">
                      <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300 block">
                        لغة أوامر الطابعة:
                      </span>
                      <div className="grid grid-cols-3 gap-1">
                        {([
                          { id: 'auto', label: 'تلقائي' },
                          { id: 'zpl', label: 'ZPL (BIXOLON/Zebra)' },
                          { id: 'tspl', label: 'TSPL (Xprinter/TSC)' },
                        ] as const).map((lang) => (
                          <button
                            key={lang.id}
                            type="button"
                            onClick={() =>
                              setPageConfig((prev) => ({ ...prev, labelLanguage: lang.id }))
                            }
                            className={`py-1.5 px-1 rounded-lg text-[10px] font-bold border transition-all ${
                              (pageConfig.labelLanguage || 'auto') === lang.id
                                ? 'bg-amber-600 text-white border-amber-500'
                                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                            }`}
                          >
                            {lang.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-bold text-slate-700 dark:text-slate-300">
                          درجة حرارة / غمقان الطباعة (~SD):
                        </span>
                        <span className="font-mono font-bold text-amber-700 dark:text-amber-300">
                          {pageConfig.thermalDarkness ?? 22} / 30
                        </span>
                      </div>
                      <input
                        type="range"
                        min="10"
                        max="30"
                        step="1"
                        value={pageConfig.thermalDarkness ?? 22}
                        onChange={(e) =>
                          setPageConfig((prev) => ({
                            ...prev,
                            thermalDarkness: Number(e.target.value),
                          }))
                        }
                        className="w-full h-1.5 bg-amber-200 dark:bg-slate-700 rounded-lg appearance-none cursor-pointer accent-amber-600"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <span className="text-[11px] text-slate-600 dark:text-slate-400 block">
                        دقة رأس الطابعة (DPI):
                      </span>
                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            setPageConfig((prev) => ({
                              ...prev,
                              printDpi: 203,
                              thermalDpiExplicit: true,
                            }))
                          }
                          className={`py-1.5 rounded-lg text-[11px] font-bold border transition-all ${
                            (pageConfig.printDpi || 203) === 203
                              ? 'bg-amber-600 text-white border-amber-500'
                              : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                          }`}
                        >
                          203 DPI (BIXOLON / Xprinter / Zebra)
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setPageConfig((prev) => ({
                              ...prev,
                              printDpi: 300,
                              thermalDpiExplicit: true,
                            }))
                          }
                          className={`py-1.5 rounded-lg text-[11px] font-bold border transition-all ${
                            pageConfig.printDpi === 300
                              ? 'bg-amber-600 text-white border-amber-500'
                              : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                          }`}
                        >
                          300 DPI (دقة عالية)
                        </button>
                      </div>
                    </div>

                    <label className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(pageConfig.thermalMonochrome)}
                        onChange={(e) =>
                          setPageConfig((prev) => ({ ...prev, thermalMonochrome: e.target.checked }))
                        }
                        className="rounded border-slate-300 text-amber-600 focus:ring-0"
                      />
                      <span>تحويل الألوان إلى أسود نقي حاد (للطابعات الحرارية بدون حبر)</span>
                    </label>

                    {/* Rotation & Calibration for label printers */}
                    <div className="space-y-1.5 pt-2 border-t border-amber-200/70 dark:border-amber-800/40">
                      <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300 block">
                        اتجاه الطباعة على الملصق (إذا خرج بالعرض أو مقلوب):
                      </span>
                      <div className="grid grid-cols-4 gap-1">
                        {([0, 90, 180, 270] as const).map((deg) => (
                          <button
                            key={deg}
                            type="button"
                            onClick={() => setPageConfig((prev) => ({ ...prev, printRotation: deg }))}
                            className={`py-1.5 rounded-lg text-[11px] font-bold font-mono border transition-all ${
                              (pageConfig.printRotation || 0) === deg
                                ? 'bg-amber-600 text-white border-amber-500'
                                : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700'
                            }`}
                          >
                            {deg}°
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <span className="text-[11px] font-bold text-slate-700 dark:text-slate-300 block">
                        معايرة الإزاحة (مم) لو الطباعة مزاحة عن الملصق:
                      </span>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <span className="text-[10px] text-slate-500 block mb-0.5">أفقي (X):</span>
                          <input
                            type="number"
                            step="0.5"
                            min="-20"
                            max="20"
                            value={pageConfig.printOffsetXMm || 0}
                            onChange={(e) =>
                              setPageConfig((prev) => ({
                                ...prev,
                                printOffsetXMm: Number(e.target.value) || 0,
                              }))
                            }
                            className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-mono font-bold text-slate-900 dark:text-white"
                          />
                        </div>
                        <div>
                          <span className="text-[10px] text-slate-500 block mb-0.5">رأسي (Y):</span>
                          <input
                            type="number"
                            step="0.5"
                            min="-20"
                            max="20"
                            value={pageConfig.printOffsetYMm || 0}
                            onChange={(e) =>
                              setPageConfig((prev) => ({
                                ...prev,
                                printOffsetYMm: Number(e.target.value) || 0,
                              }))
                            }
                            className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-mono font-bold text-slate-900 dark:text-white"
                          />
                        </div>
                      </div>
                    </div>

                    <div className="text-[11px] text-slate-700 dark:text-slate-300 leading-relaxed bg-white/90 dark:bg-slate-950/70 p-2.5 rounded-lg border border-emerald-300/70 dark:border-slate-800 space-y-1">
                      <div className="font-bold text-emerald-700 dark:text-emerald-400">
                        ⚡ طباعة ZPL مباشرة بدون حوار المتصفح:
                      </div>
                      <div>
                        عند الضغط على <strong>طباعة مباشرة على الطابعة</strong> سيتم إرسال الأوامر بلغة <strong>ZPL II</strong> مباشرة إلى طابعتك بالأبعاد الدقيقة (<strong>{sheetWidthMm} × {sheetHeightMm} مم</strong>) بكل الرسومات والحدود والباركود بدون مرور على إعدادات المتصفح أو تعريف ويندوز.
                      </div>
                    </div>
                  </div>
                )}

                {/* Margins */}
                <div className="space-y-2">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block">هوامش الصفحة (بالمليمتر)</label>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 block mb-0.5">أعلى (Top):</span>
                      <input
                        type="number"
                        min="0"
                        max="50"
                        value={pageConfig.margins.top}
                        onChange={(e) =>
                          setPageConfig({
                            ...pageConfig,
                            margins: { ...pageConfig.margins, top: Number(e.target.value) || 0 },
                          })
                        }
                        className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1 text-xs text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 block mb-0.5">أسفل (Bottom):</span>
                      <input
                        type="number"
                        min="0"
                        max="50"
                        value={pageConfig.margins.bottom}
                        onChange={(e) =>
                          setPageConfig({
                            ...pageConfig,
                            margins: { ...pageConfig.margins, bottom: Number(e.target.value) || 0 },
                          })
                        }
                        className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1 text-xs text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 block mb-0.5">يمين (Right):</span>
                      <input
                        type="number"
                        min="0"
                        max="50"
                        value={pageConfig.margins.right}
                        onChange={(e) =>
                          setPageConfig({
                            ...pageConfig,
                            margins: { ...pageConfig.margins, right: Number(e.target.value) || 0 },
                          })
                        }
                        className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1 text-xs text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 block mb-0.5">يسار (Left):</span>
                      <input
                        type="number"
                        min="0"
                        max="50"
                        value={pageConfig.margins.left}
                        onChange={(e) =>
                          setPageConfig({
                            ...pageConfig,
                            margins: { ...pageConfig.margins, left: Number(e.target.value) || 0 },
                          })
                        }
                        className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1 text-xs text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>
                </div>

                {/* Gaps & Spacing between cards */}
                <div className="space-y-2">
                  <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block">المسافات الفاصلة بين البطاقات (مم)</label>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 block mb-0.5">فاصل أفقي (Gap X):</span>
                      <input
                        type="number"
                        min="0"
                        max="30"
                        step="0.5"
                        value={gridConfig.gapXMm}
                        onChange={(e) =>
                          setGridConfig({ ...gridConfig, gapXMm: Number(e.target.value) || 0 })
                        }
                        className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1 text-xs text-slate-900 dark:text-white"
                      />
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 dark:text-slate-400 block mb-0.5">فاصل رأسي (Gap Y):</span>
                      <input
                        type="number"
                        min="0"
                        max="30"
                        step="0.5"
                        value={gridConfig.gapYMm}
                        onChange={(e) =>
                          setGridConfig({ ...gridConfig, gapYMm: Number(e.target.value) || 0 })
                        }
                        className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1 text-xs text-slate-900 dark:text-white"
                      />
                    </div>
                  </div>
                </div>

                {/* Crop Marks & Center Toggles */}
                <div className="space-y-2 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={gridConfig.cropMarks}
                      onChange={(e) => setGridConfig({ ...gridConfig, cropMarks: e.target.checked })}
                      className="rounded border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-brand-600 focus:ring-0"
                    />
                    <Scissors className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                    <span>إضافة علامات القص والطي (Crop Marks)</span>
                  </label>

                  <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={gridConfig.centerGridOnPage}
                      onChange={(e) => setGridConfig({ ...gridConfig, centerGridOnPage: e.target.checked })}
                      className="rounded border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-brand-600 focus:ring-0"
                    />
                    <span>توسيط البطاقات تلقائياً في الصفحة</span>
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* Interactive Sheet Preview Area */}
          <div className="flex-1 bg-slate-100 dark:bg-slate-950 flex flex-col items-center justify-between p-6 overflow-auto transition-colors">
            {/* Page Navigator & Stats Header */}
            <div className="w-full max-w-lg space-y-2 mb-4">
              {hasLabelSizeMismatch && onUpdateTemplate && (
                <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700/70 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-1.5 text-amber-900 dark:text-amber-200 font-bold">
                    <AlertCircle className="w-4 h-4 text-amber-600 flex-shrink-0" />
                    <span>
                      مقاس القالب ({template.widthMm}×{template.heightMm} مم) يختلف عن مقاس الرول ({sheetWidthMm}×{sheetHeightMm} مم)
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateTemplate(rescaleTemplateToSize(template, sheetWidthMm, sheetHeightMm))
                    }
                    className="px-3 py-1 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[11px] shadow-sm transition-colors"
                  >
                    ملاءمة القالب لـ {sheetWidthMm}×{sheetHeightMm} مم تلقائياً
                  </button>
                </div>
              )}

              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                  <span>توزيع الصفحة:</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200">
                    {calculatedGrid.columns} × {calculatedGrid.rows} ({calculatedGrid.tagsPerPage} بطاقة/صفحة)
                  </span>
                </div>

                <div className="flex items-center gap-3 bg-white/90 dark:bg-slate-900/90 backdrop-blur px-4 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 shadow-sm">
                  <button
                    onClick={() => setCurrentPageIndex((prev) => Math.max(0, prev - 1))}
                    disabled={currentPageIndex === 0}
                    className="p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white disabled:opacity-30 transition-colors"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                  <span className="text-xs font-bold text-slate-800 dark:text-slate-200 font-mono">
                    صفحة {currentPageIndex + 1} من {totalPages}
                  </span>
                  <button
                    onClick={() => setCurrentPageIndex((prev) => Math.min(totalPages - 1, prev + 1))}
                    disabled={currentPageIndex >= totalPages - 1}
                    className="p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white disabled:opacity-30 transition-colors"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>

            {/* The Sheet (Paper) Render */}
            <div className="flex-1 flex items-center justify-center w-full min-h-[400px]">
              {loadingPreview ? (
                <div className="flex flex-col items-center gap-3 text-slate-500 dark:text-slate-400">
                  <div className="w-8 h-8 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" />
                  <span className="text-xs font-medium">جاري معالجة وتوزيع الملصقات...</span>
                </div>
              ) : (
                <div
                  style={{
                    width: '100%',
                    maxWidth: sheetWidthMm >= sheetHeightMm ? '420px' : '360px',
                    aspectRatio: `${sheetWidthMm} / ${sheetHeightMm}`,
                    backgroundColor: '#ffffff',
                    boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.3)',
                    position: 'relative',
                  }}
                  className="rounded border border-slate-300 dark:border-slate-700 overflow-hidden"
                >
                  {/* Grid Tags Placement */}
                  {Array.from({ length: calculatedGrid.rows }).map((_, rIdx) =>
                    Array.from({ length: calculatedGrid.columns }).map((_, cIdx) => {
                      const tagIdxInPage = rIdx * calculatedGrid.columns + cIdx;
                      const globalIdx = currentPageIndex * calculatedGrid.tagsPerPage + tagIdxInPage;
                      if (globalIdx >= totalItems) return null;

                      const tagImg = renderedTags[tagIdxInPage];
                      const effTagW = isSingleLabelMode ? calculatedGrid.gridWidthMm : gridConfig.tagWidthMm;
                      const effTagH = isSingleLabelMode ? calculatedGrid.gridHeightMm : gridConfig.tagHeightMm;

                      const leftPercent =
                        ((calculatedGrid.offsetX + cIdx * (effTagW + gridConfig.gapXMm)) /
                          sheetWidthMm) *
                        100;
                      const topPercent =
                        ((calculatedGrid.offsetY + rIdx * (effTagH + gridConfig.gapYMm)) /
                          sheetHeightMm) *
                        100;
                      const widthPercent = (effTagW / sheetWidthMm) * 100;
                      const heightPercent = (effTagH / sheetHeightMm) * 100;

                      return (
                        <div
                          key={`tag_${rIdx}_${cIdx}`}
                          style={{
                            position: 'absolute',
                            left: `${leftPercent}%`,
                            top: `${topPercent}%`,
                            width: `${widthPercent}%`,
                            height: `${heightPercent}%`,
                          }}
                          className="relative"
                        >
                          {tagImg && (
                            <img
                              src={tagImg}
                              alt="Tag"
                              className={`w-full h-full ${isSingleLabelMode ? 'object-fill' : 'object-contain'} pointer-events-none`}
                            />
                          )}

                          {/* Preview Crop Marks */}
                          {gridConfig.cropMarks && !isSingleLabelMode && (
                            <div className="absolute inset-0 border border-slate-300/50 pointer-events-none" />
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            {/* Print Scale Advice (shown only for multi-tag A4 sheet printing) */}
            {!isSingleLabelMode && (
              <p className="text-[11px] text-slate-500 text-center mt-2">
                💡 اضبط مقياس الطباعة على <span className="text-slate-800 dark:text-slate-300 font-bold">100% (Actual Size)</span> لضمان دقة المقاس بالمليمتر.
              </p>
            )}
          </div>
        </div>

        {/* Direct Print Status Banner */}
        {printBanner && (
          <div
            className={`px-6 py-2.5 text-xs font-bold flex items-center justify-between gap-2 border-t ${
              printBanner.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/70 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                : 'bg-rose-50 dark:bg-rose-950/70 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-200'
            }`}
          >
            <span>{printBanner.text}</span>
            <button
              type="button"
              onClick={() => setPrintBanner(null)}
              className="p-1 rounded hover:bg-black/10 dark:hover:bg-white/10"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Clean Modal Footer: Primary Actions + Secondary Export Popover */}
        <div className="px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/80 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            {exporting && (
              <div className="flex items-center gap-2 text-xs font-semibold text-brand-600 dark:text-brand-400 bg-brand-50 dark:bg-brand-950/60 px-3 py-1.5 rounded-lg border border-brand-200 dark:border-brand-800/50">
                <div className="w-4 h-4 border-2 border-brand-600 dark:border-brand-400 border-t-transparent rounded-full animate-spin" />
                <span>
                  {exportType === 'zpl'
                    ? `جاري الإرسال للطابعة (${progress.current} / ${progress.total})...`
                    : `جاري التصدير (${progress.current} / ${progress.total})...`}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Secondary Exports Menu */}
            <div className="relative" ref={exportMenuRef}>
              <button
                type="button"
                onClick={() => setExportMenuOpen((prev) => !prev)}
                disabled={exporting || expandedProducts.length === 0}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold transition-colors disabled:opacity-50"
              >
                <FileDown className="w-4 h-4 text-brand-500" />
                <span>تصدير وخيارات أخرى</span>
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${exportMenuOpen ? '' : 'rotate-180'}`} />
              </button>

              {exportMenuOpen && (
                <div className="absolute bottom-full left-0 mb-2 w-52 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 shadow-2xl py-1.5 z-50 text-right animate-fadeIn">
                  {isSingleLabelMode && (
                    <button
                      type="button"
                      onClick={() => {
                        setExportMenuOpen(false);
                        handleExportPdf();
                      }}
                      className="w-full flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                    >
                      <FileDown className="w-4 h-4 text-brand-500" />
                      <span>تحميل PDF ({expandedProducts.length} ملصق)</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setExportMenuOpen(false);
                      handleExportDocx();
                    }}
                    className="w-full flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <FileType className="w-4 h-4 text-blue-500" />
                    <span>تصدير Word (.docx)</span>
                  </button>

                  {isSingleLabelMode && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setExportMenuOpen(false);
                          handleDownloadZpl();
                        }}
                        className="w-full flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <FileDown className="w-4 h-4 text-amber-500" />
                        <span>تحميل ملف ZPL (.zpl)</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setExportMenuOpen(false);
                          handleBrowserPrint();
                        }}
                        className="w-full flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        <Printer className="w-4 h-4 text-slate-500" />
                        <span>طباعة عبر المتصفح</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {isSingleLabelMode ? (
              <>
                <button
                  type="button"
                  onClick={handleTestSingleLabelPrint}
                  disabled={exporting || !selectedPrinterObj}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-teal-50 dark:bg-teal-950/60 hover:bg-teal-100 dark:hover:bg-teal-900/70 border border-teal-200 dark:border-teal-700/60 text-teal-800 dark:text-teal-300 text-xs font-bold transition-all disabled:opacity-50"
                  title="طباعة ملصق واحد فقط للتجربة وضبط المحاذاة قبل طباعة كامل الدفعة"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>تجربة 1 ملصق</span>
                </button>

                <button
                  onClick={handleDirectZplPrint}
                  disabled={exporting || expandedProducts.length === 0 || !selectedPrinterObj}
                  className="flex items-center gap-2 px-5 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white text-xs font-bold shadow-lg shadow-emerald-600/30 hover:scale-[1.02] active:scale-[0.98] transition-all disabled:opacity-50"
                >
                  <Printer className="w-4 h-4" />
                  <span>
                    طباعة مباشرة ({expandedProducts.length})
                  </span>
                </button>
              </>
            ) : (
              <>
                <button
                  onClick={handleBrowserPrint}
                  disabled={exporting || expandedProducts.length === 0}
                  className="flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 text-xs font-bold transition-all disabled:opacity-50"
                >
                  <Printer className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                  <span>طباعة مباشرة</span>
                </button>

                <button
                  onClick={handleExportPdf}
                  disabled={exporting || expandedProducts.length === 0}
                  className="flex items-center gap-2 px-5 py-2 rounded-xl bg-gradient-to-r from-brand-600 to-indigo-600 hover:from-brand-500 hover:to-indigo-500 text-white text-xs font-bold shadow-lg shadow-brand-600/30 hover:scale-[1.02] active:scale-[0.98] transition-all disabled:opacity-50"
                >
                  <FileDown className="w-4 h-4" />
                  <span>تحميل PDF ({expandedProducts.length} ملصق)</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>

      {isAutoRulesOpen && (
        <AutoTemplateRulesModal
          isOpen={isAutoRulesOpen}
          onClose={() => setIsAutoRulesOpen(false)}
          activeTemplate={template}
          onSaveRules={(next) => setAutoRules(next)}
        />
      )}
    </div>
  );
};
