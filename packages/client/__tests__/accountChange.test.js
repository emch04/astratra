/** Two people, one device: what one of them left behind never travels under the other's session. */
const { createOfflineQueue, createMemoryQueueStore, createSessionClient, SessionExpiredError } = require('../src');

const gate = () => { let open; const passed = new Promise((ok) => { open = ok; }); return { passed, open }; };
const unauthorized = () => Object.assign(new Error('Unauthorized'), { status: 401 });

describe('the offline queue, when the account changes', () => {
  function device() {
    const sent = [];
    const state = { who: 'alice', online: true, during: null };
    const store = createMemoryQueueStore();
    const queue = createOfflineQueue({
      store,
      currentSubject: () => state.who,
      handlers: {
        note: async (payload) => {
          if (!state.online) throw new Error('offline');
          sent.push(`${payload} as ${state.who}`);
          if (state.during) await state.during();
        }
      }
    });
    return { queue, store, sent, state };
  }

  test('an action waits for the person who made it, and leaves with their session only', async () => {
    const { queue, sent, state } = device();
    await queue.enqueue('note', 'from alice');
    state.who = 'bob';
    await queue.enqueue('note', 'from bob');

    expect((await queue.pending()).map((a) => a.payload)).toEqual(['from bob']);
    expect(await queue.replay()).toMatchObject({ applied: 1, remaining: 0, halted: false });
    expect(sent).toEqual(['from bob as bob']);

    state.who = 'alice';
    expect((await queue.pending()).map((a) => a.payload)).toEqual(['from alice']);
    await queue.replay();
    expect(sent).toEqual(['from bob as bob', 'from alice as alice']);
  });

  test('a change of account in the middle of a replay stops it before the next action', async () => {
    const { queue, sent, state } = device();
    await queue.enqueue('note', 'one');
    await queue.enqueue('note', 'two');
    state.during = async () => { state.who = 'bob'; };

    expect(await queue.replay()).toMatchObject({ applied: 1, halted: true, remaining: 1 });
    expect(sent).toEqual(['one as alice']);
  });

  test('the next person gets a replay of their own, not the report of the one still running', async () => {
    const { queue, sent, state } = device();
    await queue.enqueue('note', 'from alice');
    const slow = gate();
    state.during = () => slow.passed;
    const first = queue.replay();
    await new Promise((ok) => setImmediate(ok));
    state.who = 'bob';
    state.during = null;
    await queue.enqueue('note', 'from bob');
    const second = queue.replay();
    slow.open();
    await first;
    expect(await second).toMatchObject({ applied: 1 });
    expect(sent).toEqual(['from alice as alice', 'from bob as bob']);
  });

  test('nobody signed in: nothing of anybody leaves', async () => {
    const { queue, sent, state } = device();
    await queue.enqueue('note', 'from alice');
    state.who = null;
    expect(await queue.replay()).toMatchObject({ applied: 0, remaining: 0 });
    expect(sent).toEqual([]);
  });

  test('an action recorded before the option belongs to nobody: kept, counted, never sent', async () => {
    const { queue, store, sent } = device();
    await store.append({ type: 'note', payload: 'older', queuedAt: '2026-01-01T00:00:00.000Z' });
    expect(await queue.replay()).toMatchObject({ applied: 0, unowned: 1 });
    expect(sent).toEqual([]);
    expect(store.size()).toBe(1);
  });

  test('currentSubject must be a function', () => {
    expect(() => createOfflineQueue({ store: createMemoryQueueStore(), handlers: { a: async () => {} }, currentSubject: 'alice' })).toThrow(/currentSubject/);
  });
});

describe('the session client, when the account changes', () => {
  function build() {
    const state = { who: 'alice', refreshes: 0, expired: 0, refresh: async () => {} };
    const sent = [];
    const answers = [];
    const client = createSessionClient({
      currentSubject: () => state.who,
      request: async (path) => { sent.push(`${path} as ${state.who}`); return (answers.shift() || (async () => 'ok'))(); },
      refresh: async () => { state.refreshes += 1; await state.refresh(); },
      onSessionExpired: () => { state.expired += 1; }
    });
    return { client, state, sent, answers };
  }

  test("a request refused after its author left is not replayed under the next person's session", async () => {
    const { client, state, sent, answers } = build();
    const slow = gate();
    answers.push(async () => { await slow.passed; throw unauthorized(); });
    const call = client.call('/pay');
    state.who = 'bob';
    slow.open();
    await expect(call).rejects.toBeInstanceOf(SessionExpiredError);
    expect(sent).toEqual(['/pay as alice']);
    expect(state).toMatchObject({ refreshes: 0, expired: 0 });
  });

  test('a change during the renewal: no replay, and its refusal does not sign the next person out', async () => {
    for (const refused of [false, true]) {
      const { client, state, sent, answers } = build();
      answers.push(async () => { throw unauthorized(); });
      state.refresh = async () => { state.who = 'bob'; if (refused) throw unauthorized(); };
      await expect(client.call('/pay')).rejects.toBeInstanceOf(SessionExpiredError);
      expect(sent).toEqual(['/pay as alice']);
      expect(state.expired).toBe(0);
    }
  });

  test('the next person does not lean on a renewal begun for the previous one', async () => {
    const { client, state, sent, answers } = build();
    const slow = gate();
    answers.push(async () => { throw unauthorized(); }, async () => { throw unauthorized(); });
    state.refresh = () => (state.refreshes === 1 ? slow.passed : Promise.resolve());
    const first = client.call('/a').catch((e) => e.code);
    await new Promise((ok) => setImmediate(ok));
    state.who = 'bob';
    const second = client.call('/b');
    await new Promise((ok) => setImmediate(ok));
    slow.open();
    expect(await first).toBe('SESSION_EXPIRED');
    expect(await second).toBe('ok');
    expect(state.refreshes).toBe(2);
    expect(sent).toEqual(['/a as alice', '/b as bob', '/b as bob']);
  });

  test('a session being restored (nobody known yet, then somebody) still renews and replays', async () => {
    const { client, state, answers } = build();
    state.who = null;
    answers.push(async () => { throw unauthorized(); });
    state.refresh = async () => { state.who = 'alice'; };
    expect(await client.call('/me')).toBe('ok');
  });
});
