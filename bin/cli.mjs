#!/usr/bin/env node

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PACKAGE_ROOT = path.resolve(__dirname, '..');

export const ALL_CLIENTS = [
  'claude-desktop',
  'claude-code',
  'cursor',
  'antigravity',
  'antigravity-desktop',
  'gemini',
  'codex',
  'hermes',
  'windsurf',
  'vscode',
  'cline',
  'opencode',
];

const CLIENT_LABELS = {
  'claude-desktop': 'Claude Desktop',
  'claude-code': 'Claude Code CLI',
  cursor: 'Cursor',
  antigravity: 'Antigravity CLI',
  'antigravity-desktop': 'Antigravity Desktop',
  gemini: 'Gemini CLI',
  codex: 'OpenAI Codex CLI',
  hermes: 'Hermes Agent',
  windsurf: 'Windsurf (Cascade)',
  vscode: 'VS Code / GitHub Copilot',
  cline: 'Cline / Roo Code / DeepSeek',
  opencode: 'OpenCode',
};

const VALID_SYNC_KEYWORDS = new Set(['metadata', 'federal', 'guerrero', 'all', 'none']);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,40}$/;

export function getPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'));
    return pkg.version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

export function expandHome(inputPath, homeDir = os.homedir()) {
  if (!inputPath) return inputPath;
  if (inputPath === '~') return homeDir;
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(homeDir, inputPath.slice(2));
  }
  return inputPath;
}

export function formatHelpText(version = getPackageVersion()) {
  return `LexMX MCP — Instalador oficial (v${version})
Servidor jurídico de México en modo consulta remota (cero descargas de bases · 33 jurisdicciones + Tratados DH + Corte IDH + SCJN).

Uso:
  npx github:Esauromano/lexmx-mcp [opciones]
  npx lexmx-mcp [opciones]

Clientes (si no pasas ninguno, configura Claude Desktop automáticamente):
  --claude-desktop      Configura Claude Desktop (opción por defecto)
  --claude-code         Configura Claude Code CLI (~/.claude.json)
  --antigravity         Configura Antigravity CLI (~/.gemini/config/mcp_config.json)
  --antigravity-desktop Configura Antigravity Desktop (~/.gemini/antigravity/mcp_config.json)
  --codex               Configura OpenAI Codex CLI (~/.codex/config.toml)
  --hermes              Configura Hermes Agent (~/.hermes/config.yaml)
  --gemini              Configura Gemini CLI (~/.gemini/settings.json)
  --cursor              Configura Cursor (~/.cursor/mcp.json)
  --windsurf            Configura Windsurf / Cascade (~/.codeium/windsurf/mcp_config.json)
  --vscode              Configura VS Code / GitHub Copilot (~/.vscode/mcp.json)
  --cline / --deepseek  Configura Cline / Roo Code / DeepSeek (~/.cline/cline_mcp_settings.json)
  --opencode            Configura OpenCode (~/.config/opencode/opencode.json)
  --all                 Configura TODOS los clientes soportados (12 agentes)

Opciones:
  --sync <scope>        Por defecto 'none' (solo consulta remota a Hugging Face Space, sin descargas).
                        Opcional solo si deseas copia offline: federal | metadata | guerrero | <estado> | all | none
  --data-dir <ruta>     Carpeta opcional para copias offline (defecto: ~/.lexmx-mcp/data)
  --install-dir <ruta>  Carpeta permanente del runtime (defecto: ~/.lexmx-mcp)
  --config-dir <ruta>   Carpeta alternativa para archivos de configuración (pruebas)

Utilidades:
  --dry-run             Muestra acciones y rutas exactas sin modificar nada
  -v, --version         Muestra la versión del instalador
  -h, --help            Muestra esta ayuda

Ejemplos:
  npx github:Esauromano/lexmx-mcp
  npx github:Esauromano/lexmx-mcp --all
  npx github:Esauromano/lexmx-mcp --cursor --claude-desktop --dry-run
`;
}

export function parseArgs(argv) {
  const args = Array.isArray(argv) ? [...argv] : [];
  const clients = [];
  let explicitAll = false;
  let syncScope = 'none';
  let dataDir = null;
  let installDir = null;
  let configDir = null;
  let dryRun = false;
  let help = false;
  let version = false;

  const addClient = (name) => {
    if (!clients.includes(name)) clients.push(name);
  };

  const readValue = (flag, inlineValue, idx) => {
    if (inlineValue !== undefined) {
      if (!inlineValue) {
        const err = new Error(`La opción ${flag} requiere un valor.`);
        err.code = 'INVALID_ARGS';
        throw err;
      }
      return { value: inlineValue, nextIdx: idx };
    }
    const next = args[idx + 1];
    if (!next || next.startsWith('-')) {
      const err = new Error(`La opción ${flag} requiere un valor.`);
      err.code = 'INVALID_ARGS';
      throw err;
    }
    return { value: next, nextIdx: idx + 1 };
  };

  for (let i = 0; i < args.length; i += 1) {
    const raw = args[i];
    const eqIdx = raw.indexOf('=');
    const flag = eqIdx === -1 ? raw : raw.slice(0, eqIdx);
    const inlineValue = eqIdx === -1 ? undefined : raw.slice(eqIdx + 1);

    switch (flag) {
      case '-h':
      case '--help':
        help = true;
        break;
      case '-v':
      case '--version':
        version = true;
        break;
      case '--dry-run':
        dryRun = true;
        break;
      case '--all':
        explicitAll = true;
        for (const c of ALL_CLIENTS) addClient(c);
        break;
      case '--claude-desktop':
        addClient('claude-desktop');
        break;
      case '--claude-code':
        addClient('claude-code');
        break;
      case '--cursor':
        addClient('cursor');
        break;
      case '--antigravity':
        addClient('antigravity');
        break;
      case '--antigravity-desktop':
        addClient('antigravity-desktop');
        break;
      case '--gemini':
        addClient('gemini');
        break;
      case '--codex':
        addClient('codex');
        break;
      case '--hermes':
        addClient('hermes');
        break;
      case '--windsurf':
        addClient('windsurf');
        break;
      case '--vscode':
        addClient('vscode');
        break;
      case '--cline':
      case '--deepseek':
        addClient('cline');
        break;
      case '--opencode':
        addClient('opencode');
        break;
      case '--sync': {
        const res = readValue('--sync', inlineValue, i);
        syncScope = res.value.trim().toLowerCase();
        i = res.nextIdx;
        break;
      }
      case '--data-dir': {
        const res = readValue('--data-dir', inlineValue, i);
        dataDir = res.value;
        i = res.nextIdx;
        break;
      }
      case '--install-dir': {
        const res = readValue('--install-dir', inlineValue, i);
        installDir = res.value;
        i = res.nextIdx;
        break;
      }
      case '--config-dir': {
        const res = readValue('--config-dir', inlineValue, i);
        configDir = res.value;
        i = res.nextIdx;
        break;
      }
      default: {
        const err = new Error(`Opción desconocida: ${raw}`);
        err.code = 'INVALID_ARGS';
        throw err;
      }
    }
  }

  if (!VALID_SYNC_KEYWORDS.has(syncScope) && !SLUG_RE.test(syncScope)) {
    const err = new Error(
      `Valor inválido para --sync: "${syncScope}". Usa: federal, metadata, guerrero, all, none o un slug estatal (ej. jalisco).`
    );
    err.code = 'INVALID_ARGS';
    throw err;
  }

  const explicitClients = [...clients];
  if (clients.length === 0) {
    clients.push('claude-desktop');
  }

  return {
    clients,
    explicitClients,
    explicitAll,
    syncScope,
    dataDir,
    installDir,
    configDir,
    dryRun,
    help,
    version,
  };
}

export function getVenvPythonPath(installDir, platform = process.platform) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  return platform === 'win32'
    ? p.join(installDir, 'venv', 'Scripts', 'python.exe')
    : p.join(installDir, 'venv', 'bin', 'python');
}

export function buildMcpEntry({ installDir, dataDir, platform = process.platform }) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const appDir = p.join(installDir, 'app');
  const venvPython = getVenvPythonPath(installDir, platform);
  return {
    command: venvPython,
    args: ['-m', 'lexmx_mcp.server'],
    env: {
      LEXMX_DATA_DIR: dataDir,
      PYTHONPATH: appDir,
      PYTHONUNBUFFERED: '1',
    },
  };
}

export function resolveClientConfigPath(
  client,
  {
    platform = process.platform,
    homeDir = os.homedir(),
    appData = process.env.APPDATA || '',
    xdgConfigHome = process.env.XDG_CONFIG_HOME || '',
    configDir = null,
  } = {}
) {
  const p = platform === 'win32' ? path.win32 : path.posix;

  if (configDir) {
    switch (client) {
      case 'claude-desktop':
        return p.join(configDir, 'claude_desktop_config.json');
      case 'claude-code':
        return p.join(configDir, 'claude.json');
      case 'cursor':
        return p.join(configDir, 'cursor', 'mcp.json');
      case 'antigravity':
        return p.join(configDir, 'antigravity', 'mcp_config.json');
      case 'antigravity-desktop':
        return p.join(configDir, 'antigravity-desktop', 'mcp_config.json');
      case 'gemini':
        return p.join(configDir, 'gemini', 'settings.json');
      case 'codex':
        return p.join(configDir, 'codex', 'config.toml');
      case 'hermes':
        return p.join(configDir, 'hermes', 'config.yaml');
      case 'windsurf':
        return p.join(configDir, 'windsurf', 'mcp_config.json');
      case 'vscode':
        return p.join(configDir, 'vscode', 'mcp.json');
      case 'cline':
        return p.join(configDir, 'cline', 'cline_mcp_settings.json');
      case 'opencode':
        return p.join(configDir, 'opencode', 'opencode.json');
      default:
        throw new Error(`Cliente no soportado: ${client}`);
    }
  }

  switch (client) {
    case 'claude-desktop':
      if (platform === 'darwin') {
        return p.join(homeDir, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
      }
      if (platform === 'win32') {
        const roaming = appData || p.join(homeDir, 'AppData', 'Roaming');
        return p.join(roaming, 'Claude', 'claude_desktop_config.json');
      }
      return p.join(xdgConfigHome || p.join(homeDir, '.config'), 'Claude', 'claude_desktop_config.json');
    case 'claude-code':
      return p.join(homeDir, '.claude.json');
    case 'cursor':
      return p.join(homeDir, '.cursor', 'mcp.json');
    case 'antigravity':
      return p.join(homeDir, '.gemini', 'config', 'mcp_config.json');
    case 'antigravity-desktop':
      return p.join(homeDir, '.gemini', 'antigravity', 'mcp_config.json');
    case 'gemini':
      return p.join(homeDir, '.gemini', 'settings.json');
    case 'codex':
      return p.join(homeDir, '.codex', 'config.toml');
    case 'hermes':
      return p.join(homeDir, '.hermes', 'config.yaml');
    case 'windsurf':
      return p.join(homeDir, '.codeium', 'windsurf', 'mcp_config.json');
    case 'vscode':
      return p.join(homeDir, '.vscode', 'mcp.json');
    case 'cline':
      return p.join(homeDir, '.cline', 'cline_mcp_settings.json');
    case 'opencode':
      return p.join(xdgConfigHome || p.join(homeDir, '.config'), 'opencode', 'opencode.json');
    default:
      throw new Error(`Cliente no soportado: ${client}`);
  }
}

export function mergeJsonConfigContent(existingText, entry) {
  let data = {};
  const trimmed = (existingText || '').trim();
  if (trimmed.length > 0) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        data = parsed;
      } else {
        throw new Error('El JSON raíz debe ser un objeto.');
      }
    } catch (err) {
      throw new Error(`No se pudo parsear el archivo JSON existente: ${err.message}`);
    }
  }

  if (!data.mcpServers || typeof data.mcpServers !== 'object' || Array.isArray(data.mcpServers)) {
    data.mcpServers = {};
  }

  data.mcpServers.lexmx = entry;
  return `${JSON.stringify(data, null, 2)}\n`;
}

export function escapeTomlString(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

export function mergeCodexTomlContent(existingText, entry) {
  const argsToml = entry.args.map((a) => `"${escapeTomlString(a)}"`).join(', ');
  const envPairs = Object.entries(entry.env)
    .map(([k, v]) => `${k} = "${escapeTomlString(v)}"`)
    .join(', ');

  const blockLines = [
    '[mcp_servers.lexmx]',
    `command = "${escapeTomlString(entry.command)}"`,
    `args = [${argsToml}]`,
    `env = { ${envPairs} }`,
  ];

  const source = (existingText || '').replace(/\r\n/g, '\n');
  if (!source.trim()) {
    return `${blockLines.join('\n')}\n`;
  }

  const lines = source.split('\n');
  const startIdx = lines.findIndex((l) => /^\s*\[mcp_servers\.lexmx\]\s*(#.*)?$/.test(l));
  if (startIdx !== -1) {
    let endIdx = lines.length;
    for (let i = startIdx + 1; i < lines.length; i += 1) {
      if (/^\s*\[/.test(lines[i]) && !/^\s*\[mcp_servers\.lexmx\./.test(lines[i])) {
        endIdx = i;
        break;
      }
    }
    const replacement = endIdx < lines.length ? [...blockLines, ''] : blockLines;
    lines.splice(startIdx, endIdx - startIdx, ...replacement);
    return `${lines.join('\n').trimEnd()}\n`;
  }

  return `${source.trimEnd()}\n\n${blockLines.join('\n')}\n`;
}

function escapeYamlDoubleQuoted(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function buildHermesLexmxYamlLines(entry, indent = '  ') {
  const i1 = indent;
  const i2 = `${indent}  `;
  const i3 = `${indent}    `;
  return [
    `${i1}lexmx:`,
    `${i2}command: "${escapeYamlDoubleQuoted(entry.command)}"`,
    `${i2}args:`,
    ...entry.args.map((a) => `${i3}- "${escapeYamlDoubleQuoted(a)}"`),
    `${i2}enabled: true`,
    `${i2}lazy: true`,
    `${i2}idle_timeout_seconds: 180`,
    `${i2}timeout: 120`,
    `${i2}env:`,
    ...Object.entries(entry.env).map(([k, v]) => `${i3}${k}: "${escapeYamlDoubleQuoted(v)}"`),
  ];
}

export function mergeHermesYamlContent(existingText, entry) {
  const source = (existingText || '').replace(/\r\n/g, '\n');
  if (!source.trim()) {
    return `mcp_servers:\n${buildHermesLexmxYamlLines(entry, '  ').join('\n')}\n`;
  }

  const lines = source.split('\n');
  const mcpIdx = lines.findIndex((line) => /^mcp_servers\s*:/.test(line));
  if (mcpIdx === -1) {
    return `${source.trimEnd()}\n\nmcp_servers:\n${buildHermesLexmxYamlLines(entry, '  ').join('\n')}\n`;
  }

  let sectionEnd = lines.length;
  for (let i = mcpIdx + 1; i < lines.length; i += 1) {
    if (lines[i].trim() !== '' && !lines[i].startsWith(' ') && !lines[i].startsWith('\t') && !lines[i].startsWith('#')) {
      sectionEnd = i;
      break;
    }
  }

  if (/^mcp_servers\s*:\s*\{\s*\}\s*$/.test(lines[mcpIdx])) {
    lines[mcpIdx] = 'mcp_servers:';
  }

  // Detect indentation of existing child keys under mcp_servers (defaults to 2 spaces)
  let childIndent = '  ';
  for (let i = mcpIdx + 1; i < sectionEnd; i += 1) {
    const m = lines[i].match(/^(\s+)\S/);
    if (m && !lines[i].trim().startsWith('#')) {
      childIndent = m[1];
      break;
    }
  }

  const lexmxLines = buildHermesLexmxYamlLines(entry, childIndent);
  const keyAtIndentRe = new RegExp(`^${childIndent}[^\\s#]`);
  const lexmxKeyRe = new RegExp(`^${childIndent}lexmx\\s*:`);

  let lexmxStart = -1;
  let lexmxEnd = -1;
  for (let i = mcpIdx + 1; i < sectionEnd; i += 1) {
    if (lexmxKeyRe.test(lines[i])) {
      lexmxStart = i;
      lexmxEnd = sectionEnd;
      for (let j = i + 1; j < sectionEnd; j += 1) {
        if (lines[j].trim() !== '' && keyAtIndentRe.test(lines[j])) {
          lexmxEnd = j;
          break;
        }
      }
      break;
    }
  }

  if (lexmxStart !== -1) {
    lines.splice(lexmxStart, lexmxEnd - lexmxStart, ...lexmxLines);
  } else {
    let insertAt = sectionEnd;
    while (insertAt > mcpIdx + 1 && lines[insertAt - 1].trim() === '') {
      insertAt -= 1;
    }
    lines.splice(insertAt, 0, ...lexmxLines);
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

export function upsertConfigFile(filePath, entry, format, { dryRun = false } = {}) {
  const exists = fs.existsSync(filePath);
  const backupPath = exists ? `${filePath}.bak-lexmx` : null;
  const existingText = exists ? fs.readFileSync(filePath, 'utf8') : '';

  let mergedText;
  if (format === 'json') {
    mergedText = mergeJsonConfigContent(existingText, entry);
  } else if (format === 'toml') {
    mergedText = mergeCodexTomlContent(existingText, entry);
  } else if (format === 'yaml') {
    mergedText = mergeHermesYamlContent(existingText, entry);
  } else {
    throw new Error(`Formato de configuración no soportado: ${format}`);
  }

  if (!dryRun) {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (exists) {
      fs.copyFileSync(filePath, backupPath);
    }
    fs.writeFileSync(filePath, mergedText, 'utf8');
  }

  return {
    filePath,
    backupPath,
    existed: exists,
    format,
    contentPreview: mergedText,
  };
}

function shouldSkipCopy(srcPath) {
  const base = path.basename(srcPath);
  if (
    base === '__pycache__' ||
    base === '.DS_Store' ||
    base === '.git' ||
    base === '.venv' ||
    base === 'venv' ||
    base === 'node_modules' ||
    base.endsWith('.pyc') ||
    base.endsWith('.pyo') ||
    base.endsWith('.egg-info')
  ) {
    return true;
  }
  return false;
}

function copyDirFiltered(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const dirent of fs.readdirSync(src, { withFileTypes: true })) {
    const srcChild = path.join(src, dirent.name);
    if (shouldSkipCopy(srcChild)) continue;
    const destChild = path.join(dest, dirent.name);
    if (dirent.isDirectory()) {
      copyDirFiltered(srcChild, destChild);
    } else if (dirent.isFile()) {
      fs.copyFileSync(srcChild, destChild);
    }
  }
}

export function generateShellLauncher({ venvPython, appDir, dataDir }) {
  const esc = (s) => String(s).replace(/'/g, "'\\''");
  return `#!/usr/bin/env bash
set -euo pipefail

export PYTHONPATH='${esc(appDir)}'${'${PYTHONPATH:+:${PYTHONPATH}}'}
export PYTHONUNBUFFERED=1
export LEXMX_DATA_DIR="\${LEXMX_DATA_DIR:-${esc(dataDir)}}"

exec '${esc(venvPython)}' -m lexmx_mcp.server "$@"
`;
}

export function generateCmdLauncher({ venvPython, appDir, dataDir }) {
  return `@echo off\r\nsetlocal\r\nset "PYTHONPATH=${appDir};%PYTHONPATH%"\r\nset "PYTHONUNBUFFERED=1"\r\nif "%LEXMX_DATA_DIR%"=="" set "LEXMX_DATA_DIR=${dataDir}"\r\n"${venvPython}" -m lexmx_mcp.server %*\r\n`;
}

export function copyAppRuntime(
  packageRoot,
  appDir,
  { installDir, dataDir, platform = process.platform, dryRun = false } = {}
) {
  const srcPkg = path.join(packageRoot, 'lexmx_mcp');
  const srcPyproject = path.join(packageRoot, 'pyproject.toml');
  if (!fs.existsSync(srcPkg) || !fs.existsSync(srcPyproject)) {
    throw new Error(
      `No se encontraron los archivos fuente de LexMX en ${packageRoot} (falta lexmx_mcp/ o pyproject.toml).`
    );
  }

  const venvPython = getVenvPythonPath(installDir, platform);
  const launcherSh = path.join(appDir, 'launcher_mcp.sh');
  const launcherCmd = path.join(appDir, 'launcher_mcp.cmd');

  if (!dryRun) {
    fs.mkdirSync(appDir, { recursive: true });

    const destPkg = path.join(appDir, 'lexmx_mcp');
    if (path.resolve(srcPkg) !== path.resolve(destPkg) && fs.existsSync(destPkg)) {
      fs.rmSync(destPkg, { recursive: true, force: true });
    }
    copyDirFiltered(srcPkg, destPkg);

    if (path.resolve(srcPyproject) !== path.resolve(path.join(appDir, 'pyproject.toml'))) {
      fs.copyFileSync(srcPyproject, path.join(appDir, 'pyproject.toml'));
    }

    for (const optionalFile of ['README.md']) {
      const srcOpt = path.join(packageRoot, optionalFile);
      const destOpt = path.join(appDir, optionalFile);
      if (fs.existsSync(srcOpt) && path.resolve(srcOpt) !== path.resolve(destOpt)) {
        fs.copyFileSync(srcOpt, destOpt);
      }
    }

    const srcConfigs = path.join(packageRoot, 'configs');
    const destConfigs = path.join(appDir, 'configs');
    if (fs.existsSync(srcConfigs) && path.resolve(srcConfigs) !== path.resolve(destConfigs)) {
      copyDirFiltered(srcConfigs, destConfigs);
    }

    fs.writeFileSync(launcherSh, generateShellLauncher({ venvPython, appDir, dataDir }), 'utf8');
    if (platform !== 'win32') {
      fs.chmodSync(launcherSh, 0o755);
    }
    fs.writeFileSync(launcherCmd, generateCmdLauncher({ venvPython, appDir, dataDir }), 'utf8');
  }

  return { appDir, launcherSh, launcherCmd };
}

function runProbe(cmd, args) {
  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  if (res.error || res.status !== 0) return null;
  return (res.stdout || res.stderr || '').trim();
}

export function detectPythonRuntime({ platform = process.platform, homeDir = os.homedir() } = {}) {
  const uvCandidates = ['uv'];
  if (platform === 'win32') {
    uvCandidates.push(
      path.win32.join(homeDir, '.local', 'bin', 'uv.exe'),
      path.win32.join(homeDir, '.cargo', 'bin', 'uv.exe')
    );
  } else {
    uvCandidates.push(
      path.posix.join(homeDir, '.local', 'bin', 'uv'),
      path.posix.join(homeDir, '.cargo', 'bin', 'uv'),
      '/opt/homebrew/bin/uv',
      '/usr/local/bin/uv'
    );
  }

  for (const candidate of uvCandidates) {
    if (candidate !== 'uv' && !fs.existsSync(candidate)) continue;
    const out = runProbe(candidate, ['--version']);
    if (out) {
      return { kind: 'uv', command: candidate, args: [], version: out };
    }
  }

  const pyCandidates =
    platform === 'win32'
      ? [
          { command: 'py', args: ['-3'] },
          { command: 'python', args: [] },
          { command: 'python3', args: [] },
        ]
      : [
          { command: 'python3', args: [] },
          { command: 'python', args: [] },
        ];

  for (const cand of pyCandidates) {
    const out = runProbe(cand.command, [
      ...cand.args,
      '-c',
      'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}")',
    ]);
    if (!out) continue;
    const [majorStr, minorStr] = out.split('.');
    const major = Number(majorStr);
    const minor = Number(minorStr);
    if (major > 3 || (major === 3 && minor >= 10)) {
      return {
        kind: 'python',
        command: cand.command,
        args: cand.args,
        version: `Python ${out}`,
      };
    }
  }

  return null;
}

function runStepOrThrow(cmd, args, { env = process.env, cwd = undefined, label }) {
  const res = spawnSync(cmd, args, {
    stdio: 'inherit',
    env,
    cwd,
    windowsHide: true,
  });
  if (res.error) {
    throw new Error(`Error al ejecutar ${label} (${cmd}): ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`Falló ${label} (código de salida ${res.status}).`);
  }
}

export function installPythonEnv({ appDir, venvDir, platform = process.platform, runtime, dryRun = false }) {
  const venvPython = getVenvPythonPath(path.dirname(venvDir), platform);
  if (dryRun) {
    return { venvDir, venvPython, method: runtime ? runtime.kind : 'none' };
  }

  if (!runtime) {
    throw new Error(
      [
        'No se encontró uv ni Python 3.10+ en tu sistema.',
        'Instala cualquiera de los dos y vuelve a ejecutar este comando:',
        '  • uv (recomendado, rápido): https://docs.astral.sh/uv/getting-started/installation/',
        '  • Python 3.10+: https://www.python.org/downloads/',
      ].join('\n')
    );
  }

  if (runtime.kind === 'uv') {
    runStepOrThrow(runtime.command, ['venv', venvDir, '--allow-existing', '--python', '>=3.10'], {
      cwd: appDir,
      label: 'creación de entorno virtual con uv',
    });
    runStepOrThrow(runtime.command, ['pip', 'install', '--python', venvPython, appDir], {
      cwd: appDir,
      label: 'instalación de lexmx-mcp con uv',
    });
  } else {
    runStepOrThrow(runtime.command, [...runtime.args, '-m', 'venv', venvDir], {
      cwd: appDir,
      label: 'creación de entorno virtual Python',
    });
    // Upgrade pip best-effort (do not fail offline if pip is already usable)
    spawnSync(venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip', '-q'], {
      cwd: appDir,
      stdio: 'ignore',
      windowsHide: true,
    });
    runStepOrThrow(venvPython, ['-m', 'pip', 'install', appDir], {
      cwd: appDir,
      label: 'instalación de lexmx-mcp con pip',
    });
  }

  return { venvDir, venvPython, method: runtime.kind };
}

export function syncCorpus({ venvPython, appDir, dataDir, syncScope, dryRun = false }) {
  if (syncScope === 'none') {
    return { skipped: true, syncScope };
  }
  if (dryRun) {
    return { skipped: false, dryRun: true, syncScope, dataDir };
  }

  fs.mkdirSync(dataDir, { recursive: true });
  const pyCode = [
    'import json, sys',
    'from pathlib import Path',
    'from lexmx_mcp.engine import LexMxEngine',
    'eng = LexMxEngine(Path(sys.argv[1]))',
    'res = eng.sync_corpus(sys.argv[2])',
    'print(json.dumps({',
    '  "synced_scope": res.get("synced_scope"),',
    '  "data_dir": res.get("data_dir"),',
    '  "total_articulos_locales": res.get("total_articulos_locales", 0),',
    '  "jurisdicciones": len(res.get("indexed_jurisdictions", [])),',
    '}, ensure_ascii=False))',
  ].join('\n');

  const env = {
    ...process.env,
    LEXMX_DATA_DIR: dataDir,
    PYTHONPATH: appDir,
    PYTHONUNBUFFERED: '1',
  };

  const res = spawnSync(venvPython, ['-c', pyCode, dataDir, syncScope], {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  });

  if (res.error) {
    throw new Error(`Error al sincronizar el corpus: ${res.error.message}`);
  }
  if (res.status !== 0) {
    throw new Error(`La descarga del corpus (scope=${syncScope}) falló con código ${res.status}.`);
  }

  const lines = (res.stdout || '').trim().split('\n').filter(Boolean);
  let summary = null;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      summary = JSON.parse(lines[i]);
      break;
    } catch {
      // ignore non-JSON log lines
    }
  }
  return { skipped: false, syncScope, dataDir, summary };
}

export function configureClients({
  clients,
  explicitAll = false,
  installDir,
  dataDir,
  platform = process.platform,
  homeDir = os.homedir(),
  appData = process.env.APPDATA || '',
  xdgConfigHome = process.env.XDG_CONFIG_HOME || '',
  configDir = null,
  dryRun = false,
}) {
  const entry = buildMcpEntry({ installDir, dataDir, platform });
  const results = [];

  for (const client of clients) {
    const filePath = resolveClientConfigPath(client, {
      platform,
      homeDir,
      appData,
      xdgConfigHome,
      configDir,
    });

    if (client === 'codex') {
      const res = upsertConfigFile(filePath, entry, 'toml', { dryRun });
      results.push({ client, label: CLIENT_LABELS[client], ...res });
    } else if (client === 'hermes') {
      // In --all mode on a machine without Hermes installed (and no custom --config-dir),
      // skip creating ~/.hermes/config.yaml if it does not exist yet.
      if (explicitAll && !configDir && !fs.existsSync(filePath)) {
        results.push({
          client,
          label: CLIENT_LABELS[client],
          filePath,
          skipped: true,
          reason: 'Hermes no detectado (~/.hermes/config.yaml no existe)',
        });
        continue;
      }
      const res = upsertConfigFile(filePath, entry, 'yaml', { dryRun });
      results.push({ client, label: CLIENT_LABELS[client], ...res });
    } else {
      const res = upsertConfigFile(filePath, entry, 'json', { dryRun });
      results.push({ client, label: CLIENT_LABELS[client], ...res });
    }
  }

  return { entry, results };
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const version = getPackageVersion();
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    console.error(`Error: ${err.message}\n`);
    console.error('Usa --help para ver las opciones disponibles.');
    return 1;
  }

  if (opts.help) {
    console.log(formatHelpText(version));
    return 0;
  }

  if (opts.version) {
    console.log(`lexmx-mcp v${version}`);
    return 0;
  }

  const platform = process.platform;
  const homeDir = os.homedir();
  const installDir = path.resolve(
    opts.installDir ? expandHome(opts.installDir, homeDir) : path.join(homeDir, '.lexmx-mcp')
  );
  const appDir = path.join(installDir, 'app');
  const venvDir = path.join(installDir, 'venv');
  const dataDir = path.resolve(
    opts.dataDir
      ? expandHome(opts.dataDir, homeDir)
      : opts.installDir
        ? path.join(installDir, 'data')
        : env.LEXMX_DATA_DIR
          ? expandHome(env.LEXMX_DATA_DIR, homeDir)
          : env.LEXGRO_DATA_DIR
            ? expandHome(env.LEXGRO_DATA_DIR, homeDir)
            : path.join(installDir, 'data')
  );
  const configDir = opts.configDir ? path.resolve(expandHome(opts.configDir, homeDir)) : null;

  const runtime = detectPythonRuntime({ platform, homeDir });
  const entry = buildMcpEntry({ installDir, dataDir, platform });

  if (opts.dryRun) {
    console.log(`LexMX MCP v${version} — Simulación (--dry-run, no se modificará ningún archivo)\n`);
    console.log(`  Origen del paquete : ${PACKAGE_ROOT}`);
    console.log(`  Directorio runtime : ${installDir}`);
    console.log(`  App permanente     : ${appDir}`);
    console.log(`  Entorno virtual    : ${venvDir}`);
    console.log(`  Corpus SQLite      : ${dataDir}`);
    console.log(`  Sincronización     : --sync ${opts.syncScope}`);
    console.log(
      `  Runtime Python     : ${runtime ? `${runtime.kind} (${runtime.version})` : 'NO DETECTADO (requiere uv o Python 3.10+)'}`
    );
    console.log('');
    console.log('  Clientes a configurar:');
    const { results } = configureClients({
      clients: opts.clients,
      explicitAll: opts.explicitAll,
      installDir,
      dataDir,
      platform,
      homeDir,
      appData: env.APPDATA || '',
      xdgConfigHome: env.XDG_CONFIG_HOME || '',
      configDir,
      dryRun: true,
    });
    for (const r of results) {
      if (r.skipped) {
        console.log(`    - ${r.label}: omitido (${r.reason})`);
      } else {
        const bakNote = r.backupPath ? ` [respaldo previo -> ${r.backupPath}]` : ' [archivo nuevo]';
        console.log(`    - ${r.label}: ${r.filePath}${bakNote}`);
      }
    }
    console.log('\n  Entrada MCP que se registrará como "lexmx":');
    console.log(
      JSON.stringify({ lexmx: entry }, null, 2)
        .split('\n')
        .map((l) => `    ${l}`)
        .join('\n')
    );
    return 0;
  }

  console.log(`\n⚖️  Instalando LexMX MCP v${version} en ${installDir}\n`);

  try {
    console.log(`[1/4] Copiando runtime permanente en ${appDir} ...`);
    copyAppRuntime(PACKAGE_ROOT, appDir, { installDir, dataDir, platform, dryRun: false });

    console.log(
      `[2/4] Creando entorno virtual aislado en ${venvDir} (${runtime ? `${runtime.kind}: ${runtime.version}` : 'sin runtime'}) ...`
    );
    const { venvPython } = installPythonEnv({ appDir, venvDir, platform, runtime, dryRun: false });

    if (opts.syncScope === 'none') {
      console.log('[3/4] Saltando descarga de corpus (--sync none).');
    } else {
      console.log(`[3/4] Sincronizando corpus LexMX (scope=${opts.syncScope}) en ${dataDir} ...`);
      const syncRes = syncCorpus({ venvPython, appDir, dataDir, syncScope: opts.syncScope, dryRun: false });
      if (syncRes.summary) {
        console.log(
          `      ✓ Corpus listo: ${syncRes.summary.jurisdicciones} jurisdicción(es) indexadas · ${syncRes.summary.total_articulos_locales} artículos locales`
        );
      }
    }

    console.log(
      `[4/4] Configurando cliente(s): ${opts.clients.map((c) => CLIENT_LABELS[c]).join(', ')} ...`
    );
    const { results } = configureClients({
      clients: opts.clients,
      explicitAll: opts.explicitAll,
      installDir,
      dataDir,
      platform,
      homeDir,
      appData: env.APPDATA || '',
      xdgConfigHome: env.XDG_CONFIG_HOME || '',
      configDir,
      dryRun: false,
    });

    for (const r of results) {
      if (r.skipped) {
        console.log(`      • ${r.label}: omitido (${r.reason})`);
      } else if (r.backupPath) {
        console.log(`      ✓ ${r.label}: ${r.filePath} (respaldo en ${path.basename(r.backupPath)})`);
      } else {
        console.log(`      ✓ ${r.label}: ${r.filePath}`);
      }
    }

    console.log('\n✅ ¡Listo! LexMX MCP quedó instalado y configurado.');
    console.log(`   • Runtime permanente : ${installDir}`);
    console.log(`   • Datos locales      : ${dataDir}`);
    console.log('\n👉 Siguiente paso:');
    if (opts.clients.includes('claude-desktop')) {
      console.log('   Reinicia Claude Desktop por completo (cierra la app y vuélvela a abrir)');
      console.log('   para activar las herramientas jurídicas de LexMX.');
    } else {
      console.log('   Reinicia o abre una nueva sesión en tu cliente IA para activar LexMX MCP.');
    }

    console.log('\n💬 3 consultas de ejemplo que puedes probar de inmediato:');
    console.log(
      '   1. "Busca en la Ley Federal del Trabajo los artículos sobre indemnización por despido injustificado y verifica todas las citas."'
    );
    console.log(
      '   2. "Revisa con lexmx_check_invalidez qué artículos federales tienen invalidez declarada por la SCJN en materia penal o fiscal."'
    );
    console.log(
      '   3. "Consulta la Constitución Política sobre amparo directo y usa lexmx_get_article para mostrarme el texto íntegro del artículo 107."'
    );
    console.log('');
    return 0;
  } catch (err) {
    console.error(`\n❌ Error durante la instalación: ${err.message}\n`);
    return 1;
  }
}

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);
  } catch {
    return path.resolve(process.argv[1]) === __filename;
  }
}

if (isDirectInvocation()) {
  const exitCode = main(process.argv.slice(2), process.env);
  process.exit(exitCode);
}
