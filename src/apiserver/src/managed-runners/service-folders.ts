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
}

export const SERVICE_FOLDERS_MAX = 16;
const NAME = /^[a-z][a-z0-9-]{0,30}$/;
/** Mounted by the supervisor, with everything below them. */
const RESERVED_TREES = ['/proc', '/sys', '/dev', '/run', '/.orbit'];
/** Folders of the image itself: keeping one would hold back every later release's own files. */
const SYSTEM_PATHS = ['/etc', '/etc/hosts', '/etc/hostname', '/etc/resolv.conf', '/usr', '/bin', '/sbin', '/lib', '/lib64'];

const inside = (path: string, parent: string) => path === parent || path.startsWith(`${parent}/`);
const overlap = (a: string, b: string) => inside(a, b) || inside(b, a);

/** One component's list as asked for, checked and in order of name. A symbolic link in a path is refused by the supervisor. */
export function parseServiceFolders(raw: unknown): Omit<ServiceFolder, 'component'>[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) throw new BadRequestException('folders must be a list of { name, path }.');
  if (raw.length > SERVICE_FOLDERS_MAX) throw new BadRequestException(`An app keeps at most ${SERVICE_FOLDERS_MAX} folders.`);
  const folders = raw.map((item: unknown) => {
    const { name, path } = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    if (typeof name !== 'string' || !NAME.test(name)) {
      throw new BadRequestException('A folder name is 1 to 31 lowercase letters, digits and hyphens, and starts with a letter.');
    }
    const refuse = (why: string) => new BadRequestException(`The folder ${name} cannot be kept at that path: ${why}`);
    if (typeof path !== 'string' || !path.startsWith('/')) throw refuse('give an absolute path, such as /app/uploads.');
    // eslint-disable-next-line no-control-regex
    if (path.length > 256 || /[\x00-\x1f\x7f]/.test(path)) throw refuse('it is too long or has control characters.');
    if (path === '/') throw refuse('/ is the whole app. List the folders its data is in.');
    if (path.slice(1).split('/').some((part) => part === '' || part === '.' || part === '..')) {
      throw refuse('write it without "..", ".", "//" or a "/" at the end.');
    }
    if (RESERVED_TREES.some((tree) => inside(path, tree))) throw refuse('Orbit provides that folder itself.');
    if (SYSTEM_PATHS.includes(path)) throw refuse('it belongs to the system the app runs on.');
    return { name, path };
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
        `The app keeps ${old.path} as ${old.name}. Use the name ${old.name} to go on with its data, `
        + `or leave ${old.name} out of one deploy before you list ${folder.name}.`,
      );
    }
  }
}

/** Reads a stored list. Only checked ones are ever written. One from before components belongs to `web`. */
export function storedFolders(json: Prisma.JsonValue): ServiceFolder[] {
  return (json as unknown as (Omit<ServiceFolder, 'component'> & { component?: string })[])
    .map(({ name, path, component }) => ({ name, path, component: component ?? WEB_COMPONENT }));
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

/** What a deploy keeps, in words for the owner. */
export function keptSentence(folders: Omit<ServiceFolder, 'component'>[]): string {
  return folders.length
    ? `Kept after a deploy: ${folders.map(({ name, path }) => `${name} (${path})`).join(', ')}. Everything else is replaced.`
    : 'Nothing is kept after a deploy.';
}

/** The release a service runs or is being brought to. */
export function targetRelease(
  db: Pick<PrismaClient, 'managedServiceRelease'>, row: Pick<ManagedService, 'id' | 'targetReleaseId'>,
): Promise<ManagedServiceRelease> {
  return db.managedServiceRelease.findFirstOrThrow({
    where: { serviceId: row.id, ...(row.targetReleaseId ? { id: row.targetReleaseId } : {}) }, orderBy: { sequence: 'desc' },
  });
}
