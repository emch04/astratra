/**
 * Le compte exact des jetons qu'un service annonce, ramené à une seule forme : `{ inputTokens, outputTokens }`.
 * Module interne : les adaptateurs le partagent. Formats lus (documentation de chaque service, décembre 2026) :
 *
 *   - OpenAI Chat Completions (et llama.cpp, Ollama, vLLM…) : `usage.prompt_tokens`, `usage.completion_tokens`
 *     (en flux, seulement avec `stream_options.include_usage`, dans le dernier morceau, souvent sans `choices`) ;
 *   - OpenAI Responses : `usage.input_tokens`, `usage.output_tokens` (en flux, dans l'événement final) ;
 *   - Anthropic Messages : entrée = `input_tokens` + `cache_creation_input_tokens` + `cache_read_input_tokens`,
 *     sortie = `output_tokens` (en flux : `message_start` puis les valeurs cumulées de `message_delta`) ;
 *   - Gemini : entrée = `promptTokenCount` (cache compris) + `toolUsePromptTokenCount`, sortie =
 *     `candidatesTokenCount` + `thoughtsTokenCount` (la réflexion est facturée en sortie) ; un compte nul est omis
 *     par le service ; en flux, chaque morceau porte le total cumulé.
 *
 * Un compte n'est pris que s'il est un entier sûr, positif ou nul, et la somme aussi : un nombre négatif, un texte,
 * une fraction, un nombre géant (au-delà de 2^53) ou une somme qui déborde rendent l'usage absent (`null`), jamais
 * un compte inventé. L'appelant retombe alors sur son estimation.
 */

const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : null);
/** Une partie facultative : absente (ou null) vaut zéro ; présente, elle doit être un compte. */
const part = (value) => (value === undefined || value === null ? 0 : count(value));
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function sum(...parts) {
  if (parts.some((value) => value === null)) return null;
  const total = parts.reduce((a, b) => a + b, 0);
  return Number.isSafeInteger(total) ? total : null;
}
function tokens(inputTokens, outputTokens) {
  return inputTokens === null || outputTokens === null ? null : { inputTokens, outputTokens };
}

/** Format OpenAI Chat Completions (llama.cpp, Ollama, vLLM… compris). */
function openAIUsage(usage) {
  if (!isObject(usage)) return null;
  return tokens(count(usage.prompt_tokens), count(usage.completion_tokens));
}

/** OpenAI Responses. */
function responsesUsage(usage) {
  if (!isObject(usage)) return null;
  return tokens(count(usage.input_tokens), count(usage.output_tokens));
}

/** Anthropic Messages : l'entrée totale compte le cache écrit et lu. */
function anthropicUsage(usage) {
  if (!isObject(usage)) return null;
  const input = count(usage.input_tokens);
  return tokens(input === null ? null : sum(input, part(usage.cache_creation_input_tokens), part(usage.cache_read_input_tokens)), count(usage.output_tokens));
}

/** Anthropic en flux : l'usage de `message_start`, puis les valeurs non nulles de chaque `message_delta` (cumulées). */
function mergeAnthropicUsage(known, delta) {
  if (!isObject(delta)) return known;
  const merged = { ...(isObject(known) ? known : {}) };
  for (const [field, value] of Object.entries(delta)) if (value !== null && value !== undefined) merged[field] = value;
  return merged;
}

/** Gemini : la réflexion compte en sortie, les invites d'outils en entrée ; un compte nul est omis par le service. */
function geminiUsage(metadata) {
  if (!isObject(metadata)) return null;
  const prompt = count(metadata.promptTokenCount);
  return tokens(
    prompt === null ? null : sum(prompt, part(metadata.toolUsePromptTokenCount)),
    sum(part(metadata.candidatesTokenCount), part(metadata.thoughtsTokenCount))
  );
}

/** `{ usage }` à joindre à une réponse quand l'appelant l'a demandé et que le service l'a donné, sinon rien. */
const withUsage = (wanted, usage) => (wanted && usage ? { usage } : {});

module.exports = { openAIUsage, responsesUsage, anthropicUsage, mergeAnthropicUsage, geminiUsage, withUsage };
