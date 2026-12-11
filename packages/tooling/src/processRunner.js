const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function createLineSplitter(onLine) {
  let buffer = '';

  return {
    push(data) {
      buffer += data.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop();
      for (const line of lines) {
        if (line.trim()) {
          onLine && onLine(line);
        }
      }
    },
    flush() {
      if (buffer.trim()) {
        onLine && onLine(buffer);
      }
      buffer = '';
    }
  };
}

function runShellCommand(command, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd: options.cwd,
      env: options.env || process.env,
      shell: true
    });

    const splitter = createLineSplitter(options.onLine);

    child.stdout.on('data', splitter.push);
    child.stderr.on('data', splitter.push);
    child.on('close', (code) => {
      splitter.flush();
      resolve({ code });
    });
  });
}

/* On Windows, npm, npx, pnpm and yarn are .cmd files, which Node starts only through cmd.exe
   (since 20.12) — and cmd.exe re-reads every argument (quotes, &, |, %VAR%…). No argument ever goes
   through a shell here: the tool's own JavaScript entry is run by Node itself (npm-cli.js next to
   node.exe, or the script that `npm_execpath` names when a package manager started us). Any other
   .cmd or .bat, or a tool whose script cannot be found, is refused with a clear message.
   Returns null elsewhere (nothing changes), { command, args } or { refused }. */
const WINDOWS_TOOLS = /^(npm|npx|pnpm|yarn)$/;

function windowsCommand(command, args, platform, context = {}) {
  if (platform !== 'win32') return null;
  const execPath = context.execPath || process.execPath;
  const env = context.env || process.env;
  const exists = context.exists || fs.existsSync;
  const name = path.win32.basename(String(command)).toLowerCase();
  const batch = /\.(cmd|bat)$/.test(name);
  const tool = name.replace(/\.(cmd|bat)$/, '');
  if (!WINDOWS_TOOLS.test(tool)) {
    return batch
      ? { refused: `${command} is a .cmd/.bat file: Windows starts it only through cmd.exe, which would re-read the arguments. Run its program (a .exe, or node with its .js script) instead.` }
      : null;
  }
  const candidates = [];
  const launcher = env.npm_execpath;
  if (launcher && /\.c?js$/i.test(launcher)) {
    const launcherName = path.basename(launcher).toLowerCase();
    if (tool === 'npm' && launcherName === 'npm-cli.js') candidates.push(launcher);
    if (tool === 'npx' && launcherName === 'npm-cli.js') candidates.push(path.join(path.dirname(launcher), 'npx-cli.js'));
    if ((tool === 'pnpm' || tool === 'yarn') && new RegExp(`^${tool}\\.c?js$`).test(launcherName)) candidates.push(launcher);
  }
  if (tool === 'npm' || tool === 'npx') {
    candidates.push(path.join(path.dirname(execPath), 'node_modules', 'npm', 'bin', `${tool}-cli.js`));
  }
  const script = candidates.find((candidate) => exists(candidate));
  if (!script) {
    return { refused: `${tool} is a .cmd file on Windows and its JavaScript entry was not found (looked for: ${candidates.join(', ') || `npm_execpath naming ${tool}`}). Arguments are never passed through cmd.exe: start this command from ${tool} itself (npm_execpath), or install npm next to node.exe.` };
  }
  return { command: execPath, args: [script, ...args] };
}

/**
 * Runs a program with an argument list — no shell, so no argument is ever
 * re-parsed. stdout is captured (JSON answers of eas-cli, git output); both
 * streams are also streamed line by line to `onLine` unless `quiet` is set.
 * `input` is written to stdin (the script handed to `ssh host bash -s`).
 * On Windows, npm/npx/pnpm/yarn run as Node scripts (see windowsCommand); a refused
 * command resolves with code 127 and the reason in stderr, without starting anything.
 */
function runProcess(command, args = [], options = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      const windows = windowsCommand(command, args, options.platform || process.platform, { execPath: options.execPath, env: options.env });
      if (windows && windows.refused) {
        resolve({ code: 127, stdout: '', stderr: windows.refused });
        return;
      }
      child = spawn(windows ? windows.command : command, windows ? windows.args : args, {
        cwd: options.cwd,
        env: options.env || process.env,
        shell: false
      });
    } catch (error) {
      resolve({ code: 127, stdout: '', stderr: error.message });
      return;
    }

    let stdout = '';
    let stderr = '';
    const onLine = options.quiet ? null : options.onLine;
    const outLines = createLineSplitter(onLine);
    const errLines = createLineSplitter(onLine);

    child.stdout.on('data', (data) => {
      stdout += data.toString();
      if (!options.quietStdout) {
        outLines.push(data);
      }
    });
    child.stderr.on('data', (data) => {
      stderr += data.toString();
      errLines.push(data);
    });
    let settled = false;
    const settle = (code) => {
      if (settled) {
        return;
      }
      settled = true;
      outLines.flush();
      errLines.flush();
      resolve({ code, stdout, stderr });
    };

    child.on('error', (error) => {
      stderr += error.message;
      settle(error.code === 'ENOENT' ? 127 : 1);
    });
    child.on('close', (code) => settle(code === null ? 1 : code));
    child.stdin.on('error', () => {});

    if (options.input !== undefined) {
      child.stdin.end(options.input);
    } else {
      child.stdin.end();
    }
  });
}

module.exports = {
  windowsCommand,
  runProcess,
  runShellCommand
};
