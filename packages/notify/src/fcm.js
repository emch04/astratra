/**
 * Firebase Cloud Messaging (Android), straight from Google: the HTTP v1 API, no SDK.
 *
 * It is a TRANSPORT for createPushSender, like createApnsTransport. The access token comes from the
 * caller: `auth` is createGoogleServiceAccountAuth from @astratra/core (this package stays without
 * dependency).
 *
 * What it gets right, each one a lesson:
 *  - Google now names a phone by its Firebase installation id (`fid`); the registration token
 *    (`token`) is deprecated and will be removed. Both are accepted, each in its own field;
 *  - only UNREGISTERED and SENDER_ID_MISMATCH mean that THIS phone is dead (410). A bare 404 is a
 *    wrong project: treated as dead, one bad setting erased every phone of every customer;
 *  - a text too long is cut on a character boundary instead of losing the alert.
 */

const INSTALLATION_ID = /^[A-Za-z0-9_-]{22}$/;
const LEGACY_TOKEN = /^[A-Za-z0-9_-]{8,64}:[A-Za-z0-9_-]{80,1000}$/;
const PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const DEAD_CODES = new Set(['UNREGISTERED', 'SENDER_ID_MISMATCH']);
const RESERVED_KEY = /^(from|message_type|gcm|google)|^(google|gcm)\./i;
const MAX_TITLE_BYTES = 300;
const MAX_BODY_BYTES = 2400;

function fcmError(message, statusCode, reason) {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (reason) error.reason = reason;
  return error;
}

/** True for a Firebase installation id, or a legacy registration token. */
function isFcmTarget(value) {
  return typeof value === 'string' && (INSTALLATION_ID.test(value) || LEGACY_TOKEN.test(value));
}

function cut(text, bytes) {
  const value = String(text);
  if (Buffer.byteLength(value) <= bytes) return value;
  let short = '';
  let used = 3; // « … »
  for (const character of value) {
    used += Buffer.byteLength(character);
    if (used > bytes) break;
    short += character;
  }
  return `${short}…`;
}

/** The `message` of messages:send for one phone. */
function fcmMessage(target, payload) {
  const p = payload || {};
  const notification = { ...(p.title !== undefined ? { title: cut(p.title, MAX_TITLE_BYTES) } : {}), ...(p.body !== undefined ? { body: cut(p.body, MAX_BODY_BYTES) } : {}) };
  const data = {};
  for (const [key, value] of Object.entries(p.data || {})) {
    if (RESERVED_KEY.test(key)) throw fcmError(`"${key}" is a reserved FCM data key.`, 400);
    if (value !== undefined && value !== null) data[key] = String(value);
  }
  const shown = { ...(p.channelId ? { channel_id: String(p.channelId) } : {}), ...(Number.isInteger(p.badge) && p.badge >= 0 ? { notification_count: p.badge } : {}) };
  return {
    ...(INSTALLATION_ID.test(target) ? { fid: target } : { token: target }),
    ...(Object.keys(notification).length ? { notification } : {}),
    ...(Object.keys(data).length ? { data } : {}),
    android: { priority: p.priority === 'normal' ? 'NORMAL' : 'HIGH', ...(Object.keys(shown).length ? { notification: shown } : {}) }
  };
}

/**
 * @param {object} options
 * @param {{ request: Function, projectId?: string }} options.auth  createGoogleServiceAccountAuth({ credentials,
 *   scopes: ['https://www.googleapis.com/auth/firebase.messaging'] }) from @astratra/core.
 * @param {string} [options.projectId]  The Firebase project; default: the one of the service account.
 */
function createFcmTransport({ auth, projectId } = {}) {
  if (!auth || typeof auth.request !== 'function') throw new Error('createFcmTransport requires options.auth (createGoogleServiceAccountAuth from @astratra/core).');
  const project = projectId ?? auth.projectId;
  if (typeof project !== 'string' || !PROJECT_ID.test(project)) throw new Error('createFcmTransport requires a valid projectId.');
  const url = `https://fcm.googleapis.com/v1/projects/${project}/messages:send`;

  return async function transport(device, payload) {
    const target = device && typeof device === 'object' ? device.token : device;
    if (!isFcmTarget(target)) throw fcmError('This is not an FCM target (installation id or registration token).', 400);
    try {
      await auth.request({ method: 'POST', url, data: { message: fcmMessage(target, payload) } });
      return { status: 200 };
    } catch (error) {
      if (error.statusCode === 400 && !error.response) throw error;
      const details = error?.response?.data?.error?.details;
      const reason = Array.isArray(details) ? details.map((d) => d?.errorCode).find((code) => typeof code === 'string') : undefined;
      if (DEAD_CODES.has(reason)) throw fcmError('FCM no longer knows this device.', 410, reason);
      throw fcmError(`FCM refused the message${reason ? ` (${reason})` : ''}.`, 502, reason);
    }
  };
}

module.exports = { createFcmTransport, fcmMessage, isFcmTarget };
