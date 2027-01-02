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
import { Properties } from './properties';
import { resizeColumns, type ColumnWidths } from './columnResize';
import { fieldColumns, fieldDefault, fieldSequence, laidOutFields } from '../src/shared/fieldLayout';

import { policyCounts, relationshipsOf, statusFor, type Assignment } from '../src/components/configurationRelationshipsModel';
import { environmentLabel } from '../src/shared/configurationFileName';
import type { ConfigObject, ConfigEdge, ConfigGap } from '../src/configurationExportTypes';

interface ExportPackage {
  source: { entityId?: string };
  objects: ConfigObject[];
  relationships: ConfigEdge[];
  coverage: { status: string; expectedAssignments: number; observedAssignments: number };
  gaps: ConfigGap[];
}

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

/* ── Small DOM helpers ──────────────────────────────────────────────── */

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  // Text is always set as a text node: names come from the export file and may
  // contain anything, so they never go through innerHTML.
  if (text !== undefined) node.textContent = text;
  return node;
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

function renderLanding(root: HTMLElement): HTMLElement {
  const wrap = el('section', 'landing');
  wrap.append(el('h1', undefined, 'Configuration export viewer'));
  wrap.append(el('p', 'muted', 'Open a package produced by "Export JSON" in Expense Group Configuration. The file is read in this page and never uploaded.'));

  const drop = el('label', 'drop');
  const input = el('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.addEventListener('change', () => { const file = input.files?.[0]; if (file) void loadFile(file, root); });
  drop.append(input);
  drop.append(el('span', 'drop-title', 'Choose a .json package'));
  drop.append(el('span', 'muted', 'or drop one here'));
  drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', event => {
    event.preventDefault();
    drop.classList.remove('over');
    const file = event.dataTransfer?.files?.[0];
    if (file) void loadFile(file, root);
  });
  wrap.append(drop);
  return wrap;
}

async function loadFile(file: File, root: HTMLElement): Promise<void> {
  root.querySelector('.error')?.remove();
  try {
    const pkg = parsePackage(await file.text());
    new Workspace(root, pkg).render();
  } catch (error) {
    const message = error instanceof Error && /^(That file|The file|This is not)/.test(error.message)
      ? error.message : 'Unable to read this configuration export.';
    const node = el('div', 'error', message);
    node.setAttribute('role', 'alert');
    root.prepend(node);
  }
}

export function mount(root: HTMLElement): void {
  root.replaceChildren(renderLanding(root));
}


const views = ['Policies', 'Expense Types', 'Forms & Fields', 'Payment Types', 'Attendee Types', 'Lists'] as const;
const formTypes = ['All forms', 'Expense Entry Forms', 'Report Header Forms'];
type View = typeof views[number] | 'Tree' | 'Coverage';
interface Page {
  view: View;
  query: string;
  policy?: ConfigObject;
  status?: string;
  form?: ConfigObject;
  formType?: 'reportHeader' | 'expenseEntry';
  selected?: ConfigObject;
  sort?: number;
  descending?: boolean;
  scroll?: number;
}
interface Row {
  object: ConfigObject;
  values: string[];
  links?: Record<number, ConfigObject[]>;
}

function button(text: string, click: () => void, style = 'ghost'): HTMLButtonElement {
  const node = el('button', style, text);
  node.type = 'button';
  node.onclick = click;
  return node;
}

const quickIcons = {
  Expand: 'M9 4H4v5 M15 4h5v5 M4 15v5h5 M20 15v5h-5 M14 10l6-6 M10 14l-6 6',
  Restore: 'M4 9h5V4 M20 9h-5V4 M4 15h5v5 M20 15h-5v5 M20 4l-5 5 M4 20l5-5',
  Close: 'M5 5l14 14M19 5L5 19',
};

function quickButton(action: keyof typeof quickIcons, click: () => void) {
  const node = button('', click, 'quick-icon');
  const ns = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(ns, 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  icon.append(path);
  node.append(icon);
  const update = (label: keyof typeof quickIcons) => {
    node.title = label;
    node.setAttribute('aria-label', label);
    path.setAttribute('d', quickIcons[label]);
  };
  update(action);
  return { node, update };
}

function select(label: string, items: string[], index: number, change: (index: number) => void) {
  const node = el('select');
  node.setAttribute('aria-label', label);
  items.forEach(item => node.append(el('option', '', item)));
  node.selectedIndex = index;
  node.onchange = () => change(node.selectedIndex);
  return node;
}

function badge(status: string) {
  return el('span', 'badge ' + (status === 'Used' ? 'used' : status === 'Field match only' ? 'match' : ''), status);
}

function properties(rows: [string, string][]) {
  const list = el('dl');
  for (const [label, value] of rows) list.append(el('dt', '', label), el('dd', '', value));
  return list;
}

function detailCard(title: string, open = true) {
  const card = el('details', 'detail-card');
  card.open = open;
  card.append(el('summary', '', title));
  return card;
}

class Workspace {
  private readonly model: ReturnType<typeof relationshipsOf>;
  private readonly display: Properties;
  private readonly pageHistory: Page[] = [];
  private page: Page = { view: 'Expense Types', query: '' };
  private expanded = false;
  private rows: Row[] = [];
  private columns: string[] = [];
  private pane = el('section', 'pane');
  private split = el('div', 'split');
  private table = el('div', 'table-scroll');
  private readonly fields = new Map<string, ConfigObject[]>();
  private readonly counts: Record<typeof views[number], number>;
  private readonly columnWidths = new Map<View | 'Fields', ColumnWidths>();

  constructor(private readonly root: HTMLElement, private readonly pkg: ExportPackage) {
    this.model = relationshipsOf(pkg);
    this.display = new Properties(pkg.objects);
    this.page.policy = this.model.policies[0];
    for (const form of pkg.objects.filter(item => item.type === 'form')) {
      this.fields.set(form.key, laidOutFields(this.model.fields(form.key)));
    }
    // Count objects across the group, independent of the current policy or search.
    this.counts = {
      Policies: this.model.policies.length,
      'Expense Types': policyCounts([...this.model.assignments.values()].flat()).expenseTypes,
      'Forms & Fields': this.fields.size,
      'Payment Types': this.model.payments.length,
      'Attendee Types': this.model.attendees.length,
      Lists: this.model.allLists.length,
    };
  }

  private navigate(view: View, form?: ConfigObject, selected?: ConfigObject) {
    this.page.scroll = this.table.scrollTop;
    // Tab changes reset the trail. A linked object keeps the previous page for Back.
    this.pageHistory.push(this.page);
    this.page = { view, form, selected, query: '', policy: this.page.policy };
    this.expanded = false;
    this.render();
  }

  private back() {
    this.page = this.pageHistory.pop()!;
    this.expanded = false;
    this.render();
  }

  private open(object: ConfigObject) {
    if (object.type === 'form') this.navigate('Forms & Fields', object);
    else if (object.type === 'list') this.navigate('Lists', undefined, object);
    else this.inspect(object);
  }

  private link(object: ConfigObject) {
    return button(this.display.name(object), () => this.open(object), 'link');
  }

  render() {
    const { root } = this.model;
    const wrap = el('main', 'workspace');
    const head = el('header', 'bar');
    const title = el('div', 'grow');
    title.append(el('div', 'muted small', 'Expense Group Configuration'),
      el('h1', '', root ? this.display.name(root) : 'Expense group'));
    head.append(title, el('span', 'environment', environmentLabel(this.pkg.source?.entityId)));
    if (root) head.append(button('Group details', () => this.inspect(root), 'ghost primary'));
    head.append(button('Open another', () => mount(this.root)));
    const nav = el('nav', 'tabs');
    nav.setAttribute('aria-label', 'Configuration');
    for (const view of views) {
      const item = button(`${view} (${this.counts[view]})`, () => {
        this.pageHistory.length = 0;
        this.page = { view, policy: this.page.policy, query: '' };
        this.expanded = false;
        this.render();
      }, 'tab');
      item.setAttribute('aria-pressed', String(view === this.page.view));
      nav.append(item);
    }
    const more = el('details', 'more');
    more.append(el('summary', '', 'Run details'), button('Tree', () => this.navigate('Tree')),
      button('Coverage', () => this.navigate('Coverage')));
    nav.append(more);
    this.split = el('div', 'split');
    this.pane = el('section', 'pane');
    this.table = el('div', 'table-scroll');
    this.table.tabIndex = 0;
    this.split.append(this.pane);
    wrap.append(head, nav, this.split);
    this.root.replaceChildren(wrap);
    this.rows = [];
    this.renderPane();
    this.inspect(this.page.selected);
    this.table.scrollTop = this.page.scroll ?? 0;
  }

  private renderPane() {
    const page = this.page;
    const toolbar = el('div', 'toolbar');
    if (this.pageHistory.length) toolbar.append(button('Back', () => this.back(), 'ghost primary'));
    const title = page.form ? this.display.name(page.form) : page.view;
    toolbar.append(el('h2', 'grow', title));
    this.pane.append(toolbar, this.table);
    if (page.view === 'Coverage') {
      this.coverage();
      return;
    }
    if (page.view === 'Tree') {
      this.tree();
      return;
    }
    if (page.view === 'Expense Types') {
      const policies = this.model.policies;
      if (policies.length > 1) toolbar.append(select('Policy', policies.map(item => this.display.name(item)),
        policies.indexOf(page.policy!), index => {
          page.policy = policies[index];
          this.refresh();
        }));
      const statuses = ['All form statuses', 'Used', 'Field match only', 'Not retrieved'];
      toolbar.append(select('Filter by form status', statuses, statuses.indexOf(page.status ?? statuses[0]), index => {
        page.status = index ? statuses[index] : undefined;
        this.refresh();
      }));
    }
    if (page.view === 'Forms & Fields' && !page.form) {
      const kinds = [undefined, 'expenseEntry', 'reportHeader'] as const;
      toolbar.append(select('Form type', formTypes, kinds.indexOf(page.formType), index => {
        page.formType = kinds[index];
        this.refresh();
      }));
    }
    const search = el('input', 'search');
    search.type = 'search';
    search.placeholder = page.form ? 'Search fields' : ['Policies', 'Lists', 'Forms & Fields'].includes(page.view)
      ? 'Search name' : 'Search name or code';
    search.setAttribute('aria-label', 'Search ' + (page.form ? 'fields' : page.view));
    search.value = page.query;
    search.oninput = () => {
      page.query = search.value;
      this.refresh();
    };
    toolbar.append(search);
    if (page.form) {
      const info = el('div', 'form-info');
      info.append(el('span', 'muted', page.form.definition.formType === 'reportHeader' ? 'Header form' : 'Entry form'),
        button('Form details', () => this.inspect(page.form!), 'ghost primary'));
      toolbar.after(info);
    }
    this.renderRows();
  }

  private refresh() {
    this.renderRows();
    this.table.scrollTop = 0;
    this.inspect(undefined);
  }

  private expenseRow(row: Assignment): Row {
    const type = row.expenseType!;
    const display = this.display;
    return {
      object: type,
      values: [display.name(type), display.code(type), display.text(type.definition.spendCategoryName, '—', true),
        display.text(type.definition.parentName, '—', true), row.form ? this.display.name(row.form) : '—', statusFor(row)],
      links: row.form ? { 4: [row.form] } : {},
    };
  }

  private fieldRow(field: ConfigObject): Row {
    const columns = fieldColumns(field);
    const lists = this.model.lists(field.key);
    const text = (value: unknown) => this.display.text(value, '—', true);
    return {
      object: field,
      values: [text(fieldSequence(field)), this.display.name(field), text(columns.label), text(columns.fieldId),
        text(columns.control), text(columns.type), text(columns.defaultValue), text(columns.maximumLength),
        columns.required, lists.map(list => this.display.name(list)).join(', ') ||
          (field.definition.isExternalList === true ? 'External list' : '—')],
      links: lists.length ? { 9: lists } : {},
    };
  }

  private getRows(): Row[] {
    const { view, policy, form, status } = this.page;
    if (view === 'Expense Types') {
      this.columns = ['Name', 'Code', 'Category', 'Parent', 'Entry Form', 'Form Status'];
      return (this.model.assignments.get(policy?.key ?? '') ?? [])
        .filter(row => row.expenseType && row.expenseType.definition.isCategory !== true && (!status || statusFor(row) === status))
        .map(row => this.expenseRow(row));
    }
    if (form) {
      this.columns = ['Seq', 'Name', 'Label', 'Field ID', 'Control', 'Type', 'Default Value', 'Max Length', 'Required', 'List Name'];
      return (this.fields.get(form.key) ?? []).map(field => this.fieldRow(field));
    }
    if (view === 'Forms & Fields') {
      this.columns = ['Name', 'Form Type'];
      return this.pkg.objects.filter(item => item.type === 'form' &&
        (!this.page.formType || (item.definition.formType ?? 'expenseEntry') === this.page.formType)).map(object => ({
        object, values: [this.display.name(object), object.definition.formType === 'reportHeader' ? 'Header' : 'Entry'],
      }));
    }
    if (view === 'Policies') {
      this.columns = ['Name', 'Expense Types', 'Header Forms', 'Entry Forms'];
      return this.model.policies.map(object => {
        const counts = policyCounts(this.model.assignments.get(object.key) ?? []);
        return { object, values: [this.display.name(object), String(counts.expenseTypes),
          String(counts.headerForms), String(counts.entryForms)] };
      });
    }
    if (view === 'Lists') {
      this.columns = ['Name', 'Levels', 'References'];
      return this.model.allLists.map(object => ({
        object, values: [this.display.name(object), this.display.text(object.definition.levelCount),
          String(this.model.usage.get(object.key)?.length ?? 0)],
      }));
    }
    this.columns = ['Name', 'Code'];
    const types = view === 'Payment Types' ? this.model.payments : this.model.attendees;
    return types.map(object => ({
      object, values: [this.display.name(object), this.display.code(object)],
    }));
  }

  private renderRows() {
    const page = this.page;
    const query = page.query.trim().toLowerCase();
    const sort = page.sort ?? 0;
    this.rows = this.getRows().filter(row => row.values.some(value => value.toLowerCase().includes(query)))
      .sort((a, b) => a.values[sort].localeCompare(b.values[sort], 'en', { numeric: true }) * (page.descending ? -1 : 1));
    const table = el('table');
    const head = table.createTHead().insertRow();
    this.columns.forEach((label, index) => {
      const th = el('th');
      th.scope = 'col';
      if (index === sort) th.setAttribute('aria-sort', page.descending ? 'descending' : 'ascending');
      th.append(button(label, () => {
        page.descending = page.sort === index && !page.descending;
        page.sort = index;
        this.renderRows();
        this.inspect(page.selected);
        this.table.querySelectorAll<HTMLButtonElement>('th button')[index]?.focus();
      }, 'sort'));
      head.append(th);
    });
    const body = table.createTBody();
    for (const row of this.rows) {
      const tr = body.insertRow();
      row.values.forEach((value, index) => {
        const cell = tr.insertCell();
        if (['Code', 'Field ID'].includes(this.columns[index])) cell.className = 'code';
        const links = row.links?.[index] ?? (this.columns[index] === 'Name' ? [row.object] : undefined);
        if (links) cell.append(...links.map(item => this.link(item)));
        else if (this.columns[index] === 'Form Status') cell.append(badge(value));
        else cell.textContent = value;
      });
    }
    this.table.replaceChildren(table);
    const key = page.form ? 'Fields' : page.view;
    const widths = this.columnWidths.get(key) ?? { initial: [], changes: new Map<number, number>() };
    this.columnWidths.set(key, widths);
    resizeColumns(table, this.columns, widths);
    if (!this.rows.length) this.table.append(el('p', 'empty', 'No matching records'));
  }

  private inspect(object?: ConfigObject) {
    this.page.selected = object;
    this.split.querySelector('aside')?.remove();
    const items = [...new Set(this.rows.map(row => row.object))];
    const index = object ? items.indexOf(object) : -1;
    const trs = this.table.querySelectorAll('tbody tr');
    trs.forEach((row, i) => row.classList.toggle('selected', this.rows[i].object === object));
    if (!object) this.expanded = false;
    this.split.classList.toggle('with-detail', !!object);
    this.split.classList.toggle('expanded', this.expanded);
    if (!object) return;
    const aside = el('aside', 'pane');
    const controls = el('div', 'toolbar');
    controls.append(el('strong', 'grow', 'Quick View'));
    if (index >= 0) {
      const prev = button('‹', () => this.inspect(items[index - 1]));
      const next = button('›', () => this.inspect(items[index + 1]));
      prev.setAttribute('aria-label', 'Previous');
      next.setAttribute('aria-label', 'Next');
      prev.disabled = index === 0;
      next.disabled = index === items.length - 1;
      controls.append(prev, el('span', 'muted', (index + 1) + ' / ' + items.length), next);
    }
    const expand = quickButton(this.expanded ? 'Restore' : 'Expand', () => {
      this.expanded = !this.expanded;
      this.split.classList.toggle('expanded', this.expanded);
      expand.update(this.expanded ? 'Restore' : 'Expand');
    });
    expand.node.classList.add('quick-expand');
    const close = quickButton('Close', () => this.inspect(undefined));
    controls.append(expand.node, close.node);
    const content = el('div', 'detail-scroll');
    const title = el('header', 'detail-title');
    title.append(el('div', 'muted small', TYPE_LABEL[object.type]), el('h2', '', this.display.name(object)));
    content.append(title);
    this.details(content, object);
    aside.append(controls, content);
    this.split.append(aside);
    if (index >= 0 && !this.expanded) {
      const row = trs[this.rows.findIndex(item => item.object === object)];
      row?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
  }

  private details(content: HTMLElement, object: ConfigObject) {
    const data = object.definition;
    const rows = this.display.entries(data).filter(([label, value]) => {
      if ((object.type === 'policy' || object.type === 'attendeeType') && label === 'Status') return false;
      if (object.type === 'formField' && label.startsWith('Default Value')) return false;
      return !label.endsWith('Name') || value !== this.display.name(object);
    });
    if (object.type === 'formField') {
      const fieldId = this.display.text(fieldColumns(object).fieldId, '', true);
      if (fieldId) rows.unshift(['Field ID', fieldId]);
      const value = this.display.text(fieldDefault(object), '', true);
      // A default can contain a code, a display value and a list item ID.
      // Show the effective value once, using the shared form layout rules.
      if (value) rows.unshift(['Default value', value]);
    }
    if (object.type === 'paymentType' && !rows.some(([label]) => label === 'Code')) {
      rows.unshift(['Code', this.display.code(object)]);
    }
    if (rows.length) {
      const details = detailCard('Details');
      details.append(properties(rows));
      content.append(details);
    }
    const related = detailCard('Relationships');
    const links = this.pkg.relationships.filter(edge => edge.from === object.key || edge.to === object.key);
    for (const edge of links) {
      const outgoing = edge.from === object.key;
      const item = this.model.objects.get(outgoing ? edge.to : edge.from);
      if (!item || edge.type === 'formField' && outgoing) continue;
      if (object.type === 'expenseType' && edge.policyKey && edge.policyKey !== this.page.policy?.key) continue;
      if (edge.type === 'listItemMembership' && outgoing) continue;
      const line = el('div', 'association');
      line.append(el('span', 'muted', outgoing ? EDGE_LABEL[edge.type] ?? TYPE_LABEL[item.type] : TYPE_LABEL[item.type]),
        this.link(item));
      if (edge.type === 'expenseTypeEntryForm') {
        line.append(badge(statusFor({ policy: this.page.policy!, form: outgoing ? item : object, edge })));
      }
      related.append(line);
    }
    if (related.childElementCount > 1) content.append(related);
    if (object.type === 'list') {
      const items = this.pkg.relationships.filter(edge => edge.from === object.key && edge.type === 'listItemMembership')
        .map(edge => this.model.objects.get(edge.to)).filter((item): item is ConfigObject => !!item);
      if (items.length) {
        const list = detailCard('List items (' + items.length + ')', false);
        list.ontoggle = () => {
          if (!list.open || list.childElementCount > 1) return;
          for (const item of items) {
            const line = el('div', 'association');
            line.append(el('span', 'muted', this.display.code(item)), this.link(item));
            list.append(line);
          }
        };
        content.append(list);
      }
    }
  }

  private coverage() {
    const { coverage, gaps } = this.pkg;
    this.table.append(properties([
      ['Status', this.display.text(coverage.status)],
      ['Expected assignments', this.display.text(coverage.expectedAssignments)],
      ['Observed assignments', this.display.text(coverage.observedAssignments)],
      ['Gaps', String(gaps?.length ?? 0)],
    ]));
    for (const gap of gaps ?? []) {
      const line = el('div', 'association');
      const object = this.model.objects.get(gap.objectKey ?? '');
      line.append(el('span', 'muted', this.display.text(gap.stage)));
      if (object) line.append(this.link(object));
      this.table.append(line);
    }
  }

  private tree() {
    const tree = el('div', 'tree');
    tree.setAttribute('role', 'tree');
    const add = (parent: HTMLElement, item: ConfigObject, ancestors: Set<string>) => {
      if (ancestors.has(item.key)) return;
      const children = this.pkg.relationships.filter(edge => edge.from === item.key && !edge.type.startsWith('listItem'))
        .map(edge => this.model.objects.get(edge.to)).filter((child): child is ConfigObject => !!child);
      const branch = el('details');
      const label = el('summary', '', this.display.name(item));
      branch.append(label, button('Details', () => this.inspect(item)));
      branch.ontoggle = () => {
        if (!branch.open || branch.childElementCount > 2) return;
        for (const child of children) add(branch, child, new Set(ancestors).add(item.key));
      };
      parent.append(branch);
    };
    if (this.model.root) add(tree, this.model.root, new Set());
    this.table.append(tree);
  }
}
