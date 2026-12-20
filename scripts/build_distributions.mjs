#!/usr/bin/env node
/**
 * Construye todos los canales de distribución de LexMX MCP en dist/:
 *  1. Anthropic Desktop Extensions: dist/lexmx-mcp.mcpb y dist/lexmx-mcp.dxt
 *  2. Instalador PowerShell 1-clic + .bat: dist/instalar_lexmx_mcp.ps1, dist/Instalar_LexMX_MCP.bat
 *  3. Inno Setup + script de configuración: dist/LexMX-MCP.iss, dist/configure_claude_exe.ps1
 *  4. Binario Windows x64 (si `bun` está disponible o con --compile-exe): dist/lexmx-mcp-win-x64.exe
 */

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const DXT_DIR = path.join(REPO_ROOT, 'distribution', 'dxt');
const WINDOWS_DIR = path.join(REPO_ROOT, 'distribution', 'windows');
const DIST_DIR = path.join(REPO_ROOT, 'dist');

// ---------------------------------------------------------------------------
// Empaquetador ZIP estándar en Node.js puro (compatible macOS/Linux/Windows)
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createZipBuffer(entries) {
  const localChunks = [];
  const centralChunks = [];
  let offset = 0;

  // Timestamp DOS determinista (2026-01-01 00:00:00)
  const dosTime = 0x0000;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8');
    const rawData = entry.data;
    const compressed = zlib.deflateRawSync(rawData, { level: 9 });
    const useDeflate = compressed.length < rawData.length;
    const method = useDeflate ? 8 : 0;
    const payload = useDeflate ? compressed : rawData;
    const crc = crc32(rawData);

    // Local File Header (30 bytes + name)
    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4); // version needed (2.0)
    lfh.writeUInt16LE(0x0800, 6); // UTF-8 flag
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt16LE(dosTime, 10);
    lfh.writeUInt16LE(dosDate, 12);
    lfh.writeUInt32LE(crc, 14);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(rawData.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    lfh.writeUInt16LE(0, 28); // extra len

    localChunks.push(lfh, nameBuf, payload);

    // Central Directory Header (46 bytes + name)
    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE((3 << 8) | 20, 4); // version made by (UNIX, 2.0)
    cdh.writeUInt16LE(20, 6); // version needed
    cdh.writeUInt16LE(0x0800, 8); // UTF-8 flag
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt16LE(dosTime, 12);
    cdh.writeUInt16LE(dosDate, 14);
    cdh.writeUInt32LE(crc, 16);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(rawData.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt16LE(0, 30); // extra len
    cdh.writeUInt16LE(0, 32); // comment len
    cdh.writeUInt16LE(0, 34); // disk number start
    cdh.writeUInt16LE(0, 36); // internal attrs
    cdh.writeUInt32LE((0o100644 << 16) >>> 0, 38); // external attrs
    cdh.writeUInt32LE(offset, 42);

    centralChunks.push(cdh, nameBuf);
    offset += lfh.length + nameBuf.length + payload.length;
  }

  const centralBuf = Buffer.concat(centralChunks);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // disk with central dir
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20); // comment len

  return Buffer.concat([...localChunks, centralBuf, eocd]);
}

function collectFilesRecursive(baseDir, currentDir = baseDir) {
  const out = [];
  const dirents = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );
  for (const dirent of dirents) {
    if (dirent.name === '.DS_Store' || dirent.name === 'Thumbs.db') continue;
    const fullPath = path.join(currentDir, dirent.name);
    if (dirent.isDirectory()) {
      out.push(...collectFilesRecursive(baseDir, fullPath));
    } else if (dirent.isFile()) {
      const rel = path.relative(baseDir, fullPath).split(path.sep).join('/');
      out.push({ name: rel, fullPath, data: fs.readFileSync(fullPath) });
    }
  }
  return out;
}

function detectBun() {
  const probe = spawnSync('bun', ['--version'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (probe.error || probe.status !== 0) return null;
  return (probe.stdout || '').trim();
}

function main() {
  const args = new Set(process.argv.slice(2));
  const requireExe = args.has('--compile-exe');

  // 1. Validar fuentes DXT
  const manifestPath = path.join(DXT_DIR, 'manifest.json');
  const entryPath = path.join(DXT_DIR, 'dist', 'index.mjs');
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`No se encontró ${manifestPath}`);
  }
  if (!fs.existsSync(entryPath)) {
    throw new Error(`No se encontró ${entryPath}`);
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  if (!manifest.dxt_version || manifest.server?.type !== 'node') {
    throw new Error('manifest.json inválido: se requiere dxt_version y server.type === "node"');
  }

  fs.mkdirSync(DIST_DIR, { recursive: true });

  // 2. Empaquetar .mcpb y .dxt
  const dxtEntries = collectFilesRecursive(DXT_DIR);
  const zipBuf = createZipBuffer(dxtEntries);
  const mcpbPath = path.join(DIST_DIR, 'lexmx-mcp.mcpb');
  const dxtPath = path.join(DIST_DIR, 'lexmx-mcp.dxt');
  fs.writeFileSync(mcpbPath, zipBuf);
  fs.writeFileSync(dxtPath, zipBuf);

  const generated = [mcpbPath, dxtPath];

  // 3. Copiar instaladores de Windows e Inno Setup a dist/
  const windowsArtifacts = [
    'instalar_lexmx_mcp.ps1',
    'Instalar_LexMX_MCP.bat',
    'configure_claude_exe.ps1',
    'LexMX-MCP.iss',
  ];
  for (const fname of windowsArtifacts) {
    const src = path.join(WINDOWS_DIR, fname);
    if (!fs.existsSync(src)) {
      throw new Error(`No se encontró archivo de Windows requerido: ${src}`);
    }
    const dest = path.join(DIST_DIR, fname);
    fs.copyFileSync(src, dest);
    generated.push(dest);
  }

  // 4. Compilar lexmx-mcp-win-x64.exe si Bun está disponible (o si se pidió --compile-exe)
  const bunVer = detectBun();
  const exePath = path.join(DIST_DIR, 'lexmx-mcp-win-x64.exe');
  if (bunVer) {
    console.log(`[build] Bun ${bunVer} detectado. Compilando ${path.basename(exePath)}...`);
    const res = spawnSync(
      'bun',
      ['build', '--compile', '--target=bun-windows-x64', entryPath, '--outfile', exePath],
      { stdio: 'inherit', cwd: REPO_ROOT }
    );
    if (res.error || res.status !== 0) {
      throw new Error(`Falló la compilación de lexmx-mcp-win-x64.exe con Bun (status ${res.status})`);
    }
    generated.push(exePath);
  } else if (requireExe) {
    throw new Error(
      'Se pasó --compile-exe pero `bun` no está instalado en este equipo. Instala Bun (https://bun.sh) o usa el workflow .github/workflows/build-windows-installer.yml.'
    );
  } else {
    console.log(
      '[build] Bun no está instalado localmente; se omite dist/lexmx-mcp-win-x64.exe ' +
      '(usa `--compile-exe` con Bun o el workflow .github/workflows/build-windows-installer.yml).'
    );
  }

  // 5. Reporte final de artefactos y tamaños
  console.log('\n[build] Artefactos generados en dist/:');
  for (const filePath of generated) {
    const size = fs.statSync(filePath).size;
    console.log(`  - ${path.relative(REPO_ROOT, filePath)} (${size} bytes)`);
  }
}

main();
