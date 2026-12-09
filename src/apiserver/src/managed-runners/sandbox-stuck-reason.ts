import type { KubeEvent, Pod } from './kube-client';
import { sandboxImagePullRef } from './managed-sandbox-pods';

/**
 * A stuck Pod's reason (docs/sandbox-design.md §16.12, S34): what a sandbox's failure quotes when a Pod it waited on
 * did not start by its state's deadline. Kubernetes' own words, read when it fails, in this order: the scheduler's
 * condition, a container's waiting reason and message, or the Pod's latest event. "Pulling its image" is said only
 * when Kubernetes' event says so.
 *
 * Before anything is quoted it is cleaned (`cleanKubernetesText`): the cluster's addresses and names are the
 * operator's, as the quota's figures are (§5). The node's name becomes "the node"; the default image's reference,
 * which names the deployment's registry, becomes `orbit-sandbox`, while the agent's own `imageRef` is kept; every
 * other URL, host:port, IPv4 and IPv6 address and cluster DNS name becomes "[address]"; and the volume's own names
 * become "its volume". The quote is at most 300 characters.
 */

/** The longest quote of Kubernetes' reason and message, after cleaning (§16.12). */
export const STUCK_QUOTE_MAX = 300;
/** A reason is quoted only when it is one word of letters, at most this long. */
const REASON_MAX = 64;

/** What the cleaning needs to know about the sandbox whose Pod is quoted. */
export interface StuckReasonContext {
  /** The image the agent asked for, kept as written; with its digest, the reference the unpack Pod pulls is kept too. */
  imageRef: string;
  imageDigest?: string | null;
  /** The profile's default image, which names the deployment's registry: said as `orbit-sandbox`. */
  defaultImage: string;
  /** The nodes the Pod or its events name (`spec.nodeName`, an event's `source.host`). */
  nodeNames: string[];
  /** The volume's own names: its PersistentVolume, CSI and RBD handles, when known. Generic forms are taken out anyway. */
  volumeNames?: string[];
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The forms an image reference takes in Kubernetes' messages: as written, and as containerd normalizes Docker Hub's. */
function imageForms(ref: string, digest?: string | null): string[] {
  const forms = new Set<string>([ref]);
  if (digest) forms.add(sandboxImagePullRef(ref, digest));
  for (const form of [...forms]) {
    const first = form.split('/')[0];
    const hosted = form.includes('/') && (first.includes('.') || first.includes(':') || first === 'localhost');
    if (!hosted) forms.add(form.includes('/') ? `docker.io/${form}` : `docker.io/library/${form}`);
  }
  // Longest first, so a reference is never half replaced by a shorter form of itself.
  return [...forms].sort((a, b) => b.length - a.length);
}

// A URL ends before the punctuation that follows it in a sentence ("…/manifests/sha256:…: 429").
const URL_RE = /\b[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^\s"'<>)\]]*[^\s"'<>)\].,;:]/g;
const IPV6_BRACKETED_RE = /\[[0-9a-fA-F:.]*:[0-9a-fA-F:.]*\](?::\d{1,5})?/g;
// An IPv6 address with "::", or all eight groups; a time such as 23:25:41 has neither.
const IPV6_RE = /(?<![\w:])(?:(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){0,6}[0-9a-fA-F]{0,4}::(?:[0-9a-fA-F]{1,4}:){0,6}[0-9a-fA-F]{0,4})(?![\w:])/g;
const IPV4_RE = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?\b/g;
const CLUSTER_NAME_RE = /\b[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*\.(?:svc|cluster\.local|local|internal)\b(?::\d{1,5})?/g;
const HOST_PORT_RE = /\b[a-zA-Z][a-zA-Z0-9-]*(?:\.[a-zA-Z0-9-]+)*:\d{1,5}\b/g;
const VOLUME_RES = [
  /\bpvc-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g,
  /\bcsi-vol-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g,
  // Ceph-CSI's volume handle: version, cluster id length, cluster id, pool id, image uuid.
  /\b\d{4}-\d{4}-[a-zA-Z0-9_.-]+?-[0-9a-f]{16}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g,
];

/** Kubernetes' text with the cluster's addresses and names taken out (§16.12), in the order the design gives. */
export function cleanKubernetesText(text: string, context: StuckReasonContext): string {
  const kept: string[] = [];
  const keep = (value: string) => `\u0000${kept.push(value) - 1}\u0000`;
  let out = text;
  // The volume's own names first: an RBD image may sit inside a path the address rule would take whole.
  for (const name of [...(context.volumeNames ?? [])].filter(Boolean).sort((a, b) => b.length - a.length)) {
    out = out.split(name).join(keep('its volume'));
  }
  for (const re of VOLUME_RES) out = out.replace(re, () => keep('its volume'));
  for (const node of [...new Set(context.nodeNames.filter(Boolean))].sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(`(?<![\\w.-])${escape(node)}(?![\\w-])`, 'g'), () => keep('the node'));
  }
  const isDefault = context.imageRef === context.defaultImage;
  for (const form of imageForms(context.defaultImage, isDefault ? context.imageDigest : null)) out = out.split(form).join(keep('orbit-sandbox'));
  if (!isDefault) for (const form of imageForms(context.imageRef, context.imageDigest)) out = out.split(form).join(keep(form));
  // A digest is not an address, though it has a colon and may start with digits.
  out = out.replace(/\bsha256:[0-9a-f]{6,64}\b/g, (digest) => keep(digest));
  out = out
    .replace(URL_RE, '[address]')
    .replace(IPV6_BRACKETED_RE, '[address]')
    .replace(IPV6_RE, (match) => (match === '::' ? match : '[address]'))
    .replace(IPV4_RE, '[address]')
    .replace(CLUSTER_NAME_RE, '[address]')
    .replace(HOST_PORT_RE, '[address]');
  // eslint-disable-next-line no-control-regex
  return out.replace(/\u0000(\d+)\u0000/g, (_m, index: string) => kept[Number(index)]);
}

/**
 * "Reason: message" as a failure quotes it: the reason only when it is one word of letters of at most 64, the message
 * with each run of white space made one space, both cleaned, together at most 300 characters; a longer one is cut at
 * the last space before it and ends with "…". Empty when Kubernetes said nothing.
 */
export function quoteKubernetes(reason: string | undefined, message: string | undefined, context: StuckReasonContext): string {
  const word = reason && reason.length <= REASON_MAX && /^[A-Za-z]+$/.test(reason) ? reason : '';
  const said = cleanKubernetesText((message ?? '').replace(/\s+/g, ' ').trim(), context);
  const whole = word && said ? `${word}: ${said}` : word || said;
  if (whole.length <= STUCK_QUOTE_MAX) return whole;
  const room = whole.slice(0, STUCK_QUOTE_MAX - 1);
  const space = room.lastIndexOf(' ');
  return `${(space > 0 ? room.slice(0, space) : room).replace(/[\s,;:]+$/, '')}…`;
}

/** The waiting reasons of a container that is only being made, which say nothing of their own (§16.12, 3 and 4). */
const ONLY_BEING_MADE = ['ContainerCreating', 'PodInitializing'];

/** When an event was last seen: its series' last observation, else its last timestamp, else its event time. */
export function eventTime(event: KubeEvent): number {
  const at = event.series?.lastObservedTime ?? event.lastTimestamp ?? event.eventTime ?? event.firstTimestamp;
  const parsed = at ? Date.parse(at) : NaN;
  return Number.isNaN(parsed) ? 0 : parsed;
}

/** The latest of `events`, by `eventTime`; the later-listed one of two seen at the same time. */
function latest(events: KubeEvent[]): KubeEvent | undefined {
  return events.reduce<KubeEvent | undefined>((best, event) => (!best || eventTime(event) >= eventTime(best) ? event : best), undefined);
}

/** What a Pod waits on, as §16.12 reads it: Kubernetes' reason, or `null` when a container runs (Orbit's own step). */
export type PodStuckReading =
  | { kind: 'kubernetes'; clause: string }
  | { kind: 'running' }
  | { kind: 'events'; uid: string };

/**
 * The first three of §16.12's steps, from the Pod alone: not placed (its `PodScheduled` condition), or placed with a
 * container waiting for a reason of its own. A Pod whose containers are only being made needs its events (`events`);
 * one with a container running waits on a step of Orbit's (`running`).
 */
export function readStuckPod(pod: Pod, context: StuckReasonContext): PodStuckReading {
  const nodes = [pod.spec.nodeName ?? '', ...context.nodeNames];
  const ctx = { ...context, nodeNames: nodes };
  if (!pod.spec.nodeName) {
    const scheduled = pod.status?.conditions?.find((c) => c.type === 'PodScheduled' && c.status === 'False');
    const quoted = scheduled ? quoteKubernetes(scheduled.reason, scheduled.message, ctx) : '';
    return { kind: 'kubernetes', clause: quoted ? `its Pod was not placed on a node: Kubernetes said ${quoted}` : 'its Pod was not placed on a node, and Kubernetes gave no reason' };
  }
  const all = [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])];
  const waiting = all.find((c) => c.state?.waiting?.reason && !ONLY_BEING_MADE.includes(c.state.waiting.reason));
  if (waiting) {
    const quoted = quoteKubernetes(waiting.state!.waiting!.reason, waiting.state!.waiting!.message, ctx);
    return { kind: 'kubernetes', clause: `its ${waiting.name} container did not start: Kubernetes said ${quoted}` };
  }
  // A Pod in phase Running has its containers made: what it waits on is a step of Orbit's own.
  if (pod.status?.phase === 'Running' || all.some((c) => c.state?.running)) return { kind: 'running' };
  return { kind: 'events', uid: pod.metadata.uid ?? '' };
}

/**
 * §16.12's fourth step: the Pod's latest event of type Warning, or with none its latest event of any type. `events`
 * null: the list was refused or failed, which says Kubernetes gave no reason.
 */
export function eventClause(events: KubeEvent[] | null, context: StuckReasonContext): string {
  const warning = latest((events ?? []).filter((e) => e.type === 'Warning'));
  const chosen = warning ?? latest(events ?? []);
  const frame = 'its Pod was on a node and its containers had not started';
  if (!chosen) return `${frame}, and Kubernetes gave no reason`;
  const ctx = { ...context, nodeNames: [chosen.source?.host ?? '', chosen.reportingInstance ?? '', ...context.nodeNames] };
  const quoted = quoteKubernetes(chosen.reason, chosen.message, ctx);
  if (!quoted) return `${frame}, and Kubernetes gave no reason`;
  return `${frame}: Kubernetes' latest ${warning ? 'warning' : 'event'} was ${quoted}`;
}
