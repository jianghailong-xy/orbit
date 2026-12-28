import { randomBytes, randomUUID } from 'node:crypto';

import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';

import { POSTGRES_PASSWORD } from './service-postgres';
import {
  SERVICE_SECRET_NAME_INVALID,
  SERVICE_SECRET_STORE_UNAVAILABLE,
  isValidServiceSecretName,
  openServiceSecret,
  sealServiceSecret,
  serviceSecretAad,
  serviceSecretStoreAvailable,
} from './service-secret-crypto';

/**
 * Write-only metadata returned by every secret-store API (docs/cloud-services-design.md §3.4):
 * never includes plaintext or ciphertext (`valueEnc`).
 */
export interface ServiceSecretMetadata {
  id: string;
  serviceId: string;
  /** The one component that gets it. */
  component: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ServiceSecretStatus {
  component: string;
  name: string;
  set: boolean;
}

type Db = Pick<PrismaClient, 'managedServiceSecret'>;
const METADATA = { id: true, serviceId: true, component: true, name: true, createdAt: true, updatedAt: true } as const;

/**
 * Write-only secret store for Orbit Cloud hosted services (docs/cloud-services-design.md §3.4).
 *
 * - Every public-facing operation (`putSecret`, `listSecrets`, `secretStatuses`, `deleteSecret`) returns
 *   names and metadata only — never plaintext and never `valueEnc`. None of them sees a secret Orbit made for a preset.
 * - `decryptForSupervisor` is strictly internal to the lifecycle controller's `ctl configure-service`
 *   stdin delivery over `pods/exec`, after `proveEgress` succeeds, so secrets live only in supervisor RAM
 *   and never enter Pod specs, Kubernetes Secrets, logs, or the service PVC.
 */
export class ServiceSecretStore {
  constructor(private readonly prisma: Db) {}

  async putSecret(input: {
    serviceId: string;
    ownerId: string;
    component: string;
    name: string;
    plaintext: string;
  }): Promise<ServiceSecretMetadata> {
    requireStore();
    if (!isValidServiceSecretName(input.name)) {
      throw new BadRequestException({
        code: SERVICE_SECRET_NAME_INVALID,
        message: 'Secret names must match ^[A-Z][A-Z0-9_]{0,63}$.',
      });
    }
    const { serviceId, ownerId, component, name } = input;
    const existing = await this.prisma.managedServiceSecret.findUnique({
      where: { serviceId_component_name: { serviceId, component, name } }, select: { id: true },
    });
    const id = existing?.id ?? randomUUID();
    const valueEnc = sealServiceSecret(input.plaintext, serviceSecretAad(id, serviceId, ownerId));
    return existing
      ? this.prisma.managedServiceSecret.update({ where: { id }, data: { valueEnc, ownerId }, select: METADATA })
      : this.prisma.managedServiceSecret.create({ data: { id, serviceId, ownerId, component, name, valueEnc }, select: METADATA });
  }

  /** The database's password: made once, and kept as long as the App, because the data in its folder has it too. */
  async makeDatabasePassword(input: { serviceId: string; ownerId: string; component: string }): Promise<void> {
    requireStore();
    const { serviceId, ownerId, component } = input;
    const where = { serviceId_component_name: { serviceId, component, name: POSTGRES_PASSWORD } };
    if (await this.prisma.managedServiceSecret.findUnique({ where, select: { id: true } })) return;
    const id = randomUUID();
    await this.prisma.managedServiceSecret.create({
      data: {
        id, serviceId, ownerId, component, name: POSTGRES_PASSWORD, managed: true,
        valueEnc: sealServiceSecret(randomBytes(24).toString('base64url'), serviceSecretAad(id, serviceId, ownerId)),
      },
      select: { id: true },
    });
  }

  /** Write-only listing: returns names and timestamps only, never values or ciphertexts. */
  listSecrets(input: { serviceId: string; ownerId: string }): Promise<ServiceSecretMetadata[]> {
    return this.prisma.managedServiceSecret.findMany({
      where: { serviceId: input.serviceId, ownerId: input.ownerId, managed: false }, select: METADATA, orderBy: [{ component: 'asc' }, { name: 'asc' }],
    });
  }

  /** Agent-safe status view: whether each required secret is set or missing. */
  async secretStatuses(input: {
    serviceId: string;
    ownerId: string;
    required: readonly { component: string; name: string }[];
  }): Promise<ServiceSecretStatus[]> {
    const present = await this.listSecrets(input);
    return input.required.map(({ component, name }) => ({
      component, name, set: present.some((secret) => secret.component === component && secret.name === name),
    }));
  }

  async deleteSecret(input: { serviceId: string; ownerId: string; component: string; name: string }): Promise<{ deleted: boolean }> {
    const { serviceId, ownerId, component, name } = input;
    const { count } = await this.prisma.managedServiceSecret.deleteMany({ where: { serviceId, ownerId, component, name, managed: false } });
    return { deleted: count > 0 };
  }

  /**
   * Internal-only decryption for streaming into `/.orbit/init ctl configure-service` over stdin.
   * Never expose the returned map through any HTTP, WebSocket, MCP, or log surface. By component, with the ones Orbit made.
   */
  async decryptForSupervisor(input: { serviceId: string; ownerId: string }): Promise<Record<string, Record<string, string>>> {
    const rows = await this.prisma.managedServiceSecret.findMany({
      where: { serviceId: input.serviceId, ownerId: input.ownerId },
      select: { id: true, serviceId: true, ownerId: true, component: true, name: true, valueEnc: true },
      orderBy: [{ component: 'asc' }, { name: 'asc' }],
    });
    if (rows.length) requireStore();
    const out: Record<string, Record<string, string>> = {};
    for (const row of rows) {
      (out[row.component] ??= {})[row.name] = openServiceSecret(row.valueEnc, serviceSecretAad(row.id, row.serviceId, row.ownerId));
    }
    return out;
  }
}

function requireStore(): void {
  if (serviceSecretStoreAvailable()) return;
  throw new ServiceUnavailableException({
    code: SERVICE_SECRET_STORE_UNAVAILABLE,
    message: 'Service secret storage is unavailable because PROVIDER_SECRET_KEY is not configured.',
  });
}
