const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { runProcess, windowsCommand } = require('../src/processRunner');

/* Negative tests: an argument built to be read by a shell (quotes, &, ;, |, %VAR%, $(), backticks)
   reaches the program byte for byte and never runs anything. Each trap would create the canary file
   if a shell ever interpreted it. */

let dir;
let canary;
let printer;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astratra-noshell-'));
  canary = path.join(dir, 'CANARY');
  printer = path.join(dir, 'print-argv.js');
  fs.writeFileSync(printer, 'process.stdout.write(JSON.stringify(process.argv.slice(2)));\n');
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function traps() {
  return [
    `"; touch ${canary}; "`,
    `a" & touch ${canary} & "b`,
    `x; touch ${canary}`,
    `x | touch ${canary}`,
    `x && touch ${canary}`,
    `$(touch ${canary})`,
    `\`touch ${canary}\``,
    '%PATH%',
    '%COMSPEC% /c echo pwned',
    '!PATH!',
    '^& echo pwned',
    'a\\"b',
    'C:\\Temp dir\\eb.json',
    '*',
    ''
  ];
}

const posixOnly = process.platform === 'win32' ? test.skip : test;

posixOnly('the traps are real: a shell given the same text runs them', () => {
  spawnSync(`echo x; touch ${canary}`, { shell: true, cwd: dir });
  expect(fs.existsSync(canary)).toBe(true);
});

test('runProcess hands every trapped argument to the program untouched, and nothing runs', async () => {
  const result = await runProcess(process.execPath, [printer, ...traps()], { cwd: dir, quiet: true });
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(traps());
  expect(fs.existsSync(canary)).toBe(false);
});

posixOnly('on Windows npm runs as Node with npm-cli.js, without cmd.exe: the traps arrive untouched', async () => {
  const bin = path.join(dir, 'node');
  fs.mkdirSync(path.join(dir, 'node_modules', 'npm', 'bin'), { recursive: true });
  fs.copyFileSync(printer, path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'));
  fs.symlinkSync(process.execPath, bin);
  const result = await runProcess('npm', traps(), { platform: 'win32', execPath: bin, env: { PATH: process.env.PATH }, cwd: dir, quiet: true });
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(traps());
  expect(fs.existsSync(canary)).toBe(false);
});

test('windowsCommand prefers the script npm_execpath names, for npx, pnpm and yarn too', () => {
  const execPath = path.join('/opt', 'node', 'node.exe');
  const npmCli = path.join('/opt', 'npm', 'bin', 'npm-cli.js');
  const npxCli = path.join('/opt', 'npm', 'bin', 'npx-cli.js');
  const all = () => true;
  expect(windowsCommand('npm', ['a&b'], 'win32', { execPath, env: { npm_execpath: npmCli }, exists: all }))
    .toEqual({ command: execPath, args: [npmCli, 'a&b'] });
  expect(windowsCommand('npx.cmd', ['%x%'], 'win32', { execPath, env: { npm_execpath: npmCli }, exists: all }))
    .toEqual({ command: execPath, args: [npxCli, '%x%'] });
  expect(windowsCommand('pnpm', ['"q"'], 'win32', { execPath, env: { npm_execpath: '/opt/pnpm/bin/pnpm.cjs' }, exists: all }))
    .toEqual({ command: execPath, args: ['/opt/pnpm/bin/pnpm.cjs', '"q"'] });
  expect(windowsCommand('yarn', ['|'], 'win32', { execPath, env: { npm_execpath: '/opt/yarn/bin/yarn.js' }, exists: all }))
    .toEqual({ command: execPath, args: ['/opt/yarn/bin/yarn.js', '|'] });
});

test('windowsCommand refuses clearly when the script is missing, and refuses any other .cmd or .bat', () => {
  const none = () => false;
  expect(windowsCommand('npm', ['test'], 'win32', { execPath: '/opt/node/node.exe', env: {}, exists: none }).refused)
    .toMatch(/never passed through cmd\.exe/);
  expect(windowsCommand('pnpm', ['test'], 'win32', { execPath: '/opt/node/node.exe', env: { npm_execpath: '/opt/npm/bin/npm-cli.js' }, exists: () => true }).refused)
    .toMatch(/pnpm is a \.cmd file/);
  expect(windowsCommand('C:\\tools\\deploy.CMD', ['x'], 'win32').refused).toMatch(/cmd\.exe/);
  expect(windowsCommand('build.bat', ['x'], 'win32').refused).toMatch(/\.cmd\/\.bat/);
});

test('a refused command starts nothing and answers 127 with the reason', async () => {
  const result = await runProcess('C:\\tools\\deploy.cmd', [`& touch ${canary}`], { platform: 'win32', cwd: dir, quiet: true });
  expect(result.code).toBe(127);
  expect(result.stderr).toMatch(/cmd\.exe/);
  expect(fs.existsSync(canary)).toBe(false);
});
