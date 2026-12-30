import { defineConfig, loadEnv, Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { handleApiRequest, handleTokenRequest } from './server/concurAuth';
import { getLocalOperatorInfo } from './server/localOperator';
import { logAppStartup } from './server/logger';
import { handleGetLists, handleRefreshLists } from './server/concurLists';
import {
  handleGetExpenseGroups,
  handleGetUserExpenseGroups,
  handleRefreshExpenseGroups,
} from './server/concurExpenseGroups';
import { handleGetUserExpenseConfig } from './server/concurExpenseConfig';
import {
  handleBulkListItems,
  handleGetChildren,
  handleGetItemsIndex,
  handleGetListItems,
  handleRefreshListItems,
  handleSearchSavedListItems,
} from './server/concurListItems';
import { handleGetListsV3, handleRefreshListsV3 } from './server/concurListsV3';
import {
  handleBulkListItemsV3,
  handleGetItemsV3Index,
  handleGetListItemsV3,
  handleRefreshListItemsV3,
} from './server/concurListItemsV3';
import { handleGetApiLogEntries, handleListApiLogs, parseApiLogSource } from './server/apiLogs';
import { handleGetForms, handleRefreshForms } from './server/concurForms';
import { handleGetLocalityCountries, handleRefreshLocalityCountries } from './server/concurLocalities';
import {
  handleGetCountryLocationsProgress,
  handleRefreshCountryLocations,
  handleSearchCountryLocations,
  handleWriteCountryLocationsLocCodes,
} from './server/concurLocations';
import {
  handleExportActiveUsers,
  handleGetActiveUsers,
  handleGetActiveUsersBrowseProgress,
  handleGetActiveUsersProgress,
  handleGetActiveUsersSummary,
  handleQueryActiveUsers,
  handleRefreshActiveUsers,
  handleResolveActiveUsers,
  handleRestartActiveUsers,
  handleResumeActiveUsersBrowseIndex,
  handleResumeActiveUsers,
} from './server/concurUsers';
import { handleRefreshUserProfile } from './server/concurUserProfileRefresh';
import {
  handleExportSpendProfiles,
  handleGetSpendProfileDetail,
  handleGetSpendProfilesBrowseProgress,
  handleGetSpendProfilesProgress,
  handleGetSpendProfilesSummary,
  handleQuerySpendProfiles,
  handleRefreshSpendProfiles,
  handleRestartSpendProfiles,
  handleResumeSpendProfilesBrowseIndex,
  handleResumeSpendProfiles,
} from './server/concurSpendProfiles';
import {
  handleExportTravelProfiles,
  handleGetTravelProfileDetail,
  handleGetTravelProfilesProgress,
  handleGetTravelProfilesSummary,
  handleQueryTravelProfiles,
  handleRefreshTravelProfiles,
} from './server/concurTravelProfiles';
import { handleSaeCheck } from './server/saeCheck';
import { handleConfigurationExport } from './server/concurConfigurationExport';
import { handleGetSettings, handleSaveSettings } from './server/settings';
import {
  handleCancelReportBatch,
  handleDeleteAllReportResults,
  handleDeleteReportBatch,
  handleDeleteSelectedReportResults,
  handleListAllReportRows,
  handleGetReportBatch,
  handleGetReportBatchFile,
  handleGetReportBatchResult,
  handleListReportBatches,
  handleResumeReportBatch,
  handleStartReportBatch,
} from './server/concurReportBatch';
import {
  handleAiStatus,
  handleAnalyzeUploadedReceipt,
  handleCancelReceiptExtraction,
  handleCheckReceipt,
  handleGetReceiptExtraction,
  handleGetReceiptPage,
  handleStartReceiptExtraction,
} from './server/concurAi';
import { createEntityRegistry } from './server/entities';
import { enforceRequestPolicy, localRoutePolicy } from './server/httpSafety';

function decodeRouteSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/**
 * Local Concur auth/API backend, served as Vite dev middleware.
 *
 * The OAuth exchange runs server-side (Node) so CLIENT_SECRET and REFRESH_TOKEN
 * stay out of the browser bundle. The SPA calls same-origin endpoints:
 *   GET  /auth/token        → { access_token, expires_at }
 *   ANY  /api/concur/*      → proxied to Concur with a server-side Bearer token
 */
function concurBackendPlugin(env: Record<string, string>): Plugin {
  // Make .env keys available to the Node handlers via process.env.
  const serverEnvironmentKeys = new Set([
    'CLIENT_ID', 'CLIENT_SECRET', 'BASE_URL', 'REFRESH_TOKEN',
    'LOG_LEVEL', 'LOG_DIR', 'DATA_DIR',
    'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY',
    'http_proxy', 'https_proxy', 'no_proxy',
    // myGenAssist (MGA) — server-only like the Concur credentials: the access
    // token must never reach the browser bundle (no VITE_ prefix).
    'MGA_BASE_URL', 'MGA_ACCESS_TOKEN', 'MGA_DEFAULT_MODEL', 'MGA_IMAGE_MODEL', 'MGA_RECEIPT_PAGES',
  ]);
  for (const [key, value] of Object.entries(env)) {
    if ((key.startsWith('CONCUR_') || serverEnvironmentKeys.has(key)) && value && !process.env[key]) {
      process.env[key] = value;
    }
  }

  return {
    name: 'concur-backend',
    configureServer(server) {
      // Once per Vite dev-server process: record who is running Node + host OS.
      logAppStartup(getLocalOperatorInfo());
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? '';
        const backendRequest = url.startsWith('/auth/') || url.startsWith('/api/local/') || url.startsWith('/api/concur');
        if (!backendRequest) {
          next();
          return;
        }
        const policy = localRoutePolicy(url);
        if (policy && !enforceRequestPolicy(req, res, policy)) return;
        const selected = req.headers['x-concur-entity'];
        const entityHeader = Array.isArray(selected) ? selected[0] : selected;
        let entityId: string;
        try {
          entityId = createEntityRegistry().require(entityHeader).id;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          res.writeHead(/Unknown Concur entity/.test(message) ? 404 : 500, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ error: message }));
          return;
        }
        // Order matters: match the most specific list-items routes first.
        const itemsV3Match = url.match(/^\/api\/local\/v3\/list-items\/([^/?]+)(\/refresh)?(\?.*)?$/);
        const itemsMatch = url.match(/^\/api\/local\/list-items\/([^/?]+)(\/refresh|\/children)?(\?.*)?$/);
        const userGroupMatch = url.match(/^\/api\/local\/expense-groups\/user\/([^/?]+)(\?.*)?$/);
        const apiLogMatch = url.match(/^\/api\/local\/api-logs\/([^/?]+)(?:\?.*)?$/);
        const spendProfileDetailMatch = url.match(/^\/api\/local\/spend-profiles\/detail\/([^/?]+)(?:\?.*)?$/);
        const travelProfileDetailMatch = url.match(/^\/api\/local\/travel-profiles\/detail\/([^/?]+)(?:\?.*)?$/);
        const userProfileRefreshMatch = url.match(/^\/api\/local\/users\/([^/?]+)\/profile-refresh(?:\?.*)?$/);
        const reportBatchRunMatch = url.match(/^\/api\/local\/report-batch\/runs\/([^/?]+)(?:\/(cancel|resume|delete)|\/reports\/([^/?]+))?(?:\?.*)?$/);
        const receiptPageMatch = url.match(/^\/api\/local\/ai\/receipt-pages\/([^/?]+)\/([^/?]+)\/(\d+)(?:\?.*)?$/);
        const receiptJobMatch = url.match(/^\/api\/local\/ai\/receipt-extract\/([^/?]+)(?:\/(cancel))?(?:\?.*)?$/);
        const reportBatchFileMatch = url.match(/^\/api\/local\/report-batch\/reports\/([^/?]+)\/files\/([^/?]+)(?:\?.*)?$/);
        const decodedItemId = itemsMatch ? decodeRouteSegment(itemsMatch[1]) : null;
        const decodedItemV3Id = itemsV3Match ? decodeRouteSegment(itemsV3Match[1]) : null;
        const decodedUserLogin = userGroupMatch ? decodeRouteSegment(userGroupMatch[1]) : null;
        const decodedLogName = apiLogMatch ? decodeRouteSegment(apiLogMatch[1]) : null;
        const decodedSpendProfileId = spendProfileDetailMatch ? decodeRouteSegment(spendProfileDetailMatch[1]) : null;
        const decodedTravelProfileId = travelProfileDetailMatch ? decodeRouteSegment(travelProfileDetailMatch[1]) : null;
        const decodedUserProfileRefreshId = userProfileRefreshMatch ? decodeRouteSegment(userProfileRefreshMatch[1]) : null;
        const decodedReceiptReportId = receiptPageMatch ? decodeRouteSegment(receiptPageMatch[1]) : null;
        const decodedReceiptExpenseId = receiptPageMatch ? decodeRouteSegment(receiptPageMatch[2]) : null;
        const decodedReceiptJobReportId = receiptJobMatch ? decodeRouteSegment(receiptJobMatch[1]) : null;
        if ((receiptPageMatch && (decodedReceiptReportId === null || decodedReceiptExpenseId === null))
          || (receiptJobMatch && decodedReceiptJobReportId === null)) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ error: 'Invalid encoded path parameter' }));
          return;
        }
        const decodedBatchRunId = reportBatchRunMatch ? decodeRouteSegment(reportBatchRunMatch[1]) : null;
        const decodedBatchReportId = reportBatchRunMatch?.[3] ? decodeRouteSegment(reportBatchRunMatch[3]) : null;
        const decodedBatchFileReportId = reportBatchFileMatch ? decodeRouteSegment(reportBatchFileMatch[1]) : null;
        const decodedBatchFileName = reportBatchFileMatch ? decodeRouteSegment(reportBatchFileMatch[2]) : null;
        if ((reportBatchFileMatch && decodedBatchFileReportId === null) || (reportBatchFileMatch && decodedBatchFileName === null)) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ error: 'Invalid encoded path parameter' }));
          return;
        }
        if ((reportBatchRunMatch && decodedBatchRunId === null) || (reportBatchRunMatch?.[3] && decodedBatchReportId === null)) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ error: 'Invalid encoded path parameter' }));
          return;
        }
        if ((itemsMatch && decodedItemId === null) || (itemsV3Match && decodedItemV3Id === null) || (userGroupMatch && decodedUserLogin === null) || (apiLogMatch && decodedLogName === null) || (spendProfileDetailMatch && decodedSpendProfileId === null) || (travelProfileDetailMatch && decodedTravelProfileId === null) || (userProfileRefreshMatch && decodedUserProfileRefreshId === null)) {
          res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ error: 'Invalid encoded path parameter' }));
          return;
        }
        if (url.startsWith('/api/local/configuration-exports/')) {
          void handleConfigurationExport(req, res, entityId);
        } else if (url.split('?')[0] === '/api/local/settings') {
          if (req.method === 'POST') void handleSaveSettings(req, res, entityId);
          else handleGetSettings(res, entityId);
        } else if (url.startsWith('/auth/token')) {
          void handleTokenRequest(req, res);
        } else if (url === '/api/local/entities') {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ entities: createEntityRegistry().list() }));
        } else if (apiLogMatch) {
          handleGetApiLogEntries(res, entityId, decodedLogName!, parseApiLogSource(new URL(url, 'http://local').searchParams.get('source')));
        } else if (url.split('?')[0] === '/api/local/api-logs') {
          handleListApiLogs(res, entityId, parseApiLogSource(new URL(url, 'http://local').searchParams.get('source')));
        } else if (url.startsWith('/api/local/expense-groups/refresh')) {
          void handleRefreshExpenseGroups(res, entityId);
        } else if (userGroupMatch) {
          void handleGetUserExpenseGroups(res, entityId, decodedUserLogin!, userGroupMatch[2] ?? '');
        } else if (url.startsWith('/api/local/expense-groups')) {
          void handleGetExpenseGroups(res, entityId);
        } else if (url.match(/^\/api\/local\/expense-config\/user\/([^/?]+)(\?.*)?$/)) {
          const match = url.match(/^\/api\/local\/expense-config\/user\/([^/?]+)(\?.*)?$/);
          const decodedLogin = match ? decodeRouteSegment(match[1]) : null;
          if (!decodedLogin) {
            res.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ error: 'Invalid encoded path parameter' }));
            return;
          }
          void handleGetUserExpenseConfig(res, entityId, decodedLogin, match![2] ?? '');
        } else if (url.startsWith('/api/local/v3/list-items/bulk')) {
          const chunks: Buffer[] = [];
          req.on('data', (c: Buffer) => chunks.push(c));
          req.on('end', () => {
            let body: { listIds?: string[]; listNames?: Record<string, string>; force?: boolean } = {};
            try {
              body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
            } catch {
              /* keep default */
            }
            handleBulkListItemsV3(res, entityId, body);
          });
        } else if (url.startsWith('/api/local/v3/list-items-index')) {
          handleGetItemsV3Index(res, entityId);
        } else if (itemsV3Match && itemsV3Match[2] === '/refresh') {
          void handleRefreshListItemsV3(res, entityId, decodedItemV3Id!);
        } else if (itemsV3Match) {
          void handleGetListItemsV3(res, entityId, decodedItemV3Id!);
        } else if (url.startsWith('/api/local/v3/lists/refresh')) {
          void handleRefreshListsV3(res, entityId);
        } else if (url.startsWith('/api/local/v3/lists')) {
          void handleGetListsV3(res, entityId);
        } else if (url.startsWith('/api/local/list-items/bulk')) {
          const chunks: Buffer[] = [];
          req.on('data', (c: Buffer) => chunks.push(c));
          req.on('end', () => {
            let body: { listIds?: string[]; listNames?: Record<string, string>; maxItems?: number } = {};
            try {
              body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
            } catch {
              /* keep default */
            }
            handleBulkListItems(res, entityId, body);
          });
        } else if (url.startsWith('/api/local/list-items/search')) {
          handleSearchSavedListItems(res, entityId, url.split('?')[1] ?? '');
        } else if (url.startsWith('/api/local/list-items-index')) {
          handleGetItemsIndex(res, entityId);
        } else if (itemsMatch && itemsMatch[2] === '/children') {
          void handleGetChildren(res, entityId, decodedItemId!, itemsMatch[3] ?? '');
        } else if (itemsMatch && itemsMatch[2] === '/refresh') {
          void handleRefreshListItems(res, entityId, decodedItemId!);
        } else if (itemsMatch) {
          void handleGetListItems(res, entityId, decodedItemId!);
        } else if (url.startsWith('/api/local/lists/refresh')) {
          void handleRefreshLists(res, entityId);
        } else if (url.startsWith('/api/local/lists')) {
          void handleGetLists(res, entityId);
        } else if (url.startsWith('/api/local/forms/refresh')) {
          void handleRefreshForms(res, entityId);
        } else if (url.startsWith('/api/local/forms')) {
          handleGetForms(res, entityId);
        } else if (url.startsWith('/api/local/localities/countries/refresh')) {
          void handleRefreshLocalityCountries(res, entityId);
        } else if (url.startsWith('/api/local/localities/countries')) {
          handleGetLocalityCountries(res, entityId);
        } else if (url.startsWith('/api/local/locations/progress')) {
          handleGetCountryLocationsProgress(res, entityId, url);
        } else if (url.startsWith('/api/local/locations/loc-codes')) {
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) => chunks.push(chunk));
          req.on('end', () => {
            let body: unknown = {};
            try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { /* handler applies safe defaults */ }
            handleWriteCountryLocationsLocCodes(res, entityId, body);
          });
        } else if (url.startsWith('/api/local/locations/refresh')) {
          void handleRefreshCountryLocations(res, entityId, url);
        } else if (url.startsWith('/api/local/locations')) {
          void handleSearchCountryLocations(res, entityId, url);
        } else if (spendProfileDetailMatch) {
          handleGetSpendProfileDetail(res, entityId, decodedSpendProfileId!, new URL(url, 'http://localhost').searchParams.get('source') === 'complete' ? 'complete' : 'latest');
        } else if (travelProfileDetailMatch) {
          handleGetTravelProfileDetail(res, entityId, decodedTravelProfileId!);
        } else if (url.startsWith('/api/local/travel-profiles/progress')) {
          handleGetTravelProfilesProgress(res, entityId);
        } else if (url.startsWith('/api/local/travel-profiles/summary')) {
          handleGetTravelProfilesSummary(res, entityId);
        } else if (url.startsWith('/api/local/travel-profiles/refresh') || url.startsWith('/api/local/travel-profiles/resume') || url.startsWith('/api/local/travel-profiles/restart')) {
          handleRefreshTravelProfiles(res, entityId);
        } else if (url.startsWith('/api/local/travel-profiles/query') || url.startsWith('/api/local/travel-profiles/export')) {
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) => chunks.push(chunk));
          req.on('end', () => {
            let body: unknown = {};
            try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { /* handlers apply safe defaults */ }
            if (url.startsWith('/api/local/travel-profiles/query')) void handleQueryTravelProfiles(res, entityId, body);
            else handleExportTravelProfiles(res, entityId, body);
          });
        } else if (url.startsWith('/api/local/spend-profiles/browse-progress')) {
          handleGetSpendProfilesBrowseProgress(res, entityId);
        } else if (url.startsWith('/api/local/spend-profiles/browse-index/resume')) {
          handleResumeSpendProfilesBrowseIndex(res, entityId);
        } else if (url.startsWith('/api/local/spend-profiles/progress')) {
          handleGetSpendProfilesProgress(res, entityId);
        } else if (url.startsWith('/api/local/spend-profiles/summary')) {
          handleGetSpendProfilesSummary(res, entityId);
        } else if (url.startsWith('/api/local/spend-profiles/resume')) {
          handleResumeSpendProfiles(res, entityId);
        } else if (url.startsWith('/api/local/spend-profiles/restart')) {
          handleRestartSpendProfiles(res, entityId);
        } else if (url.startsWith('/api/local/spend-profiles/refresh')) {
          handleRefreshSpendProfiles(res, entityId);
        } else if (url.startsWith('/api/local/spend-profiles/query') || url.startsWith('/api/local/spend-profiles/export')) {
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) => chunks.push(chunk));
          req.on('end', () => {
            let body: unknown = {};
            try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { /* handlers apply safe defaults */ }
            if (url.startsWith('/api/local/spend-profiles/query')) handleQuerySpendProfiles(res, entityId, body);
            else void handleExportSpendProfiles(res, entityId, body);
          });
        } else if (userProfileRefreshMatch) {
          void handleRefreshUserProfile(res, entityId, decodedUserProfileRefreshId!);
        } else if (url.startsWith('/api/local/users/browse-progress')) {
          handleGetActiveUsersBrowseProgress(res, entityId);
        } else if (url.startsWith('/api/local/users/resolve')) {
          handleResolveActiveUsers(res, entityId, url);
        } else if (url.startsWith('/api/local/users/browse-index/resume')) {
          handleResumeActiveUsersBrowseIndex(res, entityId);
        } else if (url.startsWith('/api/local/users/progress')) {
          handleGetActiveUsersProgress(res, entityId);
        } else if (url.startsWith('/api/local/users/summary')) {
          handleGetActiveUsersSummary(res, entityId);
        } else if (url.startsWith('/api/local/users/query') || url.startsWith('/api/local/users/export')) {
          if (req.method === 'POST') {
            const chunks: Buffer[] = [];
            req.on('data', (chunk: Buffer) => chunks.push(chunk));
            req.on('end', () => {
              let body: unknown = {};
              try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { /* handlers apply safe defaults */ }
              if (url.startsWith('/api/local/users/query')) handleQueryActiveUsers(res, entityId, body);
              else void handleExportActiveUsers(res, entityId, body);
            });
          } else if (url.startsWith('/api/local/users/query')) handleQueryActiveUsers(res, entityId, url);
          else void handleExportActiveUsers(res, entityId, url);
        } else if (url.startsWith('/api/local/users/resume')) {
          handleResumeActiveUsers(res, entityId);
        } else if (url.startsWith('/api/local/users/restart')) {
          handleRestartActiveUsers(res, entityId);
        } else if (url.startsWith('/api/local/users/refresh')) {
          handleRefreshActiveUsers(res, entityId);
        } else if (url.startsWith('/api/local/users')) {
          handleGetActiveUsers(res, entityId);
        } else if (url.split('?')[0] === '/api/local/report-batch/start') {
          handleStartReportBatch(req, res, entityId);
        } else if (url.split('?')[0] === '/api/local/ai/status') {
          handleAiStatus(res);
        } else if (url.split('?')[0] === '/api/local/ai/receipt-check') {
          void handleCheckReceipt(req, res, entityId);
        } else if (url.split('?')[0] === '/api/local/ai/receipt-analyze') {
          void handleAnalyzeUploadedReceipt(req, res);
        } else if (url.split('?')[0] === '/api/local/ai/receipt-extract') {
          void handleStartReceiptExtraction(req, res, entityId);
        } else if (receiptPageMatch) {
          handleGetReceiptPage(res, entityId, decodedReceiptReportId!, decodedReceiptExpenseId!, Number(receiptPageMatch[3]));
        } else if (receiptJobMatch) {
          if (receiptJobMatch[2] === 'cancel') handleCancelReceiptExtraction(res, entityId, decodedReceiptJobReportId!);
          else handleGetReceiptExtraction(res, entityId, decodedReceiptJobReportId!);
        } else if (url.split('?')[0] === '/api/local/report-batch/reports') {
          handleListAllReportRows(res, entityId);
        } else if (url.split('?')[0] === '/api/local/report-batch/reports/delete-all') {
          handleDeleteAllReportResults(res, entityId);
        } else if (url.split('?')[0] === '/api/local/report-batch/reports/delete') {
          handleDeleteSelectedReportResults(req, res, entityId);
        } else if (url.split('?')[0] === '/api/local/report-batch/runs') {
          handleListReportBatches(res, entityId);
        } else if (reportBatchFileMatch) {
          handleGetReportBatchFile(res, entityId, decodedBatchFileReportId!, decodedBatchFileName!);
        } else if (reportBatchRunMatch) {
          const action = reportBatchRunMatch[2];
          if (action === 'cancel') handleCancelReportBatch(res, entityId, decodedBatchRunId!);
          else if (action === 'resume') handleResumeReportBatch(res, entityId, decodedBatchRunId!);
          else if (action === 'delete') handleDeleteReportBatch(res, entityId, decodedBatchRunId!);
          else if (reportBatchRunMatch[3]) handleGetReportBatchResult(res, entityId, decodedBatchRunId!, decodedBatchReportId!);
          else handleGetReportBatch(res, entityId, decodedBatchRunId!);
        } else if (url === '/api/local/sae/check') {
          const chunks: Buffer[] = [];
          req.on('data', (chunk: Buffer) => chunks.push(chunk));
          req.on('end', () => {
            let body: unknown = {};
            try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { /* handler falls back to the default folder */ }
            void handleSaeCheck(res, body);
          });
        } else if (url.startsWith('/api/concur')) {
          const chunks: Buffer[] = [];
          req.on('data', (c: Buffer) => chunks.push(c));
          req.on('end', () => void handleApiRequest(req, res, Buffer.concat(chunks)));
        } else {
          next();
        }
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const port = Number(env.PORT?.trim() || '5173');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  return {
    plugins: [react(), concurBackendPlugin(env)],
    // Snapshots and logs live under the project root by default, so the dev
    // watcher would otherwise hold handles on directories the backend rewrites
    // constantly. On Windows those handles break the snapshot commit outright,
    // and everywhere they churn the watcher on every appended log line.
    server: {
      port,
      strictPort: true,
      watch: { ignored: [`**/${env.DATA_DIR || 'data'}/**`, `**/${env.LOG_DIR || 'logs'}/**`] },
    },
    preview: { port, strictPort: true },
  };
});
