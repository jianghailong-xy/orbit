import { createHash } from 'node:crypto';

import { BadRequestException } from '@nestjs/common';
import type { ManagedService, ManagedServiceRelease, Prisma, PrismaClient } from '@prisma/client';

/** The one component of an App made without a list of them. */
export const WEB_COMPONENT = 'web';

/**
 * The folders an App keeps across deploys (docs/cloud-services-design.md §9.7): each a name, unique in the App, and the
 * absolute path it is mounted at in the one component it belongs to. Everything else on the App's disk is replaced by a
 * deploy.
 */
export interface ServiceFolder {
  name: string;
  path: string;
  component: string;
  /** The image declares it (VOLUME), and nobody listed it. */
  fromImage?: true;
}

/** A path an image declares that is not kept, and why. */
export interface FolderNotKept {
  path: string;
  reason: string;
}

export const SERVICE_FOLDERS_MAX = 16;
const NAME = /^[a-z][a-z0-9-]{0,30}$/;
/** Mounted by the supervisor, with everything below them. */
const RESERVED_TREES = ['/proc', '/sys', '/dev', '/run', '/.orbit'];
/** Folders of the image itself: keeping one would hold back every later release's own files. */
const SYSTEM_PATHS = ['/etc', '/etc/hosts', '/etc/hostname', '/etc/resolv.conf', '/usr', '/bin', '/sbin', '/lib', '/lib64'];

const inside = (path: string, parent: string) => path === parent || path.startsWith(`${parent}/`);
const overlap = (a: string, b: string) => inside(a, b) || inside(b, a);

/** Why nothing can be kept at a path, or null. A symbolic link in it is refused by the supervisor. */
export function pathRefusal(path: unknown): string | null {
  if (typeof path !== 'string' || !path.startsWith('/')) return 'give an absolute path, such as /app/uploads.';
  // eslint-disable-next-line no-control-regex
  if (path.length > 256 || /[\x00-\x1f\x7f]/.test(path)) return 'it is too long or has control characters.';
  if (path === '/') return '/ is the whole app. List the folders its data is in.';
  if (path.slice(1).split('/').some((part) => part === '' || part === '.' || part === '..')) {
    return 'write it without "..", ".", "//" or a "/" at the end.';
  }
  if (RESERVED_TREES.some((tree) => inside(path, tree))) return 'Orbit provides that folder itself.';
  if (SYSTEM_PATHS.includes(path)) return 'it belongs to the system the app runs on.';
  return null;
}

/** One component's list as asked for, checked and in order of name. */
export function parseServiceFolders(raw: unknown): Omit<ServiceFolder, 'component'>[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new BadRequestException('folders must be a list of { name, path }.');
  if (raw.length > SERVICE_FOLDERS_MAX) throw new BadRequestException(`An app keeps at most ${SERVICE_FOLDERS_MAX} folders.`);
  const folders = raw.map((item: unknown) => {
    const { name, path } = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    if (typeof name !== 'string' || !NAME.test(name)) {
      throw new BadRequestException('A folder name is 1 to 31 lowercase letters, digits and hyphens, and starts with a letter.');
    }
    const refusal = pathRefusal(path);
    if (refusal) throw new BadRequestException(`The folder ${name} cannot be kept at that path: ${refusal}`);
    return { name, path: path as string };
  }).sort((a, b) => (a.name < b.name ? -1 : 1));
  folders.forEach((a, i) => folders.slice(i + 1).forEach((b) => {
    if (a.name === b.name) throw new BadRequestException(`The folder name ${a.name} is used twice.`);
    if (a.path === b.path) throw new BadRequestException(`The folders ${a.name} and ${b.name} have the same path.`);
    if (overlap(a.path, b.path)) throw new BadRequestException(`The folders ${a.name} and ${b.name} are inside one another.`);
  }));
  return folders;
}

/** Refuses a new name over a folder this component has now: its data would stay under the old name, and look lost. */
export function refuseRenamedFolder(mounted: ServiceFolder[], next: ServiceFolder[]): void {
  for (const folder of next) {
    if (mounted.some(({ name }) => name === folder.name)) continue;
    const old = mounted.find(({ path }) => overlap(path, folder.path));
    if (old) {
      throw new BadRequestException(
        `The app keeps ${old.path} as ${old.name}. Use the name ${old.name} to go on with its data`
        + (old.fromImage ? '.' : `, or leave ${old.name} out of one deploy before you list ${folder.name}.`),
      );
    }
  }
}

/** Reads a stored list. Only checked ones are ever written. One from before components belongs to `web`. */
export function storedFolders(json: Prisma.JsonValue): ServiceFolder[] {
  return (json as unknown as (Omit<ServiceFolder, 'component'> & { component?: string })[])
    .map(({ name, path, component, fromImage }) => ({ name, path, component: component ?? WEB_COMPONENT, ...(fromImage ? { fromImage } : {}) }));
}

/** Every folder in the data area: those mounted now, and those a later deploy left out, whose data stays on the disk. */
export function keptFolders(
  row: Pick<ManagedService, 'folders'>, releases: Pick<ManagedServiceRelease, 'folders' | 'liveAt'>[],
): (ServiceFolder & { mounted: boolean })[] {
  const folders = new Map(storedFolders(row.folders).map((folder) => [folder.name, { ...folder, mounted: true }]));
  for (const release of releases) {
    if (!release.liveAt) continue;
    for (const folder of storedFolders(release.folders)) {
      if (!folders.has(folder.name)) folders.set(folder.name, { ...folder, mounted: false });
    }
  }
  return [...folders.values()];
}

export const folderText = ({ name, path, fromImage }: Omit<ServiceFolder, 'component'>): string =>
  `${name} (${path}${fromImage ? ', declared by the image' : ''})`;

/** What a deploy keeps, in words for the owner. */
export function keptSentence(folders: Omit<ServiceFolder, 'component'>[]): string {
  return folders.length
    ? `Kept after a deploy: ${folders.map(folderText).join(', ')}. Everything else is replaced.`
    : 'Nothing is kept after a deploy.';
}

/** What an image declares, as paths: in order, each once, without the "/" a Dockerfile may end one with. */
export const declaredPaths = (volumes: readonly string[]): string[] =>
  [...new Set(volumes.map((path) => (path.length > 1 ? path.replace(/\/+$/, '') || '/' : path)))].sort();

/**
 * Keeps what a component's image declares, beside what is listed: a listed folder wins where the two meet, and what
 * cannot be kept is reported. A path goes on with the data it had: `mounted` are the App's folders of now, and `known`
 * those with every earlier release's, the newest first.
 */
export function addImageFolders(
  component: string, volumes: readonly string[], folders: ServiceFolder[], mounted: ServiceFolder[], known: ServiceFolder[],
): { folders: ServiceFolder[]; notKept: FolderNotKept[] } {
  const all = [...folders];
  const notKept: FolderNotKept[] = [];
  const listed = (folder: ServiceFolder) => all.some(({ name }) => name === folder.name);
  for (const path of declaredPaths(volumes)) {
    const own = all.filter((folder) => folder.component === component);
    if (own.some((folder) => inside(path, folder.path))) continue;
    const data = [...own.filter(({ fromImage }) => fromImage), ...mounted.filter((folder) => folder.component === component && !listed(folder))]
      .find((folder) => folder.path !== path && overlap(folder.path, path));
    if (data) {
      // Kept until now for another path: to mount this one instead would look like lost data.
      throw new BadRequestException(
        `The image keeps ${path}, and the app has data in ${data.path}, as ${data.name}. One is inside the other, so Orbit cannot keep both. `
        + `List the folder ${data.name} at the path where the new version looks for that data.`,
      );
    }
    const within = own.find((folder) => inside(folder.path, path));
    const before = known.find((folder) => folder.component === component && folder.path === path && !listed(folder));
    const full = all.length >= SERVICE_FOLDERS_MAX ? `an app keeps at most ${SERVICE_FOLDERS_MAX} folders.` : null;
    if (full && before && mounted.includes(before)) throw new BadRequestException(`${before.name} (${path}) has data, and ${full} List fewer.`);
    const reason = pathRefusal(path) ?? (within ? `it has the folder ${within.name} (${within.path}) inside it.` : full);
    if (reason) notKept.push({ path, reason });
    else all.push({ name: before?.name ?? folderNameFor(component, path, [...all, ...known].map(({ name }) => name)), path, component, fromImage: true });
  }
  return { folders: all.sort((a, b) => (a.name < b.name ? -1 : 1)), notKept };
}

/** A name for a path nobody named: /var/lib/mysql is var-lib-mysql. */
function folderNameFor(component: string, path: string, taken: string[]): string {
  const plain = path.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '');
  if (NAME.test(plain) && !taken.includes(plain)) return plain;
  const digest = createHash('sha256').update(`${component}:${path}`).digest('hex').slice(0, 8);
  return `${(plain || 'folder').slice(0, 22).replace(/-+$/, '')}-${digest}`;
}

/** The release a service runs or is being brought to. */
export function targetRelease(
  db: Pick<PrismaClient, 'managedServiceRelease'>, row: Pick<ManagedService, 'id' | 'targetReleaseId'>,
): Promise<ManagedServiceRelease> {
  return db.managedServiceRelease.findFirstOrThrow({
    where: { serviceId: row.id, ...(row.targetReleaseId ? { id: row.targetReleaseId } : {}) }, orderBy: { sequence: 'desc' },
  });
}
