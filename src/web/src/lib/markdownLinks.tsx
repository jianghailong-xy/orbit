import type { Element, ElementContent, Root } from 'hast';
import type { AnchorHTMLAttributes } from 'react';
import { defaultUrlTransform, type ExtraProps } from 'react-markdown';
import { SameOriginLink } from '../components/SameOriginLink';
import { AppLink } from '../components/AppLink';
import { SettingsLinkCard } from '../components/SettingsLinkCard';
import { encodeId } from './idCodec';
import { REFERENCE_KIND_ICONS } from './referenceKindIcons';
import { settingPlace, type SettingPlace } from './settingsChange';

/** `#`-references the composer materialises, and the same links agents are told to write when they
 *  name a task, session, project or list to the user (runner-go agent_instructions.go), so a reply
 *  reads as titles rather than bare ids. Both spellings of the id are accepted, since what a client
 *  holds is the base62 public id and older messages may carry the raw uuid. */
const ORBIT_REFERENCE_RE = /^orbit-(list|task|session|project|workspace|machine):([0-9a-zA-Z-]+)$/;
/** A Settings row an agent links (docs/settings-from-conversation-design.md §6): `orbit-settings:<key or anchor>`. */
const ORBIT_SETTINGS_RE = /^orbit-settings:([A-Za-z][A-Za-z0-9]*)$/;
const LONE_SETTINGS_LINK_RE = /^\[([^\]]*)\]\((orbit-settings:([A-Za-z][A-Za-z0-9]*))\)$/;

/** The Settings row a standalone `[label](orbit-settings:<key>)` block names, or null for any other block. */
export function loneSettingsPlace(text: string): SettingPlace | null {
  const m = LONE_SETTINGS_LINK_RE.exec(text.trim());
  return m ? settingPlace(m[3]) : null;
}

/**
 * react-markdown's built-in urlTransform blanks any href whose scheme isn't on its allow-list
 * (http, https, mailto, …), so a `#`-reference would reach ReferenceLink as href="" — which in an
 * SPA reloads the page on click. Let references through untouched and defer every other URL to the
 * default (XSS-safe) transform so javascript:/data: links stay neutralized.
 *
 * Passed together with ReferenceLink by every surface that renders what a person or an agent wrote
 * as Markdown: a task's comments, a project's goal, instructions and criteria, the approval cards,
 * and the transcript, whose own transform also lets its attachments through.
 */
export function referenceUrlTransform(url: string): string {
  const trimmed = url.trim();
  if (ORBIT_REFERENCE_RE.test(trimmed) || ORBIT_SETTINGS_RE.test(trimmed)) return trimmed;
  return defaultUrlTransform(url);
}

const REFERENCE_ROUTES = {
  list: { base: '/lists', label: 'Task list' },
  task: { base: '/tasks', label: 'Task' },
  session: { base: '/sessions', label: 'Session' },
  project: { base: '/projects', label: 'Project' },
  // What the composer's `@` names besides a session (docs/mocks/at-workspace-machine): its Settings page.
  workspace: { base: '/settings/workspaces', label: 'Workspace' },
  machine: { base: '/settings/machines', label: 'Machine' },
} as const;

/**
 * The route a `#`-reference points at, or null when the href is not one — including when the id
 * is unparseable, which prose is entitled to contain. A bad reference falls through to a plain
 * inert link rather than throwing inside the renderer and blanking the whole message.
 */
function referenceRoute(
  href: unknown,
): { path: string; label: string; kind: keyof typeof REFERENCE_ROUTES } | null {
  if (typeof href !== 'string') return null;
  const m = ORBIT_REFERENCE_RE.exec(href.trim());
  if (!m) return null;
  try {
    const id = encodeId(m[2]);
    const kind = m[1] as keyof typeof REFERENCE_ROUTES;
    const { base, label } = REFERENCE_ROUTES[kind];
    return { path: `${base}/${id}`, label, kind };
  } catch {
    return null;
  }
}

/**
 * The `a` of that Markdown. A `#`-reference routes to the thing it names inside the app; an
 * `orbit-settings:` link is drawn as the Open in Settings card; any other link keeps SameOriginLink's
 * page-content semantics. A settings link naming no row reads as its words.
 */
export function ReferenceLink({
  node,
  href,
  title,
  children,
  'data-gap': _gap,
  ...rest
}: AnchorHTMLAttributes<HTMLAnchorElement> & ExtraProps & { 'data-gap'?: string }) {
  const settings = typeof href === 'string' ? ORBIT_SETTINGS_RE.exec(href.trim()) : null;
  if (settings) {
    const place = settingPlace(settings[1]);
    return place ? <SettingsLinkCard place={place} /> : <>{children}</>;
  }
  const to = referenceRoute(href);
  if (to) {
    return (
      <AppLink className={`md-reference${gapClass(node)}`} to={to.path} title={to.label}>
        <span className="md-reference-icon" aria-hidden="true">
          {REFERENCE_KIND_ICONS[to.kind]}
        </span>
        <span className="md-reference-name">{children}</span>
      </AppLink>
    );
  }
  return (
    <SameOriginLink {...rest} href={href} title={title}>
      {children}
    </SameOriginLink>
  );
}

/** A letter, digit or ideograph: what a reference needs a little room from. */
const WORD_CHAR = /[\p{L}\p{N}]/u;

function textOf(node: ElementContent | undefined): string {
  if (!node) return '';
  if (node.type === 'text') return node.value;
  return node.type === 'element' ? node.children.map(textOf).join('') : '';
}

function markGaps(parent: Root | Element): void {
  const children = parent.children as ElementContent[];
  children.forEach((node, i) => {
    if (node.type !== 'element') return;
    if (node.tagName !== 'a') {
      markGaps(node);
      return;
    }
    const gaps: string[] = [];
    if (WORD_CHAR.test(textOf(children[i - 1]).slice(-1))) gaps.push('before');
    if (WORD_CHAR.test(Array.from(textOf(children[i + 1]))[0] ?? '')) gaps.push('after');
    if (gaps.length) node.properties.dataGap = gaps.join(' ');
  });
}

/**
 * Room around a link drawn as an icon and a name (a `#`-reference, an inline file), only where it
 * would otherwise touch a word. Chinese prose has no spaces, so such a link runs into the words on
 * either side; beside a space or punctuation (`，`, `;`) the gap is already there and adding one would
 * double it. It marks every link with `data-gap`, and the renderer of each kind turns that into
 * `gapClass`; an ordinary link ignores it.
 */
export function rehypeReferenceGaps() {
  return (tree: Root): void => markGaps(tree);
}

/** The classes `rehypeReferenceGaps` asks for on this link: ` has-gap-before`, ` has-gap-after`, or ''. */
export function gapClass(node: Element | undefined): string {
  const gap = node?.properties.dataGap;
  if (typeof gap !== 'string') return '';
  return gap.split(' ').map((side) => ` has-gap-${side}`).join('');
}
