# Expense Group Configuration Export — Product and Technical Design

**Status:** Design proposal for review; first-release form scope confirmed · **Date:** 2026-12-24

## 1. Purpose and scope

Enable a Concur administrator to select an Expense Group, discover its configuration and dependencies, review the results visually, and download one versioned JSON file for recreating the configuration in another Concur site. Bayer Austria is the running example. All names other than the example group, IDs, counts and field settings shown below are illustrative; no tenant scan has been performed for this design.

The first release collects these objects and their relationships:

| Object | Data to collect |
| --- | --- |
| Expense Group | Source IDs, name, available group settings, cash advance/workflow references, attendee list form reference |
| Policy | IDs, name, default/inherited settings and associated expense types |
| Expense Type | Code, IDs, name, category hierarchy, applicable policies and observed form assignments |
| Payment Type / Attendee Type | All exposed definitions and associations for the selected group, including default payment type |
| Form | Report Header and Expense Entry forms: type, IDs, name, resolved assignments to policies and expense types, and field definitions |
| Form Field | Order, labels, IDs, control/data type, length, required/access rules, defaults, validation, copy-down settings and list bindings wherever exposed |
| List / List Item | Name, source IDs, category, display/search settings, level count, item values/codes, hierarchy and membership |
| Coverage and provenance | What was retrieved, how each relationship was established, conflicts, unverified references and missing metadata |

**Confirmed first-release scope:** retrieve and enrich Report Header and Expense Entry form definitions, their fields and the lists referenced by those fields. Allocation, Attendee and other form types are outside the form-discovery and enrichment scope. Retain their IDs or names only when already returned in a group or report response, as informational source properties. Do not request their field definitions, traverse their list dependencies, or count them as gaps. Attendee Type configuration remains in scope. Workflow internals and other administrative rules require a separately verified API path before they can be considered covered.

The workflow reads configuration and report metadata from the source site. The output supports mapping and recreation in a target site. Target-site writes, automatic import and automatic creation of sample reports are outside this release.

## 2. Product entry points

Add **Configuration Export** to the existing Foundation data group beneath Expense Group Configuration. Register it in `src/registry/categories.tsx` so the Home page and sidebar discover it automatically, with page help opened from the existing information icon.

Add `Explore configuration` to the selected group in Expense Group Configuration → All Groups. It opens the new workspace with the same entity and group selected. This route and the standalone workspace share the same job and results. Preserve the existing category framework and user navigation behavior.

The initial screen has a searchable Expense Group selector, including source IDs when needed to distinguish similar names. Selecting Bayer Austria shows its last saved run, if available. With no saved run, the user sees a compact empty state and a `Retrieve configuration` button. Selection and browsing use local snapshots. Starting or refreshing a run explicitly authorizes API retrieval for the selected scope.

### Retrieval options

| Control | Proposed default |
| --- | --- |
| Source entity | Current entity shown in the application header, pinned to the run |
| Expense Group | One selected group, exact hierarchy node |
| Include child groups | Off; show only when a reliable hierarchy can be retrieved |
| Form types | Report Header and Expense Entry (fixed first-release scope) |
| Report discovery | Automatic when in-scope configuration metadata has gaps |
| Report date range | Reports modified within the last 500 days by default, with a configurable limit of 1–3650 days |
| Report scope | Approved reports in the selected expense group, with an optional report country |
| List items | Definitions by default. Select a list to download its items separately. |
| Refresh policy | Reuse verified local data where appropriate, with visible timestamps; `Refresh from API` for a new collection |
| Scan limits | Proposed initial budget of 100 matching reports inspected, configurable; report and API request budgets displayed before starting |

A `Retrieval options` disclosure keeps the ordinary toolbar compact. The user can choose a configuration-only run or add known Report IDs as targeted evidence. A run stops early when the requested scope is satisfied or a configured limit is reached. Unresolved coverage remains inspectable and can be extended in a subsequent run.

## 3. Workspace and interaction design

Follow [the existing design system](design-system.md). Use a slim toolbar, one main workspace and contextual inspection. Use existing typography, spacing, buttons, tabs, badges, modals, resizable panels and async states. Page help explains the distinction between discovered and configured assignments.

**Toolbar:** group selector · run timestamp/status · Retrieve configuration or Refresh from API · Export JSON. During retrieval, offer Pause and Cancel; Resume appears for paused/interrupted jobs. Keep Export available for a validated saved revision, including partial results with an explicit confirmation.

The toolbar shows retrieval progress and provides access to Run details. The counters have distinct definitions in section 5.

The workspace opens on Expense Types when the group has expense types. The Run details dialog provides these three tabs:

| Tab | Purpose | Primary interaction |
| --- | --- | --- |
| Inventory | Inspect objects in structured tables | Filter by object type, policy, form, status or name/ID/code; select a row |
| Coverage | Find missing definitions and conflicts | Filter unresolved rows; retrieve a missing dependency or scan more reports |
| Activity | Understand or control the retrieval job | Inspect stages, counts and failures; pause, resume, retry or extend the scan |

### 3.1 Relationships

The selected group provides the context for Expense Types, Policies, Payment Types, Attendee Types, Lists and Forms & Fields. Choose a policy when the group has more than one. Search by name, code or form and filter by form status. Used means a report supplied the form ID. Field match only means the field definitions match a candidate. Not retrieved means the form ID is missing. A field preview is available when the API returned field definitions.

Select an expense type or a field to open its Quick View. Previous and Next follow the filtered row order. The panes scroll independently, and closing the detail restores the full list width. Selecting a form opens its group-scoped page in Forms & Fields. Back restores the expense type selection, filters and scroll position. The form page shows source IDs and the field layout. The separate Forms & Fields workspace in the sidebar continues to browse the entity catalogue.

Expand a policy to see its header and entry forms. Select a list to trace its usage back to fields and forms.

The diagram below represents the underlying relationships.

```mermaid
flowchart LR
    G["Bayer Austria<br/>Expense Group"] -->|applies| P["Austria Travel Policy"]
    G -->|accepts| PAY["Cash / Corporate Card"]
    G -->|permits| ATT["Attendee Types"]
    P -->|observed header| HF["AT Report Header"]
    P -->|allows| HOTEL["Hotel"]
    P -->|allows| MEALS["Meals"]
    P -->|allows| MILEAGE["Mileage"]
    HOTEL -->|observed| EF["AT Travel Entry Form"]
    MEALS -->|observed| EF
    MILEAGE -.->|unresolved assignment| UNKNOWN["Form unknown"]
    HF --> HC["Cost Center"]
    EF --> CC["Cost Center"]
    EF --> PROJECT["Project"]
    HC -->|list binding| L["AT Cost Center / Project List"]
    CC -->|level 1| L
    PROJECT -->|level 2| L
    CC -->|parent field| PROJECT
```

The export stores shared forms and lists once, with separate relationships for each use. The tables can display the same object under multiple assignments. List items are loaded separately from the relationship tables.

### 3.2 Inventory and object details

Open Run details and choose Inventory to search by name or ID and filter by type and status. Select a row to inspect its source identifiers, properties and relationships. List items are available through the list inspector.

| Selected object | Inspector contents |
| --- | --- |
| Group | IDs and API-versioned settings; linked policies/payment/attendee types; workflow and form references |
| Policy | Properties; permitted expense types; observed header forms; linked entry forms by expense type |
| Expense Type | Code, name, category, associated policies and each observed form assignment |
| Form | Name/type/IDs, observed contexts, field table ordered by sequence, referenced lists, usage and coverage |
| Field | Field definition, role/context of observed access, raw v1.1/v4 metadata, parent/copy-down references, List name and level |
| List | Definition with v3/v4 source IDs when available, list tree with item values and codes, `Used by` links to every field |
| List Item | Value, code, source IDs, parent, level, deletion state and relevant list membership |

For a form field, show human-readable list name inline as a clickable link. The field detail expands its level, parent field and list definition; clicking the list opens its inspector without losing the originating field. Provide a `Back to field` breadcrumb. When versions or samples disagree, show both values with source/context and time. Raw JSON is available in a collapsed section. All fields available from public APIs are retained even when the app has no custom renderer for a property.

### 3.3 Coverage and review

Show the expected configuration assignments from the group/policy catalogue alongside the results of discovery. Include one row per policy × applicable expense type, plus the policy's expected report header form. Allocation, Attendee and other out-of-scope form references do not generate coverage rows or discovery tasks. Expense category headings are excluded from the expense-type assignment denominator. A row links to the form, field and list coverage where known.

| Policy | Assignment | Form | Field metadata | Lists | Result |
| --- | --- | --- | --- | --- | --- |
| Austria Travel Policy | Report Header | AT Report Header | v1.1 + v4 | 1/1 | Resolved |
| Austria Travel Policy | Hotel | AT Travel Entry Form | v1.1 + v4 | 2/2 | Resolved |
| Austria Travel Policy | Meals | AT Travel Entry Form | v1.1 only | Unknown | Partial |
| Austria Travel Policy | Mileage | Unknown | — | Unknown | No sample |

This is an illustrative table. `No sample`, `No permission`, `API error`, `Ambiguous mapping`, `External list`, `Unsupported metadata` and `Scan limit reached` are actionable gap reasons. `Unknown` differs from a confirmed empty list or no list binding. Coverage filters expose specific gaps, and a `Scan remaining` action targets those assignments. A `Retry failed` action retries failed requests; it does not re-scan already resolved assignments unnecessarily.

## 4. Retrieval design and source authority

Run collection on the server, with the current entity ID and selected group captured as immutable run parameters. Use the existing entity data repositories, transport, authentication, logs and local snapshot infrastructure. Prefer the direct configuration catalogue for current applicability. Use matched report samples to supplement field and form-assignment metadata.

```mermaid
flowchart TD
    START[Select entity and Expense Group] --> CFG[1. Load group configuration and expected assignments]
    CFG --> FORMS[2. Load form catalogue and fields]
    FORMS --> CHECK{Missing form assignment or list binding?}
    CHECK -->|Yes| USERS[3. Search approved reports by expense type]
    USERS --> REPORTS[4. Resolve the selected owner and validate group/policy]
    REPORTS --> FIELDS[5. Resolve entry/header form fields]
    FIELDS --> LISTS[6. Resolve referenced lists and items]
    CHECK -->|No| LISTS
    LISTS --> VALIDATE[7. Validate graph and coverage]
    VALIDATE -->|More samples needed and within limits| REPORTS
    VALIDATE -->|Scope satisfied or explicit stop| REVIEW[Review and export JSON]
```

### 4.1 Direct configuration first

1. Reuse the current v3 Group snapshot (`server/concurExpenseGroups.ts`). Retrieve fresh data if the user requests it or the source is missing. Read all returned policies, expense types, payment types, attendee types and other group properties.
2. Add a company-scoped v4 group lookup. Use the company ID from Identity and resolve the chosen group's v4 hierarchy node. Keep v3 and v4 IDs separately. Establish a cross-version mapping with matching group evidence; a coincidentally equal name is only a candidate when the ID or hierarchy is ambiguous. Verify actual endpoint spelling and permissions during the API pilot; the official company-level URI template and its example use differing singular/plural forms.
3. If company-level v4 retrieval is unavailable, use the v3 catalogue and supplement with verified group-user configuration. Record availability and any source conflicts in the run. User-scoped results represent what applies to that user; aggregate them with provenance and preserve group-catalogue differences.
4. Enumerate the Expense Forms v1.1 form types, then retrieve forms and fields only for Report Header and Expense Entry. Reuse matching definitions from existing local snapshots; do not initiate a full all-form-types crawl for this export. Use references returned by configuration directly when possible. Existing v1.1 parsing retains a defined subset of attributes; extend the retrieval path to preserve response metadata and distinguish source omissions from parse failures.

| Data | API / source | Existing support |
| --- | --- | --- |
| All Groups and v3 associations | `GET /api/v3.0/expense/expensegroupconfigurations?user=ALL&limit=10` + `NextPage` | `server/concurExpenseGroups.ts` |
| v4 group identity | `GET /expenseconfig/v4/companies/{companyId}/groupconfigs` | New |
| One group's v4 associations | `GET /expenseconfig/v4/companies/{companyId}/groupconfigs/{hierarchyNodeId}?applicableConfigs=attendeeTypes,paymentTypes,policies` | New |
| Applicable group/policy/type/payment/attendee configurations | `/expenseconfig/v4/users/{userId}/groupconfigs`, `/policies`, `/policies/{policyId}/expensetypes`, `/paymenttypes`, `/attendeetypes` under the same user base | `server/concurExpenseConfig.ts`, extend for UUID and individual request outcomes |
| Form types / forms / form fields | `GET /api/expense/expensereport/v1.1/report/Forms`, `GET .../report/Forms/{FormCode}`, `GET .../report/Form/{FormId}/Fields` | `server/concurForms.ts`, add a form-type-scoped retrieval path |

References: [Expense Configuration v4](https://developer.concur.com/api-reference/expense/expense-config/v4.expense.config.html), [Expense Form v1.1](https://developer.concur.com/api-reference/expense/expense-report/expense-form.html), [Expense Form Field v1.1](https://developer.concur.com/api-reference/expense/expense-report/expense-form-field.html).

### 4.2 Search approved reports by expense type

Use the v3 group catalogue to build one query per distinct expense type code with an outstanding assignment. `expenseTypeCode` matches a report containing at least one entry of that type, so a report is the only route to the entry form and its fields. The optional country filter applies to the report. A country inferred from the group name is editable. The search requires no local user or Spend Profile snapshot.

```http
GET /api/v3.0/expense/reports?user=ALL&approvalStatusCode=A_APPR&expenseGroupConfigID={groupId}&expenseTypeCode={code}&countryCode={country}&modifiedDateAfter={start}&modifiedDateBefore={end}&limit=1
```

Each type is searched through a ladder of windows — 7, 30, 90, 365 and 500 days by default, capped by the configured lookback — narrowest first, because a recent report is better evidence of the current configuration. A probe requests `limit=1`: one record proves the type has a sample, and only then is the full page fetched. When every window returns nothing the ladder repeats without `approvalStatusCode`, so a draft or returned report can still supply a form; such a form is marked `sampleApproval: "not approved"` and raises a gap so a reviewer can weigh it. If no report exists at any status, the type is recorded as a non-retryable gap rather than left silently unsampled.

Omit `countryCode` for all countries. Use the group filters alone for missing header samples. Use v4 expense-type overrides for unobserved types when a verified expense provides an anchor. Only a v3 code from the catalogue can be used as `expenseTypeCode`. See [Reports v3](https://developer.concur.com/api-reference/expense/expense-report/v3.reports.html).

### 4.3 Progressive report discovery

Deduplicate by report ID across searches. Prioritize the most recently modified reports among the returned candidates. Retain the original filters when advancing a page. Skip a pending page as soon as its assignments have evidence. An extended lookback searches the additional period for uncovered assignments.

Resolve the selected report owner's UUID from `OwnerLoginID` and reuse it for other reports by the same owner. Load the v4 group configuration once to establish the hierarchy and policy IDs. Verify the report with `/expensereports/v4/users/{userId}/context/TRAVELER/reports/{reportId}` before reading entries. Explicit report IDs are checked separately from the automated search.

Read the accepted report's entries from `/api/v3.0/expense/entries?reportID={reportId}&user={loginId}&limit=100` and follow entry pagination. A single report can establish several assignments. Use each actual entry's `FormID`, `ExpenseTypeCode` and `ExpenseID` for the v4 field lookup. A search filter alone cannot establish an assignment.

Store observed assignments using the verified group, policy, expense type, form and observation context. Preserve multiple form variants for the same assignment rather than arbitrarily merging them. A report sample demonstrates an observed relationship; it cannot by itself certify the newest administrative assignment. When current applicability is uncertain, retain the observation timestamp and show `Observed — current assignment unverified`.

References: [Reports v3](https://developer.concur.com/api-reference/expense/expense-report/v3.reports.html), [Reports v4](https://developer.concur.com/api-reference/expense/expense-report/v4.reports.html), [Entries v3](https://developer.concur.com/api-reference/expense/expense-report/expense-entry.html).

### 4.4 Field enrichment

Call the report and expense `formFields` endpoints for observed forms and distinct contexts:

```http
GET /expensereports/v4/reports/{reportId}/formFields
GET /expensereports/v4/reports/{reportId}/expenses/{expenseId}/formFields
```

The app already consumes these APIs in `src/api/reportFormFieldsApi.ts` and `src/api/expenseFormFieldsApi.ts`. Add equivalent server-side calls through the common transport. Deduplicate work by verified form, policy/type context and access context; retain differing metadata versions by content fingerprint. A list binding can be present even when the expense's actual custom-field value is empty. Keep field definition and transactional value separate throughout retrieval and export.

Map v1.1 form IDs to observed v3/v4 IDs only when the mapping is evidenced. Do not infer a form mapping from an expense type name, field label, or arbitrary ID transformation. Merge fields by form scope and verified identifiers, retaining the raw source metadata and discrepancies. When no stable mapping can be established, show separate observations and an unresolved mapping task. A successful empty response and a failed response have different states.

**API pilot optimization:** the public form-fields contracts list `policyId` and `expenseTypeId` query parameters respectively. Test whether an existing matching report/expense can return metadata for another applicable policy/type without a matching expense sample. If the behavior is verified for the source tenant, add this as a faster discovery route. Only attach results to a known assignment when the returned identity/context can be independently established. Otherwise keep them as provisional evidence. No transaction needs to be created or modified for the pilot.

References: [Report Form Fields](https://developer.concur.com/api-reference/expense/expense-report/v4.reports.html#get-report-form-fields), [Expense Form Fields](https://developer.concur.com/api-reference/expense/expense-report/v4.expenses.html#get-expense-form-fields).

### 4.5 Resolve list dependencies

For every non-null `listId` from an in-scope Report Header or Expense Entry form field, reuse or retrieve the exact list by ID. Use name only for display and optional v3/v4 catalogue matching, following the existing user-approved Lists page name-grouping behavior for presentation. Keep the binding tied to its actual source version/ID. Preserve level, parent field, external/managed status, display format, search criteria, category, read-only/deleted flags and exposed metadata. A connected list may be referenced by several adjacent fields. Record each binding and its level separately.

```http
GET /list/v4/lists/{listId}
GET /list/v4/lists/{listId}/children
GET /list/v4/lists/{listId}/items/{itemId}/children
```

Use the list-scoped child endpoint for shared items. Follow all pages and levels. Preserve list membership and item edges; check for duplicates and cycles. A complete snapshot already in `data/list-items/<listId>.json` (written by the Lists workspace) is ingested directly instead of re-walking the API: re-fetching a tree the machine already holds costs hundreds of `/children` pages. Only a snapshot marked `complete` and not `truncated` is trusted; anything else still goes through the API, because a partial cache is indistinguishable from an empty branch. Only mark a list complete when its entire requested tree was retrieved successfully. Extend `server/concurListItems.ts` for list-scoped traversal if required. Store v3 definitions and identifiers where the existing catalogue reliably provides them, without substituting those IDs into v4 requests. Unknown or inaccessible external lists are explicit dependencies; their remote item inventories stay unresolved until a suitable endpoint is available.

References: [List v4](https://developer.concur.com/api-reference/common/lists/v4.list.html), [List Item v4](https://developer.concur.com/api-reference/common/list-item/v4.list-item.html).

## 5. Background job and progress

Use a durable server-side job, following the existing Report Batch runner and Identity retrieval/checkpoint patterns. A separate export run store is appropriate because this job contains multiple dependent object types and coverage decisions. It should share the existing filesystem snapshots, retry, network and log primitives. Allow one active scan per entity/group; another request can attach to the existing scan. Other workspaces stay usable, including after a Home or entity switch. The pinned entity cannot change mid-run.

On the Activity tab, present a compact vertical stage list and a recent-event table. Show actual work counts, elapsed time, last successful checkpoint and API request status. Use a progress bar only when its denominator is known. Show a stage indicator and counts while collecting unknown totals. Example of a mid-run screen (illustrative):

| Stage | Progress | Status |
| --- | --- | --- |
| Group and policies | 3 policies / 24 expense-type assignments | Completed |
| Form catalogue | 17 candidate forms inspected | Completed |
| Report search | Approved reports modified within 500 days | Running |
| Report sampling | 42 accepted / 48 inspected | Running |
| Form enrichment | 18/24 observed expense-type assignments | Running |
| Lists and items | 5/7 known list IDs resolved | Running |
| Validation | Waiting for remaining dependencies | Pending |

Show activity entries such as `14:31:08 · Hotel · Entry form metadata retrieved` or `14:31:16 · Cost Center list · page 3 retrieved`. Redact employee names/login IDs in ordinary progress unless the administrator opens the source evidence inspector. A `View API log` link uses the existing API logs for troubleshooting. Update progress independently of navigation through server polling or SSE plus a durable checkpoint.

Define counters explicitly: report filters and date window; distinct reports listed, inspected, accepted or excluded; expected assignment count and assignment coverage; field definition and list-binding outcomes; discovered lists, completed trees and item counts; request count, retry count and remaining budget. Keep each stage's own denominator. Compare against the actual scope and mark unbounded discovery as such. A 100% scan-stage completion never implies that unknown configuration was recovered.

The job tracks `queued`, `running`, `pausing`, `paused`, `retrying`, `cancelled`, `interrupted`, `finished` and `failed`. The result independently tracks coverage. A pause or cancel stops scheduling new calls and checkpoints safely. Resume processes remaining work and skips already committed results. On transient errors and 429 responses, honor retry delays and existing backoff rules. On 401, refresh the token using the existing server flow; on permission errors or exhausted retries, retain the gap. Avoid retry loops on deterministic failures. Use bounded concurrency and per-entity request budgets; keep the same limits across this job's workers.

Store each run at `data/<entityId>/configuration-exports/<runId>/`. Suggested files are `run.json` (scope and counters), `checkpoint.json` (pending work and committed cursors), `objects.jsonl` and `relationships.jsonl` (staging records), plus immutable reviewed revisions. Atomically publish a validated revision so browsing/export sees a consistent graph even while new pages arrive. A resumed or repeated scan cannot duplicate committed objects and edges. A new refresh creates a new run/revision; previous exports remain accessible. Store only minimal report evidence (IDs and retrieval context) needed to explain configuration. No report attachments, amounts, comments or full profile objects are needed for this feature.

## 6. Coverage model and completeness

Distinguish the following from job completion:

- **Catalogue coverage:** group configuration requests completed with pagination, expected policy/expense-type combinations enumerated, known form references identified.
- **Assignment coverage:** expected combinations with at least one independently established form reference, and counts of provisional, historical, conflicted and unknown assignments. Report-observed coverage is displayed separately from confirmed current assignment coverage.
- **Definition coverage:** identified forms retrieved, v1.1 and v4 availability, field metadata retrieved and any context variants. Field rights are effective access from the observed context. All-role access cannot be certified through one sample.
- **List coverage:** all known `listId` bindings resolved, complete item trees obtained where requested, and list-type fields whose binding is unknown. Exclude explicitly non-list fields from the list-binding denominator; unresolved field definitions can conceal additional list references.
- **Scan scope:** approval status, report country, modification period, budget, exclusions, inaccessible API calls, external lists and unavailable metadata. Record Allocation, Attendee and other form types as out of scope; they do not enter assignment, definition or list denominators, and cannot cause a partial result.

Use statuses `resolved`, `partial`, `unresolved`, `conflict`, and `notApplicable` for individual tasks. A run covering all known requirements may show `Retrieved within selected scope`. If configuration completeness cannot be assessed from public APIs, preserve a scope-level `requiresAdminReview` flag. Never turn an unsampled assignment, an API failure or an unknown count into a resolved row. Assignment and definition coverage need not have equal percentages.

Validate link targets, scope, composite identity, duplicate records, list cycles and item-tree completeness before export. Collect admin-only settings, including unknown role matrices, conditional behavior or workflow definitions, as explicit gaps where applicable. A scan can finish successfully with a partial result. Coverage and warnings travel with the JSON, so a reviewer can choose which settings to recreate and what to verify against the source admin UI.

## 7. JSON export contract

For the standalone reader, see the [offline viewer design and implementation guide](configuration-viewer.md).

Export a single UTF-8, pretty-printed, versioned JSON file, for example `bayer-austria-us-prod-2026-12-24.json`. Use a normalized object registry and typed relationship edges; a shared form or list appears once. A package-local stable key identifies each object and each edge. Preserve original IDs separately by API version and object type so a future target-site mapping can assign new IDs explicitly. Field keys include their form context, and list-item membership is list-scoped. IDs are opaque; never infer v1.1/v3/v4 equivalence from their syntax.

### Preview and download

`Export JSON` opens a small review dialog with the source entity/group, selected revision, scope, object counts, requested list item count, coverage and unresolved issues. List definitions and their names are always retrieved — a form field that binds a list only needs that list's name, never its items. Retrieving each list's item hierarchy is opt-in (default off), because a single list can hold hundreds of thousands of items and walking it costs hundreds of requests; the choice is recorded in the package. Present a JSON preview on demand and build the full downloadable file on the server against the pinned revision. If the revision has gaps, label the export as partial and require one explicit `Export partial configuration` action. Export never launches an additional API scan. A summary row gives file size after serialization. Re-exporting the same revision with the same options produces stable ordering and content (including its fixed retrieval timestamps).

### Proposed schema v1

| Top-level property | Meaning |
| --- | --- |
| `schemaVersion` | Version of the export contract, independent of Concur API versions |
| `source` | Entity ID, company ID where available, selected group key, language |
| `collection` | Run/revision IDs, timestamps, selected scope, requested item mode and freshness |
| `objects` | Typed records for group, policy, expense/payment/attendee types, form, form field, list, list item and supported references |
| `relationships` | Directed typed edges using local keys; source evidence and resolution state |
| `evidence` | Sanitized source API and observation metadata, including API version/retrieval time and limited report/entry references when enabled |
| `coverage` | Expected/observed counts, known coverage, scope limits and admin-review status |
| `gaps` | Unresolved tasks, dependency keys, reason, source and suggested resolution |

Each object holds `{ key, type, name, sourceIds, definition, observations, status }`. `definition` contains normalized properties, while `observations` preserve API-exposed metadata with its source and retrieval context (and multiple variants if they differ). Edges contain `{ from, to, type, status, evidenceRefs }` with optional context, level or sequence. Include unresolved targets as explicit reference objects with a gap. Edge types include `groupPolicy`, `groupPaymentType`, `groupAttendeeType`, `policyExpenseType`, `policyReportForm`, `expenseTypeEntryForm` (with policy context), `formField`, `fieldList`, `connectedFieldParent`, `listItemMembership`, `listItemParent` and supported workflow/reference edges when known. Out-of-scope form references remain informational source properties, not traversable form-field dependencies in schema v1. Use a mapping from stable IDs to keys and canonical edge identifiers for deduplication.

Illustrative, abbreviated single-group export. All other names, source IDs and values below are synthetic. The complete object and edge collections in a real export are generated from the selected run revision.

```json
{
  "schemaVersion": "1.0.0",
  "source": { "entityId": "eu-example", "groupKey": "group:at", "language": "en-US" },
  "collection": { "runId": "example-run", "revision": 1, "retrievedAt": "2026-12-24T09:00:00Z", "scope": { "includeSubgroups": false, "formTypes": ["reportHeader", "expenseEntry"], "excludedFormTypes": ["allocation", "attendee", "other"], "listItems": "all", "reportDiscovery": true, "lookbackDays": 90 } },
  "objects": [
    { "key": "group:at", "type": "expenseGroup", "name": "Bayer Austria", "sourceIds": { "v4": "group-example" }, "definition": {}, "observations": [], "status": "resolved" },
    { "key": "policy:travel", "type": "policy", "name": "Austria Travel Policy", "sourceIds": { "v4": "policy-example" }, "definition": { "isDefault": true }, "observations": [], "status": "resolved" },
    { "key": "expenseType:hotel", "type": "expenseType", "name": "Hotel", "sourceIds": { "v3Code": "HOTEL" }, "definition": { "code": "HOTEL" }, "observations": [], "status": "resolved" },
    { "key": "form:travel", "type": "form", "name": "AT Travel Entry Form", "sourceIds": { "v3": "form-example" }, "definition": { "formType": "expenseEntry" }, "observations": [], "status": "partial" },
    { "key": "formField:travel:costCenter", "type": "formField", "name": "Cost Center", "sourceIds": { "v4FormFieldId": "field-example", "fieldId": "custom01" }, "definition": { "sequence": 3, "isRequired": true, "listLevel": 1 }, "observations": [], "status": "resolved" },
    { "key": "list:costCenter", "type": "list", "name": "AT Cost Centers", "sourceIds": { "v4": "list-example" }, "definition": { "levelCount": 1, "itemsComplete": true }, "observations": [], "status": "resolved" },
    { "key": "listItem:costCenter:1000", "type": "listItem", "name": "Finance", "sourceIds": { "v4": "item-example" }, "definition": { "code": "1000", "level": 1 }, "observations": [], "status": "resolved" }
  ],
  "relationships": [
    { "from": "group:at", "to": "policy:travel", "type": "groupPolicy", "status": "resolved", "evidenceRefs": ["e1"] },
    { "from": "policy:travel", "to": "expenseType:hotel", "type": "policyExpenseType", "status": "resolved", "evidenceRefs": ["e1"] },
    { "from": "expenseType:hotel", "to": "form:travel", "type": "expenseTypeEntryForm", "context": { "policyKey": "policy:travel" }, "status": "partial", "evidenceRefs": ["e2"] },
    { "from": "form:travel", "to": "formField:travel:costCenter", "type": "formField", "status": "resolved", "evidenceRefs": ["e2"] },
    { "from": "formField:travel:costCenter", "to": "list:costCenter", "type": "fieldList", "level": 1, "status": "resolved", "evidenceRefs": ["e2"] },
    { "from": "list:costCenter", "to": "listItem:costCenter:1000", "type": "listItemMembership", "status": "resolved", "evidenceRefs": ["e3"] }
  ],
  "evidence": [
    { "key": "e1", "api": "Expense Configuration", "version": "v4", "kind": "configuration", "retrievedAt": "2026-12-24T08:50:00Z" },
    { "key": "e2", "api": "Entries and Expense Form Fields", "version": "v3/v4", "kind": "reportObservation", "retrievedAt": "2026-12-24T08:55:00Z" },
    { "key": "e3", "api": "Lists and List Items", "version": "v4", "kind": "configuration", "retrievedAt": "2026-12-24T08:58:00Z" }
  ],
  "coverage": { "status": "partial", "expectedExpenseTypeAssignments": 1, "observedExpenseTypeAssignments": 1, "confirmedCurrentExpenseTypeAssignments": 0, "resolvedKnownLists": 1, "knownLists": 1, "requiresAdminReview": true },
  "gaps": [
    { "objectKey": "form:travel", "reason": "currentAssignmentUnverified", "description": "The form is observed in a report; verify its current policy assignment." }
  ]
}
```

Default exported evidence excludes report/entry IDs and employee IDs, names and transaction values; include an optional `Source report references` switch for internal troubleshooting. That switch includes minimal IDs and timestamps, never full reports. Preserving raw field/list definition metadata is necessary for recreation, but the serializer must exclude authorization material, credentials, transaction payloads, unrelated user profiles and unsafe links. List codes/values may themselves be business master data; the preview identifies which lists and item counts will be included. Logs stay in existing local locations.

A future importer can use the same graph to resolve list dependencies first, then form fields/forms, expense-type assignments and group relationships. Source IDs remain available for matching; target-site ID mappings are a separate artifact or future schema extension. Public documentation reviewed for this design establishes read operations for Forms and Fields; automatic recreation of all form definitions and role/rule settings remains to be validated separately.

## 8. Technical integration

| Area | Proposed implementation |
| --- | --- |
| Home and sidebar | Registry descriptor `configuration-export`; group contextual entry via existing navigation pattern |
| UI | `ConfigurationExportView`, relationship inspector, inventory table, coverage table, activity and export dialog; reuse shared UI components and list tree |
| API client | `src/api/configurationExportApi.ts` for local job, progress, results and file download |
| Server | `server/concurConfigurationExport.ts` orchestrates dependencies; focused source adapters and a run store reuse snapshot/transport helpers |
| Endpoints | `POST /api/local/configuration-exports/runs`; `GET /api/local/configuration-exports/runs` and `.../runs/{runId}`; `POST .../{runId}/pause`, `/resume`, `/cancel`, `/retry`; `GET .../{runId}/inventory`, `/relationships`, `/coverage`, `/activity`, `/export?revision=...&listItems=...` |
| Persistence | Each run and revision scoped to the entity; atomic checkpoints; immutable export revisions; resumable scanning |
| Logging | Existing entity-specific API logs and masked logging, plus concise job events |

Use shared domain identifiers and types. Reuse existing API implementations by extracting small server-side call adapters where appropriate; browser API clients remain browser clients. Route all outbound calls through `upstreamFetch`, server authentication and the existing logger. Validate entity ownership, query parameters and run IDs before reading files. Apply existing HTTP safety middleware to new local write routes. Send inventory rows, graph neighborhoods and list-item branches incrementally for large groups rather than returning the entire export to the browser. Build the JSON download from the saved revision server-side.

## 9. Implementation sequence and acceptance criteria

1. **API pilot:** use a small, authorized Bayer Austria source sample to verify company-level group lookup, membership, policy/type ID mapping, form ID mapping, the v4 metadata overrides and list-level traversal. Verify availability of relevant read scopes and record unsupported paths. A failed pilot must remain visible in the design and coverage model.
2. **Configuration-only explorer:** add navigation, group selection, current catalogue collection, form catalogue and initial relationship graph, Inventory and gaps; confirm results against the existing Expense Group Configuration page.
3. **Progressive enrichment:** add resumable approved report discovery, v4 form fields and list dependency collection, with Activity and targeted retry/scan extension. Expose results as each coherent revision becomes available.
4. **Export and validation:** finalize schema, partial export review, deterministic download, dependency validation and documentation of scope limitations. Test a representative group end-to-end before considering the feature implemented.

Acceptance checks:

- Selecting a group loads only that entity's group configuration; its policies, expense types, payments and attendees are visible, with correct default/inherited flags. A current member's report from a different group cannot supply an assignment for the chosen group.
- A form used by two expense types appears once in the graph and JSON and links to both. Two distinct form variants remain distinct. An unresolved form still has a visible coverage row; a failed request cannot create a false empty result.
- No Allocation, Attendee or other out-of-scope form-field retrieval or list traversal is scheduled; their informational references do not affect coverage or partial-export status. Attendee Type configuration and group associations are still collected.
- A list-bound field shows the name and definition when resolved, even if no selected item value exists. Shared and connected lists retain exact IDs, levels, parent field relationships and list-scoped item hierarchy. Partial item retrieval is visible.
- The user can click from group to policy, expense type, form, field, list and back; the relationship table scrolls independently, and the narrower outline view supports the same traversal.
- During scanning, progress and results update; navigating Home, switching entities, pausing, restarting the local process and resuming do not misroute calls or duplicate previously committed records. Cancellation leaves inspectable partial results.
- Requests that fail due to permissions or exhausted retry budget are reflected in coverage and in a partial export. Scan limits and unsupported metadata cannot be hidden by a finished job status.
- The downloaded JSON parses, conforms to the versioned schema and contains all selected dependencies with resolvable references or explicit gaps. The same revision can be exported again with deterministic ordering. Source report/profile transaction payloads and credentials are absent.

Test fixture-level graph integrity, sparse/legacy snapshots, ambiguous ID mappings, paging, shared lists, failed membership checks, excluded historical groups, report sampling with missing policy types, cancellation/resume and partial exports. Use UI tests for navigation, independent scrolling, coverage filtering, progress and the export dialog. Run the existing test suite and build for production code changes.

## 10. Decisions to review

The defaults below are proposed to allow implementation planning while leaving the user in control of scan scope.

| Decision | Proposal |
| --- | --- |
| Navigation | Separate Configuration Export workspace plus a link from Expense Group Configuration |
| List contents | Export definitions by default. Retrieve items for individual lists on demand. |
| Report scan depth | Search a widening window (7 → 30 → 90 → 365 → 500 days by default) per expense type, approved reports first and any status as a marked fallback |
| Group hierarchy | Exact selected group by default; optional verified descendants |
| Form scope (confirmed) | Report Header and Expense Entry only. Allocation/Attendee/other form field and list retrieval excluded; preserve references already present in source responses, without coverage gaps. |
| Export evidence | Sanitized metadata by default; source report references optional |
| Destination site | JSON for review and manual recreation initially; a future import/mapping workflow is a separate feature |

The most consequential implementation dependency is the API pilot. It will establish which cross-version IDs, form mappings and richer metadata the source tenant actually exposes, and whether the query-parameter optimization can avoid most of the user/report scan. The finished export must show these capabilities and limitations transparently rather than asserting full administrative equivalence from sample data alone.

## 11. First implementation and UAT API pilot

The implemented workspace follows the confirmed Header/Entry-only scope. New runs use the approved report search in section 4.2. Large lists have a dedicated page checkpoint store. Resume retains the saved scope. New runs use the current Settings and infer the country from the selected group when the saved country is empty. Use local data reads cached form catalogues, legacy fields and list definitions when available. It can reuse v4 field responses only for the same entity, group, report, expense and assignment. Refresh from API retrieves fresh definitions.

Use Download items in a list inspector to start a separate item walk. If a compatible checkpoint exists, the inspector shows its date and offers saved pages or a fresh download. Checkpoints are scoped to the entity and list. The collector validates page hashes, item identities, parent relationships and pagination cursors before continuing. A saved tree does not establish that the source has stayed unchanged. Pause and Skip remaining list items retain committed pages and the remaining cursors. A definitions-only package excludes item tasks and item gaps.

The per-user discovery path (local Identity/Spend Profile candidates, group membership checks and per-user report listing) has been removed: every run now discovers reports through the approved-report search. Runs created before that change are no longer readable, so the `maxUsers`, `includeInactive` and `candidateCompanyCode` options and the user counters were dropped rather than kept as dead state.

A small read-only US UAT pilot for Bayer Austria (10 verified users, a three-year date window, two accepted reports) produced 40 expected assignment rows. Two assignments were observed from report/entry IDs. All 40 returned v4 field metadata after the expense-type override was used for the remaining rows. Four distinct referenced list definitions were resolved. This is metadata coverage within the selected source scope, not proof of the form ID or its current assignment for the 38 override-only rows. The override returned field definitions and did not expose a form ID; the UI and JSON preserve that distinction. The metadata run was resumed with list items enabled. At the deliberately restricted 110-request pilot budget, three of four list trees were complete and 289 items were retained; the larger list remained resumable. The export contained 912 objects and 986 relationships, and its reference integrity and item checkpoint hydration were verified. In addition, the Attendee Types v4 admin endpoint was verified in UAT and is used to enrich the applicable attendee types without querying their form fields. [Attendee Types v4 API](https://developer.concur.com/api-reference/common/attendees/v4.admin-attendee-types.html)

Two observed list API behaviors are handled explicitly. Form Fields provides some list IDs as 32 hexadecimal characters while Lists v4 returns the same UUID with hyphens. UUID spelling is normalized for identity lookup while original references are retained. A first-level list-items page can advertise a pagination link that changes `/children` to `/items`; the collector uses the page number and total from the response to continue the original list-scoped children operation. Legacy opaque IDs still require evidence for cross-version mappings.

The run uses a durable atomic `run.json` checkpoint and separately committed list-item page files under `item-pages/`. The UI reads the latest coherent run and can export a stable revision when the job is stopped or finished. The file includes original configuration IDs, evidence references, assignment context, item edges, coverage and unresolved gaps. JSON is an export/recreation aid; it does not modify the target site.
