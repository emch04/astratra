'use strict';
const voice = require('@astratra/voice');
const { createLiveSession } = require('../src/session');
const { createSpokenConfirmation } = require('../src/tools');
const { createConfidentialCall } = require('../src/confidential');

const clock = { now: Date.now, setTimeout, clearTimeout, setInterval, clearInterval };

test('confidentiel demandé dans une langue sans modèle local : la personne en est prévenue', async () => {
  const told = [];
  const session = createLiveSession({
    socket: { readyState: 1, send: (raw) => told.push(JSON.parse(raw)), close() { this.readyState = 3; } },
    context: { userId: 'u', mode: 'confidential', role: 'r', language: 'ln' }, clock,
    policy: voice.createConfidentialPolicy({ localUnsupportedLanguages: ['ln'] }),
    tools: { declarations: [], call: async () => ({}) }, instructions: 'x',
    provider: { connect: async () => ({ sendAudio() {}, sendText() {}, end() {}, close() {} }) }
  });
  await session.start();
  expect(session.mode).toBe('normal');
  expect(told).toContainEqual({ type: 'fallback', reason: 'LOCAL_LANGUAGE_UNAVAILABLE' });
  await session.close();
});

test('un « oui » s’entend dans une autre écriture, et un autre mot n’en est pas un', () => {
  const ask = (answer, negative) => {
    const confirmation = createSpokenConfirmation({ now: () => 0, affirmative: { ar: ['نعم'], ru: ['да'] }, negative });
    confirmation.propose('a');
    confirmation.heard({ who: 'assistant', text: 'x' });
    confirmation.heard({ who: 'person', text: answer });
    return confirmation;
  };
  expect(ask('نعم', { ar: ['لا'] }).verify('a', 'ar')).toBe('CONFIRMED');
  expect(ask('لا', { ar: ['لا'] }).verify('a', 'ar')).toBe('CONSENT_MISSING');
  expect(ask('لا', {}).verify('a', 'ar')).toBe('CONSENT_MISSING');
  expect(ask('Да, конечно', {}).verify('a', 'ru')).toBe('CONFIRMED');
  expect(ask('...', {}).verify('a', 'ar')).toBe('CONSENT_MISSING');
});

test('une trame mal formée n’éteint pas le micro pour le reste de l’appel', async () => {
  let segments = 0;
  const call = createConfidentialCall({
    clock, thinker: async () => '', reader: { synthesize: async () => null }, session: {}, tools: {}, send() {},
    transcribe: async () => { segments += 1; return { text: 'bonjour' }; }
  });
  const loud = Buffer.alloc(1024 * 40);
  for (let at = 0; at < loud.length; at += 2) loud.writeInt16LE(20000, at);
  await call.receive({ type: 'audio', data: Buffer.alloc(3).toString('base64') }).catch(() => {});
  await call.receive({ type: 'audio', data: loud.toString('base64') }).catch(() => {});
  await call.flush();
  expect(segments).toBe(1);
  call.end();
});
