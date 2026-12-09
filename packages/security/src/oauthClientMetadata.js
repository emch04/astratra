const dns = require('node:dns/promises');
const https = require('node:https');
const { BlockList, isIP } = require('node:net');
const { TextDecoder } = require('node:util');
const { networkInterfaces } = require('node:os');
const { bareHost, text, isRedirectUri, metadataUrl } = require('./oauthUrls');

const special = new BlockList();
// Plages spéciales IANA, plus multicast et anciennes plages de transition.
for (const [prefix, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.31.196.0', 24], ['192.52.193.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
]) special.addSubnet(prefix, bits, 'ipv4');
for (const [prefix, bits] of [
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['2620:4f:8000::', 48], ['3fff::', 20]
]) special.addSubnet(prefix, bits, 'ipv6');
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
function publicAddress(address, family, ownAddresses) {
  if (![4, 6].includes(family) || isIP(address) !== family || address.includes('%')) return false;
  const kind = family === 4 ? 'ipv4' : 'ipv6';
  return !special.check(address, kind) && !ownAddresses.check(address, kind)
    && (family === 4 || global6.check(address, kind));
}

const invalidClient = () => new Error('Document de métadonnées client inaccessible ou invalide.');

function readDocument(url, address, signal, maxBytes) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: 'GET', agent: false, signal, rejectUnauthorized: true,
      headers: { accept: 'application/json', 'accept-encoding': 'identity' },
      // La connexion utilise l'adresse examinée. Le nom d'origine reste celui de SNI et du certificat.
      lookup: (_name, options, done) => {
        if (options.all) done(null, [address]);
        else done(null, address.address, address.family);
      }
    }, (res) => {
      res.once('error', reject);
      res.once('aborted', () => reject(invalidClient()));
      const type = String(res.headers['content-type'] || '').split(';', 1)[0].trim();
      const encoding = res.headers['content-encoding'];
      if (res.statusCode !== 200 || !/^application\/(?:json|[\w.+-]+\+json)$/i.test(type)
        || (encoding && encoding !== 'identity') || Number(res.headers['content-length']) > maxBytes) {
        reject(invalidClient());
        req.destroy();
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          reject(invalidClient());
          req.destroy();
          res.destroy();
          return;
        }
        chunks.push(chunk);
      });
      res.once('end', () => resolve({ bytes: Buffer.concat(chunks, size), cacheControl: res.headers['cache-control'] }));
    });
    req.once('error', reject);
    req.end();
  });
}

function parseClient(bytes, clientId) {
  const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  if (!doc || doc.client_id !== clientId || !Array.isArray(doc.redirect_uris)
    || doc.redirect_uris.length < 1 || doc.redirect_uris.length > 32 || !doc.redirect_uris.every(isRedirectUri)
    || Object.hasOwn(doc, 'client_secret') || Object.hasOwn(doc, 'client_secret_expires_at')
    || (doc.token_endpoint_auth_method !== undefined && doc.token_endpoint_auth_method !== 'none')
    || (doc.token_endpoint_auth_methods_supported !== undefined && (!Array.isArray(doc.token_endpoint_auth_methods_supported)
      || doc.token_endpoint_auth_methods_supported.length !== 1 || doc.token_endpoint_auth_methods_supported[0] !== 'none'))) {
    throw invalidClient();
  }
  const clientName = text(doc.client_name, 256) ? doc.client_name : undefined;
  return { clientId, redirectUris: doc.redirect_uris, ...(clientName ? { clientName } : {}) };
}

function cacheDuration(cacheControl, ttlMs) {
  const directives = String(cacheControl || '').toLowerCase().split(',').map((part) => part.trim());
  if (directives.some((part) => /^(?:no-store|no-cache)(?:=|$)/.test(part))) return 0;
  const ages = directives.map((part) => /^max-age="?([0-9]+)"?$/.exec(part)).filter(Boolean);
  return Math.min(ttlMs, ...ages.map((age) => Number(age[1]) * 1000));
}

function createOAuthClientMetadataReader({
  maxBytes = 32_768, timeoutMs = 3000, maxEntries = 256, ttlMs = 60_000, now = Date.now, maxConcurrent = 16
} = {}) {
  for (const [value, max] of [[maxBytes, 1_048_576], [timeoutMs, 30_000], [maxEntries, 4096], [ttlMs, 300_000], [maxConcurrent, 64]]) {
    if (!Number.isSafeInteger(value) || value < 1 || value > max) throw new RangeError('Limite de métadonnées OAuth invalide.');
  }
  const cache = new Map();
  const pending = new Map();
  let pendingDns = 0;

  async function fetchClient(url, clientId) {
    const host = bareHost(url.hostname);
    const family = isIP(host);
    const own = new BlockList();
    for (const entry of Object.values(networkInterfaces()).flat().filter(Boolean)) {
      const currentFamily = isIP(entry.address);
      if (currentFamily) own.addAddress(entry.address, currentFamily === 4 ? 'ipv4' : 'ipv6');
    }
    if (!family && (!host.includes('.') || /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa)$/.test(host))) throw invalidClient();
    const controller = new globalThis.AbortController();
    const timeout = setTimeout(() => controller.abort(invalidClient()), timeoutMs);
    const deadline = new Promise((_resolve, reject) => controller.signal.addEventListener('abort', () => reject(invalidClient()), { once: true }));
    try {
      let addresses = [{ address: host, family }];
      if (!family) {
        if (pendingDns >= maxConcurrent) throw invalidClient();
        pendingDns += 1;
        const lookup = Promise.resolve().then(() => dns.lookup(url.hostname, { all: true }))
          .finally(() => { pendingDns -= 1; });
        addresses = await Promise.race([lookup, deadline]);
      }
      if (!addresses.length || addresses.some((entry) => !publicAddress(entry.address, entry.family, own))) throw invalidClient();
      const result = await Promise.race([readDocument(url, addresses[0], controller.signal, maxBytes), deadline]);
      const client = parseClient(result.bytes, clientId);
      const duration = cacheDuration(result.cacheControl, ttlMs);
      if (duration > 0) {
        if (cache.size >= maxEntries) cache.delete(cache.keys().next().value);
        cache.set(clientId, { client, until: now() + duration });
      }
      return client;
    } catch {
      throw invalidClient();
    } finally {
      clearTimeout(timeout);
    }
  }

  return async function readClient(clientId) {
    const url = metadataUrl(clientId);
    if (!url) throw invalidClient();
    const cached = cache.get(clientId);
    if (cached?.until > now()) return globalThis.structuredClone(cached.client);
    cache.delete(clientId);
    let operation = pending.get(clientId);
    if (!operation) {
      if (pending.size >= maxConcurrent) throw invalidClient();
      operation = fetchClient(url, clientId).finally(() => pending.delete(clientId));
      pending.set(clientId, operation);
    }
    return globalThis.structuredClone(await operation);
  };
}

module.exports = { createOAuthClientMetadataReader };
