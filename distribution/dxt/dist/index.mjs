#!/usr/bin/env node
/**
 * LexMX MCP v1.2.0 — Cliente MCP ligero en Node.js puro (solo consulta remota, cero descargas).
 *
 * Propiedades de seguridad y compatibilidad:
 * - CERO escrituras en disco (no descarga bases SQLite ni crea archivos locales).
 * - CERO dependencias externas y sin SQLite local (compatible con Node.js >= 18).
 * - CERO ejecución de comandos del sistema ni evaluación dinámica.
 * - Solo realiza consultas HTTPS POST JSON-RPC 2.0 de solo lectura contra el servidor oficial
 *   de LexMX en Hugging Face Space (https://esauromano-lexmx.hf.space/api/mcp).
 * - Expone 7 herramientas jurídicas listas al instante (33 jurisdicciones de México +
 *   Tratados Internacionales DH + Sentencias Corte IDH + Jurisprudencia SCJN).
 */

import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import readline from 'node:readline';

const SERVER_NAME = 'lexmx-mcp';
const SERVER_VERSION = '1.2.0';
const DEFAULT_PROTOCOL_VERSION = '2024-11-05';
const SUPPORTED_PROTOCOL_VERSIONS = new Set([
  '2024-11-05',
  '2025-03-26',
  '2025-06-18',
]);

const DEFAULT_REMOTE_MCP_URL = 'https://esauromano-lexmx.hf.space/api/mcp';

function getRemoteMcpUrl() {
  return String(process.env.LEXMX_REMOTE_URL || DEFAULT_REMOTE_MCP_URL).trim();
}

const SERVER_INSTRUCTIONS =
  'Servidor MCP jurídico nacional e internacional de México (LexMX · consulta remota en vivo, 0 descargas locales · ' +
  'corpus `esauromano/lexmx-corpus` · 32 estados completos + Federación + Legislación Municipal (`municipales`) + ' +
  'Tratados Internacionales de Derechos Humanos + Sentencias Corte IDH + Jurisprudencias SCJN). ' +
  'Flujo recomendado: 1) Busca fundamentos con `lexmx_search` (ej. "federal", "guerrero+federal", "municipales+guerrero", ' +
  '"tratados-internacionales", "corte-idh", "jurisprudencia-scjn"); ' +
  '2) Lee el texto íntegro y reformas con `lexmx_get_article`; ' +
  '3) Revisa alertas constitucionales con `lexmx_check_invalidez`; ' +
  '4) Cita siempre `[archivo · articulo_ref · p.X]`, audita tu borrador con `lexmx_verify_citations` ' +
  'y entrega los enlaces oficiales (`official_source_url`) para cotejo directo contra DOF / Periódico Oficial / SCJN.';

// ---------------------------------------------------------------------------
// Verificador determinista de citas (con enlaces a fuentes oficiales)
// ---------------------------------------------------------------------------

const BRACKET_RE = /\[([^\[\]\n]{4,180})\]/g;
const BRACKET_PAGE_RE = /(?:p\.?|p[áa]g\.?)\s*(\d+)/i;
const CIT_LOOKALIKE_RE = /(?:\.pdf\b|\.txt\b|\.json\b|·|\bp\.?\s*\d+\b|\bart[íi]culo\b|\bart\.?\s*\d+)/i;
const ART_REF_NUM_RE = /\bart[íi]culos?\s+(\d+(?:\s*(?:bis|ter|qu[aá]ter|quinquies|[a-z]))?)\b/gi;
const REF_NORM_RE = /\barts?\.?\s*(\d+)/gi;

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

function extractArticleTokens(text) {
  const norm = normalizeLegalReferences(text).toLowerCase();
  const out = new Set();
  for (const m of norm.matchAll(ART_REF_NUM_RE)) {
    out.add(m[1].replace(/\s+/g, ' ').trim());
  }
  return out;
}

export function verifyLegalAnswer(answerText, hits) {
  const cleanAns = String(answerText || '').trim();
  const verificationScope =
    'Audita determinísticamente que cada cita del borrador coincida con los fragmentos recuperados ' +
    'del corpus oficial indexado en LexMX y adjunta los enlaces oficiales primarios (DOF / SCJN / ' +
    'Congreso estatal / Corte IDH) para cotejo directo antes de presentar un escrito judicial.';

  if (!cleanAns) {
    return {
      ok: false,
      matched_citations: [],
      invalid_citations: [],
      out_of_context_articles: [],
      missing_abrogada_warning: false,
      errors: ['Respuesta vacía'],
      official_sources: [],
      verification_scope: verificationScope,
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
      official_sources: [],
      verification_scope: verificationScope,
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
        let overlap = false;
        for (const a of citedArtNums) {
          if (refNums.has(a)) {
            overlap = true;
            break;
          }
        }
        if (citedArtNums.size > 0 && !overlap) continue;
        if (citedArtNums.size === 0 && !innerNorm.includes(refNorm)) continue;
      }

      foundHit = h;
      break;
    }

    if (foundHit) {
      matchedCitations.push(m[0]);
      matchedHits.push(foundHit);
    } else {
      invalidCitations.push(m[0]);
    }
  }

  const outOfContext = [];
  for (const a of extractArticleTokens(cleanAns)) {
    if (!allowedArticles.has(a)) outOfContext.push(a);
  }
  outOfContext.sort();

  const ansLow = normText(cleanAns);
  const citedAbrogada = matchedHits.some(
    (h) => String(h.vigencia || '').toLowerCase() === 'abrogada'
  );
  const warnsAbrogada =
    ansLow.includes('abrogad') || ansLow.includes('no vigente') || ansLow.includes('historico');
  const missingAbrogadaWarning = citedAbrogada && !warnsAbrogada;

  const errors = [];
  if (invalidCitations.length > 0) {
    errors.push(`Citas inexistentes en los fragmentos recuperados: ${invalidCitations.join(', ')}`);
  }
  if (outOfContext.length > 0) {
    errors.push(`Artículos mencionados fuera de contexto: ${outOfContext.join(', ')}`);
  }
  if (missingAbrogadaWarning) {
    errors.push('Se citó una norma Abrogada sin advertirlo explícitamente.');
  }
  if (matchedCitations.length === 0) {
    errors.push('La respuesta no contiene citas verificables en formato [archivo · articulo_ref · p.X].');
  }

  const officialSources = normHits.map((h) => {
    const arch = String(h.archivo || '');
    const ref = String(h.articulo_ref || '');
    const pg = Number.parseInt(String(h.pagina || 1), 10) || 1;
    return {
      citation_tag: `[${arch} · ${ref} · p.${pg}]`,
      titulo: String(h.titulo || ''),
      vigencia: String(h.vigencia || 'Vigente'),
      official_source_url: String(h.official_source_url || h.pdf_url || ''),
      excerpt: String(h.texto || '').slice(0, 360),
    };
  });

  return {
    ok: errors.length === 0,
    matched_citations: matchedCitations,
    invalid_citations: invalidCitations,
    out_of_context_articles: outOfContext,
    missing_abrogada_warning: missingAbrogadaWarning,
    errors,
    official_sources: officialSources,
    verification_scope: verificationScope,
  };
}

// ---------------------------------------------------------------------------
// Definición de las 7 herramientas MCP de solo consulta (cero descargas)
// ---------------------------------------------------------------------------

export const TOOLS = [
  {
    name: 'lexmx_status',
    description:
      'Devuelve el estado del servidor remoto de LexMX, jurisdicciones indexadas y totales nacionales (sin descargas locales).',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'lexmx_list_jurisdictions',
    description:
      'Lista las 33 jurisdicciones de México (Federación + 32 estados), tratados internacionales, Corte IDH y jurisprudencia SCJN disponibles en vivo.',
    inputSchema: {
      type: 'object',
      properties: {
        only_indexed: {
          type: 'boolean',
          description: 'Si es true, devuelve únicamente jurisdicciones con base indexada en el servidor.',
          default: false,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lexmx_search',
    description:
      'Busca artículos, tratados internacionales, sentencias Corte IDH y criterios SCJN en vivo en LexMX (FTS5 + expansión jurídica mexicana + RRF + alertas SCJN).',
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
            "Slug ('federal', 'guerrero', 'jalisco', 'ciudad-de-mexico', 'municipales', 'tratados-internacionales', 'corte-idh', 'jurisprudencia-scjn' o combinada 'municipales+guerrero', 'guerrero+federal').",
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
      'Lista las leyes, códigos, constituciones, reglamentos, tratados o sentencias disponibles en una jurisdicción.',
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
          description: 'Máximo de normas a devolver (1 a 100).',
          default: 40,
          minimum: 1,
          maximum: 100,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'lexmx_get_article',
    description:
      'Lee el texto íntegro de artículos exactos en el servidor LexMX junto con sus relaciones del grafo normativo.',
    inputSchema: {
      type: 'object',
      properties: {
        jurisdiccion: {
          type: 'string',
          description: "Slug de jurisdicción (ej. 'federal', 'guerrero').",
        },
        archivo_or_titulo: {
          type: 'string',
          description: 'Nombre del archivo o fragmento del título de la norma.',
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
      'Audita determinísticamente un borrador jurídico contra los fragmentos recuperados y devuelve enlaces oficiales directos (DOF/SCJN/Congreso) para cotejo.',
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
];

const REMOTE_TOOL_NAMES = new Set([
  'lexmx_status',
  'lexmx_list_jurisdictions',
  'lexmx_search',
  'lexmx_list_norms',
  'lexmx_get_article',
  'lexmx_check_invalidez',
]);

// ---------------------------------------------------------------------------
// Cliente HTTPS POST JSON-RPC 2.0 (solo lectura, cero escritura en disco)
// ---------------------------------------------------------------------------

function postJson(urlStr, bodyObj, timeoutMs = 45000, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) {
      reject(new Error('Demasiadas redirecciones HTTP al consultar LexMX.'));
      return;
    }
    const parsed = new URL(urlStr);
    const transport = parsed.protocol === 'http:' ? http : https;
    const payload = Buffer.from(JSON.stringify(bodyObj), 'utf8');
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'Content-Length': String(payload.length),
      'User-Agent': `${SERVER_NAME}/${SERVER_VERSION}`,
    };
    if (process.env.HF_TOKEN) {
      headers.Authorization = `Bearer ${process.env.HF_TOKEN}`;
    }

    const req = transport.request(
      parsed,
      { method: 'POST', headers, timeout: timeoutMs },
      (res) => {
        const status = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, parsed).toString();
          postJson(nextUrl, bodyObj, timeoutMs, redirects + 1).then(resolve, reject);
          return;
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (status < 200 || status >= 300) {
            reject(new Error(`HTTP ${status} desde ${urlStr}: ${text.slice(0, 240)}`));
            return;
          }
          try {
            resolve(JSON.parse(text));
          } catch (err) {
            reject(new Error(`Respuesta JSON inválida desde ${urlStr}: ${err.message}`));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Tiempo de espera agotado (${timeoutMs}ms) consultando ${urlStr}`));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function callRemoteMcpTool(toolName, toolArgs = {}) {
  const endpoint = getRemoteMcpUrl();
  const rpcBody = {
    jsonrpc: '2.0',
    id: Date.now(),
    method: 'tools/call',
    params: {
      name: toolName,
      arguments: toolArgs || {},
    },
  };

  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const resp = await postJson(endpoint, rpcBody, 45000);
      if (resp?.error) {
        return { error: resp.error.message || JSON.stringify(resp.error), remote_endpoint: endpoint };
      }
      const content = resp?.result?.content;
      if (Array.isArray(content) && content.length > 0 && typeof content[0]?.text === 'string') {
        try {
          return JSON.parse(content[0].text);
        } catch {
          return { text: content[0].text, remote_endpoint: endpoint };
        }
      }
      return resp?.result || { error: 'Respuesta vacía del servidor remoto LexMX.', remote_endpoint: endpoint };
    } catch (err) {
      lastErr = err;
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
  }
  return {
    error: `No se pudo conectar al servidor LexMX (${endpoint}): ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
    remote_endpoint: endpoint,
  };
}

async function dispatchTool(name, args = {}) {
  if (name === 'lexmx_verify_citations') {
    return verifyLegalAnswer(args.answer_text, args.hits);
  }
  if (REMOTE_TOOL_NAMES.has(name)) {
    return await callRemoteMcpTool(name, args);
  }
  throw Object.assign(new Error(`Herramienta desconocida: ${name}`), { code: -32602 });
}

// ---------------------------------------------------------------------------
// Transporte MCP JSON-RPC 2.0 sobre stdio
// ---------------------------------------------------------------------------

function sendJsonRpc(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handleJsonRpcMessage(msg) {
  if (!msg || typeof msg !== 'object') return;
  const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
  const id = hasId ? msg.id : null;
  const method = msg.method;

  if (!hasId) return;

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
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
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
            sendJsonRpc({ jsonrpc: '2.0', id, error: { code, message: err.message } });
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
