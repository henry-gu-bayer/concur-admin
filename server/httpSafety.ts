interface RequestLike {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
}

interface ResponseLike {
  writeHead: (code: number, headers: Record<string, string>) => void;
  end: (body?: string) => void;
}

export interface RoutePolicy {
  methods: string[];
  sameOrigin?: boolean;
}

function headerValue(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

/** Method contracts and same-origin checks for local endpoints that mutate snapshots. */
export function enforceRequestPolicy(req: RequestLike, res: ResponseLike, policy: RoutePolicy): boolean {
  const method = (req.method ?? 'GET').toUpperCase();
  if (!policy.methods.includes(method)) {
    res.writeHead(405, {
      Allow: policy.methods.join(', '),
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify({ error: `Method ${method} not allowed` }));
    return false;
  }

  if (policy.sameOrigin) {
    const origin = headerValue(req.headers.origin);
    const host = headerValue(req.headers.host);
    if (origin) {
      let originHost = '';
      try {
        originHost = new URL(origin).host.toLowerCase();
      } catch {
        /* Invalid origins fail closed. */
      }
      if (!host || originHost !== host.toLowerCase()) {
        res.writeHead(403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: 'Cross-origin snapshot mutation denied' }));
        return false;
      }
    }
  }
  return true;
}

/** Returns null for the generic Concur proxy, whose method must be forwarded unchanged. */
export function localRoutePolicy(rawUrl: string): RoutePolicy | null {
  const pathname = rawUrl.split('?')[0];
  // AI routes spend a paid, rate-limited credential and send data to an LLM, so
  // every request that reaches the model is a same-origin POST.
  if (pathname.startsWith('/api/local/ai/')) {
    const isMutation = pathname === '/api/local/ai/receipt-check'
      || pathname === '/api/local/ai/receipt-analyze'
      || pathname === '/api/local/ai/receipt-extract'
      || /^\/api\/local\/ai\/receipt-extract\/[^/]+\/cancel$/.test(pathname);
    return isMutation ? { methods: ['POST'], sameOrigin: true } : { methods: ['GET'] };
  }
  if (pathname.startsWith('/api/local/configuration-exports/')) {
    if (pathname === '/api/local/configuration-exports/runs') return { methods: ['GET', 'POST'], sameOrigin: true };
    const mutation = pathname.endsWith('/groups/refresh') || /\/(pause|resume|retry|cancel|delete|skip-items|retrieve-items)$/.test(pathname);
    return mutation ? { methods: ['POST'], sameOrigin: true } : { methods: ['GET'] };
  }
  // Report batch routes carry a user-supplied Report ID as the last segment of
  // a GET (…/reports/{reportId}); an ID like "refresh" or "export" must not hit
  // the suffix rules below, so this prefix is classified explicitly.
  if (pathname.startsWith('/api/local/report-batch/')) {
    const isMutation = pathname === '/api/local/report-batch/start'
      || pathname === '/api/local/report-batch/reports/delete-all'
      || pathname === '/api/local/report-batch/reports/delete'
      || /^\/api\/local\/report-batch\/runs\/[^/]+\/(cancel|resume|delete)$/.test(pathname);
    return isMutation ? { methods: ['POST'], sameOrigin: true } : { methods: ['GET'] };
  }
  if (pathname === '/auth/token' || pathname.startsWith('/api/local/')) {
    // Settings are read with GET and replaced with POST on the same path, so
    // the policy has to allow both; the POST is still same-origin guarded.
    if (pathname === '/api/local/settings') return { methods: ['GET', 'POST'], sameOrigin: true };
    const isMutation = pathname.endsWith('/refresh')
      || pathname.endsWith('/profile-refresh')
      || pathname.endsWith('/resume')
      || pathname.endsWith('/restart')
      || pathname === '/api/local/list-items/bulk'
      // Reads a user-supplied local path, so it gets the same-origin guard too.
      || pathname === '/api/local/sae/check'
      || pathname.endsWith('/query')
      || pathname.endsWith('/export')
      || pathname.startsWith('/api/local/expense-groups/user/');
    return isMutation ? { methods: ['POST'], sameOrigin: true } : { methods: ['GET'] };
  }
  return null;
}
