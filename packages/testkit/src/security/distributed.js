'use strict';

const { AssertionError } = require('node:assert');

/**
 * Les courses distribuées : la même opération lancée au même instant sur plusieurs adresses (plusieurs exemplaires
 * d'un même service derrière une réserve partagée). Une réserve mal protégée laisse deux exemplaires accorder la même
 * place : le double paiement, la dernière place vendue deux fois, le code à usage unique accepté sur deux nœuds. Un
 * verrou interne au processus ne suffit plus ; il faut une garantie partagée (une transaction, un verrou distribué).
 *
 * Toutes les requêtes attendent un même signal avant de partir, pour se chevaucher le plus possible ; `spreadMs` dit
 * l'écart d'instant entre le premier départ et le dernier (une mesure, pas une promesse : la boucle locale ne lance
 * rien de vraiment simultané).
 *
 * À n'employer que contre vos propres systèmes, ou avec une autorisation écrite.
 */
async function distributedRace({ targets, run, perTarget = 1, isSuccess = defaultSuccess } = {}) {
  if (!Array.isArray(targets) || targets.length === 0) throw new TypeError('distributedRace needs at least one target.');
  if (typeof run !== 'function') throw new TypeError('distributedRace: run must be a function.');
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const starts = [];
  const plan = [];
  for (const target of targets) for (let i = 0; i < perTarget; i++) plan.push({ target, index: i });
  const tasks = plan.map(({ target, index }) =>
    (async () => {
      await gate;
      const startedAt = Number(process.hrtime.bigint());
      starts.push(startedAt);
      try {
        return { target, index, ok: true, value: await run(target, index), startedAt };
      } catch (error) {
        return { target, index, ok: false, error, startedAt };
      }
    })(),
  );
  release();
  const outcomes = await Promise.all(tasks);
  const spreadMs = starts.length ? (Math.max(...starts) - Math.min(...starts)) / 1e6 : 0;
  const succeeded = outcomes.filter(isSuccess);
  const failed = outcomes.filter((o) => !o.ok);
  const byTarget = targets.map((target) => {
    const own = outcomes.filter((o) => o.target === target);
    const errors = {};
    for (const o of own.filter((x) => !x.ok)) {
      const code = (o.error && (o.error.code || o.error.name)) || 'ERROR';
      errors[code] = (errors[code] || 0) + 1;
    }
    return { target, attempts: own.length, succeeded: own.filter(isSuccess).length, errors };
  });
  return { targets: byTarget, total: outcomes.length, outcomes, succeeded, failed, spreadMs };
}

/** Au plus `max` issues réussies sur TOUTE la flotte (par défaut une seule). */
async function assertDistributedAtMost({ max = 1, name, ...options } = {}) {
  const report = await distributedRace(options);
  if (report.succeeded.length > max) {
    const perTarget = report.targets.filter((t) => t.succeeded > 0).map((t) => `${t.target} (${t.succeeded})`);
    throw new AssertionError({ message: `${name ? `${name}: ` : ''}${report.succeeded.length} concurrent attempts succeeded across ${report.targets.length} targets, at most ${max} allowed — the shared reservation is not protected across instances. Winners: ${perTarget.join(', ')}.` });
  }
  return { ...report, successes: report.succeeded };
}

function defaultSuccess(outcome) {
  if (!outcome.ok) return false;
  const status = outcome.value && typeof outcome.value === 'object' ? outcome.value.status ?? outcome.value.statusCode : undefined;
  return typeof status === 'number' ? status < 400 : outcome.value !== false;
}

module.exports = { distributedRace, assertDistributedAtMost };
