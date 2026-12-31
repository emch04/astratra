'use strict';

/* Piper s'arrête (panne ou annulation) sans avoir lu tout le texte : l'erreur d'écriture (EPIPE) ne doit pas
   remonter jusqu'au processus, qui s'arrêterait en entier. */
const { spawn } = require('node:child_process');
const path = require('node:path');

const script = (program, abort) => `
  const { spawn } = require('node:child_process');
  const { createVoiceService } = require(${JSON.stringify(path.join(__dirname, '../src/pipeline.js'))});
  const controller = new AbortController();
  const voice = createVoiceService({
    spawn: () => spawn(process.execPath, ['-e', ${JSON.stringify(program)}]),
    models: { fr: 'x' }, defaultLanguage: 'fr',
    filesystem: { readFile: async () => { throw new Error('absent'); }, rename: async () => {}, remove: async () => {} },
    cache: { get: async () => null, set: async () => {} }
  });
  if (${abort}) setTimeout(() => controller.abort(), 200);
  voice.synthesize({ text: 'Bonjour. '.repeat(40000), language: 'fr', signal: controller.signal })
    .catch((error) => console.log(error.code || 'ECHEC'))
    .then(() => setTimeout(() => console.log('debout'), 200));`;

const run = (source) => new Promise((resolve) => {
  const child = spawn(process.execPath, ['-e', source]);
  let output = '';
  child.stdout.on('data', (chunk) => { output += chunk; });
  child.on('close', (code) => resolve({ code, lines: output.trim().split('\n') }));
});

test('Piper en panne : une erreur rendue, le serveur reste debout', async () => {
  expect(await run(script('process.exit(1)', false))).toEqual({ code: 0, lines: ['ECHEC', 'debout'] });
});

test('lecture annulée : le serveur reste debout', async () => {
  expect(await run(script('setTimeout(() => {}, 5000)', true))).toEqual({ code: 0, lines: ['ABORTED', 'debout'] });
});
