// Guards every write of a smoke run. Writes may only touch smoke-test accounts the run has allowed:
// its own account, plus stale ones the leftover sweep selected. Every such account name matches
// ACCOUNT_PATTERN, so a real user's account can never be allowed by mistake.

const ACCOUNT_PREFIX = 'smoke-';
const ACCOUNT_PATTERN = /^smoke-\d{14}-[0-9a-f]{6}$/;

class ScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ScopeError';
  }
}

class Scope {
  baseUrl: string;
  accounts = new Set<string>();

  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  allow(accountName: string): void {
    if (!ACCOUNT_PATTERN.test(accountName)) {
      throw new ScopeError(`Refusing to allow account '${accountName}': not a smoke-test account name`);
    }
    this.accounts.add(accountName);
  }

  isAllowedAccount(accountName: string): boolean {
    return ACCOUNT_PATTERN.test(accountName) && this.accounts.has(accountName);
  }

  assertAccount(accountName: string): void {
    if (!this.isAllowedAccount(accountName)) {
      throw new ScopeError(`Refusing to modify account '${accountName}': outside the smoke-test scope`);
    }
  }

  isWritable(uri: string): boolean {
    if (typeof uri !== 'string' || !uri.startsWith(`${this.baseUrl}/`)) return false;
    const [account, ...rest] = uri.slice(this.baseUrl.length + 1).split('/');
    return this.isAllowedAccount(account) && rest.length > 0 && rest.every((segment) => segment.length > 0);
  }

  assertWritable(uri: string): void {
    if (!this.isWritable(uri)) {
      throw new ScopeError(`Refusing to modify <${uri}>: outside the smoke-test scope`);
    }
  }

  // A publish body may hold several resources; every @id in it must be in scope.
  assertPublishable(body: unknown): void {
    const ids = collectIds(body);
    if (ids.length === 0) {
      throw new ScopeError('Refusing to publish a document without @id');
    }
    for (const id of ids) {
      this.assertWritable(id);
    }
  }
}

function collectIds(node: unknown, ids: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const item of node) collectIds(item, ids);
  } else if (node && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      if (key === '@id' && typeof value === 'string') {
        // Only top-level resources are written; fragment ids (#…) belong to their resource.
        ids.push(value.split('#')[0]);
      } else if (key !== '@context') {
        collectIds(value, ids);
      }
    }
  }
  return ids;
}

export { Scope, ScopeError, ACCOUNT_PREFIX, ACCOUNT_PATTERN };
