"""Servidor MCP oficial (transporte stdio) de LexMX — Modo consulta remota (cero descargas)."""

from __future__ import annotations

import json
import logging
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

try:
    from mcp.server.mcpserver import MCPServer as _MCPServer
except ImportError:  # pragma: no cover - compatibilidad con mcp 1.x
    from mcp.server.fastmcp import FastMCP as _MCPServer

from .engine import LexMxEngine, verify_legal_answer

logging.basicConfig(
    level=logging.WARNING,
    format="%(asctime)s [lexmx-mcp] %(levelname)s %(message)s",
    stream=sys.stderr,
)

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_REMOTE_MCP_URL = "https://esauromano-lexmx.hf.space/api/mcp"


def _remote_mcp_url() -> str:
    return (os.environ.get("LEXMX_REMOTE_URL") or DEFAULT_REMOTE_MCP_URL).strip()


def _is_local_only() -> bool:
    return os.environ.get("LEXMX_LOCAL_ONLY", "").strip() == "1"


def _resolve_data_dir() -> Path:
    env_dir = os.environ.get("LEXMX_DATA_DIR") or os.environ.get("LEXGRO_DATA_DIR")
    if env_dir:
        return Path(env_dir).expanduser().resolve()
    local_data = REPO_ROOT / "data"
    if (local_data / "corpus.db").is_file() or (local_data / "jurisdicciones").is_dir():
        return local_data.resolve()
    return (Path.home() / ".lexmx-mcp" / "data").resolve()


_ENGINE: LexMxEngine | None = None


def get_engine() -> LexMxEngine:
    global _ENGINE
    target = _resolve_data_dir()
    if _ENGINE is None or _ENGINE.data_dir != target:
        _ENGINE = LexMxEngine(target)
    return _ENGINE


def _call_remote_mcp(tool_name: str, arguments: dict[str, Any]) -> dict[str, Any]:
    endpoint = _remote_mcp_url()
    payload = json.dumps(
        {
            "jsonrpc": "2.0",
            "id": int(time.time() * 1000),
            "method": "tools/call",
            "params": {"name": tool_name, "arguments": arguments},
        },
        ensure_ascii=False,
    ).encode("utf-8")

    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": "lexmx-mcp/1.2.0",
    }
    hf_token = os.environ.get("HF_TOKEN", "").strip()
    if hf_token:
        headers["Authorization"] = f"Bearer {hf_token}"

    last_err: Exception | None = None
    for attempt in range(2):
        req = urllib.request.Request(endpoint, data=payload, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=45) as resp:
                raw = resp.read().decode("utf-8")
            parsed = json.loads(raw)
            if isinstance(parsed, dict) and parsed.get("error"):
                err = parsed["error"]
                msg = err.get("message") if isinstance(err, dict) else str(err)
                return {"error": msg, "remote_endpoint": endpoint}
            result = parsed.get("result") if isinstance(parsed, dict) else None
            content = result.get("content") if isinstance(result, dict) else None
            if isinstance(content, list) and content and isinstance(content[0], dict):
                txt = content[0].get("text")
                if isinstance(txt, str):
                    try:
                        return json.loads(txt)
                    except ValueError:
                        return {"text": txt, "remote_endpoint": endpoint}
            return result if isinstance(result, dict) else {"error": "Respuesta vacía del servidor LexMX.", "remote_endpoint": endpoint}
        except (urllib.error.URLError, TimeoutError, ValueError, OSError) as exc:
            last_err = exc
            if attempt == 0:
                time.sleep(1.5)
    return {
        "error": f"No se pudo conectar al servidor LexMX ({endpoint}): {last_err}",
        "remote_endpoint": endpoint,
    }


mcp = _MCPServer(
    "lexmx",
    instructions=(
        "Servidor MCP jurídico nacional e internacional de México (LexMX · modo consulta remota sin descargar bases · "
        "corpus `esauromano/lexmx-corpus` · 32 estados completos + Federación + Legislación Municipal (`municipales`) + "
        "Tratados Internacionales de Derechos Humanos + Sentencias Corte IDH + Jurisprudencias SCJN). "
        "Flujo recomendado: 1) Busca fundamentos con `lexmx_search` (ej. 'federal', 'guerrero+federal', "
        "'municipales+guerrero', 'tratados-internacionales', 'corte-idh', 'jurisprudencia-scjn'); "
        "2) Lee el texto íntegro y reformas con `lexmx_get_article`; "
        "3) Revisa alertas constitucionales con `lexmx_check_invalidez`; "
        "4) Cita siempre `[archivo · articulo_ref · p.X]` y audita tu borrador con `lexmx_verify_citations`."
    ),
)


@mcp.tool()
def lexmx_status() -> dict[str, Any]:
    """Devuelve el estado del servidor MCP de LexMX, jurisdicciones indexadas y totales nacionales (sin descargas)."""
    if not _is_local_only():
        return _call_remote_mcp("lexmx_status", {})
    eng = get_engine()
    directory = eng.list_jurisdictions(only_indexed=False)
    indexed = [j for j in directory if j["indexed"]]
    inv = eng.check_invalidez(limit=5000)
    scjn_local = sum(1 for r in inv["local_registry"] if "scjn" in str(r.get("tipo_invalidez", "")).lower())
    return {
        "server": "lexmx-mcp",
        "version": "1.2.0",
        "mode": "local_readonly",
        "data_dir": str(eng.data_dir),
        "remote_endpoint": _remote_mcp_url(),
        "total_jurisdicciones_catalogo": len(directory),
        "jurisdicciones_indexadas_localmente": [
            {
                "slug": j["slug"],
                "nombre": j["nombre"],
                "total_normas": j["total_normas"],
                "vigentes": j["vigentes"],
                "abrogadas": j["abrogadas"],
                "total_articulos": j["total_articulos"],
            }
            for j in indexed
        ],
        "total_articulos_locales": sum(j["total_articulos"] for j in indexed),
        "total_normas_locales": sum(j["total_normas"] for j in indexed),
        "invalidez_local": {
            "total": inv["local_registry_count"],
            "scjn": scjn_local,
            "abrogadas": inv["local_registry_count"] - scjn_local,
        },
        "scjn_federal_enriched_count": len(eng.load_scjn_federal()),
    }


@mcp.tool()
def lexmx_list_jurisdictions(only_indexed: bool = False) -> dict[str, Any]:
    """Lista las 33 jurisdicciones de México + Legislación Municipal + Tratados DH + Corte IDH + SCJN disponibles para consulta."""
    if not _is_local_only():
        return _call_remote_mcp("lexmx_list_jurisdictions", {"only_indexed": bool(only_indexed)})
    entries = get_engine().list_jurisdictions(only_indexed=bool(only_indexed))
    return {"count": len(entries), "jurisdicciones": entries}


@mcp.tool()
def lexmx_search(
    question: str,
    jurisdiccion: str = "federal",
    top_k: int = 6,
    include_abrogadas: bool = False,
    clasificacion: str = "",
) -> dict[str, Any]:
    """Busca artículos, tratados internacionales, sentencias Corte IDH y jurisprudencias SCJN en LexMX (solo consulta)."""
    clean_q = (question or "").strip()
    if not clean_q:
        return {"error": "Debes proporcionar una consulta jurídica no vacía en `question`."}
    if not _is_local_only():
        return _call_remote_mcp(
            "lexmx_search",
            {
                "question": clean_q,
                "jurisdiccion": jurisdiccion or "federal",
                "top_k": int(top_k or 6),
                "include_abrogadas": bool(include_abrogadas),
                "clasificacion": clasificacion or "",
            },
        )
    try:
        return get_engine().search(
            question=clean_q,
            jurisdiccion=jurisdiccion or "federal",
            top_k=top_k,
            include_abrogadas=include_abrogadas,
            clasificacion=clasificacion or "",
        )
    except ValueError as exc:
        return {"error": str(exc)}


@mcp.tool()
def lexmx_list_norms(jurisdiccion: str = "federal", query: str = "", limit: int = 50) -> dict[str, Any]:
    """Lista las leyes, códigos, constituciones, reglamentos y tratados disponibles en una jurisdicción."""
    if not _is_local_only():
        return _call_remote_mcp(
            "lexmx_list_norms",
            {"jurisdiccion": jurisdiccion or "federal", "query": query or "", "limit": int(limit or 50)},
        )
    try:
        return get_engine().list_norms(jurisdiccion=jurisdiccion or "federal", query=query or "", limit=limit)
    except ValueError as exc:
        return {"error": str(exc)}


@mcp.tool()
def lexmx_get_article(
    jurisdiccion: str,
    archivo_or_titulo: str,
    articulo_ref: str = "",
    pagina: int = 0,
    limit: int = 5,
) -> dict[str, Any]:
    """Lee el texto íntegro de artículos exactos junto con sus relaciones del grafo normativo."""
    if not _is_local_only():
        return _call_remote_mcp(
            "lexmx_get_article",
            {
                "jurisdiccion": jurisdiccion,
                "archivo_or_titulo": archivo_or_titulo,
                "articulo_ref": articulo_ref or "",
                "pagina": int(pagina or 0),
                "limit": int(limit or 5),
            },
        )
    try:
        return get_engine().get_article(
            jurisdiccion=jurisdiccion,
            archivo_or_titulo=archivo_or_titulo,
            articulo_ref=articulo_ref,
            pagina=pagina,
            limit=limit,
        )
    except ValueError as exc:
        return {"error": str(exc)}


@mcp.tool()
def lexmx_check_invalidez(query: str = "", tipo: str = "all", limit: int = 30) -> dict[str, Any]:
    """Consulta el registro de Invalidez Constitucional (SCJN) y Normas Abrogadas en LexMX."""
    if not _is_local_only():
        return _call_remote_mcp(
            "lexmx_check_invalidez",
            {"query": query or "", "tipo": tipo or "all", "limit": int(limit or 30)},
        )
    return get_engine().check_invalidez(query=query or "", tipo=tipo or "all", limit=limit)


@mcp.tool()
def lexmx_verify_citations(answer_text: str, hits: list[dict[str, Any]]) -> dict[str, Any]:
    """Audita determinísticamente un borrador jurídico contra los hits recuperados (guardrail anti false-pass)."""
    return verify_legal_answer(answer_text, hits)


def main() -> None:
    mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
