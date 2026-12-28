export type Awaitable<T> = T | Promise<T>;

export interface ProviderModel {
  id: string;
  rpm?: number;
  rpd?: number;
  tpd?: number;
  complexity?: string[];
  [key: string]: unknown;
}

export interface Provider {
  id: string;
  models: ProviderModel[];
  /** False for a model running on this machine: the router does not mask for it. */
  external?: boolean;
  /** Faux (sans clé, éteint) : le routeur le saute sans rien lui demander ni compter d'échec. */
  available?(ctx: Record<string, unknown>): Awaitable<boolean>;
  /** Une voie : une clé à elle pour cet usage, qui se repose seule ("fournisseur:modèle@voie"). */
  lane?(ctx: Record<string, unknown>): string | null | undefined;
  call(prompt: any, ctx: Record<string, unknown>, model: ProviderModel): Awaitable<unknown>;
  [key: string]: unknown;
}

/** Un candidat de `request.candidates` : un modèle d'un fournisseur, avec ses champs (extra, vision…). */
export interface RouteCandidate {
  provider: string;
  model: string;
  [field: string]: unknown;
}

export interface ProviderRequest {
  complexity?: string;
  estimatedTokens?: number;
  intent?: string;
  maxTokens?: number;
  /** L'ordre de CETTE demande, à travers les fournisseurs. */
  candidates?: RouteCandidate[];
  /** Ne garde que les modèles aptes à cette demande (une photo : ceux qui voient). */
  select?: (model: ProviderModel, provider: Provider) => boolean;
  /** Faux : la réponse est refusée, le modèle suivant est demandé (ce n'est pas une panne du modèle). */
  accepts?: (value: any) => boolean;
  /** Vrai : réponse coupée, gardée en dernier recours seulement. */
  partial?: (value: any) => boolean;
  /** Pour cette demande : false, pas de modèle suivant après un texte parti par `onText` (voir ProviderRouterConfig). */
  fallbackAfterText?: boolean;
  [key: string]: unknown;
}

export interface ProviderRouterConfig {
  providers?: Provider[];
  cooldownMs?: number;
  cooldownJitterMs?: number;
  maxFailures?: number;
  degradedMs?: number;
  intentRouting?: Record<string, { preferred?: string[] }>;
  redisKeyPrefix?: string;
  redisUrl?: string;
  /** One circuit per provider: a factory (providerId) => breaker, or a pool. */
  breakers?: ((providerId: string) => BreakerLike) | BreakerPool;
  /** Ce qui met un modèle au repos (cooldownMs). Défaut : un 429. */
  cooldownOn?: (error: any) => boolean;
  /** 'try' : quand tous les candidats se reposent, on les essaie quand même. Défaut 'skip'. */
  whenAllCooling?: 'skip' | 'try';
  /**
   * false : dès qu'un texte non vide est parti par `onText`, plus de modèle suivant (deux réponses se mêleraient) ;
   * l'échec remonte en `AI_FAILED_AFTER_TEXT` (`afterText: true`, `errors`), une réponse coupée est rendue telle
   * quelle. Défaut true (comme avant).
   */
  fallbackAfterText?: boolean;
  /** L'horloge des repos et des quotas. Défaut Date.now. */
  now?: () => number;
}

export interface RouteResult<T = unknown> {
  value: T;
  provider: string;
  model: string;
  /** "fournisseur:modèle", suivi de "@voie" quand le fournisseur en a une pour cet appel. */
  key: string;
  /** La réponse coupée gardée en dernier recours. */
  partial: boolean;
}

/**
 * Levée par ask/route (AppError 503) : `code` vaut 'AI_NO_PROVIDER' (aucun
 * fournisseur disponible), 'AI_NO_MATCH' (aucun ne convient à la demande) ou
 * 'AI_UNAVAILABLE' (tous essayés, aucun n'a répondu ; `errors` les porte).
 * Une demande abandonnée (ctx.signal) lève la raison de l'appelant.
 */
export type RouterErrorCode = 'AI_NO_PROVIDER' | 'AI_NO_MATCH' | 'AI_UNAVAILABLE';

export interface ProviderStats {
  provider: string;
  rpm_now: number;
  rpm_limit: number | null;
  rpd_used: number;
  rpd_limit: number | null;
  tpd_used: number;
  tpd_limit: number | null;
  cooldown: boolean;
  degraded: boolean;
  failures: number;
  /** The provider's circuit state, or null without breakers. */
  circuit: string | null;
}

export interface ProviderRouter {
  ask(prompt: any, request?: ProviderRequest, ctx?: Record<string, unknown>): Promise<unknown>;
  /** Comme ask, et dit qui a répondu. */
  route(prompt: any, request?: ProviderRequest, ctx?: Record<string, unknown>): Promise<RouteResult>;
  /** Les entrées sont indexées par "providerId:modelId" (et "@voie"). */
  getStats(): Record<string, ProviderStats>;
  /** Oublie repos, dégradations, échecs et usage. */
  reset(): void;
  stop(): void;
  breakers: BreakerPool | null;
}

export function createProviderRouter(config?: ProviderRouterConfig): ProviderRouter;

export interface ToolDefinition<TParams = Record<string, unknown>, TResult = unknown> {
  name: string;
  description: string;
  type: string;
  roles: string[];
  /** Reaches outside (web search, third-party API): its parameters are masked. */
  external?: boolean;
  /** Niveau de risque déclaré ; absent, le registre utilise UNKNOWN. */
  risk?: DeclaredToolRisk;
  params?: Record<string, unknown>;
  handler(params: TParams, ctx: Record<string, unknown>): Awaitable<TResult>;
}

export type ToolRisk = 'LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';
export type DeclaredToolRisk = Exclude<ToolRisk, 'UNKNOWN'>;
export const TOOL_RISKS: Readonly<Record<ToolRisk, number>>;

export interface RegisteredTool<TParams = Record<string, unknown>, TResult = unknown> extends Omit<ToolDefinition<TParams, TResult>, 'risk'> {
  params: Record<string, unknown>;
  risk: ToolRisk;
}

export interface ToolRegistry {
  register<TParams = Record<string, unknown>, TResult = unknown>(tool: ToolDefinition<TParams, TResult>): ToolDefinition<TParams, TResult>;
  getToolsForRole(role: string): RegisteredTool[];
  getToolByName(name: string): RegisteredTool | null;
  formatToolsForPrompt(role: string): string;
}

export function createToolRegistry(): ToolRegistry;

export interface AgentMessage {
  role?: string;
  content?: string;
}

export interface AgentRouter {
  ask(prompt: string, request?: ProviderRequest, ctx?: Record<string, unknown>): Awaitable<string | AsyncIterable<unknown> | null | undefined>;
}

export interface ToolCall {
  name: string;
  params: Record<string, unknown>;
}

export interface AgentLoopOptions {
  prompt: string;
  ctx?: Record<string, unknown>;
  history?: Array<string | AgentMessage>;
  registry: ToolRegistry;
  router: AgentRouter;
  userRole: string;
  maxSteps?: number;
  /**
   * Called with each text chunk as it arrives, when router.ask() returns a
   * stream — real token-by-token passthrough to your UI. The loop still
   * needs the fully-assembled text to detect a tool call, so it keeps
   * accumulating internally regardless of whether you pass this.
   */
  onChunk?: (chunk: string) => void;
  /**
   * Awaited before a detected tool call actually executes. Return (or
   * resolve to) false to deny — the loop tells the model the call was not
   * approved and continues, rather than crashing. Omit to auto-execute
   * every allowed tool call, unchanged from before.
   */
  confirmTool?: (toolCall: ToolCall, ctx: Record<string, unknown>) => Awaitable<boolean>;
  /**
   * Masks what leaves for the model, unmasks what comes back. Tools marked
   * `external: true` receive masked parameters.
   */
  masker?: ReversibleMasker;
  /** A throwing tool becomes { error: 'tool_failed' | 'tool_timeout' } for the model. Default false (throws). */
  reportToolErrors?: boolean;
  toolTimeoutMs?: number;
  /** Time budget for the whole loop. */
  maxMs?: number;
  /** When steps or time run out: one last turn without tools, with this instruction. */
  finalInstruction?: string;
  /** Seuils d'appels strictement identiques (défauts : 3, 5 et 8). */
  loopGuard?: { reminder?: number; firmReminder?: number; stop?: number };
  /** Mise de côté au-delà du seuil en caractères (défaut : 12 000). */
  spill?: { threshold?: number; store?: SpillStore };
  /** Politique active uniquement lorsqu'elle est fournie : always, never ou seuil de risque. */
  confirmationPolicy?: 'always' | 'never' | { threshold: ToolRisk };
  /** Analyseurs supplémentaires ; le risque le plus élevé prévaut. */
  riskAnalyzers?: Array<(toolCall: ToolCall, ctx: Record<string, unknown>, tool: RegisteredTool) => Awaitable<ToolRisk>>;
  /** Adaptateur de createPendingActions ; les actions créées attendent leur approbation. */
  pendingActions?: Pick<PendingActions, 'propose'>;
  onEvent?: (event: { type: 'tool_loop_warning' | 'tool_loop_stopped'; name: string; repetitions: number; message?: string; reason?: string } | { type: 'tool_confirmation_forced'; name: string; reason: 'external_content' }) => void;
  now?: () => number;
}

export interface SpillStore {
  set(id: string, value: string): Awaitable<void>;
  get(id: string): Awaitable<string | undefined>;
}
export function createMemorySpillStore(): SpillStore;
export const DEFAULT_LOOP_THRESHOLDS: Readonly<{ reminder: number; firmReminder: number; stop: number }>;
export const DEFAULT_SPILL_THRESHOLD: number;

export function runAgentLoop(options: AgentLoopOptions): Promise<string>;

export type ActionStatus = 'proposed' | 'approved' | 'rejected' | 'executing' | 'executed' | 'failed';

export interface PendingAction {
  id: string;
  action: string;
  payload: Record<string, unknown>;
  description: string | null;
  proposedBy: unknown;
  tenant: unknown;
  dedupeKey: string | null;
  status: ActionStatus;
  proposedAt: Date;
  approvedBy?: unknown;
  approvedAt?: Date;
  rejectedBy?: unknown;
  rejectedAt?: Date;
  executedAt?: Date;
  failedAt?: Date;
  lastError?: string;
  amendedWith?: Record<string, unknown> | null;
  reviewNote?: string | null;
  [key: string]: unknown;
}

export interface ActionStore {
  create(data: Record<string, unknown>): Awaitable<PendingAction>;
  find(id: string): Awaitable<PendingAction | null>;
  /** Atomic status transition: returns null when the record was not in `from`. */
  claim(id: string, from: ActionStatus[], patch: Record<string, unknown>): Awaitable<PendingAction | null>;
  update(id: string, patch: Record<string, unknown>): Awaitable<PendingAction | null>;
  findOpenByKey?(dedupeKey: string, statuses: ActionStatus[]): Awaitable<PendingAction | null>;
  list?(filter?: Record<string, unknown>): Awaitable<PendingAction[]>;
}

export type ActionTool = (
  payload: Record<string, unknown>,
  context: { action: PendingAction; approvedBy: unknown }
) => Awaitable<unknown>;

export interface PendingActions {
  /** The agent proposes a write. Nothing runs yet. */
  propose(input: {
    action: string;
    payload?: Record<string, unknown>;
    description?: string;
    proposedBy?: unknown;
    tenant?: unknown;
    dedupeKey?: string;
  }): Promise<{ created: boolean; action: PendingAction }>;
  /** A human says yes — the tool runs once, atomically claimed. */
  /** `tenant`: the tenant of the person deciding; an action of another tenant answers 404, like an unknown one. */
  approve(id: string, review: { approvedBy: unknown; amend?: Record<string, unknown>; tenant?: unknown }): Promise<
    | { executed: true; action: PendingAction; result: unknown }
    | { executed: false; reason: 'already-handled' | 'failed'; error?: string }
  >;
  reject(id: string, review: { rejectedBy: unknown; note?: string; tenant?: unknown }): Promise<PendingAction>;
  pending(filter?: Record<string, unknown>): Promise<PendingAction[]>;
  tools: string[];
  OPEN_STATUSES: ActionStatus[];
}

export function createPendingActions(options: {
  store: ActionStore;
  tools: Record<string, ActionTool>;
  onPending?: (action: PendingAction) => Awaitable<void>;
  now?: () => Date;
  logger?: { info?(m: string): void; warn?(m: string): void; error?(m: string): void };
}): PendingActions;

export function createMemoryActionStore(): ActionStore & {
  findOpenByKey(dedupeKey: string, statuses: ActionStatus[]): Promise<PendingAction | null>;
  list(filter?: Record<string, unknown>): Promise<PendingAction[]>;
  size(): number;
};

export interface FallbackAnswer {
  handled: boolean;
  answer?: Record<string, unknown> & { degraded?: boolean };
}

export interface DeterministicFallback<Input = Record<string, unknown>> {
  answer(input: Input): Promise<FallbackAnswer>;
  /** Try the provider; serve the deterministic answer when it throws, carrying the provider error. */
  withFallback<T>(ask: (input: Input) => Awaitable<T>, input: Input): Promise<
    | { degraded: false; answer: T }
    | { degraded: true; answer: Record<string, unknown>; providerError: unknown }
  >;
  intents: string[];
}

export function createDeterministicFallback<Input = Record<string, unknown>>(options: {
  responders: Record<string, (input: Input) => Awaitable<unknown>>;
  classify?: (input: Input) => string | null | undefined;
  markDegraded?: (answer: Record<string, unknown>) => Record<string, unknown>;
}): DeterministicFallback<Input>;

/** A literal word (escaped) or a RegExp whose source is used as-is. */
export type VocabularyEntry = string | RegExp;

export interface CleanerVocabulary {
  /** Wrapper keys whose string value IS the answer ({"response": "..."}). */
  payloadKeys?: VocabularyEntry[];
  /** Object keys rendered as a bold heading when JSON becomes prose. */
  titleKeys?: string[];
  /** Labels removed at the start of a line only ("**introduction** : ..."). */
  lineLabels?: VocabularyEntry[];
  /** Form-like labels removed anywhere they are followed by ":", "-" or "—". */
  inlineLabels?: VocabularyEntry[];
  /** Labels removed when alone on a line or leading one, bold or not, colon or not. */
  headingLabels?: VocabularyEntry[];
  reasoningLabels?: VocabularyEntry[];
  reasoningStarters?: VocabularyEntry[];
  finalMarkers?: VocabularyEntry[];
  planningStarters?: VocabularyEntry[];
  leadingFillers?: VocabularyEntry[];
  annotationMarkers?: VocabularyEntry[];
  /** Robotic closings, removed only at the very end of the reply. */
  closingPhrases?: VocabularyEntry[];
  openers?: VocabularyEntry[];
}

export interface ResponseCleaner {
  clean(text: string | null | undefined, options?: { language?: string }): string;
  jsonToProse(value: unknown, language?: string): string;
  languages: string[];
}

export function createResponseCleaner(options?: {
  shared?: CleanerVocabulary;
  languages?: Record<string, CleanerVocabulary>;
  fallbackLanguage?: string;
  maxClosingPasses?: number;
}): ResponseCleaner;

export interface FormatSurface {
  columns: number;
  narrow?: boolean;
  aliases?: string[];
}

export interface FormatLanguagePack {
  /** Mandatory: the paragraph rule reaches every surface. */
  paragraphs: string;
  heading?: string;
  intro?: string;
  table?: string;
  narrow?: string;
  wide?: string;
  rules?: string[];
  surfaceNames?: Record<string, string>;
}

export interface FormatInstructions {
  build(surface: unknown, language?: string): string;
  normalizeSurface(surface: unknown): string;
  surfaces: string[];
  languages: string[];
}

export const DEFAULT_SURFACES: Record<'phone' | 'tablet' | 'desktop', FormatSurface>;

export function createFormatInstructions(options: {
  languages: Record<string, FormatLanguagePack>;
  surfaces?: Record<string, FormatSurface>;
  defaultSurface?: string;
  fallbackLanguage?: string;
}): FormatInstructions;

/* ─────────────────── Circuits ─────────────────── */

export interface BreakerLike {
  call<T>(fn: () => Awaitable<T>): Promise<T>;
  status?(): { state?: string; [key: string]: unknown };
  reset?(): void;
}

export interface BreakerPool {
  get(key: string): BreakerLike;
  run<T>(key: string, fn: () => Awaitable<T>): Promise<T>;
  status(): Record<string, unknown>;
  stateOf(key: string): string | null;
  reset(key?: string): void;
  keys(): string[];
}

/** Refuses a factory that returns the same breaker for two keys. */
export function createBreakerPool(options: { create: (key: string) => BreakerLike }): BreakerPool;
/** Timeouts, network errors, 408 and 5xx are outages; 429 and other 4xx are not. */
export function isProviderOutage(error: unknown): boolean;
export function isCircuitOpen(error: unknown): boolean;

/* ─────────────────── Outbound masking ─────────────────── */

export interface DetectedEntity {
  text: string;
  type: string;
  score: number;
}

export interface ReversibleMasker {
  mask(text: string, options?: { names?: string[] }): string;
  /** Runs the detector first (keep it local), learns, then masks. */
  maskAsync(text: string, options?: { names?: string[] }): Promise<string>;
  maskDeep<T>(value: T): T;
  unmask(text: string): string;
  unmaskDeep<T>(value: T): T;
  unmaskStream(chunks: AsyncIterable<unknown>): AsyncGenerator<string>;
  detectNames(text: string): Promise<string[]>;
  size(): number;
  /** The table as JSON (it holds the real values: store it like the data it protects). */
  snapshot(): unknown;
  /** Put a table from `snapshot()` back, replacing what was known. */
  restore(snapshot: unknown): void;
}

export function createReversibleMasker(options?: {
  names?: string[];
  patterns?: Array<{ type: string; pattern: RegExp }>;
  detect?: (text: string) => Awaitable<DetectedEntity[] | null | undefined>;
  detectTypes?: string[];
  minScore?: number;
  detectMaxChars?: number;
  minLength?: number;
  token?: (type: string, sequence: number) => string;
  typeOf?: (value: string) => string;
  keep?: (value: string) => boolean;
}): ReversibleMasker;

export function withOutboundMasking<Rest extends unknown[], R>(
  masker: ReversibleMasker,
  call: (input: any, ...rest: Rest) => Awaitable<R>
): (input: unknown, ...rest: Rest) => Promise<R>;

export function headWithoutCuttingWords(text: string, max: number): string;

/* ─────────────────── Passages in another language ─────────────────── */

export interface Passage {
  title?: string;
  text: string;
  lang?: string;
  kind?: string;
  ref?: unknown;
  url?: string;
}

export interface PassageTexts {
  header?: string;
  footer?: string;
  /** Required when a passage can be foreign. `{languages}` becomes the tags found. */
  foreign?: string;
  empty?: string;
}

export function primaryLanguage(tag: unknown): string | null;
export function isForeignLanguage(passageLanguage: unknown, readerLanguage: unknown): boolean;
export function markForeignPassages(passages: Passage[], options: { lang: string; tag?: (language: string) => string }): { blocks: string[]; languages: string[] };
/** `passages: null` means the search failed: nothing is said. */
export function buildPassagesContext(options: { passages: Passage[] | null | undefined; lang: string; texts?: PassageTexts; tag?: (language: string) => string }): string[];
export function passageSource(passage: Passage, options?: { excerptMax?: number }): Omit<Passage, 'text'> & { excerpt: string };

/* ─────────────────── Sources ─────────────────── */

export interface SourceLedger<S = Record<string, unknown>> {
  keep(found: S[], data?: unknown): void;
  sources(): S[];
  evidence(): string[];
  size(): number;
}

export function createSourceLedger<S = Record<string, unknown>>(options?: { keyOf?: (source: S) => string }): SourceLedger<S>;

export function usedSources<S extends { url?: string; title?: string }, Place = unknown>(
  answer: string,
  sources: S[],
  evidence?: string[],
  options?: {
    references?: (text: string) => Place[];
    sameReference?: (a: Place, b: Place) => boolean;
    ownReference?: (source: S) => Place | null | undefined;
    commonWords?: Iterable<string>;
    minWordLength?: number;
    sharedMin?: number;
    shortEvidence?: number;
  }
): S[];

export interface NliScores { entailment: number; neutral?: number; contradiction: number }

export function findContradiction(
  answer: string,
  sources: Array<string | { content?: string; snippet?: string; url?: string; source?: string }>,
  options: {
    compare: (pairs: Array<{ premise: string; hypothesis: string }>) => Awaitable<NliScores[] | null>;
    timeoutMs?: number;
    minWords?: number;
    sharedMin?: number;
    maxPairs?: number;
    contradictionMin?: number;
    entailmentMax?: number;
    commonWords?: Iterable<string>;
  }
): Promise<{ contradicts: boolean; sentence: string | null; source: string | null } | null>;

export function factualSentences(answer: string, minWords: number): string[];

export function rerankResults<R, S, F extends { results: R[]; sources?: S[] }>(
  query: string,
  found: F,
  options: {
    score: (query: string, passages: string[]) => Awaitable<number[] | null>;
    passageOf?: (result: R) => string;
    sourceMatches?: (source: S, result: R) => boolean;
  }
): Promise<F>;

/* ─────────────────── Answer text ─────────────────── */

export function plainText(text: unknown): string;
/** `remove` : des expressions globales retirées après les marques (ce que l'app ne montre jamais). */
export function tidyMarkdown(text: unknown, options?: { removeEmoji?: boolean; remove?: RegExp[] }): string;
/** Un texte coupé ramené à sa dernière phrase entière. */
export function wholeSentences(text: unknown, options?: { marks?: string[] }): string;
export function isFaithfulQuotation(quoted: string, source: string): boolean;
export function verifyQuotations<Refs = unknown>(text: string, options: {
  findReferences: (text: string) => Awaitable<Array<{ start: number; end: number; refs: Refs }>>;
  resolve: (refs: Refs) => Awaitable<string | null | undefined>;
}): Promise<string>;

/* ─────────────────── Reply language ─────────────────── */

export interface LanguageDetector {
  byWords(text: string): string | null;
  reply(text: string, appLanguage: string): Promise<string>;
  languages: string[];
}

export function createLanguageDetector(options: {
  words: Record<string, string[]>;
  identify?: (text: string) => Awaitable<{ language: string; confidence: number }>;
  fallback?: string;
  confidenceMin?: number;
  shortConfidenceMin?: number;
  shortWords?: number;
  lead?: number;
  maxChars?: number;
}): LanguageDetector;

/* ─────────────────── Ask limit ─────────────────── */

export interface AskLimitVerdict { allowed: boolean; remaining: number; retryInMs: number }

export interface AskLimit {
  /** Throws a 429 AppError with `code` and `retryInMs` past the limit. */
  take(subject: string | number, now?: number): AskLimitVerdict;
  peek(subject: string | number, now?: number): AskLimitVerdict;
  reset(subject?: string | number): void;
  size(): number;
  sweep(now: number): void;
}

export function createAskLimit(options: { max: number; windowMs: number; code?: string; sweepEvery?: number }): AskLimit;

/* ─────────────────── OpenAI-compatible endpoints ─────────────────── */

export interface ChatMessage {
  role: 'user' | 'assistant' | 'tool' | 'system';
  text?: string;
  content?: string;
  images?: Array<{ mimeType: string; data: string }>;
  toolCalls?: Array<{ id: string; name: string; args: unknown; signature?: string; thinkingBlocks?: Array<Record<string, unknown>> }>;
  toolCallId?: string;
  result?: unknown;
}

export interface ChatToolCall {
  id: string;
  name: string;
  args: Record<string, unknown> | null;
  /** The model sent arguments that are not a JSON object. */
  invalid?: true;
  /** Pourquoi : 'not_json' (illisible) ou 'not_object'. */
  invalidReason?: 'not_json' | 'not_object';
  /** L'erreur de lecture, pour 'not_json'. */
  invalidDetail?: string;
  /** La signature de pensée de Gemini 3 : gardez l'appel tel quel dans l'historique, elle repart avec lui (sinon Gemini répond 400). */
  signature?: string;
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<any> }>;

export function askChatModel(
  /** `thoughtSignatures` : renvoyer les signatures de pensée de Gemini 3 (par défaut : seulement vers *.googleapis.com ; true pour une passerelle qui les relaie). */
  /** Sans `key` (ou vide), aucun en-tête Authorization. */
  target: { url: string; key?: string | null; model: string; extra?: Record<string, unknown>; thoughtSignatures?: boolean; streamUsage?: boolean },
  /** `temperature` (défaut 0.4) et `maxTokens` (défaut 1200) à null : rien n'est envoyé, le service décide. */
  request: { system?: string; messages: ChatMessage[]; tools?: Array<Record<string, unknown>>; toolChoice?: 'none'; maxTokens?: number | null; temperature?: number | null },
  io: CallTimings & { fetch: FetchLike; onText?: (shown: string) => void; keepTrailingSpace?: boolean; usage?: boolean }
): Promise<{ status: number; text?: string | null; toolCalls?: ChatToolCall[]; cut?: boolean; refused?: true; retryAfterMs?: number; usage?: TokenUsage }>;

/** Les délais d'un appel, sur tous les formats. */
export interface CallTimings {
  signal?: AbortSignal;
  /** Délai total, lecture du corps comprise. */
  timeoutMs?: number;
  /** Le service doit avoir commencé à répondre (en flux, un premier octet du corps ; sinon, ses en-têtes) : `AI_FIRST_BYTE_TIMEOUT`, statut 504. */
  firstByteTimeoutMs?: number;
}

/* ─────────────────── Réponse en flux ─────────────────── */

/**
 * `onText` (sur `io`, ou sur le contexte de `route()` : `{ onText }`) demande la réponse en flux et reçoit
 * le texte montrable ENTIER à chaque avancée : sans réflexion (think), sans balise coupée, et vide quand le
 * modèle écrit un appel d'outil dans son texte. Au modèle suivant du routeur, il repart de zéro. La valeur
 * rendue est la même que sans flux. Jamais passé à un fournisseur masqué (le texte serait masqué).
 */
export function visibleSoFar(raw: string, options?: { keepTrailingSpace?: boolean }): string;
/** Les événements `data:` d'un corps text/event-stream, un objet JSON chacun. */
export function readServerEvents(response: { body?: unknown; text?: () => Promise<string> }, onEvent: (event: any) => void, options?: { onFirstByte?: () => void }): Promise<void>;
/** Un onText qui ne prévient que quand le texte montré change, et ne lève jamais. */
export function textReporter(onText?: (shown: string) => void, options?: { keepTrailingSpace?: boolean }): ((raw: string) => void) | null;

export function readToolArguments(raw: unknown): { args: Record<string, unknown> | null; invalid: boolean; reason?: 'not_json' | 'not_object'; detail?: string };

/** Les appels d'outil écrits dans un texte (<function=…>, <tool_call>{…}</tool_call>), relus. */
export function readWrittenToolCalls(text: string): Array<{ id: string; name: string; args: Record<string, unknown> }>;
/** Le raisonnement entre balises think retiré, même ouvert sans fin ou fermé sans ouverture. */
export function withoutThinking(content: unknown, options?: { keepTrailingSpace?: boolean }): string;

/**
 * La recherche Google intégrée de Gemini (outil `google_search`). Ignorée par
 * les fournisseurs au format OpenAI.
 *  - 'combine' : la recherche part avec les fonctions de l'application ;
 *  - 'alone'   : la recherche seule pour ce tour (les fonctions ne partent pas) ;
 *  - 'auto'    : ensemble d'abord, puis la recherche seule si l'API refuse le mélange (400).
 */
export type GoogleSearchOption = boolean | { functions?: 'auto' | 'combine' | 'alone' };

/** Une page citée par la recherche : titre (une ligne, bornée) et adresse http(s). Données non fiables. */
export interface GroundingSource {
  title: string;
  url: string;
}

/** Les sources d'une réponse Gemini avec recherche Google. */
export interface GeminiGrounding {
  /** Vrai quand le modèle a vraiment cherché (requêtes ou pages). */
  searched: boolean;
  /** Les recherches faites, dédoublonnées, au plus 10. */
  queries: string[];
  /** Les pages, dédoublonnées par adresse, au plus 20. */
  sources: GroundingSource[];
  /** Les suggestions de recherche que Google demande d'afficher (HTML tel que rendu par l'API), ou null. */
  searchSuggestionsHtml: string | null;
}

export interface ChatRequest {
  system?: string;
  messages: ChatMessage[];
  tools?: Array<Record<string, unknown>>;
  /** 'none' : les outils restent déclarés, le modèle ne peut pas les appeler. */
  toolChoice?: 'none';
  maxTokens?: number;
  temperature?: number;
  /** Gemini seulement : active la recherche Google intégrée pour cette requête. */
  googleSearch?: GoogleSearchOption;
}

/** Ce qu'un fournisseur `detailed` rend au routeur. */
export interface DetailedAnswer {
  text: string | null;
  toolCalls: ChatToolCall[];
  cut: boolean;
  /**
   * Le service a refusé (format OpenAI `content_filter`, Anthropic `refusal`, Responses `refusal` ou
   * `content_filter`, Gemini SAFETY, PROHIBITED_CONTENT…). Sans texte et sans `detailed`, l'appel lève
   * `AI_REFUSED` (`refused: true`) : statut 451 pour Messages et Responses, 502 pour le format OpenAI et Gemini.
   */
  refused?: true;
  /** Présent quand la requête demandait `googleSearch` à un fournisseur Gemini. */
  grounding?: GeminiGrounding & { functionsDropped: boolean };
  /** Le compte exact des jetons annoncé par le service ; absent quand il ne le donne pas, ou le donne mal formé. */
  usage?: TokenUsage;
}

/**
 * Le compte exact des jetons d'un appel, quel que soit le format : entrée (cache compris : Anthropic `cache_*`, Gemini
 * `cachedContentTokenCount` déjà dans `promptTokenCount`, plus `toolUsePromptTokenCount`) et sortie (réflexion
 * comprise : Gemini `thoughtsTokenCount`). Des entiers sûrs, positifs ou nuls. Rendu par un fournisseur `detailed`,
 * et par les `ask…Model` avec `io.usage: true`. `usageOf` de @astratra/agent le lit.
 */
export interface TokenUsage { inputTokens: number; outputTokens: number }

export interface ChatProviderOptions {
  getKey: (ctx: Record<string, unknown>) => Awaitable<string | null | undefined>;
  /** true : une clé lue vide prend quand même le fournisseur, sans en-tête de clé (un service local). */
  optionalKey?: boolean;
  models?: ProviderModel[];
  /** `ctx.fetch` le remplace pour un appel. */
  fetch: FetchLike;
  timeoutMs?: number;
  /** Délai de première réponse ; `ctx.firstByteTimeoutMs` le remplace pour un appel. */
  firstByteTimeoutMs?: number;
  /** Pour tous les modèles (défaut 0.4) ; null : laissée au service. */
  temperature?: number | null;
  /** Pour les modèles sans la leur (défaut 1200) ; null : laissée au service (sauf Messages, où elle est obligatoire). */
  maxTokens?: number | null;
  lane?: (ctx: Record<string, unknown>) => string | null | undefined;
  /** Vrai : l'appel rend { text, toolCalls, cut, usage? } au lieu du texte seul (`usage` : le compte exact des jetons, quand le service le donne). */
  detailed?: boolean;
  toRequest?: (prompt: any, ctx: Record<string, unknown>) => ChatRequest;
}

export function createOpenAICompatibleProvider(options: Omit<ChatProviderOptions, 'getKey'> & {
  /** Absent : aucune clé, aucun en-tête Authorization (llama.cpp, Ollama). Rendant une valeur vide : le fournisseur est sauté, sauf `optionalKey`. */
  getKey?: (ctx: Record<string, unknown>) => Awaitable<string | null | undefined>;
  id: string;
  url: string | ((ctx: Record<string, unknown>) => string | null | undefined);
  external?: boolean;
  extra?: Record<string, unknown>;
  /** Renvoyer les signatures de pensée de Gemini 3 (par défaut : seulement vers *.googleapis.com ; true pour une passerelle qui les relaie). */
  thoughtSignatures?: boolean;
  /** Demander aussi le compte des jetons en flux (`stream_options: { include_usage: true }`, seulement quand la réponse est en flux). Défaut : rien n'est ajouté à la requête. */
  streamUsage?: boolean;
}): Provider;

/* ─────────────────── Gemini ─────────────────── */

export function askGeminiModel(
  model: string,
  request: ChatRequest,
  io: CallTimings & { key: string; fetch: FetchLike; endpoint?: string; noSystemInstruction?: (model: string) => boolean; extra?: Record<string, unknown>; onText?: (shown: string) => void; keepTrailingSpace?: boolean; usage?: boolean }
): Promise<{ status: number; text?: string | null; toolCalls?: ChatToolCall[]; cut?: boolean; refused?: true; retryAfterMs?: number; usage?: TokenUsage; grounding?: GeminiGrounding & { functionsDropped: boolean } }>;

/** Les sources d'une réponse generateContent (ou d'un de ses candidats), nettoyées et bornées. Ne lève jamais. */
export function readGeminiGrounding(answer: unknown): GeminiGrounding;
/** Un schéma JSON accepté par l'API Gemini native : additionalProperties, $schema et $id retirés à toute profondeur. */
export function geminiSchema<T>(schema: T): T;

export function createGeminiProvider(options: ChatProviderOptions & {
  id?: string;
  endpoint?: string;
  external?: boolean;
  extra?: Record<string, unknown>;
  /** Défaut : les modèles Gemma, qui ne prennent pas de consigne système. */
  noSystemInstruction?: (model: string) => boolean;
}): Provider;

/* ─────────────────── Anthropic Messages et OpenAI Responses ─────────────────── */

/** Une sortie structurée demandée par schéma JSON (Messages : `output_config.format` ; Responses : `text.format`). */
export interface ResponseFormatRequest {
  schema: Record<string, unknown>;
  /** Responses seulement (défaut 'response') : a-z, A-Z, 0-9, _ et -, 64 caractères au plus. */
  name?: string;
  /** Responses seulement. */
  description?: string;
  /** Responses seulement : défaut true. */
  strict?: boolean;
}

/** Une requête pour Messages ou Responses : celle du pack, plus la sortie structurée. Un outil peut porter `strict: true`. */
export interface FormatRequest extends Omit<ChatRequest, 'googleSearch'> {
  responseFormat?: ResponseFormatRequest;
}

/** Les bornes de lecture d'une réponse : au-delà, l'appel lève `AI_RESPONSE_TOO_LARGE` (statut 502, une panne). */
export interface ResponseLimits {
  /** Taille d'une réponse, corps ou flux. Défaut 16 Mio. */
  maxResponseBytes?: number;
  /** Taille d'un événement du flux (une ligne sans fin comprise). Défaut : `maxResponseBytes` (l'événement final recopie toute la sortie) ; plus bas pour couper plus tôt une ligne sans fin. */
  maxEventBytes?: number;
}

/** Un appel d'outil lu dans une réponse Messages : la réflexion qui le précède voyage avec le premier appel. */
export interface AnthropicToolCall extends ChatToolCall {
  /** Blocs `thinking` (signature comprise) ou `redacted_thinking`, à garder avec l'appel : ils repartent au tour suivant. */
  thinkingBlocks?: Array<Record<string, unknown>>;
}

/**
 * Une réponse non 2xx se résout en `{ status }`. Lèvent, avec un `statusCode` 5xx (une panne pour
 * isProviderOutage) : réponse trop grande (`AI_RESPONSE_TOO_LARGE`), illisible (`AI_RESPONSE_INVALID`), flux
 * interrompu (`AI_STREAM_INCOMPLETE`), erreur annoncée par le service (`AI_SERVICE_ERROR`, avec le statut
 * équivalent : 529 pour une surcharge Anthropic, 429 pour une limite). Lèvent avec le statut 422 (pas une panne) :
 * une fin sans texte ni appel, coupée à la limite de sortie (`AI_ANSWER_CUT`, un modèle qui a tout passé à
 * réfléchir) ou vide (`AI_EMPTY_ANSWER`) ; un texte n'est jamais rendu vide.
 */
export function askAnthropicModel(
  /** `version` : `anthropic-version`, défaut '2026-10-21', qui refuse `temperature` (elle ne part alors jamais) ; '2023-06-01' pour la garder. Sans `key`, aucune clé n'est envoyée. */
  target: { url?: string; key?: string; model: string; version?: string; extra?: Record<string, unknown>; headers?: Record<string, string> },
  request: FormatRequest,
  io: CallTimings & { fetch: FetchLike; onText?: (shown: string) => void; keepTrailingSpace?: boolean; usage?: boolean } & ResponseLimits
): Promise<{ status: number; text?: string | null; toolCalls?: AnthropicToolCall[]; cut?: boolean; refused?: true; retryAfterMs?: number; usage?: TokenUsage }>;

/** La transcription du pack au format Messages : consigne réunie, rôles alternés, résultats d'outils groupés. */
export function toAnthropicMessages(system: string | undefined, messages: ChatMessage[]): { system: string; messages: Array<Record<string, unknown>> };

export function createAnthropicProvider(options: Omit<ChatProviderOptions, 'getKey' | 'toRequest'> & ResponseLimits & {
  /** Défaut 'anthropic'. */
  id?: string;
  /** Défaut : le point d'accès d'Anthropic ; ou un serveur compatible Messages. */
  url?: string | ((ctx: Record<string, unknown>) => string | null | undefined);
  /** Absent : aucune clé n'est envoyée (un serveur local compatible). Rendant une valeur vide : le fournisseur est sauté. */
  getKey?: (ctx: Record<string, unknown>) => Awaitable<string | null | undefined>;
  /** `anthropic-version`. Défaut '2026-10-21'. */
  version?: string;
  external?: boolean;
  extra?: Record<string, unknown>;
  headers?: Record<string, string>;
  toRequest?: (prompt: any, ctx: Record<string, unknown>) => FormatRequest;
}): Provider;

/**
 * L'API Responses (OpenAI, et Open Responses : LM Studio, Ollama, vLLM) en mode sans état : toute la conversation
 * repart dans `input`, jamais de `previous_response_id`. Mêmes erreurs qu'askAnthropicModel.
 */
export function askResponsesModel(
  /** `store` : défaut false ; null ne l'envoie pas. Sans `key`, aucun en-tête Authorization. */
  target: { url: string; key?: string; model: string; store?: boolean | null; extra?: Record<string, unknown>; headers?: Record<string, string> },
  request: FormatRequest,
  io: CallTimings & { fetch: FetchLike; onText?: (shown: string) => void; keepTrailingSpace?: boolean; usage?: boolean } & ResponseLimits
): Promise<{ status: number; text?: string | null; toolCalls?: ChatToolCall[]; cut?: boolean; refused?: true; retryAfterMs?: number; usage?: TokenUsage }>;

/** La transcription du pack en éléments d'entrée Responses (messages, function_call, function_call_output). */
export function toResponsesInput(messages: ChatMessage[]): Array<Record<string, unknown>>;

export function createResponsesProvider(options: Omit<ChatProviderOptions, 'getKey' | 'toRequest'> & ResponseLimits & {
  id: string;
  /** L'adresse complète (…/v1/responses). Aucune par défaut. */
  url: string | ((ctx: Record<string, unknown>) => string | null | undefined);
  /** Absent : aucune clé n'est envoyée (un serveur local). Rendant une valeur vide : le fournisseur est sauté. */
  getKey?: (ctx: Record<string, unknown>) => Awaitable<string | null | undefined>;
  store?: boolean | null;
  external?: boolean;
  extra?: Record<string, unknown>;
  headers?: Record<string, string>;
  toRequest?: (prompt: any, ctx: Record<string, unknown>) => FormatRequest;
}): Provider;

/* ─────────────────── Outils natifs et leur boucle ─────────────────── */

export type NativeToolKind = 'read' | 'write' | 'confirm' | string;

export interface NativeToolResult {
  data?: unknown;
  sources?: Array<Record<string, unknown>>;
  card?: Record<string, unknown>;
  undo?: unknown;
  [key: string]: unknown;
}

export interface NativeTool<Ctx = Record<string, unknown>> {
  name: string;
  description: string;
  parameters: { type: 'object'; [key: string]: unknown };
  kind: NativeToolKind;
  risk?: DeclaredToolRisk;
  summary?: (args: Record<string, unknown>) => Record<string, string | number>;
  run(args: Record<string, unknown>, ctx: Ctx & { signal: AbortSignal }): Awaitable<NativeToolResult | null | undefined>;
  perform?(args: Record<string, unknown>, ctx: Ctx): Awaitable<NativeToolResult | null | undefined>;
  undo?(undo: unknown, ctx: Ctx): Awaitable<unknown>;
}

export const NATIVE_TOOL_KINDS: string[];
export function validateNativeTools<T extends NativeTool<any>>(tools: T[], options?: { kinds?: string[]; requireSummary?: boolean; requireRisk?: boolean }): T[];
export function toolSpecs(tools: NativeTool<any>[]): Array<{ name: string; description: string; parameters: Record<string, unknown> }>;
export function stepParams(tool: NativeTool<any> | null | undefined, args: unknown, options?: { max?: number }): Record<string, string | number>;

export interface NativeToolCall {
  id: string;
  name: string;
  args: Record<string, unknown> | null;
  invalid?: boolean;
  invalidReason?: 'not_json' | 'not_object';
  invalidDetail?: string;
  /** La signature de pensée de Gemini 3, rendue avec l'appel au tour suivant. */
  signature?: string;
}

export interface ToolMessage {
  role: 'tool';
  toolCallId: string;
  name: string;
  result: unknown;
}

export function createToolCaller<Ctx = Record<string, unknown>>(options: {
  tools: Map<string, NativeTool<Ctx>> | NativeTool<Ctx>[];
  context?: Ctx;
  confirmationPolicy?: 'always' | 'never' | { threshold: ToolRisk };
  exposure?: { untrusted: boolean };
  readsUntrusted?: (tool: NativeTool<Ctx>, found: NativeToolResult | null | undefined) => boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  now?: () => number;
  emit?: (type: 'step' | 'step_done', data: Record<string, unknown>) => void;
  keep?: (sources: unknown, data: unknown) => void;
  record?: (entry: { tool: NativeTool<Ctx>; args: Record<string, unknown> | null; found: NativeToolResult }) => Awaitable<void>;
  onCall?: (stats: { name: string; ms: number; ok: boolean }) => void;
  resultMax?: number;
  messages?: {
    unknownTool?: (name: string) => string;
    timeout?: () => string;
    invalidArguments?: (call: { name: string; invalidReason?: string; invalidDetail?: string }) => string;
    waiting?: string;
  };
}): (call: NativeToolCall) => Promise<ToolMessage>;

export interface ToolTurn {
  text: string | null;
  toolCalls: NativeToolCall[];
  model?: string;
}

/** Lève une AppError de code 'AI_NO_ANSWER' quand un tour ne donne ni texte ni outil. */
export function runToolLoop(options: {
  system: string;
  messages: Array<ChatMessage | ToolMessage | Record<string, unknown>>;
  tools?: Array<Record<string, unknown>>;
  /** Transmets `toolChoice` au modèle : le dernier tour l'emploie pour interdire l'appel d'outil. */
  turn: (request: { system: string; messages: any[]; tools: Array<Record<string, unknown>>; toolChoice?: 'none' }) => Awaitable<ToolTurn>;
  callTool: (call: NativeToolCall) => Promise<ToolMessage>;
  maxTurns?: number;
  maxMs?: number;
  finalInstruction?: string;
  now?: () => number;
  signal?: AbortSignal;
}): Promise<{ text: string; turns: number }>;

/* ─────────────────── Flux d'évènements (SSE) ─────────────────── */

export const EVENT_STREAM_HEADERS: Record<string, string>;
export function openEventStream(
  res: { statusCode: number; setHeader(name: string, value: string): unknown; flushHeaders(): void; write(chunk: string): unknown; end(): unknown; on(event: 'close', listener: () => void): unknown; writableEnded: boolean },
  options?: { headers?: Record<string, string> }
): { send(type: string, data: unknown): void; close(): void; signal: AbortSignal };

/* ─────────────────── Recherche web ─────────────────── */

export interface WebResult { title: string; url: string; snippet: string; date: string | null }

export type SerperPeriod = 'hour' | 'day' | 'week' | 'month' | 'year';
export const SERPER_PERIODS: Readonly<Record<SerperPeriod, string>>;

/**
 * Lève une erreur de code 'WEB_SEARCH_NO_KEY' (rien n'est demandé) ou 'WEB_SEARCH_FAILED', avec `status` quand Serper a
 * répondu. Pour plusieurs moteurs fusionnés et la lecture des pages, voir @astratra/web-search, qui réutilise celui-ci.
 */
export function searchSerper(
  search: { query: string; sites?: string[]; hl?: string; gl?: string; period?: SerperPeriod; num?: number },
  io: { key: string | null | undefined; fetch: FetchLike; accept?: (result: WebResult, url: URL) => boolean; timeoutMs?: number; endpoint?: string }
): Promise<WebResult[]>;

// Serveur llama.cpp (inférence CPU) : src/llamaCpp.js
export const DEFAULT_LLAMA_CPP_URL: string;
export function normalizeLlamaCppUrl(value: string): string;

export interface LlamaCppConfigInput {
  /** Base du serveur, avec ou sans `/v1` (défaut http://127.0.0.1:8080). */
  baseUrl?: string;
  apiKey?: string | null;
  model?: string | null;
  timeoutMs?: number;
  healthTimeoutMs?: number;
}
export interface LlamaCppConfig {
  readonly id: 'llama.cpp';
  readonly baseUrl: string;
  readonly apiKey: string | null;
  readonly model: string | null;
  readonly timeoutMs: number;
  readonly healthTimeoutMs: number;
}
export function createLlamaCppConfig(input?: LlamaCppConfigInput): LlamaCppConfig;

export type LocalLlmErrorCode = 'UNREACHABLE' | 'TIMEOUT' | 'UNAUTHORIZED' | 'LOADING' | 'HTTP_ERROR' | 'INVALID_RESPONSE';
export class LocalLlmError extends Error {
  code: LocalLlmErrorCode;
  status: number | null;
}

export interface LlamaCppChatMessage { role: 'system' | 'user' | 'assistant' | 'tool'; content: string; [key: string]: unknown }
export interface LlamaCppChatOptions { model?: string; temperature?: number; max_tokens?: number; [key: string]: unknown }
export interface LlamaCppChatResult {
  text: string;
  finishReason: string | null;
  usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null;
  model: string | null;
}
export interface LlamaCppHealthState {
  ok: boolean;
  status: 'ok' | 'loading' | 'unauthorized' | 'error' | 'unreachable' | 'timeout';
  latencyMs: number;
  httpStatus?: number;
  message?: string;
}
export interface LlamaCppProvider {
  config: LlamaCppConfig;
  health(): Promise<LlamaCppHealthState>;
  waitUntilReady(options?: { timeoutMs?: number; intervalMs?: number }): Promise<LlamaCppHealthState>;
  listModels(): Promise<Array<{ id: string; ownedBy: string | null }>>;
  chat(messages: LlamaCppChatMessage[], options?: LlamaCppChatOptions): Promise<LlamaCppChatResult>;
  chatStream(messages: LlamaCppChatMessage[], options?: LlamaCppChatOptions): AsyncGenerator<string, void, undefined>;
  toOpenAICompatible(): { baseURL: string; apiKey: string; model: string | null };
}
export function createLlamaCppProvider(options?: LlamaCppConfigInput & {
  fetch?: (url: string, init: object) => Awaitable<Response>;
  sleep?: (ms: number) => Promise<void>;
}): LlamaCppProvider;

/* Configured routing, local model services and voice. */
export type AiUsage = 'quick' | 'chat' | 'tools' | 'pilot' | 'json' | 'vision';
export interface RoutingState {
  day: string;
  rpmWindow: number[];
  rpdUsed: number;
  tpdUsed: number;
  cooldownUntil: number;
  degradedUntil: number;
  failures: number;
  disabled: boolean;
}
/** update must be atomic across all users of the store. The callback is synchronous
 * and side-effect free: a CAS adapter may call it more than once. */
export interface RoutingStateStore {
  read(key: string): Awaitable<RoutingState | null>;
  update<T>(key: string, change: (state: RoutingState | null) => { state: RoutingState | null; value?: T }): Awaitable<T | undefined>;
}
export function createMemoryRoutingStore(): RoutingStateStore;
export interface RoutingRedisClient {
  get(key: string): Promise<string | null>;
  eval(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
}
export function createRedisRoutingStore(options: { client: RoutingRedisClient; prefix?: string; ttlMs?: number; maxRetries?: number }): RoutingStateStore;
export interface RoutingPgConnection {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<{ state?: RoutingState }> }>;
  release(): void;
}
export interface RoutingPgPool {
  query(sql: string, params?: unknown[]): Promise<{ rows: Array<{ state?: RoutingState }> }>;
  connect(): Promise<RoutingPgConnection>;
}
export function createPostgresRoutingStore(options: { pool: RoutingPgPool; table?: string }): RoutingStateStore & { initialize(): Promise<void> };
export type AiKeys = string[] | string | ((ctx: Record<string, unknown>) => Awaitable<string[] | string | null | undefined>);
export interface ConfiguredProviderModel extends ProviderModel {
  vision?: boolean;
  visionOnly?: boolean;
  extra?: Record<string, unknown>;
  maxTokens?: number;
  disabled?: boolean;
  preview?: boolean;
  languages?: string[];
  noAnalytics?: boolean;
  maxInputTokens?: number;
}
export interface ConfiguredProvider {
  id: string;
  format: 'openai' | 'gemini';
  /** Full OpenAI chat URL, or Gemini models endpoint (without the model). */
  url: string;
  keys?: AiKeys;
  keysByUsage?: Record<string, AiKeys>;
  keyLane?: (ctx: Record<string, unknown>) => string | null | undefined;
  /** False by default. Local providers work without API credentials. */
  local?: boolean;
  vision?: boolean;
  extra?: Record<string, unknown>;
  models: ConfiguredProviderModel[];
  /** Share model quotas between credentials when they belong to one account. */
  sharedKeyQuotas?: boolean;
  maxConcurrent?: number;
  maxQueue?: number;
  /** Provider variable stem used by readAiConfigFromEnv. */
  envName?: string;
}
export interface ConfiguredRouterConfig {
  cooldownJitterMs?: number;
  providers?: ConfiguredProvider[];
  usages?: Partial<Record<AiUsage, RouteCandidate[]>>;
  intentRouting?: Record<string, { preferred: string[] }>;
  store?: RoutingStateStore;
  statePrefix?: string;
  fetch?: FetchLike;
  now?: () => number;
  quotaMargin?: number | { rpm?: number; rpd?: number; tpd?: number };
  tokenBuffer?: number;
  cooldownMs?: number;
  degradedMs?: number;
  maxFailures?: number;
  waitedTimeoutMs?: number;
  backgroundTimeoutMs?: number;
  whenAllCooling?: 'skip' | 'try';
  reserveVision?: boolean;
}
export interface ConfiguredRouteOptions {
  usage?: AiUsage;
  complexity?: string;
  intent?: string;
  candidates?: RouteCandidate[];
  exclude?: string[];
  language?: string;
  hasAnalytics?: boolean;
  estimatedTokens?: number;
  purpose?: string;
  waitedOn?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  context?: Record<string, unknown>;
  json?: boolean;
  fallbackWithoutTools?: boolean;
  accepts?: (answer: DetailedAnswer) => boolean;
}
export interface ConfiguredRouteResult extends RouteResult<DetailedAnswer> {
  stateKey: string;
  usage: AiUsage;
  complexity: string;
  fallback: boolean;
}
export interface ConfiguredRouter {
  route(input: ChatRequest | string, options?: ConfiguredRouteOptions, context?: Record<string, unknown>): Promise<ConfiguredRouteResult>;
  ask(input: ChatRequest | string, options?: ConfiguredRouteOptions, context?: Record<string, unknown>): Promise<DetailedAnswer>;
  getStats(): Promise<Record<string, RoutingState>>;
  /** Resets only state keys seen by this instance. */
  reset(): Promise<void>;
  stop(): void;
  store: RoutingStateStore;
}
export function createConfiguredRouter(config?: ConfiguredRouterConfig): ConfiguredRouter;
export function estimateRequestComplexity(input: ChatRequest | string): 'simple' | 'medium' | 'complex';
export function estimateRequestTokens(request: ChatRequest): number;
export function readEnvironmentKeys(env: Record<string, string | undefined>, name: string): string[];
export interface AiEnvironmentConfig extends ConfiguredRouterConfig {
  localModels: LocalModelsOptions;
  language: ServiceLanguageOptions;
  /** No model, voice or order is chosen for you: empty lists and undefined until configured. */
  voice: SpeechServiceOptions & TranscriptionServiceOptions;
  /** A key set without the model or voice its service needs; that service is skipped. */
  warnings: string[];
}
export function readAiConfigFromEnv(options?: { env?: Record<string, string | undefined>; prefix?: string }): AiEnvironmentConfig;

export class AiServiceError extends Error {
  constructor(code: string, status?: number | null);
  code: string;
  status: number | null;
  statusCode: number | null;
  /** Exhausted voice chains and AI_*_ORDER_REQUIRED: the settings to give (environment names). */
  missing?: string[];
  /** AI_*_ORDER_REQUIRED: the usable services to put in order. */
  services?: string[];
}
export type ServiceFetch = (url: string, init: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json' | 'arrayBuffer'>>;
export function createTokenFileReader(options?: {
  tokenFile?: string;
  read?: (path: string, encoding: 'utf8') => Promise<string>;
  now?: () => number;
  refreshMs?: number;
}): () => Promise<string | null>;
export interface ServiceRequestOptions {
  fetch?: ServiceFetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  body?: unknown;
  rawBody?: BodyInit;
  read?: 'json' | 'bytes';
}
export function serviceRequest(url: string | null | undefined, options?: ServiceRequestOptions & { read?: 'json' }): Promise<any>;
export function serviceRequest(url: string | null | undefined, options: ServiceRequestOptions & { read: 'bytes' }): Promise<Buffer>;
export function endpoint(base: string | null | undefined, path: string): string | null;
export const LOCAL_VECTOR_MODEL: string;
export const LOCAL_VECTOR_DIMENSIONS: number;
export function validPcmAudio(audio: unknown): boolean;
export interface LocalModelsOptions {
  baseUrl?: string;
  tokenFile?: string;
  readTokenFile?: (path: string, encoding: 'utf8') => Promise<string>;
  tokenRefreshMs?: number;
  timeoutMs?: number;
  maxFailures?: number;
  cooldownMs?: number;
  now?: () => number;
  fetch?: ServiceFetch;
  vectorModel?: string;
  vectorDimensions?: number;
  onError?: (error: AiServiceError, route: string) => void;
}
export interface LocalCallOptions { timeoutMs?: number; signal?: AbortSignal }
export interface NliPair { premisse: string; hypothese: string }
export interface NliResult { accord: number; neutre: number; contradiction: number }
export interface LocalEntity { texte: string; type: string; debut: number; fin: number; score: number }
export type LocalVectors = number[][] & { readonly modele: string; readonly dimensions: number };
export interface LocalTranscription { texte: string; langue: string; logprob: number; sansParole: number; dureeMs: number }
export interface LocalModelsClient {
  rerank(question: string, passages: string[], options?: LocalCallOptions): Promise<number[] | null>;
  compare(pairs: Array<{ premise: string; hypothesis: string }>, options?: LocalCallOptions): Promise<Array<{ entailment: number; neutral: number; contradiction: number }> | null>;
  entities(text: string, labels: string[], options?: LocalCallOptions): Promise<Array<{ text: string; type: string; start: number; end: number; score: number }> | null>;
  embed(texts: string[], options?: LocalCallOptions): Promise<LocalVectors | null>;
  reclasser(question: string, passages: string[], options?: LocalCallOptions): Promise<number[] | null>;
  nli(pairs: NliPair[], options?: LocalCallOptions): Promise<NliResult[] | null>;
  comparer(pairs: NliPair[], options?: LocalCallOptions): Promise<NliResult[] | null>;
  entites(text: string, labels: string[], options?: LocalCallOptions): Promise<LocalEntity[] | null>;
  vecteurs(texts: string[], options?: LocalCallOptions): Promise<LocalVectors | null>;
  transcrire(audio: string, options?: LocalCallOptions & { langue?: string; vocabulaire?: string }): Promise<LocalTranscription | null>;
  disponible(route: string): boolean;
  available(route: string): boolean;
}
export function createLocalModelsClient(options?: LocalModelsOptions): LocalModelsClient;
export const DEFAULT_LANGUAGE_WORDS: Readonly<Record<string, string[]>>;
export interface ServiceLanguageOptions extends Omit<Parameters<typeof createLanguageDetector>[0], 'words' | 'identify'> {
  words?: Record<string, string[]>;
  baseUrl?: string;
  fetch?: ServiceFetch;
  timeoutMs?: number;
}
export function createServiceLanguageDetector(options?: ServiceLanguageOptions): LanguageDetector;

export interface VoiceProviderOptions {
  keys?: string[] | string | (() => Awaitable<string[] | string | undefined | null>);
  /** Required: no model is chosen by the package. A service with keys but no model is skipped with a warning. */
  models?: string[];
  timeoutMs?: number;
  cooldownMs?: number;
}
/** A service with keys but a missing setting: reported once, then skipped. */
export interface VoiceWarning {
  service: 'groq' | 'cloudflare' | 'gemini';
  /** Environment names of the missing settings (IA_GROQ_WHISPER_MODELS…). */
  missing: string[];
  message: string;
}
export interface TranscriptionServiceOptions {
  /**
   * Order of the transcription services, chosen by you. Required when several
   * services are usable; a single usable service needs none. Services left out
   * are never called.
   */
  transcriptionOrder?: Array<'local' | 'groq' | 'cloudflare'>;
  onWarning?: (message: string, warning: VoiceWarning) => void;
  local?: Pick<LocalModelsClient, 'transcrire'>;
  localModels?: LocalModelsOptions;
  localTimeoutMs?: number;
  groq?: VoiceProviderOptions & { url?: string };
  cloudflare?: VoiceProviderOptions & { url?: string | ((model: string) => string) };
  fetch?: ServiceFetch;
  now?: () => number;
  maxAudioBytes?: number;
  noSpeechThreshold?: number;
  logprobThreshold?: number;
  stockPhrases?: readonly string[];
}
export interface TranscriptionInput {
  /** PCM16 little-endian, 16kHz mono by default; base64 or bytes. */
  audio: string | Uint8Array;
  format?: 'pcm16' | 'wav' | 'file';
  language?: string;
  vocabulary?: string;
  filename?: string;
  mimeType?: string;
  signal?: AbortSignal;
  allowRemote?: boolean;
}
export interface TranscriptionResult {
  text: string;
  language: string | null;
  provider: 'local' | 'groq' | 'cloudflare';
  /** The model that answered; null for the local server, which does not say. */
  model: string | null;
  /** True when the service is not first in your order. */
  fallback: boolean;
  confidence?: number;
  noSpeech?: boolean;
}
export function createTranscriptionService(options?: TranscriptionServiceOptions): { transcribe(input: TranscriptionInput): Promise<TranscriptionResult> };
export interface SpeechServiceOptions {
  /**
   * Order of the speech services, chosen by you. Required when several services
   * are usable; a single usable service needs none.
   */
  speechOrder?: Array<'gemini' | 'piper'>;
  /** Same as speechOrder (kept from 1.x). */
  order?: Array<'gemini' | 'piper'>;
  onWarning?: (message: string, warning: VoiceWarning) => void;
  piper?: {
    baseUrl?: string;
    tokenFile?: string;
    readTokenFile?: (path: string, encoding: 'utf8') => Promise<string>;
    timeoutMs?: number;
    cooldownMs?: number;
  };
  /** Gemini needs models and a voice, both yours; without them it is skipped with a warning. */
  gemini?: VoiceProviderOptions & { endpoint?: string; voice?: string };
  now?: () => number;
  fetch?: ServiceFetch;
  prepareText?: (text: string) => string;
}
export interface SpeechResult {
  audio: Buffer;
  format: 'wav';
  mimeType: 'audio/wav';
  sampleRate: number;
  channels: number;
  provider: 'piper' | 'gemini';
  model: string | null;
  fallback: boolean;
}
export function createSpeechService(options?: SpeechServiceOptions): { synthesize(input: { text: string; language?: string; signal?: AbortSignal; allowRemote?: boolean }): Promise<SpeechResult> };
export function pcmToWav(pcm: Uint8Array, options?: { sampleRate?: number; channels?: number }): Buffer;
export function readPcmWav(audio: Uint8Array): { pcm: Buffer; sampleRate: number; channels: number };
export function speakableText(text: string, maxChars?: number): string;
export function doubtfulTranscription(text: string, options?: { stockPhrases?: readonly string[] }): boolean;
export const WHISPER_STOCK_PHRASES: readonly string[];
export function toolRiskOf(tool: { risk?: string } | null | undefined): ToolRisk;
export function waitsForToolConfirmation(tool: { risk?: string; kind?: string } | null | undefined, options?: { policy?: 'always' | 'never' | { threshold: ToolRisk }; untrusted?: boolean }): boolean;

export function readRetryAfter(response: { headers?: { get(name: string): string | null } }, now?: number): number | null;
export function createInferenceQueue(options?: { maxConcurrent?: number; maxQueue?: number }): {
  run<T>(task: () => Awaitable<T>, options?: { signal?: AbortSignal }): Promise<T>;
  stats(): { active: number; waiting: number };
};

/* ─────────────────── Connecteur MCP ─────────────────── */

/** Un outil d'un serveur MCP, rendu au format des outils natifs ; son résultat est une donnée non fiable (`external`). */
export interface McpNativeTool extends NativeTool {
  external: true;
  mcp: { name: string };
}

export interface McpConnection {
  tools: McpNativeTool[];
  /** Les instructions annoncées par le serveur, ou null. */
  instructions: string | null;
  close(): Promise<void>;
}

/** Se connecte à un serveur MCP (Streamable HTTP) et rend ses outils au format des outils natifs. */
export function connectMcpServer(options: {
  url?: string;
  headers?: Record<string, string>;
  prefix?: string;
  allow?: string[];
  kinds?: Record<string, NativeToolKind | { kind?: NativeToolKind; risk?: DeclaredToolRisk }>;
  timeoutMs?: number;
  resultMax?: number;
  client?: { name: string; version: string };
  transport?: unknown;
  fetch?: typeof globalThis.fetch;
}): Promise<McpConnection>;

/** Le nom d'outil Astratra d'un outil MCP (minuscules, chiffres, « _ », 64 caractères au plus). */
export function mcpToolName(prefix: string, name: string): string;
