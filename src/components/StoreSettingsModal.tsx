import React, { useEffect, useRef, useState } from 'react';
import {
  X,
  Store,
  Upload,
  Check,
  Sparkles,
  Download,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { FieldMapping, ProductItem, StoreProfile, TagTemplate } from '../types';
import {
  DEFAULT_STORE_PROFILE,
  loadStoreProfileFromStorage,
  readAndCompressImageFile,
  saveStoreProfileToStorage,
} from '../utils/storage';
import { applyStoreProfileToTemplate } from '../utils/tagRenderer';
import { buildFullBackupBundle, restoreFullBackupBundle, RestoreBackupResult } from '../utils/backup';
import { downloadFile } from '../utils/fileDownloader';

interface StoreSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  template: TagTemplate;
  onUpdateTemplate: (template: TagTemplate) => void;
  products: ProductItem[];
  mappings: FieldMapping[];
  onRestoreBackup: (result: RestoreBackupResult) => void;
}

export const StoreSettingsModal: React.FC<StoreSettingsModalProps> = ({
  isOpen,
  onClose,
  template,
  onUpdateTemplate,
  products,
  mappings,
  onRestoreBackup,
}) => {
  const [profile, setProfile] = useState<StoreProfile>(() => loadStoreProfileFromStorage());
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [includeProductsInBackup, setIncludeProductsInBackup] = useState<boolean>(true);
  const [backupNotice, setBackupNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const logoInputRef = useRef<HTMLInputElement>(null);
  const restoreInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setProfile(loadStoreProfileFromStorage());
      setSavedNotice(null);
      setBackupNotice(null);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSaveProfile = () => {
    saveStoreProfileToStorage(profile);
    setSavedNotice('تم حفظ هوية المتجر الافتراضية بنجاح');
    setTimeout(() => setSavedNotice(null), 2500);
  };

  const handleApplyToCurrentTemplate = () => {
    saveStoreProfileToStorage(profile);
    onUpdateTemplate(applyStoreProfileToTemplate(template, profile));
    setSavedNotice('تم تطبيق الشعار واسم المتجر وملاحظة الضريبة على القالب الحالي ✓');
    setTimeout(() => setSavedNotice(null), 3000);
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      const { dataUrl } = await readAndCompressImageFile(file, 600);
      if (dataUrl) {
        const next = { ...profile, logoDataUrl: dataUrl };
        setProfile(next);
        saveStoreProfileToStorage(next);
      }
    } catch (err) {
      alert('تعذر قراءة ملف الشعار');
    }
  };

  const handleExportBackup = () => {
    try {
      const bundle = buildFullBackupBundle({
        activeTemplate: template,
        mappings,
        products,
        includeProducts: includeProductsInBackup,
      });
      const dateStamp = new Date().toISOString().slice(0, 10);
      downloadFile(
        JSON.stringify(bundle, null, 2),
        `PriceTagPro_Backup_${dateStamp}.json`,
        'application/json;charset=utf-8'
      );
      setBackupNotice({
        type: 'success',
        text: `تم تصدير النسخة الاحتياطية بنجاح (${bundle.customTemplates.length} قالب مخصص${
          bundle.products ? ` + ${bundle.products.length} صنف` : ''
        }).`,
      });
    } catch (err: any) {
      setBackupNotice({ type: 'error', text: err?.message || 'فشل تصدير النسخة الاحتياطية' });
    }
  };

  const handleImportBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    try {
      const raw = await file.text();
      const restored = restoreFullBackupBundle(raw);
      if (restored.storeProfile) setProfile(restored.storeProfile);
      onRestoreBackup(restored);
      setBackupNotice({
        type: 'success',
        text: `✅ تمت استعادة النسخة الاحتياطية (${restored.customTemplatesCount} قالب مخصص${
          restored.products ? ` + ${restored.products.length} صنف` : ''
        }).`,
      });
    } catch (err: any) {
      setBackupNotice({ type: 'error', text: err?.message || 'تعذر قراءة ملف النسخة الاحتياطية' });
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/75 backdrop-blur-sm animate-fadeIn">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl w-full max-w-2xl max-h-[90vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-950/70">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-brand-500/10 border border-brand-500/20 flex items-center justify-center text-brand-600 dark:text-brand-400">
              <Store className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white">
                هوية المتجر والنسخ الاحتياطي
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                احفظ شعار السوبرماركت والضريبة مرة واحدة وصدّر نسخة احتياطية كاملة لإعداداتك
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* Section 1: Store Identity */}
          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 space-y-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-amber-500" />
                بيانات المتجر الافتراضية
              </span>
              {savedNotice && (
                <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                  <Check className="w-3.5 h-3.5" />
                  {savedNotice}
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                  اسم المتجر / السوبرماركت:
                </label>
                <input
                  type="text"
                  value={profile.storeName}
                  onChange={(e) => setProfile({ ...profile, storeName: e.target.value })}
                  placeholder="مثال: أسواق نماء المركزية"
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-white font-semibold focus:border-brand-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                  ملاحظة الضريبة الافتراضية:
                </label>
                <input
                  type="text"
                  value={profile.taxNote}
                  onChange={(e) => setProfile({ ...profile, taxNote: e.target.value })}
                  placeholder="شامل ضريبة القيمة المضافة 15%"
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-white focus:border-brand-500 focus:outline-none"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                  نص / تاريخ سريان العروض الافتراضي (للحقل الديناميكي promo_period):
                </label>
                <input
                  type="text"
                  value={profile.promoText || ''}
                  onChange={(e) => setProfile({ ...profile, promoText: e.target.value })}
                  placeholder="مثال: يسري العرض حتى 15/12/2026 أو نفاذ الكمية"
                  className="w-full bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-900 dark:text-white focus:border-brand-500 focus:outline-none"
                />
              </div>
            </div>

            {/* Store Logo Upload */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <div className="flex items-center gap-3">
                {profile.logoDataUrl ? (
                  <img
                    src={profile.logoDataUrl}
                    alt="Store Logo"
                    className="w-12 h-12 object-contain rounded-lg border border-slate-200 dark:border-slate-700 bg-white p-1"
                  />
                ) : (
                  <div className="w-12 h-12 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center text-slate-400 text-xs">
                    بدون شعار
                  </div>
                )}
                <div>
                  <span className="text-xs font-bold text-slate-800 dark:text-slate-100 block">
                    شعار المتجر الافتراضي
                  </span>
                  <span className="text-[10px] text-slate-500 dark:text-slate-400">
                    PNG أو SVG شفاف يدرج تلقائياً على القوالب
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <input
                  ref={logoInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/webp,image/svg+xml"
                  onChange={handleLogoUpload}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => logoInputRef.current?.click()}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-brand-50 dark:bg-brand-950/60 hover:bg-brand-100 dark:hover:bg-brand-900/70 text-brand-700 dark:text-brand-300 border border-brand-200 dark:border-brand-800 text-xs font-bold transition-colors"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{profile.logoDataUrl ? 'تغيير الشعار' : 'رفع شعار'}</span>
                </button>
                {profile.logoDataUrl && (
                  <button
                    type="button"
                    onClick={() => setProfile({ ...profile, logoDataUrl: undefined })}
                    className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/50"
                    title="إزالة الشعار"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={profile.autoApplyOnTemplateUpload !== false}
                onChange={(e) =>
                  setProfile({ ...profile, autoApplyOnTemplateUpload: e.target.checked })
                }
                className="rounded border-slate-300 text-brand-600 focus:ring-0"
              />
              <span>إدراج شعار المتجر تلقائياً عند رفع قالب صورة جديد</span>
            </label>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleSaveProfile}
                className="px-4 py-2 rounded-xl bg-slate-800 dark:bg-slate-700 hover:bg-slate-700 dark:hover:bg-slate-600 text-white text-xs font-bold transition-colors"
              >
                حفظ الإعدادات
              </button>
              <button
                type="button"
                onClick={handleApplyToCurrentTemplate}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-brand-600 hover:bg-brand-500 text-white text-xs font-bold shadow-sm transition-colors"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>تطبيق على القالب الحالي</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const reset = { ...DEFAULT_STORE_PROFILE };
                  setProfile(reset);
                  saveStoreProfileToStorage(reset);
                }}
                className="flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-semibold text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>استعادة الافتراضي</span>
              </button>
            </div>
          </div>

          {/* Section 2: Full Backup & Restore */}
          <div className="p-4 rounded-xl bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800/50 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-emerald-900 dark:text-emerald-200 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                النسخ الاحتياطي ونقل الإعدادات لجهاز آخر
              </span>
            </div>
            <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-relaxed">
              تصدير ملف نسخة احتياطية واحدة (`JSON`) يشمل قوالبك المخصصة، إعدادات الطابعة، هوية المتجر، وربط الأعمدة — مثالي قبل فورمات الجهاز أو لنقل الإعدادات لجهاز كاشير جديد.
            </p>

            <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={includeProductsInBackup}
                onChange={(e) => setIncludeProductsInBackup(e.target.checked)}
                className="rounded border-slate-300 text-emerald-600 focus:ring-0"
              />
              <span>تضمين قائمة الأصناف ({products.length} صنف) داخل النسخة الاحتياطية</span>
            </label>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={handleExportBackup}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold shadow-sm transition-colors"
              >
                <Download className="w-3.5 h-3.5" />
                <span>تصدير نسخة احتياطية كاملة</span>
              </button>

              <input
                ref={restoreInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleImportBackup}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => restoreInputRef.current?.click()}
                className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 border border-slate-300 dark:border-slate-700 text-slate-800 dark:text-slate-200 text-xs font-bold transition-colors"
              >
                <Upload className="w-3.5 h-3.5 text-brand-500" />
                <span>استعادة من ملف نسخة احتياطية</span>
              </button>
            </div>

            {backupNotice && (
              <div
                className={`p-2.5 rounded-lg text-xs font-bold ${
                  backupNotice.type === 'success'
                    ? 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200'
                    : 'bg-rose-100 dark:bg-rose-950/60 text-rose-800 dark:text-rose-200'
                }`}
              >
                {backupNotice.text}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
