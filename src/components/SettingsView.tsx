import { useEffect, useState } from 'react';
import {
  getRetrievalSettings, saveRetrievalSettings, type RetrievalSettings,
} from '../api/settingsApi';
import { getActiveEntityId } from '../entities/entityStore';
import { Button } from './ui/Button';
import { Input } from './ui/Input';

/**
 * Operator settings.
 *
 * These were a disclosure inside the configuration-export toolbar. The design
 * system files connection and scope settings under "rare goal — deferred views,
 * never main stage", so they moved here: the export reads the saved values as
 * defaults and a run can still override them before it starts.
 *
 * Saved on the server (`data/<entityId>/settings.json`), so the choice survives
 * a reload and is shared by every browser pointed at this local server.
 */
type NumericKey = 'lookbackDays' | 'maxReports' | 'maxRequests';
export function SettingsView() {
  const entityId = getActiveEntityId();
  const [drafts, setDrafts] = useState<Partial<Record<NumericKey, string>>>({});
  const [settings, setSettings] = useState<RetrievalSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setDrafts({});
    setSettings(null);
    setError(null);
    void getRetrievalSettings()
      .then(value => { if (!cancelled) setSettings(value); })
      .catch(err => { if (!cancelled) setError(err instanceof Error ? err.message : String(err)); });
    return () => { cancelled = true; };
  }, [entityId]);

  const update = <K extends keyof RetrievalSettings>(key: K, value: RetrievalSettings[K]) => {
    setSaved(false);
    setSettings(previous => previous ? { ...previous, [key]: value } : previous);
  };

  // Keep the edit as text until Save so an empty input stays empty while typing.
  const updateNumber = (key: NumericKey, raw: string) => {
    setSaved(false);
    setDrafts(previous => ({ ...previous, [key]: raw }));
  };

  /**
   * Ask the server for the defaults rather than keeping a second copy here: the
   * server owns the ranges and the fallbacks, so a reset that re-reads cannot
   * drift from what a saved file would normalise to.
   */
  const resetToDefaults = async () => {
    setBusy(true);
    setError(null);
    try {
      const defaults = await saveRetrievalSettings({} as RetrievalSettings);
      setDrafts({});
      setSettings(defaults);
      setSaved(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!settings) return;
    const next = { ...settings };
    for (const [key, label, , min, max] of numbers) {
      const value = Number(drafts[key] ?? settings[key]);
      if (!Number.isInteger(value) || value < min || value > max) {
        setError(label + ' must be a whole number from ' + min + ' to ' + max + '.');
        return;
      }
      next[key] = value;
    }
    setBusy(true);
    setError(null);
    try {
      setSettings(await saveRetrievalSettings({ ...next, listItems: false }));
      setDrafts({});
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (error && !settings) return <p role="alert" className="rounded-md border border-destructive/30 p-3 text-xs text-destructive">{error}</p>;
  if (!settings) return <p role="status" className="text-xs text-muted-foreground">Loading settings…</p>;

  const numbers: Array<[NumericKey, string, string, number, number]> = [
    ['lookbackDays', 'Report lookback (days)', 'How far back the report search looks for a sample.', 1, 3650],
    ['maxReports', 'Maximum reports', 'Cap on how many reports one run inspects.', 1, 5000],
    ['maxRequests', 'API request budget', 'Cap on Concur API calls one run may spend.', 1, 1_000_000],
  ];

  return <section aria-label="Settings" className="max-w-3xl space-y-6">
    <div>
      <h2 className="text-sm font-semibold">Configuration retrieval</h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Defaults for retrieving an expense group's configuration. A run uses these unless you change them before it starts.
      </p>
    </div>

    <div className="grid gap-4 rounded-lg border bg-card p-4 sm:grid-cols-2">
      {numbers.map(([key, label, hint, min, max]) => <div key={key} className="space-y-1 text-xs">
        <label htmlFor={`setting-${key}`} className="block font-medium">{label}</label>
        <Input
          id={`setting-${key}`}
          type="number" min={min} max={max}
          value={drafts[key] ?? settings[key]}
          disabled={busy}
          onChange={event => updateNumber(key, event.target.value)}
        />
        <span className="block text-muted-foreground">{hint}</span>
      </div>)}
      <div className="space-y-1 text-xs">
        <label htmlFor="setting-country" className="block font-medium">Report country (ISO code)</label>
        <Input
          id="setting-country"
          value={settings.candidateCountry} maxLength={2} placeholder="All countries"
          onChange={event => update('candidateCountry', event.target.value.toUpperCase())}
        />
        <span className="block text-muted-foreground">Narrows the report search; blank searches every country.</span>
      </div>
    </div>

    <div className="space-y-3 rounded-lg border bg-card p-4 text-xs">
      <div className="flex items-start gap-2">
        <input id="setting-scan-reports" type="checkbox" className="mt-0.5" checked={settings.scanReports} onChange={event => update('scanReports', event.target.checked)}/>
        <label htmlFor="setting-scan-reports">
          <span className="block font-medium">Search approved reports</span>
          <span className="block text-muted-foreground">Use approved reports as evidence of each expense type's entry form.</span>
        </label>
      </div>
      <p className="text-xs text-muted-foreground">To retrieve items, select a list in Configuration Export and choose Download items.</p>
    </div>

    {error && <p role="alert" className="rounded-md border border-destructive/30 p-3 text-xs text-destructive">{error}</p>}

    <div className="flex items-center gap-3">
      <Button loading={busy} onClick={() => void save()}>Save settings</Button>
      <Button variant="ghost" disabled={busy} onClick={() => void resetToDefaults()}>
        Reset to defaults
      </Button>
      {saved && <span role="status" className="text-xs text-muted-foreground">Saved.</span>}
    </div>
  </section>;
}
