import { FieldMapping, PageConfig, ProductItem, StoreProfile, TagTemplate } from '../types';
import {
  compactTemplate,
  ensureUniqueProductIds,
  hydrateTemplate,
  loadCustomTemplatesFromStorage,
  loadPrintQueueFromStorage,
  loadStoreProfileFromStorage,
  safeGetItem,
  safeSetItem,
  saveCustomTemplatesToStorage,
  saveMappingsToStorage,
  savePrintQueueToStorage,
  saveProductsToStorage,
  saveStoreProfileToStorage,
  saveTemplateToStorage,
} from './storage';
import {
  AutoTemplateRulesConfig,
  loadAutoTemplateRules,
  saveAutoTemplateRules,
} from './templateRules';
import { RestoreBackupResult } from './backup';

export interface CloudSyncConfig {
  enabled: boolean;
  supabaseUrl: string;
  supabaseAnonKey: string;
  workspaceId: string;
  autoSync: boolean;
  lastSyncedAt?: string;
}

const CLOUD_CONFIG_KEY = 'pricetag_cloud_config';
const PRODUCT_CHUNK_SIZE = 2000;

export const DEFAULT_CLOUD_CONFIG: CloudSyncConfig = {
  enabled: false,
  supabaseUrl: '',
  supabaseAnonKey: '',
  workspaceId: 'namaa-store',
  autoSync: true,
};

export const SUPABASE_SETUP_SQL = `-- نفّذ هذا الكود مرة واحدة داخل Supabase > SQL Editor
create table if not exists public.pricetag_workspaces (
  workspace_id text primary key,
  store_profile jsonb,
  active_template jsonb,
  custom_templates jsonb,
  mappings jsonb,
  printer_config jsonb,
  auto_template_rules jsonb,
  print_queue jsonb,
  products_count integer not null default 0,
  updated_at timestamptz not null default now()
);

create table if not exists public.pricetag_product_chunks (
  workspace_id text not null,
  chunk_index integer not null,
  items jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, chunk_index)
);

alter table public.pricetag_workspaces enable row level security;
alter table public.pricetag_product_chunks enable row level security;

drop policy if exists "pricetag_workspaces_all" on public.pricetag_workspaces;
create policy "pricetag_workspaces_all" on public.pricetag_workspaces
  for all using (true) with check (true);

drop policy if exists "pricetag_chunks_all" on public.pricetag_product_chunks;
create policy "pricetag_chunks_all" on public.pricetag_product_chunks
  for all using (true) with check (true);`;

export function loadCloudConfig(): CloudSyncConfig {
  try {
    const raw = safeGetItem(CLOUD_CONFIG_KEY);
    if (!raw) return { ...DEFAULT_CLOUD_CONFIG };
    const parsed = JSON.parse(raw) as Partial<CloudSyncConfig>;
    return {
      ...DEFAULT_CLOUD_CONFIG,
      ...parsed,
      supabaseUrl: (parsed.supabaseUrl || '').trim().replace(/\/+$/, ''),
      supabaseAnonKey: (parsed.supabaseAnonKey || '').trim(),
      workspaceId: (parsed.workspaceId || 'namaa-store').trim() || 'namaa-store',
    };
  } catch {
    return { ...DEFAULT_CLOUD_CONFIG };
  }
}

export function saveCloudConfig(config: CloudSyncConfig): void {
  const clean: CloudSyncConfig = {
    ...config,
    supabaseUrl: config.supabaseUrl.trim().replace(/\/+$/, ''),
    supabaseAnonKey: config.supabaseAnonKey.trim(),
    workspaceId: config.workspaceId.trim() || 'namaa-store',
  };
  safeSetItem(CLOUD_CONFIG_KEY, JSON.stringify(clean));
}

function assertValidCloudConfig(config: CloudSyncConfig): void {
  if (!config.supabaseUrl || !config.supabaseAnonKey || !config.workspaceId) {
    throw new Error('أدخل رابط Supabase ومفتاح Anon Key وكود المتجر أولاً');
  }
  if (!/^https?:\/\//i.test(config.supabaseUrl)) {
    throw new Error('رابط Supabase يجب أن يبدأ بـ https://');
  }
}

function buildHeaders(config: CloudSyncConfig, preferMerge = false): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: config.supabaseAnonKey,
    Authorization: `Bearer ${config.supabaseAnonKey}`,
    'Content-Type': 'application/json',
  };
  if (preferMerge) {
    headers.Prefer = 'resolution=merge-duplicates,return=minimal';
  }
  return headers;
}

async function parseSupabaseError(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  if (text.includes('relation') && text.includes('does not exist')) {
    return 'الجداول غير منشأة في Supabase بعد — انسخ كود SQL ونفّذه في SQL Editor أولاً';
  }
  if (res.status === 401 || res.status === 403) {
    return 'مفتاح Anon Key غير صالح أو سياسات RLS تمنع الوصول';
  }
  return `خطأ من Supabase (${res.status}): ${text.slice(0, 140) || res.statusText}`;
}

export async function testCloudConnection(config: CloudSyncConfig): Promise<string> {
  assertValidCloudConfig(config);
  const url = `${config.supabaseUrl}/rest/v1/pricetag_workspaces?select=workspace_id,products_count,updated_at&workspace_id=eq.${encodeURIComponent(config.workspaceId)}`;
  const res = await fetch(url, { headers: buildHeaders(config) });
  if (!res.ok) {
    throw new Error(await parseSupabaseError(res));
  }
  const rows = (await res.json()) as Array<{
    workspace_id: string;
    products_count?: number;
    updated_at?: string;
  }>;
  if (rows.length === 0) {
    return 'الاتصال ناجح ✓ (المساحة السحابية جديدة وجاهزة للرفع)';
  }
  return `الاتصال ناجح ✓ (${rows[0].products_count || 0} صنف محفوظة سحابياً)`;
}

export interface PushWorkspaceInput {
  activeTemplate: TagTemplate;
  mappings: FieldMapping[];
  products?: ProductItem[];
  includeProducts?: boolean;
  printQueue?: Record<string, number>;
  storeProfile?: StoreProfile;
  autoTemplateRules?: AutoTemplateRulesConfig;
}

export async function pushWorkspaceToCloud(
  config: CloudSyncConfig,
  input: PushWorkspaceInput,
  onProgress?: (done: number, total: number) => void
): Promise<{ syncedAt: string; productsCount?: number }> {
  assertValidCloudConfig(config);
  const syncedAt = new Date().toISOString();

  let printerConfig: PageConfig | null = null;
  try {
    const rawPrinter = safeGetItem('pricetag_printer_config');
    if (rawPrinter) printerConfig = JSON.parse(rawPrinter);
  } catch {}

  const workspaceRow = {
    workspace_id: config.workspaceId,
    store_profile: input.storeProfile || loadStoreProfileFromStorage(),
    active_template: compactTemplate(input.activeTemplate),
    custom_templates: loadCustomTemplatesFromStorage().map(compactTemplate),
    mappings: input.mappings,
    printer_config: printerConfig,
    auto_template_rules: input.autoTemplateRules || loadAutoTemplateRules(),
    print_queue: input.printQueue || loadPrintQueueFromStorage(),
    ...(input.includeProducts && input.products
      ? { products_count: input.products.length }
      : {}),
    updated_at: syncedAt,
  };

  const wsRes = await fetch(`${config.supabaseUrl}/rest/v1/pricetag_workspaces?on_conflict=workspace_id`, {
    method: 'POST',
    headers: buildHeaders(config, true),
    body: JSON.stringify([workspaceRow]),
  });

  if (!wsRes.ok) {
    throw new Error(await parseSupabaseError(wsRes));
  }

  let productsCount: number | undefined;
  if (input.includeProducts && input.products) {
    productsCount = input.products.length;
    const totalChunks = Math.max(1, Math.ceil(input.products.length / PRODUCT_CHUNK_SIZE));

    // Delete leftover trailing chunks if catalog shrank
    await fetch(
      `${config.supabaseUrl}/rest/v1/pricetag_product_chunks?workspace_id=eq.${encodeURIComponent(config.workspaceId)}&chunk_index=gte.${input.products.length === 0 ? 0 : totalChunks}`,
      { method: 'DELETE', headers: buildHeaders(config) }
    );

    if (input.products.length > 0) {
      for (let chunkIdx = 0; chunkIdx < totalChunks; chunkIdx++) {
        const slice = input.products.slice(
          chunkIdx * PRODUCT_CHUNK_SIZE,
          (chunkIdx + 1) * PRODUCT_CHUNK_SIZE
        );
        const res = await fetch(
          `${config.supabaseUrl}/rest/v1/pricetag_product_chunks?on_conflict=workspace_id,chunk_index`,
          {
            method: 'POST',
            headers: buildHeaders(config, true),
            body: JSON.stringify([
              {
                workspace_id: config.workspaceId,
                chunk_index: chunkIdx,
                items: slice,
                updated_at: syncedAt,
              },
            ]),
          }
        );
        if (!res.ok) {
          throw new Error(await parseSupabaseError(res));
        }
        onProgress?.(chunkIdx + 1, totalChunks);
      }
    } else {
      onProgress?.(1, 1);
    }
  }

  saveCloudConfig({ ...config, lastSyncedAt: syncedAt });
  return { syncedAt, productsCount };
}

export interface PullCloudResult extends RestoreBackupResult {
  autoTemplateRules?: AutoTemplateRulesConfig;
  syncedAt?: string;
}

export async function pullWorkspaceFromCloud(
  config: CloudSyncConfig,
  options: { includeProducts?: boolean } = { includeProducts: true },
  onProgress?: (loadedCount: number) => void
): Promise<PullCloudResult> {
  assertValidCloudConfig(config);

  const wsRes = await fetch(
    `${config.supabaseUrl}/rest/v1/pricetag_workspaces?workspace_id=eq.${encodeURIComponent(config.workspaceId)}&select=*`,
    { headers: buildHeaders(config) }
  );
  if (!wsRes.ok) {
    throw new Error(await parseSupabaseError(wsRes));
  }

  const rows = (await wsRes.json()) as Array<{
    store_profile?: StoreProfile;
    active_template?: TagTemplate;
    custom_templates?: TagTemplate[];
    mappings?: FieldMapping[];
    printer_config?: PageConfig | null;
    auto_template_rules?: AutoTemplateRulesConfig;
    print_queue?: Record<string, number>;
    updated_at?: string;
  }>;

  if (!rows || rows.length === 0) {
    throw new Error(`لا توجد بيانات محفوظة سحابياً لكود المتجر "${config.workspaceId}"`);
  }

  const row = rows[0];
  const result: PullCloudResult = {
    customTemplatesCount: 0,
    syncedAt: row.updated_at,
  };

  if (row.store_profile && typeof row.store_profile === 'object') {
    saveStoreProfileToStorage(row.store_profile);
    result.storeProfile = loadStoreProfileFromStorage();
  }

  if (Array.isArray(row.custom_templates)) {
    const hydrated = row.custom_templates
      .filter((t) => t && t.widthMm && t.heightMm && Array.isArray(t.elements))
      .map(hydrateTemplate);
    saveCustomTemplatesToStorage(hydrated);
    result.customTemplatesCount = hydrated.length;
  }

  if (row.active_template && Array.isArray(row.active_template.elements)) {
    const active = hydrateTemplate(row.active_template);
    saveTemplateToStorage(active);
    result.activeTemplate = active;
  }

  if (Array.isArray(row.mappings)) {
    saveMappingsToStorage(row.mappings);
    result.mappings = row.mappings;
  }

  if (row.printer_config && typeof row.printer_config === 'object') {
    safeSetItem('pricetag_printer_config', JSON.stringify(row.printer_config));
  }

  if (row.auto_template_rules && typeof row.auto_template_rules === 'object') {
    saveAutoTemplateRules(row.auto_template_rules);
    result.autoTemplateRules = row.auto_template_rules;
  }

  if (row.print_queue && typeof row.print_queue === 'object') {
    savePrintQueueToStorage(row.print_queue);
    result.printQueue = row.print_queue;
  }

  if (options.includeProducts !== false) {
    const chunkRes = await fetch(
      `${config.supabaseUrl}/rest/v1/pricetag_product_chunks?workspace_id=eq.${encodeURIComponent(config.workspaceId)}&select=chunk_index,items&order=chunk_index.asc`,
      { headers: buildHeaders(config) }
    );
    if (!chunkRes.ok) {
      throw new Error(await parseSupabaseError(chunkRes));
    }
    const chunks = (await chunkRes.json()) as Array<{ chunk_index: number; items: ProductItem[] }>;
    if (chunks.length > 0) {
      const merged: ProductItem[] = [];
      for (const ch of chunks) {
        if (Array.isArray(ch.items)) {
          merged.push(...ch.items);
          onProgress?.(merged.length);
        }
      }
      const unique = ensureUniqueProductIds(merged).items;
      saveProductsToStorage(unique);
      result.products = unique;
    }
  }

  saveCloudConfig({ ...config, lastSyncedAt: new Date().toISOString() });
  return result;
}

export function buildCloudInviteUrl(config: CloudSyncConfig): string {
  assertValidCloudConfig(config);
  const payload = JSON.stringify({
    u: config.supabaseUrl.trim().replace(/\/+$/, ''),
    k: config.supabaseAnonKey.trim(),
    w: config.workspaceId.trim(),
  });
  const encoded = btoa(unescape(encodeURIComponent(payload)));
  return `${window.location.origin}${window.location.pathname}#sync=${encoded}`;
}

export function parseCloudInviteFromLocation(): CloudSyncConfig | null {
  try {
    const hash = window.location.hash || '';
    const match = hash.match(/sync=([^&]+)/);
    if (!match) return null;
    const raw = decodeURIComponent(escape(atob(match[1])));
    const parsed = JSON.parse(raw) as { u?: string; k?: string; w?: string };
    if (!parsed.u || !parsed.k || !parsed.w) return null;
    const next: CloudSyncConfig = {
      enabled: true,
      supabaseUrl: parsed.u.trim().replace(/\/+$/, ''),
      supabaseAnonKey: parsed.k.trim(),
      workspaceId: parsed.w.trim(),
      autoSync: true,
    };
    saveCloudConfig(next);
    // Remove sensitive key fragment from address bar
    window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
    return next;
  } catch {
    return null;
  }
}
