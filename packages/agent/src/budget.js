'use strict';

function estimateTokens(value) {
  return Math.ceil((typeof value === 'string' ? value : JSON.stringify(value ?? '')).length / 4);
}
function normalizeBudget(value = {}) {
  const out = { maxMs: 3600000, maxTurns: 1000, ...value };
  for (const key of ['maxMs', 'maxTurns', 'maxTokens', 'maxCost']) {
    if (out[key] !== undefined && (!Number.isFinite(out[key]) || out[key] < 0)) throw new Error(`${key} must be a finite non-negative number.`);
  }
  if (!Number.isInteger(out.maxTurns)) throw new Error('maxTurns must be an integer.');
  return out;
}
function usageOf(request, response, pricing = {}) {
  const raw = response?.usage || {};
  const input = raw.inputTokens ?? raw.prompt_tokens;
  const output = raw.outputTokens ?? raw.completion_tokens;
  const valid = (n) => Number.isFinite(n) && n >= 0;
  /* Un compte de jetons est un entier sûr : une fraction, un nombre géant (1e308) ou non fini est mal formé et estimé.
     Sinon deux tours de 1e308 font Infinity, que l'enregistrement en JSON change en null : le total repartirait de zéro. */
  const tokens = (n) => Number.isSafeInteger(n) && n >= 0;
  /* Un compte nul impossible n'est pas un compte : une requête non vide a des jetons, une réponse qui porte un texte ou
     un appel d'outil aussi. Un service (ou un relais) qui annonce zéro dit « inconnu » ; pris tel quel, le coût resterait
     nul et le plafond en euros ou en jetons ne s'atteindrait jamais. Il est donc estimé. */
  const answered = Boolean((typeof response?.text === 'string' && response.text) || response?.toolCalls?.length);
  const inputKnown = tokens(input) && (input > 0 || estimateTokens(request) === 0);
  const outputKnown = tokens(output) && (output > 0 || !answered);
  const inputTokens = inputKnown ? input : estimateTokens(request);
  const outputTokens = outputKnown ? output : estimateTokens(response);
  for (const price of Object.values(pricing)) if (!valid(price)) throw new Error('Prices must be finite non-negative numbers.');
  const computed = (inputTokens * (pricing.inputPerMillion || 0) + outputTokens * (pricing.outputPerMillion || 0)) / 1000000;
  const cost = valid(raw.cost) && raw.cost <= Number.MAX_SAFE_INTEGER ? raw.cost : computed;
  return { inputTokens, outputTokens, estimated: !inputKnown || !outputKnown, cost: Math.min(cost, Number.MAX_SAFE_INTEGER) };
}
function budgetReason(task, budget) {
  if (task.elapsedMs >= budget.maxMs) return 'time';
  if (task.turns >= budget.maxTurns) return 'turns';
  if (budget.maxTokens !== undefined && task.usage.inputTokens + task.usage.outputTokens >= budget.maxTokens) return 'tokens';
  if (budget.maxCost !== undefined && task.usage.cost >= budget.maxCost) return 'cost';
  return null;
}
module.exports = { estimateTokens, normalizeBudget, usageOf, budgetReason };
