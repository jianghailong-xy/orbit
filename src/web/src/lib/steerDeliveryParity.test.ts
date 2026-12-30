import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { t as englishT, type MessageKey } from '@orbit/shared';
import { describe, expect, it } from 'vitest';
import { deliveryFailureExplanation, steerDeliveryState } from './steerDelivery';

/**
 * The words a steer's progress is reported in, checked against OrbitKit's copy of the same table.
 *
 * A mid-turn message produces no reply of its own — the running turn's is the answer — so how far
 * it got IS the whole visible outcome. Two people watching the same session from a browser and a
 * phone are watching the same message; if one says "Waiting to be read" while the other says something
 * else, one of them is being told a different story about the same fact.
 *
 * Swift cannot import the TypeScript, so the table exists twice. This is what keeps the second
 * copy honest: both draw the same catalog keys (`sessions.tray*`), and a key that changes here has to
 * change in the Swift file with it, or this fails naming the one that drifted.
 */

const SWIFT = readFileSync(
  fileURLToPath(new URL('../../../macos/OrbitKit/Sources/OrbitKit/Transcript/SteerDelivery.swift', import.meta.url)),
  'utf8',
);

/** A translator that answers the key it was asked for: which words a function says, whatever the language. */
const keys = ((key: MessageKey) => key) as typeof englishT;
/** A catalog key as the Swift names it: `sessions.trayQueued` → `OrbitL10n.Sessions.trayQueued`. */
const swiftKey = (key: string) => `OrbitL10n.${key[0].toUpperCase()}${key.slice(1)}`;

describe('steer delivery labels, web vs OrbitKit', () => {
  it('says the same word for every stage the runner reports', () => {
    // Undefined is the window before any event exists: accepted by the control plane, not yet
    // leased. It reads as the runner's own acceptance, which is the same promise.
    for (const delivery of [undefined, 'enqueued', 'written', 'acknowledged', 'requeued', 'failed']) {
      const { label, tone } = steerDeliveryState(delivery, keys);
      expect(
        SWIFT.includes(`label: l10n.t(${swiftKey(label)})`),
        `OrbitKit has no ${label} (web says it for delivery=${delivery ?? 'none'})`,
      ).toBe(true);
      // The tone drives the colour, and a word shown in the wrong colour is its own wrong answer.
      expect(
        SWIFT.includes(`label: l10n.t(${swiftKey(label)}), tone: .${tone}`),
        `OrbitKit shows ${label} in a different tone than web's ${tone}`,
      ).toBe(true);
    }
  });

  it('says the same words about the tray above the composer', () => {
    // docs/mocks/steer-tray: the same message, waiting in the same tray, on every client watching it.
    const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
    const web = read('../components/PendingTray.tsx') + read('../components/WorkspaceView.tsx');
    const native =
      SWIFT
      + read('../../../macos/OrbitKit/Sources/OrbitKit/Transcript/PendingTray.swift')
      + read('../../../macos/OrbitApp/Sources/OrbitApp/Views/Console/PendingTrayView.swift')
      + read('../../../macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift')
      + read('../../../macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift');
    // ConsoleModel.swift may still write a key's English.
    for (const key of [
      'sessions.trayQueued',
      'sessions.trayWithdrawing',
      'sessions.traySteer',
      'sessions.traySteerHint',
      'sessions.trayWithdrawHint',
      'sessions.trayQueueForNextTurn',
      'sessions.traySteerRefused',
      'sessions.traySteerUnsupported',
      'sessions.trayTurnOver',
    ] as const) {
      expect(web.includes(`'${key}'`), `web has no ${key}`).toBe(true);
      expect(native.includes(swiftKey(key)) || native.includes(`"${englishT(key)}"`), `the native clients have no ${key}`).toBe(true);
    }
  });

  it('says the same words about a message that did not land', () => {
    // The owner's iOS boards, 2026-10-17: how a message's words come back to the composer, and why
    // it did not land, in the words every client uses.
    const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
    const web = read('../components/Transcript.tsx') + read('../components/WorkspaceView.tsx');
    const native =
      read('../../../macos/OrbitApp/Sources/OrbitApp/Views/Console/MessageBubbles.swift')
      + read('../../../macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift');
    for (const key of ['sessions.trayPutBack', 'sessions.trayCouldNotDiscard'] as const) {
      expect(web.includes(`'${key}'`), `web has no ${key}`).toBe(true);
      expect(native.includes(swiftKey(key)) || native.includes(`"${englishT(key)}"`), `OrbitApp has no ${key}`).toBe(true);
    }
    for (const code of [
      'CURRENT_WORK_TARGET_COMPLETED',
      'CURRENT_WORK_INTERRUPTED',
      'CURRENT_WORK_SESSION_ENDED',
      'CURRENT_WORK_SESSION_FINALIZED',
      'CURRENT_WORK_SESSION_REAPED',
      'CURRENT_WORK_RUNTIME_REJECTED',
    ]) {
      const key = deliveryFailureExplanation(code, null, keys)!;
      expect(SWIFT.includes(`return l10n.t(${swiftKey(key)})`), `OrbitKit says otherwise than ${key} for ${code}`).toBe(true);
    }
  });

  it('has a tone for each of the three things there are to say', () => {
    // progress / delivered / failed: on its way, in the conversation, never got there. A client
    // missing one of these has a state it cannot render.
    for (const tone of ['progress', 'delivered', 'failed']) {
      expect(SWIFT.includes(`case ${tone}`), `OrbitKit has no ${tone} tone`).toBe(true);
    }
  });
});
