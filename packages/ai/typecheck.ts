import {
  createProviderRouter,
  createToolRegistry,
  runAgentLoop,
  LocalLlmError,
  createLlamaCppConfig,
  createLlamaCppProvider,
  normalizeLlamaCppUrl
} from '@astratra/ai';
import type { LlamaCppChatResult, LlamaCppHealthState, LlamaCppProvider } from '@astratra/ai';

const router = createProviderRouter({
  cooldownMs: 100,
  cooldownJitterMs: 0,
  degradedMs: 1000,
  maxFailures: 2,
  redisKeyPrefix: 'astratra:test',
  intentRouting: {
    chat: { preferred: ['fast'] }
  },
  providers: [{
    id: 'local',
    models: [{
      id: 'fast',
      rpm: 60,
      rpd: 1000,
      tpd: 100000,
      complexity: ['chat', 'agent']
    }],
    call: async (prompt, ctx, model) => `${model.id}:${prompt}:${Boolean(ctx)}`
  }]
});

router.ask('hello', { complexity: 'chat', intent: 'chat', estimatedTokens: 5 }, { requestId: 'req-1' });
const stats = router.getStats();
router.stop();

const registry = createToolRegistry();
const tool = registry.register({
  name: 'lookup',
  description: 'Lookup a record',
  type: 'read',
  roles: ['owner'],
  params: { id: 'string' },
  handler: async (params, ctx) => ({ params, ctx })
});

registry.getToolsForRole('owner');
registry.getToolByName(tool.name);
registry.formatToolsForPrompt('owner');

runAgentLoop({
  prompt: 'answer',
  ctx: { requestId: 'req-1' },
  history: [{ role: 'system', content: 'Be brief' }],
  registry,
  router: {
    ask: async () => 'final answer'
  },
  userRole: 'owner',
  maxSteps: 2
});
void stats;

import {
  createDeterministicFallback,
  createMemoryActionStore,
  createPendingActions
} from './src';
import type { DeterministicFallback, PendingAction, PendingActions } from './src';

const actionStore = createMemoryActionStore();

const airlock: PendingActions = createPendingActions({
  store: actionStore,
  tools: {
    send_email: async (payload, { approvedBy }) => void [payload.to, approvedBy]
  },
  onPending: async (action: PendingAction) => void action.description,
  now: () => new Date(),
  logger: { info: () => {}, warn: () => {}, error: () => {} }
});

interface Question { question: string; grades?: number[]; intent?: string }

const fallback: DeterministicFallback<Question> = createDeterministicFallback<Question>({
  responders: {
    average: async ({ grades }) => (grades && grades.length ? { text: String(grades.length) } : null)
  },
  classify: (input) => (input.question.includes('moyenne') ? 'average' : null),
  markDegraded: (answer) => ({ ...answer, degraded: true })
});

async function exercisePending(): Promise<void> {
  const { action } = await airlock.propose({
    action: 'send_email',
    payload: { to: 'x@y.cd' },
    proposedBy: 'agent',
    dedupeKey: 'k'
  });
  const outcome = await airlock.approve(action.id, { approvedBy: 'director', amend: { to: 'z@y.cd' } });
  await airlock.reject(action.id, { rejectedBy: 'director', note: 'non' }).catch(() => null);
  const waiting: PendingAction[] = await airlock.pending();

  const fallen = await fallback.answer({ question: 'sa moyenne ?', grades: [10] });
  const wrapped = await fallback.withFallback(async () => ({ text: 'model' }), { question: 'x' });

  void [outcome.executed, waiting, fallen.handled, wrapped.degraded, airlock.tools, fallback.intents];
}

void exercisePending;

import { createFormatInstructions, createResponseCleaner, DEFAULT_SURFACES } from './src';
import type { CleanerVocabulary, FormatInstructions, ResponseCleaner } from './src';

const vocabulary: CleanerVocabulary = {
  payloadKeys: ['response'],
  titleKeys: ['title'],
  lineLabels: ['introduction', /key[ _]features/],
  closingPhrases: [/Anything else\?/]
};
const cleaner: ResponseCleaner = createResponseCleaner({ shared: vocabulary, languages: { en: {} }, fallbackLanguage: 'en' });
const cleaned: string = cleaner.clean('{"response": "ok"}', { language: 'en' });
const prose: string = cleaner.jsonToProse({ title: 'x' });

const format: FormatInstructions = createFormatInstructions({
  languages: { en: { paragraphs: 'Write in paragraphs.', table: 'At most {columns} columns.' } },
  surfaces: DEFAULT_SURFACES,
  defaultSurface: 'phone'
});
const rules: string = format.build('mobile', 'en');
void [cleaned, prose, rules, format.normalizeSurface(null)];

import {
  buildPassagesContext,
  createAskLimit,
  createBreakerPool,
  createLanguageDetector,
  createOpenAICompatibleProvider,
  createReversibleMasker,
  createSourceLedger,
  findContradiction,
  isProviderOutage,
  markForeignPassages,
  passageSource,
  plainText,
  rerankResults,
  tidyMarkdown,
  usedSources,
  verifyQuotations,
  withOutboundMasking
} from '@astratra/ai';
import type { BreakerLike, BreakerPool, ReversibleMasker } from '@astratra/ai';

const fakeBreaker = (): BreakerLike => ({ call: async (fn) => fn(), status: () => ({ state: 'closed' }) });
const pool: BreakerPool = createBreakerPool({ create: () => fakeBreaker() });
const masker: ReversibleMasker = createReversibleMasker({
  names: ['Kevin'],
  patterns: [{ type: 'EMAIL', pattern: /@/g }],
  detect: async () => [{ text: 'Grace', type: 'person', score: 0.9 }],
  minScore: 0.6
});
const guardedRouter = createProviderRouter({
  breakers: (id: string) => { void id; return fakeBreaker(); },
  providers: [createOpenAICompatibleProvider({
    id: 'groq', url: 'https://api.test', getKey: () => 'k', models: [{ id: 'm' }],
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }), external: true
  })]
});
guardedRouter.ask('hello', {}, { masker });
const circuit: string | null = guardedRouter.getStats()['groq:m']?.circuit ?? null;
guardedRouter.stop();

async function exerciseNew(): Promise<void> {
  const search = withOutboundMasking(masker, async (query: string) => ({ query }));
  await search('Kevin');
  const context: string[] = buildPassagesContext({ passages: [{ title: 'T', text: 'x', lang: 'fr' }], lang: 'en', texts: { foreign: 'Translate {languages}.' } });
  const marked = markForeignPassages([], { lang: 'en' });
  const ledger = createSourceLedger<{ url?: string; title?: string }>();
  ledger.keep([{ url: 'https://a.test' }], 'data');
  const kept = usedSources('answer', ledger.sources(), ledger.evidence(), { commonWords: ['because'] });
  const verdict = await findContradiction('answer', ['source'], { compare: async () => null });
  const reranked = await rerankResults('q', { results: [{ title: 'a' }], sources: [{ url: 'u' }] }, { score: async () => [1] });
  const verified: string = await verifyQuotations('« x » (Loi 1)', { findReferences: () => [], resolve: async () => null });
  const detector = createLanguageDetector({ words: { fr: ['le'], en: ['the'] }, identify: async () => ({ language: 'fr', confidence: 1 }) });
  const language: string = await detector.reply('le', 'en');
  const limit = createAskLimit({ max: 5, windowMs: 60_000, code: 'CHAT_RATE_LIMITED' });
  const verdictLimit = limit.take('u1');
  await runAgentLoop({ prompt: 'x', registry, router: { ask: async () => 'final' }, userRole: 'owner', masker, reportToolErrors: true, toolTimeoutMs: 1000, maxMs: 60_000, finalInstruction: 'Answer now.' });
  void [context, marked.languages, kept, verdict, reranked.results, verified, language, verdictLimit.remaining, circuit,
    pool.stateOf('x'), isProviderOutage(null), passageSource({ text: 'x' }).excerpt, plainText('x'), tidyMarkdown('x', { removeEmoji: true })];
}
void exerciseNew;

/* Le routage d'une demande, les adaptateurs, les outils natifs et le flux (1.5). */
import {
  createGeminiProvider,
  createToolCaller,
  openEventStream,
  runToolLoop,
  searchSerper,
  stepParams,
  toolSpecs,
  validateNativeTools,
  wholeSentences
} from '@astratra/ai';

const routed = createProviderRouter({
  providers: [
    createGeminiProvider({ getKey: (ctx) => String(ctx.key ?? ''), lane: (ctx) => (ctx.purpose === 'news' ? 'news' : null), fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }), detailed: true }),
    createOpenAICompatibleProvider({ id: 'groq', url: (ctx) => (ctx.key ? 'https://api.test' : null), getKey: () => 'k', fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }), detailed: true, toRequest: (request) => request })
  ],
  cooldownOn: (error) => error?.statusCode === 503,
  whenAllCooling: 'try',
  now: () => 0
});
routed.route({ system: 's', messages: [] }, {
  candidates: [{ provider: 'groq', model: 'm', vision: true }],
  select: (model) => model.vision === true,
  accepts: (value) => Boolean(value),
  partial: (value) => Boolean(value?.cut)
}, { purpose: 'news' }).then(({ key, partial }) => `${key}${partial}`);
routed.reset();

const nativeTools = validateNativeTools([{
  name: 'read_bible',
  description: 'Lit un passage.',
  parameters: { type: 'object', properties: {} },
  kind: 'read',
  summary: (args) => ({ reference: String(args.reference ?? '') }),
  run: async () => ({ data: 'lu' })
}], { requireSummary: true });
const callTool = createToolCaller({ tools: nativeTools, emit: (type, data) => `${type}${JSON.stringify(data)}`, onCall: ({ ms }) => ms });
runToolLoop({ system: 's', messages: [], tools: toolSpecs(nativeTools), turn: async () => ({ text: 'ok', toolCalls: [] }), callTool, finalInstruction: 'Réponds.' })
  .then(({ text, turns }) => `${text}${turns}`);
const params: Record<string, string | number> = stepParams(nativeTools[0], { reference: 'Jean 3:16' });
const sentence: string = wholeSentences('Une phrase. Coup');
searchSerper({ query: 'q', sites: ['example.com'], gl: 'fr', period: 'day' }, { key: 'k', fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }) }).then((results) => results.map((result) => result.url));
declare const serverResponse: Parameters<typeof openEventStream>[0];
openEventStream(serverResponse).send('answer', { text: `${params.reference}${sentence}` });


const llamaCpp: LlamaCppProvider = createLlamaCppProvider({
  baseUrl: 'http://10.0.0.5:8080/v1',
  apiKey: 'cle',
  model: 'qwen3-4b',
  timeoutMs: 60_000
});
const llamaCppConfig = createLlamaCppConfig({ baseUrl: normalizeLlamaCppUrl('http://localhost:8080') });

async function exerciseLlamaCpp(): Promise<void> {
  const state: LlamaCppHealthState = await llamaCpp.waitUntilReady({ timeoutMs: 90_000 });
  const models = await llamaCpp.listModels();
  const answer: LlamaCppChatResult = await llamaCpp.chat([{ role: 'user', content: 'Bonjour' }], { temperature: 0.2 });
  let streamed = '';
  for await (const piece of llamaCpp.chatStream([{ role: 'user', content: 'Bonjour' }])) streamed += piece;
  const openai: { baseURL: string } = llamaCpp.toOpenAICompatible();
  try {
    await llamaCpp.health();
  } catch (error) {
    if (error instanceof LocalLlmError) void error.code;
  }
  void [state, models, answer, streamed, openai, llamaCppConfig.baseUrl];
}
void exerciseLlamaCpp;

import {
  createConfiguredRouter, estimateRequestComplexity, estimateRequestTokens,
  createMemoryRoutingStore, createRedisRoutingStore, createPostgresRoutingStore,
  readAiConfigFromEnv, readEnvironmentKeys, createLocalModelsClient,
  createServiceLanguageDetector, createTranscriptionService, createSpeechService,
  pcmToWav, readPcmWav, speakableText, doubtfulTranscription,
  toolRiskOf, waitsForToolConfirmation, createTokenFileReader, serviceRequest,
  AiServiceError, LOCAL_VECTOR_MODEL, LOCAL_VECTOR_DIMENSIONS
} from '@astratra/ai';
import type { RoutingPgPool, RoutingRedisClient, ConfiguredRouteResult, LocalVectors, SpeechResult, TranscriptionResult } from '@astratra/ai';

const configured = createConfiguredRouter({
  providers: [{ id: 'local', format: 'openai', url: 'http://127.0.0.1:8080/v1/chat/completions', local: true, models: [{ id: 'm', vision: true, rpm: 20, extra: { include_reasoning: false } }] }],
  usages: { quick: [{ provider: 'local', model: 'm' }] },
  store: createMemoryRoutingStore(), quotaMargin: { rpm: 0.75 },
  intentRouting: { report: { preferred: ['local:m'] } }
});
const environmentConfig = readAiConfigFromEnv({ prefix: 'ARIA_', env: { ARIA_PROVIDERS: '[]' } });
const modelServices = createLocalModelsClient({ baseUrl: 'http://127.0.0.1:5007', tokenFile: '/path/to/token', vectorModel: LOCAL_VECTOR_MODEL, vectorDimensions: LOCAL_VECTOR_DIMENSIONS, onError: (error, route) => `${error.code}:${route}` });
async function exerciseConfiguredServices(): Promise<void> {
  const routed: ConfiguredRouteResult = await configured.route('hi', { usage: 'quick', waitedOn: true, estimatedTokens: 20, accepts: (answer) => Boolean(answer.text) });
  const response = await configured.ask({ messages: [{ role: 'user', text: 'hi' }] });
  const counts = await configured.getStats(); await configured.reset(); configured.stop();
  const vectors: LocalVectors | null = await modelServices.vecteurs(['one']);
  await modelServices.reclasser('query', ['passage']);
  await modelServices.rerank('query', ['passage']);
  await modelServices.embed(['passage']);
  await modelServices.compare([{ premise: 'a', hypothesis: 'b' }]);
  await modelServices.entities('Ada', ['person']);
  await modelServices.nli([{ premisse: 'premise', hypothese: 'hypothesis' }]);
  await modelServices.comparer([{ premisse: 'premise', hypothese: 'hypothesis' }]);
  await modelServices.entites('Ada', ['person']);
  const transcription: TranscriptionResult = await createTranscriptionService({ ...environmentConfig.voice, local: modelServices }).transcribe({ audio: Buffer.alloc(6400), format: 'pcm16', allowRemote: false });
  const speech: SpeechResult = await createSpeechService(environmentConfig.voice).synthesize({ text: 'hello', language: 'en' });
  const warnings: string[] = environmentConfig.warnings;
  const chosen = createSpeechService({
    speechOrder: ['piper', 'gemini'], piper: { baseUrl: 'http://127.0.0.1:5005' },
    gemini: { keys: ['k'], models: ['your-tts-model'], voice: 'your-voice' },
    onWarning: (message, warning) => console.warn(message, warning.service, warning.missing)
  });
  const heardInOrder = createTranscriptionService({ transcriptionOrder: ['local', 'groq'], groq: { keys: ['k'], models: ['your-whisper-model'] } });
  const pcm = readPcmWav(pcmToWav(Buffer.alloc(6400))).pcm;
  const detector = createServiceLanguageDetector({ ...environmentConfig.language, words: { fr: ['merci'], en: ['thanks'] } });
  const language = await detector.reply('thanks', 'fr');
  const token: string | null = await createTokenFileReader({ tokenFile: '/token' })();
  const bytes: Buffer = await serviceRequest('http://127.0.0.1:5005/tts', { body: {}, read: 'bytes' });
  void [routed, response, counts, vectors?.modele, vectors?.dimensions, transcription, speech, pcm, language, token, bytes];
}
declare const configuredRedis: RoutingRedisClient;
declare const configuredPg: RoutingPgPool;
createRedisRoutingStore({ client: configuredRedis, prefix: 'app:' });
createPostgresRoutingStore({ pool: configuredPg }).initialize();
validateNativeTools(nativeTools, { requireRisk: true });
createToolCaller({ tools: nativeTools, confirmationPolicy: { threshold: 'MEDIUM' }, exposure: { untrusted: false }, readsUntrusted: (tool, found) => tool.name === 'read_page' || Boolean(found?.sources?.length) });
void [exerciseConfiguredServices, estimateRequestComplexity('hi'), estimateRequestTokens({ messages: [] }), readEnvironmentKeys({}, 'ARIA_KEY'), speakableText('hello'), doubtfulTranscription('hello'), toolRiskOf({ risk: 'LOW' }), waitsForToolConfirmation({ kind: 'confirm', risk: 'LOW' }), AiServiceError];

import { createInferenceQueue, readRetryAfter } from '@astratra/ai';
createInferenceQueue({ maxConcurrent: 2, maxQueue: 4 }).run(async () => 'ok').then((answer: string) => answer);
readRetryAfter({ headers: { get: () => '2' } });

import { createGuards, recommendedGuards, frameUntrusted } from '@astratra/ai/guards';
import type { GuardEvent, Guards } from '@astratra/ai/guards';
import { createFakeModels, createMockGuards } from '@astratra/ai/guards/testing';

const guardModels = createFakeModels({ names: ['Ada Lovelace'], down: ['nli'] });
const guards: Guards = recommendedGuards({ models: guardModels, readOnly: false, onEvent: (event: GuardEvent) => console.log(event.guard, event.decision) });
const custom: Guards = createGuards({ models: guardModels, policy: { failure: { action: 'failClosed', read: 'failOpen' }, onLeak: 'redact' }, injection: { actionThreshold: 0.3 } });
async function guarded(): Promise<void> {
  const run = guards.newRun({ mode: 'action' });
  const masked = await guards.input('Bonjour Ada Lovelace', run);
  if (masked.text) console.log(masked.text.length, masked.masked);
  const tool = await custom.toolResult({ rows: [] }, run, { tool: 'web_search', external: true });
  console.log(tool.content, tool.suspected, run.requiresConfirmation);
  const reply = await guards.output('Réponse', run, { sources: ['source'] });
  console.log(reply.groundingScore, reply.unsupported[0]?.claim, reply.leaks.length, reply.moderation?.categories);
  const allowed = await guards.beforeAction({ name: 'send_email' }, run, { humanConfirmed: false });
  console.log(allowed.needsConfirmation, frameUntrusted('x', { source: 'mail' }));
  const mock = createMockGuards({ rules: { names: ['Ada'] } });
  console.log(mock.events.length, mock.recorder.decisions('input'));
}
void guarded;

/* Recherche Google intégrée de Gemini : option de requête et sources typées. */
import { askGeminiModel, readGeminiGrounding } from '@astratra/ai';
import type { DetailedAnswer, GeminiGrounding, GroundingSource } from '@astratra/ai';
async function grounded(): Promise<void> {
  const answer = await askGeminiModel('gemini-x', { messages: [{ role: 'user', text: 'q' }], googleSearch: { functions: 'auto' } }, { key: 'k', fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
  const sources: GroundingSource[] = answer.grounding?.sources ?? [];
  const read: GeminiGrounding = readGeminiGrounding({});
  const detailed: DetailedAnswer = { text: 'x', toolCalls: [], cut: false, grounding: { ...read, functionsDropped: false } };
  console.log(sources.length, read.searched, detailed.grounding?.functionsDropped);
}
void grounded;

/* 1.12.0 : signatures de pensée de Gemini 3. */
import { askChatModel as askChat, createOpenAICompatibleProvider as openaiProvider } from './src';
async function signatures() {
  const answer = await askChat({ url: 'https://gateway.test/v1/chat/completions', key: 'k', model: 'auto', thoughtSignatures: true },
    { messages: [{ role: 'user', text: 'x' }] }, { fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
  const signature: string | undefined = answer.toolCalls?.[0]?.signature;
  void [signature, openaiProvider({ id: 'gateway', url: 'https://gateway.test', getKey: () => 'k', fetch: globalThis.fetch as never, thoughtSignatures: true })];
}
void signatures;

/* 2.1.0 : Anthropic Messages et OpenAI Responses (sans état), sortie structurée, bornes de lecture. */
import { askAnthropicModel, createAnthropicProvider, askResponsesModel, createResponsesProvider, toAnthropicMessages, toResponsesInput } from './src';
import type { FormatRequest, AnthropicToolCall, ResponseLimits } from './src';
async function formats() {
  const fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });
  const request: FormatRequest = {
    system: 's', messages: [{ role: 'user', text: 'x', images: [{ mimeType: 'image/png', data: 'AAAA' }] }],
    tools: [{ name: 'lire', parameters: { type: 'object' }, strict: true }],
    responseFormat: { name: 'fiche', schema: { type: 'object' }, strict: true }
  };
  const limits: ResponseLimits = { maxResponseBytes: 1024, maxEventBytes: 256 };
  const anthropic = await askAnthropicModel({ model: 'm', key: 'k', version: '2026-10-21' }, request, { fetch, ...limits });
  const thinking: AnthropicToolCall['thinkingBlocks'] = anthropic.toolCalls?.[0]?.thinkingBlocks;
  const responses = await askResponsesModel({ url: 'http://127.0.0.1:1234/v1/responses', model: 'm', store: null }, request, { fetch, onText: (shown) => void shown });
  void [thinking, responses.cut, toAnthropicMessages('s', request.messages).system, toResponsesInput(request.messages).length,
    createAnthropicProvider({ fetch, models: [{ id: 'm' }], getKey: () => 'k', headers: { 'anthropic-beta': 'x' } }),
    createResponsesProvider({ id: 'local', url: 'http://127.0.0.1:11434/v1/responses', fetch, external: false, toRequest: () => request })];
}
void formats;

/* 2.1.0 : service sans clé, réglages laissés au service, délai de première réponse, refus, secours après texte,
   blancs de fin, garde-fous en flux. */
import { createOpenAICompatibleProvider as chatProvider, askChatModel as chatAsk, createProviderRouter as routerOf, visibleSoFar as visible } from './src';
import type { DetailedAnswer as Detailed } from './src';
import { createStreamingLeakFilter, createGuards as guardsOf } from './src/guards';
import type { StreamingLeakFilter } from './src/guards';
async function serie2(fetch: FetchLikeForTypes) {
  const local = chatProvider({ id: 'local', url: 'http://127.0.0.1:8080/v1/chat/completions', fetch, temperature: null, maxTokens: null, firstByteTimeoutMs: 30_000 });
  const optional = chatProvider({ id: 'opt', url: 'http://127.0.0.1:8080/v1/chat/completions', getKey: () => '', optionalKey: true, fetch });
  const answer = await chatAsk({ url: 'u', model: 'm' }, { messages: [], temperature: null, maxTokens: null }, { fetch, firstByteTimeoutMs: 1000, keepTrailingSpace: true });
  const refused: true | undefined = answer.refused;
  const router = routerOf({ providers: [local, optional], fallbackAfterText: false });
  const detailed: Detailed = { text: 'x', toolCalls: [], cut: false, refused: true };
  const filter: StreamingLeakFilter = createStreamingLeakFilter({ onText: (chunk) => void chunk, replacement: '[secret retiré]', types: ['apiKey'] });
  filter.push('Bonjour ');
  const done: { text: string; removed: number } = filter.end();
  void [refused, router, detailed, done, visible('x ', { keepTrailingSpace: true }), guardsOf];
}
type FetchLikeForTypes = Parameters<typeof chatAsk>[2]['fetch'];
void serie2;
import { askChatModel as askChatModelUsage, createOpenAICompatibleProvider as openAIWithUsage, type TokenUsage } from './src';
const withStreamUsage = openAIWithUsage({ id: 'local', url: 'http://127.0.0.1:8080/v1/chat/completions', fetch: globalThis.fetch as never, detailed: true, streamUsage: true });
void withStreamUsage;
void askChatModelUsage({ url: 'u', model: 'm', streamUsage: true }, { messages: [] }, { fetch: globalThis.fetch as never, usage: true }).then((answer) => { const usage: TokenUsage | undefined = answer.usage; void usage?.inputTokens; });
const detailedUsage = (answer: DetailedAnswer): number => (answer.usage ? answer.usage.inputTokens + answer.usage.outputTokens : 0);
void detailedUsage;
