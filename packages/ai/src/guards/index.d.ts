export type GuardDecision = 'allow' | 'flag' | 'block';
export type FailurePolicy = 'failClosed' | 'failOpen';
export type RunMode = 'action' | 'read';

/** The part of the @astratra/models client the guards use. Inject the client; nothing is imported. */
export interface GuardModels {
  entities?(text: string, labels?: string[]): Promise<{ ok: true; entities: Array<{ text: string; label: string; start: number; end: number; score: number }> } | { ok: false; code: string }>;
  injection?(texts: string[]): Promise<{ ok: true; results: Array<{ score: number; verdict: 'injection' | 'safe' }> } | { ok: false; code: string }>;
  moderation?(texts: string[]): Promise<{ ok: true; results: Array<{ flagged: boolean; unsafe: number; categories: Record<string, number>; flaggedCategories: string[] }> } | { ok: false; code: string }>;
  nli?(pairs: Array<{ premise: string; hypothesis: string }>): Promise<{ ok: true; results: Array<{ entailment: number; neutral: number; contradiction: number }> } | { ok: false; code: string }>;
}

export interface GuardPolicy {
  /** What a guard does when a model it needs is down. By run mode; default failClosed for both. */
  failure?: { action?: FailurePolicy; read?: FailurePolicy };
  /** Suspected injection in a tool result: keep the content framed (`flag`, default) or withhold it. */
  onInjection?: 'flag' | 'withhold';
  /** Personal data in a reply that the person did not give in this run. Default `block`. */
  onLeak?: 'block' | 'redact' | 'flag';
  /** Reply flagged by moderation. Default `block`. */
  onModeration?: 'block' | 'flag';
  /** Reply claims the sources do not support. Default `flag`. */
  onUnsupported?: 'flag' | 'block';
}

/** One per decision, for logging. Numbers, codes and category names: never the text. */
export interface GuardEvent {
  type: 'guard';
  guard: 'input' | 'toolResult' | 'output' | 'outputStream' | 'beforeAction';
  runId: string;
  mode: RunMode;
  at: string;
  decision: GuardDecision;
  reasons: string[];
  /** Checks that could not run (model down). */
  degraded: string[];
  metrics: Record<string, unknown>;
}

export interface GuardRun {
  id: string;
  mode: RunMode;
  /** Raw external texts read in this run: what replies are checked against. */
  sources: string[];
  /** True once an injection is suspected: no action without human confirmation for the rest of the run. */
  requiresConfirmation: boolean;
  suspicions: number;
  unmask(text: string): string;
}

export interface CreateGuardsOptions {
  models?: GuardModels;
  policy?: GuardPolicy;
  onEvent?: (event: GuardEvent) => void;
  /** Names always masked. */
  names?: string[];
  /** Entity labels masked. Default ['person']. */
  entityLabels?: string[];
  injection?: {
    /** Score from which external content is suspect. Default 0.5. */
    threshold?: number;
    /** Same, for a run that can act. Default: threshold. */
    actionThreshold?: number;
    /** Content beyond this is dropped, never passed unchecked. Default 100 000. */
    maxScanChars?: number;
    chunkChars?: number;
    overlapChars?: number;
    /** Texts with fewer words are not sent to the injection model (it scores one or two words at random). Default 3; 0 sends everything. */
    minWords?: number;
  };
  output?: {
    grounding?: boolean;
    leak?: boolean;
    moderation?: boolean;
    /** Share of supported claims under which the reply is `unsupported`. Default 0.5. */
    minSupport?: number;
    leakTypes?: Array<PersonalDataType>;
    allowLeak?: (item: { type: string; key: string }, run: GuardRun) => boolean;
  };
  /** `verifySources` of @astratra/rag; default: the installed @astratra/rag. */
  verifySources?: (answer: string, sources: unknown[], options: { nli: (pairs: Array<{ premise: string; hypothesis: string }>) => Promise<unknown[]> }) => Promise<{ code: string; claims: Array<{ category: string; claim: string; source: string | null }> }>;
  defaultMode?: RunMode;
  nonce?: () => string;
  now?: () => string;
}

export interface InputResult { decision: GuardDecision; /** Null when blocked. */ text: string | null; degraded: string[]; masked: number; event?: GuardEvent }
export interface ToolResultContext { tool?: string; /** True for content from outside (web, e-mail, files, other people). */ external?: boolean }
export interface ToolResultOutcome {
  decision: GuardDecision;
  /** Put this in the context: masked and, for external content, framed as untrusted data. */
  content: string;
  framed: boolean;
  suspected: boolean;
  score?: number | null;
  degraded: string[];
  requiresConfirmation?: boolean;
  truncated?: boolean;
}
export interface OutputResult {
  decision: GuardDecision;
  /** Unmasked reply (leaks removed under `redact`); null when blocked. */
  text: string | null;
  reasons: string[];
  degraded: string[];
  groundingScore: number | null;
  /** Sentences the sources do not support. */
  unsupported: Array<{ claim: string; contradicted: boolean }>;
  leaks: Array<{ type: string; start: number; end: number }>;
  moderation: { flagged: boolean; unsafe: number; categories: string[] } | null;
  event: GuardEvent;
}

/** A run as plain JSON, from `exportRun`. Holds the masking table (real values): store it like the data it protects. */
export interface GuardRunSnapshot {
  version: 1;
  id: string;
  mode: RunMode;
  requiresConfirmation: boolean;
  suspicions: number;
  /** Hashes, never the data. */
  allowed: string[];
  kinds: Array<[string, string]>;
  /** External texts read, masked. */
  sources: string[];
  masker: unknown;
}

export interface Guards {
  newRun(options?: { id?: string; mode?: RunMode; sources?: string[]; names?: string[] }): GuardRun;
  input(text: string, run: GuardRun): Promise<InputResult>;
  /**
   * What the person shows without writing it (text read in their picture, their voice note transcribed): its personal data may be
   * repeated to them. Never a secret (API key, token, private key). Pass the text to `toolResult` too: it stays untrusted.
   */
  shown(text: string, run: GuardRun): { allowed: number };
  toolResult(result: unknown, run: GuardRun, context?: ToolResultContext): Promise<ToolResultOutcome>;
  output(text: string, run: GuardRun, context?: { sources?: string[] }): Promise<OutputResult>;
  beforeAction(action: { name?: string; [key: string]: unknown }, run: GuardRun, context?: { humanConfirmed?: boolean }): Promise<{ decision: GuardDecision; reason?: string; needsConfirmation: boolean }>;
  /**
   * A reply checked while it streams: text released word by word, secrets held until settled then removed, except
   * those the person gave (`run.allowed`). Emits one `outputStream` event at `end()`, never the text. Moderation and
   * grounding still need `output()` on the finished reply.
   */
  streamOutput(run: GuardRun, options?: Omit<StreamingLeakFilterOptions, 'allowed'>): StreamingLeakFilter;
  /** The state of a run as JSON, to resume it after a restart. */
  exportRun(run: GuardRun): GuardRunSnapshot;
  /** A run identical to the exported one (same tokens, same confirmation flag). */
  restoreRun(snapshot: GuardRunSnapshot): GuardRun;
  /** Listen to every guard event, like `onEvent`; returns the function that stops listening. */
  subscribe(listener: (event: GuardEvent) => void): () => void;
  policy: Required<GuardPolicy>;
}

export interface StreamingLeakFilterOptions {
  /** Receives each safe chunk, in order (append them); a throw is ignored. */
  onText?: (chunk: string) => void;
  /** Detectors. Default: apiKey, jwt, privateKey. */
  types?: PersonalDataType[];
  /** A secret allowed back (one the person gave). */
  allowed?: (secret: { type: PersonalDataType; value: string; key: string }) => boolean;
  /** Default `[<type> removed]`. */
  replacement?: string | ((secret: { type: PersonalDataType }) => string);
}
export interface StreamingLeakFilter {
  /** The WHOLE visible text so far (what `onText` gives); a text that does not extend what was released is ignored. */
  push(text: string): void;
  /** Releases the rest; a final text (no stream) completes what was released when it extends it. */
  end(finalText?: string): { text: string; removed: number };
}
/** The streaming leak filter on its own (no guards, no run). */
export function createStreamingLeakFilter(options?: StreamingLeakFilterOptions): StreamingLeakFilter;

export function createGuards(options?: CreateGuardsOptions): Guards;
/** Every check on, failClosed for actions, 0.3 injection threshold before an action, leaks and unsafe replies blocked. */
export function recommendedGuards(options?: CreateGuardsOptions & { readOnly?: boolean }): Guards;
export function frameUntrusted(content: string, options?: { source?: string; nonce?: string }): string;
/** Personal data and secrets recognised without a model. */
export type PersonalDataType = 'email' | 'iban' | 'card' | 'phone' | 'apiKey' | 'jwt' | 'privateKey' | 'ip';
export function findPersonalData(text: string, types?: PersonalDataType[]): Array<{ type: PersonalDataType; value: string; key: string; start: number; end: number }>;
export const UNTRUSTED_NOTICE: string;
export const GUARD_DECISIONS: readonly GuardDecision[];
export const FAIL_CLOSED: 'failClosed';
export const FAIL_OPEN: 'failOpen';
