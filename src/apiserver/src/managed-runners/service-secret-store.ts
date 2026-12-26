import { randomUUID } from 'node:crypto';

import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';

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
  name: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ServiceSecretStatus {
  name: string;
  set: boolean;
}

type Db = Pick<PrismaClient, 'managedServiceSecret'>;

/**
 * Write-only secret store for Orbit Cloud hosted services (docs/cloud-services-design.md §3.4).
 *
 * - Every public-facing operation (`putSecret`, `listSecrets`, `secretStatuses`, `deleteSecret`) returns
 *   names and metadata only — never plaintext and never `valueEnc`.
 * - `decryptForSupervisor` is strictly internal to the lifecycle controller's `ctl configure-service`
 *   stdin delivery over `pods/exec`, after `proveEgress` succeeds, so secrets live only in supervisor RAM
 *   and never enter Pod specs, Kubernetes Secrets, logs, or the service PVC.
 */
export class ServiceSecretStore {
  constructor(private readonly prisma: Db) {}

  async putSecret(input: {
    serviceId: string;
    ownerId: string;
    name: string;
    plaintext: string;
  }): Promise<ServiceSecretMetadata> {
    if (!serviceSecretStoreAvailable()) {
      throw new ServiceUnavailableException({
        code: SERVICE_SECRET_STORE_UNAVAILABLE,
        message: 'Service secret storage is unavailable because PROVIDER_SECRET_KEY is not configured.',
      });
    }
    if (!isValidServiceSecretName(input.name)) {
      throw new BadRequestException({
        code: SERVICE_SECRET_NAME_INVALID,
        message: 'Secret names must match ^[A-Z][A-Z0-9_]{0,63}$.',
      });
    }
    const existing = await this.prisma.managedServiceSecret.findUnique({
      where: { serviceId_name: { serviceId: input.serviceId, name: input.name } },
      select: { id: true },
    });
    const id = existing?.id ?? randomUUID();
    const valueEnc = sealServiceSecret(input.plaintext, serviceSecretAad(id, input.serviceId, input.ownerId));
    const row = existing
      ? await this.prisma.managedServiceSecret.update({
        where: { id },
        data: { valueEnc, ownerId: input.ownerId },
        select: { id: true, serviceId: true, name: true, createdAt: true, updatedAt: true },
      })
      : await this.prisma.managedServiceSecret.create({
        data: { id, serviceId: input.serviceId, ownerId: input.ownerId, name: input.name, valueEnc },
        select: { id: true, serviceId: true, name: true, createdAt: true, updatedAt: true },
      });
    return {
      id: row.id,
      serviceId: row.serviceId,
      name: row.name,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  /** Write-only listing: returns names and timestamps only, never values or ciphertexts. */
  async listSecrets(input: { serviceId: string; ownerId: string }): Promise<ServiceSecretMetadata[]> {
    const rows = await this.prisma.managedServiceSecret.findMany({
      where: { serviceId: input.serviceId, ownerId: input.ownerId },
      select: { id: true, serviceId: true, name: true, createdAt: true, updatedAt: true },
      orderBy: [{ name: 'asc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      serviceId: row.serviceId,
      name: row.name,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }));
  }

  /** Agent-safe status view: whether each required secret is set or missing. */
  async secretStatuses(input: {
    serviceId: string;
    ownerId: string;
    requiredNames: readonly string[];
  }): Promise<ServiceSecretStatus[]> {
    const rows = await this.prisma.managedServiceSecret.findMany({
      where: { serviceId: input.serviceId, ownerId: input.ownerId },
      select: { name: true },
    });
    const present = new Set(rows.map((r) => r.name));
    return input.requiredNames.map((name) => ({ name, set: present.has(name) }));
  }

  async deleteSecret(input: { serviceId: string; ownerId: string; name: string }): Promise<{ deleted: boolean }> {
    const { count } = await this.prisma.managedServiceSecret.deleteMany({
      where: { serviceId: input.serviceId, ownerId: input.ownerId, name: input.name },
    });
    return { deleted: count > 0 };
  }

  /**
   * Internal-only decryption for streaming into `/.orbit/init ctl configure-service` over stdin.
   * Never expose the returned map through any HTTP, WebSocket, MCP, or log surface.
   */
  async decryptForSupervisor(input: { serviceId: string; ownerId: string }): Promise<Record<string, string>> {
    if (!serviceSecretStoreAvailable()) {
      throw new ServiceUnavailableException({
        code: SERVICE_SECRET_STORE_UNAVAILABLE,
        message: 'Service secret storage is unavailable because PROVIDER_SECRET_KEY is not configured.',
      });
    }
    const rows = await this.prisma.managedServiceSecret.findMany({
      where: { serviceId: input.serviceId, ownerId: input.ownerId },
      select: { id: true, serviceId: true, ownerId: true, name: true, valueEnc: true },
      orderBy: [{ name: 'asc' }],
    });
    const out: Record<string, string> = {};
    for (const row of rows) {
      out[row.name] = openServiceSecret(row.valueEnc, serviceSecretAad(row.id, row.serviceId, row.ownerId));
    }
    return out;
  }
}
