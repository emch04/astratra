'use strict';

const { AssertionError } = require('node:assert');
const { createRandom, seedFromEnv } = require('./random');
const { strongestDifference } = require('./timing');

/**
 * Le temps de réponse mesuré par le réseau : le test t de Welch de `measureTiming`, appliqué à de vraies requêtes.
 * Deux familles d'entrées (par exemple la connexion d'un compte qui existe, et celle d'un compte qui n'existe pas)
 * sont envoyées une à une, en alternance au hasard, après un échauffement ; si leurs durées diffèrent (|t| au-delà
 * de 5), la réponse trahit ce qu'elle devait cacher. Le réseau ajoute du bruit : gardez une seule connexion ouverte
 * (un agent keep-alive), mesurez au plus près du serveur, et comptez sur plusieurs tentatives.
 *
 * C'est un indice statistique, pas une preuve : ne rien voir ne démontre pas qu'il n'y a rien.
 * À n'employer que contre vos propres systèmes, ou avec une autorisation écrite.
 */
async function measureNetworkTiming(send, { classes, samples = 200, warmup = 10, seed = 1 } = {}) {
  if (typeof send !== 'function' || !Array.isArray(classes) || classes.length !== 2) throw new TypeError('measureNetworkTiming needs an async send function and two input classes.');
  const random = createRandom(seedFromEnv(seed));
  const make = classes.map((c) => (typeof c === 'function' ? c : () => c));
  for (let i = 0; i < warmup; i++) await send(make[i % 2](random), i % 2);
  const times = [[], []];
  for (let i = 0; i < samples; i++) {
    const which = random.chance(0.5) ? 1 : 0;
    const input = make[which](random);
    const started = process.hrtime.bigint();
    await send(input, which);
    times[which].push(Number(process.hrtime.bigint() - started) / 1e6);
  }
  const worst = strongestDifference(times);
  const medianA = median(times[0]);
  const medianB = median(times[1]);
  return { t: worst.t, absT: worst.absT, percentile: worst.percentile, meanAMs: worst.meanA, meanBMs: worst.meanB, medianAMs: medianA, medianBMs: medianB, differenceMs: Math.abs(medianA - medianB), countA: times[0].length, countB: times[1].length };
}

/**
 * Plusieurs tentatives : la fuite doit se voir à chacune (une machine chargée produit des différences d'un instant).
 * `minDifferenceMs` écarte un écart sûr mais trop petit pour servir à travers le réseau visé (0 par défaut : toute
 * différence sûre compte).
 */
async function checkNetworkTiming(send, { threshold = 5, attempts = 3, minDifferenceMs = 0, ...options } = {}) {
  const runs = [];
  for (let i = 0; i < attempts; i++) {
    const run = await measureNetworkTiming(send, { ...options, seed: `${options.seed ?? 1}:${i}` });
    runs.push(run);
    if (run.absT <= threshold || run.differenceMs < minDifferenceMs) return { constant: true, threshold, runs };
  }
  return { constant: false, threshold, runs };
}

async function assertNetworkConstantTime(send, options = {}) {
  const report = await checkNetworkTiming(send, options);
  if (!report.constant) {
    const lines = report.runs.map((r, i) => `  attempt ${i + 1}: |t| = ${r.absT.toFixed(1)} (medians ${r.medianAMs.toFixed(3)} ms vs ${r.medianBMs.toFixed(3)} ms)`);
    throw new AssertionError({ message: `${options.name ? `${options.name}: ` : ''}the response time depends on the input (|t| > ${report.threshold} at every attempt):\n${lines.join('\n')}` });
  }
  return report;
}

function median(values) {
  if (!values.length) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

module.exports = { measureNetworkTiming, checkNetworkTiming, assertNetworkConstantTime };
