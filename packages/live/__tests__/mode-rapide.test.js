'use strict';

/* Deux changements de mode rapprochés : la dernière demande de la personne gagne, et aucun son dit après avoir
   demandé le mode confidentiel ne part chez le fournisseur. */
const voice = require('@astratra/voice');
const { createLiveSession } = require('../src/session');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const mode = (value) => JSON.stringify({ type: 'mode', mode: value });
const sound = (byte = 0) => JSON.stringify({ type: 'audio', data: Buffer.alloc(320, byte).toString('base64') });

function call({ local, startIn = 'confidential' } = {}) {
  const told = [];
  const atProvider = [];
  const heardLocally = [];
  let open = 0;
  const socket = { readyState: 1, send: (raw) => told.push(JSON.parse(raw)), close() { this.readyState = 3; } };
  const session = createLiveSession({
    socket,
    context: { userId: 'u', mode: startIn, role: 'r', language: 'fr', allowCloudFallback: true },
    clock: { now: Date.now, setTimeout, clearTimeout, setInterval, clearInterval },
    policy: voice.createConfidentialPolicy(),
    tools: { declarations: [], call: async () => ({}) },
    instructions: 'x',
    local: local ? local(heardLocally) : { transcribe: async () => ({ text: '' }), thinker: async () => '', reader: { synthesize: async () => null } },
    provider: {
      connect: async () => {
        open += 1;
        await wait(40);
        return { sendAudio: (data) => atProvider.push(data), sendText() {}, end() {}, close() { open -= 1; } };
      }
    }
  });
  const said = () => told.filter((message) => message.type === 'mode').map((message) => message.mode);
  return { session, atProvider, heardLocally, said, open: () => open };
}

describe('changements de mode rapprochés', () => {
  test.each([[0], [10]])('normal puis confidentiel %i ms après : confidentiel, et rien chez le fournisseur', async (gap) => {
    const one = call();
    await one.session.start();
    const first = one.session.receive(mode('normal'));
    if (gap) await wait(gap);
    const second = one.session.receive(mode('confidential'));
    const spoken = one.session.receive(sound());
    await Promise.all([first, second, spoken]);
    await one.session.receive(sound());
    await wait(20);
    expect(one.session.mode).toBe('confidential');
    expect(one.said()).toEqual(['normal', 'confidential']);
    expect(one.atProvider).toEqual([]);
    expect(one.open()).toBe(0);
    await one.session.close();
  });

  test('confidentiel puis normal : ce qui est dit pendant l’ouverture de la ligne n’est pas perdu', async () => {
    const one = call();
    await one.session.start();
    const change = one.session.receive(mode('normal'));
    await wait(10);
    await one.session.receive(sound(7));
    await change;
    await wait(10);
    expect(one.session.mode).toBe('normal');
    expect(one.atProvider).toEqual([Buffer.alloc(320, 7).toString('base64')]);
    expect(one.open()).toBe(1);
    await one.session.close();
    expect(one.open()).toBe(0);
  });

  test('un son dit après la demande de confidentialité attend que les modèles locaux soient prêts', async () => {
    const one = call({ startIn: 'normal', local: () => async () => { await wait(40); return { transcribe: async () => ({ text: '' }), thinker: async () => '', reader: { synthesize: async () => null } }; } });
    await one.session.start();
    const change = one.session.receive(mode('confidential'));
    await wait(10);
    await one.session.receive(sound());
    await change;
    await wait(10);
    expect(one.session.mode).toBe('confidential');
    expect(one.atProvider).toEqual([]);
    await one.session.close();
  });

  test('transcription locale seule : un son dit en confidentiel, encore en attente, reste local après le passage en normal', async () => {
    const one = call({ local: (heard) => ({ transcriber: { push: async (data) => { await wait(20); heard.push(data); return []; }, finish: async () => [] } }) });
    await one.session.start();
    for (let index = 0; index < 3; index += 1) void one.session.receive(sound(1));
    await one.session.receive(mode('normal'));
    await one.session.receive(sound(2));
    await wait(100);
    expect(one.heardLocally).toHaveLength(3);
    expect(one.atProvider).toEqual([Buffer.alloc(320, 2).toString('base64')]);
    await one.session.close();
  });
});
