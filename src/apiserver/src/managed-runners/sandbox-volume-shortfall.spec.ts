/**
 * What a quota refusal of a sandbox's volume says it is short of (docs/sandbox-design.md §16.13): Kubernetes' own
 * words, as its quota admission writes them, and the fake cluster's.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { KubeApiError } from './kube-client';
import { volumeShortfall } from './sandbox-queue';

const GIB = 2 ** 30;
const refused = (message: string) => new KubeApiError(403, 'Forbidden', message);

test('a storage refusal in Kubernetes\' words: used + requested − limited', () => {
  const error = refused('persistentvolumeclaims "sandbox-1" is forbidden: exceeded quota: sandbox-budget, requested: requests.storage=10Gi, used: requests.storage=1023Gi, limited: requests.storage=1Ti');
  assert.deepEqual(volumeShortfall(error), { storageBytes: 9 * GIB });
});

test('storage and the count of claims together, as Kubernetes lists two exceeded resources', () => {
  const error = refused('persistentvolumeclaims "sandbox-1" is forbidden: exceeded quota: sandbox-budget, requested: persistentvolumeclaims=1,requests.storage=20Gi, used: persistentvolumeclaims=69,requests.storage=1020Gi, limited: persistentvolumeclaims=69,requests.storage=1Ti');
  assert.deepEqual(volumeShortfall(error), { claims: 1, storageBytes: 16 * GIB });
});

test('the fake cluster\'s figures, in bytes', () => {
  const error = refused(`persistentvolumeclaims "sandbox-1" is forbidden: exceeded quota: sandbox-budget, requested: requests.storage=${10 * GIB}, used: requests.storage=${30 * GIB}, limited: requests.storage=${30 * GIB}`);
  assert.deepEqual(volumeShortfall(error), { storageBytes: 10 * GIB });
});

test('a refusal naming anything a volume does not give back, or that cannot be read, is no shortfall', () => {
  assert.equal(volumeShortfall(refused('pods "x" is forbidden: exceeded quota: sandbox-budget, requested: requests.cpu=750m, used: requests.cpu=8, limited: requests.cpu=8')), null);
  assert.equal(volumeShortfall(refused('persistentvolumeclaims "x" is forbidden: exceeded quota: sandbox-budget, requested: requests.storage=10Gi,sandbox-data-xfs.storageclass.storage.k8s.io/requests.storage=10Gi, used: requests.storage=1Ti,sandbox-data-xfs.storageclass.storage.k8s.io/requests.storage=1Ti, limited: requests.storage=1Ti,sandbox-data-xfs.storageclass.storage.k8s.io/requests.storage=1Ti')), null);
  assert.equal(volumeShortfall(refused('persistentvolumeclaims "x" is forbidden: exceeded quota: sandbox-budget')), null);
  assert.equal(volumeShortfall(refused('persistentvolumeclaims "x" is forbidden: exceeded quota: sandbox-budget, requested: requests.storage=lots, used: requests.storage=1Ti, limited: requests.storage=1Ti')), null);
});
