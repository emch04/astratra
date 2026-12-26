const { createFcmTransport, createPushSender, isFcmTarget } = require('../src');

const FID = 'dQw4w9WgXcQ_-Ab12Cd34E';
const TOKEN = `cAbC123_-xyz:APA91b${'x'.repeat(134)}`;

/** Le faux client de @astratra/core : createGoogleServiceAccountAuth(...).request lève une erreur avec { status, response }. */
function fakeAuth(answer = () => ({ status: 200, data: { name: 'projects/p/messages/1' } })) {
  const calls = [];
  return {
    calls,
    projectId: 'essai-push',
    request: async (options) => {
      calls.push(options);
      const result = answer(options.data.message);
      if (result.status >= 400) throw Object.assign(new Error('Google API answered ' + result.status), { status: result.status, response: result });
      return result;
    }
  };
}
const refusal = (status, code) => ({ status, data: { error: { code: status, details: [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode: code }] } } });

describe('createFcmTransport', () => {
  test('an installation id goes in `fid`, a legacy token in `token`', async () => {
    const auth = fakeAuth();
    const send = createFcmTransport({ auth });
    await send(FID, { title: 'Alerte', body: 'Bonjour', data: { lien: 'app://x', nombre: 3 }, badge: 2, channelId: 'alertes' });
    await send({ token: TOKEN }, { title: 'Alerte' });
    expect(auth.calls[0].url).toBe('https://fcm.googleapis.com/v1/projects/essai-push/messages:send');
    expect(auth.calls[0].data.message).toEqual({
      fid: FID,
      notification: { title: 'Alerte', body: 'Bonjour' },
      data: { lien: 'app://x', nombre: '3' },
      android: { priority: 'HIGH', notification: { channel_id: 'alertes', notification_count: 2 } }
    });
    expect(auth.calls[1].data.message).toEqual({ token: TOKEN, notification: { title: 'Alerte' }, android: { priority: 'HIGH' } });
  });

  test('a removed app, or another project, is a dead device', async () => {
    for (const [status, code] of [[404, 'UNREGISTERED'], [403, 'SENDER_ID_MISMATCH']]) {
      await expect(createFcmTransport({ auth: fakeAuth(() => refusal(status, code)) })(FID, { title: 'x' })).rejects.toMatchObject({ statusCode: 410, reason: code });
    }
  });

  test('a wrong setting or an outage never prunes a device', async () => {
    const cases = [{ status: 404, data: { error: { status: 'NOT_FOUND' } } }, { status: 404, data: '<html>' }, { status: 403, data: { error: { status: 'PERMISSION_DENIED' } } },
      refusal(400, 'INVALID_ARGUMENT'), refusal(429, 'QUOTA_EXCEEDED'), refusal(503, 'UNAVAILABLE')];
    for (const answer of cases) {
      const gone = [];
      const sender = createPushSender({ transport: createFcmTransport({ auth: fakeAuth(() => answer) }), onGone: async (d) => { gone.push(d); } });
      expect(await sender.broadcast([FID, TOKEN], { title: 'x' })).toMatchObject({ delivered: 0, gone: 0, failed: 2 });
      expect(gone).toEqual([]);
    }
  });

  test('a long text is cut to fit Google\'s 4096 bytes, never in the middle of a character', async () => {
    const auth = fakeAuth();
    await createFcmTransport({ auth })(FID, { title: 'é'.repeat(3000), body: '😀'.repeat(5000), data: { a: 'b' } });
    const { notification, data } = auth.calls[0].data.message;
    expect(Buffer.byteLength(JSON.stringify({ notification, data }))).toBeLessThanOrEqual(4000);
    expect(notification.body).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  test('a target that is not one of Google\'s never leaves', async () => {
    const auth = fakeAuth();
    const send = createFcmTransport({ auth });
    for (const target of ['', 'court', `${TOKEN}\n`, `${TOKEN}/../x`, 'ab'.repeat(32), null, 12]) {
      expect(isFcmTarget(target)).toBe(false);
      await expect(send(target, { title: 'x' })).rejects.toThrow(/target/);
    }
    expect(auth.calls).toHaveLength(0);
  });

  test('reserved data keys are refused before Google does', async () => {
    const send = createFcmTransport({ auth: fakeAuth() });
    for (const key of ['from', 'message_type', 'google.x', 'gcm.y']) await expect(send(FID, { data: { [key]: '1' } })).rejects.toThrow(/reserved/);
  });

  test('a missing auth or project fails at creation', () => {
    expect(() => createFcmTransport({})).toThrow(/auth/);
    expect(() => createFcmTransport({ auth: { request() {} } })).toThrow(/projectId/);
    expect(() => createFcmTransport({ auth: fakeAuth(), projectId: '../autre' })).toThrow(/projectId/);
  });
});
