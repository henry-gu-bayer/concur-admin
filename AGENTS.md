# AGENTS.md — Concur Config Browser (`concur-admin`)

Guidance for AI coding agents working in this repository. Assumes no prior knowledge of the project.

## Project overview

A local, read-focused admin browser for SAP Concur configuration. A Concur functional administrator
picks a configuration category (Lists, Forms & Fields, Expense Groups, Locations, Localities,
Expense Reports, Users) in a sidebar, searches/browses the objects, and inspects how they are
configured — without navigating Concur's native admin UI.

The app supports **multiple Concur entities** (e.g. `us-uat`, `us-production`, `eu-uat`,
`eu-production`), each with its own credentials, local data snapshot directory, and log directory.

Key docs:

- `docs/design-system.md` — governs UI reuse; extend the existing framework instead of inventing parallel patterns.
- `docs/journey-map.md` — the primary user journey the UI is optimized for.
- `docs/superpowers/` — historical design specs and implementation plans (git-ignored working notes).

## Tech stack

- **Frontend:** React 18 + TypeScript (strict), Vite 6, Tailwind CSS 3 (design tokens via CSS
  variables / `hsl(var(--…))`, shadcn-style). No router, no state library — view switching is
  local React state in `App.tsx`; shared stores use `useSyncExternalStore`.
- **Backend:** Node handlers in `server/`, mounted as **Vite dev-server middleware** (see
  `concurBackendPlugin` in `vite.config.ts`). Uses `undici` for upstream HTTP.
- **Testing:** Vitest + jsdom + Testing Library (`@testing-library/react`, `jest-dom`, `user-event`).
- **No production build deployment story:** the backend logic is designed to be re-hosted
  (Express/Fastify/serverless) for production — see the header comment in `server/concurAuth.ts`.

## Commands

```bash
npm install            # install dependencies
npm run dev            # Vite dev server on PORT (default 5173), with the Concur backend middleware
npm test               # vitest run — full suite (83 files, ~774 tests); on Windows run it from an uppercase C: cwd
npm run build          # tsc -b (type-check src/) + vite build → dist/, then the standalone viewer
npm run build:viewer   # only regenerate viewer.html from viewer/
npm run preview        # serve dist/ on PORT (default 5173; preview has NO backend middleware)
node scripts/generate-geo-data.mjs   # regenerate src/data/countries.json + subdivisions.json
```

`viewer.html` is a committed build artifact: a single self-contained page that reads an exported
configuration package offline, for handing to someone who does not have this app. Its source lives
in `viewer/` (plain DOM, no React — every kilobyte of runtime is paid at open) and it imports the
field-layout rules from `src/shared/fieldLayout.ts`, so it cannot disagree with the app about which
fields a form shows. Rebuild it with `npm run build:viewer` after changing those rules.

### Starting the dev server (TLS for MGA)

`npm run dev` is enough for Concur. MGA (`chat.int.alicn.bayer.cn`) presents a certificate
signed by the corporate proxy's interception CA, which Node does not trust by default, so
every MGA request fails with `UNABLE_TO_VERIFY_LEAF_SIGNATURE`. The CA must be trusted
**before Node starts** — setting it from `.env` or `vite.config.ts` is too late, because
`NODE_EXTRA_CA_CERTS` is read during startup.

1. Export the CA once to `mga-ca.pem` in the project root (git-ignored). The signer is the
   proxy CA, not a Bayer internal root:

   ```powershell
   $c = Get-ChildItem Cert:\LocalMachine\CA, Cert:\LocalMachine\Root |
        Where-Object { $_.Subject -like 'CN=BAYER PROXY,*' } | Select-Object -First 1
   $out = @('-----BEGIN CERTIFICATE-----')
   $b = [Convert]::ToBase64String($c.RawData)
   for ($i = 0; $i -lt $b.Length; $i += 64) { $out += $b.Substring($i, [Math]::Min(64, $b.Length - $i)) }
   $out += '-----END CERTIFICATE-----'
   $out -join "`n" | Set-Content -Encoding ascii 'mga-ca.pem'
   ```

   A file that is only a few hundred bytes with no base64 body is broken; check with
   `openssl x509 -in mga-ca.pem -noout -subject` → `CN=BAYER PROXY`.

2. Start the server from the project root, so the relative path resolves:

   ```bash
   NODE_EXTRA_CA_CERTS=mga-ca.pem npm run dev
   ```

   PowerShell: `$env:NODE_EXTRA_CA_CERTS='mga-ca.pem'; npm run dev`.
   Without `mga-ca.pem`, plain `npm run dev` still works — only MGA calls fail.

Never use `NODE_TLS_REJECT_UNAUTHORIZED=0` as a shortcut: it disables certificate checks for
every outbound request, including the ones carrying Concur credentials and the MGA token.
The proxy CA expires (2027-02-24 when this was written); re-export it if TLS starts failing.

`npm run lint` exists in `package.json` but eslint is **not** a dependency and there is no eslint
config in the repo — the script is currently non-functional. Do not rely on it.

## Configuration (.env)

Copy `.env.example` to `.env` (git-ignored). Everything is server-side only — **never** prefix
Concur credentials with `VITE_` (that would leak them into the browser bundle).

- `CONCUR_ENTITIES` — comma-separated entity IDs (lowercase letters, digits, hyphens), e.g. `us-uat,us-production`.
- Per entity `CONCUR_<ID>_…` (ID uppercased, non-alphanumerics → `_`): `LABEL`, `BASE_URL`,
  `CLIENT_ID`, `CLIENT_SECRET`, `REFRESH_TOKEN`. An entity missing any of these is reported as
  "not configured" but doesn't block other entities.
- `DATA_DIR` (default `data`), `LOG_DIR` (default `logs`), `LOG_LEVEL` (`debug|info|warn|error|silent`).
- `MGA_BASE_URL`, `MGA_ACCESS_TOKEN`, `MGA_DEFAULT_MODEL`, `MGA_IMAGE_MODEL`,
  `MGA_RECEIPT_PAGES` (1–20, default 20) — myGenAssist. All are
  are server-only (same rule as the Concur credentials); a missing base URL or token reports AI as
  "not configured" without blocking anything else. `MGA_BASE_URL` includes `/api/v2`.
  TLS needs the proxy CA — see "Starting the dev server (TLS for MGA)".
- `PORT` (default `5173`) — local dev and preview port, an integer from 1 to 65535. Restart the server after changing it. Startup fails if the port is occupied instead of switching to another port.
- `CONCUR_NETWORK_MODE` — `direct` (default) or `proxy`, applied globally to OAuth and every
  Concur API request. In proxy mode, `CONCUR_PROXY_URL` takes precedence; otherwise the server
  reads standard `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` variables from `.env` or its process
  environment. Lowercase variants are also supported. `CONCUR_PROXY=env|<url>` remains a legacy
  fallback when `CONCUR_NETWORK_MODE` is unset.
- `CONCUR_NETWORK_FALLBACK` — `auto` (default) or `none`. `auto` falls back from `direct` to
  `proxy` when a proxy is configured, and **never** from `proxy` to `direct`: on a proxy-only
  network the corporate resolver refuses Concur hostnames, so the direct route can only fail and
  the fallback would bury the real proxy error under `ENOTFOUND`. Set `none` when only one route
  can work.
- `CONCUR_TRANSPORT_RETRIES` — extra attempts (default `4`, max `10`) for a transport failure on
  the *same* route. Only transient failures retry (rejected CONNECT tunnel, reset socket, connect
  timeout); DNS failures do not, because NXDOMAIN is deterministic. The first retry discards the
  pooled dispatcher, since a tunnel the proxy rejected keeps failing on the reused socket.
- Legacy fallback: if `CONCUR_ENTITIES` is unset, a single `us-uat` entity is built from
  unprefixed `CLIENT_ID`/`CLIENT_SECRET`/`BASE_URL`/`REFRESH_TOKEN`.

## Architecture

Two halves, both TypeScript, connected through same-origin HTTP:

### Backend — `server/` (Node, inside the Vite dev server)

Routing lives in `vite.config.ts` (`concurBackendPlugin`), which also copies `CONCUR_*` and
credential env vars into `process.env`. Every request may carry an `X-Concur-Entity` header to
select the entity (default: first configured). Endpoints:

- `GET /auth/token` — returns `{ access_token, expires_at }` for the SPA.
- `ANY /api/concur/*` — generic authenticated proxy to Concur (attaches server-side Bearer token; retries once on 401).
- `GET/POST /api/local/…` — cached-data repositories: `lists`, `list-items`, `expense-groups`,
  `forms`, `localities/countries`, `locations`, `api-logs`, plus `…/refresh` variants that re-fetch
  from Concur. These persist JSON snapshots under `data/<entityId>/` so the UI browses local data
  and only hits Concur on explicit refresh.
- `GET/POST /api/local/settings` — the operator's retrieval parameters (`lookbackDays`,
  `maxReports`, `maxRequests`, `candidateCountry`, `scanReports`, `listItems`), stored at
  `data/<entityId>/settings.json` (`server/settings.ts`). GET reads, POST replaces; both are
  same-origin under `localRoutePolicy`. Values are normalised on read and write, so an
  out-of-range number falls back to the default rather than being stored. Configuration export
  reads these as a run's defaults; the Settings category edits them.
- `/api/local/ai/…` — AI features backed by myGenAssist (MGA), see `server/concurAi.ts`.
  `GET status` reports whether MGA is configured (never the token); `POST receipt-check`
  (`{ reportId, expenseId }`) compares a stored receipt image with its expense. Prompts are built
  server-side with login IDs, person names, and vendor names removed; prompt and completion text
  are never written to the API log. Every AI route is a same-origin POST (or GET for reads) under
  `localRoutePolicy`; the access token never reaches the browser.
  There is no report-level AI summary: the AI features are receipt checks and receipt extraction,
  both attached to individual expenses.
  `POST receipt-extract` (`{ reportId, expenseIds? }`) starts a background job that reads each
  stored receipt — a PDF, or a single image when the employee attached a phone photo — and asks
  the image model for supplier, tax ID, invoice number/type, date, amount, tax, line items,
  document type, and a match verdict. PDF pages are recovered by walking Image XObjects (Concur
  receipts embed one JPEG per page, so no PDF library is needed — `server/receiptPdf.ts`);
  `server/receiptImage.ts` identifies a file by its magic bytes and accepts JPEG, PNG, GIF, WEBP
  and BMP (BMP is decoded to PNG), refusing TIFF/HEIC with an explanation instead of sending bytes
  the model cannot read. Results and the page images are stored in the report folder
  (`receipt-extractions.json`, `receipt-pages/`); `GET receipt-extract/{reportId}` polls status,
  `…/cancel` stops, `GET receipt-pages/{reportId}/{expenseId}/{page}` serves the image the model
  read. One page per receipt, ~30–75 s each, so it runs as a job rather than a request.
  `MGA_RECEIPT_PAGES` caps how many pages are sent (1–20, default 20 — the whole receipt); they go in one
  request so the model can merge a multi-page invoice. `POST receipt-analyze` (`{ receiptBase64, context }`) analyses a
  receipt the browser already downloaded (Expense Reports), sharing the same prompt and
  normalisation via `extractReceiptDocument`; nothing is stored for that path.
- `POST /api/local/sae/check` — validates a local SAE extract file, or every `.txt` in a folder
  (default `data/integrations/sae/`), against `docs/EXP_SPEC_SAE_V3.md` (`server/saeValidator.ts`,
  layout in `server/saeLayout.ts`). V2 extracts are auto-detected and checked on columns 1–256.
  Findings echo values, so card/bank/contact columns are masked; never return raw rows.
- `/api/local/report-batch/…` — Report Batch retrieval (`server/concurReportBatch.ts`).
  `POST start` (`{ reportIds }`, max 500) launches a background run, one per entity; `GET reports`
  returns every exported report across all runs (one row per Report ID, newest run wins); `GET runs`,
  `GET runs/{runId}`, `GET runs/{runId}/reports/{reportId}` read persisted runs; `POST
  runs/{runId}/cancel|resume|delete`. Per report: Report v2 owner resolve → Reports v3 header →
  Identity UUID → Reports v4 header + report exceptions/comments → Expenses v4 → per-expense
  exceptions, comments, attendees, and the receipt image (saved in the report folder as
  `<expenseId><extension>`, never inside the JSON). Each report is persisted once as its own folder,
  `data/<entityId>/reports/<reportFolder>/result.json` (retrieving the ID again overwrites it);
  batch state is `reports/batches/<runId>/run.json`. `POST reports/delete-all` removes every
  exported report folder; `POST reports/delete` (`{ reportIds }`) removes just those folders and
  marks their rows not retrieved in every run. Deleting a batch run is not offered, and the UI
  offers no way to remove runs themselves. The client polls instead of streaming.

Key modules:

- `server/entities.ts` — entity registry from env (`createEntityRegistry`).
- `server/concurAuth.ts` — OAuth refresh-token exchange + per-entity token cache (refreshes 5 min
  before expiry) + the `/api/concur/*` proxy.
- `server/upstreamFetch.ts` — the shared outbound transport for OAuth and every direct server-side
  Concur API call; enforces the configured direct/proxy mode.
- `server/logger.ts` — writes every upstream call as JSONL to `logs/<entityId>/api.log`, rolling at
  10 MB (keeps 6 files). **Masks sensitive values** (tokens, secrets, Authorization headers, JWTs)
  before writing.
- `server/concur{Lists,ListItems,ExpenseGroups,Forms,Localities,Locations}.ts` — per-domain
  fetch/paginate/persist/serve handlers.
- `server/receipt{Pdf,Image,Extract}.ts` — receipt file → page images (zero dependency): PDF page
  extraction (`receiptPdf.ts`), format sniffing plus BMP→PNG decoding for photo/screenshot receipts
  (`receiptImage.ts`), and the background receipt-extraction job (progress, cancel, persisted
  results).
- `server/mga{Config,Client}.ts` — MGA configuration (`MGA_*` in .env) and the OpenAI-compatible
  chat client (`x-baychatgpt-accesstoken`, `POST {base}/chat/completions`, `server/mgaClient.ts`).
- `server/reportBatch{Concur,Store,Pipeline}.ts` — Report Batch call layer (path builders mirror
  `src/api/reportsApi.ts`; keep them identical), run store (hashed result file names, validated run
  IDs), and the per-report step sequence.

### Frontend — `src/` (React SPA)

- Expense Reports shows AI receipt analysis per entry (`ReceiptAnalysisPanel`) from the blob it
  already downloads through Image v1 — no Report Batch export needed.
- Report Batch lays a selected report out like Expense Reports (`ReportBatchDetail`): a header
  band with the amount and status badges, one combined "Report header" section (v3 fields + v4
  additions + report exceptions + comments), then an expense **list + detail split**
  (`ExpenseWorkspace` / `ExpenseRow`, a `ResizableDetailLayout`). Selecting a row shows that
  expense's fields, attendees, exceptions, comments, receipt, and AI extraction in the pane beside
  it. "Extract all receipts with AI" sits in the expense-list header; each expense's detail has its
  own "Extract with AI" for one receipt.
- `src/registry/categories.tsx` — **the single extension point.** Adding a Concur configuration
  feature = appending one `CategoryDescriptor` here (navigation metadata plus its `render`
  function). The sidebar and main stage consume it without an `App.tsx` routing branch.
- `src/components/` — one view per category (`ListsView`, `FormsView`, `ExpenseConfigView`,
  `LocalitiesView`, `LocationsView`, `ReportsView`, `ReportBatchView`, `UsersView`, `ApiLogsView`,
  `SettingsView`) plus shared framework pieces (`CountryRegionPicker`, `ListItemsTree`, async
  states, virtual tables, …) and a small shadcn-style `ui/` kit (`Badge`, `Button`, `Input`,
  `Modal`, `Tabs`, `Resizable`). Icons are a vendored Phosphor subset in `ui/icons.tsx` (no icon
  package — the corporate proxy blocks them); add new icons there by copying their SVG paths from
  phosphoricons.com.
  `ExpenseConfigView` is the expense-group workspace: it hosts `ConfigurationExportView` (the
  group's retrieval, relationships, coverage and JSON export). Its toolbar collapses to a
  one-line summary once a group is chosen, because the picker is no longer the task; the
  retrieval scope it used to edit inline lives in `SettingsView` and is surfaced as that
  summary's tooltip. `UserConfigurationPanel` sits under User, beside the other user-scoped
  views, because it answers "what is this login ID configured with" rather than "what does
  this group contain".
- `src/api/` — per-domain API clients. All Concur calls go through `concurFetch`/`concurGet`
  (`src/api/concurFetch.ts`), which awaits a valid token and adds the entity header.
- `src/auth/` — token store with countdown/auto-refresh (`getValidToken`, `useAccessToken`).
- `src/entities/entityStore.ts` — active-entity selection, shared via `useSyncExternalStore`.
- `src/data/` — generated geo data (`countries.json`, `subdivisions.json`).
- Cross-view state uses entity-keyed cache modules. Reports and Find One User also mirror durable
  tab state to `sessionStorage`; large local result sets stay in memory to avoid serializing them.

## Conventions

- **Language:** all code, comments, and docs are in English. Keep it that way.
- **TypeScript strict** with `noUnusedLocals`/`noUnusedParameters`. `tsc -b` type-checks only
  `src/` (see `tsconfig.json`); `server/` runs untyped-checked through Vite, so keep its types
  honest by hand.
- **Comments:** the codebase uses explanatory block comments that document *why* (e.g. why secrets
  stay server-side, why `Accept-Encoding` must not be set manually, why `expires_in` is the only
  valid lifetime). Preserve and match this style.
- **UI changes:** follow `docs/design-system.md`. Reuse `src/components/ui/` primitives and the
  category framework; don't create parallel patterns. The category table is the main stage — no
  dashboard-style KPI cards.
- **Data files and logs** (`data/`, `logs/`, `.env`, `.superpowers/`, `docs/superpowers/`) are
  git-ignored — never commit them.
- **Minimal diffs:** don't refactor or reformat surrounding code; match neighboring style.

## Testing

- `npm test` runs the full Vitest suite once (jsdom environment, setup in `src/test/setup.ts`).
- Tests are colocated: `*.test.ts`/`*.test.tsx` next to the code they cover, both in `src/` and
  `server/`. Server handler tests stub env vars and filesystem roots rather than hitting the network.
- Expect tests to assert user-visible behavior via Testing Library (roles/labels), not implementation details.
- Add tests for any new behavior, in the same colocated style.

## Security considerations

- `CLIENT_SECRET` and `REFRESH_TOKEN` must never reach the browser bundle: no `VITE_` prefix, no
  importing of `server/` modules from `src/`.
- The browser only ever sees the short-lived access token; the OAuth exchange and the Concur proxy
  are server-side.
- The MGA access token is sent only by `server/mgaClient.ts` as the `x-baychatgpt-accesstoken`
  header; `logger.ts` masks that header. AI prompts are built from exported report data with
  login IDs, person names, and vendor names stripped.
- All API traffic is logged to `logs/<entityId>/api.log`; when adding new upstream calls, route
  them through the existing logger so masking (`maskValue`/`maskDeep`/JWT regex) applies. Never log
  unmasked tokens or secrets.
- `.env` is git-ignored; keep it that way.
