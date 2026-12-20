#!/usr/bin/env node
/**
 * LexMX MCP — Servidor MCP autocontenido en Node.js puro (cero dependencias externas).
 *
 * Habla JSON-RPC 2.0 sobre stdio (MCP) e implementa las 8 herramientas de LexMX
 * consultando directamente las bases SQLite FTS5 locales (33 jurisdicciones de México
 * + tratados-internacionales + corte-idh + jurisprudencia-scjn + SCJN).
 *
 * Compatible con:
 * - Anthropic Desktop Extensions (.mcpb / .dxt) en Claude Desktop
 * - Node.js >= 22.5 (node:sqlite integrado, con degradación controlada en versiones previas)
 * - Binario compilado con Bun (bun build --compile --target=bun-windows-x64)
 */

import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const SERVER_NAME = 'lexmx-mcp';
const SERVER_VERSION = '1.1.0';
const DEFAULT_PROTOCOL_VERSION = '2024-11-05';
const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  '2024-11-05',
  '2025-03-26',
  '2025-06-18',
]);

const HF_DATASET_ID = process.env.LEXGRO_CORPUS_DATASET || 'esauromano/lexgro-corpus';

const LEGAL_DISCLAIMER =
  'Herramienta de investigación jurídica basada en documentos oficiales de la Federación, ' +
  'las 32 entidades federativas de México, tratados internacionales, Corte IDH y SCJN. ' +
  'No constituye asesoría legal vinculante ni sustituye el criterio profesional; verifique ' +
  'siempre el texto oficial publicado en el Diario Oficial de la Federación (DOF) o en el ' +
  'Periódico Oficial estatal correspondiente.';

const SERVER_INSTRUCTIONS =
  'Servidor MCP jurídico nacional de México (LexMX · 33 jurisdicciones + tratados internacionales + Corte IDH + SCJN). ' +
  'Flujo recomendado: 1) Busca fundamentos con `lexmx_search` (ej. "federal", "guerrero+federal", "tratados-internacionales", "corte-idh", "jurisprudencia-scjn"); ' +
  '2) Lee el texto íntegro y reformas con `lexmx_get_article`; ' +
  '3) Revisa alertas constitucionales con `lexmx_check_invalidez`; ' +
  '4) Cita siempre `[archivo · articulo_ref · p.X]` y audita tu borrador con `lexmx_verify_citations`.';

// Catálogo oficial: 33 jurisdicciones de México + 3 fuentes internacionales/jurisprudenciales
const JURISDICTIONS_CATALOG = [
  ['federal', 'Federación (México)', '00'],
  ['aguascalientes', 'Aguascalientes', '01'],
  ['baja-california', 'Baja California', '02'],
  ['baja-california-sur', 'Baja California Sur', '03'],
  ['campeche', 'Campeche', '04'],
  ['coahuila', 'Coahuila de Zaragoza', '05'],
  ['colima', 'Colima', '06'],
  ['chiapas', 'Chiapas', '07'],
  ['chihuahua', 'Chihuahua', '08'],
  ['ciudad-de-mexico', 'Ciudad de México', '09'],
  ['durango', 'Durango', '10'],
  ['guanajuato', 'Guanajuato', '11'],
  ['guerrero', 'Guerrero', '12'],
  ['hidalgo', 'Hidalgo', '13'],
  ['jalisco', 'Jalisco', '14'],
  ['estado-de-mexico', 'Estado de México', '15'],
  ['michoacan', 'Michoacán de Ocampo', '16'],
  ['morelos', 'Morelos', '17'],
  ['nayarit', 'Nayarit', '18'],
  ['nuevo-leon', 'Nuevo León', '19'],
  ['oaxaca', 'Oaxaca', '20'],
  ['puebla', 'Puebla', '21'],
  ['queretaro', 'Querétaro', '22'],
  ['quintana-roo', 'Quintana Roo', '23'],
  ['san-luis-potosi', 'San Luis Potosí', '24'],
  ['sinaloa', 'Sinaloa', '25'],
  ['sonora', 'Sonora', '26'],
  ['tabasco', 'Tabasco', '27'],
  ['tamaulipas', 'Tamaulipas', '28'],
  ['tlaxcala', 'Tlaxcala', '29'],
  ['veracruz', 'Veracruz', '30'],
  ['yucatan', 'Yucatán', '31'],
  ['zacatecas', 'Zacatecas', '32'],
  ['tratados-internacionales', 'Tratados Internacionales (DH / SRE)', '91'],
  ['corte-idh', 'Corte Interamericana de Derechos Humanos (Corte IDH)', '92'],
  ['jurisprudencia-scjn', 'Jurisprudencia SCJN (Semanario Judicial)', '93'],
];

const LABEL_BY_SLUG = new Map(JURISDICTIONS_CATALOG.map(([slug, nombre]) => [slug, nombre]));
const SAFE_SLUG_RE = /^[a-z0-9-]+$/;

const STOP_WORDS = new Set([
  'de', 'la', 'que', 'el', 'en', 'y', 'a', 'los', 'del', 'se', 'las', 'por',
  'un', 'para', 'con', 'no', 'una', 'su', 'al', 'lo', 'como', 'mas', 'pero',
  'sus', 'le', 'ya', 'o', 'este', 'si', 'porque', 'esta', 'entre', 'cuando',
  'muy', 'sin', 'sobre', 'tambien', 'hasta', 'hay', 'donde', 'quien', 'desde',
  'todo', 'durante', 'todos', 'uno', 'cual', 'cuales', 'es', 'son', 'ser',
  'fue', 'puede', 'pueden', 'debe', 'deben', 'mexico', 'ley',
]);

const ACRONYM_MAP = {
  cpeum: 'constitucion politica estados unidos mexicanos',
  lft: 'ley federal del trabajo',
  cnpp: 'codigo nacional procedimientos penales',
  cff: 'codigo fiscal federacion',
  ccf: 'codigo civil federal',
  cpf: 'codigo penal federal',
  lisr: 'ley impuesto sobre renta',
  liva: 'ley impuesto valor agregado',
  lss: 'ley seguro social',
  lgs: 'ley general salud',
  lgsm: 'ley general sociedades mercantiles',
  lfpdp: 'proteccion datos personales',
  cadh: 'convencion americana derechos humanos pacto san jose',
  coidh: 'corte interamericana derechos humanos',
  cidh: 'comision interamericana derechos humanos',
  pidcp: 'pacto internacional derechos civiles politicos',
  pidesc: 'pacto internacional derechos economicos sociales culturales',
  scjn: 'suprema corte justicia nacion jurisprudencia tesis',
};

const SYNONYM_MAP = {
  despido: 'rescision relacion trabajo indemnizacion',
  liquidacion: 'indemnizacion finiquito prima antiguedad',
  'pension alimenticia': 'alimentos obligacion alimentaria',
  desalojo: 'desahucio arrendamiento lanzamiento',
  amparo: 'juicio amparo suspension acto reclamado',
  divorcio: 'disolucion vinculo matrimonial',
  herencia: 'sucesion testamentaria intestamentaria',
};

const BRACKET_RE = /\[([^\[\]\n]{4,180})\]/g;
const BRACKET_PAGE_RE = /(?:p\.?|p[áa]g\.?)\s*(\d+)/i;
const CIT_LOOKALIKE_RE = /(?:\.pdf\b|·|\bp\.?\s*\d+\b|\bart[íi]culo\b|\bart\.?\s*\d+)/i;
const ART_REF_NUM_RE = /\bart[íi]culos?\s+(\d+(?:\s*(?:bis|ter|qu[aá]ter|quinquies|[a-z]))?)\b/gi;
const REF_NORM_RE = /\barts?\.?\s*(\d+)/gi;

// ---------------------------------------------------------------------------
// Carga dinámica de SQLite (node:sqlite -> bun:sqlite -> fallback controlado)
// ---------------------------------------------------------------------------

let sqliteBackend = null; // { kind: 'node:sqlite' | 'bun:sqlite', open(dbPath): wrapper } | null
let sqliteInitError = null;
let sqliteInitAttempted = false;

async function ensureSqliteBackend() {
  if (sqliteInitAttempted) return sqliteBackend;
  sqliteInitAttempted = true;

  try {
    const mod = await import('node:sqlite');
    if (mod && typeof mod.DatabaseSync === 'function') {
      const { DatabaseSync } = mod;
      sqliteBackend = {
        kind: 'node:sqlite',
        open(dbPath) {
          let db;
          try {
            db = new DatabaseSync(dbPath, { readOnly: true });
          } catch {
            db = new DatabaseSync(dbPath);
          }
          return {
            all(sql, params = []) {
              return db.prepare(sql).all(...params);
            },
            get(sql, params = []) {
              return db.prepare(sql).get(...params);
            },
            close() {
              db.close();
            },
          };
        },
      };
      return sqliteBackend;
    }
  } catch (err) {
    sqliteInitError = err instanceof Error ? err.message : String(err);
  }

  try {
    const bunModName = 'bun:sqlite';
    const bunMod = await import(bunModName);
    if (bunMod && typeof bunMod.Database === 'function') {
      const { Database } = bunMod;
      sqliteBackend = {
        kind: 'bun:sqlite',
        open(dbPath) {
          const db = new Database(dbPath, { readonly: true });
          return {
            all(sql, params = []) {
              return db.query(sql).all(...params);
            },
            get(sql, params = []) {
              return db.query(sql).get(...params);
            },
            close() {
              db.close();
            },
          };
        },
      };
      sqliteInitError = null;
      return sqliteBackend;
    }
  } catch (err) {
    if (!sqliteInitError) {
      sqliteInitError = err instanceof Error ? err.message : String(err);
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Utilidades de texto, rutas y verificación de citas
// ---------------------------------------------------------------------------

function normText(s) {
  return String(s || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x00-\x7F]/g, '')
    .toLowerCase()
    .trim();
}

function normalizeLegalReferences(text) {
  return String(text || '').replace(REF_NORM_RE, 'artículo $1');
}

function validateJurisdictionSlug(slug) {
  const clean = String(slug || '').trim().toLowerCase();
  if (!clean || !SAFE_SLUG_RE.test(clean)) {
    throw new Error(`Slug de jurisdicción inválido: ${JSON.stringify(slug)}`);
  }
  return clean;
}

function jurisdictionLabel(slug) {
  const parts = String(slug || '')
    .split('+')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return 'Federación (México)';
  return parts
    .map((p) => LABEL_BY_SLUG.get(p) || p.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()))
    .join(' + ');
}

function extractArticleTokens(text) {
  const norm = normalizeLegalReferences(text).toLowerCase();
  const out = new Set();
  for (const m of norm.matchAll(ART_REF_NUM_RE)) {
    out.add(m[1].replace(/\s+/g, ' ').trim());
  }
  return out;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isNonEmptyDbFile(filePath) {
  try {
    const st = fs.statSync(filePath);
    return st.isFile() && st.size >= 4096;
  } catch {
    return false;
  }
}

function expandHome(inputPath) {
  if (!inputPath) return inputPath;
  if (inputPath === '~') return os.homedir();
  if (inputPath.startsWith('~/') || inputPath.startsWith('~\\')) {
    return path.join(os.homedir(), inputPath.slice(2));
  }
  return inputPath;
}

export function resolveDataDir() {
  const envDir = process.env.LEXGRO_DATA_DIR || process.env.LEXMX_DATA_DIR || '';
  if (envDir && !envDir.includes('${')) {
    return path.resolve(expandHome(envDir));
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.resolve(path.join(localAppData, 'LexMX-MCP', 'data'));
  }
  return path.resolve(path.join(os.homedir(), '.lexmx-mcp', 'data'));
}

export function verifyLegalAnswer(answerText, hits) {
  const cleanAns = String(answerText || '').trim();
  if (!cleanAns) {
    return {
      ok: false,
      matched_citations: [],
      invalid_citations: [],
      out_of_context_articles: [],
      missing_abrogada_warning: false,
      errors: ['Respuesta vacía'],
    };
  }

  const normHits = Array.isArray(hits)
    ? hits.filter((h) => h && typeof h === 'object')
    : [];

  if (normHits.length === 0) {
    const brackets = [];
    for (const m of cleanAns.matchAll(BRACKET_RE)) {
      if (CIT_LOOKALIKE_RE.test(m[1])) brackets.push(m[0]);
    }
    return {
      ok: brackets.length === 0,
      matched_citations: [],
      invalid_citations: brackets,
      out_of_context_articles: [],
      missing_abrogada_warning: false,
      errors: brackets.length > 0 ? ['Citas presentes sin artículos recuperados'] : [],
    };
  }

  const allowedArticles = new Set();
  const specs = [];
  for (const h of normHits) {
    const arch = String(h.archivo || '');
    const ref = String(h.articulo_ref || '');
    const txt = String(h.texto || '');
    const archLow = normText(arch);
    const parsed = path.parse(arch);
    const stemLow = normText(parsed.name || arch);
    const refNorm = normalizeLegalReferences(ref).toLowerCase();
    const refNums = extractArticleTokens(ref);
    for (const a of refNums) allowedArticles.add(a);
    for (const a of extractArticleTokens(txt)) allowedArticles.add(a);
    specs.push({ h, archLow, stemLow, refNorm, refNums });
  }

  const matchedCitations = [];
  const matchedHits = [];
  const invalidCitations = [];

  for (const m of cleanAns.matchAll(BRACKET_RE)) {
    const inner = m[1].trim();
    if (!CIT_LOOKALIKE_RE.test(inner)) continue;

    const innerLow = normText(inner);
    const innerNorm = normalizeLegalReferences(inner).toLowerCase();
    const pageM = innerLow.match(BRACKET_PAGE_RE);
    const citedPage = pageM ? Number.parseInt(pageM[1], 10) : null;
    const citedArtNums = extractArticleTokens(innerNorm);

    let foundHit = null;
    for (const { h, archLow, stemLow, refNorm, refNums } of specs) {
      const fileMatch =
        (archLow.length > 0 && innerLow.includes(archLow)) ||
        (stemLow.length >= 4 && innerLow.includes(stemLow));
      if (!fileMatch) continue;

      const hitPage = Number.parseInt(String(h.pagina || 0), 10) || 0;
      if (citedPage !== null && hitPage > 0 && citedPage !== hitPage) continue;

      if (refNums.size > 0) {
        if (citedArtNums.size > 0) {
          let intersects = false;
          for (const tok of citedArtNums) {
            if (refNums.has(tok)) {
              intersects = true;
              break;
            }
          }
          if (!intersects) continue;
        } else if (!innerNorm.includes(refNorm)) {
          continue;
        }
      } else if (refNorm.includes('transitorio') && !innerNorm.includes('transitorio')) {
        continue;
      }

      foundHit = h;
      break;
    }

    const tag = m[0];
    if (foundHit !== null) {
      matchedCitations.push(tag);
      matchedHits.push(foundHit);
    } else {
      invalidCitations.push(tag);
    }
  }

  const ansArticles = extractArticleTokens(cleanAns);
  const outOfContext = [...ansArticles].filter((a) => !allowedArticles.has(a)).sort();

  const checked = matchedHits.length > 0 ? matchedHits : normHits;
  const abrogadaInContext = checked.some((h) => String(h.vigencia || '') === 'Abrogada');
  const hasVigente = normHits.some((h) => String(h.vigencia || '') === 'Vigente');
  const hasAbrogadaWarn = normText(cleanAns).includes('abrogad');
  const missingAbrogadaWarning = Boolean(abrogadaInContext && !hasVigente && !hasAbrogadaWarn);

  const errors = [];
  if (invalidCitations.length > 0) {
    errors.push(`Citas fuera de contexto: ${invalidCitations.slice(0, 3).join(', ')}`);
  }
  if (outOfContext.length > 0) {
    errors.push(`Artículos sin respaldo en fragmentos: ${outOfContext.slice(0, 3).join(', ')}`);
  }
  if (matchedCitations.length === 0) {
    errors.push('La respuesta no contiene citas verificables en formato [archivo · articulo_ref · p.X]');
  }
  if (missingAbrogadaWarning) {
    errors.push('Falta advertencia explícita de norma ABROGADA');
  }

  return {
    ok: errors.length === 0,
    matched_citations: matchedCitations,
    invalid_citations: invalidCitations,
    out_of_context_articles: outOfContext,
    missing_abrogada_warning: missingAbrogadaWarning,
    errors,
  };
}

// ---------------------------------------------------------------------------
// Descarga HTTPS con seguimiento de redirecciones (Hugging Face Hub)
// ---------------------------------------------------------------------------

function requestUrl(urlStr, headers = {}, redirectsLeft = 10) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const client = parsed.protocol === 'http:' ? http : https;
    const req = client.get(
      parsed,
      {
        headers: {
          'User-Agent': `${SERVER_NAME}/${SERVER_VERSION}`,
          ...headers,
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new Error(`Demasiadas redirecciones al solicitar ${urlStr}`));
            return;
          }
          const nextUrl = new URL(res.headers.location, parsed).toString();
          // No enviar Authorization al CDN externo si cambia de host
          const nextParsed = new URL(nextUrl);
          const nextHeaders = { ...headers };
          if (nextParsed.host !== parsed.host) {
            delete nextHeaders.Authorization;
          }
          requestUrl(nextUrl, nextHeaders, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        resolve(res);
      }
    );
    req.on('error', reject);
  });
}

async function fetchJson(urlStr, headers = {}) {
  const res = await requestUrl(urlStr, headers);
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  const body = Buffer.concat(chunks).toString('utf8');
  if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
    throw new Error(`HTTP ${res.statusCode} al consultar ${urlStr}: ${body.slice(0, 200)}`);
  }
  return JSON.parse(body);
}

async function downloadFileAtomic(urlStr, destPath, headers = {}) {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.part-${process.pid}-${Date.now()}`;
  const res = await requestUrl(urlStr, headers);
  if ((res.statusCode || 0) < 200 || (res.statusCode || 0) >= 300) {
    res.resume();
    throw new Error(`HTTP ${res.statusCode} al descargar ${urlStr}`);
  }
  let bytes = 0;
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(tmpPath);
    res.on('data', (chunk) => {
      bytes += chunk.length;
    });
    res.on('error', (err) => {
      out.destroy();
      reject(err);
    });
    out.on('error', reject);
    out.on('finish', resolve);
    res.pipe(out);
  });
  fs.renameSync(tmpPath, destPath);
  return bytes;
}

// ---------------------------------------------------------------------------
// Motor LexMxEngine en Node.js puro
// ---------------------------------------------------------------------------

export class LexMxEngine {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.jurisdictionsDir = path.join(this.dataDir, 'jurisdicciones');
    this._manifestUrlsCache = new Map();
  }

  dbPathFor(slug) {
    const clean = validateJurisdictionSlug(slug);
    const rootCorpus = path.join(this.dataDir, 'corpus.db');
    if (clean === 'guerrero' && fs.existsSync(rootCorpus)) {
      return rootCorpus;
    }
    return path.join(this.jurisdictionsDir, clean, 'corpus.db');
  }

  _officialUrls(slug) {
    if (this._manifestUrlsCache.has(slug)) {
      return this._manifestUrlsCache.get(slug);
    }
    const out = {};
    const mp = path.join(this.jurisdictionsDir, slug, 'manifest.json');
    if (fs.existsSync(mp)) {
      try {
        const raw = JSON.parse(fs.readFileSync(mp, 'utf8'));
        const docs = raw?.documents || raw?.normas || [];
        if (Array.isArray(docs)) {
          for (const d of docs) {
            if (!d || typeof d !== 'object') continue;
            const fname = String(d.archivo || d.filename || '').trim();
            const url = String(d.url || d.pdf_url || d.source_url || '').trim();
            if (fname && url) out[fname] = url;
          }
        }
      } catch {
        // Ignorar manifiestos ilegibles
      }
    }
    this._manifestUrlsCache.set(slug, out);
    return out;
  }

  _pdfUrl(slug, archivo, pagina) {
    const url = this._officialUrls(slug)[archivo] || '';
    if (url) {
      const pg = Math.max(1, Number.parseInt(String(pagina || 1), 10) || 1);
      return `${url}#page=${pg}`;
    }
    return '';
  }

  async _dbStats(dbPath) {
    const empty = { total_normas: 0, vigentes: 0, abrogadas: 0, total_articulos: 0 };
    if (!isNonEmptyDbFile(dbPath)) return empty;
    const backend = await ensureSqliteBackend();
    if (!backend) return empty;
    const db = backend.open(dbPath);
    try {
      const totN = Number(db.get('SELECT COUNT(*) AS c FROM normas')?.c || 0);
      const vigN = Number(db.get("SELECT COUNT(*) AS c FROM normas WHERE vigencia = 'Vigente'")?.c || 0);
      const totA = Number(db.get('SELECT COUNT(*) AS c FROM articulos')?.c || 0);
      return {
        total_normas: totN,
        vigentes: vigN,
        abrogadas: Math.max(0, totN - vigN),
        total_articulos: totA,
      };
    } catch {
      return empty;
    } finally {
      db.close();
    }
  }

  async listJurisdictions(onlyIndexed = false) {
    const entries = [];
    const seenSlugs = new Set();

    const catalogEntries = [...JURISDICTIONS_CATALOG];
    // Descubrir carpetas adicionales si existen en data/jurisdicciones
    if (fs.existsSync(this.jurisdictionsDir)) {
      try {
        for (const dirent of fs.readdirSync(this.jurisdictionsDir, { withFileTypes: true })) {
          if (dirent.isDirectory() && SAFE_SLUG_RE.test(dirent.name) && !LABEL_BY_SLUG.has(dirent.name)) {
            catalogEntries.push([dirent.name, jurisdictionLabel(dirent.name), '99']);
          }
        }
      } catch {
        // Ignorar errores de listado
      }
    }

    for (const [slug, nombre, inegiId] of catalogEntries) {
      if (seenSlugs.has(slug)) continue;
      seenSlugs.add(slug);

      const dbp = this.dbPathFor(slug);
      const st = await this._dbStats(dbp);
      const indexed = st.total_articulos > 0;

      let discoveredDocs = 0;
      let discoveredAbrogadas = 0;
      let primaryUrl = '';
      let updatedAt = '';

      const mp = path.join(this.jurisdictionsDir, slug, 'manifest.json');
      if (fs.existsSync(mp)) {
        try {
          const raw = JSON.parse(fs.readFileSync(mp, 'utf8'));
          if (raw && typeof raw === 'object') {
            discoveredDocs = Number(raw.total_discovered || 0) || 0;
            discoveredAbrogadas = Number(raw.total_abrogadas || 0) || 0;
            primaryUrl = String(raw.primary_url || '');
            updatedAt = String(raw.updated_at || '');
          }
        } catch {
          // Ignorar manifiestos malformados
        }
      }

      if (onlyIndexed && !indexed) continue;
      entries.push({
        slug,
        nombre,
        inegi_id: inegiId,
        is_federal: slug === 'federal',
        indexed,
        total_normas: st.total_normas,
        vigentes: st.vigentes,
        abrogadas: st.abrogadas,
        total_articulos: st.total_articulos,
        discovered_docs: discoveredDocs,
        discovered_abrogadas: discoveredAbrogadas,
        primary_url: primaryUrl,
        updated_at: updatedAt,
      });
    }

    return entries;
  }

  _buildFtsQueries(question) {
    const normQ = normText(normalizeLegalReferences(question));
    const expandedParts = [normQ];

    for (const [k, v] of Object.entries(ACRONYM_MAP)) {
      const re = new RegExp(`\\b${escapeRegExp(k)}\\b`, 'i');
      if (re.test(normQ)) expandedParts.push(v);
    }
    for (const [k, v] of Object.entries(SYNONYM_MAP)) {
      if (normQ.includes(k)) expandedParts.push(v);
    }

    const strictMatches = normQ.match(/[a-z0-9]{2,}/g) || [];
    const tokensStrict = strictMatches.filter((t) => !STOP_WORDS.has(t));

    const expMatches = expandedParts.join(' ').match(/[a-z0-9]{2,}/g) || [];
    const tokensExp = [];
    const seen = new Set();
    for (const t of expMatches) {
      if (!STOP_WORDS.has(t) && !seen.has(t)) {
        seen.add(t);
        tokensExp.push(t);
      }
    }

    const strictQ = tokensStrict.length > 0
      ? tokensStrict.slice(0, 8).map((t) => `"${t}"`).join(' AND ')
      : '';
    const broadQ = tokensExp.length > 0
      ? tokensExp.slice(0, 16).map((t) => `"${t}"`).join(' OR ')
      : '';
    const artNums = extractArticleTokens(question);
    return { strictQ, broadQ, artNums };
  }

  async _searchSingleDb(slug, question, topK, includeAbrogadas, clasificacion) {
    const dbp = this.dbPathFor(slug);
    if (!isNonEmptyDbFile(dbp)) return [];

    const backend = await ensureSqliteBackend();
    if (!backend) {
      throw new Error(
        `SQLite integrado (node:sqlite) no está disponible en este runtime Node ${process.version}. ` +
        `Usa Node.js >= 22.5 o el ejecutable compilado de LexMX MCP. (${sqliteInitError || 'sin detalle'})`
      );
    }

    const { strictQ, broadQ, artNums } = this._buildFtsQueries(question);
    if (!strictQ && !broadQ) return [];

    const db = backend.open(dbp);
    try {
      const rankedLists = [];
      for (const ftsQ of [strictQ, broadQ]) {
        if (!ftsQ) continue;
        const where = ['articulos_fts MATCH ?'];
        const params = [ftsQ];
        if (!includeAbrogadas) {
          where.push("a.vigencia = 'Vigente'");
        }
        if (clasificacion) {
          where.push('LOWER(a.clasificacion) LIKE ?');
          params.push(`%${clasificacion.toLowerCase()}%`);
        }
        const sql = `
          SELECT a.id, a.archivo, a.titulo, a.clasificacion, a.anio, a.ambito,
                 a.vigencia, a.pagina, a.articulo_ref, a.texto, bm25(articulos_fts) AS rank
          FROM articulos_fts
          JOIN articulos a ON a.id = articulos_fts.rowid
          WHERE ${where.join(' AND ')}
          ORDER BY rank ASC
          LIMIT ?
        `;
        params.push(Math.max(25, topK * 5));
        let rows = [];
        try {
          rows = db.all(sql, params);
        } catch {
          rows = [];
        }
        if (rows.length > 0) {
          rankedLists.push(rows.map((r) => [Number(r.id), r]));
        }
      }

      if (rankedLists.length === 0) return [];

      const rrfScores = new Map();
      const rowById = new Map();
      for (const rlist of rankedLists) {
        rlist.forEach(([aid, r], idx) => {
          const pos = idx + 1;
          rrfScores.set(aid, (rrfScores.get(aid) || 0) + 1.0 / (60.0 + pos));
          rowById.set(aid, r);
        });
      }

      const qNormWords = normText(question).split(/\s+/).filter((w) => w.length >= 5);
      const scored = [];
      for (const [aid, baseScore] of rrfScores.entries()) {
        const r = rowById.get(aid);
        let bonus = 0.0;
        if (artNums.size > 0) {
          const refNums = extractArticleTokens(String(r.articulo_ref || ''));
          for (const a of artNums) {
            if (refNums.has(a)) {
              bonus += 0.04;
              break;
            }
          }
        }
        const titleNorm = normText(String(r.titulo || ''));
        if (qNormWords.some((w) => titleNorm.includes(w))) {
          bonus += 0.008;
        }
        if (String(r.vigencia || '') === 'Vigente') {
          bonus += 0.003;
        }

        const archivo = String(r.archivo || '');
        const pagina = Number.parseInt(String(r.pagina || 1), 10) || 1;
        const articuloRef = String(r.articulo_ref || '');
        scored.push({
          article_id: aid,
          citation_tag: `[${archivo} · ${articuloRef} · p.${pagina}]`,
          jurisdiccion: slug,
          jurisdiccion_label: jurisdictionLabel(slug),
          archivo,
          titulo: String(r.titulo || ''),
          clasificacion: String(r.clasificacion || ''),
          anio: String(r.anio || ''),
          ambito: String(r.ambito || ''),
          vigencia: String(r.vigencia || ''),
          articulo_ref: articuloRef,
          pagina,
          score: Number((baseScore + bonus).toFixed(5)),
          pdf_url: this._pdfUrl(slug, archivo, pagina),
          texto: String(r.texto || '').slice(0, 2500),
        });
      }

      scored.sort((a, b) => b.score - a.score);
      return scored.slice(0, topK);
    } finally {
      db.close();
    }
  }

  async search({
    question,
    jurisdiccion = 'federal',
    top_k = 6,
    include_abrogadas = false,
    clasificacion = '',
  }) {
    const rawParts = String(jurisdiccion || 'federal')
      .split('+')
      .map((p) => p.trim())
      .filter(Boolean);
    const parts = rawParts.length > 0 ? rawParts.map((p) => validateJurisdictionSlug(p)) : ['federal'];
    const k = Math.max(1, Math.min(15, Number.parseInt(String(top_k || 6), 10) || 6));

    const missing = [];
    const allHits = [];
    const perSlugK = Math.max(k, Math.ceil((k * 1.4) / parts.length));

    for (const slug of parts) {
      const dbp = this.dbPathFor(slug);
      if (!isNonEmptyDbFile(dbp)) {
        missing.push(slug);
        continue;
      }
      const hits = await this._searchSingleDb(
        slug,
        question,
        perSlugK,
        Boolean(include_abrogadas),
        String(clasificacion || '')
      );
      allHits.push(...hits);
    }

    allHits.sort((a, b) => b.score - a.score);
    const finalHits = allHits.slice(0, k);
    const alerts = await this.alertsForHits(finalHits);

    const res = {
      question,
      jurisdiccion: parts.join('+'),
      jurisdiccion_label: jurisdictionLabel(parts.join('+')),
      include_abrogadas: Boolean(include_abrogadas),
      total_hits: finalHits.length,
      hits: finalHits,
      invalidity_alerts: alerts.slice(0, 10),
      citation_format_rule:
        'Cita cada afirmación jurídica usando exactamente `citation_tag` (`[archivo · articulo_ref · p.X]`). ' +
        "Si alguna norma tiene vigencia 'Abrogada', adviértelo explícitamente. " +
        'Valida tu respuesta con `lexmx_verify_citations`.',
      disclaimer: LEGAL_DISCLAIMER,
    };

    if (missing.length > 0) {
      res.missing_local_jurisdictions = missing;
      res.sync_hint =
        `Las jurisdicciones ${JSON.stringify(missing)} aún no están descargadas localmente. ` +
        `Llama \`lexmx_sync_corpus(scope='${missing[0]}')\` o \`lexmx_sync_corpus(scope='all')\`.`;
    }

    return res;
  }

  async listNorms({ jurisdiccion = 'federal', query = '', limit = 50 }) {
    const slug = validateJurisdictionSlug(jurisdiccion || 'federal');
    const cap = Math.max(1, Math.min(250, Number.parseInt(String(limit || 50), 10) || 50));
    const needle = normText(query);
    const rows = [];
    const dbp = this.dbPathFor(slug);
    const backend = await ensureSqliteBackend();

    if (backend && isNonEmptyDbFile(dbp)) {
      const db = backend.open(dbp);
      try {
        const dbRows = db.all(`
          SELECT archivo, titulo, clasificacion, anio, ambito, vigencia, total_paginas
          FROM normas
          ORDER BY CASE WHEN vigencia = 'Vigente' THEN 0 ELSE 1 END, titulo ASC
        `);
        for (const r of dbRows) {
          const blob = normText(`${r.titulo} ${r.archivo} ${r.clasificacion} ${r.vigencia}`);
          if (needle && !blob.includes(needle)) continue;
          rows.push({
            archivo: String(r.archivo || ''),
            titulo: String(r.titulo || ''),
            clasificacion: String(r.clasificacion || ''),
            anio: String(r.anio || ''),
            ambito: String(r.ambito || ''),
            vigencia: String(r.vigencia || ''),
            total_paginas: Number(r.total_paginas || 0) || 0,
            pdf_url: this._pdfUrl(slug, String(r.archivo || ''), 1),
            source_kind: 'indexed',
          });
        }
      } finally {
        db.close();
      }
    } else {
      const mp = path.join(this.jurisdictionsDir, slug, 'manifest.json');
      if (fs.existsSync(mp)) {
        try {
          const raw = JSON.parse(fs.readFileSync(mp, 'utf8'));
          const docs = raw?.documents || raw?.normas || [];
          if (Array.isArray(docs)) {
            for (const d of docs) {
              if (!d || typeof d !== 'object') continue;
              const titulo = String(d.titulo || d.title || d.archivo || '');
              const archivo = String(d.archivo || d.filename || '');
              const vig = String(d.vigencia || 'Vigente');
              if (needle && !normText(`${titulo} ${archivo} ${vig}`).includes(needle)) continue;
              rows.push({
                archivo,
                titulo,
                clasificacion: String(d.clasificacion || ''),
                anio: String(d.anio || ''),
                vigencia: vig,
                pdf_url: String(d.url || d.pdf_url || ''),
                source_kind: 'manifest',
              });
            }
          }
        } catch {
          // Ignorar errores de parseo
        }
      }
    }

    return {
      jurisdiccion: slug,
      jurisdiccion_label: jurisdictionLabel(slug),
      query: String(query || ''),
      total_matching: rows.length,
      returned: Math.min(rows.length, cap),
      normas: rows.slice(0, cap),
    };
  }

  async getArticle({
    jurisdiccion,
    archivo_or_titulo,
    articulo_ref = '',
    pagina = 0,
    limit = 5,
  }) {
    const slug = validateJurisdictionSlug(jurisdiccion);
    const dbp = this.dbPathFor(slug);
    if (!isNonEmptyDbFile(dbp)) {
      return {
        error: `La jurisdicción '${slug}' no está descargada localmente.`,
        sync_hint: `Ejecuta \`lexmx_sync_corpus(scope='${slug}')\` para descargar su base SQLite.`,
      };
    }

    const needleDoc = String(archivo_or_titulo || '').trim();
    if (!needleDoc) {
      return { error: 'Debes indicar `archivo_or_titulo`.' };
    }

    const backend = await ensureSqliteBackend();
    if (!backend) {
      return {
        error: `SQLite integrado (node:sqlite) no disponible en Node ${process.version}. Usa Node >= 22.5 o el ejecutable nativo.`,
      };
    }

    const cap = Math.max(1, Math.min(20, Number.parseInt(String(limit || 5), 10) || 5));
    const db = backend.open(dbp);
    const out = [];
    try {
      let sql = `
        SELECT id, archivo, titulo, clasificacion, anio, ambito, vigencia,
               pagina, orden, articulo_ref, texto
        FROM articulos
        WHERE (LOWER(archivo) LIKE ? OR LOWER(titulo) LIKE ?)
      `;
      const params = [`%${needleDoc.toLowerCase()}%`, `%${needleDoc.toLowerCase()}%`];
      if (String(articulo_ref || '').trim()) {
        sql += ' AND LOWER(articulo_ref) LIKE ?';
        params.push(`%${String(articulo_ref).trim().toLowerCase()}%`);
      }
      const pgNum = Number.parseInt(String(pagina || 0), 10) || 0;
      if (pgNum > 0) {
        sql += ' AND pagina = ?';
        params.push(pgNum);
      }
      sql += " ORDER BY CASE WHEN vigencia = 'Vigente' THEN 0 ELSE 1 END, orden ASC LIMIT ?";
      params.push(cap);

      const rows = db.all(sql, params);
      const hasEdges = Boolean(
        db.get("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='article_edges'")
      );

      for (const r of rows) {
        let edges = [];
        if (hasEdges) {
          try {
            edges = db.all(
              `SELECT relation_type, target_ref, target_archivo, confidence
               FROM article_edges
               WHERE source_article_id = ?
               LIMIT 15`,
              [Number(r.id)]
            );
          } catch {
            edges = [];
          }
        }
        const arch = String(r.archivo || '');
        const pg = Number.parseInt(String(r.pagina || 1), 10) || 1;
        out.push({
          article_id: Number(r.id),
          citation_tag: `[${arch} · ${r.articulo_ref} · p.${pg}]`,
          archivo: arch,
          titulo: String(r.titulo || ''),
          clasificacion: String(r.clasificacion || ''),
          anio: String(r.anio || ''),
          vigencia: String(r.vigencia || ''),
          articulo_ref: String(r.articulo_ref || ''),
          pagina: pg,
          pdf_url: this._pdfUrl(slug, arch, pg),
          texto: String(r.texto || ''),
          graph_edges: edges,
        });
      }
    } finally {
      db.close();
    }

    return {
      jurisdiccion: slug,
      count: out.length,
      articles: out,
      invalidity_alerts: await this.alertsForHits(out),
    };
  }

  loadScjnFederal() {
    const p = path.join(this.dataDir, 'scjn_federal_enriched.json');
    if (!fs.existsSync(p)) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (Array.isArray(raw)) {
        return raw.filter((x) => x && typeof x === 'object');
      }
      if (raw && typeof raw === 'object') {
        for (const key of ['entries', 'rulings', 'items', 'resoluciones']) {
          if (Array.isArray(raw[key])) {
            return raw[key].filter((x) => x && typeof x === 'object');
          }
        }
      }
    } catch {
      return [];
    }
    return [];
  }

  async checkInvalidez({ query = '', tipo = 'all', limit = 30 } = {}) {
    const cap = Math.max(1, Math.min(100, Number.parseInt(String(limit || 30), 10) || 30));
    const q = String(query || '').trim();
    const tNorm = String(tipo || 'all').trim().toLowerCase();
    const kind = ['abrogada', 'abrogadas'].includes(tNorm)
      ? 'abrogadas'
      : tNorm === 'scjn'
        ? 'scjn'
        : 'all';

    let localRows = [];
    const primaryDb = path.join(this.dataDir, 'corpus.db');
    const backend = await ensureSqliteBackend();

    if (backend && isNonEmptyDbFile(primaryDb)) {
      const db = backend.open(primaryDb);
      try {
        const hasTbl = Boolean(
          db.get("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='invalidez_registro'")
        );
        if (hasTbl) {
          const where = [];
          const params = [];
          if (kind === 'scjn') {
            where.push("tipo_invalidez = 'Inválido por SCJN'");
          } else if (kind === 'abrogadas') {
            where.push("tipo_invalidez = 'Abrogada'");
          }
          if (q) {
            const like = `%${q}%`;
            where.push(
              '(norma_titulo LIKE ? OR archivo LIKE ? OR articulos_afectados LIKE ? ' +
              'OR cambio_o_expediente LIKE ? OR motivo_resumen LIKE ?)'
            );
            params.push(like, like, like, like, like);
          }
          const wsql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
          params.push(cap);
          localRows = db.all(`SELECT * FROM invalidez_registro ${wsql} ORDER BY id ASC LIMIT ?`, params);
        }
      } catch {
        localRows = [];
      } finally {
        db.close();
      }
    }

    const fedScjn = [];
    if (kind === 'all' || kind === 'scjn') {
      const qn = normText(q);
      for (const item of this.loadScjnFederal()) {
        if (!qn || normText(JSON.stringify(item)).includes(qn)) {
          fedScjn.push(item);
        }
        if (fedScjn.length >= cap) break;
      }
    }

    return {
      query: q,
      tipo: kind,
      local_registry_count: localRows.length,
      local_registry: localRows,
      scjn_federal_count: fedScjn.length,
      scjn_federal: fedScjn,
    };
  }

  async alertsForHits(hits) {
    if (!Array.isArray(hits) || hits.length === 0) return [];
    const alerts = [];
    const archivos = [...new Set(hits.map((h) => String(h.archivo || '')).filter(Boolean))];
    const primaryDb = path.join(this.dataDir, 'corpus.db');
    const backend = await ensureSqliteBackend();

    if (backend && isNonEmptyDbFile(primaryDb) && archivos.length > 0) {
      const db = backend.open(primaryDb);
      try {
        const hasTbl = Boolean(
          db.get("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='invalidez_registro'")
        );
        if (hasTbl) {
          const ph = archivos.map(() => '?').join(',');
          const rows = db.all(
            `SELECT * FROM invalidez_registro WHERE archivo IN (${ph}) LIMIT 10`,
            archivos
          );
          alerts.push(...rows);
        }
      } catch {
        // Ignorar errores de consulta secundaria
      } finally {
        db.close();
      }
    }

    const hitTitles = hits
      .map((h) => normText(String(h.titulo || '')))
      .filter((t) => t.length >= 8);
    for (const item of this.loadScjnFederal()) {
      const cand = normText(String(item.norma_titulo || item.ley || item.titulo || ''));
      if (cand.length >= 8 && hitTitles.some((t) => t.includes(cand) || cand.includes(t))) {
        alerts.push(item);
      }
    }

    return alerts.slice(0, 10);
  }

  async syncCorpus(scope = 'federal') {
    const clean = String(scope || 'federal').trim().toLowerCase();
    const headers = {};
    if (process.env.HF_TOKEN) {
      headers.Authorization = `Bearer ${process.env.HF_TOKEN}`;
    }

    let matcher;
    if (clean === 'all') {
      matcher = () => true;
    } else if (clean === 'metadata') {
      matcher = (p) =>
        (!p.includes('/') && p.endsWith('.json')) ||
        /^jurisdicciones\/[^/]+\/manifest\.json$/.test(p);
    } else if (clean === 'guerrero') {
      matcher = (p) =>
        p === 'corpus.db' ||
        (!p.includes('/') && p.endsWith('.json')) ||
        p.startsWith('jurisdicciones/guerrero/');
    } else {
      const slugs = clean.split(/[+,]/).map((s) => validateJurisdictionSlug(s));
      matcher = (p) =>
        (!p.includes('/') && p.endsWith('.json')) ||
        slugs.some((s) => p.startsWith(`jurisdicciones/${s}/`));
    }

    const treeUrl = `https://huggingface.co/api/datasets/${HF_DATASET_ID}/tree/main?recursive=true`;
    const tree = await fetchJson(treeUrl, headers);
    const files = (Array.isArray(tree) ? tree : [])
      .filter((entry) => entry && entry.type === 'file' && typeof entry.path === 'string')
      .map((entry) => entry.path)
      .filter((p) => !p.startsWith('.') && matcher(p));

    const downloaded = [];
    let totalBytes = 0;
    for (const remotePath of files) {
      const safeRel = remotePath.split('/').filter((seg) => seg && seg !== '.' && seg !== '..');
      const localPath = path.join(this.dataDir, ...safeRel);
      const encoded = remotePath.split('/').map(encodeURIComponent).join('/');
      const resolveUrl = `https://huggingface.co/datasets/${HF_DATASET_ID}/resolve/main/${encoded}`;
      const bytes = await downloadFileAtomic(resolveUrl, localPath, headers);
      totalBytes += bytes;
      downloaded.push({ path: remotePath, bytes });
    }

    this._manifestUrlsCache.clear();
    const indexed = await this.listJurisdictions(true);
    return {
      synced_scope: clean,
      data_dir: this.dataDir,
      files_downloaded: downloaded.length,
      total_bytes: totalBytes,
      indexed_jurisdictions: indexed,
      total_articulos_locales: indexed.reduce((acc, j) => acc + j.total_articulos, 0),
    };
  }
}

// ---------------------------------------------------------------------------
// Definición de las 8 herramientas MCP (JSON Schema)
// ---------------------------------------------------------------------------

export const TOOLS = [
  {
    name: 'lexmx_status',
    description:
      'Devuelve el estado del servidor MCP de LexMX, jurisdicciones indexadas localmente y totales nacionales.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'lexmx_list_jurisdictions',
    description:
      'Lista las 33 jurisdicciones de México (Federación + 32 estados), tratados internacionales, Corte IDH y jurisprudencia SCJN con estado de indexación local y manifiestos.',
    inputSchema: {
      type: 'object',
      properties: {
        only_indexed: {
          type: 'boolean',
          description: 'Si es true, devuelve únicamente jurisdicciones descargadas localmente.',
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lexmx_search',
    description:
      'Busca artículos y fundamentos legales en LexMX (FTS5 + expansión legal mexicana + RRF + alertas SCJN).',
    inputSchema: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: "Consulta jurídica o referencia de artículo (ej. 'despido injustificado indemnización LFT').",
        },
        jurisdiccion: {
          type: 'string',
          description:
            "Slug ('federal', 'guerrero', 'jalisco', 'ciudad-de-mexico', 'tratados-internacionales', 'corte-idh', 'jurisprudencia-scjn' o combinada 'guerrero+federal').",
          default: 'federal',
        },
        top_k: {
          type: 'integer',
          description: 'Máximo de fragmentos a recuperar (1 a 15).',
          default: 6,
          minimum: 1,
          maximum: 15,
        },
        include_abrogadas: {
          type: 'boolean',
          description: 'Si es true, incluye también normas abrogadas/históricas.',
          default: false,
        },
        clasificacion: {
          type: 'string',
          description: "Filtro opcional (ej. 'Constitución', 'Código', 'Ley Estatal', 'Reglamento').",
          default: '',
        },
      },
      required: ['question'],
      additionalProperties: false,
    },
  },
  {
    name: 'lexmx_list_norms',
    description:
      'Lista las leyes, códigos, constituciones, reglamentos y tratados disponibles en una jurisdicción de México.',
    inputSchema: {
      type: 'object',
      properties: {
        jurisdiccion: {
          type: 'string',
          description: "Slug de jurisdicción (defecto: 'federal').",
          default: 'federal',
        },
        query: {
          type: 'string',
          description: 'Texto opcional para filtrar normas por título o archivo.',
          default: '',
        },
        limit: {
          type: 'integer',
          description: 'Máximo de normas a devolver (1 a 250).',
          default: 50,
          minimum: 1,
          maximum: 250,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lexmx_get_article',
    description:
      'Lee el texto íntegro de artículos exactos en SQLite local junto con sus relaciones del grafo normativo.',
    inputSchema: {
      type: 'object',
      properties: {
        jurisdiccion: {
          type: 'string',
          description: "Slug de jurisdicción (ej. 'federal', 'guerrero').",
        },
        archivo_or_titulo: {
          type: 'string',
          description: 'Nombre de archivo PDF o fragmento del título de la norma.',
        },
        articulo_ref: {
          type: 'string',
          description: "Filtro opcional por referencia de artículo (ej. 'Artículo 123').",
          default: '',
        },
        pagina: {
          type: 'integer',
          description: 'Número de página opcional (0 para omitir).',
          default: 0,
        },
        limit: {
          type: 'integer',
          description: 'Máximo de artículos a devolver (1 a 20).',
          default: 5,
          minimum: 1,
          maximum: 20,
        },
      },
      required: ['jurisdiccion', 'archivo_or_titulo'],
      additionalProperties: false,
    },
  },
  {
    name: 'lexmx_check_invalidez',
    description:
      'Consulta el registro de Invalidez Constitucional (SCJN) y Normas Abrogadas en LexMX.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Texto opcional de búsqueda (ley, expediente, artículo o motivo).',
          default: '',
        },
        tipo: {
          type: 'string',
          description: "Filtro de tipo: 'all', 'scjn' o 'abrogadas'.",
          default: 'all',
        },
        limit: {
          type: 'integer',
          description: 'Máximo de registros a devolver (1 a 100).',
          default: 30,
          minimum: 1,
          maximum: 100,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lexmx_verify_citations',
    description:
      'Audita determinísticamente un borrador jurídico contra los hits recuperados (guardrail anti false-pass).',
    inputSchema: {
      type: 'object',
      properties: {
        answer_text: {
          type: 'string',
          description: 'Texto borrador de respuesta jurídica con citas [archivo · articulo_ref · p.X].',
        },
        hits: {
          type: 'array',
          description: 'Arreglo de hits recuperados por lexmx_search o lexmx_get_article.',
          items: { type: 'object' },
        },
      },
      required: ['answer_text', 'hits'],
      additionalProperties: false,
    },
  },
  {
    name: 'lexmx_sync_corpus',
    description:
      'Descarga bases SQLite oficiales desde Hugging Face (`esauromano/lexgro-corpus`) al directorio local.',
    inputSchema: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          description:
            "Alcance a descargar: 'federal', 'guerrero', 'metadata', 'all', un slug estatal o 'tratados-internacionales', 'corte-idh', 'jurisprudencia-scjn'.",
          default: 'federal',
        },
      },
      additionalProperties: false,
    },
  },
];

// ---------------------------------------------------------------------------
// Despacho de herramientas y servidor MCP JSON-RPC 2.0 sobre stdio
// ---------------------------------------------------------------------------

let engineInstance = null;

function getEngine() {
  const target = resolveDataDir();
  if (!engineInstance || engineInstance.dataDir !== target) {
    engineInstance = new LexMxEngine(target);
  }
  return engineInstance;
}

async function dispatchTool(name, args = {}) {
  const eng = getEngine();
  const backend = await ensureSqliteBackend();

  switch (name) {
    case 'lexmx_status': {
      const directory = await eng.listJurisdictions(false);
      const indexed = directory.filter((j) => j.indexed);
      const inv = await eng.checkInvalidez({ limit: 5000 });
      const scjnLocal = inv.local_registry.filter((r) =>
        String(r.tipo_invalidez || '').toLowerCase().includes('scjn')
      ).length;
      return {
        server: SERVER_NAME,
        version: SERVER_VERSION,
        runtime: {
          node: process.version,
          platform: process.platform,
          sqlite_backend: backend ? backend.kind : 'unavailable',
          ...(backend ? {} : { sqlite_warning: sqliteInitError || 'node:sqlite no disponible' }),
        },
        data_dir: eng.dataDir,
        hf_dataset: HF_DATASET_ID,
        total_jurisdicciones_catalogo: directory.length,
        jurisdicciones_indexadas_localmente: indexed.map((j) => ({
          slug: j.slug,
          nombre: j.nombre,
          total_normas: j.total_normas,
          vigentes: j.vigentes,
          abrogadas: j.abrogadas,
          total_articulos: j.total_articulos,
        })),
        total_articulos_locales: indexed.reduce((acc, j) => acc + j.total_articulos, 0),
        total_normas_locales: indexed.reduce((acc, j) => acc + j.total_normas, 0),
        invalidez_local: {
          total: inv.local_registry_count,
          scjn: scjnLocal,
          abrogadas: Math.max(0, inv.local_registry_count - scjnLocal),
        },
        scjn_federal_enriched_count: eng.loadScjnFederal().length,
        tip:
          "Usa `lexmx_sync_corpus(scope='federal')`, `scope='guerrero'`, `scope='<estado>'`, " +
          "`scope='tratados-internacionales'`, `scope='corte-idh'`, `scope='jurisprudencia-scjn'` o `scope='all'` " +
          'para descargar bases SQLite oficiales desde Hugging Face.',
      };
    }

    case 'lexmx_list_jurisdictions': {
      const entries = await eng.listJurisdictions(Boolean(args.only_indexed));
      return { count: entries.length, jurisdicciones: entries };
    }

    case 'lexmx_search': {
      const cleanQ = String(args.question || '').trim();
      if (!cleanQ) {
        return { error: 'Debes proporcionar una consulta jurídica no vacía en `question`.' };
      }
      try {
        return await eng.search({
          question: cleanQ,
          jurisdiccion: args.jurisdiccion || 'federal',
          top_k: args.top_k ?? 6,
          include_abrogadas: Boolean(args.include_abrogadas),
          clasificacion: args.clasificacion || '',
        });
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    }

    case 'lexmx_list_norms': {
      try {
        return await eng.listNorms({
          jurisdiccion: args.jurisdiccion || 'federal',
          query: args.query || '',
          limit: args.limit ?? 50,
        });
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    }

    case 'lexmx_get_article': {
      try {
        return await eng.getArticle({
          jurisdiccion: args.jurisdiccion,
          archivo_or_titulo: args.archivo_or_titulo,
          articulo_ref: args.articulo_ref || '',
          pagina: args.pagina ?? 0,
          limit: args.limit ?? 5,
        });
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    }

    case 'lexmx_check_invalidez': {
      return await eng.checkInvalidez({
        query: args.query || '',
        tipo: args.tipo || 'all',
        limit: args.limit ?? 30,
      });
    }

    case 'lexmx_verify_citations': {
      return verifyLegalAnswer(args.answer_text, args.hits);
    }

    case 'lexmx_sync_corpus': {
      try {
        return await eng.syncCorpus(args.scope || 'federal');
      } catch (err) {
        return { error: err instanceof Error ? err.message : String(err) };
      }
    }

    default:
      throw Object.assign(new Error(`Herramienta desconocida: ${name}`), { code: -32602 });
  }
}

function sendJsonRpc(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handleJsonRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
  const id = hasId ? msg.id : null;
  const method = msg.method;

  // Notificaciones (sin id) no llevan respuesta
  if (!hasId) {
    return;
  }

  try {
    switch (method) {
      case 'initialize': {
        const requested = msg.params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested)
          ? requested
          : DEFAULT_PROTOCOL_VERSION;
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: {
              tools: { listChanged: false },
            },
            serverInfo: {
              name: SERVER_NAME,
              version: SERVER_VERSION,
            },
            instructions: SERVER_INSTRUCTIONS,
          },
        });
        return;
      }

      case 'ping': {
        sendJsonRpc({ jsonrpc: '2.0', id, result: {} });
        return;
      }

      case 'tools/list': {
        sendJsonRpc({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
        return;
      }

      case 'resources/list': {
        sendJsonRpc({ jsonrpc: '2.0', id, result: { resources: [] } });
        return;
      }

      case 'prompts/list': {
        sendJsonRpc({ jsonrpc: '2.0', id, result: { prompts: [] } });
        return;
      }

      case 'tools/call': {
        const toolName = msg.params?.name;
        const toolArgs = msg.params?.arguments || {};
        if (!toolName || typeof toolName !== 'string') {
          sendJsonRpc({
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: 'Falta params.name en tools/call' },
          });
          return;
        }
        try {
          const payload = await dispatchTool(toolName, toolArgs);
          sendJsonRpc({
            jsonrpc: '2.0',
            id,
            result: {
              content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
              isError: false,
            },
          });
        } catch (err) {
          const code = typeof err?.code === 'number' ? err.code : null;
          if (code !== null) {
            sendJsonRpc({
              jsonrpc: '2.0',
              id,
              error: { code, message: err.message },
            });
          } else {
            sendJsonRpc({
              jsonrpc: '2.0',
              id,
              result: {
                content: [
                  {
                    type: 'text',
                    text: JSON.stringify(
                      { error: err instanceof Error ? err.message : String(err) },
                      null,
                      2
                    ),
                  },
                ],
                isError: true,
              },
            });
          }
        }
        return;
      }

      default: {
        sendJsonRpc({
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Método no encontrado: ${method}` },
        });
      }
    }
  } catch (err) {
    sendJsonRpc({
      jsonrpc: '2.0',
      id,
      error: {
        code: -32603,
        message: err instanceof Error ? err.message : String(err),
      },
    });
  }
}

export function startStdioServer() {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  let queue = Promise.resolve();
  rl.on('line', (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    queue = queue.then(async () => {
      let msg;
      try {
        msg = JSON.parse(line);
      } catch (err) {
        sendJsonRpc({
          jsonrpc: '2.0',
          id: null,
          error: {
            code: -32700,
            message: `JSON inválido: ${err instanceof Error ? err.message : String(err)}`,
          },
        });
        return;
      }
      await handleJsonRpcMessage(msg);
    });
  });

  rl.on('close', () => {
    queue.finally(() => {
      process.exit(0);
    });
  });
}

if (process.env.LEXMX_MCP_NO_AUTOSTART !== '1') {
  startStdioServer();
}
