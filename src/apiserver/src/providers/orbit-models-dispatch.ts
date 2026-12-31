import type { ModelProvider, Prisma } from '@prisma/client';
import { AgentProvider, ORBIT_MODELS } from '@orbit/shared';
import { ORBIT_MODELS_GATEWAY_PATH, ORBIT_MODELS_PROVIDER_SLUG, orbitModelsEnabled } from './orbit-models';

/**
 * How a session on Orbit models is run (docs/orbit-models-design.md §5.1): OpenCode, pointed at Orbit's own gateway, with
 * a token minted for the session (mintOrbitModelToken) where a key would be.
 */

/** Where a runner's OpenCode reaches the gateway: this deployment's public origin, as anthropicGatewayUrl reads it. */
export function orbitModelsGatewayUrl(): string {
  const origin = (process.env.PUBLIC_ORIGIN?.trim() || 'http://localhost:2086').replace(/\/+$/, '');
  return `${origin}${ORBIT_MODELS_GATEWAY_PATH}`;
}

/**
 * The row dispatch builds such a session's environment from, as it builds one on a key, or null while Orbit models are
 * off. It is made here and never stored: it holds no key, and an empty token until withKeyGatewayToken mints one.
 */
export function orbitModelsRow(): (ModelProvider & { sessionToken: string }) | null {
  if (!orbitModelsEnabled()) return null;
  return {
    id: '00000000-0000-7000-8000-000000002525',
    slug: ORBIT_MODELS_PROVIDER_SLUG,
    label: 'Orbit models',
    // The gateway speaks Anthropic's Messages protocol, which is what this names (keyDialect).
    runtime: AgentProvider.CLAUDE,
    baseUrl: orbitModelsGatewayUrl(),
    apiKeyEnc: '',
    sessionToken: '',
    models: ORBIT_MODELS.map(({ value, label, contextWindow }) => ({ value, label, contextWindow })) as unknown as Prisma.JsonArray,
    modelTiers: {},
    defaultModel: ORBIT_MODELS[0].value,
    presetSlug: null,
    followsPreset: false,
    enabled: true,
    position: null,
    keyCheckState: null,
    keyCheckedAt: null,
    spentUntil: null,
    ownerId: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  };
}
