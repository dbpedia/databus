// Read-only checks: web pages render, frontend assets are served.

import { expectStatus } from '../lib/databus.ts';
import type { Http } from '../lib/http.ts';
import type { Context } from '../lib/types.ts';

const PAGES = ['/', '/sparql', '/api/'];

const ASSETS = [
  '/dist/main.js',
  '/css/website.css',
  '/node_modules/jquery/dist/jquery.min.js',
  '/node_modules/angular/angular.min.js',
  '/res/context.jsonld',
];

async function run({ http, checks }: Pick<Context, 'http' | 'checks'>): Promise<void> {
  checks.setPhase('ui');

  for (const page of PAGES) {
    await checks.run(`Page ${page} renders HTML`, async () => {
      const res = await http.request('GET', page, { accept: 'text/html', followRedirects: true });
      expectStatus(res, 200, `GET ${page}`);
      const type = res.headers.get('content-type') || '';
      if (!type.includes('text/html')) throw new Error(`GET ${page}: content type is ${type || 'missing'}, expected text/html`);
    });
  }

  for (const asset of ASSETS) {
    await checks.run(`Asset ${asset} is served`, async () => {
      const res = await http.request('GET', asset, { accept: '*/*' });
      expectStatus(res, 200, `GET ${asset}`);
      if (res.text.length === 0) throw new Error(`GET ${asset}: empty body`);
    });
  }
}

// The server version is only exposed in the Swagger document embedded in /api/.
async function databusVersion(http: Http): Promise<string> {
  for (const path of ['/api/', '/api/swagger-ui-init.js']) {
    try {
      const res = await http.request('GET', path, { accept: '*/*', followRedirects: true });
      const m = /"info"\s*:\s*\{[^{}]*?"version"\s*:\s*"([^"]+)"/.exec(res.text);
      if (res.status === 200 && m) return m[1];
    } catch (_) {
      // fall through to the next source
    }
  }
  return 'unknown';
}

export { run, databusVersion, PAGES, ASSETS };
