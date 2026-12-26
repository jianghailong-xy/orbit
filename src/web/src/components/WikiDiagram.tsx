import { useEffect, useId, useLayoutEffect, useState, type ReactNode } from 'react';
import { useLocale } from '../lib/locale';
import { currentTranslator } from '../lib/localeState';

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
  light: { bg: '#f7f8fa', fg: '#1f2329', line: '#8c95a3', accent: '#646a73', muted: '#57606a', surface: '#ffffff', border: '#cbd2dc' },
  dark: { bg: '#17171a', fg: '#d4d9e0', line: '#7d8594', accent: '#9ba3b2', muted: '#9ba3b2', surface: '#23252b', border: '#424752' },
} as const;

/** Options for beautiful-mermaid: Orbit's light/dark palette, transparent over the figure's fill, and compact spacing. */
export function wikiDiagramOptions(dark: boolean): BeautifulOptions {
  const c = dark ? WIKI_DIAGRAM_COLORS.dark : WIKI_DIAGRAM_COLORS.light;
  return { ...c, transparent: true, padding: 16, nodeSpacing: 22, layerSpacing: 28 };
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
      edgeLabelBackground: c.surface,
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

/** Convert a sharp header `<rect>` inside a rounded container into a top-only rounded `<path>`. */
function roundTopRect(rect: Element, r: number): void {
  const x = Number(rect.getAttribute('x'));
  const y = Number(rect.getAttribute('y'));
  const w = Number(rect.getAttribute('width'));
  const h = Number(rect.getAttribute('height'));
  if (!Number.isFinite(x) || !Number.isFinite(y) || w <= 0 || h <= 0) return;
  const cr = Math.min(r, w / 2, h);
  const path = document.createElementNS(rect.namespaceURI, 'path');
  path.setAttribute(
    'd',
    `M${x},${y + h} V${y + cr} A${cr},${cr} 0 0 1 ${x + cr},${y} H${x + w - cr} A${cr},${cr} 0 0 1 ${x + w},${y + cr} V${y + h} Z`,
  );
  for (const attr of ['fill', 'stroke', 'stroke-width', 'class']) {
    const val = rect.getAttribute(attr);
    if (val !== null) path.setAttribute(attr, val);
  }
  rect.replaceWith(path);
}

/**
 * What beautiful-mermaid drew, finished: remove its Google Fonts `@import` (CSP-safe, zero network),
 * apply the page's font family, scope `<style>` rules and `<defs>` marker IDs to `#id` so multiple
 * inline SVGs never collide, decode Mermaid's label entity codes safely, and align corners, strokes,
 * and edge-label pills with Orbit's card styling.
 */
export function wikiDiagramFinish(svg: Element, fontFamily?: string): void {
  const prefix = svg.id ? `${svg.id}-` : '';
  const style = svg.querySelector('style');
  if (style && style.textContent) {
    let css = style.textContent.replace(/^\s*@import\s+url\([^)]*\);\s*$/gmu, '');
    if (fontFamily) {
      css = css.replace(/text\s*\{\s*font-family:[^}]*\}/u, `text { font-family: ${fontFamily}; }`);
    }
    if (svg.id) {
      const sel = `#${svg.id}`;
      css = css
        .replace(/(^|\n)(\s*)text\s*\{/gu, `$1$2${sel} text {`)
        .replace(/(^|\n)(\s*)\.mono\s*\{/gu, `$1$2${sel} .mono {`)
        .replace(/(^|\n)(\s*)svg\s*\{/gu, `$1$2${sel} {`);
    }
    style.textContent = css;
  }
  // Scope <defs> IDs (e.g. #arrowhead, #seq-arrow) so multiple diagrams on one page never collide.
  if (prefix) {
    const renamed = new Map<string, string>();
    for (const def of svg.querySelectorAll('defs [id]')) {
      const oldId = def.getAttribute('id');
      if (!oldId || oldId.startsWith(prefix)) continue;
      const nextId = prefix + oldId;
      def.setAttribute('id', nextId);
      renamed.set(oldId, nextId);
    }
    if (renamed.size > 0) {
      for (const el of svg.querySelectorAll('*')) {
        for (const attr of ['marker-start', 'marker-mid', 'marker-end', 'clip-path', 'mask', 'fill', 'stroke']) {
          const val = el.getAttribute(attr);
          if (!val || !val.includes('url(#')) continue;
          el.setAttribute(attr, val.replace(/url\(#([^)]+)\)/gu, (m, ref: string) => (renamed.has(ref) ? `url(#${renamed.get(ref)})` : m)));
        }
      }
    }
  }
  // Polish shapes: rounded rectangle cards, rounded subgraph/entity frames, crisp strokes, sleek edge pills.
  for (const rect of svg.querySelectorAll('g.node[data-shape="rectangle"] > rect')) {
    rect.setAttribute('rx', '6');
    rect.setAttribute('ry', '6');
  }
  for (const shape of svg.querySelectorAll('g.node rect, g.node polygon, g.node ellipse, g.node line')) {
    if (shape.getAttribute('stroke-width') === '0.75') shape.setAttribute('stroke-width', '1');
  }
  for (const edge of svg.querySelectorAll('polyline.edge')) {
    edge.setAttribute('stroke-width', '1.2');
    edge.setAttribute('stroke-linejoin', 'round');
  }
  for (const pill of svg.querySelectorAll('g.edge-label > rect')) {
    const y = Number(pill.getAttribute('y'));
    const h = Number(pill.getAttribute('height'));
    if (Number.isFinite(y) && h >= 26) {
      pill.setAttribute('y', String(y + 4));
      pill.setAttribute('height', String(h - 8));
    }
    pill.setAttribute('rx', '6');
    pill.setAttribute('ry', '6');
  }
  for (const [selector, radius] of [['g.subgraph', 8], ['g.entity', 6]] as const) {
    for (const group of svg.querySelectorAll(selector)) {
      const rects = Array.from(group.children).filter((child) => child.tagName.toLowerCase() === 'rect');
      if (rects[0]) {
        rects[0].setAttribute('rx', String(radius));
        rects[0].setAttribute('ry', String(radius));
      }
      if (rects[1]) roundTopRect(rects[1], radius);
    }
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
  onStatus,
}: {
  source: string;
  className?: string;
  fallback?: ReactNode;
  onStatus?: (status: 'loading' | 'ready' | 'failed') => void;
}) {
  useLocale();
  const theme = usePageTheme();
  const id = `wk-diagram-${useId().replace(/[^A-Za-z0-9_-]/gu, '')}`;
  const [figure, setFigure] = useState<HTMLElement | null>(null);
  const room = useRoom(figure);
  const [drawn, setDrawn] = useState<{ written: Picture; turned: Picture | null } | 'failed' | null>(null);
  useEffect(() => {
    onStatus?.(drawn === null ? 'loading' : drawn === 'failed' ? 'failed' : 'ready');
  }, [drawn, onStatus]);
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
      aria-label={currentTranslator().t('wiki.docDiagram')}
      aria-busy={drawn === null}
      dangerouslySetInnerHTML={shown === null ? undefined : { __html: shown.svg }}
    />
  );
}
