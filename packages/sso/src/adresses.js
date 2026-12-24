/**
 * Les adresses IP que la partie de confiance OIDC a le droit de joindre par défaut : seulement l'Internet public.
 * Mêmes règles que la lecture de pages de @astratra/web-search (recopiées ici pour ne pas dépendre de ce pack) :
 * refus de la boucle locale, des réseaux privés, du link-local (dont les métadonnées des nuages, 169.254.169.254),
 * du CGNAT, du multicast, des plages de documentation et réservées ; en IPv6, tout ce qui n'est pas unicast global
 * (2000::/3), les IPv4 encapsulées (::ffff:…, NAT64, 6to4, Teredo) et les plages locales.
 */
const net = require('node:net');

const IPV4_BLOQUEES = Object.freeze([
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]
]);
const IPV6_BLOQUEES = Object.freeze([
  ['64:ff9b::', 96], ['64:ff9b:1::', 48], ['100::', 64], ['2001::', 23], ['2001:db8::', 32],
  ['2002::', 16], ['3fff::', 20], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8]
]);

const bloquees4 = new net.BlockList();
for (const [prefixe, bits] of IPV4_BLOQUEES) bloquees4.addSubnet(prefixe, bits, 'ipv4');
const bloquees6 = new net.BlockList();
for (const [prefixe, bits] of IPV6_BLOQUEES) bloquees6.addSubnet(prefixe, bits, 'ipv6');

/** Les 8 groupes de 16 bits d'une adresse IPv6, ou null. */
function groupes(adresse) {
  let texte = String(adresse).toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
  const pointee = texte.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (pointee) {
    if (!net.isIPv4(pointee[2])) return null;
    const octets = pointee[2].split('.').map(Number);
    texte = `${pointee[1]}${((octets[0] << 8) | octets[1]).toString(16)}:${((octets[2] << 8) | octets[3]).toString(16)}`;
  }
  const moities = texte.split('::');
  if (moities.length > 2) return null;
  const tete = moities[0] ? moities[0].split(':') : [];
  const queue = moities.length === 2 && moities[1] ? moities[1].split(':') : [];
  const manquants = 8 - tete.length - queue.length;
  if (moities.length === 1 ? manquants !== 0 : manquants < 1) return null;
  const liste = [...tete, ...Array(moities.length === 2 ? manquants : 0).fill('0'), ...queue].map((part) => parseInt(part, 16));
  return liste.length === 8 && liste.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? liste : null;
}

/** Vrai seulement pour une adresse publique, joignable sans risque de SSRF. */
function estAdressePublique(adresse) {
  const texte = String(adresse ?? '').replace(/^\[|\]$/g, '');
  if (net.isIPv4(texte)) return !bloquees4.check(texte, 'ipv4');
  if (!net.isIPv6(texte)) return false;
  const g = groupes(texte);
  if (!g) return false;
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    if (g[5] !== 0xffff) return false;
    return !bloquees4.check(`${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`, 'ipv4');
  }
  if ((g[0] & 0xe000) !== 0x2000) return false;
  return !bloquees6.check(g.map((x) => x.toString(16)).join(':'), 'ipv6');
}

/** Des noms d'hôte refusés sans même être résolus. */
function estNomBloque(nom) {
  const hote = String(nom ?? '').toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
  if (!hote) return true;
  if (net.isIP(hote)) return !estAdressePublique(hote);
  if (!hote.includes('.')) return true;
  return /(^|\.)(localhost|local|internal|intranet|lan|home|corp|localdomain|home\.arpa)$/.test(hote)
    || hote.endsWith('.in-addr.arpa') || hote.endsWith('.ip6.arpa');
}

/** Vrai pour un hôte de boucle locale (localhost, 127.0.0.0/8, ::1) : seuls permis en http, et seulement sur demande. */
function estBoucleLocale(nom) {
  const hote = String(nom ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  if (hote === 'localhost') return true;
  if (net.isIPv4(hote)) return hote.startsWith('127.');
  return hote === '::1';
}

module.exports = { estAdressePublique, estNomBloque, estBoucleLocale };
