"""Pruebas unitarias y E2E sobre protocolo MCP stdio para el paquete standalone `lexmx-mcp`."""

from __future__ import annotations

import asyncio
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from lexmx_mcp.engine import LexMxEngine, verify_legal_answer

REPO_ROOT = Path(__file__).resolve().parent.parent
LAUNCHER = str(REPO_ROOT / "launcher_mcp.sh")

EXPECTED_TOOLS = {
    "lexmx_status",
    "lexmx_list_jurisdictions",
    "lexmx_search",
    "lexmx_list_norms",
    "lexmx_get_article",
    "lexmx_check_invalidez",
    "lexmx_verify_citations",
}


def _create_mini_corpus(data_dir: Path) -> None:
    """Crea una base SQLite mínima compatible con el esquema oficial de LexMX para pruebas aisladas."""
    fed_dir = data_dir / "jurisdicciones" / "federal"
    fed_dir.mkdir(parents=True, exist_ok=True)
    dbp = fed_dir / "corpus.db"
    con = sqlite3.connect(str(dbp))
    con.executescript(
        """
        CREATE TABLE normas (
            archivo TEXT PRIMARY KEY,
            titulo TEXT, clasificacion TEXT, anio TEXT, ambito TEXT, vigencia TEXT, total_paginas INTEGER
        );
        CREATE TABLE articulos (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            archivo TEXT, titulo TEXT, clasificacion TEXT, anio TEXT, ambito TEXT,
            vigencia TEXT, pagina INTEGER, orden INTEGER, articulo_ref TEXT, texto TEXT
        );
        CREATE VIRTUAL TABLE articulos_fts USING fts5(titulo, articulo_ref, texto, content='articulos', content_rowid='id');
        CREATE TABLE article_edges (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            source_article_id INTEGER NOT NULL,
            target_article_id INTEGER,
            relation_type TEXT NOT NULL,
            target_ref TEXT NOT NULL DEFAULT '',
            target_archivo TEXT NOT NULL DEFAULT '',
            confidence REAL NOT NULL DEFAULT 1.0,
            created_at TEXT NOT NULL DEFAULT ''
        );
        INSERT INTO normas VALUES ('LFT.pdf', 'Ley Federal del Trabajo', 'Ley Federal', '2024', 'Federal', 'Vigente', 320);
        INSERT INTO articulos (archivo, titulo, clasificacion, anio, ambito, vigencia, pagina, orden, articulo_ref, texto)
        VALUES ('LFT.pdf', 'Ley Federal del Trabajo', 'Ley Federal', '2024', 'Federal', 'Vigente', 14, 1, 'Artículo 48',
                'El trabajador podrá solicitar ante la Autoridad Conciliadora la reinstalación o indemnización constitucional de tres meses de salario por despido injustificado.');
        INSERT INTO articulos_fts (rowid, titulo, articulo_ref, texto)
        SELECT id, titulo, articulo_ref, texto FROM articulos;
        INSERT INTO article_edges (source_article_id, relation_type, target_ref, target_archivo, confidence)
        VALUES (1, 'cites', 'Artículo 47', 'LFT.pdf', 0.95);
        """
    )
    con.commit()
    con.close()

    # Registro mínimo SCJN federal
    (data_dir / "scjn_federal_enriched.json").write_text(
        json.dumps(
            [
                {
                    "expediente": "AI 117/2024",
                    "norma_titulo": "Ley Federal del Trabajo",
                    "motivo_resumen": "Criterio de prueba SCJN para verificación de alertas.",
                }
            ],
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )


class TestStandaloneLexMxMcp(unittest.TestCase):
    def test_01_engine_and_verifier_unit(self):
        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            _create_mini_corpus(data_dir)
            eng = LexMxEngine(data_dir)

            jlist = eng.list_jurisdictions()
            self.assertEqual(len(jlist), 37)
            self.assertTrue(any(j["slug"] == "federal" and j["indexed"] for j in jlist))
            self.assertTrue(any(j["slug"] == "municipales" for j in jlist))

            from lexmx_mcp.engine import HF_DATASET_ID, jurisdiction_label, validate_jurisdiction_slug

            self.assertEqual(validate_jurisdiction_slug("municipales"), "municipales")
            self.assertEqual(jurisdiction_label("municipales"), "Legislación Municipal (México)")
            self.assertEqual(
                jurisdiction_label("municipales+guerrero"),
                "Legislación Municipal (México) + Guerrero",
            )
            self.assertEqual(HF_DATASET_ID, "esauromano/lexmx-corpus")

            res = eng.search("despido injustificado indemnización LFT", jurisdiccion="federal", top_k=3)
            self.assertEqual(res["total_hits"], 1)
            hit = res["hits"][0]
            self.assertEqual(hit["citation_tag"], "[LFT.pdf · Artículo 48 · p.14]")

            ok = verify_legal_answer(f"Corresponden 3 meses de salario {hit['citation_tag']}.", res["hits"])
            self.assertTrue(ok["ok"], ok)

            bad = verify_legal_answer("Según [INVENTADA.pdf · Artículo 999 · p.99].", res["hits"])
            self.assertFalse(bad["ok"])
            self.assertTrue(bad["invalid_citations"])

    def test_02_real_stdio_mcp_protocol_e2e(self):
        with tempfile.TemporaryDirectory() as td:
            data_dir = Path(td)
            _create_mini_corpus(data_dir)

            async def _run():
                params = StdioServerParameters(
                    command=LAUNCHER,
                    args=[],
                    env={"LEXMX_DATA_DIR": str(data_dir), "LEXMX_LOCAL_ONLY": "1"},
                )
                async with stdio_client(params) as (read, write):
                    async with ClientSession(read, write) as session:
                        await session.initialize()
                        tools = {t.name for t in (await session.list_tools()).tools}

                        def _json(res):
                            txt = "".join(getattr(b, "text", "") for b in (res.content or []) if hasattr(b, "text"))
                            return json.loads(txt)

                        st = _json(await session.call_tool("lexmx_status", {}))
                        srch = _json(await session.call_tool("lexmx_search", {"question": "despido", "jurisdiccion": "federal"}))
                        art = _json(
                            await session.call_tool(
                                "lexmx_get_article",
                                {"jurisdiccion": "federal", "archivo_or_titulo": "LFT.pdf", "articulo_ref": "48"},
                            )
                        )
                        inv = _json(await session.call_tool("lexmx_check_invalidez", {"query": "117/2024", "tipo": "scjn"}))
                        ver = _json(
                            await session.call_tool(
                                "lexmx_verify_citations",
                                {"answer_text": "Ver [LFT.pdf · Artículo 48 · p.14].", "hits": srch["hits"]},
                            )
                        )
                        return tools, st, srch, art, inv, ver

            tools, st, srch, art, inv, ver = asyncio.run(_run())
            self.assertEqual(tools, EXPECTED_TOOLS)
            self.assertEqual(st["total_articulos_locales"], 1)
            self.assertEqual(srch["total_hits"], 1)
            self.assertEqual(art["count"], 1)
            self.assertEqual(len(art["articles"][0]["graph_edges"]), 1)
            self.assertEqual(inv["scjn_federal_count"], 1)
            self.assertTrue(ver["ok"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
