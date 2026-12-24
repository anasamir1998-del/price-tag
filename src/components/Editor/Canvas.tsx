import React, { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import {
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Lock,
  ChevronLeft,
  ChevronRight,
  Sparkles,
  PanelRight,
  PanelLeft,
  ShoppingCart,
  Camera,
  Check,
} from 'lucide-react';
import { TagTemplate, TagElement, ProductItem, FieldMapping } from '../../types';
import { mmToPx, pxToMm, SCREEN_DPI } from '../../utils/dimensions';
import {
  copyTagAsPngToClipboard,
  isOldPriceElement,
  resolveElementImageUrl,
  resolveElementText,
  shouldRenderTagElement,
} from '../../utils/tagRenderer';
import { generateBarcodeDataUrl } from '../../utils/barcodeGenerator';
import { renderTextWithSaudiRiyal } from '../SaudiRiyalIcon';

interface CanvasProps {
  template: TagTemplate;
  onUpdateTemplate: (template: TagTemplate, addToHistory?: boolean) => void;
  selectedElementId: string | null;
  onSelectElement: (id: string | null) => void;
  sampleProducts: ProductItem[];
  currentProductIndex: number;
  onSelectProductIndex: (index: number) => void;
  mappings: FieldMapping[];
  showElementsPanel?: boolean;
  onToggleElementsPanel?: () => void;
  showPropertiesPanel?: boolean;
  onTogglePropertiesPanel?: () => void;
  printQueue?: Record<string, number>;
  onAddToPrintQueue?: (productId: string, qty?: number) => void;
}

let sharedMeasureCtx: CanvasRenderingContext2D | null = null;
function computeDomFontSizePx(el: TagElement, text: string): number {
  const basePx = (el.fontSize || 12) * 0.85;
  const shouldAutoShrink =
    el.autoFit === true ||
    (el.autoFit !== false && el.type === 'text' && el.isDynamic && el.fieldName === 'product_name');
  if (!shouldAutoShrink || !text) return basePx;

  const boxWidthPx = Math.max(8, mmToPx(el.width, SCREEN_DPI) - 4);
  const boxHeightPx = Math.max(8, mmToPx(el.height, SCREEN_DPI) * 0.88);
  let candidate = el.autoFit === true ? Math.min(boxHeightPx, basePx * 1.35) : basePx;
  candidate = Math.min(candidate, boxHeightPx);

  if (typeof document !== 'undefined') {
    if (!sharedMeasureCtx) {
      sharedMeasureCtx = document.createElement('canvas').getContext('2d');
    }
    if (sharedMeasureCtx) {
      sharedMeasureCtx.font = `${el.fontStyle || 'normal'} ${el.fontWeight || 'normal'} ${candidate}px ${el.fontFamily || 'Tajawal, sans-serif'}`;
      const w = sharedMeasureCtx.measureText(text).width;
      if (w > boxWidthPx && w > 0) {
        candidate = Math.max(5.5, candidate * (boxWidthPx / w));
      }
    }
  }
  return candidate;
}

export const Canvas: React.FC<CanvasProps> = ({
  template,
  onUpdateTemplate,
  selectedElementId,
  onSelectElement,
  sampleProducts,
  currentProductIndex,
  onSelectProductIndex,
  mappings,
  showElementsPanel = true,
  onToggleElementsPanel,
  showPropertiesPanel = true,
  onTogglePropertiesPanel,
  printQueue = {},
  onAddToPrintQueue,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const userZoomOverrideRef = useRef<boolean>(false);
  const lastTouchTimeRef = useRef<number>(0);

  const getOptimalZoom = useCallback((width: number, height: number) => {
    const containerWidth =
      containerRef.current?.clientWidth ||
      (typeof window !== 'undefined' ? window.innerWidth : 1024);
    const containerHeight =
      containerRef.current?.clientHeight ||
      (typeof window !== 'undefined' ? window.innerHeight - 120 : 700);

    const isMobile = containerWidth < 640;
    const paddingX = isMobile ? 24 : 56;
    const paddingY = isMobile ? 36 : 56;

    const availWidth = Math.max(120, containerWidth - paddingX);
    const availHeight = Math.max(120, containerHeight - paddingY);

    const wPx = mmToPx(width, SCREEN_DPI);
    const hPx = mmToPx(height, SCREEN_DPI);

    const scaleX = availWidth / wPx;
    const scaleY = availHeight / hPx;
    const fitZoom = Math.min(scaleX, scaleY) * 0.92;

    return Number(Math.max(0.18, Math.min(2.5, fitZoom)).toFixed(2));
  }, []);

  const [zoom, setZoom] = useState<number>(() => getOptimalZoom(template.widthMm, template.heightMm));

  useEffect(() => {
    userZoomOverrideRef.current = false;
    setZoom(getOptimalZoom(template.widthMm, template.heightMm));
  }, [template.widthMm, template.heightMm, getOptimalZoom]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(() => {
      if (!userZoomOverrideRef.current) {
        setZoom(getOptimalZoom(template.widthMm, template.heightMm));
      }
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, [template.widthMm, template.heightMm, getOptimalZoom]);

  const [barcodeImages, setBarcodeImages] = useState<Record<string, string>>({});
  const [copyPngState, setCopyPngState] = useState<'idle' | 'copying' | 'copied' | 'downloaded'>('idle');

  const handleCopyCardPng = async () => {
    if (copyPngState === 'copying') return;
    setCopyPngState('copying');
    try {
      const outcome = await copyTagAsPngToClipboard(template, currentItem, mappings);
      setCopyPngState(outcome);
    } catch {
      setCopyPngState('idle');
    } finally {
      window.setTimeout(() => setCopyPngState('idle'), 2200);
    }
  };

  // Dragging & Resizing State
  const [isDragging, setIsDragging] = useState(false);
  const [dragStartPos, setDragStartPos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [elementStartPos, setElementStartPos] = useState<{ left: number; top: number; width: number; height: number }>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
  });
  const [resizeHandle, setResizeHandle] = useState<string | null>(null);

  // Snap Guides State
  const [activeGuides, setActiveGuides] = useState<{ x?: number; y?: number }>({});

  const currentItem = sampleProducts[currentProductIndex] || sampleProducts[0];

  // Compute a stable signature for barcode/QR elements only, so moving/editing text or price elements never regenerates barcodes
  const barcodeElementsKey = useMemo(
    () =>
      template.elements
        .filter((el) => el.type === 'barcode' || el.type === 'qrcode')
        .map(
          (el) =>
            `${el.id}:${el.type}:${el.barcodeType}:${el.includeBarcodeText}:${el.barcodeColor}:${el.barcodeBgColor}:${resolveElementText(el, currentItem, mappings)}`
        )
        .join('|'),
    [template.elements, currentItem, mappings]
  );

  // Pre-generate barcodes for all barcode/qrcode elements only when barcode data or settings change
  useEffect(() => {
    let isMounted = true;
    const generateAllCodes = async () => {
      const codeImgs: Record<string, string> = {};
      for (const el of template.elements) {
        if (el.type === 'barcode' || el.type === 'qrcode') {
          const codeVal = resolveElementText(el, currentItem, mappings) || '628100123456';
          try {
            const url = await generateBarcodeDataUrl(codeVal, el.barcodeType || 'code128', {
              includeText: el.includeBarcodeText ?? true,
              color: el.barcodeColor || '#000000',
              bgColor: el.barcodeBgColor || '#ffffff',
            });
            codeImgs[el.id] = url;
          } catch (e) {
            console.error(e);
          }
        }
      }
      if (isMounted) {
        setBarcodeImages(codeImgs);
      }
    };

    generateAllCodes();
    return () => {
      isMounted = false;
    };
  }, [barcodeElementsKey]);

  // Selected element helper
  const selectedElement = template.elements.find((el) => el.id === selectedElementId);

  // Keyboard navigation & deletion
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!selectedElement || selectedElement.locked) return;

      // Ignore if user is typing in an input
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes((e.target as HTMLElement)?.tagName)) {
        return;
      }

      const step = e.shiftKey ? 2 : 0.5; // mm step

      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        onUpdateTemplate({
          ...template,
          elements: template.elements.filter((el) => el.id !== selectedElementId),
        });
        onSelectElement(null);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        updateElementPosition(selectedElement.id, { left: Math.max(0, selectedElement.left - step) });
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        updateElementPosition(selectedElement.id, {
          left: Math.min(template.widthMm - selectedElement.width, selectedElement.left + step),
        });
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        updateElementPosition(selectedElement.id, { top: Math.max(0, selectedElement.top - step) });
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        updateElementPosition(selectedElement.id, {
          top: Math.min(template.heightMm - selectedElement.height, selectedElement.top + step),
        });
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedElement, selectedElementId, template]);

  const updateElementPosition = (id: string, updates: Partial<TagElement>, addToHistory = true) => {
    onUpdateTemplate(
      {
        ...template,
        elements: template.elements.map((el) => (el.id === id ? { ...el, ...updates } : el)),
      },
      addToHistory
    );
  };

  const startElementDrag = (clientX: number, clientY: number, el: TagElement) => {
    onSelectElement(el.id);

    // If template is locked or element is locked/hidden, prevent accidental move
    if (template.isLocked || el.locked || el.hidden) return;

    setIsDragging(true);
    setResizeHandle(null);
    setDragStartPos({ x: clientX, y: clientY });
    setElementStartPos({ left: el.left, top: el.top, width: el.width, height: el.height });
  };

  const startResizeDrag = (clientX: number, clientY: number, handle: string) => {
    if (template.isLocked || !selectedElement || selectedElement.locked) return;

    setIsDragging(true);
    setResizeHandle(handle);
    setDragStartPos({ x: clientX, y: clientY });
    setElementStartPos({
      left: selectedElement.left,
      top: selectedElement.top,
      width: selectedElement.width,
      height: selectedElement.height,
    });
  };

  // Start Dragging Element (Mouse)
  const handleMouseDownElement = (e: React.MouseEvent, el: TagElement) => {
    e.stopPropagation();
    if (Date.now() - lastTouchTimeRef.current < 500) return;
    startElementDrag(e.clientX, e.clientY, el);
  };

  // Start Dragging Element (Touch)
  const handleTouchStartElement = (e: React.TouchEvent, el: TagElement) => {
    e.stopPropagation();
    if (e.touches.length !== 1) return;
    lastTouchTimeRef.current = Date.now();
    startElementDrag(e.touches[0].clientX, e.touches[0].clientY, el);
  };

  // Start Resizing Handle (Mouse)
  const handleMouseDownResize = (e: React.MouseEvent, handle: string) => {
    e.stopPropagation();
    if (Date.now() - lastTouchTimeRef.current < 500) return;
    startResizeDrag(e.clientX, e.clientY, handle);
  };

  // Start Resizing Handle (Touch)
  const handleTouchStartResize = (e: React.TouchEvent, handle: string) => {
    e.stopPropagation();
    if (e.touches.length !== 1) return;
    lastTouchTimeRef.current = Date.now();
    startResizeDrag(e.touches[0].clientX, e.touches[0].clientY, handle);
  };

  // Shared Drag / Resize Pointer Move Logic
  const processPointerMove = useCallback(
    (clientX: number, clientY: number, disableSnap = false) => {
      if (!isDragging || !selectedElement || template.isLocked) return;

      const deltaXPx = (clientX - dragStartPos.x) / zoom;
      const deltaYPx = (clientY - dragStartPos.y) / zoom;

      const deltaXMm = pxToMm(deltaXPx, SCREEN_DPI);
      const deltaYMm = pxToMm(deltaYPx, SCREEN_DPI);

      if (resizeHandle) {
        // Resizing logic
        let newLeft = elementStartPos.left;
        let newTop = elementStartPos.top;
        let newWidth = elementStartPos.width;
        let newHeight = elementStartPos.height;

        if (resizeHandle.includes('e')) {
          newWidth = Math.max(3, elementStartPos.width + deltaXMm);
        }
        if (resizeHandle.includes('w')) {
          const maxLeftShift = elementStartPos.width - 3;
          const shift = Math.min(maxLeftShift, Math.max(-elementStartPos.left, deltaXMm));
          newLeft = elementStartPos.left + shift;
          newWidth = elementStartPos.width - shift;
        }
        if (resizeHandle.includes('s')) {
          newHeight = Math.max(3, elementStartPos.height + deltaYMm);
        }
        if (resizeHandle.includes('n')) {
          const maxTopShift = elementStartPos.height - 3;
          const shift = Math.min(maxTopShift, Math.max(-elementStartPos.top, deltaYMm));
          newTop = elementStartPos.top + shift;
          newHeight = elementStartPos.height - shift;
        }

        updateElementPosition(
          selectedElement.id,
          {
            left: Number(newLeft.toFixed(1)),
            top: Number(newTop.toFixed(1)),
            width: Number(newWidth.toFixed(1)),
            height: Number(newHeight.toFixed(1)),
          },
          false
        );
      } else {
        // Moving logic with magnetic smart snap to card center, margins & sibling elements
        let targetLeft = elementStartPos.left + deltaXMm;
        let targetTop = elementStartPos.top + deltaYMm;

        // Compute effective rotated half-extents so rotated/vertical text snaps & clamps by visual bounds
        const rad = ((selectedElement.rotation || 0) * Math.PI) / 180;
        const absCos = Math.abs(Math.cos(rad));
        const absSin = Math.abs(Math.sin(rad));
        const halfW = selectedElement.width / 2;
        const halfH = selectedElement.height / 2;
        const visHalfW = halfW * absCos + halfH * absSin;
        const visHalfH = halfW * absSin + halfH * absCos;

        const guides: { x?: number; y?: number } = {};

        if (!disableSnap) {
          const SNAP_THRESHOLD = 0.9;
          const xTargets: number[] = [template.widthMm / 2, 2, template.widthMm - 2];
          const yTargets: number[] = [template.heightMm / 2, 2, template.heightMm - 2];

          for (const other of template.elements) {
            if (other.id === selectedElement.id || other.hidden) continue;
            xTargets.push(other.left, other.left + other.width / 2, other.left + other.width);
            yTargets.push(other.top, other.top + other.height / 2, other.top + other.height);
          }

          let bestDx = SNAP_THRESHOLD + 0.01;
          const elAnchorOffsetsX = [halfW - visHalfW, halfW, halfW + visHalfW];
          for (const anchorOff of elAnchorOffsetsX) {
            const cur = targetLeft + anchorOff;
            for (const target of xTargets) {
              const dist = Math.abs(cur - target);
              if (dist < bestDx) {
                bestDx = dist;
                targetLeft = target - anchorOff;
                guides.x = target;
              }
            }
          }

          let bestDy = SNAP_THRESHOLD + 0.01;
          const elAnchorOffsetsY = [halfH - visHalfH, halfH, halfH + visHalfH];
          for (const anchorOff of elAnchorOffsetsY) {
            const cur = targetTop + anchorOff;
            for (const target of yTargets) {
              const dist = Math.abs(cur - target);
              if (dist < bestDy) {
                bestDy = dist;
                targetTop = target - anchorOff;
                guides.y = target;
              }
            }
          }
        }

        setActiveGuides(guides);

        // Constrain visual rotated bounds cleanly inside canvas boundaries
        const minLeft = visHalfW - halfW;
        const maxLeft = Math.max(minLeft, template.widthMm - visHalfW - halfW);
        const minTop = visHalfH - halfH;
        const maxTop = Math.max(minTop, template.heightMm - visHalfH - halfH);
        targetLeft = Math.max(minLeft, Math.min(maxLeft, targetLeft));
        targetTop = Math.max(minTop, Math.min(maxTop, targetTop));

        updateElementPosition(
          selectedElement.id,
          {
            left: Number(targetLeft.toFixed(1)),
            top: Number(targetTop.toFixed(1)),
          },
          false
        );
      }
    },
    [isDragging, selectedElement, dragStartPos, zoom, resizeHandle, elementStartPos, template]
  );

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      processPointerMove(e.clientX, e.clientY, e.altKey);
    },
    [processPointerMove]
  );

  const handleTouchMove = useCallback(
    (e: React.TouchEvent) => {
      if (!isDragging || e.touches.length !== 1) return;
      processPointerMove(e.touches[0].clientX, e.touches[0].clientY);
    },
    [isDragging, processPointerMove]
  );

  const handlePointerUp = () => {
    if (
      isDragging &&
      selectedElement &&
      (selectedElement.left !== elementStartPos.left ||
        selectedElement.top !== elementStartPos.top ||
        selectedElement.width !== elementStartPos.width ||
        selectedElement.height !== elementStartPos.height)
    ) {
      onUpdateTemplate(template, true);
    }
    setIsDragging(false);
    setResizeHandle(null);
    setActiveGuides({});
  };

  const canvasWidthPx = mmToPx(template.widthMm, SCREEN_DPI);
  const canvasHeightPx = mmToPx(template.heightMm, SCREEN_DPI);

  const toggleTemplateLock = () => {
    onUpdateTemplate({
      ...template,
      isLocked: !template.isLocked,
    });
  };

  return (
    <main className="flex-1 min-w-0 min-h-0 flex flex-col bg-slate-100 dark:bg-slate-950 select-none transition-colors overflow-hidden">
      {/* Slim Non-Overlapping Workspace Toolbar */}
      <div className="flex-shrink-0 h-11 px-2 sm:px-3 border-b border-slate-200/80 dark:border-slate-800/80 bg-white/90 dark:bg-slate-900/90 backdrop-blur-md flex items-center justify-between gap-2 z-20 text-slate-800 dark:text-slate-100">
        {/* Right side: Elements Panel Toggle & Lock Toggle */}
        <div className="flex items-center gap-1.5">
          {onToggleElementsPanel && (
            <button
              type="button"
              onClick={onToggleElementsPanel}
              className={`hidden lg:inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold border transition-colors ${
                showElementsPanel
                  ? 'bg-brand-50 dark:bg-brand-950/60 border-brand-200 dark:border-brand-800/60 text-brand-700 dark:text-brand-300'
                  : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
              title={showElementsPanel ? 'إخفاء قائمة العناصر لتوسيع مساحة العمل' : 'إظهار قائمة العناصر'}
            >
              <PanelRight className="w-3.5 h-3.5" />
              <span>العناصر</span>
            </button>
          )}

          <button
            onClick={toggleTemplateLock}
            className={`flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors ${
              template.isLocked
                ? 'bg-amber-50 dark:bg-amber-950/60 border-amber-300 dark:border-amber-700/80 text-amber-700 dark:text-amber-300'
                : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
            }`}
            title={
              template.isLocked
                ? 'القالب مقفل (تعديل الأسعار فقط) - انقر لفك القفل'
                : 'انقر لقفل تصميم القالب وتعديل الأسعار فقط'
            }
          >
            {template.isLocked ? (
              <>
                <Lock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span className="hidden sm:inline">مقفل للأسعار 🔒</span>
              </>
            ) : (
              <>
                <Sparkles className="w-3.5 h-3.5 text-brand-500" />
                <span className="hidden sm:inline">قفل التصميم</span>
              </>
            )}
          </button>
        </div>

        {/* Center: Compact Sample Item Switcher */}
        <div className="flex items-center gap-1">
          <button
            onClick={() => onSelectProductIndex(Math.max(0, currentProductIndex - 1))}
            disabled={currentProductIndex === 0}
            className="p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 transition-colors"
            title="الصنف السابق"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <span className="text-[11px] sm:text-xs font-bold text-brand-600 dark:text-brand-300 min-w-[44px] sm:min-w-[56px] text-center font-mono">
            {currentProductIndex + 1} / {sampleProducts.length}
          </span>
          <button
            onClick={() => onSelectProductIndex(Math.min(sampleProducts.length - 1, currentProductIndex + 1))}
            disabled={currentProductIndex >= sampleProducts.length - 1}
            className="p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 transition-colors"
            title="الصنف التالي"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          {currentItem && (
            <span className="hidden sm:inline-block text-[10px] bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20 px-1.5 py-0.5 rounded-md font-mono font-bold">
              {currentItem.print_quantity || currentItem.quantity || 1} ملصق
            </span>
          )}
          {currentItem && onAddToPrintQueue && (
            <button
              type="button"
              onClick={() =>
                onAddToPrintQueue(
                  currentItem.id,
                  Number(currentItem.print_quantity || currentItem.quantity) || 1
                )
              }
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-bold border transition-colors ${
                printQueue[currentItem.id]
                  ? 'bg-amber-500/20 border-amber-500/40 text-amber-800 dark:text-amber-300'
                  : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-amber-400 hover:text-amber-700'
              }`}
              title={
                printQueue[currentItem.id]
                  ? `في سلة الطباعة (${printQueue[currentItem.id]} ملصق)`
                  : 'إضافة هذا الصنف لسلة الطباعة'
              }
            >
              <ShoppingCart className="w-3 h-3" />
              <span className="hidden md:inline">
                {printQueue[currentItem.id] ? 'في السلة ✓' : '+ للسلة'}
              </span>
            </button>
          )}
          <button
            onClick={handleCopyCardPng}
            disabled={copyPngState === 'copying'}
            className={`px-2 py-1 text-[10px] font-bold rounded flex items-center gap-1 transition-all border shrink-0 ${
              copyPngState === 'copied' || copyPngState === 'downloaded'
                ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-300 border-emerald-500/40'
                : 'bg-white dark:bg-slate-800/80 hover:bg-indigo-500/10 text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-300 border-slate-200 dark:border-slate-700'
            }`}
            title="نسخ البطاقة كصورة (PNG 300 DPI) جاهزة للواتساب"
          >
            {copyPngState === 'copied' || copyPngState === 'downloaded' ? (
              <Check className="w-3 h-3" />
            ) : (
              <Camera className="w-3 h-3" />
            )}
            <span className="hidden md:inline">
              {copyPngState === 'copying'
                ? 'جاري النسخ...'
                : copyPngState === 'copied'
                  ? 'تم النسخ ✓'
                  : copyPngState === 'downloaded'
                    ? 'تم التنزيل ✓'
                    : 'نسخ صورة'}
            </span>
          </button>
        </div>

        {/* Left side: Zoom Controls + Properties Panel Toggle */}
        <div className="flex items-center gap-1">
          <button
            onClick={() => {
              userZoomOverrideRef.current = true;
              setZoom(Math.max(0.15, Number((zoom - 0.15).toFixed(2))));
            }}
            className="p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            title="تصغير"
          >
            <ZoomOut className="w-4 h-4" />
          </button>
          <span className="text-[11px] font-mono font-bold text-slate-700 dark:text-slate-300 w-9 sm:w-10 text-center">
            {Math.round(zoom * 100)}%
          </span>
          <button
            onClick={() => {
              userZoomOverrideRef.current = true;
              setZoom(Math.min(4, Number((zoom + 0.15).toFixed(2))));
            }}
            className="p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            title="تكبير"
          >
            <ZoomIn className="w-4 h-4" />
          </button>
          <button
            onClick={() => {
              userZoomOverrideRef.current = false;
              setZoom(getOptimalZoom(template.widthMm, template.heightMm));
            }}
            className="p-1 rounded-lg text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            title="إعادة ضبط الحجم"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>

          {onTogglePropertiesPanel && (
            <button
              type="button"
              onClick={onTogglePropertiesPanel}
              className={`hidden lg:inline-flex items-center gap-1 px-2 py-1 mr-1 rounded-lg text-[11px] font-bold border transition-colors ${
                showPropertiesPanel
                  ? 'bg-brand-50 dark:bg-brand-950/60 border-brand-200 dark:border-brand-800/60 text-brand-700 dark:text-brand-300'
                  : 'bg-slate-100 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
              title={showPropertiesPanel ? 'إخفاء لوحة الخصائص لتوسيع مساحة العمل' : 'إظهار لوحة الخصائص'}
            >
              <PanelLeft className="w-3.5 h-3.5" />
              <span>الخصائص</span>
            </button>
          )}
        </div>
      </div>

      {/* Canvas Viewport (Clean & Spacious, Zero Overlapping Toolbars) */}
      <div
        ref={containerRef}
        onMouseMove={handleMouseMove}
        onMouseUp={handlePointerUp}
        onMouseDown={() => {
          if (Date.now() - lastTouchTimeRef.current < 500) return;
          onSelectElement(null);
        }}
        onTouchStart={(e) => {
          if (e.touches.length === 1) {
            onSelectElement(null);
          }
        }}
        onTouchMove={handleTouchMove}
        onTouchEnd={handlePointerUp}
        onTouchCancel={handlePointerUp}
        className="flex-1 min-w-0 min-h-0 bg-canvas-grid-light dark:bg-canvas-grid relative overflow-auto flex p-4 sm:p-6"
      >

      {/* Canvas Workspace Board (Scaled Layout Wrapper) */}
      <div
        style={{
          width: `${Math.round(canvasWidthPx * zoom)}px`,
          height: `${Math.round(canvasHeightPx * zoom)}px`,
        }}
        className="relative m-auto flex-shrink-0"
      >
        <div
          style={{
            width: `${canvasWidthPx}px`,
            height: `${canvasHeightPx}px`,
            transform: `scale(${zoom})`,
            transformOrigin: 'top left',
            transition: isDragging ? 'none' : 'transform 0.15s ease-out',
          }}
          className="absolute top-0 left-0"
        >
        {/* Alignment Center Guides */}
        {activeGuides.x !== undefined && (
          <div
            style={{ left: `${mmToPx(activeGuides.x, SCREEN_DPI)}px` }}
            className="absolute top-0 bottom-0 w-px bg-brand-500 z-50 pointer-events-none shadow-[0_0_8px_#3b82f6]"
          />
        )}
        {activeGuides.y !== undefined && (
          <div
            style={{ top: `${mmToPx(activeGuides.y, SCREEN_DPI)}px` }}
            className="absolute left-0 right-0 h-px bg-brand-500 z-50 pointer-events-none shadow-[0_0_8px_#3b82f6]"
          />
        )}

        {/* The Printable Tag Card Surface */}
        <div
          style={{
            width: `${canvasWidthPx}px`,
            height: `${canvasHeightPx}px`,
            backgroundColor: template.backgroundColor || '#ffffff',
            borderRadius: `${template.borderRadius ? mmToPx(template.borderRadius, SCREEN_DPI) : 0}px`,
            border: template.borderWidth
              ? `${mmToPx(template.borderWidth, SCREEN_DPI)}px solid ${template.borderColor || '#e2e8f0'}`
              : '1px dashed #475569',
          }}
          className="relative overflow-hidden shadow-2xl transition-all"
        >
          {/* Background Watermark Image if present */}
          {template.backgroundImage && (
            <div
              style={{
                position: 'absolute',
                left: `${(1 - (template.watermarkScale ?? 0.7)) * 50}%`,
                top: `${(1 - (template.watermarkScale ?? 0.7)) * 50}%`,
                width: `${(template.watermarkScale ?? 0.7) * 100}%`,
                height: `${(template.watermarkScale ?? 0.7) * 100}%`,
                backgroundImage: `url(${template.backgroundImage})`,
                backgroundPosition: 'center',
                backgroundRepeat: 'no-repeat',
                backgroundSize: 'contain',
                opacity: template.watermarkOpacity !== undefined ? template.watermarkOpacity : 0.15,
                pointerEvents: 'none',
                zIndex: 0,
                transition: 'all 0.15s ease-out',
              }}
            />
          )}

          {/* Elements on Canvas */}
          {template.elements
            .filter((el) => {
              if (el.hidden) return false;
              if (template.showOldPrice === false && isOldPriceElement(el)) return false;
              if (el.id === selectedElementId) return true;
              return shouldRenderTagElement(el, template, currentItem, mappings);
            })
            .sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0))
            .map((el) => {
              const isSelected = el.id === selectedElementId;
              const leftPx = mmToPx(el.left, SCREEN_DPI);
              const topPx = mmToPx(el.top, SCREEN_DPI);
              const widthPx = mmToPx(el.width, SCREEN_DPI);
              const heightPx = mmToPx(el.height, SCREEN_DPI);

              return (
                <div
                  key={el.id}
                  onMouseDown={(e) => handleMouseDownElement(e, el)}
                  onTouchStart={(e) => handleTouchStartElement(e, el)}
                  style={{
                    position: 'absolute',
                    left: `${leftPx}px`,
                    top: `${topPx}px`,
                    width: `${widthPx}px`,
                    height: `${heightPx}px`,
                    zIndex: el.zIndex || 1,
                    opacity: el.opacity ?? 1,
                    transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
                    cursor: el.locked ? 'not-allowed' : 'move',
                  }}
                  className={`group select-none ${
                    !el.locked && !template.isLocked ? 'touch-none' : ''
                  } ${
                    isSelected ? 'ring-2 ring-brand-500 ring-offset-1 ring-offset-transparent' : 'hover:ring-1 hover:ring-brand-400/50'
                  }`}
                >
                  {/* Element Content Render */}
                  {el.type === 'text' || el.type === 'price' ? (
                    <div
                      style={{
                        width: '100%',
                        height: '100%',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent:
                          el.textAlign === 'center'
                            ? 'center'
                            : el.textAlign === 'left'
                            ? 'flex-start'
                            : 'flex-end',
                        backgroundColor: el.fillColor && el.fillColor !== 'transparent' ? el.fillColor : undefined,
                        border: el.borderWidth ? `${mmToPx(el.borderWidth, SCREEN_DPI)}px solid ${el.borderColor || '#000'}` : undefined,
                        borderRadius: el.borderRadius ? `${mmToPx(el.borderRadius, SCREEN_DPI)}px` : undefined,
                        fontFamily: el.fontFamily || 'Tajawal, sans-serif',
                        fontSize: `${computeDomFontSizePx(el, resolveElementText(el, currentItem, mappings))}px`,
                        fontWeight: el.fontWeight || 'normal',
                        color: el.textColor || '#0f172a',
                        textDecoration: el.textDecoration || 'none',
                        lineHeight: 1.1,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        direction: 'rtl',
                        padding: '0 2px',
                      }}
                    >
                      <span className="truncate">
                        {renderTextWithSaudiRiyal(resolveElementText(el, currentItem, mappings))}
                      </span>
                    </div>
                  ) : el.type === 'badge' ? (
                    <div
                      style={{
                        width: '100%',
                        height: '100%',
                        backgroundColor: el.fillColor || '#ef4444',
                        color: el.textColor || '#ffffff',
                        borderRadius: el.borderRadius ? `${mmToPx(el.borderRadius, SCREEN_DPI)}px` : '4px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: `${(el.fontSize || 10) * 0.85}px`,
                        fontWeight: el.fontWeight || 'bold',
                        fontFamily: el.fontFamily || 'Tajawal, sans-serif',
                      }}
                    >
                      {el.text}
                    </div>
                  ) : el.type === 'shape' ? (
                    <div
                      style={{
                        width: '100%',
                        height: '100%',
                        backgroundColor: el.fillColor || '#f1f5f9',
                        border: el.borderWidth ? `${mmToPx(el.borderWidth, SCREEN_DPI)}px solid ${el.borderColor || '#000'}` : undefined,
                        borderRadius:
                          el.shapeType === 'circle'
                            ? '9999px'
                            : el.borderRadius
                            ? `${mmToPx(el.borderRadius, SCREEN_DPI)}px`
                            : '0px',
                      }}
                    />
                  ) : el.type === 'line' ? (
                    <div
                      style={{
                        width: '100%',
                        height: `${mmToPx(el.borderWidth || 0.5, SCREEN_DPI)}px`,
                        backgroundColor: el.borderColor || '#cbd5e1',
                        margin: 'auto 0',
                      }}
                    />
                  ) : el.type === 'barcode' || el.type === 'qrcode' ? (
                    <div
                      style={{
                        width: '100%',
                        height: '100%',
                        backgroundColor: el.barcodeBgColor || (el.fillColor === 'transparent' ? 'transparent' : (el.fillColor || 'transparent')),
                        borderRadius: el.borderRadius ? `${mmToPx(el.borderRadius, SCREEN_DPI)}px` : undefined,
                        border: el.borderWidth ? `${mmToPx(el.borderWidth, SCREEN_DPI)}px solid ${el.borderColor || '#000'}` : undefined,
                      }}
                      className="flex items-center justify-center overflow-hidden"
                    >
                      {barcodeImages[el.id] ? (
                        <img
                          src={barcodeImages[el.id]}
                          alt="Barcode"
                          className="w-full h-full object-contain pointer-events-none"
                        />
                      ) : (
                        <div className="text-[8px] text-slate-400 font-mono">Barcode...</div>
                      )}
                    </div>
                  ) : el.type === 'image' ? (
                    (() => {
                      const resolvedSrc = resolveElementImageUrl(el, currentItem, mappings);
                      return (
                        <div
                          style={{
                            width: '100%',
                            height: '100%',
                            borderRadius: el.borderRadius ? `${mmToPx(el.borderRadius, SCREEN_DPI)}px` : undefined,
                            border: el.borderWidth
                              ? `${mmToPx(el.borderWidth, SCREEN_DPI)}px solid ${el.borderColor || '#000'}`
                              : !resolvedSrc
                                ? '1px dashed #94a3b8'
                                : undefined,
                            backgroundColor: el.fillColor && el.fillColor !== 'transparent' ? el.fillColor : undefined,
                            overflow: 'hidden',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          {resolvedSrc ? (
                            <img
                              src={resolvedSrc}
                              alt={el.name || 'صورة'}
                              style={{
                                width: '100%',
                                height: '100%',
                                objectFit: el.imageFit || 'contain',
                                pointerEvents: 'none',
                              }}
                            />
                          ) : (
                            <div className="text-[10px] text-slate-400 font-bold flex flex-col items-center gap-0.5 text-center px-1">
                              <span>🖼️</span>
                              <span>{el.isDynamic ? 'صورة المنتج' : 'شعار / صورة'}</span>
                            </div>
                          )}
                        </div>
                      );
                    })()
                  ) : null}

                  {/* Resizing Handles (When Selected) */}
                  {isSelected && !el.locked && (
                    <>
                      <div
                        onMouseDown={(e) => handleMouseDownResize(e, 'nw')}
                        onTouchStart={(e) => handleTouchStartResize(e, 'nw')}
                        className="absolute -top-1.5 -left-1.5 sm:-top-1 sm:-left-1 w-3.5 h-3.5 sm:w-2.5 sm:h-2.5 bg-brand-500 border border-white rounded-full cursor-nwse-resize z-30 touch-none"
                      />
                      <div
                        onMouseDown={(e) => handleMouseDownResize(e, 'ne')}
                        onTouchStart={(e) => handleTouchStartResize(e, 'ne')}
                        className="absolute -top-1.5 -right-1.5 sm:-top-1 sm:-right-1 w-3.5 h-3.5 sm:w-2.5 sm:h-2.5 bg-brand-500 border border-white rounded-full cursor-nesw-resize z-30 touch-none"
                      />
                      <div
                        onMouseDown={(e) => handleMouseDownResize(e, 'sw')}
                        onTouchStart={(e) => handleTouchStartResize(e, 'sw')}
                        className="absolute -bottom-1.5 -left-1.5 sm:-bottom-1 sm:-left-1 w-3.5 h-3.5 sm:w-2.5 sm:h-2.5 bg-brand-500 border border-white rounded-full cursor-nesw-resize z-30 touch-none"
                      />
                      <div
                        onMouseDown={(e) => handleMouseDownResize(e, 'se')}
                        onTouchStart={(e) => handleTouchStartResize(e, 'se')}
                        className="absolute -bottom-1.5 -right-1.5 sm:-bottom-1 sm:-right-1 w-3.5 h-3.5 sm:w-2.5 sm:h-2.5 bg-brand-500 border border-white rounded-full cursor-nwse-resize z-30 touch-none"
                      />
                      <div
                        onMouseDown={(e) => handleMouseDownResize(e, 'e')}
                        onTouchStart={(e) => handleTouchStartResize(e, 'e')}
                        className="absolute top-1/2 -right-1.5 sm:-right-1 -translate-y-1/2 w-3 h-4 sm:w-2 sm:h-3 bg-brand-500 border border-white rounded cursor-ew-resize z-30 touch-none"
                      />
                      <div
                        onMouseDown={(e) => handleMouseDownResize(e, 'w')}
                        onTouchStart={(e) => handleTouchStartResize(e, 'w')}
                        className="absolute top-1/2 -left-1.5 sm:-left-1 -translate-y-1/2 w-3 h-4 sm:w-2 sm:h-3 bg-brand-500 border border-white rounded cursor-ew-resize z-30 touch-none"
                      />
                    </>
                  )}
                </div>
              );
            })}
        </div>
        </div>
      </div>
      </div>
    </main>
  );
};
