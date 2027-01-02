# Offline configuration viewer

The [standalone viewer](../viewer.html) lets an administrator inspect an Expense Group export on a computer without the Concur app. Open the HTML file in a browser and select or drop the JSON package. The viewer reads the file in memory. It needs no server, credentials or network connection.

Use this guide when extending the viewer or building another offline reader. The [export design](configuration-export-design.md) describes collection and the JSON contract. The [design system](design-system.md) governs the React app.

## 1. Build and open

Run these commands from the repository root with dependencies installed.

```sh
npm run build:viewer
npm test -- viewer/viewer.test.ts
```

[The build script](../scripts/build-viewer.mjs) bundles the TypeScript entry point with esbuild, inlines the CSS and JavaScript, and calls `ConcurExportViewer.mount()` on `#viewer`. The result is one HTML file. Edit the source and regenerate the tracked `viewer.html` whenever viewer code, styles or imported runtime helpers change. The full `npm run build` also builds the app and regenerates the viewer.

| Responsibility | Source |
| --- | --- |
| File picker, package validation, page state, navigation and rendering | [viewer.ts](../viewer/viewer.ts) |
| Property labels, business codes, fallback names and identifier filtering | [properties.ts](../viewer/properties.ts) |
| Column widths, pointer capture and keyboard controls | [columnResize.ts](../viewer/columnResize.ts), [columnWidth.ts](../src/shared/columnWidth.ts) |
| Layout, responsive rules and visual states | [viewer.css](../viewer/viewer.css) |
| Shared relationship and field rules | [configurationRelationshipsModel.ts](../src/components/configurationRelationshipsModel.ts), [fieldLayout.ts](../src/shared/fieldLayout.ts) |
| Export schema and filename | [Export handler](../server/concurConfigurationExport.ts), [configurationFileName.ts](../src/shared/configurationFileName.ts) |

Keep runtime imports browser-safe and independent of React. Use type-only imports for [shared types](../src/configurationExportTypes.ts). For a new offline reader, reuse the file picker, table, resize controls and Quick View. Replace the package parser, relationship model and display rules with ones for the new data.

## 2. From JSON to a visible row

1. `mount` displays the file picker. `loadFile` reads the selected file with `file.text()`. On failure it displays an alert and leaves the picker available.
2. `parsePackage` checks JSON syntax, the top-level object, the `objects` and `relationships` arrays, and the `coverage` object. These are basic shape checks. The viewer expects the [export handler](../server/concurConfigurationExport.ts) to supply valid records and links.
3. The `Workspace` constructor builds the relationship model, prepares form layouts and calculates tab totals. `Properties` prepares display values. Keep original keys available for lookups.
4. `getRows` selects the objects for the current page. `renderRows` searches the displayed values, sorts them and creates the table. `inspect` opens the selected object in Quick View.
5. **Open another** returns to the picker. Loading another file creates a new workspace, including new column widths.

### Package conventions

The exporter writes schema version `1.0.0`. An object has a package-local `key`, a `type`, a `name`, source identifiers, a definition, observations and a status. Each relationship identifies a source and target by key. Join them by key, even when two objects have the same name.

The viewer uses `source.entityId` for the environment badge. The same helper supplies the environment segment of the filename. For example, `us-production` becomes `us-prod` and `eu-production` becomes `eu-prod`. UAT labels retain their suffix. The date in `bayer-austria-us-prod-2026-12-24.json` is the run start date. Renaming the file has no effect on the badge.

The export can include list definitions alone or definitions and items. With definitions alone, field links and reference counts still work. The **List items** card appears only when membership records are present.

### Relationship paths

```text
Expense group
├─ Policy ── Report header form ── Field ── List
│        └── Expense type ── Entry form ── Field ── List
├─ Payment type
└─ Attendee type
```

The model indexes outgoing edges. It builds assignments per policy and respects `policyKey` on entry form edges when present. An expense type with no entry form still gets a row. A field can link to several lists. The reverse lookup `usage` records each assignment and field that references a list.

## 3. Navigation and table contract

The tabs appear in this order. **Expense Types** opens first, with the first policy selected. Tab counts reflect the whole package and stay stable during searches and filters.

| Tab | Columns in display order | Count |
| --- | --- | --- |
| Policies | Name, Expense Types, Header Forms, Entry Forms | Policies linked to the group |
| Expense Types | Name, Code, Category, Parent, Entry Form, Form Status | Unique assigned expense type keys across policies, excluding category rows |
| Forms & Fields | Name, Form Type | All form objects, including header and entry forms |
| Payment Types | Name, Code | Payment types linked to the group |
| Attendee Types | Name, Code | Attendee types linked to the group |
| Lists | Name, Levels, References | List definitions in the package |

**References** counts assignment–field pairs. When two expense types share a form with one field bound to a list, the list has two references. A list item count measures a different property.

Click a header to sort. Repeated clicks reverse the order. Search is case-insensitive and matches the visible row values. Expense Types also supports a form status filter and, for groups with multiple policies, a policy selector. Forms & Fields supports **All forms**, **Expense Entry Forms** and **Report Header Forms**.

A row holds the original `object`, an ordered array of display `values` and optional `links` indexed by column. Keep these arrays aligned with the headers. The Name cell opens the object. A form link opens its fields, and a list link opens Lists with the linked object selected.

**Back** restores the previous page, including the query, filters, sort, selection and vertical scroll position. A direct tab change clears the navigation history. **Run details** contains a lazily expanded **Tree** and **Coverage**. Coverage shows assignment totals and gaps with links to available objects.

### Form status

Use `statusFor` from the shared model. The order of these checks matters.

| Condition | Display |
| --- | --- |
| No form or no source identifiers | Not retrieved, neutral |
| Relationship from Entries v3 or Reports v4 | Used, green |
| Override source or partial relationship | Field match only, amber |
| Other cases | Not retrieved, neutral |

**Used** records the form observed in a report. It describes that report's usage at the time of collection. Current administrative assignments can change.

## 4. Field layout and display safety

The field table presents **Seq, Name, Label, Field ID, Control, Type, Default Value, Max Length, Required, List Name**. The app and viewer share the following rules.

- `laidOutFields` keeps fields with a numeric sequence and sorts by position. For a shared position, it prefers a v4 row and carries over a legacy label when needed. A collision without a v4 row uses the first name in alphabetical order.
- `fieldColumns` reads the display name from `fieldName`, then the label or object name. The label prefers `Label` over `label`. **Field ID** is the readable field identifier, such as `custom11`. Control and type accept the v4 and legacy property spellings. Max Length uses `maximumLength`.
- `fieldDefault` accepts a scalar or an object. It uses the display value, then the code, and skips invalid defaults. A field with `isValid: false` in its default has no effective default to show.
- `Properties` filters the visible values. It hides internal keys, UUIDs, opaque identifiers, raw references and URLs. It also checks nested properties and fallback names. A known business value such as `Other` remains readable even if it matches an identifier elsewhere. Payment codes can come from `paymentTypeId` when the source supplies no explicit code.

Use `textContent` for package text and pass new display fields through `Properties`. Keep identifiers out of search values, captions, tooltips and accessible labels. Add tests for both an opaque ID and a meaningful value that resembles an ID. The viewer applies display filters. **The original JSON still contains source identifiers and may contain report references.** Review the package before sharing it.

## 5. Reusable interaction and visual rules

| Element | Behavior |
| --- | --- |
| Main workspace | Light gray background, white panels, a blue underline on the active tab and a light blue selected row. The table and Quick View scroll independently. |
| Primary actions | **Group details**, **Back** and **Form details** use white text on blue. The background darkens on hover. |
| Quick View | The title identifies the object. **Details** and **Relationships** are separate rounded cards with a thin divider and subtle shadow. Cards with content start open. **List items** starts closed and renders its rows on first expansion. |
| Navigation | Previous and Next move through distinct visible objects, with a position counter. Expand, Restore and Close use labeled icons. Expanding preserves card state. At 900 px and below, Quick View occupies the full workspace. |
| Default widths | Native automatic table layout uses content and available space. Headers, cells and badges wrap. Each column has a 72 px minimum. When the minimum widths exceed the pane, the table scrolls horizontally inside its own container. |
| Manual widths | Drag the right edge of a header. Arrow keys adjust by 16 px. Home and End select the limits. Double-click a handle to reset it. The first resize captures current widths and switches to fixed layout. Resetting the last override restores automatic layout. |

Widths belong to a table within the current workspace. They survive sorting, filtering and tab changes. The form catalogue and the field table use separate width settings. All field tables share one setting.

## 6. Worked example

Save this synthetic example as `demo-us-uat.json` and open it in the viewer. It contains the subset of the export that the viewer reads.

```json
{
  "schemaVersion": "1.0.0",
  "source": { "entityId": "us-uat" },
  "objects": [
    { "key": "g", "type": "expenseGroup", "name": "Demo", "sourceIds": {}, "definition": {}, "observations": [], "status": "resolved" },
    { "key": "p", "type": "policy", "name": "Travel", "sourceIds": {}, "definition": {}, "observations": [], "status": "resolved" },
    { "key": "e", "type": "expenseType", "name": "Hotel", "sourceIds": {}, "definition": { "Code": "HOTEL", "spendCategoryName": "Lodging" }, "observations": [], "status": "resolved" },
    { "key": "f", "type": "form", "name": "Hotel entry", "sourceIds": { "v4": "2c2bd3ef-3694-48ac-8279-e9c26c373292" }, "definition": { "formType": "expenseEntry" }, "observations": [], "status": "partial" },
    { "key": "c", "type": "formField", "name": "Office", "sourceIds": { "fieldId": "custom11" }, "definition": { "fieldSequence": 1, "fieldName": "Office", "Label": "Cost centre", "controlType": "List", "isRequired": true, "defaultValue": { "value": "Vienna" } }, "observations": [], "status": "resolved" },
    { "key": "l", "type": "list", "name": "Offices", "sourceIds": {}, "definition": { "levelCount": 1 }, "observations": [], "status": "resolved" }
  ],
  "relationships": [
    { "from": "g", "to": "p", "type": "groupPolicy", "source": "Expense Configuration v4", "status": "resolved" },
    { "from": "p", "to": "e", "type": "policyExpenseType", "source": "Expense Configuration v4", "status": "resolved" },
    { "from": "e", "to": "f", "type": "expenseTypeEntryForm", "policyKey": "p", "source": "Entries v3", "status": "partial" },
    { "from": "f", "to": "c", "type": "formField", "source": "Form fields v4", "status": "resolved" },
    { "from": "c", "to": "l", "type": "fieldList", "source": "Form fields v4", "status": "resolved" }
  ],
  "coverage": { "status": "partial", "expectedAssignments": 1, "observedAssignments": 1 },
  "gaps": []
}
```

1. Confirm the `us-uat` badge, **Expense Types (1)** and the green **Used** label.
2. Open **Hotel entry**. The field row shows **Office**, **Cost centre**, **custom11**, **Vienna** and **Offices**. Open **Form details** and verify that the UUID stays hidden.
3. Close Form details and follow **Offices**. On a narrow screen, close Quick View to see the table. Check that **Levels** and **References** both show 1. Use **Back** to return to the form.

## 7. Extend and verify

For a new table, add its view name and total, then define the columns and row projection in `getRows`. For a new column, check the order of `values` and any numeric `links` indexes. When a new edge changes the meaning of a relationship, extend the shared model and test both consumers.

Before publishing a change:

1. Run [the viewer tests](../viewer/viewer.test.ts). The stored-run test skips when no local fixture exists. Use synthetic fixtures for repeatable checks.
2. Run the standalone type check below. The root TypeScript project includes `src/` only.
3. Rebuild the HTML. Open the generated file offline at desktop and phone widths. Verify wrapping, independent scrolling, navigation, column reset and the absence of internal identifiers. Test both a definitions-only export and one with list items.
4. Include the regenerated HTML with its source changes. Keep local snapshots, logs and credentials outside the repository.

```sh
npx tsc --noEmit --strict --skipLibCheck --moduleResolution bundler --module esnext --target es2020 viewer/viewer.ts
npm run build:viewer
git diff --check
```
