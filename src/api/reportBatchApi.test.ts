import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cancelReportBatch, deleteAllReportResults, deleteSelectedReportResults, fetchReportBatchReceiptFile, getReportBatch, getReportBatchResult, listAllReportRows, listReportBatches, ReportBatchActiveError,
  resumeReportBatch, startReportBatch,
} from './reportBatchApi';

vi.mock('../entities/entityStore', () => ({ entityRequestHeaders: () => ({ 'X-Concur-Entity': 'us-uat' }) }));

const fetchMock = vi.fn();
const RUN = { id: '20261203T140501Z-abcdef', state: 'running', rows: [], counts: { total: 0 } };

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

describe('reportBatchApi', () => {
  it('starts a batch with the entity header and JSON body', async () => {
    fetchMock.mockResolvedValue(json(202, { run: RUN }));
    await expect(startReportBatch(['R1', 'R2'])).resolves.toEqual(RUN);
    expect(fetchMock).toHaveBeenCalledWith('/api/local/report-batch/start', expect.objectContaining({
      method: 'POST',
      headers: { 'X-Concur-Entity': 'us-uat', 'Content-Type': 'application/json' },
      body: JSON.stringify({ reportIds: ['R1', 'R2'] }),
    }));
  });

  it('maps 409 to ReportBatchActiveError carrying the active run', async () => {
    fetchMock.mockResolvedValue(json(409, { error: 'A report batch is already running for this entity', run: RUN }));
    const error = await startReportBatch(['R1']).catch((e) => e);
    expect(error).toBeInstanceOf(ReportBatchActiveError);
    expect(error.run).toEqual(RUN);
  });

  it('surfaces the server error text', async () => {
    fetchMock.mockResolvedValue(json(400, { error: 'Invalid report IDs: a/b' }));
    await expect(startReportBatch(['a/b'])).rejects.toThrow('Invalid report IDs: a/b');
    fetchMock.mockResolvedValue(new Response('oops', { status: 500 }));
    await expect(listReportBatches()).rejects.toThrow('HTTP 500');
  });

  it('reads runs and encodes path segments', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { runs: [RUN] }));
    await expect(listReportBatches()).resolves.toEqual([RUN]);
    fetchMock.mockResolvedValueOnce(json(200, { run: RUN }));
    await getReportBatch(RUN.id);
    fetchMock.mockResolvedValueOnce(json(200, { result: { reportId: 'gWk$1' } }));
    await expect(getReportBatchResult(RUN.id, 'gWk$1')).resolves.toEqual({ reportId: 'gWk$1' });
    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      '/api/local/report-batch/runs',
      `/api/local/report-batch/runs/${RUN.id}`,
      `/api/local/report-batch/runs/${RUN.id}/reports/gWk%241`,
    ]);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'GET', cache: 'no-store' });
    fetchMock.mockResolvedValueOnce(json(200, { rows: [{ reportId: 'R1', runId: null }] }));
    await expect(listAllReportRows()).resolves.toEqual([{ reportId: 'R1', runId: null }]);
    expect(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][0]).toBe('/api/local/report-batch/reports');
  });

  it('fetches a stored receipt file with the entity header as a blob', async () => {
    const bytes = new Uint8Array([37, 80, 68, 70]); // %PDF
    fetchMock.mockResolvedValue(new Response(bytes, { status: 200, headers: { 'Content-Type': 'application/pdf' } }));
    const receipt = await fetchReportBatchReceiptFile('R1', 'E1.pdf');
    expect(receipt.contentType).toBe('application/pdf');
    expect(receipt.fileName).toBe('E1.pdf');
    expect(await receipt.blob.arrayBuffer()).toEqual(bytes.buffer);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/local/report-batch/reports/R1/files/E1.pdf',
      expect.objectContaining({ method: 'GET', headers: { 'X-Concur-Entity': 'us-uat' }, cache: 'no-store' }),
    );
  });

  it('posts cancel, resume, delete-all, and delete-selected', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { run: RUN }));
    await cancelReportBatch(RUN.id);
    fetchMock.mockResolvedValueOnce(json(202, { run: RUN }));
    await resumeReportBatch(RUN.id);
    fetchMock.mockResolvedValueOnce(json(200, { deleted: 12 }));
    await expect(deleteAllReportResults()).resolves.toBe(12);
    fetchMock.mockResolvedValueOnce(json(200, { deleted: ['R1'], requested: 2 }));
    await expect(deleteSelectedReportResults(['R1', 'R2'])).resolves.toEqual(['R1']);
    expect(fetchMock.mock.calls[fetchMock.mock.calls.length - 1][1].body).toBe(JSON.stringify({ reportIds: ['R1', 'R2'] }));
    expect(fetchMock.mock.calls.map((call) => [call[0], call[1].method])).toEqual([
      [`/api/local/report-batch/runs/${RUN.id}/cancel`, 'POST'],
      [`/api/local/report-batch/runs/${RUN.id}/resume`, 'POST'],
      ['/api/local/report-batch/reports/delete-all', 'POST'],
      ['/api/local/report-batch/reports/delete', 'POST'],
    ]);
  });
});
