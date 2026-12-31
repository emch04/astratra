const http2 = require('node:http2');
const { sendApplePassUpdate, notifyApplePass } = require('../src/apple');
const { createMemoryRegistrationStore } = require('../src/registrations');

async function apns(answer) {
  const server = http2.createServer();
  server.on('stream', answer);
  server.on('session', (session) => session.on('error', () => {}));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { host: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
const refuse = (status, reason) => (stream) => { stream.respond({ ':status': status }); stream.end(JSON.stringify({ reason })); };
const TOKEN = 'ab'.repeat(32);

test('un refus avec un motif se termine, et dit le motif', async () => {
  const server = await apns(refuse(400, 'BadTopic'));
  await expect(sendApplePassUpdate(TOKEN, { passTypeIdentifier: 'pass.x', host: server.host })).rejects.toMatchObject({ status: 400, reason: 'BadTopic' });
  server.close();
});

test('un service muet est abandonné', async () => {
  const server = await apns(() => {});
  await expect(sendApplePassUpdate(TOKEN, { passTypeIdentifier: 'pass.x', host: server.host, timeoutMs: 100 })).rejects.toThrow('100 ms');
  server.close();
});

test.each([[400, 'BadTopic', 1], [400, 'BadDeviceToken', 0], [410, 'Unregistered', 0]])('%i %s : %i inscription gardée', async (status, reason, kept) => {
  const server = await apns(refuse(status, reason));
  const registrations = createMemoryRegistrationStore();
  await registrations.register({ deviceLibraryIdentifier: 'd', passTypeIdentifier: 'pass.x', serialNumber: '1', pushToken: TOKEN });
  await notifyApplePass({ registrations, passTypeIdentifier: 'pass.x', serialNumber: '1', host: server.host }).catch(() => {});
  expect(await registrations.listForPass('pass.x', '1')).toHaveLength(kept);
  server.close();
});
