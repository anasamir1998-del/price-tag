import React, { useEffect, useMemo, useState } from 'react';
import { X, Wand2, Sparkles, Tag, Package, Scale, Percent, Layers, Check } from 'lucide-react';
import { TagTemplate } from '../types';
import {
  AutoTemplateRulesConfig,
  DEFAULT_AUTO_TEMPLATE_RULES,
  getAllAvailableTemplates,
  loadAutoTemplateRules,
  saveAutoTemplateRules,
} from '../utils/templateRules';

interface AutoTemplateRulesModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeTemplate: TagTemplate;
  onSaveRules?: (rules: AutoTemplateRulesConfig) => void;
}

export const AutoTemplateRulesModal: React.FC<AutoTemplateRulesModalProps> = ({
  isOpen,
  onClose,
  activeTemplate,
  onSaveRules,
}) => {
  const [rules, setRules] = useState<AutoTemplateRulesConfig>(() => loadAutoTemplateRules());
  const [savedToast, setSavedToast] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setRules(loadAutoTemplateRules());
      setSavedToast(false);
    }
  }, [isOpen]);

  const templates = useMemo(
    () => getAllAvailableTemplates(activeTemplate),
    [activeTemplate, isOpen]
  );

  if (!isOpen) return null;

  const pickBestTemplateId = (preferredIds: string[], fallbackId: string): string => {
    for (const id of preferredIds) {
      if (templates.some((t) => t.id === id)) return id;
    }
    return fallbackId;
  };

  const applySmartDefaults = () => {
    setRules({
      enabled: true,
      promoTemplateId: pickBestTemplateId(
        ['tpl_supermarket_promo_60x40', 'tpl_hypermarket_promo'],
        activeTemplate.id
      ),
      bundleTemplateId: pickBestTemplateId(
        ['tpl_multibuy_offer_80x40', 'tpl_hypermarket_promo'],
        activeTemplate.id
      ),
      weightTemplateId: pickBestTemplateId(
        ['tpl_scale_weight_60x40', 'tpl_supermarket_regular_60x40'],
        activeTemplate.id
      ),
      cartonTemplateId: pickBestTemplateId(
        ['tpl_supermarket_regular_100x70', 'tpl_supermarket_regular_60x40'],
        activeTemplate.id
      ),
      defaultTemplateId: activeTemplate.id,
    });
  };

  const handleSave = () => {
    saveAutoTemplateRules(rules);
    onSaveRules?.(rules);
    setSavedToast(true);
    window.setTimeout(() => {
      setSavedToast(false);
      onClose();
    }, 550);
  };

  const ruleRows: {
    key: keyof Omit<AutoTemplateRulesConfig, 'enabled'>;
    title: string;
    hint: string;
    icon: React.ReactNode;
    accent: string;
  }[] = [
    {
      key: 'promoTemplateId',
      title: 'أصناف التخفيضات والعروض',
      hint: 'تُطبّق تلقائياً عند وجود سعر سابق أعلى من الحالي أو نسبة خصم',
      icon: <Percent className="w-4 h-4 text-rose-500" />,
      accent: 'border-rose-200 dark:border-rose-900/50 bg-rose-50/40 dark:bg-rose-950/15',
    },
    {
      key: 'bundleTemplateId',
      title: 'أصناف عروض الكميات (3 حبات بـ ...)',
      hint: 'تُطبّق تلقائياً عند تفعيل عرض الكميات على الصنف',
      icon: <Tag className="w-4 h-4 text-fuchsia-500" />,
      accent: 'border-fuchsia-200 dark:border-fuchsia-900/50 bg-fuchsia-50/40 dark:bg-fuchsia-950/15',
    },
    {
      key: 'weightTemplateId',
      title: 'أصناف الوزن والميزان (كجم / جم)',
      hint: 'تُطبّق عند وجود سعر الكيلو أو وحدة وزن (كجم / جم)',
      icon: <Scale className="w-4 h-4 text-amber-500" />,
      accent: 'border-amber-200 dark:border-amber-900/50 bg-amber-50/40 dark:bg-amber-950/15',
    },
    {
      key: 'cartonTemplateId',
      title: 'أصناف الجملة والكرتون',
      hint: 'تُطبّق عندما تكون الوحدة كرتون، درزن، شد، أو صندوق',
      icon: <Package className="w-4 h-4 text-indigo-500" />,
      accent: 'border-indigo-200 dark:border-indigo-900/50 bg-indigo-50/40 dark:bg-indigo-950/15',
    },
    {
      key: 'defaultTemplateId',
      title: 'الأصناف العادية (الباقي)',
      hint: 'يُستخدم للأصناف العادية أو اتركه على القالب الحالي بالمصمم',
      icon: <Layers className="w-4 h-4 text-emerald-500" />,
      accent: 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/60',
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-950/75 backdrop-blur-sm animate-fadeIn"
      dir="rtl"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950/70">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-brand-500/15 text-brand-600 dark:text-brand-400 flex items-center justify-center">
              <Wand2 className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-black text-slate-900 dark:text-white">
                ربط القوالب تلقائياً حسب الصنف
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                عند الطباعة دفعة واحدة، يختار البرنامج القالب الأنسب لكل صنف تلقائياً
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

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Enable Switch + Smart Fill */}
          <div className="p-3.5 rounded-xl bg-brand-50/70 dark:bg-brand-950/25 border border-brand-200 dark:border-brand-800/50 flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={rules.enabled}
                onChange={(e) => setRules((prev) => ({ ...prev, enabled: e.target.checked }))}
                className="w-4 h-4 rounded border-slate-300 text-brand-600 focus:ring-0"
              />
              <span className="text-xs sm:text-sm font-black text-slate-900 dark:text-white">
                تفعيل التبديل التلقائي للقوالب أثناء الطباعة
              </span>
            </label>

            <button
              type="button"
              onClick={applySmartDefaults}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-brand-600 hover:bg-brand-500 text-white text-xs font-bold shadow-sm transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>تعبئة ذكية بأفضل القوالب</span>
            </button>
          </div>

          {/* Rules List */}
          <div className="space-y-2.5">
            {ruleRows.map((row) => (
              <div
                key={row.key}
                className={`p-3 rounded-xl border ${row.accent} flex flex-col sm:flex-row sm:items-center justify-between gap-2.5`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    {row.icon}
                    <span className="text-xs font-bold text-slate-800 dark:text-slate-100">
                      {row.title}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {row.hint}
                  </p>
                </div>

                <select
                  value={rules[row.key] || ''}
                  onChange={(e) =>
                    setRules((prev) => ({
                      ...prev,
                      [row.key]: e.target.value,
                    }))
                  }
                  className="sm:w-64 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-2.5 py-2 text-xs font-bold text-slate-800 dark:text-slate-100 outline-none focus:border-brand-500"
                >
                  <option value="">القالب النشط في المصمم ({activeTemplate.name})</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} ({t.widthMm}×{t.heightMm})
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 flex items-center justify-between">
          <button
            type="button"
            onClick={() => setRules({ ...DEFAULT_AUTO_TEMPLATE_RULES })}
            className="text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
          >
            إعادة تعيين
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800"
            >
              إلغاء
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="flex items-center gap-1.5 px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm transition-colors"
            >
              <Check className="w-4 h-4" />
              <span>{savedToast ? 'تم الحفظ ✓' : 'حفظ القواعد'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
