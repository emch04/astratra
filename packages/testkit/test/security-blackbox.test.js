'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { scanBlackBox, assertBlackBoxClean } = require('../security');
const { startHttp } = require('./helpers/servers');

const json = (res, status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

/**
 * Un serveur volontairement troué : OpenAPI qui annonce ses routes, page avec des liens, en-têtes de sécurité
 * absents, cookie de session nu, pile d'appels et version qui fuient, méthodes larges, un paramètre reflété tel quel.
 */
function leakyServer() {
  return startHttp((req, res) => {
    const url = new URL(req.url, 'http://x');
    res.setHeader('server', 'Express/4.17.1');
    res.setHeader('x-powered-by', 'Express');
    if (url.pathname === '/openapi.json') return json(res, 200, { openapi: '3.0.0', paths: { '/users/{id}': { get: {} }, '/admin/stats': { get: {} }, '/boom': { get: {} } } });
    if (url.pathname === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end('<a href="/login">Entrer</a> <a href="/dashboard?tab=1">Tableau</a> <form action="/search"></form>');
    if (url.pathname === '/login') {
      res.setHeader('set-cookie', ['session=abc123; Path=/', 'XSRF-TOKEN=t; Path=/']);
      return res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Connexion</title>');
    }
    if (url.pathname === '/search') return res.writeHead(200, { 'content-type': 'text/html' }).end(`résultats pour ${url.searchParams.get('q') || ''}`);
    if (url.pathname === '/boom') return res.writeHead(500, { 'content-type': 'text/plain' }).end('Error: boom\n    at Object.<anonymous> (/var/www/app/routes/boom.js:12:15)\n    at Module._compile (node:internal/modules/cjs/loader:1234:14)');
    if (url.pathname === '/users/1') return json(res, 200, { id: 1, name: 'A' });
    if (url.pathname === '/admin/stats') return json(res, 200, { count: 3 });
    return res.writeHead(404, { 'content-type': 'text/plain' }).end('introuvable');
  });
}

/** Un serveur sain : en-têtes de sécurité posés, cookie complet, erreurs muettes, méthodes serrées, rien reflété. */
function cleanServer() {
  return startHttp((req, res) => {
    const url = new URL(req.url, 'http://x');
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('content-security-policy', "default-src 'none'");
    res.setHeader('strict-transport-security', 'max-age=63072000');
    res.setHeader('referrer-policy', 'no-referrer');
    if (!['GET', 'HEAD', 'POST'].includes(req.method)) return res.writeHead(405, { allow: 'GET, HEAD, POST' }).end();
    if (url.pathname === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end('<a href="/login">Entrer</a>');
    if (url.pathname === '/login') {
      // Le jeton anti-CSRF « double envoi » doit être lisible par la page : sans HttpOnly, c'est voulu.
      res.setHeader('set-cookie', ['session=xyz; Path=/; Secure; HttpOnly; SameSite=Strict', 'app_csrf=tok; Path=/; Secure; SameSite=Strict']);
      return res.writeHead(200, { 'content-type': 'text/html' }).end('<title>Connexion</title>');
    }
    if (url.pathname === '/search') {
      const q = String(url.searchParams.get('q') || '').replace(/[<>&"']/g, '');
      return res.writeHead(200, { 'content-type': 'text/html' }).end(`résultats pour ${q}`);
    }
    if (url.pathname === '/boom') return res.writeHead(500, { 'content-type': 'application/json' }).end('{"error":"internal"}');
    return res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":"not found"}');
  });
}

test('découverte des routes : OpenAPI, liens des pages, chemins courants', async () => {
  const target = await leakyServer();
  try {
    const report = await scanBlackBox(target.url, { commonPaths: ['/login', '/admin/stats', '/inexistant'] });
    const found = report.routes.map((r) => r.path);
    for (const path of ['/users/{id}', '/admin/stats', '/login', '/dashboard', '/search']) assert.ok(found.includes(path), `${path} dans ${found}`);
    assert.equal(report.routes.find((r) => r.path === '/users/{id}').source, 'openapi');
    assert.ok(report.routes.find((r) => r.path === '/dashboard').source.includes('link'));
    assert.ok(!found.includes('/inexistant'), 'un 404 n’est pas une route');
  } finally {
    await target.close();
  }
});

test('un serveur troué : en-têtes manquants, cookie nu, fuites, méthodes, reflet — tout est rapporté', async () => {
  const target = await leakyServer();
  try {
    const report = await scanBlackBox(target.url, { attackCatalogue: true });
    const kinds = new Set(report.findings.map((f) => f.kind));
    for (const kind of ['missing-security-header', 'insecure-cookie', 'information-leak', 'reflected-input']) assert.ok(kinds.has(kind), `${kind} dans ${[...kinds]}`);
    // En-têtes de sécurité absents, nommés un par un.
    const headers = report.findings.filter((f) => f.kind === 'missing-security-header').map((f) => f.detail.header);
    for (const h of ['content-security-policy', 'x-content-type-options', 'strict-transport-security', 'x-frame-options']) assert.ok(headers.includes(h), `${h} dans ${headers}`);
    // Cookie sans Secure, HttpOnly ni SameSite.
    const cookie = report.findings.find((f) => f.kind === 'insecure-cookie');
    assert.deepEqual(cookie.detail.missing.sort(), ['HttpOnly', 'SameSite', 'Secure']);
    // Un jeton anti-CSRF sans Secure ni SameSite reste signalé, mais pas pour HttpOnly.
    const csrf = report.findings.find((f) => f.kind === 'insecure-cookie' && f.detail.cookie === 'XSRF-TOKEN');
    assert.deepEqual(csrf.detail.missing.sort(), ['SameSite', 'Secure']);
    // Fuites : version du serveur (Server, X-Powered-By) et pile d'appels.
    const leaks = report.findings.filter((f) => f.kind === 'information-leak').map((f) => f.detail.what);
    assert.ok(leaks.includes('server version') && leaks.includes('stack trace'), JSON.stringify(leaks));
    assert.ok(report.findings.find((f) => f.kind === 'information-leak' && f.detail.what === 'stack trace').detail.path === '/boom');
    // Reflet d'un paramètre tel quel (une porte vers le XSS).
    assert.ok(report.findings.some((f) => f.kind === 'reflected-input' && f.detail.path === '/search'));
    assert.equal(report.clean, false);
    assert.ok(report.severityCounts.high >= 1 || report.severityCounts.medium >= 1);
  } finally {
    await target.close();
  }
});

test('le catalogue d’attaques est essayé sur les routes à paramètre, et un reflet non échappé est signalé', async () => {
  const target = startHttp((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/echo') return res.writeHead(200, { 'content-type': 'text/html' }).end(`<div>${url.searchParams.get('q') || ''}</div>`);
    return res.writeHead(404).end();
  });
  try {
    const report = await scanBlackBox((await target).url, { routes: [{ path: '/echo', params: ['q'] }], attackCatalogue: true });
    const reflect = report.findings.filter((f) => f.kind === 'reflected-payload');
    assert.ok(reflect.length > 0, 'un payload du catalogue reflété sans échappement');
    assert.ok(reflect.some((f) => /script|onerror|<svg/i.test(f.detail.payload)));
  } finally {
    await (await target).close();
  }
});

test('un serveur sain : aucune trouvaille, assertBlackBoxClean passe', async () => {
  const target = await cleanServer();
  try {
    const report = await scanBlackBox(target.url, { commonPaths: ['/login', '/search'], attackCatalogue: true, routes: [{ path: '/search', params: ['q'] }] });
    assert.deepEqual(report.findings, [], JSON.stringify(report.findings, null, 2));
    assert.equal(report.clean, true);
    await assertBlackBoxClean(target.url, { commonPaths: ['/login'], attackCatalogue: true, routes: [{ path: '/search', params: ['q'] }] });
  } finally {
    await target.close();
  }
});

test('assertBlackBoxClean lève un rapport lisible, et on peut taire une trouvaille connue', async () => {
  const target = await leakyServer();
  try {
    await assert.rejects(assertBlackBoxClean(target.url, { name: 'le service' }), /le service: black-box scan found \d+ issue\(s\)/);
    // On peut taire un genre accepté (par exemple l'en-tête Server, laissé exprès).
    const report = await scanBlackBox(target.url, { ignore: ['missing-security-header', 'insecure-cookie', 'reflected-input', { kind: 'information-leak', what: 'server version' }] });
    const left = new Set(report.findings.map((f) => f.kind));
    assert.ok(left.has('information-leak'));
    assert.ok(report.findings.every((f) => !(f.kind === 'information-leak' && f.detail.what === 'server version')));
  } finally {
    await target.close();
  }
});

test('un rapport lisible se rend en texte', async () => {
  const target = await leakyServer();
  try {
    const report = await scanBlackBox(target.url);
    const text = report.toText();
    assert.match(text, /routes/i);
    assert.match(text, /information-leak|missing-security-header/);
    assert.equal(typeof text, 'string');
  } finally {
    await target.close();
  }
});

test('scanBlackBox refuse une adresse absente', async () => {
  await assert.rejects(scanBlackBox(), /needs a base URL/);
  const dead = await scanBlackBox('http://127.0.0.1:1/', { commonPaths: ['/a'] });
  assert.ok(dead.unreachable, JSON.stringify(dead));
});
