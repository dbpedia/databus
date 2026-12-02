// Scripted browser login: the same requests a browser makes, without a browser.
//   1. GET <databus>/app/login?redirectUrl=<databus>/   -> redirect to the identity provider (Keycloak)
//      (redirectUrl as the web UI sends it)
//   2. GET the provider's login page        -> HTML with the login form
//   3. POST username and password to the form's action
//   4. back to <databus>/app/callback, either as a redirect (?code=…) or as a
//      self-submitting form_post page whose hidden fields we post ourselves
//   5. the Databus sets its session cookie (appSession…)
// Tried once per run: retries could lock the test user through brute-force protection.

import type { Http, Response } from './http.ts';

const MAX_HOPS = 15;
const SESSION_COOKIE = /^appSession(\.\d+)?$/;

export type LoginStep = 'start' | 'identity provider' | 'login form' | 'credentials' | 'callback' | 'session';

class LoginError extends Error {
  step: LoginStep;

  constructor(step: LoginStep, message: string) {
    super(`${step}: ${message}`);
    this.name = 'LoginError';
    this.step = step;
  }
}

function decodeHtml(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_: string, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_: string, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? decodeHtml(m[2] ?? m[3] ?? m[4] ?? '') : undefined;
}

export interface FormInput {
  name: string | undefined;
  type: string;
  value: string;
}

export interface Form {
  id: string | undefined;
  action: string | undefined;
  method: string;
  inputs: FormInput[];
}

/** All forms of a page with their action, method and named inputs. */
function parseForms(html: string): Form[] {
  const forms: Form[] = [];
  const formRe = /<form\b([^>]*)>([\s\S]*?)<\/form>/gi;
  let m;
  while ((m = formRe.exec(html)) !== null) {
    const openTag = `<form${m[1]}>`;
    const inputs: FormInput[] = [];
    const inputRe = /<input\b[^>]*>/gi;
    let i;
    while ((i = inputRe.exec(m[2])) !== null) {
      const tag = i[0];
      inputs.push({ name: attr(tag, 'name'), type: (attr(tag, 'type') || 'text').toLowerCase(), value: attr(tag, 'value') ?? '' });
    }
    forms.push({
      id: attr(openTag, 'id'),
      action: attr(openTag, 'action'),
      method: (attr(openTag, 'method') || 'get').toLowerCase(),
      inputs,
    });
  }
  return forms;
}

function stripTags(html: string): string {
  return decodeHtml(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

// What Keycloak says on a page it shows instead of letting us through.
function pageMessage(html: string): string {
  const patterns = [
    /<[^>]+id="input-error[^"]*"[^>]*>([\s\S]*?)<\/[^>]+>/i,
    /<[^>]+class="[^"]*(?:kc-feedback-text|alert-error|pf-c-alert__title|pf-m-danger)[^"]*"[^>]*>([\s\S]*?)<\/[^>]+>/i,
    /<[^>]+id="kc-page-title"[^>]*>([\s\S]*?)<\/[^>]+>/i,
    /<title>([\s\S]*?)<\/title>/i,
  ];
  for (const re of patterns) {
    const m = re.exec(html);
    const text = m && stripTags(m[1]);
    if (text) return text.slice(0, 200);
  }
  return 'no message on the page';
}

/** Logs in and leaves the Databus session cookie in http's cookie jar. */
async function login(http: Http, { username, password }: { username: string; password: string }): Promise<void> {
  const base = http.baseUrl;
  const callbackPath = new URL(`${base}/app/callback`).pathname;
  const opts = { session: true, login: true, retries: 0, accept: 'text/html' };

  // Follows redirects by hand so the cookie jar sees every Set-Cookie.
  async function follow(res: Response, step: LoginStep): Promise<Response> {
    for (let hop = 0; hop < MAX_HOPS && res.status >= 300 && res.status < 400; hop++) {
      const location = res.headers.get('location');
      if (!location) throw new LoginError(step, `redirect ${res.status} without Location`);
      res = await http.request('GET', new URL(location, res.url).href, opts);
    }
    if (res.status >= 300 && res.status < 400) throw new LoginError(step, 'too many redirects');
    return res;
  }

  const hasSession = () => http.jar.names(base).some((name) => SESSION_COOKIE.test(name));

  // 1 + 2: Databus login route -> identity provider login page
  let res = await http.request('GET', `${base}/app/login?redirectUrl=${encodeURIComponent(`${base}/`)}`, opts);
  if (res.status < 300 || res.status >= 400) {
    throw new LoginError('start', `GET /app/login answered ${res.status}, expected a redirect to the identity provider`);
  }
  res = await follow(res, 'identity provider');
  if (res.status !== 200) throw new LoginError('identity provider', `login page answered ${res.status}`);

  // 3: submit the login form
  const forms = parseForms(res.raw);
  const form = forms.find((f) => f.id === 'kc-form-login')
    || forms.find((f) => f.inputs.some((i) => i.type === 'password'));
  if (!form || !form.action) {
    throw new LoginError('login form', `no login form on ${new URL(res.url).host} (${pageMessage(res.raw)})`);
  }
  const fields = new URLSearchParams();
  for (const input of form.inputs) {
    if (input.name && input.type === 'hidden') fields.set(input.name, input.value);
  }
  fields.set('username', username);
  fields.set('password', password);
  res = await http.request('POST', new URL(form.action, res.url).href, {
    ...opts,
    body: fields.toString(),
    contentType: 'application/x-www-form-urlencoded',
  });

  // 4: back to the Databus callback. Once the session cookie is set the login is done,
  // whatever page the Databus redirects to afterwards.
  let reachedCallback = false;
  for (let hop = 0; hop < MAX_HOPS && !hasSession(); hop++) {
    if (res.status >= 300 && res.status < 400) {
      const location = new URL(res.headers.get('location') || '', res.url);
      if (location.pathname === callbackPath) reachedCallback = true;
      res = await http.request('GET', location.href, opts);
      continue;
    }
    if (res.status !== 200) {
      throw new LoginError('callback', `${new URL(res.url).host}${new URL(res.url).pathname} answered ${res.status}`);
    }
    // form_post: a page with a form that targets the Databus callback
    const post = parseForms(res.raw).find((f) => f.action && new URL(f.action, res.url).pathname === callbackPath);
    if (post?.action) {
      reachedCallback = true;
      const hidden = new URLSearchParams();
      for (const input of post.inputs) if (input.name) hidden.set(input.name, input.value);
      res = await http.request('POST', new URL(post.action, res.url).href, {
        ...opts,
        body: hidden.toString(),
        contentType: 'application/x-www-form-urlencoded',
      });
      continue;
    }
    break;
  }

  // 5: the session cookie proves the login
  if (!hasSession()) {
    const where = new URL(res.url);
    // The provider accepted the login and handed back to the Databus, but the Databus kept no session.
    if (reachedCallback) {
      throw new LoginError('session', `the Databus callback set no session cookie (ended at ${where.host}${where.pathname}, ${res.status})`);
    }
    const showsLoginForm = parseForms(res.raw).some((f) => f.inputs.some((i) => i.type === 'password'));
    if (showsLoginForm || where.host !== new URL(base).host) {
      throw new LoginError('credentials', `the identity provider did not let us through (${pageMessage(res.raw)})`);
    }
    throw new LoginError('session', `back on the Databus at ${where.pathname} (${res.status}) but no session cookie was set`);
  }
  for (const name of http.jar.names(base)) {
    if (SESSION_COOKIE.test(name)) http.redact.add(http.jar.get(base, name));
  }
}

export { login, LoginError, parseForms, pageMessage, decodeHtml };
