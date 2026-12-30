/**
 * Configuration export viewer — a standalone, single-file reader for a package
 * produced by "Export JSON".
 *
 * Why standalone: a package is handed to someone who may not have this app (an
 * auditor, a migration partner, a colleague on another site). A single HTML file
 * they can open offline is the only form that survives leaving the machine.
 *
 * Why plain DOM and not React: the whole bundle is inlined into one file with no
 * network, so every kilobyte of runtime is paid on open. The field-layout rules
 * come from `src/shared/fieldLayout.ts`, inlined at build time, so this viewer
 * and the app cannot disagree about which fields a form shows.
 *
 * The file is read with `FileReader` and never uploaded; nothing leaves the
 * browser.
 */
import { fieldDefault, fieldSequence, laidOutFields } from '../src/shared/fieldLayout';

/* ── Export package shape (mirrors server/concurConfigurationExport.ts) ── */

interface ExportedObject {
  key: string;
  type: string;
  name: string;
  sourceIds: Record<string, string>;
  definition: Record<string, unknown>;
  observations: Array<{ source: string; retrievedAt: string; data?: unknown }>;
  status: string;
}

interface ExportedEdge {
  from: string;
  to: string;
  type: string;
  source: string;
  status: string;
  evidenceRefs?: string[];
}

interface ExportedAssignment {
  key: string;
  policyKey: string;
  expenseTypeKey?: string;
  formKeys: string[];
  observedFormKeys?: string[];
  status: string;
  reason: string;
  metadataOnly?: boolean;
}

interface ExportedGap {
  key: string;
  stage: string;
  reason: string;
  objectKey?: string;
  retryable: boolean;
}

interface ExportPackage {
  schemaVersion: string;
  source: { entityId?: string; groupKey?: string; language?: string };
  collection: { runId: string; revision: number; retrievedAt: string; scope: Record<string, unknown> };
  objects: ExportedObject[];
  relationships: ExportedEdge[];
  coverage: {
    status: string;
    expectedAssignments: number;
    observedAssignments: number;
    metadataOnlyAssignments: number;
    assignmentsWithV4Metadata: number;
    confirmedCurrentAssignments: number;
    requiresAdminReview?: boolean;
    listsKnown: number;
    assignments: ExportedAssignment[];
  };
  gaps: ExportedGap[];
}

/* ── Labels ─────────────────────────────────────────────────────────── */

const TYPE_LABEL: Record<string, string> = {
  expenseGroup: 'Expense group', policy: 'Policy', expenseType: 'Expense type',
  paymentType: 'Payment type', attendeeType: 'Attendee type', form: 'Form',
  formField: 'Form field', list: 'List', listItem: 'List item',
};

const EDGE_LABEL: Record<string, string> = {
  groupPolicy: 'Policy', groupPaymentType: 'Payment type', groupAttendeeType: 'Attendee type',
  policyExpenseType: 'Expense type', policyReportForm: 'Report header form',
  expenseTypeEntryForm: 'Expense entry form', formField: 'Form field',
  fieldList: 'List binding', connectedFieldParent: 'Connected field',
};

type Tab = 'relationships' | 'tree' | 'coverage';

/* ── Small DOM helpers ──────────────────────────────────────────────── */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  // Text is always set as a text node: names come from the export file and may
  // contain anything, so they never go through innerHTML.
  if (text !== undefined) node.textContent = text;
  return node;
}

const pretty = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return '—';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
};

function formLabel(object: ExportedObject): string {
  return object.definition.formType === 'reportHeader' ? 'Report Header Form' : 'Expense Entry Form';
}

function fieldLabel(field: ExportedObject): string {
  const name = field.definition.fieldName ?? field.definition.Label ?? field.definition.label;
  if (name && name !== '<Unnamed>') return String(name);
  const id = field.sourceIds.fieldId ?? field.definition.fieldId ?? field.definition.Id;
  return id ? `${String(id)} (not enabled)` : 'Unnamed field';
}

function requiredLabel(value: unknown): string {
  if (value === true || value === 'Y' || value === 'true') return 'Yes';
  if (value === false || value === 'N' || value === 'false') return 'No';
  return '—';
}

/* ── The model built from one package ───────────────────────────────── */

class ExportModel {
  readonly objects = new Map<string, ExportedObject>();
  readonly root?: ExportedObject;
  readonly byType = new Map<string, ExportedObject[]>();
  private readonly outgoing = new Map<string, ExportedEdge[]>();
  private readonly incoming = new Map<string, ExportedEdge[]>();

  constructor(readonly pkg: ExportPackage) {
    for (const object of pkg.objects) this.objects.set(object.key, object);
    for (const edge of pkg.relationships) {
      if (!this.objects.has(edge.to)) continue;
      (this.outgoing.get(edge.from) ?? this.outgoing.set(edge.from, []).get(edge.from)!).push(edge);
      (this.incoming.get(edge.to) ?? this.incoming.set(edge.to, []).get(edge.to)!).push(edge);
    }
    this.root = pkg.objects.find(object => object.type === 'expenseGroup');
    for (const object of pkg.objects) {
      const bucket = this.byType.get(object.type) ?? [];
      bucket.push(object);
      this.byType.set(object.type, bucket);
    }
  }

  children(key: string, type?: string): ExportedObject[] {
    return (this.outgoing.get(key) ?? [])
      .filter(edge => !type || edge.type === type)
      .map(edge => this.objects.get(edge.to))
      .filter((object): object is ExportedObject => Boolean(object));
  }

  edgesFrom(key: string): ExportedEdge[] { return this.outgoing.get(key) ?? []; }
  edgesTo(key: string): ExportedEdge[] { return this.incoming.get(key) ?? []; }
  fields(formKey: string): ExportedObject[] { return this.children(formKey, 'formField'); }
  lists(fieldKey: string): ExportedObject[] { return this.children(fieldKey, 'fieldList'); }

  /** Sorted by name with numeric runs compared as numbers (`Policy 2` before `Policy 10`). */
  sorted(items: ExportedObject[]): ExportedObject[] {
    return [...items].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  }

  groups(): ExportedObject[] { return this.sorted(this.byType.get('expenseGroup') ?? []); }
  policies(): ExportedObject[] { return this.sorted(this.children(this.root?.key ?? '', 'groupPolicy')); }
  payments(): ExportedObject[] { return this.sorted(this.children(this.root?.key ?? '', 'groupPaymentType')); }
  attendees(): ExportedObject[] { return this.sorted(this.children(this.root?.key ?? '', 'groupAttendeeType')); }
  allLists(): ExportedObject[] { return this.sorted(this.byType.get('list') ?? []); }
}

/* ── Validation ─────────────────────────────────────────────────────── */

function parsePackage(text: string): ExportPackage {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('That file is not valid JSON.');
  }
  const pkg = data as Partial<ExportPackage>;
  // Fail with the reason rather than rendering an empty shell: a package from an
  // unrelated feature would otherwise look like a package with no objects.
  if (!pkg || typeof pkg !== 'object') throw new Error('The file does not contain a JSON object.');
  if (!Array.isArray(pkg.objects)) throw new Error('This is not a configuration export: it has no "objects" array.');
  if (!Array.isArray(pkg.relationships)) throw new Error('This is not a configuration export: it has no "relationships" array.');
  if (!pkg.coverage || typeof pkg.coverage !== 'object') throw new Error('This is not a configuration export: it has no "coverage" section.');
  return pkg as ExportPackage;
}

/* ── Rendering ──────────────────────────────────────────────────────── */

interface AppState {
  model: ExportModel | null;
  fileName: string | null;
  tab: Tab;
  category: 'policies' | 'payment' | 'attendee' | 'lists';
  selectedKey: string | null;
  query: string;
  open: Set<string>;
}

function renderApp(root: HTMLElement, state: AppState, update: (patch: Partial<AppState>) => void): void {
  root.replaceChildren();
  root.append(state.model ? renderWorkspace(state, update) : renderLanding(update));
}

function renderLanding(update: (patch: Partial<AppState>) => void): HTMLElement {
  const wrap = el('section', 'landing');
  wrap.append(el('h1', undefined, 'Configuration export viewer'));
  wrap.append(el('p', 'muted', 'Open a package produced by "Export JSON" in Expense Group Configuration. The file is read in this page and never uploaded.'));

  const drop = el('label', 'drop');
  const input = el('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.addEventListener('change', () => { const file = input.files?.[0]; if (file) void loadFile(file, update); });
  drop.append(input);
  drop.append(el('span', 'drop-title', 'Choose a .json package'));
  drop.append(el('span', 'muted', 'or drop one here'));
  drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', event => {
    event.preventDefault();
    drop.classList.remove('over');
    const file = event.dataTransfer?.files?.[0];
    if (file) void loadFile(file, update);
  });
  wrap.append(drop);
  return wrap;
}

/**
 * Where the last failed load should report itself. The viewer owns this instead
 * of reaching for `#viewer` by id, so it works in any host element (a test, or a
 * page that names its container differently).
 */
let errorHost: HTMLElement | null = null;

async function loadFile(file: File, update: (patch: Partial<AppState>) => void): Promise<void> {
  errorHost?.querySelector('.error')?.remove();
  try {
    const text = await file.text();
    const pkg = parsePackage(text);
    const model = new ExportModel(pkg);
    update({ model, fileName: file.name, selectedKey: model.root?.key ?? null, open: new Set(model.root ? [model.root.key] : []) });
  } catch (error) {
    if (!errorHost) return;
    const node = el('div', 'error', error instanceof Error ? error.message : String(error));
    node.setAttribute('role', 'alert');
    errorHost.prepend(node);
  }
}

function renderWorkspace(state: AppState, update: (patch: Partial<AppState>) => void): HTMLElement {
  const model = state.model!;
  const wrap = el('div', 'workspace');

  wrap.append(renderHeader(state, update));

  const tabs = el('nav', 'tabs');
  tabs.setAttribute('aria-label', 'Views');
  for (const [id, label] of [['relationships', 'Relationships'], ['tree', 'Tree'], ['coverage', 'Coverage']] as Array<[Tab, string]>) {
    const button = el('button', state.tab === id ? 'tab active' : 'tab', label);
    button.type = 'button';
    button.setAttribute('aria-pressed', String(state.tab === id));
    button.addEventListener('click', () => update({ tab: id }));
    tabs.append(button);
  }
  wrap.append(tabs);

  const split = el('div', 'split');
  const main = el('div', 'pane main');
  if (state.tab === 'relationships') main.append(renderRelationships(state, update));
  else if (state.tab === 'tree') main.append(renderTree(state, update));
  else main.append(renderCoverage(state, update));
  split.append(main);
  split.append(renderDetail(state, update));
  wrap.append(split);
  return wrap;
}

function renderHeader(state: AppState, update: (patch: Partial<AppState>) => void): HTMLElement {
  const pkg = state.model!.pkg;
  const header = el('header', 'bar');
  const info = el('div', 'grow');
  info.append(el('p', 'title', state.model!.root?.name ?? 'Unknown group'));
  info.append(el('p', 'muted small',
    `${state.fileName} · revision ${pkg.collection.revision} · retrieved ${new Date(pkg.collection.retrievedAt).toLocaleString()}`));
  header.append(info);

  const search = el('input', 'search');
  search.type = 'search';
  search.placeholder = 'Find name, code or ID';
  search.setAttribute('aria-label', 'Find configuration object');
  search.value = state.query;
  search.addEventListener('input', () => update({ query: search.value }));
  header.append(search);

  const clear = el('button', 'ghost', 'Open another');
  clear.type = 'button';
  clear.addEventListener('click', () => update({ model: null, fileName: null, selectedKey: null, query: '' }));
  header.append(clear);
  return header;
}

function matchesQuery(object: ExportedObject, query: string): boolean {
  if (!query) return true;
  const needle = query.toLowerCase();
  return object.name.toLowerCase().includes(needle)
    || Object.values(object.sourceIds).some(value => String(value).toLowerCase().includes(needle));
}

/* ── Relationships (mirrors the app's table) ────────────────────────── */

function renderRelationships(state: AppState, update: (patch: Partial<AppState>) => void): HTMLElement {
  const model = state.model!;
  const wrap = el('div', 'stack');

  const categories = el('nav', 'tabs sub');
  const groups: Array<['policies' | 'payment' | 'attendee' | 'lists', string, ExportedObject[]]> = [
    ['policies', 'Policies', model.policies()],
    ['payment', 'Payment Types', model.payments()],
    ['attendee', 'Attendee Types', model.attendees()],
    ['lists', 'Lists', model.allLists()],
  ];
  for (const [id, label, items] of groups) {
    const button = el('button', state.category === id ? 'tab active' : 'tab', `${label} (${items.length})`);
    button.type = 'button';
    button.addEventListener('click', () => update({ category: id }));
    categories.append(button);
  }
  wrap.append(categories);

  const current = groups.find(group => group[0] === state.category)!;
  const rows = current[2].filter(item => matchesQuery(item, state.query));
  if (!rows.length) {
    wrap.append(el('p', 'empty', state.query ? 'No objects match the search.' : 'No objects of this kind in the package.'));
    return wrap;
  }

  if (state.category === 'policies') wrap.append(renderPolicyTable(state, update, rows));
  else wrap.append(renderCategoryTable(state, update, rows));
  return wrap;
}

function renderPolicyTable(state: AppState, update: (patch: Partial<AppState>) => void, policies: ExportedObject[]): HTMLElement {
  const model = state.model!;
  const table = el('table', 'grid');
  table.setAttribute('aria-label', 'Policies');
  const head = el('thead');
  const headRow = el('tr');
  for (const label of ['Policy', 'Expense Types', 'Header Forms', 'Entry Forms']) headRow.append(el('th', undefined, label));
  head.append(headRow);
  table.append(head);
  const body = el('tbody');

  for (const policy of policies) {
    const assignments = model.pkg.coverage.assignments.filter(row => row.policyKey === policy.key);
    const headerForms = model.edgesFrom(policy.key).filter(edge => edge.type === 'policyReportForm').length;
    const entryForms = new Set(assignments.flatMap(row => row.formKeys)).size;
    const expanded = state.open.has(policy.key);

    const row = el('tr', policy.key === state.selectedKey ? 'selected' : '');
    const nameCell = el('td');
    const toggle = el('button', 'link caret', `${expanded ? '▾' : '▸'} ${policy.name}`);
    toggle.type = 'button';
    toggle.setAttribute('aria-expanded', String(expanded));
    toggle.addEventListener('click', () => {
      const open = new Set(state.open);
      if (open.has(policy.key)) open.delete(policy.key); else open.add(policy.key);
      update({ open, selectedKey: policy.key });
    });
    nameCell.append(toggle);
    row.append(nameCell);
    row.append(el('td', 'num', String(new Set(assignments.filter(a => a.expenseTypeKey).map(a => a.expenseTypeKey)).size)));
    row.append(el('td', 'num', String(headerForms)));
    row.append(el('td', 'num', String(entryForms)));
    body.append(row);

    if (expanded) {
      const detailRow = el('tr', 'expanded');
      const cell = el('td');
      cell.colSpan = 4;
      cell.append(renderAssignmentTable(state, update, policy));
      detailRow.append(cell);
      body.append(detailRow);
    }
  }
  table.append(body);
  return table;
}

function renderAssignmentTable(state: AppState, update: (patch: Partial<AppState>) => void, policy: ExportedObject): HTMLElement {
  const model = state.model!;
  const assignments = model.pkg.coverage.assignments.filter(row => row.policyKey === policy.key);
  const section = el('div', 'stack');

  // Report header rows have no expense type; they are listed separately so the
  // two kinds of assignment are not read as one table.
  const headerRows = assignments.filter(row => !row.expenseTypeKey);
  const typeRows = assignments.filter(row => row.expenseTypeKey);

  for (const [title, rows] of [['Report Header Forms', headerRows], ['Expense Types and Entry Forms', typeRows]] as const) {
    if (!rows.length) continue;
    const block = el('section', 'stack');
    block.append(el('h4', undefined, `${title} (${rows.length})`));
    const table = el('table', 'grid nested');
    table.setAttribute('aria-label', title);
    const head = el('thead');
    const headRow = el('tr');
    const columns = title === 'Report Header Forms' ? ['Header Form', 'Status'] : ['Expense Type', 'Entry Form', 'Fields', 'Status'];
    for (const label of columns) headRow.append(el('th', undefined, label));
    head.append(headRow);
    table.append(head);
    const body = el('tbody');

    for (const row of rows) {
      const expenseType = row.expenseTypeKey ? model.objects.get(row.expenseTypeKey) : undefined;
      const form = row.formKeys.length ? model.objects.get(row.formKeys[0]) : undefined;
      const tr = el('tr', form && form.key === state.selectedKey ? 'selected' : '');
      if (title !== 'Report Header Forms') {
        const cell = el('td');
        if (expenseType) {
          const button = el('button', 'link', expenseType.name);
          button.type = 'button';
          button.addEventListener('click', () => update({ selectedKey: expenseType.key }));
          cell.append(button);
          cell.append(el('div', 'mono muted tiny', Object.values(expenseType.sourceIds).join(' · ')));
        } else {
          cell.append(el('span', 'muted', '—'));
        }
        tr.append(cell);
      }
      const formCell = el('td');
      if (form) {
        const button = el('button', 'link', form.name);
        button.type = 'button';
        button.addEventListener('click', () => update({ selectedKey: form.key }));
        formCell.append(button);
      } else {
        formCell.append(el('span', 'muted', row.metadataOnly ? 'Form ID unavailable' : 'Not retrieved'));
      }
      tr.append(formCell);
      if (title !== 'Report Header Forms') {
        tr.append(el('td', 'num', form ? String(laidOutFields(model.fields(form.key)).length) : '—'));
      }
      const statusCell = el('td', 'muted small');
      statusCell.append(el('span', `badge ${row.status}`, row.status));
      statusCell.append(el('div', 'tiny', row.reason));
      tr.append(statusCell);
      body.append(tr);
    }
    table.append(body);
    block.append(table);
    section.append(block);
  }

  if (!assignments.length) section.append(el('p', 'muted small', 'No assignments recorded for this policy.'));
  return section;
}

function renderCategoryTable(state: AppState, update: (patch: Partial<AppState>) => void, items: ExportedObject[]): HTMLElement {
  const model = state.model!;
  const isList = state.category === 'lists';
  const table = el('table', 'grid');
  table.setAttribute('aria-label', isList ? 'Lists' : 'Configuration objects');
  const head = el('thead');
  const headRow = el('tr');
  for (const label of isList ? ['List', 'References', 'Status'] : ['Name', 'Code / ID', 'Status']) headRow.append(el('th', undefined, label));
  head.append(headRow);
  table.append(head);
  const body = el('tbody');

  for (const item of items) {
    const tr = el('tr', item.key === state.selectedKey ? 'selected' : '');
    const nameCell = el('td');
    const button = el('button', 'link', item.name);
    button.type = 'button';
    button.addEventListener('click', () => update({ selectedKey: item.key }));
    nameCell.append(button);
    tr.append(nameCell);
    if (isList) {
      const references = model.edgesTo(item.key).filter(edge => edge.type === 'fieldList').length;
      tr.append(el('td', 'num', String(references)));
    } else {
      tr.append(el('td', 'mono muted tiny', Object.values(item.sourceIds).join(' · ')));
    }
    tr.append(el('td', 'muted small', item.status));
    body.append(tr);
  }
  table.append(body);
  return table;
}

/* ── Tree ───────────────────────────────────────────────────────────── */

function renderTree(state: AppState, update: (patch: Partial<AppState>) => void): HTMLElement {
  const model = state.model!;
  const wrap = el('div', 'tree');
  wrap.setAttribute('role', 'tree');
  wrap.setAttribute('aria-label', 'Configuration tree');

  const visit = (object: ExportedObject, depth: number, parent: HTMLElement): void => {
    const node = el('div', 'tree-node');
    node.style.setProperty('--depth', String(depth));
    const row = el('div', 'tree-row');
    if (object.key === state.selectedKey) row.classList.add('selected');

    // A form's fields and a policy's expense types are the two levels worth
    // expanding by default; everything else starts closed so a 1096-object
    // package does not open as a wall of text.
    const children = treeChildren(model, object);
    const expandable = children.length > 0;
    const expanded = state.open.has(object.key);
    if (expandable) {
      const toggle = el('button', 'caret', expanded ? '▾' : '▸');
      toggle.type = 'button';
      toggle.setAttribute('aria-label', `${expanded ? 'Collapse' : 'Expand'} ${object.name}`);
      toggle.addEventListener('click', event => {
        event.stopPropagation();
        const open = new Set(state.open);
        if (open.has(object.key)) open.delete(object.key); else open.add(object.key);
        update({ open });
      });
      row.append(toggle);
    } else {
      row.append(el('span', 'caret-spacer'));
    }

    const button = el('button', 'link grow', object.name);
    button.type = 'button';
    button.addEventListener('click', () => update({ selectedKey: object.key }));
    row.append(button);
    row.append(el('span', 'badge muted tiny', TYPE_LABEL[object.type] ?? object.type));
    if (object.status !== 'resolved') row.append(el('span', `badge ${object.status} tiny`, object.status));

    node.append(row);
    if (expandable && expanded) {
      const childWrap = el('div', 'tree-children');
      childWrap.setAttribute('role', 'group');
      for (const child of children) visit(child, depth + 1, childWrap);
      node.append(childWrap);
    }
    parent.append(node);
  };

  if (model.root) visit(model.root, 0, wrap);
  else wrap.append(el('p', 'empty', 'This package has no expense group object.'));
  return wrap;
}

/**
 * Which objects hang under one node in the tree. The categories are inserted as
 * synthetic groups so a policy's 35 expense types and 8 payment types do not sit
 * in one flat list.
 */
function treeChildren(model: ExportModel, object: ExportedObject): ExportedObject[] {
  if (object.type === 'expenseGroup') return model.policies();
  if (object.type === 'policy') {
    const types = model.sorted(model.children(object.key, 'policyExpenseType'));
    const forms = model.edgesFrom(object.key).filter(edge => edge.type === 'policyReportForm')
      .map(edge => model.objects.get(edge.to)).filter((item): item is ExportedObject => Boolean(item));
    return [...forms, ...types];
  }
  if (object.type === 'expenseType') {
    return model.edgesFrom(object.key).filter(edge => edge.type === 'expenseTypeEntryForm')
      .map(edge => model.objects.get(edge.to)).filter((item): item is ExportedObject => Boolean(item));
  }
  if (object.type === 'form') return laidOutFields(model.fields(object.key));
  if (object.type === 'formField') return model.lists(object.key);
  return [];
}

/* ── Coverage and gaps ──────────────────────────────────────────────── */

function renderCoverage(state: AppState, update: (patch: Partial<AppState>) => void): HTMLElement {
  const model = state.model!;
  const coverage = model.pkg.coverage;
  const wrap = el('div', 'stack');

  const summary = el('div', 'counters');
  const counters: Array<[string, string]> = [
    ['Status', coverage.status === 'partial' ? 'Partial' : 'Retrieved within scope'],
    ['Expected assignments', String(coverage.expectedAssignments)],
    ['Observed', String(coverage.observedAssignments)],
    ['Metadata only', String(coverage.metadataOnlyAssignments)],
    ['With v4 metadata', String(coverage.assignmentsWithV4Metadata)],
    ['Confirmed current', String(coverage.confirmedCurrentAssignments)],
    ['Lists known', String(coverage.listsKnown)],
    ['Gaps', String(model.pkg.gaps.length)],
  ];
  for (const [label, value] of counters) {
    const cell = el('div', 'counter');
    cell.append(el('span', 'muted tiny', label));
    cell.append(el('span', 'counter-value', value));
    summary.append(cell);
  }
  wrap.append(summary);

  if (coverage.requiresAdminReview) {
    wrap.append(el('p', 'note', 'Observed assignments come from sample reports and require verification against the current administrative configuration.'));
  }

  const gapRows = model.pkg.gaps.filter(gap => !state.query || gap.reason.toLowerCase().includes(state.query.toLowerCase()) || gap.stage.toLowerCase().includes(state.query.toLowerCase()));
  wrap.append(el('h3', undefined, `Dependency gaps (${gapRows.length})`));
  if (!gapRows.length) {
    wrap.append(el('p', 'empty', state.query ? 'No gaps match the search.' : 'No dependency gaps recorded.'));
  } else {
    const table = el('table', 'grid');
    table.setAttribute('aria-label', 'Dependency gaps');
    const head = el('thead');
    const headRow = el('tr');
    for (const label of ['Stage', 'Reason', 'Retryable', 'Object']) headRow.append(el('th', undefined, label));
    head.append(headRow);
    table.append(head);
    const body = el('tbody');
    for (const gap of gapRows) {
      const tr = el('tr');
      tr.append(el('td', 'small', gap.stage));
      tr.append(el('td', 'small', gap.reason));
      tr.append(el('td', 'small muted', gap.retryable ? 'Yes' : 'No'));
      const objectCell = el('td');
      const object = gap.objectKey ? model.objects.get(gap.objectKey) : undefined;
      if (object) {
        const button = el('button', 'link', object.name);
        button.type = 'button';
        button.addEventListener('click', () => update({ selectedKey: object.key }));
        objectCell.append(button);
      } else {
        objectCell.append(el('span', 'muted', '—'));
      }
      tr.append(objectCell);
      body.append(tr);
    }
    table.append(body);
    wrap.append(table);
  }
  return wrap;
}

/* ── Detail pane ────────────────────────────────────────────────────── */

function renderDetail(state: AppState, update: (patch: Partial<AppState>) => void): HTMLElement {
  const model = state.model!;
  const aside = el('aside', 'pane detail');
  aside.setAttribute('aria-label', 'Object details');
  const object = state.selectedKey ? model.objects.get(state.selectedKey) : undefined;
  if (!object) {
    aside.append(el('p', 'empty', 'Select an object to see its definition.'));
    return aside;
  }

  const head = el('div', 'detail-head');
  head.append(el('span', 'muted tiny', TYPE_LABEL[object.type] ?? object.type));
  head.append(el('h3', undefined, object.name));
  head.append(el('span', `badge ${object.status}`, object.status));
  head.append(el('p', 'mono muted tiny', Object.values(object.sourceIds).join(' · ') || 'No source ID'));
  aside.append(head);

  if (object.type === 'form') {
    const fields = laidOutFields(model.fields(object.key));
    const hidden = model.fields(object.key).length - fields.length;
    aside.append(el('p', 'muted small', `${formLabel(object)} · ${fields.length} fields on the layout`));
    aside.append(renderFieldTable(model, fields, hidden, update));
  } else if (object.type === 'formField') {
    aside.append(renderFieldDetail(object, model));
  } else {
    const related = model.edgesFrom(object.key).filter(edge => edge.type !== 'formField');
    if (related.length) {
      const block = el('section', 'stack');
      block.append(el('h4', undefined, 'Related configuration'));
      for (const edge of related) {
        const target = model.objects.get(edge.to);
        if (!target) continue;
        const row = el('button', 'related');
        row.type = 'button';
        row.append(el('span', 'muted tiny', EDGE_LABEL[edge.type] ?? edge.type));
        row.append(el('span', undefined, target.name));
        row.addEventListener('click', () => update({ selectedKey: target.key }));
        block.append(row);
      }
      aside.append(block);
    }
    const incoming = model.edgesTo(object.key);
    if (incoming.length) {
      const block = el('section', 'stack');
      block.append(el('h4', undefined, 'Used by'));
      for (const edge of incoming.slice(0, 20)) {
        const source = model.objects.get(edge.from);
        if (!source) continue;
        const row = el('button', 'related');
        row.type = 'button';
        row.append(el('span', 'muted tiny', EDGE_LABEL[edge.type] ?? edge.type));
        row.append(el('span', undefined, source.name));
        row.addEventListener('click', () => update({ selectedKey: source.key }));
        block.append(row);
      }
      aside.append(block);
    }
  }

  aside.append(renderDefinition(object.definition, 'Definition'));
  return aside;
}

function renderFieldTable(model: ExportModel, fields: ExportedObject[], hidden: number, update: (patch: Partial<AppState>) => void): HTMLElement {
  const wrap = el('div', 'table-scroll');
  const table = el('table', 'grid fields');
  table.setAttribute('aria-label', 'Form fields');
  const head = el('thead');
  const headRow = el('tr');
  for (const label of ['Seq', 'Name', 'Label', 'ID', 'Control', 'Type', 'Default', 'Max', 'Req', 'List']) headRow.append(el('th', undefined, label));
  head.append(headRow);
  table.append(head);
  const body = el('tbody');
  for (const field of fields) {
    const tr = el('tr');
    tr.append(el('td', 'num', String(fieldSequence(field) ?? '')));
    const nameCell = el('td');
    const button = el('button', 'link', fieldLabel(field));
    button.type = 'button';
    button.addEventListener('click', () => update({ selectedKey: field.key }));
    nameCell.append(button);
    tr.append(nameCell);
    tr.append(el('td', 'muted small', pretty(field.definition.Label ?? field.definition.label)));
    tr.append(el('td', 'mono tiny', pretty(field.sourceIds.fieldId ?? field.definition.fieldId)));
    tr.append(el('td', 'muted small', pretty(field.definition.controlType)));
    tr.append(el('td', 'muted small', pretty(field.definition.dataType)));
    tr.append(el('td', 'muted small', pretty(fieldDefault(field))));
    tr.append(el('td', 'num muted small', pretty(field.definition.maximumLength)));
    tr.append(el('td', 'muted small', requiredLabel(field.definition.isRequired)));
    const listCell = el('td');
    for (const list of model.lists(field.key)) {
      const button = el('button', 'link', list.name);
      button.type = 'button';
      button.addEventListener('click', () => update({ selectedKey: list.key }));
      listCell.append(button);
    }
    if (!listCell.childElementCount) listCell.append(el('span', 'muted', '—'));
    tr.append(listCell);
    body.append(tr);
  }
  table.append(body);
  wrap.append(table);
  if (hidden > 0) {
    wrap.append(el('p', 'muted tiny', `${hidden} field${hidden === 1 ? '' : 's'} without a sequence ${hidden === 1 ? 'is' : 'are'} not shown; ${hidden === 1 ? 'it is' : 'they are'} in the package.`));
  }
  return wrap;
}

function renderFieldDetail(field: ExportedObject, model: ExportModel): HTMLElement {
  const block = el('section', 'stack');
  block.append(el('h4', undefined, 'Field'));
  const rows: Array<[string, string]> = [
    ['Name', pretty(field.definition.fieldName)],
    ['Label', pretty(field.definition.Label ?? field.definition.label)],
    ['Field ID', pretty(field.sourceIds.fieldId)],
    ['Control type', pretty(field.definition.controlType)],
    ['Data type', pretty(field.definition.dataType)],
    ['Default value', pretty(fieldDefault(field))],
    ['Max length', pretty(field.definition.maximumLength)],
    ['Required', requiredLabel(field.definition.isRequired)],
    ['Sequence', pretty(field.definition.fieldSequence ?? field.definition.Sequence)],
    ['List level', pretty(field.definition.listLevel)],
    ['External list', pretty(field.definition.isExternalList)],
  ];
  const list = el('dl', 'fields-list');
  for (const [label, value] of rows) {
    if (value === '—') continue;
    list.append(el('dt', 'muted small', label));
    list.append(el('dd', 'small', value));
  }
  block.append(list);
  const lists = model.lists(field.key);
  if (lists.length) block.append(el('p', 'muted small', `Bound to ${lists.map(item => item.name).join(', ')}.`));
  return block;
}

function renderDefinition(definition: Record<string, unknown>, label: string): HTMLElement {
  const entries = Object.entries(definition).filter(([, value]) => value !== undefined && value !== null && value !== '');
  const details = el('details', 'definition');
  details.append(el('summary', undefined, `${label} (${entries.length})`));
  if (!entries.length) {
    details.append(el('p', 'muted small', 'Nothing recorded.'));
    return details;
  }
  const list = el('dl', 'fields-list');
  for (const [key, value] of entries) {
    list.append(el('dt', 'muted small', key));
    list.append(el('dd', 'mono tiny', pretty(value)));
  }
  details.append(list);
  return details;
}

/* ── Boot ───────────────────────────────────────────────────────────── */

export function mount(root: HTMLElement): void {
  errorHost = root;
  const state: AppState = {
    model: null, fileName: null, tab: 'relationships', category: 'policies',
    selectedKey: null, query: '', open: new Set(),
  };
  const update = (patch: Partial<AppState>): void => {
    Object.assign(state, patch);
    renderApp(root, state, update);
  };
  renderApp(root, state, update);
}
