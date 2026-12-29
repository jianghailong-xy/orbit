import { randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException } from '@nestjs/common';
import type { ManagedService, ManagedServiceRelease, ManagedServiceSourceKind, Prisma, PrismaClient } from '@prisma/client';
import { toUuid } from '@orbit/shared';

import {
  addImageFolders, type FolderNotKept, parseServiceFolders, refuseRenamedFolder, SERVICE_FOLDERS_MAX, type ServiceFolder, storedFolders,
  targetRelease, WEB_COMPONENT,
} from './service-folders';
import { DATABASE_URL, POSTGRES_COMMAND, POSTGRES_DATA_PATH, POSTGRES_IMAGE, POSTGRES_PORT } from './service-postgres';
import { isValidServiceSecretName } from './service-secret-crypto';
import { PREVIEW_INGRESS_PORT } from './sandbox-preview';

/**
 * The components of an App (docs/cloud-services-design.md §9.9). Each is one process with its own files, user, port,
 * variables, secrets, kept folders and log; all of them run in the App's one Pod. A release lists its components, so a
 * return to the previous version brings its code, commands and variables back together.
 */
export type ServiceSourceSpec = { sandboxId: string } | { image: string };

/** What an image says of how its programs run. */
export interface ComponentImage {
  env: string[];
  user: string | null;
  workingDir: string | null;
  /** The paths it declares as VOLUME. Missing in a release from before they were read. */
  volumes?: string[];
}

/** A component as a release stores it. Its secrets are in ManagedServiceSecret and never here. */
export interface ServiceComponent {
  name: string;
  preset: 'postgres' | null;
  sourceKind: ManagedServiceSourceKind;
  sourceSandboxId: string | null;
  imageRef: string | null;
  imageDigest: string | null;
  /** Null for a release from before components, which passed none of it. */
  image: ComponentImage | null;
  command: string;
  /** As asked for: null leaves the choice to the image, or to Orbit where the image says root. */
  user: string | null;
  /** The user it runs as. Null is root, which only an App with one component may use. */
  runUser: string | null;
  port: number;
  healthPath: string | null;
  stopSignal: string | null;
  /** Started once these are healthy, and stopped before them. */
  dependsOn: string[];
  environment: Record<string, string>;
  requiredSecrets: string[];
  /** This one has the App's URL. */
  url: boolean;
  /** Its root filesystem on the volume, and whether it is there. */
  rootDir: string;
  ready: boolean;
  /** What its image declares and the App does not keep. Left out when there is nothing. */
  notKept?: FolderNotKept[];
}

/** A component as someone asks for it: whole at create, and only what changes at a deploy. */
export interface ComponentInput {
  name: string;
  remove?: true;
  preset?: 'postgres';
  from?: ServiceSourceSpec;
  command?: string;
  user?: string | null;
  port?: number;
  healthPath?: string | null;
  stopSignal?: string | null;
  dependsOn?: string[];
  environment?: Record<string, string>;
  requiredSecrets?: string[];
  folders?: { name: string; path: string }[];
  url?: boolean;
}

export const SERVICE_COMPONENTS_MAX = 8;
const VARIABLES_MAX = 100;
const VARIABLE_MAX_BYTES = 16 * 1024;
/** Of one App, as JSON. With the secrets and the images' own variables it fits the supervisor's 1 MiB. */
const APP_VARIABLES_MAX_BYTES = 192 * 1024;
const IMAGE_VARIABLES_MAX_BYTES = 24 * 1024;
export const APP_SECRETS_MAX = 64;
export const APP_SECRETS_MAX_BYTES = 128 * 1024;

const COMPONENT_NAME = /^[a-z][a-z0-9-]{0,30}$/;
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const USER = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}(:[A-Za-z0-9_][A-Za-z0-9_.-]{0,63})?$/;
/** The supervisor's own list (src/sandbox-init/service.go). */
export const SERVICE_STOP_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGQUIT', 'SIGHUP', 'SIGUSR1', 'SIGUSR2', 'SIGWINCH'];

const bad = (message: string) => new BadRequestException(message);
const isRoot = (user: string | null): boolean => user === null || /^(root|0+)(:|$)/.test(user);
const has = (object: object, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key);

export function normalizeServiceSource(raw: unknown): ServiceSourceSpec {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('from must specify either { sandboxId } or { image }.');
  const obj = raw as Record<string, unknown>;
  const sandboxId = typeof obj.sandboxId === 'string' ? obj.sandboxId.trim() : '';
  const image = typeof obj.image === 'string' ? obj.image.trim() : '';
  if (!sandboxId === !image) throw bad('from must specify exactly one of sandboxId or image.');
  if (image) return { image };
  try {
    return { sandboxId: toUuid(sandboxId) };
  } catch {
    throw bad('from.sandboxId is not a valid sandbox ID.');
  }
}

export function parseComponentName(raw: unknown): string {
  if (typeof raw !== 'string' || !COMPONENT_NAME.test(raw) || raw === 'localhost') {
    throw bad('A component name is 1 to 31 lowercase letters, digits and hyphens, and starts with a letter.');
  }
  return raw;
}

/** The variables as asked for. Numbers and booleans are written as text, as an environment holds nothing else. */
export function parseEnvironment(raw: unknown): Record<string, string> {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) throw bad('environment must be an object of names and values.');
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > VARIABLES_MAX) throw bad(`A component has at most ${VARIABLES_MAX} environment variables.`);
  return Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, value]) => {
    if (!VARIABLE_NAME.test(name)) {
      throw bad(`${JSON.stringify(name.slice(0, 80))} is not a variable name: use letters, digits and "_", and start with a letter or "_".`);
    }
    if (/^ORBIT_/i.test(name)) throw bad(`${name} is a name Orbit keeps for itself.`);
    const text = typeof value === 'number' || typeof value === 'boolean' ? String(value) : value;
    if (typeof text !== 'string' || text.includes('\0')) throw bad(`The value of ${name} must be text.`);
    if (Buffer.byteLength(text) > VARIABLE_MAX_BYTES) throw bad(`The value of ${name} is longer than ${VARIABLE_MAX_BYTES / 1024} KiB.`);
    return [name, text];
  }));
}

const optionalText = (raw: unknown): string | null => (typeof raw === 'string' && raw.trim() ? raw.trim() : null);

/** One component as asked for, checked by itself. Only the fields that were given are in the answer. */
function parseComponent(raw: Record<string, unknown>, name: string, whole: boolean): ComponentInput {
  const given = (key: string) => raw[key] !== undefined;
  const input: ComponentInput = { name };
  if (raw.remove === true) {
    if (whole) throw bad('There is nothing to remove from an app that is being created.');
    return { name, remove: true };
  }
  if (given('preset') && raw.preset !== null) {
    if (raw.preset !== 'postgres') throw bad('The only preset is "postgres".');
    const own = ['from', 'command', 'user', 'port', 'healthPath', 'stopSignal', 'environment', 'requiredSecrets', 'folders', 'dependsOn'];
    const extra = own.find((key) => {
      const value = raw[key];
      return value !== undefined && value !== null && !(typeof value === 'object' && Object.keys(value).length === 0);
    });
    if (extra) throw bad(`Orbit sets ${extra} for the postgres preset. Give only its name.`);
    if (raw.url === true) throw bad('A database cannot have the URL.');
    if (name.length > 26) throw bad('The name of a postgres component is at most 26 characters.');
    return { name, preset: 'postgres' };
  }
  if (whole || given('from')) input.from = normalizeServiceSource(raw.from);
  if (whole || given('command')) {
    if (typeof raw.command !== 'string' || !raw.command.trim() || raw.command.includes('\0')) throw bad('A service command is required.');
    if (raw.command.length > 4096) throw bad('A service command is at most 4096 characters.');
    input.command = raw.command;
  }
  if (whole || given('port')) {
    const port = typeof raw.port === 'number' ? raw.port : Number(raw.port);
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === PREVIEW_INGRESS_PORT) {
      throw bad('Choose a service port from 1024 to 65535 other than 7421.');
    }
    input.port = port;
  }
  if (given('healthPath')) {
    input.healthPath = optionalText(raw.healthPath);
    if (input.healthPath && (!input.healthPath.startsWith('/') || /\s/.test(input.healthPath) || input.healthPath.length > 256)) {
      throw bad('A service health path must start with / and contain no whitespace.');
    }
  }
  if (given('user')) {
    input.user = optionalText(raw.user);
    if (input.user && !USER.test(input.user)) throw bad('user is a name or a number from the image, such as node or 1000, with an optional ":group".');
  }
  if (given('stopSignal')) {
    input.stopSignal = optionalText(raw.stopSignal);
    if (input.stopSignal && !SERVICE_STOP_SIGNALS.includes(input.stopSignal)) throw bad(`stopSignal is one of ${SERVICE_STOP_SIGNALS.join(', ')}.`);
  }
  if (given('dependsOn') && raw.dependsOn !== null) {
    if (!Array.isArray(raw.dependsOn)) throw bad('dependsOn must be a list of component names.');
    input.dependsOn = [...new Set(raw.dependsOn.map(parseComponentName))].sort();
  }
  if (given('environment')) input.environment = parseEnvironment(raw.environment);
  if (given('requiredSecrets')) {
    if (raw.requiredSecrets !== null && !Array.isArray(raw.requiredSecrets)) throw bad('requiredSecrets must be a list of names.');
    const names = ((raw.requiredSecrets ?? []) as unknown[]).map((secret) => (typeof secret === 'string' ? secret.trim() : ''));
    if (names.some((secret) => !isValidServiceSecretName(secret))) throw bad('A required secret name is invalid.');
    const kept = names.find((secret) => /^ORBIT_/.test(secret));
    if (kept) throw bad(`${kept} is a name Orbit keeps for itself.`);
    input.requiredSecrets = [...new Set(names)].sort();
  }
  if (given('folders')) input.folders = parseServiceFolders(raw.folders);
  if (typeof raw.url === 'boolean') input.url = raw.url;
  return input;
}

const COMPONENT_FIELDS = ['from', 'command', 'user', 'port', 'healthPath', 'stopSignal', 'environment', 'requiredSecrets', 'folders'];

/** `components`, or the one component whose fields are given beside the App's own. */
function listed(raw: Record<string, unknown>): Record<string, unknown>[] | null {
  if (raw.components === undefined || raw.components === null) return null;
  const beside = COMPONENT_FIELDS.find((key) => raw[key] !== undefined && raw[key] !== null);
  if (beside) throw bad(`Give ${beside} in the component it belongs to, not beside components.`);
  if (!Array.isArray(raw.components) || raw.components.length === 0) throw bad('components must be a list with at least one component.');
  if (raw.components.length > SERVICE_COMPONENTS_MAX * 2) throw bad(`An app has at most ${SERVICE_COMPONENTS_MAX} components.`);
  const items = raw.components.map((item: unknown) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw bad('Each component is an object with a name.');
    return item as Record<string, unknown>;
  });
  const names = items.map(({ name }) => parseComponentName(name));
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice) throw bad(`The component name ${twice} is used twice.`);
  return items;
}

/** The components of a new App. Without a list, the fields are those of one component, `web`. */
export function parseNewComponents(raw: Record<string, unknown>): ComponentInput[] {
  const items = listed(raw);
  if (!items) return [{ ...parseComponent(raw, WEB_COMPONENT, true), url: true }];
  const inputs = items.map((item) => parseComponent(item, item.name as string, true));
  if (inputs.some(({ url }) => url !== undefined)) return inputs;
  const candidates = inputs.filter(({ preset }) => !preset);
  if (candidates.length > 1) {
    throw bad('Say which component has the URL with url: true, or give url: false to every component for an app without one.');
  }
  return inputs.map((input) => (input === candidates[0] ? { ...input, url: true } : input));
}

/** What a deploy changes. Without a list, the fields are those of the App's one component. */
export function parseComponentChanges(raw: Record<string, unknown>, current: Pick<ServiceComponent, 'name'>[]): ComponentInput[] {
  const items = listed(raw);
  if (items) return items.map((item) => parseComponent(item, item.name as string, false));
  if (current.length > 1) {
    throw bad(`This app has several components (${current.map(({ name }) => name).join(', ')}). Give the changes in components, by name.`);
  }
  const change = parseComponent(raw, current[0].name, false);
  if (Object.keys(change).length === 1) throw bad('from must specify either { sandboxId } or { image }.');
  return [change];
}

/** Every component of a release. One from before components has a single `web`, in the columns. */
export function componentsOf(release: ManagedServiceRelease, service: Pick<ManagedService, 'requiredSecrets'>): ServiceComponent[] {
  if (release.components) return release.components as unknown as ServiceComponent[];
  const { sourceKind, sourceSandboxId, imageRef, imageDigest, command, port, healthPath, rootDir } = release;
  return [{
    name: WEB_COMPONENT, preset: null, sourceKind, sourceSandboxId, imageRef, imageDigest, image: null, command, user: null, runUser: null,
    port, healthPath, stopSignal: null, dependsOn: [], environment: {}, requiredSecrets: service.requiredSecrets, url: true, rootDir,
    ready: release.filesystemReadyAt !== null,
  }];
}

export const componentsJson = (components: ServiceComponent[]): Prisma.InputJsonValue => components as unknown as Prisma.InputJsonValue;

/** The component the App's own fields describe: the one with the URL, or else the first. */
export const primaryOf = (components: ServiceComponent[]): ServiceComponent => components.find(({ url }) => url) ?? components[0];

/** The database Orbit gives this component the address of. */
export const databaseFor = (component: ServiceComponent, components: ServiceComponent[]): ServiceComponent | undefined =>
  components.find(({ name, preset }) => preset === 'postgres' && component.dependsOn.includes(name));

/** The names Orbit sets for a component itself. */
export const providedByOrbit = (component: ServiceComponent, components: ServiceComponent[]): string[] =>
  (databaseFor(component, components) ? [DATABASE_URL] : []);

/** One name has one place it comes from. */
export function refuseNameClash(component: ServiceComponent, components: ServiceComponent[], secrets: readonly string[]): void {
  const names = [...new Set([...secrets, ...component.requiredSecrets])];
  const reserved = providedByOrbit(component, components).find((name) => names.includes(name) || has(component.environment, name));
  if (reserved) throw bad(`Orbit sets ${reserved} for ${component.name} from the app's database. Remove it from the variables and secrets of ${component.name}.`);
  const both = names.find((name) => has(component.environment, name));
  if (both) throw bad(`${both} is both an environment variable and a secret of ${component.name}. Keep one of them.`);
}

export interface AppPlan {
  components: ServiceComponent[];
  folders: ServiceFolder[];
}

/** A component before its image is resolved: resolveComponents fills in the digest, the image and its own root. */
function newComponent(input: ComponentInput): ServiceComponent {
  const base = {
    name: input.name, imageDigest: null, image: null, runUser: null, rootDir: '', ready: false,
  };
  if (input.preset) {
    return {
      ...base, preset: input.preset, sourceKind: 'IMAGE', sourceSandboxId: null, imageRef: POSTGRES_IMAGE,
      command: POSTGRES_COMMAND, user: 'postgres', port: POSTGRES_PORT, healthPath: null, stopSignal: 'SIGINT',
      dependsOn: [], environment: {}, requiredSecrets: [], url: false,
    };
  }
  return {
    ...base, preset: null, ...sourceFields(input.from!), command: input.command!, user: input.user ?? null, port: input.port!,
    healthPath: input.healthPath ?? null, stopSignal: input.stopSignal ?? null, dependsOn: input.dependsOn ?? [],
    environment: input.environment ?? {}, requiredSecrets: input.requiredSecrets ?? [], url: input.url ?? false,
  };
}

const sourceFields = (from: ServiceSourceSpec) => ('sandboxId' in from
  ? { sourceKind: 'SANDBOX' as const, sourceSandboxId: from.sandboxId, imageRef: null }
  : { sourceKind: 'IMAGE' as const, sourceSandboxId: null, imageRef: from.image });

const foldersOf = (input: ComponentInput): ServiceFolder[] => (input.preset
  ? [{ name: `${input.name}-data`, path: POSTGRES_DATA_PATH, component: input.name }]
  : (input.folders ?? []).map((folder) => ({ ...folder, component: input.name })));

/** A new App. `dependsOn` left out means after the database, when there is one. */
export function planNewApp(inputs: ComponentInput[]): AppPlan {
  const database = inputs.find(({ preset }) => preset);
  const components = inputs.map((input) => newComponent(
    database && !input.preset && input.dependsOn === undefined ? { ...input, dependsOn: [database.name] } : input,
  ));
  return checked({ components, folders: inputs.flatMap(foldersOf) }, new Map());
}

/** Which folder names already hold data, and of which component. */
export type FolderOwners = ReadonlyMap<string, string>;

/**
 * Adds the folders the images declare to a plan whose images are resolved. A deploy that gives no list of folders keeps
 * what the App has, so a folder of an earlier image stays when the next one declares it no more.
 */
export function keepImageFolders(plan: AppPlan, mounted: ServiceFolder[] = [], earlier: ServiceFolder[] = []): AppPlan {
  const known = [...mounted, ...earlier];
  let { folders } = plan;
  const components = plan.components.map((component) => {
    // Files that stay were searched for them when they came.
    const { notKept: before = [], ...rest } = component;
    const settled = component.ready ? before : [];
    const volumes = (component.image?.volumes ?? []).filter((path) => !settled.some((folder) => folder.path === path));
    const added = addImageFolders(component.name, volumes, folders, mounted, known);
    const unfilled = component.ready && added.folders.find((folder) => !folders.includes(folder) && !known.some(({ name }) => name === folder.name));
    if (unfilled) {
      throw bad(`${unfilled.path} is a folder of the image of ${component.name}, and starts with the files of the version it is deployed with. Give from as well.`);
    }
    folders = added.folders;
    const notKept = [...settled, ...added.notKept];
    return { ...rest, ...(notKept.length ? { notKept } : {}) };
  });
  return { components, folders };
}

/** The App a deploy makes of the one there is: named components change, the others stay as they are. */
export function planDeploy(current: AppPlan, changes: ComponentInput[], owners: FolderOwners, worked: boolean): AppPlan {
  let { components, folders } = current;
  const added: string[] = [];
  for (const change of changes) {
    const old = components.find(({ name }) => name === change.name);
    if (change.remove) {
      if (!old) throw bad(`The app has no component ${change.name}.`);
      if (old.url) throw bad(`${change.name} has the app's URL, so it cannot be removed.`);
      components = components.filter((component) => component !== old)
        .map((component) => ({ ...component, dependsOn: component.dependsOn.filter((name) => name !== change.name) }));
      folders = folders.filter(({ component }) => component !== change.name);
      continue;
    }
    if (!old) {
      if (!change.preset && (!change.from || change.command === undefined || change.port === undefined)) {
        throw bad(`${change.name} would be a new component, so it needs from, command and port.`);
      }
      if (change.url) throw bad('The URL stays with the component that has had it since the app was created.');
      components = [...components, newComponent(change)];
      folders = [...folders, ...foldersOf(change)];
      if (change.preset) added.push(change.name);
      continue;
    }
    if (Boolean(old.preset) !== Boolean(change.preset)) {
      throw bad(old.preset
        ? `Orbit sets up ${old.name}. To take its current version, name it with preset: "${old.preset}" and nothing else.`
        : `${old.name} is not a database. Give the database a name of its own.`);
    }
    if (change.url !== undefined && change.url !== old.url) throw bad('The URL stays with the component that has had it since the app was created.');
    if (old.url && change.port !== undefined && change.port !== old.port) throw bad(`${old.name} has the app's URL, so its port stays ${old.port}.`);
    let next: ServiceComponent;
    if (change.preset) {
      next = newComponent(change);
    } else {
      const { name, from, folders: _folders, url: _url, preset: _preset, remove: _remove, ...fields } = change;
      next = {
        ...old, ...fields,
        ...(from ? { ...sourceFields(from), imageDigest: null, image: null, rootDir: '', ready: false } : {}),
      };
    }
    components = components.map((component) => (component === old ? next : component));
    if (change.folders) {
      const mounted = folders.filter(({ component }) => component === old.name);
      const listedNow = foldersOf(change);
      if (worked) refuseRenamedFolder(mounted, listedNow);
      const unfilled = listedNow.find(({ name }) => !owners.has(name) && !mounted.some((folder) => folder.name === name));
      if (unfilled && next.ready) {
        throw bad(`The folder ${unfilled.name} is new, and starts with the files of the version it is deployed with. Give from as well.`);
      }
      folders = [...folders.filter(({ component }) => component !== old.name), ...listedNow];
    }
  }
  // A database that joins the App is there for the components it already has.
  for (const database of added) {
    components = components.map((component) => (component.name === database || changes.find(({ name }) => name === component.name)?.dependsOn
      ? component : { ...component, dependsOn: [...new Set([...component.dependsOn, database])].sort() }));
  }
  return checked({ components, folders }, owners);
}

/** The whole App at once: what its components cannot have in common, and what must fit the start configuration. */
function checked({ components, folders }: AppPlan, owners: FolderOwners): AppPlan {
  if (components.length === 0) throw bad('An app needs at least one component.');
  if (components.length > SERVICE_COMPONENTS_MAX) throw bad(`An app has at most ${SERVICE_COMPONENTS_MAX} components.`);
  if (components.filter(({ url }) => url).length > 1) throw bad('At most one component can have the URL.');
  if (components.filter(({ preset }) => preset).length > 1) throw bad('An app has at most one postgres component.');
  for (const [i, component] of components.entries()) {
    const same = components.slice(i + 1).find(({ port }) => port === component.port);
    if (same) throw bad(`${component.name} and ${same.name} both use port ${component.port}. They share one machine, so each needs its own.`);
    if (components.length > 1 && component.user !== null && isRoot(component.user)) {
      throw bad(`${component.name} cannot run as root beside other components. Leave user out, or name another one.`);
    }
    const twin = component.user !== null && components.slice(i + 1).find(({ user }) => user === component.user);
    if (twin) throw bad(`${component.name} and ${twin.name} both run as ${component.user}. Each needs a user of its own, so that neither can read the other.`);
    refuseNameClash(component, components, []);
  }
  refuseCycle(components);
  if (Buffer.byteLength(JSON.stringify(components.map(({ environment }) => environment))) > APP_VARIABLES_MAX_BYTES) {
    throw bad(`An app's environment variables are at most ${APP_VARIABLES_MAX_BYTES / 1024} KiB together.`);
  }
  if (folders.length > SERVICE_FOLDERS_MAX) throw bad(`An app keeps at most ${SERVICE_FOLDERS_MAX} folders.`);
  for (const folder of folders) {
    const owner = owners.get(folder.name) ?? folders.find(({ name }) => name === folder.name)!.component;
    if (owner !== folder.component) {
      throw bad(`The folder name ${folder.name} belongs to ${owner}, and one component never sees the folders of another. Choose another name.`);
    }
  }
  return { components, folders: [...folders].sort((a, b) => (a.name < b.name ? -1 : 1)) };
}

function refuseCycle(components: ServiceComponent[]): void {
  const left = new Map(components.map(({ name, dependsOn }) => [name, dependsOn]));
  for (const { name, dependsOn } of components) {
    const missing = dependsOn.find((on) => !left.has(on));
    if (missing) throw bad(`${name} depends on ${missing}, which is not a component of the app.`);
  }
  while (left.size) {
    const free = [...left].find(([, dependsOn]) => dependsOn.every((on) => !left.has(on)));
    if (!free) throw bad(`These components wait for one another: ${[...left.keys()].join(', ')}.`);
    left.delete(free[0]);
  }
}

/** Fills in what a new source needs: the pinned image, and a root filesystem of its own. */
export async function resolveComponents(
  components: ServiceComponent[],
  source: (component: ServiceComponent) => Promise<{ digest: string | null; image: ComponentImage }>,
): Promise<ServiceComponent[]> {
  const resolved = await Promise.all(components.map(async (component) => {
    if (component.rootDir) return component;
    const { digest, image } = await source(component);
    if (Buffer.byteLength(JSON.stringify(image.env)) > IMAGE_VARIABLES_MAX_BYTES) {
      throw bad(`The image of ${component.name} sets more than ${IMAGE_VARIABLES_MAX_BYTES / 1024} KiB of environment variables.`);
    }
    return { ...component, imageDigest: digest, image, rootDir: `releases/${randomUUID()}` };
  }));
  return assignUsers(resolved);
}

/**
 * Who each component runs as. One alone runs as its image says, as a container would. Beside others none is root and no
 * two are the same user, so one whose image says root, or says what another one says, gets a user Orbit makes up. It keeps
 * that user in later versions.
 */
function assignUsers(components: ServiceComponent[]): ServiceComponent[] {
  const wanted = components.map(({ user, image }) => user ?? image?.user ?? null);
  if (components.length === 1) return [{ ...components[0], runUser: wanted[0] }];
  const spare = (component: ServiceComponent) => component.user === null
    && (isRoot(wanted[components.indexOf(component)]) || wanted.filter((user) => user === component.image?.user).length > 1);
  const taken = new Set(components.filter(spare).map(({ runUser }) => runUser));
  let next = 20001;
  return components.map((component, i) => {
    if (!spare(component)) return { ...component, runUser: wanted[i] };
    if (component.runUser && /^2\d{4}:2\d{4}$/.test(component.runUser)) return component;
    while (taken.has(`${next}:${next}`)) next++;
    const runUser = `${next}:${next}`;
    taken.add(runUser);
    return { ...component, runUser };
  });
}

/** The previous version's components on the folders of now. A component that has since gone comes back with its own. */
export function planReturn(current: AppPlan, previous: AppPlan): AppPlan {
  const back = new Set(previous.components.map(({ name }) => name));
  const now = new Set(current.components.map(({ name }) => name));
  return {
    components: previous.components,
    folders: [...current.folders.filter(({ component }) => back.has(component)), ...previous.folders.filter(({ component }) => !now.has(component))]
      .sort((a, b) => (a.name < b.name ? -1 : 1)),
  };
}

/** When each secret of an App was last set, by component. */
export type SecretTimes = { component: string; name: string; updatedAt: Date }[];
type StartedWith = Record<string, { environment: Record<string, string>; secrets: Record<string, string> }>;
export interface PendingChange { component: string; kind: 'environment' | 'secret'; name: string }

/** What a Pod is started with, to tell later what changed since. It has a secret's time and never its value. */
export function startedWith(components: ServiceComponent[], secrets: SecretTimes): StartedWith {
  return Object.fromEntries(components.map(({ name, environment }) => [name, {
    environment,
    secrets: Object.fromEntries(secrets.filter(({ component }) => component === name).map((secret) => [secret.name, secret.updatedAt.toISOString()])),
  }]));
}

/** What was changed since the running Pod started, and waits for the next start. */
export function pendingChanges(
  row: Pick<ManagedService, 'state' | 'podUid' | 'appliedConfig' | 'runStartedAt'>, components: ServiceComponent[], secrets: SecretTimes,
): PendingChange[] {
  if (row.state !== 'RUNNING') return [];
  const applied = row.appliedConfig as unknown as { podUid: string; components: StartedWith } | null;
  const now = startedWith(components, secrets);
  if (applied?.podUid !== row.podUid) {
    // Started by a server from before components, which sent every secret there was and no variable.
    return [
      ...components.flatMap(({ name, environment }) => Object.keys(environment).map((variable) => ({ component: name, kind: 'environment' as const, name: variable }))),
      ...secrets.filter(({ updatedAt }) => row.runStartedAt && updatedAt > row.runStartedAt)
        .map(({ component, name }) => ({ component, kind: 'secret' as const, name })),
    ];
  }
  const differs = (a: Record<string, string> = {}, b: Record<string, string> = {}) =>
    [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((name) => a[name] !== b[name]).sort();
  return components.flatMap(({ name: component }) => [
    ...differs(applied!.components[component]?.environment, now[component].environment).map((name) => ({ component, kind: 'environment' as const, name })),
    ...differs(applied!.components[component]?.secrets, now[component].secrets).map((name) => ({ component, kind: 'secret' as const, name })),
  ]);
}

/** The component someone means when they name none: the App's only one, or the one with the URL. */
export function componentNamed(components: ServiceComponent[], name: string | undefined): ServiceComponent {
  if (name === undefined || name === '') return primaryOf(components);
  const found = components.find((component) => component.name === parseComponentName(name));
  if (!found) throw bad(`The app has no component ${name}. It has ${components.map((component) => component.name).join(', ')}.`);
  return found;
}

/** Orbit sets a preset up by itself: its variables and secrets are not anyone's to change. */
export function refusePreset(component: Pick<ServiceComponent, 'name' | 'preset'>): void {
  if (component.preset) throw new ConflictException(`Orbit sets the variables and secrets of ${component.name} itself.`);
}

/** Where a service's Pods find its files: the volume, and on it each component's root and folders. */
export interface ServiceVolume {
  pvcName: string;
  components: { name: string; rootDir: string; folders: ServiceFolder[] }[];
  /** The next component whose files are still to be put on the volume, one after another. Null once all are there. */
  next: ServiceFill | null;
}

export interface ServiceFill extends Pick<ServiceComponent, 'name' | 'sourceKind' | 'sourceSandboxId' | 'imageRef' | 'imageDigest' | 'rootDir'> {
  /** The root it replaces: removed if both do not fit, as the clone has it too. */
  previousRootDir: string | null;
  /** The roots of the other components, which stay. */
  keepRoots: string[];
  folders: ServiceFolder[];
}

type VolumeRow = Pick<ManagedService, 'id' | 'pvcName' | 'folders' | 'targetReleaseId' | 'currentReleaseId'>;

/** The lifecycle builds a service's Pods from this, and admission builds them again from this to compare. */
export async function serviceVolume(db: Pick<PrismaClient, 'managedServiceRelease'>, row: VolumeRow): Promise<ServiceVolume> {
  const target = await targetRelease(db, row);
  const current = row.currentReleaseId && row.currentReleaseId !== target.id
    ? await db.managedServiceRelease.findUnique({ where: { id: row.currentReleaseId } }) : null;
  const read = (release: ManagedServiceRelease) => componentsOf(release, { requiredSecrets: [] });
  const components = read(target);
  const all = storedFolders(row.folders);
  const foldersOfOne = (name: string) => all.filter(({ component }) => component === name);
  const next = components.find(({ ready }) => !ready);
  const replaced = current ? read(current) : [];
  const targetRoots = components.map(({ rootDir }) => rootDir);
  const previousRootDir = replaced.find(({ name, rootDir }) => name === next?.name && !targetRoots.includes(rootDir))?.rootDir ?? null;
  return {
    pvcName: row.pvcName,
    components: components.map(({ name, rootDir }) => ({ name, rootDir, folders: foldersOfOne(name) })),
    next: next ? {
      name: next.name, sourceKind: next.sourceKind, sourceSandboxId: next.sourceSandboxId, imageRef: next.imageRef,
      imageDigest: next.imageDigest, rootDir: next.rootDir, previousRootDir, folders: foldersOfOne(next.name),
      keepRoots: [...new Set([...targetRoots, ...replaced.map(({ rootDir }) => rootDir)])]
        .filter((root) => root !== next.rootDir && root !== previousRootDir).sort(),
    } : null,
  };
}
