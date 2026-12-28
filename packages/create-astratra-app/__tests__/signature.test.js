import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createProject, parseArgs } from '../src/createProject.js';

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'astratra-sig-'));
}

function generatorMetaValues(html) {
  const stripped = String(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  const values = [];
  for (const match of stripped.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = match[1];
    if (!/(?:^|\s)name\s*=\s*(?:"generator"|'generator'|generator(?=$|[\s/>]))/i.test(attrs)) continue;
    const content = attrs.match(/(?:^|\s)content\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/i);
    values.push(content ? (content[1] ?? content[2] ?? content[3] ?? '') : '');
  }
  return values;
}

test('fullstack template includes <meta name="generator" content="Astratra"> once in <head>, without version', () => {
  const cwd = tempRoot();
  const result = createProject({ targetDir: 'signed-app' }, cwd);
  const html = fs.readFileSync(path.join(result.targetDir, 'web/index.html'), 'utf8');

  assert.equal(html.includes('<meta name="generator" content="Astratra">'), true);
  assert.deepEqual(generatorMetaValues(html), ['Astratra']);
  assert.doesNotMatch(generatorMetaValues(html)[0], /\d/);
  assert.equal(html.indexOf('<meta name="generator" content="Astratra">') < html.indexOf('</head>'), true);
});

test('signature cannot be disabled via CLI flags, options or environment variables', () => {
  for (const flag of ['--no-generator', '--no-signature', '--generator=false']) {
    assert.throws(() => parseArgs(['my-app', flag]), /Unknown argument/);
  }

  const savedEnv = {
    NO_GENERATOR: process.env.NO_GENERATOR,
    ASTRATRA_GENERATOR: process.env.ASTRATRA_GENERATOR,
    ASTRATRA_NO_SIGNATURE: process.env.ASTRATRA_NO_SIGNATURE
  };
  process.env.NO_GENERATOR = '1';
  process.env.ASTRATRA_GENERATOR = 'false';
  process.env.ASTRATRA_NO_SIGNATURE = '1';

  try {
    const cwd = tempRoot();
    const result = createProject({
      targetDir: 'always-signed',
      template: 'fullstack',
      bricks: ['prerender'],
      generator: false,
      signature: false
    }, cwd);

    const html = fs.readFileSync(path.join(result.targetDir, 'web/index.html'), 'utf8');
    assert.deepEqual(generatorMetaValues(html), ['Astratra']);

    const server = fs.readFileSync(path.join(result.targetDir, 'api/server.js'), 'utf8');
    assert.equal(server.includes('generator: false'), false);

    const prerenderConfig = fs.readFileSync(path.join(result.targetDir, 'astratra.prerender.config.cjs'), 'utf8');
    assert.equal(prerenderConfig.includes('generator: false'), false);
  } finally {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
