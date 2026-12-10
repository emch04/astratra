export * from './feedback';
import type { NativeTool, NativeToolCall, ToolMessage } from '@astratra/ai';
import type { Guards, GuardRunSnapshot } from '@astratra/ai/guards';
export type PlanState = 'todo' | 'in_progress' | 'done' | 'abandoned';
export interface PlanStep { id: string; text: string; state: PlanState }
export type TaskState = 'pending' | 'running' | 'waiting_confirmation' | 'completed' | 'failed' | 'cancelled';
export interface Usage { inputTokens: number; outputTokens: number; cost: number }
export interface TurnUsage extends Usage { turn: number; phase: string; estimated: boolean }
export interface Message { role: string; text?: string | null; toolCalls?: NativeToolCall[]; [key: string]: unknown }
export interface Task {
  id: string; question: string; state: TaskState; messages: Message[]; plan: PlanStep[];
  turns: number; elapsedMs: number; usage: Usage; usageHistory: TurnUsage[];
  steps: Array<{ key: string; call: NativeToolCall; result: ToolMessage }>;
  pending: { step: number; calls: NativeToolCall[]; results: Array<ToolMessage | null>; preparations?: Array<ToolMessage | null> } | null;
  verificationRetries: number; verified: boolean; createdAt: number; updatedAt: number;
  userId?: string; tenantId?: string; feedbackDigest?: string;
  /** Question as the model saw it (names and personal data masked); set when guards are on. */
  maskedQuestion?: string;
  /** State of the guards, kept so a resumed task behaves the same. Holds the masking table: store it like the data it protects. */
  guards?: { version: 1; inputDone: boolean; run?: GuardRunSnapshot };
  /** Last reply check when it was not a plain allow: decision, reason codes, numbers (no text). */
  guard?: { decision: 'allow' | 'flag' | 'block'; reasons: string[]; degraded: string[]; groundingScore: number | null; unsupportedClaims: number };
  confirmation?: { key: string; call: NativeToolCall; prepared?: unknown; guard?: { requiresConfirmation?: boolean; reason?: string } }; text?: string; error?: string; stopReason?: string;
}
export interface TaskStore {
  create(task: Task): Promise<Task>; get(id: string): Promise<Task | null>;
  acquire(id: string, owner: string, leaseMs: number): Promise<boolean>;
  renew(id: string, owner: string, leaseMs: number): Promise<boolean>;
  save(task: Task, owner: string): Promise<Task>; release(id: string, owner: string): Promise<void>;
}
export interface Budget { maxMs?: number; maxTurns?: number; maxTokens?: number; maxCost?: number }
export interface TurnRequest {
  system: string; messages: Message[]; tools: Array<Record<string, unknown>>; signal: AbortSignal; phase: string;
  /** The task's current plan (execution phase): data written by the model, never part of `system`. */
  plan?: Array<{ id: string; text: string; state: string }>;
  /**
   * Avec des gardes : rend les vrais mots d'un texte du modèle (masqué). Pour montrer une réponse pendant qu'elle
   * s'écrit (`onText` de @astratra/ai) ; la réponse finale, elle, passe toujours par la garde de sortie.
   */
  unmask?: (text: string) => string;
}
export interface TurnResponse { text?: string; toolCalls?: NativeToolCall[]; usage?: { inputTokens?: number; outputTokens?: number; prompt_tokens?: number; completion_tokens?: number; cost?: number } }
export interface Verification { complete: boolean; feedback?: string }
export interface SummaryInput { messages: Message[]; plan: PlanStep[]; signal: AbortSignal }
export interface ContextSummaryOptions { maxChars?: number; maxTokens?: number; keepLast?: number }
export interface AgentOptions {
  turn(request: TurnRequest): Promise<TurnResponse> | TurnResponse;
  /**
   * Guards from `createGuards` / `recommendedGuards` (`@astratra/ai/guards`), or `false` to run without.
   * Required in production (`NODE_ENV=production`); elsewhere a missing choice sends one `warning` event.
   */
  guards?: Guards | false;
  /**
   * Default true: the model gets the internal `update_plan` tool and the task keeps its plan.
   * false: no `update_plan` (a small model can get lost in it); the name is then free for an application tool.
   */
  plan?: boolean;
  /**
   * Default true (with guards): the question and the earlier messages are masked (names, personal data) before any
   * model or tool sees them; a tool unmasks with `context.unmask`. false: they go as written. The other guards stay
   * (tool results framed, actions held after an injection, reply checked); personal data the person gave may come
   * back in the reply, any other is still a leak.
   */
  maskInput?: boolean;
  /** Tools marked `external: true` return outside content (web, e-mail, files): scanned for injection and framed as data. */
  tools?: Array<NativeTool<any> & { external?: boolean }>; system?: string; context?: Record<string, unknown>; store?: TaskStore;
  budget?: Budget; pricing?: { inputPerMillion?: number; outputPerMillion?: number };
  verify?(input: { task: Task; text: string; signal: AbortSignal }): Promise<boolean | Verification> | boolean | Verification;
  verificationInstruction?: string; maxVerificationRetries?: number;
  contextSummary?: ContextSummaryOptions; summarize?(input: SummaryInput): Promise<string> | string;
  summaryInstruction?: string; finalInstruction?: string; finalMs?: number; toolTimeoutMs?: number;
  feedback?: { feedbackDigest(input: { userId: string; tenantId?: string }): Promise<string> | string } | ((input: { userId?: string; tenantId?: string; task: Task; signal: AbortSignal }) => Promise<string> | string);
  leaseMs?: number; now?(): number; onEvent?(event: { type: string; taskId: string; [key: string]: unknown }): void | Promise<void>;
}
export interface TaskInput { id?: string; question: string; messages?: Message[]; userId?: string; tenantId?: string }
export interface ExecutionOptions { signal?: AbortSignal; confirmation?: { key: string; approved: boolean } }
export interface Agent { store: TaskStore; create(input: TaskInput): Promise<Task>; resume(id: string, options?: ExecutionOptions): Promise<Task>; run(input: TaskInput, options?: ExecutionOptions): Promise<Task> }
export function createAgent(options: AgentOptions): Agent;
export const TASK_STATES: readonly TaskState[];
export const PLAN_STATES: readonly PlanState[];
export function validateTask(task: Task): Task;
export function validatePlan(steps: PlanStep[]): PlanStep[];
export function createPlanTool(update: (plan: PlanStep[]) => void | Promise<void>): NativeTool;
export function createMemoryTaskStore(options?: { now?(): number }): TaskStore;
export interface Queryable { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> }
export function createPostgresTaskStore(db: Queryable, options?: { table?: string }): TaskStore;
export function postgresTaskSchema(options?: { table?: string }): string;
export function estimateTokens(value: unknown): number;
export function normalizeBudget(budget?: Budget): Budget & { maxMs: number; maxTurns: number };
export function usageOf(request: unknown, response: TurnResponse, pricing?: AgentOptions['pricing']): Usage & { estimated: boolean };
export function budgetReason(task: Pick<Task, 'turns' | 'elapsedMs' | 'usage'>, budget: ReturnType<typeof normalizeBudget>): string | null;
export function contextBoundary(messages: Message[], options?: ContextSummaryOptions): number;
export function summarizeContext(messages: Message[], plan: PlanStep[], options: ContextSummaryOptions, summarize: (input: { messages: Message[]; plan: PlanStep[] }) => Promise<string> | string): Promise<boolean>;

// Scheduler: timed tasks, one run at a time, injectable lock and state store.
export type Schedule =
  | { type: 'daily'; at: string }
  | { type: 'weekly'; at: string; day: number | string; days?: never }
  | { type: 'weekly'; at: string; days: Array<number | string>; day?: never }
  | { type: 'interval'; everyMs: number; align?: boolean };
export interface ScheduledRunContext { id: string; signal: AbortSignal; manual: boolean; scheduledFor: number | null; previous: unknown; now: number }
/** `enabled` and `schedule` may be functions: read again before every pass (a setting changed in an admin applies at once). */
export interface ScheduledTask {
  id: string; label?: string; timeZone?: string; maxLateMs?: number; run(context: ScheduledRunContext): unknown;
  schedule: Schedule | ((task: { id: string }) => Schedule | Promise<Schedule>);
  enabled?: boolean | ((task: { id: string }) => boolean | Promise<boolean>);
}
export interface Lock { acquire(key: string): Promise<{ release(): Promise<void> } | null> }
export interface ScheduleState {
  id: string; status: 'scheduled' | 'running' | 'ok' | 'error' | 'skipped'; nextRunAt: number | null; lastStartedAt: number | null; lastRunAt: number | null;
  lastResult: unknown; lastError: { message: string; at: number } | null; skipReason: string | null; lastManual: boolean;
  /** The schedule the plan was made with; a different one is planned again. */
  scheduleKey?: string | null;
}
export interface ScheduleStateStore { get(id: string): Promise<Record<string, unknown> | null>; set(id: string, state: Record<string, unknown>): Promise<void> }
export interface SchedulerEvent { type: 'start' | 'done' | 'error' | 'skipped'; id: string; manual?: boolean; reason?: string; error?: string }
export interface SchedulerOptions {
  tasks: ScheduledTask[]; timeZone?: string; lock?: Lock; store?: ScheduleStateStore; now?(): number | Date;
  tickMs?: number; maxLateMs?: number; stopCheckMs?: number; shouldStop?(): boolean | Promise<boolean>;
  onEvent?(event: SchedulerEvent): void | Promise<void>; onError?(error: unknown, taskId: string): void;
}
export type RunOutcome = { id: string; status: 'ok' | 'error' | 'skipped' | 'scheduled' | 'rescheduled' | 'locked' | 'already_done'; result?: unknown; error?: string; reason?: string };
export type TaskView = ScheduleState & { label: string; enabled: boolean; schedule: Schedule; timeZone: string };
export interface Scheduler {
  tick(): Promise<RunOutcome[]>; start(): void; stop(): void; readonly started: boolean; abortAll(reason?: unknown): void;
  run(id: string, options?: { signal?: AbortSignal }): Promise<RunOutcome>;
  state(): Promise<TaskView[]>;
  state(id: string): Promise<TaskView>;
}
export class SchedulerError extends Error { code: 'unknown_task' | 'stopped' | 'running' | (string & {}); constructor(code: string, message?: string) }
export function createScheduler(options: SchedulerOptions): Scheduler;
export function createMemoryLock(): Lock;
export function createMemoryScheduleStore(): ScheduleStateStore;
export function nextRun(schedule: Schedule, after: number, timeZone?: string): number;
export function zonedTime(date: string, hour: number, minute: number, timeZone: string): number;

// Approval queue: proposed actions decided later by an authenticated person (the caller authenticates).
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';
export const APPROVAL_STATUSES: readonly ApprovalStatus[];
export interface ApprovalAction<I = unknown, R = unknown> {
  id: string; type: string; input: I; requestedBy: string; meta: unknown; status: ApprovalStatus; createdAt: number; expiresAt: number | null;
  decidedBy: string | null; decidedAt: number | null; executedAt: number | null; result: R | null; reason: string | null;
  refusal: { reason: string; details: unknown; at: number; by: string } | null;
  /** The input as the person corrected it when approving; null without a correction. Undefined from a store that does not keep it. */
  decisionInput?: I | null;
}
export interface ApprovalFilter { status?: ApprovalStatus; type?: string; requestedBy?: string; limit?: number; before?: number }
export interface ApprovalStore {
  create(action: ApprovalAction): Promise<ApprovalAction>; get(id: string): Promise<ApprovalAction | null>;
  list(filter?: ApprovalFilter): Promise<ApprovalAction[]>;
  /** Must keep `decisionInput` and return it on the action (null when absent). */
  reserve(id: string, decidedBy: string, at: number, decisionInput?: unknown): Promise<ApprovalAction | null>;
  finish(id: string, result: unknown, at: number): Promise<ApprovalAction | null>;
  revert(id: string, decidedBy: string, refusal: unknown): Promise<ApprovalAction | null>;
  /** With closeOnFailure: an approved, unexecuted action reserved by `decidedBy` becomes `rejected` (one step). Optional: without it, revert then reject. */
  close?(id: string, decidedBy: string, refusal: { reason: string; details: unknown; at: number; by: string }, at: number): Promise<ApprovalAction | null>;
  reject(id: string, decidedBy: string, reason: string | null, at: number): Promise<ApprovalAction | null>;
  expire(at: number): Promise<ApprovalAction[]>;
}
export type Decider = string | { id: string; [key: string]: unknown };
/** `input`: the corrected input when the person gave one, else the proposal; `proposedInput`: always the proposal. */
export interface ExecutorContext<I = any> { action: ApprovalAction<I>; input: I; proposedInput: I; decider: Decider; idempotencyKey: string; signal: AbortSignal }
export type Executor = (context: ExecutorContext) => unknown;
export interface ApprovalEvent { type: 'proposed' | 'approved' | 'rejected' | 'refused' | 'failed' | 'expired'; action: ApprovalAction; result?: unknown; reason?: string; error?: string }
export interface ApprovalQueueOptions {
  store?: ApprovalStore; now?(): number | Date; executors?: Executor | Record<string, Executor>; executionTimeoutMs?: number;
  authorize?(input: { action: ApprovalAction; decider: Decider; decision: 'approve' | 'reject' }): boolean | void | Promise<boolean | void>;
  beforeExecute?(input: { action: ApprovalAction; decider: Decider }): void | Promise<void>;
  /** Checks a corrected input: false (or a throw) refuses with ApprovalError invalid; { value } replaces it. */
  validateInput?(input: { action: ApprovalAction; input: Record<string, unknown>; decider: Decider }): boolean | void | { value: unknown } | Promise<boolean | void | { value: unknown }>;
  onEvent?(event: ApprovalEvent): void | Promise<void>;
  /** When the execution fails (ApprovalRefused included): close the action as `rejected` instead of putting it back to `pending`; the error then has `closed: true`. */
  closeOnFailure?: boolean | ((input: { action: ApprovalAction; error: unknown }) => boolean | Promise<boolean>);
}
export interface ApprovalQueue {
  propose(input: { type: string; input?: unknown; requestedBy: string; ttlMs?: number; expiresAt?: number | Date; meta?: unknown; id?: string }): Promise<ApprovalAction>;
  get(id: string): Promise<ApprovalAction | null>; list(filter?: ApprovalFilter): Promise<ApprovalAction[]>; expire(): Promise<ApprovalAction[]>;
  approve(id: string, options: { decider: Decider; signal?: AbortSignal; input?: Record<string, unknown> }): Promise<{ action: ApprovalAction; result: unknown }>;
  reject(id: string, options: { decider: Decider; reason?: string }): Promise<ApprovalAction>;
}
export class ApprovalError extends Error { code: 'not_found' | 'expired' | 'already_decided' | 'forbidden' | 'no_executor' | 'execution_failed' | 'invalid' | (string & {}); closed?: boolean; constructor(code: string, message?: string, options?: { cause?: unknown }) }
export class ApprovalRefused extends Error { reason: string; details: unknown; closed?: boolean; constructor(reason: string, details?: unknown) }
export function createApprovalQueue(options?: ApprovalQueueOptions): ApprovalQueue;
export function createMemoryApprovalStore(): ApprovalStore;

// PostgreSQL implementations.
export interface PgPool extends Queryable { connect(): Promise<Queryable & { release(): void }> }
export function createPostgresLock(pool: PgPool, options?: { prefix?: string }): Lock;
export function postgresScheduleSchema(options?: { table?: string }): string;
export function createPostgresScheduleStore(db: Queryable, options?: { table?: string }): ScheduleStateStore;
export function postgresApprovalSchema(options?: { table?: string }): string;
export type ApprovalField = 'id' | 'type' | 'input' | 'requestedBy' | 'meta' | 'status' | 'createdAt' | 'expiresAt' | 'decidedBy' | 'decidedAt' | 'executedAt' | 'result' | 'reason' | 'refusal' | 'decisionInput';
/** Fields that may be mapped to null (not kept). */
export type OptionalApprovalField = 'meta' | 'expiresAt' | 'result' | 'reason' | 'refusal' | 'decisionInput';
export interface PostgresApprovalStoreOptions {
  table?: string;
  /** Column of each field on an existing table (timestamps: timestamptz; input, meta, result, refusal, decisionInput: jsonb). */
  columns?: { [F in Exclude<ApprovalField, OptionalApprovalField>]?: string } & { [F in OptionalApprovalField]?: string | null };
  /** Your status words for the four statuses. */
  statuses?: Partial<Record<ApprovalStatus, string>>;
  /** Only the rows where `column = value` belong to the queue (a journal that also holds other actions). */
  scope?: { column: string; value: unknown };
}
export function createPostgresApprovalStore(db: Queryable, options?: PostgresApprovalStoreOptions): ApprovalStore;

// SQLite implementation (a single server): node:sqlite, or an application's query(sql, params) wrapper.
/** A node:sqlite database (`DatabaseSync`), or what the store needs of one. */
export interface SqliteDatabase { prepare(sql: string): { all(params?: Record<string, unknown>): unknown[] }; exec(sql: string): void }
/** SQLite behind an asynchronous `query(sql, params)` with `$1, $2…` parameters (an application wrapper that runs its queries one at a time). */
export interface SqliteQueryable { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> }
export interface SqliteApprovalStoreOptions {
  /** Default `astratra_agent_approvals`. */
  table?: string;
  /** Default true: the table is created if missing (at once for node:sqlite, at the first call behind query()). */
  createTable?: boolean;
}
export interface SqliteApprovalStore extends ApprovalStore {
  /** Deletes the actions expired before `before` (ms or Date); resolves how many. Other actions stay. */
  purgeExpired(before: number | Date): Promise<number>;
}
export function sqliteApprovalSchema(options?: { table?: string }): string;
export function createSqliteApprovalStore(db: SqliteDatabase | SqliteQueryable, options?: SqliteApprovalStoreOptions): SqliteApprovalStore;
