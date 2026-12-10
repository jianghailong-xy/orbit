import { useEffect, useId, useLayoutEffect, useState, type ReactNode } from 'react';
import { WIKI_DOC_DIAGRAM } from '../lib/wikiDocs';

type Theme = 'light' | 'dark';
type BeautifulMermaid = typeof import('beautiful-mermaid');
type BeautifulOptions = Parameters<BeautifulMermaid['renderMermaidSVG']>[1];
type Mermaid = (typeof import('mermaid'))['default'];
type MermaidConfig = Parameters<Mermaid['initialize']>[0];

let loadingBeautiful: Promise<BeautifulMermaid> | null = null;
let loadingMermaid: Promise<Mermaid> | null = null;
let renderQueue: Promise<unknown> = Promise.resolve();

/** beautiful-mermaid, loaded the first time a page has a diagram to draw: its own chunk, which no other page pays for. */
function beautifulMermaid(): Promise<BeautifulMermaid> {
  loadingBeautiful ??= import('beautiful-mermaid');
  return loadingBeautiful;
}

/** Mermaid fallback, loaded only for diagram types beautiful-mermaid does not support (gantt, pie, mindmap, etc.). */
function mermaid(): Promise<Mermaid> {
  loadingMermaid ??= import('mermaid').then((module) => module.default);
  return loadingMermaid;
}

/** Mermaid shares global config across `initialize` and `render`, so serialize concurrent fallback renders. */
function enqueueRender<T>(job: () => Promise<T>): Promise<T> {
  const next = renderQueue.then(job, job);
  renderQueue = next.then(() => undefined, () => undefined);
  return next;
}

/** The page's theme as `<html data-theme>` has it (lib/theme.tsx), followed as it changes. */
function usePageTheme(): Theme {
  const read = (): Theme => (document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
  const [theme, setTheme] = useState(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/**
 * A diagram's colours in the page's two themes: white cards with a grey hairline on the figure's inset fill in light
 * mode, and raised dark cards with a soft border in dark mode. The apps carry these two lines as they are
 * (WikiDiagram.swift, WikiDiagram.kt).
 */
export const WIKI_DIAGRAM_COLORS = {
  light: { bg: '#f7f8fa', fg: '#1f2329', line: '#9aa0a8', accent: '#646a73', muted: '#646a73', surface: '#ffffff', border: '#d5d8dd' },
  dark: { bg: '#17171a', fg: '#c9ced5', line: '#6e737b', accent: '#a7adb6', muted: '#a7adb6', surface: '#25262b', border: '#3e4047' },
} as const;

/** Options for beautiful-mermaid: Orbit's light/dark palette, transparent over the figure's fill, and compact spacing. */
export function wikiDiagramOptions(dark: boolean): BeautifulOptions {
  const c = dark ? WIKI_DIAGRAM_COLORS.dark : WIKI_DIAGRAM_COLORS.light;
  return { ...c, transparent: true, padding: 16, nodeSpacing: 24, layerSpacing: 32 };
}

/** Fallback Mermaid options for diagram kinds beautiful-mermaid does not cover (gantt, pie, mindmap, gitGraph, etc.). */
function fallbackMermaidOptions(dark: boolean, fontFamily: string): MermaidConfig {
  const c = dark ? WIKI_DIAGRAM_COLORS.dark : WIKI_DIAGRAM_COLORS.light;
  return {
    startOnLoad: false,
    securityLevel: 'strict',
    look: 'classic',
    theme: 'base',
    fontFamily,
    suppressErrorRendering: true,
    themeVariables: {
      darkMode: dark,
      fontSize: '13px',
      primaryColor: c.surface,
      mainBkg: c.surface,
      primaryBorderColor: c.border,
      nodeBorder: c.border,
      primaryTextColor: c.fg,
      nodeTextColor: c.fg,
      textColor: c.fg,
      lineColor: c.line,
      clusterBkg: c.bg,
      clusterBorder: c.border,
      titleColor: c.muted,
    },
    flowchart: { useMaxWidth: false, curve: 'basis', nodeSpacing: 28, rankSpacing: 34, padding: 10, wrappingWidth: 200, minNodeWidth: 0, diagramPadding: 4 },
  };
}

const CJK_CHAR = /[\u2e80-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/u;

function visualLength(text: string): number {
  let len = 0;
  for (const ch of text) len += CJK_CHAR.test(ch) ? 2 : 1;
  return len;
}

function wrapLabel(text: string, max: number): string {
  if (visualLength(text) <= max || /<br\s*\/?>/iu.test(text)) return text;
  const lines: string[] = [];
  let current = '';
  let currentLen = 0;
  for (const token of text.split(/(\s+)/u)) {
    if (!token) continue;
    if (/^\s+$/u.test(token)) {
      if (current) {
        current += ' ';
        currentLen += 1;
      }
      continue;
    }
    const tokenLen = visualLength(token);
    if (currentLen > 0 && currentLen + tokenLen > max) {
      lines.push(current.trimEnd());
      current = '';
      currentLen = 0;
    }
    if (tokenLen > max && CJK_CHAR.test(token)) {
      for (const ch of token) {
        const w = CJK_CHAR.test(ch) ? 2 : 1;
        if (currentLen + w > max && current) {
          lines.push(current);
          current = ch;
          currentLen = w;
        } else {
          current += ch;
          currentLen += w;
        }
      }
    } else {
      current += token;
      currentLen += tokenLen;
    }
  }
  if (current.trimEnd()) lines.push(current.trimEnd());
  return lines.join('<br/>');
}

/**
 * Wrap long quoted flowchart node labels so beautiful-mermaid keeps boxes and diamonds compact
 * (subgraphs stay single-line headers, and labels that already carry `<br/>` are left as written).
 */
export function wikiDiagramWrap(source: string): string {
  if (!/^\s*(?:flowchart|graph)\s+/iu.test(source)) return source;
  return source
    .split('\n')
    .map((line) =>
      /^\s*subgraph\b/iu.test(line)
        ? line
        : line.replace(/([\[({])"([^"\n]+)"([\])}])/gu, (_match, open: string, label: string, close: string) =>
            `${open}"${wrapLabel(label, open === '{' ? 22 : 34)}"${close}`,
          ),
    )
    .join('\n');
}

const MERMAID_ENTITIES: Readonly<Record<string, string>> = {
  '#quot;': '"',
  '#35;': '#',
  '#lt;': '<',
  '#gt;': '>',
  '#amp;': '&',
};

/**
 * What beautiful-mermaid drew, finished: remove its Google Fonts `@import` (CSP-safe, zero network),
 * apply the page's font family, scope its `<style>` rules to `#id` when present so inline SVGs never
 * leak CSS across the page, and decode Mermaid's label entity codes safely via text nodes.
 */
export function wikiDiagramFinish(svg: Element, fontFamily?: string): void {
  const style = svg.querySelector('style');
  if (style && style.textContent) {
    let css = style.textContent.replace(/^\s*@import\s+url\([^)]*\);\s*$/gmu, '');
    if (fontFamily) {
      css = css.replace(/text\s*\{\s*font-family:[^}]*\}/u, `text { font-family: ${fontFamily}; }`);
    }
    const prefix = svg.id ? `#${svg.id}` : '';
    if (prefix) {
      css = css
        .replace(/(^|\n)(\s*)text\s*\{/gu, `$1$2${prefix} text {`)
        .replace(/(^|\n)(\s*)\.mono\s*\{/gu, `$1$2${prefix} .mono {`)
        .replace(/(^|\n)(\s*)svg\s*\{/gu, `$1$2${prefix} {`);
    }
    style.textContent = css;
  }
  for (const node of svg.querySelectorAll('text, tspan')) {
    for (const child of node.childNodes) {
      if (child.nodeType === 3 && child.nodeValue && child.nodeValue.includes('#')) {
        child.nodeValue = child.nodeValue.replace(/#(?:quot|35|lt|gt|amp);/gu, (m) => MERMAID_ENTITIES[m] ?? m);
      }
    }
  }
}

/** A left-to-right flowchart as the server spells one, turned top to bottom; null for any other. */
export function wikiDiagramTurned(source: string): string | null {
  return /^flowchart LR\n/u.test(source) ? source.replace(/^flowchart LR/u, 'flowchart TB') : null;
}

interface Picture {
  svg: string;
  /** Its width as drawn: its viewBox's. */
  width: number;
}

/** An SVG, finished in a template (where nothing in it loads or runs), with its width. */
function picture(svg: string, id?: string, fontFamily?: string, finish = true): Picture {
  const template = document.createElement('template');
  template.innerHTML = svg;
  const drawing = template.content.firstElementChild;
  if (!drawing) return { svg, width: 0 };
  if (finish) {
    if (id && !drawing.id) drawing.setAttribute('id', id);
    wikiDiagramFinish(drawing, fontFamily);
  }
  const width = Number(drawing.getAttribute('viewBox')?.trim().split(/\s+/u)[2] ?? drawing.getAttribute('width'));
  return { svg: template.innerHTML, width: Number.isFinite(width) ? width : 0 };
}

/** The width inside the figure, followed as it changes; null until it has one. */
function useRoom(element: HTMLElement | null): number | null {
  const [room, setRoom] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => {
      const style = getComputedStyle(element);
      const inside = element.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
      setRoom(inside > 0 ? Math.floor(inside) : null);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return room;
}

/**
 * A diagram (wiki `docs.diagram` and session Markdown `mermaid` blocks): drawn with beautiful-mermaid in the
 * page's theme and Orbit's colours, falling back to Mermaid for diagram types beautiful-mermaid does not cover
 * (e.g. gantt, pie, mindmap). A left-to-right flowchart wider than the figure is drawn top to bottom when that is
 * narrower; one still wider scrolls rather than shrinking its words. Its source shows as code when it does not draw.
 */
export function WikiDiagram({
  source,
  className = 'wk-dc-diagram',
  fallback,
}: {
  source: string;
  className?: string;
  fallback?: ReactNode;
}) {
  const theme = usePageTheme();
  const id = `wk-diagram-${useId().replace(/[^A-Za-z0-9_-]/gu, '')}`;
  const [figure, setFigure] = useState<HTMLElement | null>(null);
  const room = useRoom(figure);
  const [drawn, setDrawn] = useState<{ written: Picture; turned: Picture | null } | 'failed' | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      const dark = theme === 'dark';
      const fontFamily = getComputedStyle(document.body).fontFamily;
      const turnedSource = wikiDiagramTurned(source);
      try {
        const bm = await beautifulMermaid();
        if (!live) return null;
        const options = wikiDiagramOptions(dark);
        const written = picture(bm.renderMermaidSVG(wikiDiagramWrap(source), options), id, fontFamily);
        let turned: Picture | null = null;
        if (turnedSource !== null) {
          try {
            turned = picture(bm.renderMermaidSVG(wikiDiagramWrap(turnedSource), options), `${id}-tb`, fontFamily);
          } catch {
            turned = null;
          }
        }
        return { written, turned };
      } catch {
        return enqueueRender(async () => {
          if (!live) return null;
          const draw = await mermaid();
          if (!live) return null;
          draw.initialize(fallbackMermaidOptions(dark, fontFamily));
          const written = picture((await draw.render(id, source)).svg, undefined, undefined, false);
          const turned = turnedSource === null
            ? null
            : await draw.render(`${id}-tb`, turnedSource).then(({ svg }) => picture(svg, undefined, undefined, false), () => null);
          return { written, turned };
        });
      }
    })().then(
      (pictures) => live && pictures && setDrawn(pictures),
      () => live && setDrawn('failed'),
    );
    return () => {
      live = false;
    };
  }, [id, source, theme]);
  if (drawn === 'failed') {
    return fallback ?? (
      <pre className="wk-dc-code">
        <code>{source}</code>
      </pre>
    );
  }
  const shown = drawn === null ? null
    : drawn.turned !== null && room !== null && drawn.written.width > room && drawn.turned.width < drawn.written.width ? drawn.turned : drawn.written;
  return (
    <figure
      ref={setFigure}
      className={className}
      role="img"
      aria-label={WIKI_DOC_DIAGRAM}
      aria-busy={drawn === null}
      dangerouslySetInnerHTML={shown === null ? undefined : { __html: shown.svg }}
    />
  );
}
