import type { AccountSandboxPage, SandboxView } from '@orbit/shared';

/** Mirrors `api.ts` so this mock never imports the real API module (Vite would bundle both otherwise). */
export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
    public readonly body?: Readonly<Record<string, unknown>>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let stripRows: SandboxView[] = [];
let accountRows: AccountSandboxPage['items'] = [];

export function setStripMock(rows: SandboxView[]) {
  stripRows = rows;
}

export function setAccountMock(rows: AccountSandboxPage['items']) {
  accountRows = rows;
}

export async function listSandboxes(sessionId?: string): Promise<SandboxView[]> {
  return stripRows.filter((row) => !sessionId || row.runsForSessionId === sessionId);
}

export async function listAccountSandboxesPage(): Promise<AccountSandboxPage> {
  return { items: accountRows, nextCursor: null, total: accountRows.length };
}

export async function sandboxUsage() {
  return { months: [], kinds: ['LINUX'], byKind: {}, asOf: new Date().toISOString() };
}

export async function stopSandbox() {
  throw new Error('not mocked');
}

export async function exposeSandbox() {
  return { preview: stripRows[0]?.previews?.[0] };
}

export async function unexposeSandbox() {
  return { preview: stripRows[0]?.previews?.[0] };
}

export async function grantPreview() {
  return { authorizationUrl: 'https://example.test/preview' };
}

export async function wakeSandbox() {
  return stripRows[0];
}