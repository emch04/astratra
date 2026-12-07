/*
 * Faux serveurs des formats Anthropic Messages et OpenAI Responses : ils rejouent les corps et les flux
 * tels que la documentation de chaque service les montre (champs, noms d'événements, ordre, `ping`),
 * et coupent les flux en morceaux de tailles arbitraires, au milieu d'une ligne ou d'un caractère.
 */
const { httpFixture } = require('./httpFixture');

/* Un tirage reproductible : les mêmes coupes à chaque passage. */
function seeded(seed = 7) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

/** Un flux SSE : [nom, données] → « event: nom\ndata: {json}\n\n » ; un nom null n'écrit que `data:`. */
function sse(events) {
  return events.map(([name, data]) => `${name ? `event: ${name}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`).join('');
}

/** Écrit `text` en morceaux de 1 à `max` octets, en laissant la main entre deux (le client lit des bouts). */
async function writeInPieces(res, text, { seed = 7, max = 9 } = {}) {
  const bytes = Buffer.from(text);
  const random = seeded(seed);
  for (let at = 0; at < bytes.length;) {
    const size = 1 + Math.floor(random() * max);
    /* Le client a coupé (limite de taille) : le transport en mémoire lève, une vraie prise non. On s'arrête. */
    try { res.write(bytes.subarray(at, at + size)); } catch { return false; }
    at += size;
    await new Promise((resolve) => setImmediate(resolve));
  }
  return true;
}

async function streamBack(res, text, options) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  if (res.flushHeaders) res.flushHeaders();
  if ((await writeInPieces(res, text, options)) === false) return;
  try { res.end(); } catch { /* déjà coupé par le client */ }
}

const sendJson = (res, body, status = 200, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
};

/* ─────────── Anthropic Messages ─────────── */

const anthropicMessage = (content, stopReason = 'end_turn', model = 'claude-test') => ({
  id: 'msg_01Test', type: 'message', role: 'assistant', model, content,
  stop_reason: stopReason, stop_sequence: null, usage: { input_tokens: 12, output_tokens: 6 }
});

const anthropicError = (type, message) => ({ type: 'error', error: { type, message }, request_id: 'req_test' });

/** Le flux d'un message : blocs de texte et d'outil, comme la page « streaming » d'Anthropic les montre. */
function anthropicStream(blocks, stopReason = 'end_turn') {
  const events = [['message_start', { type: 'message_start', message: { id: 'msg_01Stream', type: 'message', role: 'assistant', content: [], model: 'claude-test', stop_reason: null, stop_sequence: null, usage: { input_tokens: 25, output_tokens: 1 } } }]];
  blocks.forEach((block, index) => {
    if (block.type === 'text') {
      events.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } }]);
      if (index === 0) events.push(['ping', { type: 'ping' }]);
      for (const piece of block.pieces) events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: piece } }]);
    } else if (block.type === 'thinking') {
      events.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '' } }]);
      for (const piece of block.pieces) events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'thinking_delta', thinking: piece } }]);
      events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: block.signature } }]);
    } else {
      events.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } }]);
      for (const piece of ['', ...block.pieces]) events.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: piece } }]);
    }
    events.push(['content_block_stop', { type: 'content_block_stop', index }]);
  });
  events.push(['message_delta', { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 15 } }]);
  events.push(['message_stop', { type: 'message_stop' }]);
  return sse(events);
}

/* ─────────── OpenAI Responses / Open Responses ─────────── */

const responsesBody = (output, status = 'completed', incomplete = null) => ({
  id: 'resp_test', object: 'response', created_at: 1765000000, status, error: null,
  incomplete_details: incomplete, model: 'model-test', output, parallel_tool_calls: true,
  previous_response_id: null, store: false, text: { format: { type: 'text' } },
  usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 }
});
const outputMessage = (text, id = 'msg_1') => ({ type: 'message', id, status: 'completed', role: 'assistant', content: [{ type: 'output_text', text, annotations: [] }] });
const functionCall = (callId, name, args, id = `fc_${callId}`) => ({ type: 'function_call', id, call_id: callId, name, arguments: args, status: 'completed' });

/**
 * Le flux d'une réponse : response.created, puis chaque élément (output_item.added, deltas,
 * output_item.done), puis l'événement final (`completed`, `incomplete` ou aucun).
 * `finalOutput: false` envoie un événement final sans `output` (le client doit avoir assemblé lui-même).
 */
function responsesStream(items, { status = 'completed', incomplete = null, finalOutput = true, terminal = true } = {}) {
  let sequence = 0;
  const event = (type, data) => [type, { type, sequence_number: (sequence += 1), ...data }];
  const events = [event('response.created', { response: { ...responsesBody([], 'in_progress'), output: [] } })];
  const finished = [];
  items.forEach((item, outputIndex) => {
    if (item.type === 'message') {
      const id = item.id || `msg_${outputIndex}`;
      events.push(event('response.output_item.added', { output_index: outputIndex, item: { type: 'message', id, status: 'in_progress', role: 'assistant', content: [] } }));
      events.push(event('response.content_part.added', { item_id: id, output_index: outputIndex, content_index: 0, part: { type: 'output_text', text: '', annotations: [] } }));
      for (const piece of item.pieces) events.push(event('response.output_text.delta', { item_id: id, output_index: outputIndex, content_index: 0, delta: piece }));
      const text = item.pieces.join('');
      events.push(event('response.output_text.done', { item_id: id, output_index: outputIndex, content_index: 0, text }));
      const done = outputMessage(text, id);
      events.push(event('response.output_item.done', { output_index: outputIndex, item: done }));
      finished.push(done);
    } else {
      const id = `fc_${item.callId}`;
      events.push(event('response.output_item.added', { output_index: outputIndex, item: { type: 'function_call', id, call_id: item.callId, name: item.name, arguments: '', status: 'in_progress' } }));
      for (const piece of item.pieces) events.push(event('response.function_call_arguments.delta', { item_id: id, output_index: outputIndex, delta: piece }));
      const args = item.pieces.join('');
      events.push(event('response.function_call_arguments.done', { item_id: id, output_index: outputIndex, arguments: args }));
      const done = functionCall(item.callId, item.name, args, id);
      events.push(event('response.output_item.done', { output_index: outputIndex, item: done }));
      finished.push(done);
    }
  });
  if (terminal) {
    const type = status === 'incomplete' ? 'response.incomplete' : 'response.completed';
    events.push(event(type, { response: { ...responsesBody(finalOutput ? finished : [], status, incomplete) } }));
  }
  return sse(events);
}

/**
 * Le flux d'un modèle qui raisonne chez Ollama 0.31 (relevé sur un vrai serveur, qwen3.5) : `event:` nommé, des
 * centaines de `response.reasoning_summary_text.delta`, un seul élément `reasoning` (résumé et `encrypted_content`
 * en clair), aucun `output_text`, et `response.completed` en `completed` alors que les jetons de sortie sont au
 * plafond. `text` ajoute un message après la réflexion ; `outputTokens` règle l'usage annoncé.
 */
function ollamaReasoningStream({ deltas = 1047, maxOutputTokens = 1200, outputTokens = maxOutputTokens, text = null, pieceSize = 0 } = {}) {
  let sequence = 0;
  const base = { id: 'resp_585272', object: 'response', model: 'qwen3.5:9b', max_output_tokens: maxOutputTokens, store: false, error: null, incomplete_details: null, reasoning: null, text: { format: { type: 'text' } } };
  const pieces = Array.from({ length: deltas }, (_, i) => (i === 0 ? 'Thinking' : ` mot${i}`).padEnd(pieceSize, '.'));
  const thinking = pieces.join('');
  const reasoning = { id: 'rs_521585', type: 'reasoning', encrypted_content: thinking, summary: [{ type: 'summary_text', text: thinking }] };
  const events = [
    ['response.created', { response: { ...base, status: 'in_progress', output: [] }, sequence_number: sequence++, type: 'response.created' }],
    ['response.in_progress', { response: { ...base, status: 'in_progress', output: [] }, sequence_number: sequence++, type: 'response.in_progress' }],
    ['response.output_item.added', { item: { id: 'rs_521585', type: 'reasoning', summary: [] }, output_index: 0, sequence_number: sequence++, type: 'response.output_item.added' }]
  ];
  for (const delta of pieces) events.push(['response.reasoning_summary_text.delta', { delta, item_id: 'rs_521585', output_index: 0, sequence_number: sequence++, summary_index: 0, type: 'response.reasoning_summary_text.delta' }]);
  events.push(['response.reasoning_summary_text.done', { item_id: 'rs_521585', output_index: 0, sequence_number: sequence++, summary_index: 0, text: thinking, type: 'response.reasoning_summary_text.done' }]);
  events.push(['response.output_item.done', { item: reasoning, output_index: 0, sequence_number: sequence++, type: 'response.output_item.done' }]);
  const output = [reasoning];
  if (text !== null) {
    const message = outputMessage(text, 'msg_1');
    events.push(['response.output_item.added', { item: { ...message, status: 'in_progress', content: [] }, output_index: 1, sequence_number: sequence++, type: 'response.output_item.added' }]);
    events.push(['response.output_text.delta', { delta: text, item_id: 'msg_1', output_index: 1, content_index: 0, sequence_number: sequence++, type: 'response.output_text.delta' }]);
    events.push(['response.output_item.done', { item: message, output_index: 1, sequence_number: sequence++, type: 'response.output_item.done' }]);
    output.push(message);
  }
  const usage = { input_tokens: 21, input_tokens_details: { cached_tokens: 0 }, output_tokens: outputTokens, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 21 + outputTokens };
  const final = { ...base, status: 'completed', completed_at: 1796670258, output, usage };
  events.push(['response.completed', { response: final, sequence_number: sequence, type: 'response.completed' }]);
  return { stream: sse(events), body: final };
}

module.exports = {
  httpFixture, seeded, sse, writeInPieces, streamBack, sendJson,
  anthropicMessage, anthropicError, anthropicStream,
  responsesBody, outputMessage, functionCall, responsesStream, ollamaReasoningStream
};
