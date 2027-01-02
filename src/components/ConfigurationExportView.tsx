import { configurationFileName } from '../shared/configurationFileName';
import { FormFieldsTable, fieldLabel, formLabel, formStatusLabel } from './ConfigurationFormFields';
import { ConfigurationRelationships } from './ConfigurationRelationships';
import countries from '../data/countries.json';
import { useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { changeExportRun, deleteExportRun, downloadConfiguration, getExportGroups, getExportListItems, getExportRun, getExportRuns, retrieveExportItems, startExportRun } from '../api/configurationExportApi';
import type { ConfigExportOptions, ConfigExportView, ConfigExportSummary, ConfigGroupChoice, ConfigListItemsPage, ConfigObject, ConfigObjectType, ConfigStatus, ItemDownloadMode } from '../configurationExportTypes';
import { WorkspaceVisible } from '../state/workspaceVisibility';
import { navigateToCategory, subscribeViewNavigation, takeConfigurationGroup } from '../state/viewNavigation';
import { getRetrievalSettings } from '../api/settingsApi';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';
import { Input, Select } from './ui/Input';
import { Modal } from './ui/Modal';
import { Tabs } from './ui/Tabs';
import { ResizableDetailLayout } from './ui/Resizable';
import { ArrowClockwiseIcon, ArrowRightIcon, DownloadSimpleIcon, CircleNotchIcon } from './ui/icons';

const TYPES: Record<ConfigObjectType, string> = { expenseGroup: 'Expense group', policy: 'Policy', expenseType: 'Expense type', paymentType: 'Payment type', attendeeType: 'Attendee type', form: 'Form', formField: 'Form field', list: 'List', listItem: 'List item' };
const LABELS: Record<string, string> = { groupPolicy: 'Policy', groupPaymentType: 'Payment type', groupAttendeeType: 'Attendee type', policyExpenseType: 'Expense type', policyReportForm: 'Report header form', expenseTypeEntryForm: 'Expense entry form', formField: 'Form field', fieldList: 'List binding', connectedFieldParent: 'Connected field' };
const running = (run: ConfigExportSummary | null) => !!run && ['running', 'pausing', 'cancelling'].includes(run.state);
const statusTone = (status: ConfigStatus) => status === 'resolved' ? 'success' : status === 'conflict' ? 'destructive' : status === 'legacy' ? 'muted' : 'warning';
const pretty = (value: unknown) => value === null || value === undefined ? '—' : typeof value === 'object' ? JSON.stringify(value) : String(value);

/**
 * Fallback until the saved settings arrive. The retrieval scope itself lives on
 * the Settings page now; this only seeds the first render so the toolbar does
 * not flash empty values.
 */
const initialOptions: Omit<ConfigExportOptions, 'groupId'> = { lookbackDays: 500, maxReports: 100, maxRequests: 10000, candidateCountry: '', scanReports: true, listItems: false, refresh: false, reportIds: [] };
const TABS = [{ id: 'inventory', label: 'Inventory' }, { id: 'coverage', label: 'Coverage' }, { id: 'activity', label: 'Activity' }];

function ObjectStatus({ status }: { status: ConfigStatus }) { return <Badge tone={statusTone(status)}>{status}</Badge>; }
function ValueTable({ data }: { data: Record<string, unknown> }) {
  return <dl className="divide-y divide-border text-xs">{Object.entries(data).filter(([, value]) => value !== undefined).map(([key, value]) => <div key={key} className="grid grid-cols-[minmax(90px,35%)_1fr] gap-3 py-2"><dt className="break-all text-muted-foreground">{key}</dt><dd className="min-w-0 break-words font-medium">{pretty(value)}</dd></div>)}</dl>;
}
function ObjectInspector({ object, run, entityId, onSelect, onDownload, busy }: { onDownload: (id: string, mode: ItemDownloadMode) => void; busy: boolean; object: ConfigObject | undefined; run: ConfigExportView; entityId: string; onSelect: (key: string) => void }) {
  const [items, setItems] = useState<ConfigListItemsPage | null>(null);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');
  const listId = object?.type === 'list' ? object.sourceIds.v4 : undefined;
  const source = listId ? run.itemSources?.[listId] : undefined;
  const canDownload = !busy && !running(run) && !run.pending && object?.status === 'resolved';
  useEffect(() => { setOffset(0); setItems(null); setError(''); }, [listId, run.id]);
  useEffect(() => {
    if (!listId || !run.itemCount) return;
    let disposed = false;
    getExportListItems(entityId, run.id, listId, offset).then(data => { if (!disposed) setItems(data); }).catch(err => { if (!disposed) setError(err.message); });
    return () => { disposed = true; };
  }, [entityId, run.id, listId, offset, run.itemCount]);
  const byKey = useMemo(() => new Map(run.objects.map(item => [item.key, item])), [run.objects]);
  const listBindings = useMemo(() => {
    const index = new Map<string, ConfigObject[]>();
    for (const edge of run.relationships) {
      const list = byKey.get(edge.to);
      if (edge.type !== 'fieldList' || !list) continue;
      const bindings = index.get(edge.from) ?? [];
      if (!bindings.includes(list)) bindings.push(list);
      index.set(edge.from, bindings);
    }
    return index;
  }, [byKey, run.relationships]);
  if (!object) return <aside className="rounded-lg border bg-card p-5 text-sm text-muted-foreground">Select a configuration object to inspect its definition.</aside>;
  const outgoing = run.relationships.filter(edge => edge.from === object.key);
  const incoming = run.relationships.filter(edge => edge.to === object.key);
  const form = object.type === 'form';
  const formFields = outgoing.flatMap(edge => edge.type === 'formField' && byKey.has(edge.to) ? [byKey.get(edge.to)!] : []);
  const counts = [['Policies', 'groupPolicy'], ['Payment Types', 'groupPaymentType'], ['Attendee Types', 'groupAttendeeType']];
  const related = form ? outgoing.filter(edge => edge.type !== 'formField') : outgoing;
  // A shared form can be observed for one type and only a candidate for another.
  const formStatus = form ? formStatusLabel(object, incoming.length === 1 ? incoming[0] : undefined) : null;
  const gaps = run.gaps.filter(gap => gap.objectKey === object.key);
  return <aside className="flex min-w-0 min-h-0 flex-col overflow-hidden rounded-lg border bg-card" aria-label="Configuration object details">
    <div className="shrink-0 border-b px-4 py-4"><div className="flex items-center justify-between gap-2"><span className="text-xs font-medium text-muted-foreground">{form ? formLabel(object) : TYPES[object.type]}</span>{formStatus ? <Badge tone={formStatus === 'Retrieved from report' ? 'success' : 'warning'}>{formStatus}</Badge> : <ObjectStatus status={object.status} />}</div><h3 className="mt-1 break-words text-base font-semibold">{object.type === 'formField' ? fieldLabel(object) : object.name}</h3></div>
    <div className="min-h-0 flex-1 space-y-5 overflow-auto p-4" tabIndex={0}>
      {object.type === 'expenseGroup' && <dl className="divide-y text-sm">{counts.map(([label, kind]) => <div key={kind} className="py-3 first:pt-0">
        <dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 font-semibold">{outgoing.filter(edge => edge.type === kind).length}</dd>
      </div>)}</dl>}
      <section><h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Source identifiers</h4>{Object.keys(object.sourceIds).length ? <ValueTable data={object.sourceIds} /> : <p className="text-xs text-muted-foreground">The API did not return a form ID.</p>}</section>
      {!!gaps.length && <section className="rounded-md border border-warning/30 p-3 text-xs"><h4 className="font-semibold">Coverage notes</h4>{gaps.map(gap => <p key={gap.key} className="mt-1 text-muted-foreground">{gap.reason}</p>)}</section>}
      {formStatus && <p className="text-xs text-muted-foreground">{formStatus === 'Not retrieved' ? 'Field definitions may be available. The expense-type query did not return the form ID.' : formStatus === 'Retrieved from report' ? 'The report returned this form ID. Check the current assignment manually in Concur.' : formStatus === 'Field match only' ? 'The field IDs match this form. The expense-type query did not return a form ID.' : 'Field metadata is incomplete for this form. Check the Coverage tab for details.'}</p>}
      {form && <section><h4 className="mb-2 text-xs font-semibold">Form Fields ({formFields.length})</h4><FormFieldsTable fields={formFields} selectedKey={object.key} onSelect={onSelect} lists={key => listBindings.get(key) ?? []} /></section>}
      {!!related.length && <section><h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Related configuration</h4><div className="space-y-1">{related.map((edge, index) => <button type="button" key={`${edge.to}-${index}`} className="flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2 text-left text-xs hover:bg-muted" onClick={() => onSelect(edge.to)}><span><span className="block text-[11px] text-muted-foreground">{LABELS[edge.type] ?? edge.type}{edge.level ? ` · Level ${edge.level}` : ''}</span><span className="font-medium">{byKey.get(edge.to)?.name ?? edge.to}</span></span><ArrowRightIcon size={15} /></button>)}</div></section>}
      {!!incoming.length && <section><h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Used by</h4><div className="space-y-1">{incoming.map((edge, index) => <button type="button" key={`${edge.from}-${index}`} className="block w-full rounded-md border px-3 py-2 text-left text-xs hover:bg-muted" onClick={() => onSelect(edge.from)}>{byKey.get(edge.from)?.name ?? edge.from}<span className="ml-2 text-muted-foreground">{edge.status}</span></button>)}</div></section>}
      <section><h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Definition</h4><ValueTable data={object.definition} /></section>
      {listId && <section>
        <div className="mb-3 space-y-2 text-xs">
          <p>List definition · {object.status === 'resolved' ? 'Complete' : 'Pending'}</p>
          <p>List items · {object.definition.itemsComplete ? 'Complete' : object.definition.itemStatus === 'partial' ? 'Partial' : 'Not requested'}</p>
          {source && (!source.current || !source.complete) && <p className="text-muted-foreground">Saved {source.complete ? 'tree' : 'pages'} from {new Date(source.updatedAt).toLocaleString()}. The item version may have changed.</p>}
          {object.status === 'resolved' && !object.definition.itemsComplete && <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={!canDownload} onClick={() => onDownload(listId, 'saved')}>
              {source?.current ? 'Continue saved items' : source?.complete ? 'Use saved items' : source ? 'Continue saved pages' : 'Download items'}
            </Button>
            {source && <Button size="sm" variant="outline" disabled={!canDownload} onClick={() => onDownload(listId, 'fresh')}>Download from API</Button>}
          </div>}
        </div>
        {!!run.itemCount && <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">List items {items && `(${items.total})`}</h4>}{error && <p role="alert" className="text-xs text-destructive">{error}</p>}{items ? <><div className="divide-y rounded-md border">{items.items.map(item => <div key={item.key} className="px-3 py-2 text-xs"><div className="font-medium" style={{ paddingLeft: Math.min(4, Math.max(0, Number(item.definition.level ?? 1) - 1)) * 12 }}>{item.name}</div><div className="break-all text-muted-foreground">Level {pretty(item.definition.level)} · Code {pretty(item.definition.code ?? item.definition.shortCode)} · {item.sourceIds.v4}</div>{item.definition.parentId != null && <div className="break-all text-muted-foreground">Parent {pretty(item.definition.parentId)}</div>}</div>)}</div><div className="mt-2 flex items-center justify-between"><Button size="sm" variant="outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 100))}>Previous</Button><span className="text-xs text-muted-foreground">{items.total ? offset + 1 : 0}–{Math.min(items.total, offset + 100)} of {items.total}</span><Button size="sm" variant="outline" disabled={offset + 100 >= items.total} onClick={() => setOffset(offset + 100)}>Next</Button></div></> : !!run.itemCount && <p role="status" className="text-xs text-muted-foreground">Loading list items…</p>}</section>}
      <details className="rounded-md border p-3"><summary className="cursor-pointer text-xs font-medium">Source metadata ({object.observations.length})</summary>{object.observations.map((observation, index) => <details key={index} className="mt-2 rounded-md border p-2"><summary className="cursor-pointer text-xs text-muted-foreground">{observation.source} · {new Date(observation.retrievedAt).toLocaleString()}</summary><pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all text-[11px]">{JSON.stringify(observation.data, null, 2)}</pre></details>)}</details>
    </div>
  </aside>;
}

function Inventory({ run, onSelect, selected }: { run: ConfigExportView; onSelect: (key: string) => void; selected: string }) {
  const [type, setType] = useState('all'); const [query, setQuery] = useState(''); const [status, setStatus] = useState('all'); const [page, setPage] = useState(0);
  const rows = run.objects.filter(obj => (type === 'all' || obj.type === type) && (status === 'all' || obj.status === status) && `${obj.name} ${Object.values(obj.sourceIds).join(' ')}`.toLowerCase().includes(query.toLowerCase())).sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
  useEffect(() => setPage(0), [type, query, status]);
  return <div className="flex min-h-0 min-w-0 flex-col rounded-lg border bg-card"><div className="grid shrink-0 gap-2 border-b p-3 sm:grid-cols-[1fr_10rem_8rem]"><Input className="h-8" aria-label="Search inventory" placeholder="Search name or ID" value={query} onChange={event => setQuery(event.target.value)}/><Select className="h-8" aria-label="Object type" value={type} onChange={event => setType(event.target.value)}><option value="all">All objects</option>{Object.entries(TYPES).filter(([key]) => key !== 'listItem').map(([key, label]) => <option key={key} value={key}>{label}</option>)}</Select><Select className="h-8" aria-label="Object status" value={status} onChange={event => setStatus(event.target.value)}><option value="all">All statuses</option>{['resolved', 'partial', 'unresolved', 'conflict', 'legacy'].map(item => <option key={item}>{item}</option>)}</Select></div><div className="min-h-0 flex-1 overflow-auto" tabIndex={0}><table className="w-full min-w-[31rem] text-left text-xs"><thead className="sticky top-0 bg-muted text-muted-foreground"><tr><th className="p-3">Name / ID</th><th className="p-3">Type</th><th className="p-3">Status</th></tr></thead><tbody className="divide-y">{rows.slice(page * 50, page * 50 + 50).map(item => <tr key={item.key} className={selected === item.key ? 'bg-primary/10' : 'hover:bg-muted/30'}><td className="p-3"><button className="text-left font-medium hover:underline" onClick={() => onSelect(item.key)}>{item.type === 'formField' ? fieldLabel(item) : item.name}</button><div className="mt-1 max-w-[20rem] truncate font-mono text-[10px] text-muted-foreground">{Object.values(item.sourceIds).join(' · ')}</div></td><td className="p-3">{TYPES[item.type]}</td><td className="p-3"><ObjectStatus status={item.status}/></td></tr>)}</tbody></table>{!rows.length && <p className="p-5 text-sm text-muted-foreground">No matching objects</p>}</div><div className="flex shrink-0 items-center justify-between border-t p-2 text-xs text-muted-foreground"><span>{rows.length} objects</span><div className="flex gap-2"><Button size="sm" variant="outline" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button><Button size="sm" variant="outline" disabled={(page + 1) * 50 >= rows.length} onClick={() => setPage(page + 1)}>Next</Button></div></div></div>;
}
function Coverage({ run, onSelect, scope }: { run: ConfigExportView; onSelect: (key: string) => void; scope: string }) {
  const [onlyGaps, setOnlyGaps] = useState(false); const map = new Map(run.objects.map(item => [item.key, item]));
  const rows = run.assignments.filter(row => (!onlyGaps || row.status !== 'resolved') &&
    (!scope || row.expenseTypeKey === scope || row.formKeys.includes(scope) || row.policyKey === scope));
  const keys = new Set([scope, ...rows.flatMap(row => row.formKeys)]);
  const gaps = run.gaps.filter(gap => !scope || (gap.objectKey && keys.has(gap.objectKey)));
  return <div className="min-h-0 overflow-auto rounded-lg border bg-card p-4" tabIndex={0}><h3 className="font-semibold">Assignment coverage{scope && ' · ' + map.get(scope)?.name}</h3><p className="mt-1 text-xs text-muted-foreground">{run.assignmentsObserved} of {run.assignmentsExpected} expected assignments have sample evidence; {run.assignmentsEnriched} have v4 metadata. Check current assignments manually in Concur.</p><label className="my-3 flex items-center gap-2 text-xs"><input type="checkbox" checked={onlyGaps} onChange={event => setOnlyGaps(event.target.checked)}/>Needs review only</label><div className="overflow-x-auto"><table className="w-full min-w-[38rem] text-left text-xs"><thead className="bg-muted text-muted-foreground"><tr><th className="p-2">Policy</th><th className="p-2">Assignment</th><th className="p-2">Form</th><th className="p-2">Status / reason</th></tr></thead><tbody className="divide-y">{rows.map(row => <tr key={row.key}><td className="p-2"><button onClick={() => onSelect(row.policyKey)} className="font-medium hover:underline">{map.get(row.policyKey)?.name ?? row.policyKey}</button></td><td className="p-2">{row.expenseTypeKey ? map.get(row.expenseTypeKey)?.name : 'Report Header'}</td><td className="p-2">{row.formKeys.length ? row.formKeys.map(key => <button key={key} className="block text-action hover:underline" onClick={() => onSelect(key)}>{map.get(key)?.name ?? key}</button>) : '—'}</td><td className="p-2">{row.observedFormKeys?.length === 1 && row.status !== 'conflict' ?
    <><Badge tone="success">Retrieved from report</Badge><p className="mt-1 text-muted-foreground">The report returned this form ID.</p></> :
    <><ObjectStatus status={row.status}/><p className="mt-1 text-muted-foreground">{row.reason}</p></>}</td></tr>)}</tbody></table></div><h3 className="mb-2 mt-6 font-semibold">Dependency gaps ({gaps.length})</h3><div className="divide-y rounded-md border">{gaps.length ? gaps.map(gap => <div key={gap.key} className="p-3 text-xs"><div className="font-medium">{gap.stage}</div><p className="mt-1 text-muted-foreground">{gap.reason}</p>{gap.objectKey && <button className="mt-1 text-action hover:underline" onClick={() => onSelect(gap.objectKey!)}>Inspect object</button>}</div>) : <p className="p-3 text-xs text-muted-foreground">No dependency gaps recorded yet.</p>}</div></div>;
}
function Activity({ run }: { run: ConfigExportView }) {
  const counters = [['Report search', `Approved · ${run.options.candidateCountry || 'All countries'} · Modified within ${run.options.lookbackDays} days`], ['Reports', `${run.reportsListed} listed · ${run.reportsInspected} inspected · ${run.reportsAccepted} accepted`], ['Form assignments', `${run.assignmentsObserved}/${run.assignmentsExpected} observed · ${run.assignmentsEnriched} with metadata`], ['Lists', `${run.listsResolved}/${run.listsKnown} resolved · ${run.itemCount} items`], ['API tasks', `${run.requests}/${run.options.maxRequests} requests · ${run.pending} pending`]];
  return <div className="min-h-0 overflow-auto rounded-lg border bg-card p-4" tabIndex={0}><h3 className="font-semibold">{run.stage}</h3><div className="mt-3 divide-y rounded-md border">{counters.map(([label, value]) => <div className="flex flex-wrap justify-between gap-2 px-3 py-2 text-xs" key={label}><span className="font-medium">{label}</span><span className="tabular-nums text-muted-foreground">{value}</span></div>)}</div><h3 className="mb-2 mt-5 font-semibold">Recent activity</h3><table className="w-full text-left text-xs"><thead className="bg-muted text-muted-foreground"><tr><th className="p-2">Time</th><th className="p-2">Stage</th><th className="p-2">Event</th></tr></thead><tbody className="divide-y">{[...run.events].reverse().map((event, index) => <tr key={`${event.time}-${index}`}><td className="whitespace-nowrap p-2 text-muted-foreground">{new Date(event.time).toLocaleTimeString()}</td><td className="p-2">{event.stage}</td><td className="p-2">{event.message}</td></tr>)}</tbody></table></div>;
}

export function ConfigurationExportView({ entityId }: { entityId: string }) {
  const visible = useContext(WorkspaceVisible);
  const [groups, setGroups] = useState<ConfigGroupChoice[]>([]); const [runs, setRuns] = useState<ConfigExportSummary[]>([]);
  const [groupId, setGroupId] = useState(''); const [groupSearch, setGroupSearch] = useState(''); const [run, setRun] = useState<ConfigExportView | null>(null);
  const [settings, setSettings] = useState(initialOptions); const [error, setError] = useState(''); const [busy, setBusy] = useState(false); const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('activity');
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [groupOpen, setGroupOpen] = useState(false);
  const [coverageScope, setCoverageScope] = useState('');
  const [inventoryKey, setInventoryKey] = useState(''); const [selected, setSelected] = useState(''); const [exportOpen, setExportOpen] = useState(false); const [exportItems, setExportItems] = useState(true); const [evidence, setEvidence] = useState(false);
  // Export feedback is separate from `error`: a failed download must be shown
  // inside the dialog (the toolbar alert sits behind the modal backdrop), and a
  // success needs a line that names what was written.
  const [exportError, setExportError] = useState(''); const [exported, setExported] = useState<{ fileName: string; revision: number; listItems: boolean; evidence: boolean } | null>(null);
  const [selectedRun, setSelectedRun] = useState('');
  // Deleting a run throws away its checkpoint and every object it collected, so
  // it goes through a confirmation that names the run rather than acting on the
  // first click.
  const [deleteOpen, setDeleteOpen] = useState(false); const [deleteConfirm, setDeleteConfirm] = useState('');
  /** True once the operator has a group and has not asked to change it. */
  const [compact, setCompact] = useState(false);
  const countryHint = useMemo(() => {
    const name = groups.find(group => group.id === groupId)?.name.toLowerCase() ?? '';
    return [...countries].sort((a, b) => b.name.length - a.name.length).find(country => name.endsWith(` ${country.name.toLowerCase()}`) || name === country.name.toLowerCase())?.code ?? '';
  }, [groups, groupId]);
  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void getRetrievalSettings()
      .then(value => {
        if (!cancelled) setSettings({ ...initialOptions, ...value, listItems: false });
      })
      .catch(err => { if (!cancelled) setError(err.message); });
    return () => { cancelled = true; };
  }, [entityId, visible]);
  const options = { ...settings, candidateCountry: settings.candidateCountry || countryHint };
  const refreshIndex = useCallback(async (refresh = false) => { const [groupData, runData] = await Promise.all([getExportGroups(entityId, refresh), getExportRuns(entityId)]); setGroups(groupData.groups); setRuns(runData.runs); }, [entityId]);
  useEffect(() => { let cancelled = false; setLoading(true); refreshIndex().catch(err => { if (!cancelled) setError(err.message); }).finally(() => { if (!cancelled) setLoading(false); }); return () => { cancelled = true; }; }, [refreshIndex]);
  useEffect(() => { if (!visible) return; const claim = () => { const id = takeConfigurationGroup(entityId); if (id) { setGroupSearch(''); setGroupId(id); setSelectedRun(''); setRun(null); setSelected(''); } }; claim(); return subscribeViewNavigation(claim); }, [entityId, visible]);
  useEffect(() => {
    const id = runs.find(item => item.id === selectedRun && item.groupId === groupId)?.id ?? runs.find(item => item.groupId === groupId)?.id;
    if (!id) { setRun(null); return; }
    // Nothing polls while the workspace is off-screen: an idle tab that keeps
    // asking for a run would spend requests for a view nobody is reading.
    if (!visible) return;
    let disposed = false;
    const read = () => getExportRun(entityId, id).then(data => { if (!disposed) { setRun(current => current?.id === data.id && current.revision === data.revision && current.state === data.state ? current : data); setSelected(current => data.objects.some(item => item.key === current) ? current : data.objects.find(item => item.type === 'expenseGroup')?.key ?? ''); } }).catch(err => { if (!disposed) setError(err.message); });
    void read(); const timer = window.setInterval(() => { if (visible) void read(); }, 2000);
    return () => { disposed = true; window.clearInterval(timer); };
  }, [entityId, groupId, runs, selectedRun, visible]);
  const action = async (kind: 'pause' | 'cancel' | 'resume' | 'retry' | 'skip-items') => {
    if (!run) return;
    setError(''); setBusy(true);
    try {
      const limits = run.requests >= run.options.maxRequests ? { maxRequests: settings.maxRequests } : {};
      setRun(await changeExportRun(entityId, run.id, kind, limits));
      await refreshIndex();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };
  const downloadItems = async (listId: string, mode: ItemDownloadMode) => {
    if (!run) return;
    setError(''); setBusy(true);
    try {
      const data = await retrieveExportItems(entityId, run.id, listId, mode, settings.maxRequests);
      setRun(data);
      setSelectedRun(data.id);
      await refreshIndex();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };
  const removeRun = async () => {
    if (!run) return;
    setError(''); setBusy(true);
    try {
      await deleteExportRun(entityId, run.id);
      // Clear the selection before refreshing: the effect that loads a run would
      // otherwise keep polling the id that no longer exists and surface a 404.
      setSelectedRun(''); setRun(null); setSelected('');
      setDeleteOpen(false);
      await refreshIndex();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); }
  };
  const retrieve = async (refresh: boolean) => { setError(''); setBusy(true); try { const data = await startExportRun(entityId, { ...options, groupId, refresh }); setRun(data); setSelectedRun(data.id); await refreshIndex(); } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); } };
  const reloadGroups = async () => { setBusy(true); setError(''); try { await refreshIndex(true); } catch (err) { setError(err instanceof Error ? err.message : String(err)); } finally { setBusy(false); } };
  const choose = (key: string) => { setSelected(key); };
  const inspect = (key: string) => { setInventoryKey(key); setTab('inventory'); };
  const showDetails = (key = '') => {
    setCoverageScope(key);
    setTab(key ? 'coverage' : 'activity');
    setInventoryKey(key || run?.objects.find(obj => obj.type === 'expenseGroup')?.key || '');
    setDetailsOpen(true);
  };
  const inspector = (key: string, onSelect: (key: string) => void) => run && <ObjectInspector
    object={run.objects.find(item => item.key === key)} run={run} entityId={entityId} onSelect={onSelect}
    onDownload={downloadItems} busy={busy}/>;
  const runDetails = run && <Button variant="outline" size="sm" onClick={() => showDetails()}>Run details</Button>;
  const runActions = <div className="flex flex-wrap items-center gap-2">
    <Button variant="outline" size="sm" loading={busy} disabled={running(run)} onClick={() => retrieve(false)}>{run ? 'Use local data' : 'Retrieve configuration'}</Button>
    <Button variant="outline" size="sm" disabled={!groupId || busy || running(run)} onClick={() => retrieve(true)}>Refresh from API</Button>
    <Button size="sm" disabled={!run || running(run)} onClick={() => { setDetailsOpen(false); setExportItems(false); setExportError(''); setExportOpen(true); }}>Export JSON</Button>
  </div>;
  const sortedGroups = useMemo(() => [...groups].sort((a, b) =>
    a.name.localeCompare(b.name, 'en', { sensitivity: 'base', numeric: true }) || a.id.localeCompare(b.id)
  ), [groups]);
  const term = groupSearch.trim().toLowerCase();
  const filteredGroups = sortedGroups.filter(group => group.name.toLowerCase().includes(term) || group.id.toLowerCase().includes(term));
  const selectGroup = (id: string) => {
    setGroupSearch('');
    // Choosing a group is the moment the picker stops being the task.
    setCompact(Boolean(id));
    if (id === groupId) return;
    setGroupId(id);
    setGroupOpen(false);
    setSelectedRun('');
    setRun(null);
    setSelected('');
  };
  const selectedGroupName = sortedGroups.find(group => group.id === groupId)?.name;
  /** What a run would use, kept in a tooltip so it does not cost a text row. */
  const scopeSummary = options.scanReports
    ? `Approved reports · ${options.candidateCountry || 'All countries'} · modified within ${options.lookbackDays} days · up to ${options.maxReports} reports and ${options.maxRequests.toLocaleString('en-US')} requests · definitions only.`
    : `Report search off; only known report IDs are checked · definitions only.`;
  const matches = runs.filter(item => item.groupId === groupId);
  const budgetPaused = run?.state === 'paused' && run.requests >= run.options.maxRequests;
  const budgetNeedsIncrease = budgetPaused && settings.maxRequests <= run.requests;
  const group = run?.objects.find(item => item.type === 'expenseGroup');
  const runControls = run && <div className="flex flex-wrap items-center gap-2">
    {!running(run) && !!run.itemTasks && (run.state === 'paused' || run.state === 'interrupted') &&
      <Button size="sm" variant="outline" disabled={busy} onClick={() => action('skip-items')}>Skip remaining list items</Button>}
    {running(run) ? <>
      <Button size="sm" variant="outline" disabled={busy || run.state !== 'running'} onClick={() => action('pause')}>Pause</Button>
      <Button size="sm" variant="outline" disabled={busy || run.state === 'cancelling'} onClick={() => action('cancel')}>Cancel</Button>
    </> : <>
      <Button size="sm" variant="outline" loading={busy} disabled={budgetNeedsIncrease} onClick={() => action('resume')}>
        {run.state === 'finished' ? 'Scan remaining' : 'Resume'}
      </Button>
      {run.gaps.some(gap => gap.retryable) && <Button size="sm" variant="outline" disabled={busy || budgetNeedsIncrease} onClick={() => action('retry')}>Retry failed</Button>}
    </>}
  </div>;
  const exportGaps = useMemo(() => (run?.gaps ?? []).filter(gap => exportItems || gap.stage !== 'List items'), [run?.gaps, exportItems]);
  const pending = (run?.pending ?? 0) - (exportItems ? 0 : run?.itemTasks ?? 0);
  const partial = !!run && (exportGaps.length > 0 || pending > 0 || run.assignments.some(row => row.status !== "resolved")
    || (exportItems && run.objects.some(obj => obj.type === 'list' && !obj.definition.itemsComplete)));
  const unresolvedAssignments = run?.assignments.filter(row => row.status !== 'resolved').length ?? 0;
  // The dialog names the gaps instead of only counting them. Repeating the same
  // stage collapses the list ("Form fields ×3"), which keeps it readable when a
  // large retrieval produced dozens of gaps.
  const gapSummary = useMemo(() => {
    const counts = new Map<string, number>();
    for (const gap of exportGaps) counts.set(gap.stage, (counts.get(gap.stage) ?? 0) + 1);
    return [...counts].map(([stage, count]) => count > 1 ? `${stage} ×${count}` : stage).join(', ');
  }, [exportGaps]);
  const handleDownload = async () => { if (!run) return; setBusy(true); setExportError(''); setError(''); try { const blob = await downloadConfiguration(entityId, run, exportItems, evidence); const url = URL.createObjectURL(blob); const anchor = document.createElement('a'); anchor.href = url; anchor.download = configurationFileName(run.groupName, run.startedAt, run.entityId); anchor.click(); window.setTimeout(() => URL.revokeObjectURL(url), 1000); setExported({ fileName: anchor.download, revision: run.revision, listItems: exportItems, evidence }); setExportOpen(false); } catch (err) {
      // Keep the dialog open: the user is mid-decision and the toolbar alert is
      // covered by the modal backdrop, so an error shown there would be invisible
      // and silent to a screen reader.
      setExportError(err instanceof Error ? err.message : String(err));
    } finally { setBusy(false); } };
  return <section className="flex min-w-0 min-h-0 h-full flex-col gap-3" aria-label="Configuration export workspace">
    {/* Once a group is chosen the picker is no longer the task, so the toolbar
        collapses to a one-line summary. The full picker returns on demand:
        the content is what the operator came for, and a permanent 160px
        control block was taking a fifth of the viewport. */}
    <div className="shrink-0 rounded-xl border bg-card px-4 py-3">
      {compact ? <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 basis-full lg:basis-auto">
          <div className="flex items-center gap-2">
            <p className="truncate text-lg font-semibold" title={groupId}>{selectedGroupName ?? 'No group selected'}</p>
            {run?.state === 'finished' && <Badge tone="success">Finished</Badge>}
          </div>
          <p className="truncate text-xs text-muted-foreground" title={scopeSummary}>
            {run?.state === 'finished' ? `${run.options.candidateCountry || 'All countries'} · ${run.options.scanReports ? 'Approved reports · ' + run.options.lookbackDays + ' days' : 'Known reports'} · ${run.reportsInspected} inspected · ${run.assignmentsObserved} of ${run.assignmentsExpected} assignments observed` : scopeSummary}
          </p>
        </div>
        {group && <Button size="sm" onClick={() => setGroupOpen(true)}>Group details</Button>}
        <Button variant="outline" size="sm" onClick={() => setCompact(false)} aria-label="Change expense group">Change group</Button>
        {runDetails}
        <div className={run ? 'hidden md:block' : 'block'}>{runActions}</div>
      </div> : <>
      <div className="flex flex-wrap items-end gap-2"><div className="relative min-w-[10rem] flex-1" onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setGroupSearch('');
      }} onKeyDown={event => {
        if (event.key === 'Escape') { setGroupSearch(''); event.currentTarget.querySelector('input')?.focus(); }
      }}>
        <label htmlFor="config-group-search" className="mb-1 block text-xs font-medium">Find expense group</label>
        <Input id="config-group-search" type="search" value={groupSearch} onChange={event => setGroupSearch(event.target.value)}
          placeholder="Search by name or ID" onKeyDown={event => {
            if (event.key === 'Enter' && term && filteredGroups.length) selectGroup(filteredGroups[0].id);
            if (event.key === 'ArrowDown' && term) {
              event.preventDefault();
              event.currentTarget.parentElement?.querySelector('button')?.focus();
            }
          }} />
        {term && <div className="absolute inset-x-0 top-full z-20 mt-1 rounded-md border bg-card shadow-lg">
          <div role="status" className="border-b px-3 py-2 text-xs text-muted-foreground">
            {loading ? 'Loading groups…' : filteredGroups.length ? `${filteredGroups.length} matching groups` : 'No matching expense groups'}
          </div>
          <div className="max-h-60 overflow-auto" role="group" aria-label="Matching expense groups">
            {filteredGroups.map(group => <button key={group.id} type="button" onMouseDown={event => event.preventDefault()} onClick={() => selectGroup(group.id)}
              className="block w-full break-words px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent">
              {group.name}<span className="block break-all font-mono text-[10px] text-muted-foreground">{group.id}</span>
            </button>)}
          </div>
        </div>}
      </div>
      <div className="min-w-0 flex-[2] basis-52">
        <label htmlFor="config-group" className="mb-1 block text-xs font-medium">Expense group</label>
        <Select id="config-group" value={groupId} onChange={event => selectGroup(event.target.value)}>
          <option value="">{loading ? 'Loading local groups…' : 'Select expense group'}</option>
          {sortedGroups.map(group => <option key={group.id} value={group.id}>{group.name}</option>)}
        </Select>
      </div>
      {runDetails}
      <Button variant="outline" size="md" loading={busy} title="Retrieve expense groups" aria-label="Retrieve expense groups" onClick={reloadGroups}><ArrowClockwiseIcon size={18}/></Button><Button disabled={!groupId || running(run)} loading={busy} onClick={() => retrieve(false)}>{run ? 'Use local data' : 'Retrieve configuration'}</Button>
        <Button variant="outline" size="md" disabled={!groupId || busy || running(run)} onClick={() => retrieve(true)}>Refresh from API</Button><Button variant="outline" disabled={!run || running(run)} onClick={() => { setExportItems(false); setExportError(''); setExportOpen(true); }}><DownloadSimpleIcon size={16}/>Export JSON</Button></div>
      </>}
      {run && (!compact || run.state !== 'finished') && <div className="flex flex-wrap items-center gap-2 border-t pt-2 text-xs">
        <Badge tone={running(run) ? 'primary' : run.state === 'finished' ? 'success' : 'warning'} dot>{run.state}</Badge>
        {running(run) && <CircleNotchIcon size={15} className="animate-spin text-primary"/>}
        <span className="font-medium">{run.stage}</span>
        <span className="text-muted-foreground">· {run.assignmentsObserved}/{run.assignmentsExpected} observed · {run.assignmentsEnriched} with metadata · {run.listsResolved}/{run.listsKnown} list definitions · {run.requests}/{run.options.maxRequests} requests</span>
        {run.state !== 'finished' && !detailsOpen && <div className="ml-auto">{runControls}</div>}
      </div>}
      {budgetPaused && <div role="status" className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <p>API request limit reached. Raise the budget in Settings, then resume.</p>
        <Button variant="outline" size="sm" onClick={() => navigateToCategory('settings')}>Open Settings</Button>
      </div>}
      {run?.state === 'paused' && !budgetPaused && <p role="status" className="text-xs text-muted-foreground">Run paused. Select Resume to continue from the saved checkpoint.</p>}
      {exported && <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-success/30 bg-success/5 px-2 py-1.5 text-xs text-foreground">
        {/* The live region wraps the text only: an interactive control inside
            role="status" is announced as part of the update and is awkward to
            reach with a screen reader. */}
        <p role="status">Exported <span className="font-medium">{exported.fileName}</span> — revision {exported.revision}, {exported.listItems ? 'with list items' : 'definitions only'}{exported.evidence ? ', including source IDs' : ''}.</p>
        <Button variant="ghost" size="sm" onClick={() => setExported(null)}>Dismiss</Button>
      </div>}
      {error && !detailsOpen && <p className="rounded-md border border-destructive/30 p-2 text-xs text-destructive" role="alert">{error}</p>}
    </div>
    {run ? <ConfigurationRelationships key={run.id} run={run} selectedKey={selected} onSelect={choose}
      inspector={inspector(selected, choose)} onCoverage={showDetails}/> : <div className="flex min-h-[12rem] flex-1 items-center justify-center rounded-lg border bg-card p-6 text-center text-sm text-muted-foreground"><div><h3 className="font-semibold text-foreground">{groupId ? 'Ready to retrieve configuration' : 'Select an expense group'}</h3><p className="mt-2">{groups.length ? 'Explore policies, forms, fields and lists in one configuration workspace.' : 'Retrieve the expense group catalogue to begin.'}</p></div></div>}
    {group && <Modal open={groupOpen} onClose={() => setGroupOpen(false)} title="Group details" width="max-w-2xl" height="h-[76vh]" bodyClassName="flex flex-col">
      {inspector(group.key, key => { setGroupOpen(false); choose(key); })}
    </Modal>}
    {run && <Modal open={detailsOpen} onClose={() => setDetailsOpen(false)} title="Run details"
      description={run.groupName + ' · ' + run.stage} width="max-w-6xl" height="h-[84vh]" bodyClassName="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        {matches.length > 1 && <Select aria-label="Saved run" className="h-8 max-w-[14rem]" value={run.id} onChange={event => setSelectedRun(event.target.value)}>
          {matches.map(item => <option key={item.id} value={item.id}>{new Date(item.startedAt).toLocaleString()} · {item.id === run.id ? run.state : item.state}</option>)}
        </Select>}
        <div className="md:hidden">{runActions}</div>
        <div className="ml-auto">{runControls}</div>
        <Button size="sm" variant="ghost" disabled={busy || running(run)} onClick={() => {
          setDetailsOpen(false);
          setDeleteConfirm('');
          setDeleteOpen(true);
        }}>Delete run</Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Tabs tabs={TABS} active={tab} onChange={id => { setTab(id); setCoverageScope(''); }}/>
      {tab === 'inventory' ? <ResizableDetailLayout label="Resize inventory details"
        list={<Inventory run={run} selected={inventoryKey} onSelect={inspect}/>}
        detail={inspector(inventoryKey, inspect)}/> : tab === 'coverage' ?
        <Coverage run={run} onSelect={inspect} scope={coverageScope}/> : <Activity run={run}/>}
    </Modal>}
    <Modal open={exportOpen} onClose={() => setExportOpen(false)} title="Export configuration JSON" description="Confirm what this revision contains before downloading." footer={<><Button variant="outline" onClick={() => setExportOpen(false)}>Cancel</Button><Button loading={busy} onClick={handleDownload}>{partial ? 'Export partial configuration' : 'Download JSON'}</Button></>}>
      {run && <div className="space-y-3 text-sm"><p className="font-semibold">{run.groupName} · Revision {run.revision}</p><p className="text-xs text-muted-foreground">{run.objectCount} objects · {run.assignmentsObserved}/{run.assignmentsExpected} observed assignments · {run.itemCount} list items. Current administrative assignments require review.</p>
        {/* Listing what is unresolved is what makes this dialog a real review
            rather than a count. The same items are written to the package, so
            the user confirms exactly what they are about to download. */}
        {partial && <div className="rounded-md border border-warning/40 p-3 text-xs">
          <p className="font-medium">Review configuration coverage</p>
          <ul className="mt-2 space-y-1 text-muted-foreground">
            {unresolvedAssignments > 0 && <li>{unresolvedAssignments} assignment{unresolvedAssignments === 1 ? '' : 's'} for manual review in Concur.</li>}
            {exportGaps.length > 0 && <li>{exportGaps.length} retrieval gap{exportGaps.length === 1 ? '' : 's'}: {gapSummary}</li>}
            {pending > 0 && <li>{pending} task{pending === 1 ? '' : 's'} still pending.</li>}
          </ul>
          <p className="mt-2 text-muted-foreground">Full details are written to the JSON coverage section. Check the Coverage tab to inspect each item.</p>
        </div>}
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={exportItems} disabled={!run.itemCount} onChange={event => setExportItems(event.target.checked)}/>Include retrieved list items</label><label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={evidence} onChange={event => setEvidence(event.target.checked)}/>Include source report/expense IDs</label>
        {/* The dialog is modal and aria-modal, so an error shown behind it would be
            invisible and unannounced. It belongs here, above the actions. */}
        {exportError && <div role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-xs text-destructive"><p className="font-medium">The configuration was not exported.</p><p className="mt-1">{exportError}</p><p className="mt-1 text-muted-foreground">Try again, or close this dialog and check the run status above.</p></div>}
      </div>}
    </Modal>
    <Modal open={deleteOpen} onClose={() => setDeleteOpen(false)} title="Delete this run?" description="The checkpoint, every retrieved object and the export history for this run are removed from local storage." footer={<><Button variant="outline" onClick={() => setDeleteOpen(false)}>Keep run</Button><Button variant="destructive" loading={busy} disabled={deleteConfirm !== run?.id} onClick={removeRun}>Delete run</Button></>}>
      {run && <div className="space-y-2 text-sm">
        <p className="font-semibold">{run.groupName} · Revision {run.revision}</p>
        <p className="text-xs text-muted-foreground">Started {new Date(run.startedAt).toLocaleString()} · {run.state} · {run.objectCount} objects · {run.requests} requests.</p>
        <p className="text-xs text-muted-foreground">This cannot be undone. Concur itself is not modified — only the local copy under the data folder. Retrieve the configuration again to rebuild it, which costs a full API run.</p>
        {/* Deleting is permanent, so the button stays off until the operator
            types the run ID. */}
        <label className="mt-2 block text-xs font-medium">Type <code className="rounded bg-muted px-1 py-0.5">{run.id}</code> to confirm
          <Input className="mt-1 h-8" aria-label="Confirm run ID" value={deleteConfirm} onChange={event => setDeleteConfirm(event.target.value)}/>
        </label>
      </div>}
    </Modal>
  </section>;
}
