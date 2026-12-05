'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const vm = require('node:vm');
// The realm has no require, process, fetch, timers or host functions. JSON is
// parsed inside it: even Object/Function constructors belong to that realm.
const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false }, microtaskMode: 'afterEvaluate' });
// Reject imports with a realm-local error. A host Error would expose its host
// Function constructor through a caught rejection. The worker enables VM module
// callbacks so Node does not substitute a host missing-flag error.
const importDenied = vm.runInContext('new Error("Dynamic imports are unavailable.")', context);
const literal = (s) => JSON.stringify(s);
const script = `
'use strict';
// The realm's primitives are captured BEFORE the candidate's source is evaluated: a class source runs its static
// blocks at definition time.
const objectFreeze = Object.freeze, values = Object.values, keys = Object.keys, hasOwn = Object.hasOwn;
const objectEntries = Object.entries, objectCreate = Object.create;
const parse = JSON.parse, stringify = JSON.stringify;
const promiseResolve = Promise.resolve.bind(Promise);
const promiseThen = Function.prototype.call.bind(Promise.prototype.then);
const candidate = (${workerData.source});
const evaluation = (() => {
const input = parse(${literal(workerData.input)});
const config = parse(${literal(workerData.config)});
// The bookkeeping is held in closure-private numbers and strings only. Nothing in it goes through a prototype the
// candidate can change in its own realm (Array.prototype.push, an inherited toJSON or accessor): the journal is JSON
// text assembled piece by piece, and the final record is assembled the same way.
let intentions = 0, entries = 0, journalJson = '';
const jsonOf = (value) => { try { const text = stringify(value); return typeof text === 'string' ? text : null; } catch (_error) { return null; } };
const freeze = (value) => { if (value && typeof value === 'object') { objectFreeze(value); for (const v of values(value)) freeze(v); } return value; };
freeze(input); freeze(config);
const canonical = (v) => v === null || typeof v !== 'object' ? stringify(v) : Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']' : '{' + keys(v).sort().map(k => stringify(k) + ':' + canonical(v[k])).join(',') + '}';
const tools = objectCreate(null);
for (const [name, tool] of objectEntries(config)) {
  const head = ',"tool":' + stringify(name) + ',"kind":' + stringify(tool.kind) + ',"input":';
  const write = tool.kind === 'write';
  tools[name] = async (args = null) => {
    // An attempted call is recorded even when its arguments cannot be written down (a cycle, a throwing toJSON).
    const text = jsonOf(args);
    entries++;
    journalJson += (entries > 1 ? ',' : '') + '{"sequence":' + entries + head + (text === null ? 'null' : text) + ',"simulated":true' + (text === null ? ',"unserializable":true' : '') + '}';
    if (write) { intentions++; return { simulated: true, intention: true }; }
    const recorded = tool.recordings?.find(r => canonical(r.input) === canonical(args));
    return recorded ? recorded.output : hasOwn(tool, 'response') ? tool.response : { simulated: true, status: 'unknown' };
  };
}
freeze(tools);
let completed = false, serialized;
const record = (output, failed, journal) => '{' + (failed ? '"failed":true,' : '') + (typeof output === 'string' ? '"output":' + output + ',' : '') + '"intentions":' + intentions + ',"journal":[' + journal + ']}';
// A candidate that fails, or whose output cannot be kept, still leaves what it attempted.
const finish = (output, failed) => {
  let json = record(output, failed, journalJson);
  if (json.length > 1000000) json = record(undefined, true, journalJson);
  if (json.length > 1000000) json = record(undefined, true, '');
  serialized = json; completed = true;
};
// The candidate is started by a second script: when it never returns (an endless loop, stopped at the timeout) or
// never settles, the record of what it attempted until then can still be read.
let started = false;
const start = () => {
  if (started) return;
  started = true;
  try {
    promiseThen(promiseResolve(candidate(input, tools)), output => {
      let text;
      try { text = stringify(output); } catch (_error) { return finish(undefined, true); }
      finish(text, false);
    }, () => finish(undefined, true));
  } catch (_error) { finish(undefined, true); }
};
const partial = () => {
  const json = record(undefined, true, journalJson);
  return json.length > 1000000 ? record(undefined, true, '') : json;
};
return objectFreeze({ start, result: () => completed ? serialized : null, partial });
})();
`;
/* What the candidate attempted, when it did not finish: read from the realm, never trusted beyond numbers and JSON. */
function unfinished(reason) {
  try {
    const parsed = JSON.parse(vm.runInContext('evaluation.partial()', context, { timeout: workerData.timeout }));
    return { status: 'unknown', reason, intentions: parsed.intentions, journal: parsed.journal };
  } catch (_error) {
    return { status: 'unknown', reason, intentions: 0 };
  }
}
try {
  vm.runInContext(script, context, { timeout: workerData.timeout, importModuleDynamically: () => { throw importDenied; } });
} catch (_error) {
  /* The source did not even define a candidate: nothing ran. */
  parentPort.postMessage({ status: 'unknown', reason: 'execution_failed', intentions: 0, journal: [] });
  process.exit(0);
}
try {
  vm.runInContext('evaluation.start()', context, { timeout: workerData.timeout, importModuleDynamically: () => { throw importDenied; } });
  const result = vm.runInContext('evaluation.result()', context, { timeout: workerData.timeout });
  if (typeof result !== 'string') parentPort.postMessage(unfinished('execution_failed'));
  else {
    const parsed = JSON.parse(result);
    if (parsed.failed) parentPort.postMessage({ status: 'unknown', reason: 'execution_failed', intentions: parsed.intentions, journal: parsed.journal });
    else parentPort.postMessage({ status: 'completed', ...parsed });
  }
} catch (error) {
  parentPort.postMessage(unfinished(error && error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? 'timeout' : 'execution_failed'));
}
