import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * Guards the CSS declarations that keep the Assistant panel and Help center drawer aligned with the page beside
 * them when stacked over right-hand columns (docs/guide-in-ask-design.md §4.8, board 07 part 5):
 * 1. `.app-shell > .project-task-slot` (TaskOverPagePanel's suspended docked task host) carries the shell's
 *    `--panel-gap` margin (`margin: var(--panel-gap) var(--panel-gap) var(--panel-gap) 0`), `height: auto` and
 *    `display: flex; min-height: 0` so a portalled `.guide-panel` or `.help-drawer` does not lose the 8px gap.
 * 2. `.app-shell :is(.session-col, .app-html-column).is-task-host` zeroes outer column padding (`padding: 0`) and
 *    no desktop rule in `index.css` puts non-zero padding back on `.is-task-host`.
 * 3. `.app-shell :is(.session-col, .app-html-column).is-task-host` strips the duplicate `.panel` border, background
 *    and shadow (`border: 0`) when hosting `.guide-panel` or `.help-drawer`, and no rule puts a non-zero border on it.
 * 4. `.help-ask-pane > .composer-box` in `HelpAsk.css` uses `16px` horizontal margins matching `.help-ask-scroll`'s
 *    `16px` horizontal padding.
 */

const indexCss = readFileSync(new URL('./index.css', import.meta.url), 'utf8');
const helpDrawerCss = readFileSync(new URL('./components/HelpDrawer.css', import.meta.url), 'utf8');
const helpAskCss = readFileSync(new URL('./components/help/HelpAsk.css', import.meta.url), 'utf8');

interface ParsedRule {
  media: string | null;
  selectors: string[];
  declarations: Map<string, string>;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, '');
}

function parseDeclarations(body: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of body.split(';')) {
    const colon = part.indexOf(':');
    if (colon === -1) continue;
    const prop = part.slice(0, colon).trim().toLowerCase();
    const val = part.slice(colon + 1).trim();
    if (prop && val) map.set(prop, val);
  }
  return map;
}

/** Split selector list on top-level commas (ignoring commas inside `:is(...)` / `:has(...)`). */
function splitSelectors(raw: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) {
      const sel = raw.slice(start, i).trim().replace(/\s+/gu, ' ');
      if (sel) out.push(sel);
      start = i + 1;
    }
  }
  const tail = raw.slice(start).trim().replace(/\s+/gu, ' ');
  if (tail) out.push(tail);
  return out;
}

function parseRules(source: string): ParsedRule[] {
  const clean = stripComments(source);
  const rules: ParsedRule[] = [];
  let i = 0;

  function walk(media: string | null, endChar?: string) {
    while (i < clean.length) {
      while (i < clean.length && /\s/u.test(clean[i])) i += 1;
      if (i >= clean.length) break;
      if (endChar && clean[i] === endChar) {
        i += 1;
        return;
      }
      const headStart = i;
      while (i < clean.length && clean[i] !== '{' && clean[i] !== ';' && (!endChar || clean[i] !== endChar)) {
        i += 1;
      }
      if (i >= clean.length) break;
      if (clean[i] === ';') {
        i += 1;
        continue;
      }
      if (endChar && clean[i] === endChar) {
        i += 1;
        return;
      }
      const head = clean.slice(headStart, i).trim().replace(/\s+/gu, ' ');
      i += 1;
      if (head.startsWith('@media') || head.startsWith('@supports')) {
        walk(head, '}');
      } else if (head.startsWith('@')) {
        let depth = 1;
        while (i < clean.length && depth > 0) {
          if (clean[i] === '{') depth += 1;
          else if (clean[i] === '}') depth -= 1;
          i += 1;
        }
      } else {
        const bodyStart = i;
        let depth = 1;
        while (i < clean.length && depth > 0) {
          if (clean[i] === '{') depth += 1;
          else if (clean[i] === '}') depth -= 1;
          i += 1;
        }
        const body = clean.slice(bodyStart, i - 1);
        rules.push({
          media,
          selectors: splitSelectors(head),
          declarations: parseDeclarations(body),
        });
      }
    }
  }

  walk(null);
  return rules;
}

function effectiveDeclarations(
  rules: ParsedRule[],
  selector: string,
  mediaFilter?: (m: string | null) => boolean,
): Map<string, string> {
  const merged = new Map<string, string>();
  for (const rule of rules) {
    if (mediaFilter && !mediaFilter(rule.media)) continue;
    if (rule.selectors.includes(selector)) {
      for (const [k, v] of rule.declarations) merged.set(k, v);
    }
  }
  return merged;
}

const isDesktopRule = (media: string | null) => media === null || media === '@media (min-width: 961px)';

export function assertPanelAlignmentCss(indexSource: string, helpAskSource: string): void {
  const rules = parseRules(indexSource);

  // 1. Docked task slot host keeps the shell's --panel-gap margin and flex layout.
  const slotDecls = effectiveDeclarations(rules, '.app-shell > .project-task-slot', isDesktopRule);
  expect(slotDecls.get('margin')).toBe('var(--panel-gap) var(--panel-gap) var(--panel-gap) 0');
  expect(slotDecls.get('height')).toBe('auto');
  expect(slotDecls.get('display')).toBe('flex');
  expect(slotDecls.get('min-height')).toBe('0');

  // 2. Suspended hosting columns drop padding to 0, and no desktop rule puts non-zero padding or border on .is-task-host.
  const hostPaddingDecls = effectiveDeclarations(
    rules,
    '.app-shell :is(.session-col, .app-html-column).is-task-host',
    isDesktopRule,
  );
  expect(hostPaddingDecls.get('padding')).toBe('0');
  expect(hostPaddingDecls.get('overflow')).toBe('hidden');

  for (const rule of rules) {
    if (!isDesktopRule(rule.media)) continue;
    if (rule.selectors.some((s) => s.includes('.is-task-host'))) {
      for (const [prop, val] of rule.declarations) {
        if (prop === 'padding' || prop.startsWith('padding-')) {
          expect(val, `unexpected ${prop} on ${rule.selectors.join(', ')}`).toMatch(/^(?:0(?:px)?\s*)+$/u);
        }
        if (prop === 'border' || (prop.startsWith('border-') && !prop.startsWith('border-radius') && prop !== 'border-collapse' && prop !== 'border-spacing')) {
          expect(val, `unexpected ${prop} on ${rule.selectors.join(', ')}`).toMatch(/^(?:0(?:px)?|none)$/u);
        }
      }
    }
  }

  // 3. Nested .panel border/background/shadow is stripped when hosting .help-drawer or .guide-panel.
  const dockedHostBorder = effectiveDeclarations(
    rules,
    '.app-shell :is(.session-col, .app-html-column).is-task-host:not(.panel--float):has(> .session-project-task-host > :is(.help-drawer, .guide-panel))',
    (m) => m === '@media (min-width: 961px)',
  );
  expect(dockedHostBorder.get('border')).toMatch(/^(?:0(?:px)?|none)$/u);
  expect(dockedHostBorder.get('background')).toBe('none');
  expect(dockedHostBorder.get('box-shadow')).toBe('none');

  const floatHostBorder = effectiveDeclarations(
    rules,
    '.app-shell :is(.session-col, .app-html-column).is-task-host.panel--float > .session-project-task-host > :is(.help-drawer, .guide-panel)',
    (m) => m === '@media (min-width: 961px)',
  );
  expect(floatHostBorder.get('border')).toMatch(/^(?:0(?:px)?|none)$/u);
  expect(floatHostBorder.get('border-radius')).toMatch(/^0(?:px)?$/u);
  expect(floatHostBorder.get('box-shadow')).toBe('none');

  // 4. Inner composer horizontal margins in HelpAsk.css match .help-ask-scroll's 16px horizontal padding.
  const helpRules = parseRules(helpAskSource);
  const scrollPadding = effectiveDeclarations(helpRules, '.help-ask-scroll').get('padding');
  const composerMargin = effectiveDeclarations(helpRules, '.help-ask-pane > .composer-box').get('margin');
  expect(scrollPadding).toBe('0 16px 12px');
  expect(composerMargin).toBe('8px 16px 12px');
}

describe('Assistant and Help panel alignment CSS rules (§4.8, board 07 part 5)', () => {
  it('does not add a top offset when any page-specific top bar is hidden', () => {
    const rules = parseRules(helpDrawerCss);
    const offset = rules.find((rule) => rule.media === '@media (min-width: 768px) and (max-width: 960px)'
      && rule.selectors.includes('.app-shell:not(:has(.workspace-split.show-conversation, .session-project-page, .session-phone-bar)) > :is(.help-drawer, .guide-panel)'));
    expect(offset?.declarations.get('margin-top')).toBe('48px');
    expect(offset?.selectors[0]).toContain('.session-phone-bar');
  });

  it('declares --panel-gap on .project-task-slot, zero padding and zero duplicate border on .is-task-host, and matching 16px inner edges', () => {
    assertPanelAlignmentCss(indexCss, helpAskCss);
  });

  it('fails if .is-task-host keeps 12px padding or a 9px border, or if .project-task-slot loses --panel-gap', () => {
    const with12pxPadding = `${indexCss}\n.app-shell :is(.session-col, .app-html-column).is-task-host { padding: 12px; }`;
    expect(() => assertPanelAlignmentCss(with12pxPadding, helpAskCss)).toThrow();

    const with9pxBorder = `${indexCss}\n@media (min-width: 961px) { .app-shell :is(.session-col, .app-html-column).is-task-host { border: 9px solid var(--border); } }`;
    expect(() => assertPanelAlignmentCss(with9pxBorder, helpAskCss)).toThrow();

    const withoutSlotGap = indexCss.replace(/\.app-shell\s*>\s*\.project-task-slot,\s*\n/u, '');
    expect(withoutSlotGap).not.toBe(indexCss);
    expect(() => assertPanelAlignmentCss(withoutSlotGap, helpAskCss)).toThrow();
  });
});
