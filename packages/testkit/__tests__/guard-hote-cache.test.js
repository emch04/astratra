'use strict';

/* L'hôte que le pilote suivra vraiment, caché dans les paramètres ou encodé. */
const { assertSafeTestDatabaseUri, isSafeTestDatabaseUri, parseDatabaseUri } = require('../src/guard');

const reason = (uri, options) => { try { assertSafeTestDatabaseUri(uri, { env: {}, ...options }); return 'acceptée'; } catch (error) { return error.reason; } };

test.each([
  ['postgresql://u:p@localhost/app?host=/cloudsql/projet:europe-west1:principale', 'MANAGED_PROVIDER'],
  ['postgresql://u:p@localhost/app?host=%2Fcloudsql%2Fprojet%3Aeurope%3Aprincipale', 'MANAGED_PROVIDER'],
  ['postgres://u:p@%2Fcloudsql%2Fprojet:europe:principale/app', 'MANAGED_PROVIDER'],
  ['postgres://u:p@localhost/app_test?host=base.exemple.com', 'REMOTE_HOST'],
  ['postgres://u:p@localhost/app_test?sslmode=require&HOST=base.exemple.com', 'REMOTE_HOST'],
  ['postgres://u:p@localhost/app_test?hostaddr=203.0.113.9', 'REMOTE_HOST'],
  ['postgres://u:p@localhost/app_test?host=x.rds.amazonaws.com', 'MANAGED_PROVIDER'],
  ['postgres://u:p@localhost/app_test?host=localhost,base.exemple.com', 'REMOTE_HOST'],
  ['postgres://u:p@localhost/%E0%A4%A', 'INVALID_URI']
])('%s : %s', (uri, expected) => expect(reason(uri)).toBe(expected));

test('les prises locales et les paramètres ordinaires restent acceptés', () => {
  expect(reason('postgres://u:p@localhost/app_test?host=/tmp')).toBe('acceptée');
  expect(reason('postgres://u:p@localhost/app_test?host=/var/run/postgresql&sslmode=disable')).toBe('acceptée');
  expect(reason('mongodb://localhost:27017/app_test?replicaSet=rs0')).toBe('acceptée');
  expect(isSafeTestDatabaseUri('postgres://u:p@base.exemple.com/app_test', { env: {}, allowRemoteHosts: ['base.exemple.com'] })).toBe(true);
  expect(parseDatabaseUri('postgres://localhost:5432/app_test').hosts).toEqual(['localhost']);
});
