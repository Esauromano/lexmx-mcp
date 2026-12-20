import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  ALL_CLIENTS,
  PACKAGE_ROOT,
  buildMcpEntry,
  configureClients,
  copyAppRuntime,
  getVenvPythonPath,
  mergeCodexTomlContent,
  mergeHermesYamlContent,
  mergeJsonConfigContent,
  parseArgs,
  resolveClientConfigPath,
  upsertConfigFile,
} from '../bin/cli.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const CLI_PATH = path.resolve(__dirname, '..', 'bin', 'cli.mjs');

function makeTempDir(prefix = 'lexmx-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('package.json defines zero-dependency npx bin and required files', () => {
  const pkgPath = path.join(PACKAGE_ROOT, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

  assert.equal(pkg.name, 'lexmx-mcp');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.bin['lexmx-mcp'], './bin/cli.mjs');
  assert.equal(Object.keys(pkg.dependencies || {}).length, 0);
  assert.equal(Object.keys(pkg.devDependencies || {}).length, 0);

  for (const required of [
    'bin/',
    'lexmx_mcp/',
    'configs/',
    'pyproject.toml',
    'launcher_mcp.sh',
    'install.sh',
    'README.md',
  ]) {
    assert.ok(pkg.files.includes(required), `package.json files should include ${required}`);
  }
});

test('parseArgs defaults to claude-desktop and zero-download remote mode (sync none)', () => {
  const opts = parseArgs([]);
  assert.deepEqual(opts.clients, ['claude-desktop']);
  assert.equal(opts.syncScope, 'none');
  assert.equal(opts.dryRun, false);
  assert.equal(opts.help, false);
});

test('parseArgs handles --all, individual clients, --sync, paths, and errors', () => {
  const allOpts = parseArgs(['--all', '--sync', 'none', '--dry-run']);
  assert.deepEqual(allOpts.clients, ALL_CLIENTS);
  assert.equal(allOpts.explicitAll, true);
  assert.equal(allOpts.syncScope, 'none');
  assert.equal(allOpts.dryRun, true);

  const customOpts = parseArgs([
    '--cursor',
    '--claude-code',
    '--cursor',
    '--sync=guerrero',
    '--install-dir=/tmp/my-lexmx',
    '--data-dir',
    '/tmp/my-data',
    '--config-dir',
    '/tmp/my-configs',
  ]);
  assert.deepEqual(customOpts.clients, ['cursor', 'claude-code']);
  assert.equal(customOpts.syncScope, 'guerrero');
  assert.equal(customOpts.installDir, '/tmp/my-lexmx');
  assert.equal(customOpts.dataDir, '/tmp/my-data');
  assert.equal(customOpts.configDir, '/tmp/my-configs');

  assert.throws(() => parseArgs(['--unknown-flag']), /Opción desconocida/);
  assert.throws(() => parseArgs(['--sync', 'INVALID SCOPE!']), /Valor inválido para --sync/);
  assert.throws(() => parseArgs(['--sync']), /requiere un valor/);
});

test('detects Claude Desktop config paths on macOS, Windows, and Linux', () => {
  assert.equal(
    resolveClientConfigPath('claude-desktop', {
      platform: 'darwin',
      homeDir: '/Users/ana',
    }),
    '/Users/ana/Library/Application Support/Claude/claude_desktop_config.json'
  );

  assert.equal(
    resolveClientConfigPath('claude-desktop', {
      platform: 'win32',
      homeDir: 'C:\\Users\\Ana',
      appData: 'C:\\Users\\Ana\\AppData\\Roaming',
    }),
    'C:\\Users\\Ana\\AppData\\Roaming\\Claude\\claude_desktop_config.json'
  );

  assert.equal(
    resolveClientConfigPath('claude-desktop', {
      platform: 'win32',
      homeDir: 'C:\\Users\\Ana',
      appData: '',
    }),
    'C:\\Users\\Ana\\AppData\\Roaming\\Claude\\claude_desktop_config.json'
  );

  assert.equal(
    resolveClientConfigPath('claude-desktop', {
      platform: 'linux',
      homeDir: '/home/ana',
      xdgConfigHome: '',
    }),
    '/home/ana/.config/Claude/claude_desktop_config.json'
  );

  assert.equal(
    resolveClientConfigPath('claude-desktop', {
      platform: 'linux',
      homeDir: '/home/ana',
      xdgConfigHome: '/home/ana/.xdg-config',
    }),
    '/home/ana/.xdg-config/Claude/claude_desktop_config.json'
  );
});

test('buildMcpEntry uses permanent venv python on POSIX and Windows without bash or _npx', () => {
  const posixEntry = buildMcpEntry({
    installDir: '/Users/ana/.lexmx-mcp',
    dataDir: '/Users/ana/.lexmx-mcp/data',
    platform: 'darwin',
  });
  assert.equal(posixEntry.command, '/Users/ana/.lexmx-mcp/venv/bin/python');
  assert.deepEqual(posixEntry.args, ['-m', 'lexmx_mcp.server']);
  assert.equal(posixEntry.env.LEXGRO_DATA_DIR, '/Users/ana/.lexmx-mcp/data');
  assert.equal(posixEntry.env.PYTHONPATH, '/Users/ana/.lexmx-mcp/app');
  assert.equal(posixEntry.env.PYTHONUNBUFFERED, '1');
  assert.ok(!posixEntry.command.includes('_npx'));

  const winEntry = buildMcpEntry({
    installDir: 'C:\\Users\\Ana\\.lexmx-mcp',
    dataDir: 'C:\\Users\\Ana\\.lexmx-mcp\\data',
    platform: 'win32',
  });
  assert.equal(winEntry.command, 'C:\\Users\\Ana\\.lexmx-mcp\\venv\\Scripts\\python.exe');
  assert.equal(getVenvPythonPath('C:\\Users\\Ana\\.lexmx-mcp', 'win32'), winEntry.command);
  assert.deepEqual(winEntry.args, ['-m', 'lexmx_mcp.server']);
  assert.equal(winEntry.env.PYTHONPATH, 'C:\\Users\\Ana\\.lexmx-mcp\\app');
});

test('safe JSON merge creates .bak-lexmx backup and preserves existing MCP servers', () => {
  const tmp = makeTempDir();
  try {
    const configPath = path.join(tmp, 'claude_desktop_config.json');
    const original = {
      globalShortcut: 'Ctrl+Space',
      mcpServers: {
        filesystem: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-filesystem', '/Users/ana/Documents'],
        },
        github: {
          command: 'npx',
          args: ['-y', '@modelcontextprotocol/server-github'],
          env: { GITHUB_TOKEN: 'keep-me' },
        },
      },
    };
    const originalRaw = `${JSON.stringify(original, null, 2)}\n`;
    fs.writeFileSync(configPath, originalRaw, 'utf8');

    const entry = buildMcpEntry({
      installDir: '/Users/ana/.lexmx-mcp',
      dataDir: '/Users/ana/.lexmx-mcp/data',
      platform: 'darwin',
    });

    const result = upsertConfigFile(configPath, entry, 'json', { dryRun: false });
    assert.equal(result.backupPath, `${configPath}.bak-lexmx`);
    assert.ok(fs.existsSync(result.backupPath), 'backup file should be created');
    assert.equal(fs.readFileSync(result.backupPath, 'utf8'), originalRaw);

    const updated = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    assert.equal(updated.globalShortcut, 'Ctrl+Space');
    assert.deepEqual(updated.mcpServers.filesystem, original.mcpServers.filesystem);
    assert.deepEqual(updated.mcpServers.github, original.mcpServers.github);
    assert.deepEqual(updated.mcpServers.lexmx, entry);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('mergeJsonConfigContent rejects malformed JSON without mutating', () => {
  const entry = buildMcpEntry({
    installDir: '/tmp/lexmx',
    dataDir: '/tmp/lexmx/data',
    platform: 'linux',
  });
  assert.throws(() => mergeJsonConfigContent('{ broken json', entry), /No se pudo parsear/);
});

test('mergeCodexTomlContent and mergeHermesYamlContent preserve existing servers and update idempotently', () => {
  const entry = buildMcpEntry({
    installDir: 'C:\\Users\\Ana\\.lexmx-mcp',
    dataDir: 'C:\\Users\\Ana\\.lexmx-mcp\\data',
    platform: 'win32',
  });

  const existingToml = `model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "other-cmd"\nargs = []\n\n[mcp_servers.lexmx]\ncommand = "/old/path"\nargs = []\n\n[features]\nfoo = true\n`;
  const mergedToml = mergeCodexTomlContent(existingToml, entry);
  assert.ok(mergedToml.includes('[mcp_servers.other]'));
  assert.ok(mergedToml.includes('[features]\nfoo = true'));
  assert.ok(!mergedToml.includes('/old/path'));
  assert.ok(mergedToml.includes('C:\\\\Users\\\\Ana\\\\.lexmx-mcp\\\\venv\\\\Scripts\\\\python.exe'));
  assert.equal((mergedToml.match(/\[mcp_servers\.lexmx\]/g) || []).length, 1);

  const existingYaml = `model: claude\nmcp_servers:\n  existing:\n    command: "/bin/existing"\n  lexmx:\n    command: "/old/lexmx"\n    args:\n      - "old"\nlogging:\n  level: info\n`;
  const mergedYaml = mergeHermesYamlContent(existingYaml, entry);
  assert.ok(mergedYaml.includes('  existing:\n    command: "/bin/existing"'));
  assert.ok(mergedYaml.includes('logging:\n  level: info'));
  assert.ok(!mergedYaml.includes('/old/lexmx'));
  assert.equal((mergedYaml.match(/^\s{2}lexmx:/gm) || []).length, 1);
});

test('configureClients with --all writes all 12 client configs into isolated --config-dir', () => {
  const tmp = makeTempDir();
  try {
    const installDir = path.join(tmp, 'install');
    const dataDir = path.join(installDir, 'data');
    const configDir = path.join(tmp, 'configs');

    const { results, entry } = configureClients({
      clients: ALL_CLIENTS,
      explicitAll: true,
      installDir,
      dataDir,
      platform: process.platform,
      configDir,
      dryRun: false,
    });

    assert.equal(results.length, 12);
    for (const r of results) {
      assert.ok(!r.skipped, `${r.client} should not be skipped when configDir is provided`);
      assert.ok(fs.existsSync(r.filePath), `${r.filePath} should exist`);
      const text = fs.readFileSync(r.filePath, 'utf8');
      if (r.format === 'json') {
        const parsed = JSON.parse(text);
        assert.deepEqual(parsed.mcpServers.lexmx, entry);
      } else if (r.format === 'toml') {
        assert.ok(text.includes('[mcp_servers.lexmx]'));
        assert.ok(text.includes(entry.command));
      } else if (r.format === 'yaml') {
        assert.ok(text.includes('mcp_servers:'));
        assert.ok(text.includes('lexmx:'));
        assert.ok(text.includes(entry.command));
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('copyAppRuntime copies lexmx_mcp and generates permanent launchers', () => {
  const tmp = makeTempDir();
  try {
    const installDir = path.join(tmp, 'perm-lexmx');
    const appDir = path.join(installDir, 'app');
    const dataDir = path.join(installDir, 'data');

    const res = copyAppRuntime(PACKAGE_ROOT, appDir, {
      installDir,
      dataDir,
      platform: 'darwin',
      dryRun: false,
    });

    assert.ok(fs.existsSync(path.join(appDir, 'pyproject.toml')));
    assert.ok(fs.existsSync(path.join(appDir, 'lexmx_mcp', 'server.py')));
    assert.ok(fs.existsSync(path.join(appDir, 'lexmx_mcp', 'engine.py')));
    assert.ok(!fs.existsSync(path.join(appDir, 'lexmx_mcp', '__pycache__')));
    assert.ok(fs.existsSync(res.launcherSh));
    assert.ok(fs.existsSync(res.launcherCmd));

    const shContent = fs.readFileSync(res.launcherSh, 'utf8');
    assert.ok(shContent.includes(path.join(installDir, 'venv', 'bin', 'python')));
    assert.ok(shContent.includes('-m lexmx_mcp.server'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('CLI --help, --version, symlink invocation, and --claude-desktop --sync none --dry-run work cleanly', () => {
  const helpRes = spawnSync(process.execPath, [CLI_PATH, '--help'], { encoding: 'utf8' });
  assert.equal(helpRes.status, 0);
  assert.ok(helpRes.stdout.includes('npx github:Esauromano/lexmx-mcp'));
  assert.ok(helpRes.stdout.includes('--claude-desktop'));
  assert.ok(helpRes.stdout.includes('--dry-run'));

  const verRes = spawnSync(process.execPath, [CLI_PATH, '--version'], { encoding: 'utf8' });
  assert.equal(verRes.status, 0);
  assert.match(verRes.stdout.trim(), /^lexmx-mcp v\d+\.\d+\.\d+$/);

  const tmp = makeTempDir();
  try {
    // Verify symlink invocation (how npx runs .bin/lexmx-mcp)
    const symlinkBin = path.join(tmp, 'lexmx-mcp');
    fs.symlinkSync(CLI_PATH, symlinkBin);
    const symRes = spawnSync(process.execPath, [symlinkBin, '--version'], { encoding: 'utf8' });
    assert.equal(symRes.status, 0);
    assert.match(symRes.stdout.trim(), /^lexmx-mcp v\d+\.\d+\.\d+$/);

    // Verify --claude-desktop --sync none --dry-run does not touch disk
    const dryInstallDir = path.join(tmp, 'should-not-exist-install');
    const dryConfigDir = path.join(tmp, 'should-not-exist-config');
    const dryRes = spawnSync(
      process.execPath,
      [
        CLI_PATH,
        '--claude-desktop',
        '--sync',
        'none',
        '--dry-run',
        '--install-dir',
        dryInstallDir,
        '--config-dir',
        dryConfigDir,
      ],
      { encoding: 'utf8' }
    );
    assert.equal(dryRes.status, 0, dryRes.stderr);
    assert.ok(dryRes.stdout.includes('Simulación (--dry-run'));
    assert.ok(dryRes.stdout.includes('Claude Desktop'));
    assert.ok(dryRes.stdout.includes(path.join(dryInstallDir, 'venv')));
    assert.ok(!fs.existsSync(dryInstallDir), '--dry-run must not create installDir');
    assert.ok(!fs.existsSync(dryConfigDir), '--dry-run must not create configDir');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
