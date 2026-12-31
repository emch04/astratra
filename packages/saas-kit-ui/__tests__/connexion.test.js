import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { apiFetch, closeSession } from '../src/lib/api.js';
import * as api from '../src/lib/api.js';

const createTokenGuard = (...args) => api.createTokenGuard(...args);

test('la page de connexion n’arrive jamais remplie', () => {
  const source = readFileSync(new URL('../src/screens/Login.jsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /useState\('[^']+'\)/);
});

test('se déconnecter ferme la session sur le serveur, sans jamais lever', async () => {
  const calls = [];
  const fetcher = async (url, init) => { calls.push([url, init.method, init.headers.authorization]); return new Response('{"success":true}'); };
  assert.equal(await closeSession('jeton', { apiUrl: 'https://x.test', fetcher }), true);
  assert.deepEqual(calls, [['https://x.test/auth/logout', 'POST', 'Bearer jeton']]);
  assert.equal(await closeSession('jeton', { apiUrl: 'https://x.test', fetcher: async () => { throw new Error('réseau'); } }), false);
  assert.equal(await closeSession(null), false);
});

test('un chemin « //hôte » reste sur l’API', async () => {
  const urls = [];
  await apiFetch('//autre.test/x', { apiUrl: 'https://x.test', fetcher: async (url) => { urls.push(url); return new Response('{}'); } });
  assert.deepEqual(urls, ['https://x.test/autre.test/x']);
});

test('un refus arrivé en retard ne ferme que la session qui a fait la demande', () => {
  const garde = createTokenGuard();
  garde.open('alice');
  assert.equal(garde.isCurrent('alice'), true);
  garde.close();
  garde.open('bob');
  assert.equal(garde.isCurrent('alice'), false, 'le 401 d’Alice arrive quand Bob est là');
  assert.equal(garde.isCurrent('bob'), true);
  assert.equal(garde.isCurrent(null), false);
  const source = readFileSync(new URL('../src/auth/AuthContext.jsx', import.meta.url), 'utf8');
  assert.match(source, /onUnauthorized: \(\) => \{ if \(guard\.isCurrent\(token\)\) forget\(\); \}/);
});
