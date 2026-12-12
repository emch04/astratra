const crypto = require('crypto');
const { createFieldCipher, generateFieldEncryptionKey, fieldKeyIdOf } = require('../src');

/*
 * Le format v2 des champs chiffrés : « v2.<clé>.<iv>.<étiquette>.<chiffré> ». La version, l'identifiant de la clé et
 * le contexte (table, champ) entrent dans les données associées d'AES-GCM : changer l'un d'eux fait échouer le
 * déchiffrement. Plusieurs clés : la première chiffre, toutes déchiffrent ; l'ancien format à trois parties est encore lu.
 */

/** L'ancien format, tel que la version 1.15 l'écrivait (aucune donnée associée). */
const ancienChiffrement = (key, texte) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv);
  const data = Buffer.concat([c.update(texte, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64url')).join('.');
};

describe('createFieldCipher v2 : le format', () => {
  test('écrit v2.<clé>.<iv>.<étiquette>.<chiffré>, avec un iv de 96 bits neuf à chaque fois', () => {
    const key = generateFieldEncryptionKey();
    const cipher = createFieldCipher({ key });
    const un = cipher.encrypt('secret');
    const deux = cipher.encrypt('secret');
    const parts = un.split('.');
    expect(parts).toHaveLength(5);
    expect(parts[0]).toBe('v2');
    expect(parts[1]).toBe(fieldKeyIdOf(key));
    expect(Buffer.from(parts[2], 'base64url')).toHaveLength(12);
    expect(Buffer.from(parts[3], 'base64url')).toHaveLength(16);
    expect(un.split('.')[2]).not.toBe(deux.split('.')[2]);
    expect(cipher.decrypt(un)).toBe('secret');
  });

  test("l'identifiant d'une clé ne dit rien de la clé, et un identifiant choisi est gardé", () => {
    const key = generateFieldEncryptionKey();
    expect(fieldKeyIdOf(key)).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(fieldKeyIdOf(key)).not.toContain(Buffer.from(key, 'base64').toString('base64url').slice(0, 8));
    const cipher = createFieldCipher({ keys: [{ id: 'cle-2026', key }] });
    expect(cipher.encrypt('x').split('.')[1]).toBe('cle-2026');
    expect(cipher.currentKeyId).toBe('cle-2026');
  });

  test('un identifiant de clé mal formé, ou deux clés de même identifiant, sont refusés', () => {
    const key = generateFieldEncryptionKey();
    expect(() => createFieldCipher({ keys: [{ id: 'a.b', key }] })).toThrow(/key id/);
    expect(() => createFieldCipher({ keys: [{ id: '', key }] })).toThrow(/key id/);
    expect(() => createFieldCipher({ keys: [{ id: 'k', key }, { id: 'k', key: generateFieldEncryptionKey() }] })).toThrow(/twice/);
    expect(() => createFieldCipher({ keys: [] })).toThrow(/at least one key/);
    expect(() => createFieldCipher({ key, keys: [{ key }] })).toThrow(/either/);
  });
});

describe('createFieldCipher v2 : essais d\'attaque', () => {
  test("l'ancien format (trois parties) est encore lu, avec n'importe laquelle des clés", () => {
    const ancienne = generateFieldEncryptionKey();
    const ancien = ancienChiffrement(ancienne, '4242-4242');
    const cipher = createFieldCipher({ keys: [{ key: generateFieldEncryptionKey() }, { key: ancienne }], legacyUntil: '2099-01-01' });
    expect(cipher.decrypt(ancien)).toBe('4242-4242');
    expect(cipher.needsReencrypt(ancien)).toBe(true);
    const neuf = cipher.reencrypt(ancien);
    expect(neuf.startsWith('v2.' + cipher.currentKeyId + '.')).toBe(true);
    expect(cipher.decrypt(neuf)).toBe('4242-4242');
    expect(cipher.needsReencrypt(neuf)).toBe(false);
  });

  test("l'ancien format peut être refusé une fois la base réécrite (acceptLegacy: false)", () => {
    const key = generateFieldEncryptionKey();
    const ancien = ancienChiffrement(key, 'secret');
    expect(() => createFieldCipher({ key, acceptLegacy: false }).decrypt(ancien)).toThrow(/legacy/);
  });

  test("l'ancien format n'est plus lu sans fin : seulement jusqu'à legacyUntil (comme la politique transition), et jamais sans date", () => {
    const key = generateFieldEncryptionKey();
    const ancien = ancienChiffrement(key, 'secret');
    expect(createFieldCipher({ key, legacyUntil: '2099-01-01' }).decrypt(ancien)).toBe('secret');
    expect(createFieldCipher({ key, legacyUntil: new Date('2099-01-01') }).decrypt(ancien)).toBe('secret');
    // Après la date : refusé, même avec la bonne clé.
    expect(() => createFieldCipher({ key, legacyUntil: '2027-01-01', now: () => Date.parse('2027-01-02') }).decrypt(ancien)).toThrow(/legacyUntil/);
    expect(() => createFieldCipher({ key, legacyUntil: '2001-01-01' }).decrypt(ancien)).toThrow(/legacyUntil/);
    // Sans date : la transition par défaut (jusqu'au 1er juin 2027), puis refusé, avec un message qui dit quoi faire.
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(createFieldCipher({ key }).decrypt(ancien)).toBe('secret');
    expect(() => createFieldCipher({ key, now: () => Date.parse('2027-06-02') }).decrypt(ancien)).toThrow(/legacyUntil/);
    console.warn.mockRestore();
    // acceptLegacy: true sans date, une date illisible, ou deux réglages contraires : refusés à la création.
    expect(() => createFieldCipher({ key, acceptLegacy: true })).toThrow(/legacyUntil/);
    expect(() => createFieldCipher({ key, legacyUntil: 'bientôt' })).toThrow(/legacyUntil/);
    expect(() => createFieldCipher({ key, acceptLegacy: false, legacyUntil: '2099-01-01' })).toThrow(/legacyUntil/);
    expect(createFieldCipher({ key, acceptLegacy: true, legacyUntil: '2099-01-01' }).decrypt(ancien)).toBe('secret');
    // Le format v2 n'a jamais de date de fin.
    const cipher = createFieldCipher({ key, legacyUntil: '2001-01-01' });
    expect(cipher.decrypt(cipher.encrypt('neuf'))).toBe('neuf');
    // needsReencrypt reconnaît toujours l'ancien format, même après la date (pour savoir ce qui reste à réécrire).
    expect(cipher.needsReencrypt(ancien)).toBe(true);
  });

  test("un contexte objet (celui que @astratra/credentials passe au coffre) : écrit de façon canonique, l'ordre des propriétés ne compte pas, un autre contexte ne déchiffre pas", () => {
    const cipher = createFieldCipher({ key: generateFieldEncryptionKey() });
    const contexte = { tenant: null, environment: null, name: 'STRIPE_SECRET_KEY', version: 3 };
    const chiffre = cipher.encrypt('sk_test_123', contexte);
    expect(cipher.decrypt(chiffre, { version: 3, name: 'STRIPE_SECRET_KEY', environment: null, tenant: null })).toBe('sk_test_123');
    expect(() => cipher.decrypt(chiffre, { ...contexte, version: 4 })).toThrow();
    expect(() => cipher.decrypt(chiffre, { ...contexte, name: 'AUTRE' })).toThrow();
    expect(() => cipher.decrypt(chiffre)).toThrow();
    // Un objet n'est jamais confondu avec le texte de sa forme canonique : l'étiquette diffère.
    expect(() => cipher.decrypt(chiffre, JSON.stringify(contexte))).toThrow();
    // Seulement des valeurs simples : un objet imbriqué ou une fonction sont refusés.
    expect(() => cipher.encrypt('x', { a: { b: 1 } })).toThrow(/context/);
    expect(() => cipher.encrypt('x', { a: () => 1 })).toThrow(/context/);
  });

  test("le coffre de @astratra/credentials fonctionne avec ce chiffreur (écrire, relire, version suivante)", async () => {
    let credentials;
    try {
      credentials = require('@astratra/credentials');
    } catch {
      return;
    }
    const cipher = createFieldCipher({ key: generateFieldEncryptionKey() });
    const store = credentials.createMemoryCredentialStore();
    const catalog = credentials.createCredentialCatalog({ spaces: [{ id: 'tout', label: 'Tout', keys: [{ key: 'CLE_ESSAI', label: 'Essai' }] }] });
    const vault = credentials.createCredentialVault({ store, cipher, catalog, env: {}, cacheMs: 0 });
    await vault.set('CLE_ESSAI', 'valeur-1');
    expect(await vault.get('CLE_ESSAI')).toBe('valeur-1');
  });

  test('rotation sans coupure : la nouvelle clé chiffre, l\'ancienne déchiffre encore ce qu\'elle avait chiffré', () => {
    const ancienne = generateFieldEncryptionKey();
    const nouvelle = generateFieldEncryptionKey();
    const avant = createFieldCipher({ key: ancienne }).encrypt('avant la rotation');
    const pendant = createFieldCipher({ keys: [{ key: nouvelle }, { key: ancienne }] });
    expect(pendant.decrypt(avant)).toBe('avant la rotation');
    const apres = pendant.encrypt('après la rotation');
    expect(apres.split('.')[1]).toBe(fieldKeyIdOf(nouvelle));
    expect(createFieldCipher({ key: nouvelle }).decrypt(apres)).toBe('après la rotation');
    expect(pendant.needsReencrypt(avant)).toBe(true);
    expect(pendant.needsReencrypt(apres)).toBe(false);
    // L'ancienne clé retirée : ce qu'elle seule déchiffrait est refusé, ce que la nouvelle a chiffré passe.
    const fin = createFieldCipher({ key: nouvelle });
    expect(() => fin.decrypt(avant)).toThrow(/unknown key/);
    expect(fin.decrypt(pendant.reencrypt(avant))).toBe('avant la rotation');
  });

  test('une clé inconnue est refusée, même si une autre clé connue pourrait déchiffrer', () => {
    const key = generateFieldEncryptionKey();
    const cipher = createFieldCipher({ keys: [{ id: 'a', key }] });
    const [v, , iv, tag, data] = cipher.encrypt('secret').split('.');
    expect(() => cipher.decrypt([v, 'b', iv, tag, data].join('.'))).toThrow(/unknown key/);
  });

  test("changer l'identifiant de clé annoncé fait échouer le déchiffrement (il est dans les données associées)", () => {
    const key = generateFieldEncryptionKey();
    // La même clé connue sous deux noms : seul le nom avec lequel on a chiffré déchiffre.
    const cipher = createFieldCipher({ keys: [{ id: 'a', key }, { id: 'b', key }] });
    const [v, , iv, tag, data] = cipher.encrypt('secret').split('.');
    expect(() => cipher.decrypt([v, 'b', iv, tag, data].join('.'))).toThrow();
    expect(cipher.decrypt([v, 'a', iv, tag, data].join('.'))).toBe('secret');
  });

  test('changer la version annoncée fait échouer, et une version inconnue est refusée', () => {
    const cipher = createFieldCipher({ key: generateFieldEncryptionKey() });
    const [, kid, iv, tag, data] = cipher.encrypt('secret').split('.');
    for (const v of ['v1', 'v3', 'V2', '2', '']) expect(() => cipher.decrypt([v, kid, iv, tag, data].join('.'))).toThrow(/malformed|version/);
  });

  test('le contexte (table, champ) est authentifié : une valeur recopiée dans un autre champ ne se déchiffre pas', () => {
    const cipher = createFieldCipher({ key: generateFieldEncryptionKey() });
    const iban = cipher.encrypt('FR76 0000', 'clients.iban');
    expect(cipher.decrypt(iban, 'clients.iban')).toBe('FR76 0000');
    expect(() => cipher.decrypt(iban, 'clients.notes')).toThrow();
    expect(() => cipher.decrypt(iban)).toThrow();
    const sans = cipher.encrypt('x');
    expect(() => cipher.decrypt(sans, 'clients.iban')).toThrow();
    // Le contexte fixé à la création vaut pour chaque appel.
    const fixe = createFieldCipher({ keys: [{ id: 'k', key: generateFieldEncryptionKey() }], context: 'clients.iban' });
    expect(fixe.decrypt(fixe.encrypt('y'))).toBe('y');
  });

  test("un v2 ne se fait pas passer pour l'ancien format (et l'inverse) : les données associées diffèrent", () => {
    const key = generateFieldEncryptionKey();
    const cipher = createFieldCipher({ key });
    const [, , iv, tag, data] = cipher.encrypt('secret').split('.');
    expect(() => cipher.decrypt([iv, tag, data].join('.'))).toThrow();
    const [aiv, atag, adata] = ancienChiffrement(key, 'secret').split('.');
    expect(() => cipher.decrypt(['v2', cipher.currentKeyId, aiv, atag, adata].join('.'))).toThrow();
  });

  test('une clé révoquée ne déchiffre plus rien, même encore listée', () => {
    const key = generateFieldEncryptionKey();
    const avant = createFieldCipher({ keys: [{ id: 'fuite', key }] }).encrypt('secret');
    const cipher = createFieldCipher({ keys: [{ id: 'neuve', key: generateFieldEncryptionKey() }, { id: 'fuite', key }], revokedKeyIds: ['fuite'] });
    expect(() => cipher.decrypt(avant)).toThrow(/revoked/);
    expect(() => createFieldCipher({ keys: [{ id: 'fuite', key }], revokedKeyIds: ['fuite'] })).toThrow(/revoked/);
  });

  test('un en-tête tronqué, des parties en trop ou mal encodées sont refusés', () => {
    const cipher = createFieldCipher({ key: generateFieldEncryptionKey() });
    const bon = cipher.encrypt('secret');
    const parts = bon.split('.');
    for (const payload of [
      parts.slice(0, 4).join('.'),
      parts.slice(0, 2).join('.'),
      'v2.',
      'v2',
      [...parts, 'x'].join('.'),
      [parts[0], parts[1], parts[2].slice(0, 10), parts[3], parts[4]].join('.'),
      [parts[0], parts[1], parts[2], parts[3].slice(0, 12), parts[4]].join('.'),
      [parts[0], parts[1] + '!', parts[2], parts[3], parts[4]].join('.'),
      [parts[0], parts[1], parts[2] + '=', parts[3], parts[4]].join('.'),
    ]) {
      expect(() => cipher.decrypt(payload)).toThrow();
    }
  });

  test('fuzzing : dix mille formats altérés au hasard ne déchiffrent jamais, ni ne lèvent autre chose qu\'une Error', () => {
    const cipher = createFieldCipher({ keys: [{ id: 'k1', key: generateFieldEncryptionKey() }, { id: 'k2', key: generateFieldEncryptionKey() }] });
    const bon = cipher.encrypt('valeur secrète', 'table.champ');
    const alphabet = 'v2.k1ABCxyz_-=+/!. é\u0000';
    let graine = 7;
    const hasard = (n) => {
      graine = (graine * 1103515245 + 12345) % 2147483648;
      return graine % n;
    };
    for (let i = 0; i < 10000; i++) {
      const lettres = bon.split('');
      const changements = 1 + hasard(4);
      for (let j = 0; j < changements; j++) {
        const genre = hasard(3);
        const pos = hasard(lettres.length + 1);
        if (genre === 0) lettres.splice(pos, 1);
        else if (genre === 1) lettres.splice(pos, 0, alphabet[hasard(alphabet.length)]);
        else lettres[Math.min(pos, lettres.length - 1)] = alphabet[hasard(alphabet.length)];
      }
      const essai = lettres.join('');
      if (essai === bon) continue;
      let resultat;
      try {
        resultat = cipher.decrypt(essai, 'table.champ');
      } catch (erreur) {
        expect(typeof (erreur && erreur.message)).toBe('string');
        continue;
      }
      // Seul un encodage base64url équivalent (bits de bourrage) peut redonner le même contenu : jamais un autre.
      expect(resultat).toBe('valeur secrète');
    }
  });
});

describe('createFieldCipher : une mise à jour ne rend jamais illisibles les valeurs déjà écrites', () => {
  /*
   * Défaut du 5 déc. 2026 : deux applications passées de 1.13.0 à 1.18.1 ne lisaient plus leurs clés chiffrées
   * (Stripe, e-mails, Wallet) : la 1.16.0 refusait l'ancien format sans date de transition, et aucun essai ne relisait
   * une valeur écrite par une version précédente. Cette valeur a été chiffrée par @astratra/security 1.13.0, publiée.
   */
  const CLE = 'BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc=';
  const ECRITE_PAR_1_13_0 = '25MAe0J8qesaOMCw.VRQEWlo5mYp0aQFB6gSdOA.V4XMitF7TOnCLl0TfLCjiNLeWH_Ssgkn';

  afterEach(() => jest.restoreAllMocks());

  test('sans réglage, une valeur de la 1.13.0 se relit jusqu’au 1er juin 2027, puis est refusée', () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(createFieldCipher({ key: CLE }).decrypt(ECRITE_PAR_1_13_0)).toBe('sk_test_cle-de-la-1.13.0');
    expect(createFieldCipher({ key: CLE, now: () => Date.parse('2027-05-31T23:00:00Z') }).decrypt(ECRITE_PAR_1_13_0)).toBe('sk_test_cle-de-la-1.13.0');
    expect(() => createFieldCipher({ key: CLE, now: () => Date.parse('2027-06-01T00:00:01Z') }).decrypt(ECRITE_PAR_1_13_0)).toThrow(/legacy/);
    // Refusée exprès une fois la base réécrite.
    expect(() => createFieldCipher({ key: CLE, acceptLegacy: false }).decrypt(ECRITE_PAR_1_13_0)).toThrow(/legacy/);
  });

  test('chaque lecture de l’ancien format est signalée (une fois par chiffreur), sans jamais montrer la valeur', () => {
    const avertir = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const cipher = createFieldCipher({ key: CLE });
    cipher.decrypt(ECRITE_PAR_1_13_0);
    cipher.decrypt(ECRITE_PAR_1_13_0);
    expect(avertir).toHaveBeenCalledTimes(1);
    const message = avertir.mock.calls[0].join(' ');
    expect(message).toMatch(/legacy/);
    expect(message).toMatch(/2027-06-01/);
    expect(message).toMatch(/reencrypt/);
    expect(message).not.toContain('sk_test');
    expect(message).not.toContain(ECRITE_PAR_1_13_0);
    // Un rappel à soi : onLegacy remplace l'avertissement, et reçoit la date de fin.
    const rappel = jest.fn();
    createFieldCipher({ key: CLE, onLegacy: rappel }).decrypt(ECRITE_PAR_1_13_0);
    expect(rappel).toHaveBeenCalledWith({ until: new Date('2027-06-01T00:00:00Z') });
    expect(avertir).toHaveBeenCalledTimes(1);
  });

  test('une valeur au nouveau format ne déclenche aucun avertissement', () => {
    const avertir = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const cipher = createFieldCipher({ key: CLE });
    expect(cipher.decrypt(cipher.encrypt('neuf'))).toBe('neuf');
    expect(cipher.decrypt(cipher.reencrypt(ECRITE_PAR_1_13_0))).toBe('sk_test_cle-de-la-1.13.0');
    expect(avertir).toHaveBeenCalledTimes(1); // la seule lecture de l'ancien format, par reencrypt
  });
});

// Revue 4.1.0 : une valeur vide chiffrée se relit (elle donnait « malformed payload » : le champ devenait illisible).
describe('la valeur vide', () => {
  const { createFieldCipher: creer, generateFieldEncryptionKey: cle } = require('../src');
  const crypto = require('crypto');

  test('chiffrée au format v2, elle se relit, avec et sans contexte', () => {
    const cipher = creer({ key: cle() });
    expect(cipher.decrypt(cipher.encrypt(''))).toBe('');
    expect(cipher.decrypt(cipher.encrypt('', 'notes.texte'), 'notes.texte')).toBe('');
    expect(cipher.needsReencrypt(cipher.encrypt(''))).toBe(false);
    expect(cipher.decrypt(cipher.reencrypt(cipher.encrypt('', 'a.b'), 'a.b'), 'a.b')).toBe('');
  });

  test('elle reste liée à son contexte et à sa clé, et son étiquette ne se retire pas', () => {
    const cipher = creer({ key: cle() });
    const vide = cipher.encrypt('', 'notes.texte');
    expect(() => cipher.decrypt(vide, 'autre.champ')).toThrow();
    expect(() => creer({ key: cle() }).decrypt(vide, 'notes.texte')).toThrow();
    const parts = vide.split('.');
    expect(() => cipher.decrypt([...parts.slice(0, 3), 'AAAAAAAAAAAAAAAAAAAAAA', ''].join('.'), 'notes.texte')).toThrow();
    expect(() => cipher.decrypt(parts.slice(0, 4).join('.'), 'notes.texte')).toThrow(/malformed/);
    expect(() => cipher.decrypt(vide + '.', 'notes.texte')).toThrow(/malformed/);
  });

  test('écrite à l’ancien format (iv.étiquette. sans chiffré), elle se relit pendant la transition seulement', () => {
    const key = cle();
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv);
    c.final();
    const ancien = [iv.toString('base64url'), c.getAuthTag().toString('base64url'), ''].join('.');
    expect(creer({ key, onLegacy: () => {} }).decrypt(ancien)).toBe('');
    expect(() => creer({ key, acceptLegacy: false }).decrypt(ancien)).toThrow(/legacy/);
    expect(() => creer({ key: cle(), onLegacy: () => {} }).decrypt(ancien)).toThrow();
  });
});
