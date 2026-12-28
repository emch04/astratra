'use strict';

const path = require('path');

/* `toolChoice: 'none'`: the tools stay declared, the model may not call them. Each service has its own word for it. */
const src = path.join(__dirname, '..', 'src');
const tools = [{ name: 'read', description: 'Read.', parameters: { type: 'object', properties: {} } }];
const answers = {
  anthropic: { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' },
  responses: { status: 'completed', output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }] },
  chat: { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] },
  gemini: { candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }
};
const { askAnthropicModel, askResponsesModel, askChatModel, askGeminiModel } = require(src);
const chooser = (read, expected) => Object.assign(read, { expected });
const services = [
  ['Messages', (r, fetch) => askAnthropicModel({ url: 'https://ai.test', apiKey: 'k', model: 'm' }, r, { fetch }), answers.anthropic, chooser((b) => b.tool_choice, { type: 'none' }), (b) => b.tools],
  ['Responses', (r, fetch) => askResponsesModel({ url: 'https://ai.test', apiKey: 'k', model: 'm' }, r, { fetch }), answers.responses, chooser((b) => b.tool_choice, 'none'), (b) => b.tools],
  ['Chat Completions', (r, fetch) => askChatModel({ url: 'https://ai.test', apiKey: 'k', model: 'm' }, r, { fetch }), answers.chat, chooser((b) => b.tool_choice, 'none'), (b) => b.tools],
  ['Gemini', (r, fetch) => askGeminiModel('gemini-3-flash', r, { fetch, apiKey: 'k' }), answers.gemini, chooser((b) => b.toolConfig, { functionCallingConfig: { mode: 'NONE' } }), (b) => b.tools[0].functionDeclarations]
];
describe.each(services)('%s', (_name, ask, answer, chosen, declared) => {
  const bodyFor = async (extra) => {
    let body;
    const fetch = async (_url, init) => { body = JSON.parse(init.body); return new globalThis.Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } }); };
    await ask({ messages: [{ role: 'user', text: 'q' }], ...extra }, fetch);
    return body;
  };
  test('none: the tools stay, none may be called', async () => {
    const body = await bodyFor({ tools, toolChoice: 'none' });
    expect(chosen(body)).toEqual(chosen.expected);
    expect(declared(body)).toHaveLength(1);
  });
  test('nothing is sent without tools, nor without the choice', async () => {
    expect(chosen(await bodyFor({ toolChoice: 'none' }))).toBeUndefined();
    expect(chosen(await bodyFor({ tools }))).toBeUndefined();
  });
});
