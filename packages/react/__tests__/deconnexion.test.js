import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { act, render } from '@testing-library/react';
import { SessionProvider, createApiFetch, useSession } from '../src/index.js';

test('une lecture de session partie avant la déconnexion ne la rouvre pas', async () => {
  let value;
  let answer;
  const Probe = () => { value = useSession(); return null; };
  await act(async () => {
    render(React.createElement(SessionProvider, { getSession: () => new Promise((resolve) => { answer = resolve; }) }, React.createElement(Probe)));
  });
  await act(async () => { answer({ user: { id: 'u1' } }); });
  assert.equal(value.status, 'authenticated');
  await act(async () => { void value.refresh(); });
  await act(async () => { await value.signOut(); });
  await act(async () => { answer({ user: { id: 'u1' } }); });
  assert.equal(value.status, 'anonymous');
  assert.equal(value.user, null);
});

test('un chemin « //hôte » ou « /\\hôte » ne part jamais vers un autre site', async () => {
  const urls = [];
  const call = createApiFetch({ fetchImpl: async (url) => { urls.push(url); return new Response('{}'); } });
  await call('//autre.test/x', { method: 'POST' });
  await call('/\\autre.test/x', { method: 'POST' });
  await call('moi');
  assert.deepEqual(urls, ['/autre.test/x', '/autre.test/x', '/moi']);
});
