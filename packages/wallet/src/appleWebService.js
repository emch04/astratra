const crypto = require('crypto');
const express = require('express');
const { asyncHandler } = require('@astratra/core');

const MAX_LOG_MESSAGES = 20;
const MAX_LOG_LENGTH = 500;

/* Le jeton de la carte, comparé à temps constant. Une carte sans jeton ne
   s'ouvre jamais : sans ce garde, « ApplePass undefined » suffisait. */
function bonJeton(entete, jeton) {
  if (typeof jeton !== 'string' || !jeton) return false;
  const attendu = Buffer.from(`ApplePass ${jeton}`);
  const recu = Buffer.from(String(entete || ''));
  return recu.length === attendu.length && crypto.timingSafeEqual(recu, attendu);
}

/* Ce qu'un appareil envoie pour s'inscrire. Le jeton de la carte est dans la carte : tout porteur le lit, et peut
   appeler l'inscription lui-même. Le jeton de notification est celui d'un appareil (de l'hexadécimal) : il finit dans
   le chemin de la requête envoyée au service de notifications, il ne doit rien pouvoir y écrire d'autre. */
const JETON_DE_NOTIFICATION = /^[0-9a-f]{8,400}$/i;
const IDENTIFIANT_D_APPAREIL = /^[A-Za-z0-9._~-]{1,128}$/;
const MAX_APPAREILS_PAR_CARTE = 20;
const JETON_FACTICE = crypto.randomBytes(24).toString('hex');
const MAX_LIGNES_DE_JOURNAL_PAR_MINUTE = 60;

/* Une ligne de journal venue d'un appareil : sans saut de ligne (pas de
   fausse ligne forgée), bornée en longueur. */
const ligneDeJournal = (message) => String(message).replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_LOG_LENGTH);

/**
 * Le service web qu'Apple Wallet appelle pour tenir une carte à jour, selon le
 * protocole d'Apple (monté sous le `webServiceURL` de la carte) :
 *
 *   POST   /v1/devices/:device/registrations/:passType/:serial   inscrire un appareil
 *   GET    /v1/devices/:device/registrations/:passType           cartes changées depuis
 *   GET    /v1/passes/:passType/:serial                          dernière version
 *   DELETE /v1/devices/:device/registrations/:passType/:serial   désinscrire
 *   POST   /v1/log                                               erreurs remontées par l'appareil
 *
 * Tout ce qui touche à une carte précise exige l'en-tête
 * `Authorization: ApplePass <authenticationToken>` de cette carte.
 *
 * @param {object} options
 * @param {() => Promise<{passTypeIdentifier: string} | null>} options.resolveConfig
 *        null tant qu'Apple Wallet n'est pas configuré (503) — relu à chaque appel,
 *        pour que des clés changées prennent effet sans redémarrage.
 * @param {(serialNumber: string) => Promise<{authenticationToken: string, updatedAt?: Date|string} | null>} options.findPass
 * @param {(serialNumber: string) => Promise<Buffer>} options.buildPass
 * @param {object} options.registrations  voir registrations.js.
 * @param {{warn: Function}} [options.logger=console]
 * @param {number} [options.maxLogLinesPerMinute=60]  lignes que la route publique /v1/log écrit au plus par minute.
 * @param {number} [options.maxDevicesPerPass=20]  appareils inscrits au plus pour une carte (429 au-delà) : chaque
 *        inscription coûte une connexion au service de notifications à chaque mise à jour de la carte.
 */
function createAppleWebServiceRouter({ resolveConfig, findPass, buildPass, registrations, logger = console, maxDevicesPerPass = MAX_APPAREILS_PAR_CARTE, maxLogLinesPerMinute = MAX_LIGNES_DE_JOURNAL_PAR_MINUTE, now = Date.now }) {
  if (!Number.isInteger(maxDevicesPerPass) || maxDevicesPerPass < 1) {
    throw new TypeError('maxDevicesPerPass doit être un entier positif.');
  }
  if (!Number.isInteger(maxLogLinesPerMinute) || maxLogLinesPerMinute < 0) {
    throw new TypeError('maxLogLinesPerMinute doit être un entier positif ou nul.');
  }
  /* Les lignes écrites par la route publique /v1/log, par minute, pour tout le service. */
  let minute = null;
  let lignesDeLaMinute = 0;
  const ligneDeJournalPermise = () => {
    const courante = Math.floor(now() / 60000);
    if (courante !== minute) { minute = courante; lignesDeLaMinute = 0; }
    if (lignesDeLaMinute >= maxLogLinesPerMinute) return false;
    lignesDeLaMinute += 1;
    return true;
  };
  const router = express.Router();

  async function contexte(req, res, { authentifier = true } = {}) {
    const config = await resolveConfig();
    if (!config) {
      res.sendStatus(503);
      return null;
    }
    if (req.params.passTypeIdentifier !== config.passTypeIdentifier) {
      res.sendStatus(404);
      return null;
    }
    if (!req.params.serialNumber) return { config };
    const pass = await findPass(req.params.serialNumber);
    /* Une carte inconnue et un mauvais jeton répondent pareil (401) : sinon, sans rien présenter, on apprend quels
       numéros de carte existent. La comparaison se fait aussi pour une carte inconnue, contre un jeton factice. */
    const jetonBon = bonJeton(req.get('authorization'), pass ? pass.authenticationToken : JETON_FACTICE);
    if (authentifier && (!pass || !jetonBon)) {
      res.sendStatus(401);
      return null;
    }
    if (!pass) {
      res.sendStatus(404);
      return null;
    }
    return { config, pass };
  }

  router.post('/v1/devices/:deviceLibraryIdentifier/registrations/:passTypeIdentifier/:serialNumber', asyncHandler(async (req, res) => {
    if (!await contexte(req, res)) return undefined;
    const { deviceLibraryIdentifier, passTypeIdentifier, serialNumber } = req.params;
    const pushToken = req.body?.pushToken;
    if (typeof pushToken !== 'string' || !JETON_DE_NOTIFICATION.test(pushToken)) return res.sendStatus(400);
    if (!IDENTIFIANT_D_APPAREIL.test(deviceLibraryIdentifier)) return res.sendStatus(400);
    /* Une carte n'a que quelques appareils (ceux de son porteur). Un appareil déjà inscrit se met toujours à jour. */
    const inscrits = await registrations.listForPass(passTypeIdentifier, serialNumber);
    if (inscrits.length >= maxDevicesPerPass && !inscrits.some((inscrit) => inscrit.deviceLibraryIdentifier === deviceLibraryIdentifier)) {
      return res.sendStatus(429);
    }
    const nouvelle = await registrations.register({ deviceLibraryIdentifier, passTypeIdentifier, serialNumber, pushToken });
    return res.sendStatus(nouvelle ? 201 : 200);
  }));

  router.get('/v1/devices/:deviceLibraryIdentifier/registrations/:passTypeIdentifier', asyncHandler(async (req, res) => {
    if (!await contexte(req, res)) return undefined;
    const { deviceLibraryIdentifier, passTypeIdentifier } = req.params;
    const inscriptions = await registrations.listForDevice(deviceLibraryIdentifier, passTypeIdentifier);
    const depuis = req.query.passesUpdatedSince ? new Date(req.query.passesUpdatedSince) : new Date(0);
    const cartes = (await Promise.all(inscriptions.map(async ({ serialNumber }) => {
      const pass = await findPass(serialNumber);
      return pass ? { serialNumber, updatedAt: new Date(pass.updatedAt || 0) } : null;
    }))).filter(Boolean);
    const changees = cartes.filter(({ updatedAt }) => Number.isNaN(depuis.getTime()) || updatedAt > depuis);
    if (!changees.length) return res.sendStatus(204);
    return res.json({
      serialNumbers: changees.map(({ serialNumber }) => serialNumber),
      lastUpdated: new Date(Math.max(...changees.map(({ updatedAt }) => updatedAt.getTime()))).toISOString()
    });
  }));

  router.get('/v1/passes/:passTypeIdentifier/:serialNumber', asyncHandler(async (req, res) => {
    const ctx = await contexte(req, res);
    if (!ctx) return undefined;
    res.type('application/vnd.apple.pkpass');
    res.set('Last-Modified', new Date(ctx.pass.updatedAt || Date.now()).toUTCString());
    return res.send(await buildPass(req.params.serialNumber));
  }));

  router.delete('/v1/devices/:deviceLibraryIdentifier/registrations/:passTypeIdentifier/:serialNumber', asyncHandler(async (req, res) => {
    if (!await contexte(req, res)) return undefined;
    const { deviceLibraryIdentifier, passTypeIdentifier, serialNumber } = req.params;
    await registrations.unregister({ deviceLibraryIdentifier, passTypeIdentifier, serialNumber });
    return res.sendStatus(200);
  }));

  router.post('/v1/log', (req, res) => {
    /* Route publique (le protocole d'Apple n'y met aucun jeton) : nombre et taille bornés par requête, et nombre de
       lignes borné par minute pour tout le service, sinon n'importe qui remplit le journal du serveur. */
    const messages = Array.isArray(req.body?.logs) ? req.body.logs.slice(0, MAX_LOG_MESSAGES) : [];
    for (const message of messages) {
      if (!ligneDeJournalPermise()) break;
      logger.warn(`Apple Wallet: ${ligneDeJournal(message)}`);
    }
    res.sendStatus(200);
  });

  return router;
}

module.exports = { createAppleWebServiceRouter };
