const { BlockList, isIP } = require('node:net');

const loopback4 = new BlockList();
loopback4.addSubnet('127.0.0.0', 8, 'ipv4');

const bareHost = (hostname) => hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
const text = (value, max = 2048) => typeof value === 'string' && value.length > 0 && value.length <= max;

/**
 * Un texte venu d'un client et montré à une personne (le nom qu'il se donne) : ni caractère de contrôle, ni caractère
 * de mise en forme (inversion du sens d'écriture, largeur nulle), ni séparateur de ligne, ni demi-paire isolée.
 * Avec eux, le nom réécrit à l'écran la phrase qui l'entoure. Un nom refusé est écarté : le client reste montré par
 * son hôte.
 */
const displayName = (value, max = 256) => (text(value, max) && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value) ? value : undefined);

function parseOAuthUrl(value) {
  if (!text(value) || !/^https?:\/\/[^/]/.test(value) || /[^\x21-\x7e]|[\\#]|%(?![0-9a-f]{2})/i.test(value)) return null;
  try {
    const url = new URL(value);
    const authority = value.slice(value.indexOf('//') + 2).split(/[/?]/, 1)[0];
    return url.username || url.password || authority.includes('@') ? null : url;
  } catch {
    return null;
  }
}

function isLoopbackOAuthUrl(url) {
  const host = bareHost(url.hostname);
  return host === '::1' || (isIP(host) === 4 && loopback4.check(host, 'ipv4'));
}

function isRedirectUri(value) {
  const url = parseOAuthUrl(value);
  if (!url || (url.protocol !== 'https:' && !isLoopbackOAuthUrl(url))) return false;
  return !['code', 'state', 'iss', 'error', 'error_description', 'error_uri'].some((key) => url.searchParams.has(key));
}

function metadataUrl(clientId) {
  const url = parseOAuthUrl(clientId);
  if (!url || url.protocol !== 'https:' || clientId.includes('?') || url.pathname === '/') return null;
  const rawPath = clientId.slice(clientId.indexOf('/', 'https://'.length));
  if (/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(rawPath)) return null;
  return url;
}

module.exports = { bareHost, text, displayName, parseOAuthUrl, isLoopbackOAuthUrl, isRedirectUri, metadataUrl };
