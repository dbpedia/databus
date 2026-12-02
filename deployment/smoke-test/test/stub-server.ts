// Minimal HTTP stub for the unit tests. Handlers are matched by "METHOD /path" (query string removed),
// then by "METHOD *"; unmatched requests answer 404. Every request is recorded.

import * as http from 'node:http';
import type { AddressInfo } from 'node:net';

export interface StubReply {
  status?: number;
  headers?: http.OutgoingHttpHeaders;
  body?: unknown;
  delayMs?: number;
}

export type StubHandler = (req: http.IncomingMessage, body: string) => StubReply | void | Promise<StubReply | void>;

export interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

export interface Stub {
  url: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}

async function startStub(handlers: Record<string, StubHandler> = {}): Promise<Stub> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => { body += c; });
    req.on('end', async () => {
      const method = req.method ?? 'GET';
      const url = req.url ?? '/';
      requests.push({ method, url, headers: req.headers, body });
      const handler = handlers[`${method} ${url.split('?')[0]}`] || handlers[`${method} *`];
      const out: StubReply = handler ? (await handler(req, body)) || {} : { status: 404, body: 'not found' };
      if (out.delayMs) await new Promise((r) => setTimeout(r, out.delayMs));
      if (res.destroyed) return;
      const payload = typeof out.body === 'string' || out.body === undefined ? (out.body as string | undefined) || '' : JSON.stringify(out.body);
      res.writeHead(out.status || 200, out.headers || {});
      res.end(payload);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    requests,
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}

const emptySparql = (): StubReply => ({
  headers: { 'content-type': 'application/sparql-results+json' },
  body: { head: { vars: [] }, results: { bindings: [] } },
});

export { startStub, emptySparql };
