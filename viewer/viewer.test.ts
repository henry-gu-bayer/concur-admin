/**
 * Render the viewer against a stored run, without a browser.
 *
 * The viewer is plain DOM, so jsdom can drive it: this catches the failures that
 * matter (a shape change breaking the parse, a table that throws) without
 * hand-checking a 3 MB file.
 */
import { describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { mount } from '../viewer/viewer';

const RUNS = 'data/us-production/configuration-exports';

/** The export package for a stored run, shaped the way the route returns it. */
function exportPackageFor(runId: string): string | null {
  const dir = join(RUNS, runId);
  if (!existsSync(dir)) return null;
  const run = JSON.parse(readFileSync(join(dir, 'run.json'), 'utf8'));
  // The route builds the package from the run; the fields the viewer reads are
  // all present on the run itself, so this mirrors the mapping closely enough
  // to exercise the viewer.
  return JSON.stringify({
    schemaVersion: '1.0.0',
    source: { entityId: run.entityId, groupKey: run.groupId, language: 'en-US' },
    collection: { runId: run.id, revision: run.revision, retrievedAt: run.updatedAt, scope: run.options },
    objects: Object.values(run.objects),
    relationships: Object.values(run.edges).map((edge: Record<string, unknown>) => ({ ...edge, evidenceRefs: [] })),
    evidence: [],
    coverage: {
      status: Object.keys(run.gaps ?? {}).length ? 'partial' : 'retrievedWithinScope',
      expectedAssignments: Object.keys(run.assignments ?? {}).length,
      observedAssignments: 0, metadataOnlyAssignments: 0, assignmentsWithV4Metadata: 0,
      confirmedCurrentAssignments: 0, listsKnown: 0, requiresAdminReview: true,
      assignments: Object.values(run.assignments ?? {}),
    },
    gaps: Object.values(run.gaps ?? {}).map((gap: Record<string, unknown>) => ({ ...gap, key: String(gap.key) })),
  });
}

const firstRun = existsSync(RUNS) ? readdirSync(RUNS).find(name => existsSync(join(RUNS, name, 'run.json'))) : undefined;

describe('export viewer', () => {
  it('shows a file picker before anything is loaded', () => {
    const root = document.createElement('div');
    mount(root);
    expect(root.textContent).toContain('Configuration export viewer');
    expect(root.querySelector('input[type=file]')).not.toBeNull();
  });

  it.skipIf(!firstRun)('renders a stored package end to end', async () => {
    const text = exportPackageFor(firstRun!)!;
    const root = document.createElement('div');
    document.body.append(root);
    mount(root);

    const input = root.querySelector<HTMLInputElement>('input[type=file]')!;
    const file = new File([text], 'package.json', { type: 'application/json' });
    Object.defineProperty(input, 'files', { value: [file] });
    input.dispatchEvent(new Event('change'));

    // The header, the policy table and the tabs all come from the parsed file.
    await vi.waitFor(() => expect(root.textContent).toContain('Bayer Austria'), { timeout: 15_000 });
    expect(root.textContent).toContain('Relationships');
    expect(root.textContent).toContain('Coverage');

    // Switching to the tree renders the group's policies.
    const treeTab = [...root.querySelectorAll('button')].find(button => button.textContent === 'Tree');
    treeTab?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await vi.waitFor(() => expect(root.querySelector('[role=tree]')).not.toBeNull());
  });

  it('explains a file that is not a package', async () => {
    // `loadFile` prepends the banner to the mounted root, so the root needs the
    // id the page itself uses.
    const root = document.createElement('div');
    root.id = 'viewer';
    document.body.append(root);
    mount(root);
    const input = root.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [new File(['{"hello":1}'], 'x.json', { type: 'application/json' })] });
    input.dispatchEvent(new Event('change'));
    // The read and parse are asynchronous, so the banner appears a tick later.
    await vi.waitFor(() => {
      const alert = document.querySelector('[role=alert]');
      expect(alert?.textContent ?? '').toMatch(/not a configuration export/i);
    });
  });
});
