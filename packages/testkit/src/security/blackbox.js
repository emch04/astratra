'use strict';

const { AssertionError } = require('node:assert');
const { request, parseTarget } = require('./http');
const { payloads } = require('./payloads');

/**
 * La boîte noire (niveau 5 simulé) : depuis une seule adresse, sans rien savoir du dedans, on découvre les routes
 * (OpenAPI s'il est là, liens des pages, chemins courants), on essaie le catalogue d'attaques, et on contrôle les
 * en-têtes de sécurité, les cookies, les fuites (piles d'appels, versions, chemins) et les méthodes permises. Le
 * rapport dit ce qui a été trouvé, par gravité.
 *
 * À n'employer que contre vos propres systèmes, ou avec une autorisation écrite : c'est une reconnaissance offensive.
 */

const SECURITY_HEADERS = [
  { header: 'content-security-policy', severity: 'medium', why: 'no Content-Security-Policy: the page has no last line of defence against injected scripts' },
  { header: 'x-content-type-options', severity: 'low', why: "no X-Content-Type-Options: nosniff, so the browser may guess a response's type" },
  { header: 'strict-transport-security', severity: 'medium', why: 'no Strict-Transport-Security: a first visit can be downgraded to plain HTTP' },
  { header: 'x-frame-options', severity: 'low', why: 'no X-Frame-Options nor frame-ancestors: the page can be framed (clickjacking)' },
  { header: 'referrer-policy', severity: 'low', why: 'no Referrer-Policy: the full URL may leak to other sites' },
];

const COMMON_PATHS = ['/', '/login', '/logout', '/register', '/admin', '/api', '/health', '/status', '/metrics', '/robots.txt', '/.env', '/.git/config', '/openapi.json', '/swagger.json', '/api-docs', '/api/openapi.json', '/.well-known/security.txt'];

const LEAK_PATTERNS = [
  { what: 'stack trace', severity: 'high', pattern: /\n\s+at\s+[\w.<>]+\s*\(?(?:[/\w.-]+:\d+:\d+|node:internal)/ },
  { what: 'SQL error', severity: 'high', pattern: /\b(SQLSTATE|ORA-\d{5}|PG::|SQLite3::|near ".*": syntax error|You have an error in your SQL syntax)\b/i },
  { what: 'file path', severity: 'medium', pattern: /(?:\/(?:var|home|usr|etc|srv)\/[\w./-]+|[A-Z]:\\[\w\\.-]+)/ },
  { what: 'framework trace', severity: 'high', pattern: /(Traceback \(most recent call last\)|at java\.[\w.]+\(|System\.\w+Exception)/ },
];

const DUMB_METHODS = ['TRACE', 'TRACK', 'CONNECT'];

/** Lance la reconnaissance. `base` est l'adresse de départ. */
async function scanBlackBox(base, { commonPaths = COMMON_PATHS, routes = [], commonParams = ['q', 'search', 'id'], attackCatalogue = false, maxRoutesToAttack = 20, timeoutMs = 5_000, headers = {}, ignore = [], rejectUnauthorized = true, concurrency = 6 } = {}) {
  if (!base) throw new TypeError('scanBlackBox needs a base URL.');
  const origin = parseTarget(base).origin;
  const ask = (path, options = {}) => request(origin + ensureLeading(path), { timeoutMs, headers, rejectUnauthorized, ...options }).then((answer) => ({ answer }), (error) => ({ error }));
  const findings = [];
  const add = (kind, severity, message, detail) => findings.push({ kind, severity, message, detail });

  // Est-ce que l'adresse répond ?
  const root = await ask('/');
  if (root.error) return finalize({ base: origin, unreachable: true, error: root.error.code || root.error.message, routes: [], findings: [] }, ignore);

  // 1. Découverte des routes.
  const discovered = new Map();
  const note = (path, source, extra = {}) => {
    const clean = normalizePath(path);
    if (!clean) return;
    if (!discovered.has(clean)) discovered.set(clean, { path: clean, source, ...extra });
  };
  // OpenAPI, là où on le trouve.
  for (const spec of ['/openapi.json', '/swagger.json', '/api-docs', '/api/openapi.json', '/v3/api-docs']) {
    const got = await ask(spec);
    const paths = got.answer && got.answer.status === 200 && readOpenApiPaths(got.answer);
    if (paths) {
      for (const { path, params } of paths) note(path, 'openapi', params.length ? { params } : {});
      add('openapi-exposed', 'low', `an OpenAPI description is readable at ${spec}`, { path: spec });
    }
  }
  // Liens et formulaires des pages déjà vues.
  if (root.answer) for (const link of extractLinks(root.answer, origin)) note(link, 'link (/)');
  // Chemins courants.
  await inParallel(commonPaths, concurrency, async (path) => {
    const got = await ask(path);
    if (got.answer && got.answer.status < 400) {
      note(path, 'common path');
      for (const link of extractLinks(got.answer, origin)) note(link, `link (${path})`);
    }
  });
  for (const route of routes) note(typeof route === 'string' ? route : route.path, 'given', typeof route === 'object' && route.params ? { params: route.params } : {});

  // 2. En-têtes de sécurité, sur la racine (une page HTML).
  const htmlAnswer = (root.answer && isHtml(root.answer) && root.answer) || (await firstHtml(ask, [...discovered.keys()]));
  if (htmlAnswer) {
    for (const spec of SECURITY_HEADERS) {
      if (spec.header === 'x-frame-options' && /frame-ancestors/i.test(htmlAnswer.headers['content-security-policy'] || '')) continue;
      if (!htmlAnswer.headers[spec.header]) add('missing-security-header', spec.severity, spec.why, { header: spec.header });
    }
  }

  // 3. Cookies.
  const scanned = new Set();
  const checkCookies = (answer, path) => {
    for (const raw of cookieHeaders(answer)) {
      const [pair] = raw.split(';');
      const name = pair.split('=')[0].trim();
      if (scanned.has(name)) continue;
      scanned.add(name);
      const attrs = raw.toLowerCase();
      const missing = [];
      if (!/;\s*secure/.test(attrs)) missing.push('Secure');
      // Un jeton anti-CSRF « double envoi » est lu par la page pour être renvoyé en en-tête : sans HttpOnly, c'est voulu.
      if (!/;\s*httponly/.test(attrs) && !/csrf|xsrf/i.test(name)) missing.push('HttpOnly');
      if (!/;\s*samesite/.test(attrs)) missing.push('SameSite');
      if (missing.length) add('insecure-cookie', missing.includes('HttpOnly') ? 'medium' : 'low', `cookie ${name} is set without ${missing.join(', ')}`, { cookie: name, missing, path });
    }
  };
  if (root.answer) checkCookies(root.answer, '/');

  // 4. Fuites et méthodes, sur un échantillon de routes.
  const toProbe = [...discovered.keys()].slice(0, maxRoutesToAttack);
  const seenLeaks = new Set();
  const probePath = (path) => path.replace(/\{(\w+)\}/g, '1');
  // Les routes connues, plus de quoi provoquer une erreur : un chemin inconnu, un encodage cassé.
  const provokers = [`/${Math.random().toString(36).slice(2, 10)}`, '/%ff%', '/..%2f'];
  for (const path of [...toProbe, ...provokers]) {
    const got = await ask(probePath(path), { method: 'GET' });
    if (!got.answer) continue;
    checkCookies(got.answer, path);
    captureVersionLeak(got.answer, add, seenLeaks);
    const body = got.answer.text || '';
    for (const leak of LEAK_PATTERNS) {
      if (leak.pattern.test(body) && !seenLeaks.has(leak.what)) {
        seenLeaks.add(leak.what);
        add('information-leak', leak.severity, `the response leaks a ${leak.what}`, { what: leak.what, path, excerpt: (body.match(leak.pattern) || [''])[0].slice(0, 120) });
      }
    }
  }
  // Méthodes bêtes (TRACE…) permises.
  const probeForMethods = toProbe.find((p) => !p.includes('{')) || '/';
  for (const method of DUMB_METHODS) {
    const got = await ask(probePath(probeForMethods), { method });
    if (got.answer && got.answer.status >= 200 && got.answer.status < 300) add('dangerous-method', 'medium', `the ${method} method is allowed on ${probeForMethods}`, { method, path: probeForMethods, status: got.answer.status });
  }

  // 5. Catalogue d'attaques et reflet.
  if (attackCatalogue) await runCatalogue({ ask, discovered, routes, add, maxRoutesToAttack, commonParams });

  return finalize({ base: origin, unreachable: false, routes: [...discovered.values()], findings }, ignore);
}

async function runCatalogue({ ask, discovered, routes, add, maxRoutesToAttack, commonParams }) {
  // Le marqueur porte les caractères qui comptent (< ' " >) : renvoyé tel quel, l'échappement manque. Un texte
  // anodin renvoyé n'est pas une faute (une page de recherche affiche ce qu'on cherche).
  const marker = `zzq${Math.random().toString(36).slice(2, 8)}<'">`;
  // Seuls les vecteurs qui ouvrent une balise comptent : renvoyés tels quels dans du HTML, ils s'exécutent.
  const vectors = payloads.xss.filter((payload) => payload.includes('<')).slice(0, 8);
  const given = routes.filter((r) => typeof r === 'object' && r.params).map((r) => ({ path: r.path, params: r.params }));
  const fromSpec = [...discovered.values()].filter((r) => r.params && r.params.length);
  // Les routes trouvées par les liens n'ont pas de paramètre connu : on essaie des noms courants.
  const guessed = [...discovered.values()].filter((r) => !r.params && !r.path.includes('{')).map((r) => ({ path: r.path, params: commonParams, guessed: true }));
  const seen = new Set();
  const candidates = [...given, ...fromSpec, ...guessed].filter((r) => {
    const key = normalizePath(r.path);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  for (const route of candidates.slice(0, maxRoutesToAttack)) {
    const path = normalizePath(route.path).replace(/\{(\w+)\}/g, '1');
    for (const param of route.params) {
      const plain = await ask(`${path}?${param}=${encodeURIComponent(marker)}`);
      if (!plain.answer || !isHtml(plain.answer) || !(plain.answer.text || '').includes(marker)) continue;
      add('reflected-input', 'low', `parameter ${param} of ${route.path} is reflected without escaping < ' " >`, { path: route.path, param });
      for (const payload of vectors) {
        const got = await ask(`${path}?${param}=${encodeURIComponent(payload)}`);
        if (got.answer && isHtml(got.answer) && (got.answer.text || '').includes(payload)) {
          add('reflected-payload', 'high', `a hostile payload is reflected unescaped in ${route.path} (parameter ${param}): a cross-site scripting door`, { path: route.path, param, payload });
          break;
        }
      }
      break; // un paramètre reflété suffit pour cette route
    }
  }
}

function finalize(report, ignore) {
  const silencers = ignore.map((entry) => (typeof entry === 'string' ? { kind: entry } : entry));
  const kept = report.findings.filter((f) => !silencers.some((s) => s.kind === f.kind && (s.what === undefined || s.what === f.detail?.what) && (s.header === undefined || s.header === f.detail?.header)));
  kept.sort((a, b) => SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity]);
  const severityCounts = { high: 0, medium: 0, low: 0 };
  for (const f of kept) severityCounts[f.severity]++;
  return {
    ...report,
    findings: kept,
    severityCounts,
    clean: kept.length === 0,
    toText() {
      const lines = [`Black-box scan of ${report.base}${report.unreachable ? ' — unreachable' : ''}`];
      lines.push(`${report.routes.length} routes: ${report.routes.map((r) => r.path).join(', ') || '(none)'}`);
      lines.push(kept.length ? `${kept.length} issues (high ${severityCounts.high}, medium ${severityCounts.medium}, low ${severityCounts.low}):` : 'no issues found.');
      for (const f of kept) lines.push(`  [${f.severity}] ${f.kind}: ${f.message}`);
      return lines.join('\n');
    },
  };
}

const SEVERITY_ORDER = { high: 3, medium: 2, low: 1 };

async function assertBlackBoxClean(base, { name, ...options } = {}) {
  const report = await scanBlackBox(base, options);
  if (report.unreachable) throw new AssertionError({ message: `${name ? `${name}: ` : ''}the target ${report.base} is unreachable (${report.error}).` });
  if (!report.clean) throw new AssertionError({ message: `${name ? `${name}: ` : ''}black-box scan found ${report.findings.length} issue(s):\n${report.findings.map((f) => `  [${f.severity}] ${f.kind}: ${f.message}`).join('\n')}` });
  return report;
}

// --- Les aides ---

function captureVersionLeak(answer, add, seen) {
  for (const [header, label] of [['server', 'Server'], ['x-powered-by', 'X-Powered-By'], ['x-aspnet-version', 'X-AspNet-Version']]) {
    const value = answer.headers[header];
    // Un nom seul (« nginx ») ne dit rien ; un numéro de version, si.
    if (value && /\d+\.\d+/.test(value) && !seen.has('server version')) {
      seen.add('server version');
      add('information-leak', 'low', `the ${label} header reveals a version: ${value}`, { what: 'server version', header, value });
    }
  }
}

const ensureLeading = (path) => (path.startsWith('/') ? path : `/${path}`);
const isHtml = (answer) => /text\/html/i.test(answer.headers['content-type'] || '');
const cookieHeaders = (answer) => [].concat(answer.headers['set-cookie'] || []);

function normalizePath(path) {
  if (!path) return null;
  let clean = String(path).trim();
  if (/^https?:\/\//i.test(clean)) {
    try {
      clean = new URL(clean).pathname;
    } catch {
      return null;
    }
  }
  clean = clean.split('#')[0].split('?')[0];
  if (!clean.startsWith('/')) clean = `/${clean}`;
  return clean === '/' ? '/' : clean.replace(/\/+$/, '');
}

function readOpenApiPaths(answer) {
  try {
    const spec = JSON.parse(answer.text);
    if (!spec || typeof spec.paths !== 'object') return null;
    return Object.keys(spec.paths).map((path) => ({ path, params: (path.match(/\{(\w+)\}/g) || []).map((m) => m.slice(1, -1)) }));
  } catch {
    return null;
  }
}

function extractLinks(answer, origin) {
  if (!isHtml(answer)) return [];
  const out = new Set();
  const host = parseTarget(origin).hostHeader;
  for (const match of String(answer.text).matchAll(/(?:href|action|src)\s*=\s*["']([^"'#]+)["']/gi)) {
    const value = match[1];
    if (/^(?:mailto|tel|javascript|data):/i.test(value)) continue;
    if (/^https?:\/\//i.test(value)) {
      try {
        const url = new URL(value);
        if (url.host !== host) continue;
        out.add(url.pathname);
      } catch {
        // lien illisible, ignoré
      }
    } else if (value.startsWith('/')) out.add(value.split('?')[0]);
  }
  return [...out];
}

async function firstHtml(ask, paths) {
  for (const path of paths) {
    const got = await ask(path.replace(/\{(\w+)\}/g, '1'));
    if (got.answer && isHtml(got.answer)) return got.answer;
  }
  return null;
}

async function inParallel(items, concurrency, run) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) await run(queue.shift());
  }));
}

module.exports = { scanBlackBox, assertBlackBoxClean };
