/**
 * Human-readable failure reason extracted from a failed Orbit v1 tool receipt
 * (`src/runner-go/tool_receipt.go`).
 *
 * A failed receipt is pretty-printed JSON whose metadata lines (`receiptVersion`, `ok`,
 * `outcome`, `operation`, …, `approval`, `idempotency`) fill the first ~18 lines before
 * `error` even starts, so a 12-16 line folded preview hides the actual reason behind
 * "Show N more lines". Every client surfaces `message` (and `code`) directly and leaves
 * the raw receipt behind a toggle.
 *
 * `tool-receipt-error.fixture.json` is the contract shared with OrbitKit
 * (`ToolReceiptError.swift`) and Android (`ToolReceiptError.kt`).
 */

export interface ToolReceiptError {
  message: string;
  code: string | null;
  outcome: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function violationMessage(violations: unknown): string | null {
  if (!Array.isArray(violations)) return null;
  const parts: string[] = [];
  for (const item of violations) {
    const row = asRecord(item);
    if (!row) continue;
    const msg = nonEmptyString(row.message);
    if (msg) {
      parts.push(msg);
      continue;
    }
    const path = nonEmptyString(row.path);
    const problem = nonEmptyString(row.problem);
    if (path && problem) parts.push(`${path}: ${problem}`);
    else if (problem) parts.push(problem);
  }
  return parts.length > 0 ? parts.join('; ') : null;
}

function firstNote(notes: unknown): string | null {
  if (!Array.isArray(notes)) return null;
  for (const item of notes) {
    const s = nonEmptyString(item);
    if (s) return s;
  }
  return null;
}

function capitalize(value: string): string {
  return value ? value[0].toUpperCase() + value.slice(1) : value;
}

/**
 * Extracts the failure reason from a failed Orbit tool receipt (`receiptVersion` + `ok: false`,
 * excluding `outcome: "chat"` which is an owner reply handled by `ownerChatWords`).
 * Returns null for non-receipt output, successful receipts, chat replies, and unparseable JSON.
 */
export function parseToolReceiptError(result: string | null | undefined): ToolReceiptError | null {
  if (!result) return null;
  const trimmed = result.trimStart();
  if (!trimmed.startsWith('{') || !trimmed.includes('"receiptVersion"')) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  const root = asRecord(parsed);
  if (!root) return null;

  const structured = asRecord(root.structuredContent);
  const doc =
    typeof root.receiptVersion === 'number'
      ? root
      : structured && typeof structured.receiptVersion === 'number'
        ? structured
        : null;
  if (!doc || doc.ok !== false) return null;

  const outcome = nonEmptyString(doc.outcome);
  if (outcome === 'chat') return null;

  const error = asRecord(doc.error);
  const approval = asRecord(doc.approval);
  const recoveryError = asRecord(asRecord(doc.recovery)?.error);

  const code = nonEmptyString(error?.code);
  const message =
    nonEmptyString(error?.message) ??
    violationMessage(error?.violations) ??
    nonEmptyString(approval?.message) ??
    nonEmptyString(recoveryError?.message) ??
    nonEmptyString(doc.text) ??
    firstNote(doc.notes) ??
    (outcome ? capitalize(outcome) : 'Tool call failed');

  return { message, code, outcome };
}
