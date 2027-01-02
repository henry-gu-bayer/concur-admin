import { entityRequestHeaders } from '../entities/entityStore';
import type { ConfigExportOptions, ConfigExportSummary, ConfigExportView, ConfigGroupChoice, ConfigListItemsPage, ItemDownloadMode } from '../configurationExportTypes';
const BASE = '/api/local/configuration-exports';
async function request<T>(entityId: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${BASE}${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { ...entityRequestHeaders(entityId), ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), cache: 'no-store' });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error ?? `Configuration export failed: HTTP ${response.status}`);
  return json as T;
}
export const getExportGroups = (entityId: string, refresh = false) => request<{groups: ConfigGroupChoice[]; retrievedAt?: string}>(entityId, refresh ? '/groups/refresh' : '/groups', refresh ? {} : undefined);
export const getExportRuns = (entityId: string) => request<{runs: ConfigExportSummary[]}>(entityId, '/runs');
export const getExportRun = (entityId: string, id: string) => request<ConfigExportView>(entityId, `/runs/${encodeURIComponent(id)}`);
export const startExportRun = (entityId: string, options: ConfigExportOptions) => request<ConfigExportView>(entityId, '/runs', options);
export const changeExportRun = (entityId: string, id: string, action: 'pause' | 'cancel' | 'resume' | 'retry' | 'skip-items', options: Partial<ConfigExportOptions> = {}) => request<ConfigExportView>(entityId, `/runs/${encodeURIComponent(id)}/${action}`, options);
/** Remove a run and everything it persisted. Refused while it is still running. */
export const deleteExportRun = (entityId: string, id: string) => request<{ deleted: string }>(entityId, `/runs/${encodeURIComponent(id)}/delete`, {});
export const retrieveExportItems = (entityId: string, id: string, listId: string, mode: ItemDownloadMode, maxRequests: number) =>
  request<ConfigExportView>(entityId, `/runs/${encodeURIComponent(id)}/retrieve-items`, { listId, mode, maxRequests });
export const getExportListItems = (entityId: string, id: string, listId: string, offset: number) => request<ConfigListItemsPage>(entityId, `/runs/${encodeURIComponent(id)}/items?${new URLSearchParams({ listId, offset: String(offset) })}`);
export async function downloadConfiguration(entityId: string, run: ConfigExportView, listItems: boolean, sourceReferences: boolean): Promise<Blob> {
  const response = await fetch(`${BASE}/runs/${encodeURIComponent(run.id)}/export?${new URLSearchParams({ revision: String(run.revision), listItems: listItems ? 'all' : 'definitions', sourceReferences: String(sourceReferences) })}`, { headers: entityRequestHeaders(entityId), cache: 'no-store' });
  if (!response.ok) { const data = await response.json().catch(() => ({})); throw new Error(data.error ?? `Export failed: HTTP ${response.status}`); }
  return response.blob();
}
