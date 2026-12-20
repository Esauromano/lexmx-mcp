import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const DIST_DIR = path.join(REPO_ROOT, 'dist');
const DXT_DIR = path.join(REPO_ROOT, 'distribution', 'dxt');
const WIN_DIR = path.join(REPO_ROOT, 'distribution', 'windows');
const WORKFLOW_PATH = path.join(REPO_ROOT, 'distribution', 'ci', 'build-windows-installer.yml');
const DXT_SERVER_ENTRY = path.join(DXT_DIR, 'dist', 'index.mjs');
const REAL_CORPUS_DIR = process.env.LEXMX_TEST_CORPUS_DIR || '';

const EXPECTED_TOOLS = [
  'lexmx_status',
  'lexmx_list_jurisdictions',
  'lexmx_search',
  'lexmx_list_norms',
  'lexmx_get_article',
  'lexmx_check_invalidez',
  'lexmx_verify_citations',
];

// ---------------------------------------------------------------------------
// Lector mínimo de ZIP (funciona en macOS, Linux y Windows sin binarios extra)
// ---------------------------------------------------------------------------

function readZipEntries(zipPath) {
  const buf = fs.readFileSync(zipPath);
  assert.ok(buf.length >= 22, 'Archivo ZIP demasiado pequeño');
  assert.equal(buf.readUInt32LE(0), 0x04034b50, 'Firma Local File Header ZIP inválida');

  // Localizar End of Central Directory (0x06054b50)
  let eocdPos = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  assert.ok(eocdPos >= 0, 'No se encontró registro EOCD en el ZIP');

  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);

  const entries = new Map();
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50, 'Firma Central Directory inválida');
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOffset = buf.readUInt32LE(pos + 42);

    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;

    assert.equal(buf.readUInt32LE(localOffset), 0x04034b50, `LFH inválido para ${name}`);
    const lfhNameLen = buf.readUInt16LE(localOffset + 26);
    const lfhExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + lfhNameLen + lfhExtraLen;
    const rawSlice = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 8 ? zlib.inflateRawSync(rawSlice) : rawSlice;
    entries.set(name, data);
  }
  return entries;
}

// ---------------------------------------------------------------------------
// Fixture SQLite FTS5 de respaldo (usado cuando no se define LEXMX_TEST_CORPUS_DIR)
// ---------------------------------------------------------------------------

async function resolveTestDataDir() {
  if (fs.existsSync(path.join(REAL_CORPUS_DIR, 'jurisdicciones', 'federal', 'corpus.db'))) {
    return { dataDir: REAL_CORPUS_DIR, cleanup: () => {}, isRealCorpus: true };
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lexmx-dist-test-'));
  const fedDir = path.join(tmpRoot, 'jurisdicciones', 'federal');
  fs.mkdirSync(fedDir, { recursive: true });
  const dbPath = path.join(fedDir, 'corpus.db');

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE normas (
      archivo TEXT PRIMARY KEY,
      jurisdiccion TEXT NOT NULL,
      titulo TEXT NOT NULL,
      clasificacion TEXT NOT NULL,
      anio TEXT NOT NULL,
      ambito TEXT NOT NULL,
      vigencia TEXT NOT NULL,
      total_paginas INTEGER NOT NULL,
      sha256 TEXT NOT NULL,
      indexed_at TEXT NOT NULL
    );
    CREATE TABLE articulos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      archivo TEXT NOT NULL,
      jurisdiccion TEXT NOT NULL,
      titulo TEXT NOT NULL,
      clasificacion TEXT NOT NULL,
      anio TEXT NOT NULL,
      ambito TEXT NOT NULL,
      vigencia TEXT NOT NULL,
      pagina INTEGER NOT NULL,
      orden INTEGER NOT NULL,
      articulo_ref TEXT NOT NULL,
      texto TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE articulos_fts USING fts5(
      titulo, articulo_ref, archivo, texto,
      content='articulos', content_rowid='id',
      tokenize='unicode61 remove_diacritics 2'
    );
    INSERT INTO normas VALUES (
      'LFT.pdf', 'federal', 'Ley Federal del Trabajo', 'Ley Federal',
      '2025', 'Federal', 'Vigente', 300, 'abc123', '2026-01-01'
    );
    INSERT INTO articulos (archivo, jurisdiccion, titulo, clasificacion, anio, ambito, vigencia, pagina, orden, articulo_ref, texto)
    VALUES (
      'LFT.pdf', 'federal', 'Ley Federal del Trabajo', 'Ley Federal',
      '2025', 'Federal', 'Vigente', 18, 1, 'Artículo 48',
      'Artículo 48.- El trabajador podrá solicitar ante la Autoridad Conciliadora o el Tribunal que se le reinstale o que se le indemnice con el importe de tres meses de salario por despido injustificado.'
    );
    INSERT INTO articulos_fts(rowid, titulo, articulo_ref, archivo, texto)
    SELECT id, titulo, articulo_ref, archivo, texto FROM articulos;
  `);
  db.close();

  fs.writeFileSync(
    path.join(tmpRoot, 'scjn_federal_enriched.json'),
    JSON.stringify([
      {
        tipo_invalidez: 'Inválido por SCJN',
        norma_titulo: 'Ley Federal de Ejemplo',
        cambio_o_expediente: 'Acción de Inconstitucionalidad 1/2025',
        motivo_resumen: 'Resolución de prueba',
      },
    ]),
    'utf8'
  );

  return {
    dataDir: tmpRoot,
    cleanup: () => fs.rmSync(tmpRoot, { recursive: true, force: true }),
    isRealCorpus: false,
  };
}

// ---------------------------------------------------------------------------
// Cliente JSON-RPC 2.0 sobre stdio para pruebas E2E del servidor MCP
// ---------------------------------------------------------------------------

function createMcpStdioClient(scriptPath, envOverrides = {}) {
  const child = spawn(process.execPath, [scriptPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...envOverrides },
  });

  const stderrChunks = [];
  child.stderr.on('data', (chunk) => stderrChunks.push(chunk.toString('utf8')));

  const pending = new Map();
  let nextId = 1;

  const rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (Object.prototype.hasOwnProperty.call(parsed, 'id') && pending.has(parsed.id)) {
      const { resolve, timer } = pending.get(parsed.id);
      clearTimeout(timer);
      pending.delete(parsed.id);
      resolve(parsed);
    }
  });

  function request(method, params = {}, timeoutMs = 15000) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout esperando respuesta MCP para ${method}. stderr: ${stderrChunks.join('')}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  function notify(method, params = {}) {
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async function close() {
    rl.close();
    if (!child.killed && child.exitCode === null) {
      child.stdin.end();
      await new Promise((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            child.kill('SIGTERM');
          } catch {
            // ignorar
          }
          resolve();
        }, 3000);
        child.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
      });
    }
  }

  return { request, notify, close, getStderr: () => stderrChunks.join('') };
}

// ---------------------------------------------------------------------------
// Suites de pruebas
// ---------------------------------------------------------------------------

describe('Opción 1: Anthropic Desktop Extensions (.mcpb y .dxt)', () => {
  it('genera archivos ZIP válidos en dist/lexmx-mcp.mcpb y dist/lexmx-mcp.dxt con manifest.json y dist/index.mjs', () => {
    const mcpbPath = path.join(DIST_DIR, 'lexmx-mcp.mcpb');
    const dxtPath = path.join(DIST_DIR, 'lexmx-mcp.dxt');

    assert.ok(fs.existsSync(mcpbPath), 'Falta dist/lexmx-mcp.mcpb');
    assert.ok(fs.existsSync(dxtPath), 'Falta dist/lexmx-mcp.dxt');

    const mcpbBuf = fs.readFileSync(mcpbPath);
    const dxtBuf = fs.readFileSync(dxtPath);
    assert.ok(mcpbBuf.length > 1000, 'lexmx-mcp.mcpb demasiado pequeño');
    assert.deepEqual(mcpbBuf, dxtBuf, 'lexmx-mcp.mcpb y lexmx-mcp.dxt deben ser idénticos');

    // Validar integridad con unzip -t si está instalado en el sistema
    const unzipCheck = spawnSync('unzip', ['-t', mcpbPath], { encoding: 'utf8' });
    if (!unzipCheck.error) {
      assert.equal(unzipCheck.status, 0, `unzip -t falló: ${unzipCheck.stderr || unzipCheck.stdout}`);
    }

    const entries = readZipEntries(mcpbPath);
    assert.ok(entries.has('manifest.json'), 'Falta manifest.json en la raíz del paquete');
    assert.ok(entries.has('dist/index.mjs'), 'Falta dist/index.mjs dentro del paquete');

    const manifest = JSON.parse(entries.get('manifest.json').toString('utf8'));
    assert.equal(manifest.dxt_version, '0.1');
    assert.equal(manifest.name, 'lexmx-mcp');
    assert.equal(manifest.version, '1.2.0');
    assert.equal(manifest.server?.type, 'node');
    assert.equal(manifest.server?.entry_point, 'dist/index.mjs');
    assert.equal(manifest.server?.mcp_config?.command, 'node');
    assert.deepEqual(manifest.server?.mcp_config?.args, ['${__dirname}/dist/index.mjs']);
    assert.ok(Array.isArray(manifest.tools), 'manifest.tools debe ser un arreglo');
    assert.deepEqual(
      manifest.tools.map((t) => t.name),
      EXPECTED_TOOLS
    );

    const packagedIndex = entries.get('dist/index.mjs').toString('utf8');
    const sourceIndex = fs.readFileSync(DXT_SERVER_ENTRY, 'utf8');
    assert.equal(packagedIndex, sourceIndex, 'dist/index.mjs empaquetado debe coincidir con el código fuente');
    assert.ok(!packagedIndex.includes("import fs from 'node:fs'"), 'El cliente remoto no debe escribir en disco');
    assert.ok(!packagedIndex.includes('node:sqlite'), 'El cliente remoto no debe requerir Node 22.5 (node:sqlite)');
    assert.ok(!packagedIndex.includes('lexmx_sync_corpus'), 'No debe exponer descarga de bases locales');
  });

  it('ejecuta el servidor MCP pure-Node.js sobre stdio real en modo consulta remota sin descargas', async () => {
    const sampleHit = {
      article_id: 1,
      citation_tag: '[LFT.pdf · Artículo 48 · p.18]',
      jurisdiccion: 'federal',
      jurisdiccion_label: 'Federación (México)',
      archivo: 'LFT.pdf',
      titulo: 'Ley Federal del Trabajo',
      clasificacion: 'Ley Federal',
      anio: '2025',
      ambito: 'Federal',
      vigencia: 'Vigente',
      articulo_ref: 'Artículo 48',
      pagina: 18,
      score: 0.99,
      pdf_url: 'https://esauromano-lexmx.hf.space/pdf/federal/LFT.pdf#page=18',
      official_source_url: 'https://www.diputados.gob.mx/LeyesBiblio/pdf/LFT.pdf',
      texto: 'Artículo 48.- El trabajador podrá solicitar ante la Autoridad Conciliadora o el Tribunal que se le reinstale o que se le indemnice con el importe de tres meses de salario por despido injustificado.',
    };

    const mockServer = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const tname = body.params?.name;
        let payload = {};
        if (tname === 'lexmx_status') {
          payload = {
            server: 'lexmx-mcp',
            version: '1.2.0',
            source: 'hf_space_live',
            jurisdictions_indexed_count: 37,
            jurisdictions_total_catalog: 37,
            total_articulos_indexed: 232480,
          };
        } else if (tname === 'lexmx_list_jurisdictions') {
          payload = {
            source: 'hf_space_live',
            count: 7,
            jurisdictions: [
              { slug: 'federal', indexed: true },
              { slug: 'guerrero', indexed: true },
              { slug: 'ciudad-de-mexico', indexed: true },
              { slug: 'municipales', indexed: true },
              { slug: 'tratados-internacionales', indexed: true },
              { slug: 'corte-idh', indexed: true },
              { slug: 'jurisprudencia-scjn', indexed: true },
            ],
          };
        } else if (tname === 'lexmx_search') {
          payload = { source: 'hf_space_live', total_hits: 1, hits: [sampleHit], invalidity_alerts: [] };
        } else if (tname === 'lexmx_list_norms') {
          payload = { source: 'hf_space_live', total_matching: 1, returned: 1, normas: [{ archivo: 'LFT.pdf', titulo: 'Ley Federal del Trabajo' }] };
        } else if (tname === 'lexmx_get_article') {
          payload = { source: 'hf_space_live', count: 1, articles: [sampleHit] };
        } else if (tname === 'lexmx_check_invalidez') {
          payload = { source: 'hf_space_live', local_registry_count: 1, local_registry: [], scjn_federal_count: 1, scjn_federal: [] };
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: { content: [{ type: 'text', text: JSON.stringify(payload) }], isError: false },
          })
        );
      });
    });

    await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
    const port = mockServer.address().port;
    const client = createMcpStdioClient(DXT_SERVER_ENTRY, {
      LEXMX_REMOTE_URL: `http://127.0.0.1:${port}/api/mcp`,
    });

    try {
      // 1. initialize
      const initRes = await client.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'lexmx-test-runner', version: '1.0.0' },
      });
      assert.equal(initRes.jsonrpc, '2.0');
      assert.equal(initRes.result?.serverInfo?.name, 'lexmx-mcp');
      assert.equal(initRes.result?.serverInfo?.version, '1.2.0');
      assert.equal(initRes.result?.protocolVersion, '2024-11-05');
      assert.ok(initRes.result?.capabilities?.tools, 'Debe anunciar capabilities.tools');

      // 2. notifications/initialized + ping
      client.notify('notifications/initialized', {});
      const pingRes = await client.request('ping', {});
      assert.deepEqual(pingRes.result, {});

      // 3. tools/list (7 herramientas exactas de solo consulta)
      const listRes = await client.request('tools/list', {});
      const toolNames = (listRes.result?.tools || []).map((t) => t.name);
      assert.deepEqual(toolNames, EXPECTED_TOOLS);

      // 4. lexmx_status remoto
      const statusRes = await client.request('tools/call', { name: 'lexmx_status', arguments: {} });
      assert.equal(statusRes.result?.isError, false);
      const statusData = JSON.parse(statusRes.result.content[0].text);
      assert.equal(statusData.server, 'lexmx-mcp');
      assert.equal(statusData.source, 'hf_space_live');
      assert.ok(statusData.total_articulos_indexed > 0);

      // 5. lexmx_list_jurisdictions remoto
      const jurRes = await client.request('tools/call', {
        name: 'lexmx_list_jurisdictions',
        arguments: { only_indexed: false },
      });
      const jurData = JSON.parse(jurRes.result.content[0].text);
      const slugs = new Set((jurData.jurisdictions || jurData.jurisdicciones).map((j) => j.slug));
      for (const requiredSlug of [
        'federal',
        'guerrero',
        'ciudad-de-mexico',
        'municipales',
        'tratados-internacionales',
        'corte-idh',
        'jurisprudencia-scjn',
      ]) {
        assert.ok(slugs.has(requiredSlug), `Falta jurisdicción '${requiredSlug}' en catálogo`);
      }

      // 6. lexmx_search remoto
      const searchRes = await client.request('tools/call', {
        name: 'lexmx_search',
        arguments: {
          question: 'despido injustificado indemnización LFT',
          jurisdiccion: 'federal',
          top_k: 5,
        },
      });
      assert.equal(searchRes.result?.isError, false);
      const searchData = JSON.parse(searchRes.result.content[0].text);
      assert.equal(searchData.source, 'hf_space_live');
      assert.ok(searchData.total_hits >= 1);
      const firstHit = searchData.hits[0];
      assert.ok(firstHit.citation_tag.startsWith('[') && firstHit.citation_tag.endsWith(']'));
      assert.ok(firstHit.official_source_url.startsWith('https://'));

      // 7. lexmx_list_norms y lexmx_get_article remotos
      const normsRes = await client.request('tools/call', {
        name: 'lexmx_list_norms',
        arguments: { jurisdiccion: 'federal', query: 'trabajo', limit: 10 },
      });
      const normsData = JSON.parse(normsRes.result.content[0].text);
      assert.ok(normsData.total_matching >= 1);

      const artRes = await client.request('tools/call', {
        name: 'lexmx_get_article',
        arguments: {
          jurisdiccion: 'federal',
          archivo_or_titulo: firstHit.archivo,
          articulo_ref: firstHit.articulo_ref,
          limit: 3,
        },
      });
      const artData = JSON.parse(artRes.result.content[0].text);
      assert.ok(artData.count >= 1);

      // 8. lexmx_check_invalidez remoto
      const invRes = await client.request('tools/call', {
        name: 'lexmx_check_invalidez',
        arguments: { tipo: 'all', limit: 10 },
      });
      const invData = JSON.parse(invRes.result.content[0].text);
      assert.equal(typeof invData.local_registry_count, 'number');
      assert.equal(typeof invData.scjn_federal_count, 'number');

      // 9. lexmx_verify_citations (caso válido + official_sources)
      const validAnswer = `Conforme al marco laboral aplicable, procede la indemnización correspondiente ${firstHit.citation_tag}.`;
      const verifyOkRes = await client.request('tools/call', {
        name: 'lexmx_verify_citations',
        arguments: { answer_text: validAnswer, hits: [firstHit] },
      });
      const verifyOk = JSON.parse(verifyOkRes.result.content[0].text);
      assert.equal(verifyOk.ok, true, `Cita válida falló auditoría: ${JSON.stringify(verifyOk)}`);
      assert.equal(verifyOk.matched_citations.length, 1);
      assert.equal(verifyOk.invalid_citations.length, 0);
      assert.ok(Array.isArray(verifyOk.official_sources) && verifyOk.official_sources.length === 1);
      assert.equal(verifyOk.official_sources[0].official_source_url, sampleHit.official_source_url);
      assert.ok(verifyOk.verification_scope.includes('DOF'));

      // 10. lexmx_verify_citations (caso fabricado / alucinación)
      const fakeAnswer = 'Según la ley inventada [ley_falsa_inexistente.pdf · Artículo 9999 · p.77], aplica multa automática.';
      const verifyBadRes = await client.request('tools/call', {
        name: 'lexmx_verify_citations',
        arguments: { answer_text: fakeAnswer, hits: [firstHit] },
      });
      const verifyBad = JSON.parse(verifyBadRes.result.content[0].text);
      assert.equal(verifyBad.ok, false, 'Cita fabricada debe ser rechazada por lexmx_verify_citations');
      assert.ok(verifyBad.invalid_citations.length >= 1, 'Debe reportar la cita inválida');
      assert.ok(verifyBad.errors.length >= 1, 'Debe incluir errores descriptivos');
    } finally {
      await client.close();
      await new Promise((resolve) => mockServer.close(resolve));
    }
  });
});

describe('Opción 2: Instalador Windows PowerShell 1-clic (.ps1 y .bat)', () => {
  it('valida instalar_lexmx_mcp.ps1 (winget Node LTS, cmd /c npx, modo local/exe, backup y UTF-8 sin BOM)', () => {
    const srcPath = path.join(WIN_DIR, 'instalar_lexmx_mcp.ps1');
    const distPath = path.join(DIST_DIR, 'instalar_lexmx_mcp.ps1');
    assert.ok(fs.existsSync(srcPath), 'Falta distribution/windows/instalar_lexmx_mcp.ps1');
    assert.ok(fs.existsSync(distPath), 'Falta dist/instalar_lexmx_mcp.ps1');

    const ps = fs.readFileSync(srcPath, 'utf8');
    assert.equal(ps, fs.readFileSync(distPath, 'utf8'), 'Copia en dist/ debe coincidir');

    // Reglas obligatorias (PS 5.1 acepta UTF-8 BOM para acentos, pero debe escribir JSON SIN BOM)
    assert.match(ps, /OpenJS\.NodeJS\.LTS/, 'Debe instalar OpenJS.NodeJS.LTS con winget');
    assert.match(ps, /winget\s+install/i, 'Debe usar winget install');
    assert.match(ps, /GetEnvironmentVariable\("Path",\s*"Machine"\)/, 'Debe refrescar $env:Path');
    assert.match(ps, /ValidateSet\("npx",\s*"local"\)/, 'Debe soportar -Mode npx y -Mode local');
    assert.match(ps, /\$ExePath/, 'Debe soportar parámetro -ExePath');
    assert.match(ps, /command\s*=\s*"cmd"/, 'Modo npx debe usar command = "cmd" en Windows');
    assert.match(ps, /"\/c",\s*"npx",\s*"-y",\s*"github:Esauromano\/lexmx-mcp"/, 'Modo npx debe usar /c npx -y github:Esauromano/lexmx-mcp');
    assert.match(ps, /\.bak-lexmx/, 'Debe crear respaldo .bak-lexmx');
    assert.match(ps, /System\.Text\.UTF8Encoding\s+\$false/, 'Debe escribir JSON en UTF-8 SIN BOM');
    assert.match(ps, /WriteAllText/, 'Debe usar [System.IO.File]::WriteAllText');
  });

  it('valida Instalar_LexMX_MCP.bat (doble clic con Bypass y pause final)', () => {
    const srcPath = path.join(WIN_DIR, 'Instalar_LexMX_MCP.bat');
    const distPath = path.join(DIST_DIR, 'Instalar_LexMX_MCP.bat');
    assert.ok(fs.existsSync(srcPath), 'Falta distribution/windows/Instalar_LexMX_MCP.bat');
    assert.ok(fs.existsSync(distPath), 'Falta dist/Instalar_LexMX_MCP.bat');

    const bat = fs.readFileSync(srcPath, 'utf8');
    assert.equal(bat, fs.readFileSync(distPath, 'utf8'), 'Copia en dist/ debe coincidir');
    assert.ok(!bat.startsWith('\uFEFF'), 'Instalar_LexMX_MCP.bat NO debe llevar BOM (cmd.exe fallaría en @echo off)');
    assert.match(bat, /@echo off/i);
    assert.match(
      bat,
      /powershell\s+-NoProfile\s+-ExecutionPolicy\s+Bypass\s+-File\s+"%~dp0instalar_lexmx_mcp\.ps1"/i
    );
    assert.match(bat, /\bpause\b/i, 'Debe incluir pause para no cerrar la ventana al terminar');
  });
});

describe('Opción 3: Inno Setup Wizard (.iss), configure_claude_exe.ps1 y GitHub Actions CI', () => {
  it('valida LexMX-MCP.iss con secciones [Setup], [Languages], [Files], [Run] y [UninstallRun]', () => {
    const srcPath = path.join(WIN_DIR, 'LexMX-MCP.iss');
    const distPath = path.join(DIST_DIR, 'LexMX-MCP.iss');
    assert.ok(fs.existsSync(srcPath), 'Falta distribution/windows/LexMX-MCP.iss');
    assert.ok(fs.existsSync(distPath), 'Falta dist/LexMX-MCP.iss');

    const iss = fs.readFileSync(srcPath, 'utf8');
    assert.equal(iss, fs.readFileSync(distPath, 'utf8'));

    for (const section of ['[Setup]', '[Languages]', '[Tasks]', '[Files]', '[Run]', '[UninstallRun]']) {
      assert.ok(iss.includes(section), `Falta sección ${section} en LexMX-MCP.iss`);
    }
    assert.match(iss, /Spanish\.isl/, 'Debe usar idioma español (Spanish.isl)');
    assert.match(iss, /DefaultDirName=\{autopf\}\\(\{#MyAppName\}|LexMX MCP)/);
    assert.match(iss, /lexmx-mcp\.exe/);
    assert.match(iss, /configure_claude_exe\.ps1/);
    assert.match(iss, /-Uninstall/);
  });

  it('valida configure_claude_exe.ps1 (install + uninstall + backup + UTF-8 sin BOM)', () => {
    const srcPath = path.join(WIN_DIR, 'configure_claude_exe.ps1');
    const distPath = path.join(DIST_DIR, 'configure_claude_exe.ps1');
    assert.ok(fs.existsSync(srcPath), 'Falta distribution/windows/configure_claude_exe.ps1');
    assert.ok(fs.existsSync(distPath), 'Falta dist/configure_claude_exe.ps1');

    const ps = fs.readFileSync(srcPath, 'utf8');
    assert.equal(ps, fs.readFileSync(distPath, 'utf8'));
    assert.match(ps, /\[switch\]\$Uninstall/);
    assert.match(ps, /\.bak-lexmx/);
    assert.match(ps, /System\.Text\.UTF8Encoding\s+\$false/);
    assert.match(ps, /Properties\.Remove\("lexmx"\)/);
  });

  it('valida workflow de GitHub Actions .github/workflows/build-windows-installer.yml', () => {
    assert.ok(fs.existsSync(WORKFLOW_PATH), 'Falta .github/workflows/build-windows-installer.yml');
    const yml = fs.readFileSync(WORKFLOW_PATH, 'utf8');
    assert.match(yml, /runs-on:\s*windows-latest/);
    assert.match(yml, /oven-sh\/setup-bun/);
    assert.match(yml, /build_distributions\.mjs\s+--compile-exe/);
    assert.match(yml, /LexMX-MCP\.iss/);
    assert.match(yml, /iscc/i);
    assert.match(yml, /LexMX-MCP-Setup\.exe/);
  });
});
