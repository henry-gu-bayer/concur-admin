import { describe, expect, it, vi } from 'vitest';
import { enforceRequestPolicy, localRoutePolicy } from './httpSafety';

function response() {
  return { writeHead: vi.fn(), end: vi.fn() };
}

describe('local endpoint request safety', () => {
  it('makes refresh endpoints POST-only', () => {
    expect(localRoutePolicy('/api/local/locations/refresh?country=CN')).toEqual({ methods: ['POST'], sameOrigin: true });
    expect(localRoutePolicy('/api/local/users/example/profile-refresh')).toEqual({ methods: ['POST'], sameOrigin: true });
    expect(localRoutePolicy('/api/local/users/browse-index/resume')).toEqual({ methods: ['POST'], sameOrigin: true });
    expect(localRoutePolicy('/api/local/users/restart')).toEqual({ methods: ['POST'], sameOrigin: true });
    expect(localRoutePolicy('/api/local/sae/check')).toEqual({ methods: ['POST'], sameOrigin: true });
    const run = '/api/local/report-batch/runs/20261203T140501Z-abcdef';
    expect(localRoutePolicy('/api/local/report-batch/start')).toEqual({ methods: ['POST'], sameOrigin: true });
    for (const action of ['cancel', 'resume', 'delete']) {
      expect(localRoutePolicy(`${run}/${action}`)).toEqual({ methods: ['POST'], sameOrigin: true });
    }
    expect(localRoutePolicy('/api/local/ai/status')).toEqual({ methods: ['GET'] });
    expect(localRoutePolicy('/api/local/ai/receipt-check')).toEqual({ methods: ['POST'], sameOrigin: true });
    expect(localRoutePolicy('/api/local/ai/receipt-analyze')).toEqual({ methods: ['POST'], sameOrigin: true });
    expect(localRoutePolicy('/api/local/ai/receipt-extract')).toEqual({ methods: ['POST'], sameOrigin: true });
    expect(localRoutePolicy('/api/local/ai/receipt-extract/R1/cancel')).toEqual({ methods: ['POST'], sameOrigin: true });
    expect(localRoutePolicy('/api/local/ai/receipt-extract/R1')).toEqual({ methods: ['GET'] });
    expect(localRoutePolicy('/api/local/ai/receipt-pages/R1/E1/1')).toEqual({ methods: ['GET'] });
    expect(localRoutePolicy('/api/local/report-batch/reports/delete-all')).toEqual({ methods: ['POST'], sameOrigin: true });
    expect(localRoutePolicy('/api/local/report-batch/reports/delete')).toEqual({ methods: ['POST'], sameOrigin: true });
    expect(localRoutePolicy('/api/local/report-batch/runs')).toEqual({ methods: ['GET'] });
    expect(localRoutePolicy(run)).toEqual({ methods: ['GET'] });
    // A Report ID that happens to look like a mutation suffix stays a GET.
    expect(localRoutePolicy(`${run}/reports/refresh`)).toEqual({ methods: ['GET'] });
    expect(localRoutePolicy(`${run}/reports/export`)).toEqual({ methods: ['GET'] });
    const res = response();
    expect(enforceRequestPolicy({ method: 'GET', headers: {} }, res, localRoutePolicy('/api/local/locations/refresh')!)).toBe(false);
    expect(res.writeHead).toHaveBeenCalledWith(405, expect.objectContaining({ Allow: 'POST' }));
  });

  it('rejects a cross-origin snapshot mutation', () => {
    const res = response();
    expect(enforceRequestPolicy({ method: 'POST', headers: { host: '127.0.0.1:5566', origin: 'https://attacker.example' } }, res, { methods: ['POST'], sameOrigin: true })).toBe(false);
    expect(res.writeHead).toHaveBeenCalledWith(403, expect.any(Object));
  });

  it('allows same-origin browser requests and origin-less CLI requests', () => {
    expect(enforceRequestPolicy({ method: 'POST', headers: { host: '127.0.0.1:5566', origin: 'http://127.0.0.1:5566' } }, response(), { methods: ['POST'], sameOrigin: true })).toBe(true);
    expect(enforceRequestPolicy({ method: 'POST', headers: { host: '127.0.0.1:5566' } }, response(), { methods: ['POST'], sameOrigin: true })).toBe(true);
  });
});
