/**
 * The objects a successful Orbit create wrote, as the links its receipt names
 * (`src/runner-go/tool_receipt.go`: `link`, and each batch item's `link`).
 *
 * A "Create task" row draws the card of what it filed under itself (docs/mocks/task-create-card,
 * A), and only once the receipt says `ok: true, outcome: "written"`: a card still waiting on the
 * owner, a declined one or a refusal wrote nothing, so there is nothing to show.
 *
 * `tool-receipt-links.fixture.json` is the contract shared with OrbitKit (`ToolReceiptLinks.swift`)
 * and Android (`ToolReceiptLinks.kt`).
 */

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function link(value: unknown): string | null {
  return typeof value === 'string' && /^orbit-[a-z]+:\S+$/.test(value) ? value : null;
}

/** The `orbit-<kind>:<id>` links a written receipt names, in input order; empty for anything else. */
export function writtenReceiptLinks(result: string | null | undefined): string[] {
  if (!result) return [];
  const trimmed = result.trimStart();
  if (!trimmed.startsWith('{') || !trimmed.includes('"receiptVersion"')) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  const root = asRecord(parsed);
  if (!root) return [];
  const structured = asRecord(root.structuredContent);
  const doc =
    typeof root.receiptVersion === 'number'
      ? root
      : structured && typeof structured.receiptVersion === 'number'
        ? structured
        : null;
  if (!doc || doc.ok !== true || doc.outcome !== 'written') return [];

  const own = link(doc.link);
  if (own) return [own];
  if (!Array.isArray(doc.items)) return [];
  return doc.items.map((item) => link(asRecord(item)?.link)).filter((l): l is string => l !== null);
}
