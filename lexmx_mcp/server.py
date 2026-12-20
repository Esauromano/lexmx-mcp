"""Servidor MCP oficial (transporte stdio) de LexMX."""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path
from typing import Any

try:
    from mcp.server.mcpserver import MCPServer as _MCPServer
except ImportError:  # pragma: no cover - compatibilidad con mcp 1.x
    from mcp.server.fastmcp import FastMCP as _MCPServer

from .engine import HF_DATASET_ID, LexMxEngine, verify_legal_answer

logging.basicConfig(
    level=logging.WARNING,
    format="%(asctime)s [lexmx-mcp] %(levelname)s %(message)s",
    stream=sys.stderr,
)

REPO_ROOT = Path(__file__).resolve().parent.parent


def _resolve_data_dir() -> Path:
    env_dir = os.environ.get("LEXGRO_DATA_DIR") or os.environ.get("LEXMX_DATA_DIR")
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


mcp = _MCPServer(
    "lexmx",
    instructions=(
        "Servidor MCP jurídico nacional e internacional de México (LexMX · 33 jurisdicciones + Tratados "
        "Internacionales de Derechos Humanos + Sentencias Corte IDH + Jurisprudencias y Criterios Vigentes SCJN). "
        "Flujo recomendado: 1) Busca fundamentos con `lexmx_search` (ej. 'federal', 'guerrero+federal', "
        "'tratados-internacionales', 'corte-idh', 'jurisprudencia-scjn'); "
        "2) Lee el texto íntegro y reformas con `lexmx_get_article`; "
        "3) Revisa alertas constitucionales con `lexmx_check_invalidez`; "
        "4) Cita siempre `[archivo · articulo_ref · p.X]` y audita tu borrador con `lexmx_verify_citations`."
    ),
)


@mcp.tool()
def lexmx_status() -> dict[str, Any]:
    """Devuelve el estado del servidor MCP de LexMX, jurisdicciones indexadas localmente y totales nacionales."""
    eng = get_engine()
    directory = eng.list_jurisdictions(only_indexed=False)
    indexed = [j for j in directory if j["indexed"]]
    inv = eng.check_invalidez(limit=5000)
    scjn_local = sum(1 for r in inv["local_registry"] if "scjn" in str(r.get("tipo_invalidez", "")).lower())
    return {
        "server": "lexmx-mcp",
        "data_dir": str(eng.data_dir),
        "hf_dataset": HF_DATASET_ID,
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
        "tip": (
            "Usa `lexmx_sync_corpus(scope='federal')`, `scope='guerrero'`, `scope='<estado>'` o `scope='all'` "
            "para descargar bases SQLite oficiales desde Hugging Face."
        ),
    }


@mcp.tool()
def lexmx_list_jurisdictions(only_indexed: bool = False) -> dict[str, Any]:
    """Lista las 33 jurisdicciones de México (Federación + 32 estados) con estado de indexación local y manifiestos."""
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
    """Busca artículos, tratados internacionales, sentencias Corte IDH y jurisprudencias SCJN en LexMX.

    Args:
        question: Consulta jurídica o referencia de artículo (ej. 'despido injustificado LFT', 'control de convencionalidad CADH', 'Campo Algodonero reparaciones').
        jurisdiccion: Slug ('federal', 'guerrero', 'tratados-internacionales', 'corte-idh', 'jurisprudencia-scjn', o combinada como 'federal+tratados-internacionales+jurisprudencia-scjn').
        top_k: Máximo de fragmentos a recuperar (1 a 15).
        include_abrogadas: Si es True, incluye también normas abrogadas/históricas.
        clasificacion: Filtro opcional (ej. 'Constitución', 'Código', 'Tratado Internacional', 'Sentencia Corte IDH', 'Jurisprudencia').
    """
    clean_q = (question or "").strip()
    if not clean_q:
        return {"error": "Debes proporcionar una consulta jurídica no vacía en `question`."}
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
    """Lista las leyes, códigos, constituciones y reglamentos disponibles en una jurisdicción de México."""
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
    """Lee el texto íntegro de artículos exactos en SQLite local junto con sus relaciones del grafo normativo."""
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
    return get_engine().check_invalidez(query=query or "", tipo=tipo or "all", limit=limit)


@mcp.tool()
def lexmx_verify_citations(answer_text: str, hits: list[dict[str, Any]]) -> dict[str, Any]:
    """Audita determinísticamente un borrador jurídico contra los hits recuperados (guardrail anti false-pass)."""
    return verify_legal_answer(answer_text, hits)


@mcp.tool()
def lexmx_sync_corpus(scope: str = "federal") -> dict[str, Any]:
    """Descarga bases SQLite oficiales desde Hugging Face (`esauromano/lexgro-corpus`) al directorio local."""
    try:
        return get_engine().sync_corpus(scope=scope or "federal")
    except ValueError as exc:
        return {"error": str(exc)}


def main() -> None:
    mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
