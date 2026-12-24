// Owner-side CLI bridge manager. Remote MCP agents can only RUN aliases listed in the local
// manifest; installing packages or registering executables is an explicit local action here.
// Usage:
//   node scripts/baton-cli.js list [--json]
//   node scripts/baton-cli.js add <name> [--package <pip-pkg>] [--version <ver>] [--entry <exe-name>]
//                                  [--allowed a,b,c] [--title <text>] [--description <text>]
//                                  [--python <python-cmd>] [--timeout <ms>]
//   node scripts/baton-cli.js register <name> --exe <path> [--args-prefix '<json array>']
//                                      [--allowed a,b,c] [--title <text>] [--description <text>]
//   node scripts/baton-cli.js remove <name> [--purge]
//   node scripts/baton-cli.js doctor
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { config } from '../src/config.js';
import {
  loadCliRegistry,
  saveCliRegistry,
  normalizeCliName,
  resolveCliExecutable,
  listCliEntries,
} from '../src/cli-runner.js';

function parse(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function listFromFlag(value) {
  if (!value || value === true) return [];
  return String(value)
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120000,
    ...options,
  });
}

function findPython(explicit) {
  if (explicit) return { command: String(explicit), prefix: [] };
  const candidates = [
    { command: 'python', prefix: [] },
    { command: 'py', prefix: ['-3'] },
    { command: 'python3', prefix: [] },
  ];
  for (const candidate of candidates) {
    const probe = run(candidate.command, [...candidate.prefix, '--version'], { timeout: 15000 });
    if (probe.status === 0) return candidate;
  }
  return null;
}

function venvPython(venvDir) {
  return process.platform === 'win32'
    ? path.join(venvDir, 'Scripts', 'python.exe')
    : path.join(venvDir, 'bin', 'python');
}

function findEntrypoint(venvDir, entryName) {
  const binDir = process.platform === 'win32' ? path.join(venvDir, 'Scripts') : path.join(venvDir, 'bin');
  if (!fs.existsSync(binDir)) return '';
  const names = process.platform === 'win32'
    ? [`${entryName}.exe`, `${entryName}.cmd`, `${entryName}.bat`]
    : [entryName];
  for (const name of names) {
    const full = path.join(binDir, name);
    if (fs.existsSync(full)) return full;
  }
  const files = fs.readdirSync(binDir);
  const exe = files.find((file) => file.toLowerCase() === `${entryName.toLowerCase()}.exe`)
    || files.find((file) => file.toLowerCase().startsWith(entryName.toLowerCase()));
  return exe ? path.join(binDir, exe) : '';
}

function captureHelp(executable, argsPrefix, helpFile) {
  const result = run(executable, [...argsPrefix, '--help'], { timeout: 20000 });
  const text = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
  if (!text) return '';
  try {
    fs.mkdirSync(path.dirname(helpFile), { recursive: true });
    fs.writeFileSync(helpFile, text.slice(0, 30000) + '\n', 'utf8');
    return helpFile;
  } catch {
    return '';
  }
}

function printHelp() {
  console.log(`Baton CLI bridge (owner-side installer)

Usage:
  baton cli list [--json]
  baton cli add <name> [--package <pip-pkg>] [--version <ver>] [--entry <exe-name>]
                      [--allowed a,b,c] [--title <text>] [--description <text>]
                      [--python <python-cmd>] [--timeout <ms>]
  baton cli register <name> --exe <path> [--args-prefix '<json array>']
                      [--allowed a,b,c] [--title <text>] [--description <text>]
  baton cli remove <name> [--purge]
  baton cli doctor

Examples:
  baton cli add gimp                       # installs cli-anything-gimp into an isolated venv
  baton cli register mytool --exe "C:\\Tools\\mytool.exe" --allowed list,info
  baton cli list

The remote MCP agent can run an alias with:
  baton({command:"cli:<name>", args:{argv:["--json", ...]}})
Only aliases in ${config.cliRegistryFile} are allowed.`);
}

function cmdList(flags) {
  const entries = listCliEntries();
  if (flags.json) {
    console.log(JSON.stringify({ registry: config.cliRegistryFile, clis: entries }, null, 2));
    return 0;
  }
  if (entries.length === 0) {
    console.log(`No external CLIs registered (${config.cliRegistryFile} not created yet).`);
    console.log('Add one locally with: baton cli add <name>');
    return 0;
  }
  console.log(`Registered CLIs (${entries.length}):`);
  for (const entry of entries) {
    console.log(`- ${entry.name}: ${resolveCliExecutable(entry)}${entry.title ? ` (${entry.title})` : ''}`);
    if (Array.isArray(entry.allowed_subcommands) && entry.allowed_subcommands.length) {
      console.log(`    allowed: ${entry.allowed_subcommands.join(', ')}`);
    }
  }
  return 0;
}

function cmdAdd(positional, flags) {
  const name = normalizeCliName(positional[0]);
  if (!name) throw new Error('Usage: baton cli add <name> [options]');
  const pkg = String(flags.package || `cli-anything-${name}`);
  const entryName = String(flags.entry || pkg.split('/').pop().replace(/^@/, ''));
  const version = flags.version ? String(flags.version) : '';
  const venvDir = path.join(config.cliEnvsDir, name);
  const py = findPython(flags.python);
  if (!py) throw new Error('Python was not found. Install Python 3.10+ or pass --python <command>.');

  fs.mkdirSync(config.cliEnvsDir, { recursive: true });
  const vpy = venvPython(venvDir);
  if (!fs.existsSync(vpy)) {
    console.log(`Creating isolated venv: ${venvDir}`);
    const created = run(py.command, [...py.prefix, '-m', 'venv', venvDir], { timeout: 180000 });
    if (created.status !== 0) {
      throw new Error(`venv creation failed: ${(created.stderr || created.stdout || '').trim().slice(0, 1000)}`);
    }
  }
  const spec = version ? `${pkg}==${version}` : pkg;
  console.log(`Installing ${spec} into ${venvDir} ...`);
  const installed = run(vpy, ['-m', 'pip', 'install', '--disable-pip-version-check', spec], { timeout: 600000 });
  if (installed.status !== 0) {
    throw new Error(`pip install failed: ${(installed.stderr || installed.stdout || '').trim().slice(-1500)}`);
  }
  let executable = findEntrypoint(venvDir, entryName);
  if (!executable) {
    throw new Error(
      `Installed ${spec} but entry point "${entryName}" was not found in ${venvDir}. ` +
        'Pass --entry <exe-name> or use: baton cli register ' + name + ' --exe <path>',
    );
  }
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(executable)) {
    const exeCandidate = executable.replace(/\.(cmd|bat)$/i, '.exe');
    if (fs.existsSync(exeCandidate)) executable = exeCandidate;
    else console.warn('Warning: entry point is a .cmd/.bat file; direct spawn may need an .exe equivalent.');
  }
  const helpFile = path.join(config.cliEnvsDir, `${name}.help.txt`);
  const captured = captureHelp(executable, [], helpFile);
  const clis = loadCliRegistry();
  clis[name] = {
    name,
    title: flags.title ? String(flags.title) : name,
    description: flags.description ? String(flags.description) : `Installed from ${spec}`,
    executable,
    args_prefix: [],
    allowed_subcommands: listFromFlag(flags.allowed),
    default_timeout_ms: Number(flags.timeout) > 0 ? Number(flags.timeout) : 60000,
    help_file: captured || '',
    install: { type: 'pip', package: pkg, version: version || null, venv: venvDir, installed_at: new Date().toISOString() },
  };
  saveCliRegistry(clis);
  console.log(`Registered CLI "${name}" -> ${executable}`);
  console.log(`Run it via MCP: baton({command:"cli:${name}", args:{argv:["--json", ...]}})`);
  return 0;
}

function cmdRegister(positional, flags) {
  const name = normalizeCliName(positional[0]);
  if (!name) throw new Error('Usage: baton cli register <name> --exe <path> [options]');
  if (!flags.exe || flags.exe === true) throw new Error('--exe <path> is required.');
  const executable = path.resolve(String(flags.exe));
  if (!fs.existsSync(executable)) throw new Error(`Executable not found: ${executable}`);
  let argsPrefix = [];
  if (flags['args-prefix']) {
    try {
      const parsed = JSON.parse(String(flags['args-prefix']));
      if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) throw new Error('not a JSON string array');
      argsPrefix = parsed;
    } catch (error) {
      throw new Error(`--args-prefix must be a JSON array of strings: ${error.message}`);
    }
  }
  const helpFile = path.join(config.cliEnvsDir, `${name}.help.txt`);
  const captured = captureHelp(executable, argsPrefix, helpFile);
  const clis = loadCliRegistry();
  clis[name] = {
    name,
    title: flags.title ? String(flags.title) : name,
    description: flags.description ? String(flags.description) : 'Locally registered CLI',
    executable,
    args_prefix: argsPrefix,
    allowed_subcommands: listFromFlag(flags.allowed),
    default_timeout_ms: Number(flags.timeout) > 0 ? Number(flags.timeout) : 60000,
    help_file: captured || '',
    install: { type: 'local', registered_at: new Date().toISOString() },
  };
  saveCliRegistry(clis);
  console.log(`Registered CLI "${name}" -> ${executable}`);
  return 0;
}

function cmdRemove(positional, flags) {
  const name = normalizeCliName(positional[0]);
  const clis = loadCliRegistry();
  if (!clis[name]) throw new Error(`CLI alias "${name}" is not registered.`);
  delete clis[name];
  saveCliRegistry(clis);
  if (flags.purge) {
    const venvDir = path.join(config.cliEnvsDir, name);
    fs.rmSync(venvDir, { recursive: true, force: true });
    fs.rmSync(path.join(config.cliEnvsDir, `${name}.help.txt`), { force: true });
    console.log(`Removed alias "${name}" and purged ${venvDir}`);
  } else {
    console.log(`Removed alias "${name}" (venv kept; use --purge to delete it).`);
  }
  return 0;
}

function cmdDoctor() {
  const entries = listCliEntries();
  if (entries.length === 0) {
    console.log('No external CLIs registered. Add one with: baton cli add <name>');
    return 0;
  }
  let bad = 0;
  for (const entry of entries) {
    const exe = resolveCliExecutable(entry);
    const absolute = path.isAbsolute(exe);
    const ok = absolute ? fs.existsSync(exe) : true;
    if (!ok) bad += 1;
    console.log(`${ok ? 'OK  ' : 'MISS'} ${entry.name}: ${exe}${absolute ? '' : ' (resolved via PATH)'}`);
  }
  console.log(bad ? `${bad} alias(es) need attention.` : 'All registered CLIs look present.');
  return bad ? 1 : 0;
}

function main() {
  const { positional, flags } = parse(process.argv.slice(2));
  const command = (positional.shift() || 'help').toLowerCase();
  if (command === 'help' || flags.help) {
    printHelp();
    return 0;
  }
  if (command === 'list' || command === 'ls') return cmdList(flags);
  if (command === 'add' || command === 'install') return cmdAdd(positional, flags);
  if (command === 'register') return cmdRegister(positional, flags);
  if (command === 'remove' || command === 'rm') return cmdRemove(positional, flags);
  if (command === 'doctor') return cmdDoctor();
  printHelp();
  return 2;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(`baton cli: ${error?.message ?? String(error)}`);
  process.exitCode = 1;
}
