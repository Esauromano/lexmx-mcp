"""Motor jurídico autocontenido de LexMX para MCP (SQLite FTS5 + multi-jurisdicción + SCJN + verificación)."""

from __future__ import annotations

import json
import math
import os
import re
import sqlite3
import unicodedata
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Sequence

HF_DATASET_ID = (
    os.environ.get("LEXMX_CORPUS_DATASET")
    or os.environ.get("LEXGRO_CORPUS_DATASET")
    or "esauromano/lexmx-corpus"
)

LEGAL_DISCLAIMER = (
    "Herramienta de investigación jurídica basada en documentos oficiales de la Federación, las 32 entidades "
    "federativas de México, Legislación Municipal, Tratados Internacionales de Derechos Humanos, Sentencias de la "
    "Corte Interamericana de Derechos Humanos (Corte IDH) y Jurisprudencias/Criterios vigentes de la SCJN. No "
    "constituye asesoría legal vinculante ni sustituye el criterio profesional; verifique siempre la publicación "
    "oficial vigente."
)

# Catálogo oficial de jurisdicciones de México (Federación + 32 estados + Municipal + Tratados DH + Corte IDH + SCJN)
JURISDICTIONS_CATALOG: tuple[tuple[str, str, str], ...] = (
    ("federal", "Federación (México)", "00"),
    ("aguascalientes", "Aguascalientes", "01"),
    ("baja-california", "Baja California", "02"),
    ("baja-california-sur", "Baja California Sur", "03"),
    ("campeche", "Campeche", "04"),
    ("coahuila", "Coahuila de Zaragoza", "05"),
    ("colima", "Colima", "06"),
    ("chiapas", "Chiapas", "07"),
    ("chihuahua", "Chihuahua", "08"),
    ("ciudad-de-mexico", "Ciudad de México", "09"),
    ("durango", "Durango", "10"),
    ("guanajuato", "Guanajuato", "11"),
    ("guerrero", "Guerrero", "12"),
    ("hidalgo", "Hidalgo", "13"),
    ("jalisco", "Jalisco", "14"),
    ("estado-de-mexico", "Estado de México", "15"),
    ("michoacan", "Michoacán de Ocampo", "16"),
    ("morelos", "Morelos", "17"),
    ("nayarit", "Nayarit", "18"),
    ("nuevo-leon", "Nuevo León", "19"),
    ("oaxaca", "Oaxaca", "20"),
    ("puebla", "Puebla", "21"),
    ("queretaro", "Querétaro", "22"),
    ("quintana-roo", "Quintana Roo", "23"),
    ("san-luis-potosi", "San Luis Potosí", "24"),
    ("sinaloa", "Sinaloa", "25"),
    ("sonora", "Sonora", "26"),
    ("tabasco", "Tabasco", "27"),
    ("tamaulipas", "Tamaulipas", "28"),
    ("tlaxcala", "Tlaxcala", "29"),
    ("veracruz", "Veracruz", "30"),
    ("yucatan", "Yucatán", "31"),
    ("zacatecas", "Zacatecas", "32"),
    ("municipales", "Legislación Municipal (México)", "90"),
    ("tratados-internacionales", "Tratados Internacionales (Derechos Humanos)", "91"),
    ("corte-idh", "Corte Interamericana de Derechos Humanos (Corte IDH)", "92"),
    ("jurisprudencia-scjn", "Jurisprudencias y Criterios Vigentes SCJN", "93"),
)

_LABEL_BY_SLUG: dict[str, str] = {slug: nombre for slug, nombre, _ in JURISDICTIONS_CATALOG}
_SAFE_SLUG_RE = re.compile(r"^[a-z0-9-]+$")

_STOP_WORDS = frozenset(
    {
        "de", "la", "que", "el", "en", "y", "a", "los", "del", "se", "las", "por",
        "un", "para", "con", "no", "una", "su", "al", "lo", "como", "mas", "pero",
        "sus", "le", "ya", "o", "este", "si", "porque", "esta", "entre", "cuando",
        "muy", "sin", "sobre", "tambien", "hasta", "hay", "donde", "quien", "desde",
        "todo", "durante", "todos", "uno", "cual", "cuales", "es", "son", "ser",
        "fue", "puede", "pueden", "debe", "deben", "mexico", "ley",
    }
)

_ACRONYM_MAP: dict[str, str] = {
    "cpeum": "constitucion politica estados unidos mexicanos",
    "lft": "ley federal del trabajo",
    "cnpp": "codigo nacional procedimientos penales",
    "cff": "codigo fiscal federacion",
    "ccf": "codigo civil federal",
    "cpf": "codigo penal federal",
    "lisr": "ley impuesto sobre renta",
    "liva": "ley impuesto valor agregado",
    "lss": "ley seguro social",
    "lgs": "ley general salud",
    "lgsm": "ley general sociedades mercantiles",
    "lfpdp": "proteccion datos personales",
}

_SYNONYM_MAP: dict[str, str] = {
    "despido": "rescision relacion trabajo indemnizacion",
    "liquidacion": "indemnizacion finiquito prima antiguedad",
    "pension alimenticia": "alimentos obligacion alimentaria",
    "desalojo": "desahucio arrendamiento lanzamiento",
    "amparo": "juicio amparo suspension acto reclamado",
    "divorcio": "disolucion vinculo matrimonial",
    "herencia": "sucesion testamentaria intestamentaria",
}

_BRACKET_RE = re.compile(r"\[([^\[\]\n]{4,180})\]")
_BRACKET_PAGE_RE = re.compile(r"(?:p\.?|p[áa]g\.?)\s*(\d+)", re.IGNORECASE)
_CIT_LOOKALIKE_RE = re.compile(r"(?:\.pdf\b|·|\bp\.?\s*\d+\b|\bart[íi]culo\b|\bart\.?\s*\d+)", re.IGNORECASE)
_ART_REF_NUM_RE = re.compile(
    r"\bart[íi]culos?\s+(\d+(?:\s*(?:bis|ter|qu[aá]ter|quinquies|[a-z]))?)\b",
    re.IGNORECASE,
)
_REF_NORM_RE = re.compile(r"\barts?\.?\s*(\d+)", re.IGNORECASE)


def norm_text(s: str) -> str:
    return unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode("ascii").lower().strip()


def normalize_legal_references(text: str) -> str:
    return _REF_NORM_RE.sub(r"artículo \1", text or "")


def validate_jurisdiction_slug(slug: str) -> str:
    clean = (slug or "").strip().lower()
    if not clean or not _SAFE_SLUG_RE.match(clean):
        raise ValueError(f"Slug de jurisdicción inválido: {slug!r}")
    return clean


def jurisdiction_label(slug: str) -> str:
    parts = [p.strip().lower() for p in (slug or "").split("+") if p.strip()]
    if not parts:
        return "Federación (México)"
    return " + ".join(_LABEL_BY_SLUG.get(p, p.replace("-", " ").title()) for p in parts)


@dataclass(frozen=True)
class LegalHit:
    article_id: int
    jurisdiccion: str
    archivo: str
    titulo: str
    clasificacion: str
    anio: str
    ambito: str
    vigencia: str
    pagina: int
    articulo_ref: str
    texto: str
    score: float
    pdf_url: str = ""

    @property
    def citation_tag(self) -> str:
        return f"[{self.archivo} · {self.articulo_ref} · p.{self.pagina}]"

    def to_dict(self, max_chars: int = 2500) -> dict[str, Any]:
        return {
            "article_id": self.article_id,
            "citation_tag": self.citation_tag,
            "jurisdiccion": self.jurisdiccion,
            "jurisdiccion_label": jurisdiction_label(self.jurisdiccion),
            "archivo": self.archivo,
            "titulo": self.titulo,
            "clasificacion": self.clasificacion,
            "anio": self.anio,
            "ambito": self.ambito,
            "vigencia": self.vigencia,
            "articulo_ref": self.articulo_ref,
            "pagina": self.pagina,
            "score": round(float(self.score), 5),
            "pdf_url": self.pdf_url,
            "texto": self.texto[:max_chars],
        }


def _extract_article_tokens(text: str) -> set[str]:
    norm = normalize_legal_references(text).lower()
    return {re.sub(r"\s+", " ", m.group(1)).strip() for m in _ART_REF_NUM_RE.finditer(norm)}


def verify_legal_answer(answer_text: str, hits: Sequence[dict[str, Any] | LegalHit]) -> dict[str, Any]:
    """Auditor determinista anti false-pass: toda cita debe existir exactamente en los fragmentos recuperados."""
    clean_ans = (answer_text or "").strip()
    if not clean_ans:
        return {
            "ok": False,
            "matched_citations": [],
            "invalid_citations": [],
            "out_of_context_articles": [],
            "missing_abrogada_warning": False,
            "errors": ["Respuesta vacía"],
        }

    norm_hits: list[dict[str, Any]] = []
    for h in hits or []:
        if isinstance(h, LegalHit):
            norm_hits.append(asdict(h))
        elif isinstance(h, dict):
            norm_hits.append(h)

    if not norm_hits:
        brackets = [m.group(0) for m in _BRACKET_RE.finditer(clean_ans) if _CIT_LOOKALIKE_RE.search(m.group(1))]
        return {
            "ok": len(brackets) == 0,
            "matched_citations": [],
            "invalid_citations": brackets,
            "out_of_context_articles": [],
            "missing_abrogada_warning": False,
            "errors": ["Citas presentes sin artículos recuperados"] if brackets else [],
        }

    allowed_articles: set[str] = set()
    specs: list[tuple[dict[str, Any], str, str, str, set[str]]] = []
    for h in norm_hits:
        arch = str(h.get("archivo") or "")
        ref = str(h.get("articulo_ref") or "")
        txt = str(h.get("texto") or "")
        arch_low = arch.lower()
        stem_low = Path(arch).stem.lower()
        ref_norm = normalize_legal_references(ref).lower()
        ref_nums = _extract_article_tokens(ref)
        allowed_articles.update(ref_nums)
        allowed_articles.update(_extract_article_tokens(txt))
        specs.append((h, arch_low, stem_low, ref_norm, ref_nums))

    matched_citations: list[str] = []
    matched_hits: list[dict[str, Any]] = []
    invalid_citations: list[str] = []

    for m in _BRACKET_RE.finditer(clean_ans):
        inner = m.group(1).strip()
        if not _CIT_LOOKALIKE_RE.search(inner):
            continue
        inner_low = norm_text(inner)
        inner_norm = normalize_legal_references(inner).lower()
        page_m = _BRACKET_PAGE_RE.search(inner_low)
        cited_page = int(page_m.group(1)) if page_m else None
        cited_art_nums = _extract_article_tokens(inner_norm)

        found_hit: dict[str, Any] | None = None
        for h, arch_low, stem_low, ref_norm, ref_nums in specs:
            file_match = (arch_low in inner_low) or (len(stem_low) >= 4 and stem_low in inner_low)
            if not file_match:
                continue
            hit_page = int(h.get("pagina") or 0)
            if cited_page is not None and hit_page > 0 and cited_page != hit_page:
                continue
            if ref_nums:
                if cited_art_nums and not (cited_art_nums & ref_nums):
                    continue
                if not cited_art_nums and ref_norm not in inner_norm:
                    continue
            elif "transitorio" in ref_norm and "transitorio" not in inner_norm:
                continue
            found_hit = h
            break

        tag = m.group(0)
        if found_hit is not None:
            matched_citations.append(tag)
            matched_hits.append(found_hit)
        else:
            invalid_citations.append(tag)

    ans_articles = _extract_article_tokens(clean_ans)
    out_of_context = sorted(a for a in ans_articles if a not in allowed_articles)

    checked = matched_hits or norm_hits
    abrogada_in_context = any(str(h.get("vigencia") or "") == "Abrogada" for h in checked)
    has_vigente = any(str(h.get("vigencia") or "") == "Vigente" for h in norm_hits)
    has_abrogada_warn = "abrogad" in norm_text(clean_ans)
    missing_abrogada_warning = bool(abrogada_in_context and not has_vigente and not has_abrogada_warn)

    errors: list[str] = []
    if invalid_citations:
        errors.append(f"Citas fuera de contexto: {', '.join(invalid_citations[:3])}")
    if out_of_context:
        errors.append(f"Artículos sin respaldo en fragmentos: {', '.join(out_of_context[:3])}")
    if not matched_citations:
        errors.append("La respuesta no contiene citas verificables en formato [archivo · articulo_ref · p.X]")
    if missing_abrogada_warning:
        errors.append("Falta advertencia explícita de norma ABROGADA")

    return {
        "ok": not errors,
        "matched_citations": matched_citations,
        "invalid_citations": invalid_citations,
        "out_of_context_articles": out_of_context,
        "missing_abrogada_warning": missing_abrogada_warning,
        "errors": errors,
    }


class LexMxEngine:
    """Motor local multi-jurisdicción sobre las bases SQLite FTS5 de `esauromano/lexmx-corpus`."""

    def __init__(self, data_dir: Path) -> None:
        self.data_dir = data_dir.resolve()
        self.data_dir.mkdir(parents=True, exist_ok=True)
        self.jurisdictions_dir = self.data_dir / "jurisdicciones"
        self._manifest_urls_cache: dict[str, dict[str, str]] = {}

    def db_path_for(self, slug: str) -> Path:
        clean = validate_jurisdiction_slug(slug)
        if clean == "guerrero" and (self.data_dir / "corpus.db").is_file():
            return self.data_dir / "corpus.db"
        return self.jurisdictions_dir / clean / "corpus.db"

    def _connect(self, db_path: Path) -> sqlite3.Connection:
        con = sqlite3.connect(str(db_path), timeout=15.0)
        con.row_factory = sqlite3.Row
        return con

    def _official_urls(self, slug: str) -> dict[str, str]:
        if slug in self._manifest_urls_cache:
            return self._manifest_urls_cache[slug]
        out: dict[str, str] = {}
        mp = self.jurisdictions_dir / slug / "manifest.json"
        if mp.is_file():
            try:
                raw = json.loads(mp.read_text(encoding="utf-8"))
                docs = raw.get("documents") or raw.get("normas") or []
                if isinstance(docs, list):
                    for d in docs:
                        if not isinstance(d, dict):
                            continue
                        fname = str(d.get("archivo") or d.get("filename") or "").strip()
                        url = str(d.get("url") or d.get("pdf_url") or d.get("source_url") or "").strip()
                        if fname and url:
                            out[fname] = url
            except (OSError, ValueError):
                pass
        self._manifest_urls_cache[slug] = out
        return out

    def _pdf_url(self, slug: str, archivo: str, pagina: int) -> str:
        url = self._official_urls(slug).get(archivo, "")
        if url:
            return f"{url}#page={max(1, int(pagina or 1))}"
        return ""

    def _db_stats(self, db_path: Path) -> dict[str, int]:
        if not db_path.is_file() or db_path.stat().st_size < 4096:
            return {"total_normas": 0, "vigentes": 0, "abrogadas": 0, "total_articulos": 0}
        con = self._connect(db_path)
        try:
            tot_n = int(con.execute("SELECT COUNT(*) FROM normas").fetchone()[0])
            vig_n = int(con.execute("SELECT COUNT(*) FROM normas WHERE vigencia = 'Vigente'").fetchone()[0])
            abr_n = tot_n - vig_n
            tot_a = int(con.execute("SELECT COUNT(*) FROM articulos").fetchone()[0])
            return {"total_normas": tot_n, "vigentes": vig_n, "abrogadas": abr_n, "total_articulos": tot_a}
        except sqlite3.Error:
            return {"total_normas": 0, "vigentes": 0, "abrogadas": 0, "total_articulos": 0}
        finally:
            con.close()

    def list_jurisdictions(self, only_indexed: bool = False) -> list[dict[str, Any]]:
        entries: list[dict[str, Any]] = []
        for slug, nombre, inegi_id in JURISDICTIONS_CATALOG:
            dbp = self.db_path_for(slug)
            st = self._db_stats(dbp)
            indexed = st["total_articulos"] > 0

            discovered_docs = 0
            discovered_abrogadas = 0
            primary_url = ""
            updated_at = ""
            mp = self.jurisdictions_dir / slug / "manifest.json"
            if mp.is_file():
                try:
                    raw = json.loads(mp.read_text(encoding="utf-8"))
                    if isinstance(raw, dict):
                        discovered_docs = int(raw.get("total_discovered") or 0)
                        discovered_abrogadas = int(raw.get("total_abrogadas") or 0)
                        primary_url = str(raw.get("primary_url") or "")
                        updated_at = str(raw.get("updated_at") or "")
                except (OSError, ValueError):
                    pass

            if only_indexed and not indexed:
                continue
            entries.append(
                {
                    "slug": slug,
                    "nombre": nombre,
                    "inegi_id": inegi_id,
                    "is_federal": slug == "federal",
                    "indexed": indexed,
                    "total_normas": st["total_normas"],
                    "vigentes": st["vigentes"],
                    "abrogadas": st["abrogadas"],
                    "total_articulos": st["total_articulos"],
                    "discovered_docs": discovered_docs,
                    "discovered_abrogadas": discovered_abrogadas,
                    "primary_url": primary_url,
                    "updated_at": updated_at,
                }
            )
        return entries

    def _build_fts_queries(self, question: str) -> tuple[str, str, set[str]]:
        norm_q = norm_text(normalize_legal_references(question))
        expanded_parts = [norm_q]
        for k, v in _ACRONYM_MAP.items():
            if re.search(rf"\b{re.escape(k)}\b", norm_q):
                expanded_parts.append(v)
        for k, v in _SYNONYM_MAP.items():
            if k in norm_q:
                expanded_parts.append(v)

        tokens_strict = [
            t for t in re.findall(r"[a-z0-9]{2,}", norm_q) if t not in _STOP_WORDS
        ]
        tokens_exp: list[str] = []
        seen: set[str] = set()
        for t in re.findall(r"[a-z0-9]{2,}", " ".join(expanded_parts)):
            if t not in _STOP_WORDS and t not in seen:
                seen.add(t)
                tokens_exp.append(t)

        strict_q = " AND ".join(f'"{t}"' for t in tokens_strict[:8]) if tokens_strict else ""
        broad_q = " OR ".join(f'"{t}"' for t in tokens_exp[:16]) if tokens_exp else ""
        art_nums = _extract_article_tokens(question)
        return strict_q, broad_q, art_nums

    def _search_single_db(
        self,
        slug: str,
        question: str,
        top_k: int,
        include_abrogadas: bool,
        clasificacion: str,
    ) -> list[LegalHit]:
        dbp = self.db_path_for(slug)
        if not dbp.is_file() or dbp.stat().st_size < 4096:
            return []

        strict_q, broad_q, art_nums = self._build_fts_queries(question)
        if not strict_q and not broad_q:
            return []

        con = self._connect(dbp)
        try:
            ranked_lists: list[list[tuple[int, sqlite3.Row]]] = []
            for fts_q in (strict_q, broad_q):
                if not fts_q:
                    continue
                where = ["articulos_fts MATCH ?"]
                params: list[Any] = [fts_q]
                if not include_abrogadas:
                    where.append("a.vigencia = 'Vigente'")
                if clasificacion:
                    where.append("LOWER(a.clasificacion) LIKE ?")
                    params.append(f"%{clasificacion.lower()}%")
                sql = f"""
                    SELECT a.id, a.archivo, a.titulo, a.clasificacion, a.anio, a.ambito,
                           a.vigencia, a.pagina, a.articulo_ref, a.texto, bm25(articulos_fts) AS rank
                    FROM articulos_fts
                    JOIN articulos a ON a.id = articulos_fts.rowid
                    WHERE {' AND '.join(where)}
                    ORDER BY rank ASC
                    LIMIT ?
                """
                params.append(max(25, top_k * 5))
                try:
                    rows = con.execute(sql, params).fetchall()
                except sqlite3.Error:
                    rows = []
                if rows:
                    ranked_lists.append([(int(r["id"]), r) for r in rows])

            if not ranked_lists:
                return []

            # Reciprocal Rank Fusion (k=60) + boost por coincidencia exacta de número de artículo
            rrf_scores: dict[int, float] = {}
            row_by_id: dict[int, sqlite3.Row] = {}
            for rlist in ranked_lists:
                for pos, (aid, r) in enumerate(rlist, start=1):
                    rrf_scores[aid] = rrf_scores.get(aid, 0.0) + 1.0 / (60.0 + pos)
                    row_by_id[aid] = r

            q_norm = norm_text(question)
            scored: list[LegalHit] = []
            for aid, base_score in rrf_scores.items():
                r = row_by_id[aid]
                bonus = 0.0
                if art_nums:
                    ref_nums = _extract_article_tokens(str(r["articulo_ref"]))
                    if art_nums & ref_nums:
                        bonus += 0.04
                if any(w in norm_text(str(r["titulo"])) for w in q_norm.split() if len(w) >= 5):
                    bonus += 0.008
                if str(r["vigencia"]) == "Vigente":
                    bonus += 0.003
                scored.append(
                    LegalHit(
                        article_id=aid,
                        jurisdiccion=slug,
                        archivo=str(r["archivo"]),
                        titulo=str(r["titulo"]),
                        clasificacion=str(r["clasificacion"]),
                        anio=str(r["anio"]),
                        ambito=str(r["ambito"]),
                        vigencia=str(r["vigencia"]),
                        pagina=int(r["pagina"] or 1),
                        articulo_ref=str(r["articulo_ref"]),
                        texto=str(r["texto"]),
                        score=base_score + bonus,
                        pdf_url=self._pdf_url(slug, str(r["archivo"]), int(r["pagina"] or 1)),
                    )
                )
            scored.sort(key=lambda h: h.score, reverse=True)
            return scored[:top_k]
        finally:
            con.close()

    def search(
        self,
        question: str,
        jurisdiccion: str = "federal",
        top_k: int = 6,
        include_abrogadas: bool = False,
        clasificacion: str = "",
    ) -> dict[str, Any]:
        parts = [validate_jurisdiction_slug(p) for p in (jurisdiccion or "federal").split("+") if p.strip()]
        if not parts:
            parts = ["federal"]
        k = max(1, min(15, int(top_k or 6)))

        missing: list[str] = []
        all_hits: list[LegalHit] = []
        per_slug_k = max(k, math.ceil(k * 1.4 / len(parts)))

        for slug in parts:
            dbp = self.db_path_for(slug)
            if not dbp.is_file() or dbp.stat().st_size < 4096:
                missing.append(slug)
                continue
            all_hits.extend(self._search_single_db(slug, question, per_slug_k, include_abrogadas, clasificacion))

        all_hits.sort(key=lambda h: h.score, reverse=True)
        final_hits = all_hits[:k]

        alerts = self.alerts_for_hits(final_hits)
        res: dict[str, Any] = {
            "question": question,
            "jurisdiccion": "+".join(parts),
            "jurisdiccion_label": jurisdiction_label("+".join(parts)),
            "include_abrogadas": bool(include_abrogadas),
            "total_hits": len(final_hits),
            "hits": [h.to_dict() for h in final_hits],
            "invalidity_alerts": alerts[:10],
            "citation_format_rule": (
                "Cita cada afirmación jurídica usando exactamente `citation_tag` (`[archivo · articulo_ref · p.X]`). "
                "Si alguna norma tiene vigencia 'Abrogada', adviértelo explícitamente. "
                "Valida tu respuesta con `lexmx_verify_citations`."
            ),
            "disclaimer": LEGAL_DISCLAIMER,
        }
        if missing:
            res["missing_local_jurisdictions"] = missing
            res["sync_hint"] = (
                f"Las jurisdicciones {missing} aún no están descargadas localmente. "
                f"Llama `lexmx_sync_corpus(scope='{missing[0]}')` o `lexmx_sync_corpus(scope='all')`."
            )
        return res

    def list_norms(self, jurisdiccion: str = "federal", query: str = "", limit: int = 50) -> dict[str, Any]:
        slug = validate_jurisdiction_slug(jurisdiccion)
        cap = max(1, min(250, int(limit or 50)))
        needle = norm_text(query)
        rows: list[dict[str, Any]] = []
        dbp = self.db_path_for(slug)

        if dbp.is_file() and dbp.stat().st_size >= 4096:
            con = self._connect(dbp)
            try:
                cur = con.execute(
                    """
                    SELECT archivo, titulo, clasificacion, anio, ambito, vigencia, total_paginas
                    FROM normas
                    ORDER BY CASE WHEN vigencia = 'Vigente' THEN 0 ELSE 1 END, titulo ASC
                    """
                )
                for r in cur.fetchall():
                    blob = norm_text(f"{r['titulo']} {r['archivo']} {r['clasificacion']} {r['vigencia']}")
                    if needle and needle not in blob:
                        continue
                    rows.append(
                        {
                            "archivo": str(r["archivo"]),
                            "titulo": str(r["titulo"]),
                            "clasificacion": str(r["clasificacion"]),
                            "anio": str(r["anio"]),
                            "ambito": str(r["ambito"]),
                            "vigencia": str(r["vigencia"]),
                            "total_paginas": int(r["total_paginas"] or 0),
                            "pdf_url": self._pdf_url(slug, str(r["archivo"]), 1),
                            "source_kind": "indexed",
                        }
                    )
            finally:
                con.close()
        else:
            mp = self.jurisdictions_dir / slug / "manifest.json"
            if mp.is_file():
                try:
                    raw = json.loads(mp.read_text(encoding="utf-8"))
                    docs = raw.get("documents") or raw.get("normas") or []
                    for d in docs if isinstance(docs, list) else []:
                        if not isinstance(d, dict):
                            continue
                        titulo = str(d.get("titulo") or d.get("title") or d.get("archivo") or "")
                        archivo = str(d.get("archivo") or d.get("filename") or "")
                        vig = str(d.get("vigencia") or "Vigente")
                        if needle and needle not in norm_text(f"{titulo} {archivo} {vig}"):
                            continue
                        rows.append(
                            {
                                "archivo": archivo,
                                "titulo": titulo,
                                "clasificacion": str(d.get("clasificacion") or ""),
                                "anio": str(d.get("anio") or ""),
                                "vigencia": vig,
                                "pdf_url": str(d.get("url") or d.get("pdf_url") or ""),
                                "source_kind": "manifest",
                            }
                        )
                except (OSError, ValueError):
                    pass

        return {
            "jurisdiccion": slug,
            "jurisdiccion_label": jurisdiction_label(slug),
            "query": query,
            "total_matching": len(rows),
            "returned": min(len(rows), cap),
            "normas": rows[:cap],
        }

    def get_article(
        self,
        jurisdiccion: str,
        archivo_or_titulo: str,
        articulo_ref: str = "",
        pagina: int = 0,
        limit: int = 5,
    ) -> dict[str, Any]:
        slug = validate_jurisdiction_slug(jurisdiccion)
        dbp = self.db_path_for(slug)
        if not dbp.is_file() or dbp.stat().st_size < 4096:
            return {
                "error": f"La jurisdicción '{slug}' no está descargada localmente.",
                "sync_hint": f"Ejecuta `lexmx_sync_corpus(scope='{slug}')` para descargar su base SQLite.",
            }
        needle_doc = (archivo_or_titulo or "").strip()
        if not needle_doc:
            return {"error": "Debes indicar `archivo_or_titulo`."}
        cap = max(1, min(20, int(limit or 5)))

        con = self._connect(dbp)
        try:
            sql = """
                SELECT id, archivo, titulo, clasificacion, anio, ambito, vigencia,
                       pagina, orden, articulo_ref, texto
                FROM articulos
                WHERE (LOWER(archivo) LIKE ? OR LOWER(titulo) LIKE ?)
            """
            params: list[Any] = [f"%{needle_doc.lower()}%", f"%{needle_doc.lower()}%"]
            if (articulo_ref or "").strip():
                sql += " AND LOWER(articulo_ref) LIKE ?"
                params.append(f"%{articulo_ref.strip().lower()}%")
            if pagina and int(pagina) > 0:
                sql += " AND pagina = ?"
                params.append(int(pagina))
            sql += " ORDER BY CASE WHEN vigencia = 'Vigente' THEN 0 ELSE 1 END, orden ASC LIMIT ?"
            params.append(cap)

            rows = con.execute(sql, params).fetchall()
            has_edges = bool(
                con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='article_edges'").fetchone()
            )
            out: list[dict[str, Any]] = []
            hits_for_alerts: list[LegalHit] = []
            for r in rows:
                edges: list[dict[str, Any]] = []
                if has_edges:
                    erows = con.execute(
                        """
                        SELECT relation_type, target_ref, target_archivo, confidence
                        FROM article_edges
                        WHERE source_article_id = ?
                        LIMIT 15
                        """,
                        (int(r["id"]),),
                    ).fetchall()
                    edges = [dict(er) for er in erows]
                arch = str(r["archivo"])
                pg = int(r["pagina"] or 1)
                out.append(
                    {
                        "article_id": int(r["id"]),
                        "citation_tag": f"[{arch} · {r['articulo_ref']} · p.{pg}]",
                        "archivo": arch,
                        "titulo": str(r["titulo"]),
                        "clasificacion": str(r["clasificacion"]),
                        "anio": str(r["anio"]),
                        "vigencia": str(r["vigencia"]),
                        "articulo_ref": str(r["articulo_ref"]),
                        "pagina": pg,
                        "pdf_url": self._pdf_url(slug, arch, pg),
                        "texto": str(r["texto"]),
                        "graph_edges": edges,
                    }
                )
                hits_for_alerts.append(
                    LegalHit(
                        article_id=int(r["id"]),
                        jurisdiccion=slug,
                        archivo=arch,
                        titulo=str(r["titulo"]),
                        clasificacion=str(r["clasificacion"]),
                        anio=str(r["anio"]),
                        ambito=str(r["ambito"]),
                        vigencia=str(r["vigencia"]),
                        pagina=pg,
                        articulo_ref=str(r["articulo_ref"]),
                        texto=str(r["texto"]),
                        score=1.0,
                    )
                )
        finally:
            con.close()

        return {
            "jurisdiccion": slug,
            "count": len(out),
            "articles": out,
            "invalidity_alerts": self.alerts_for_hits(hits_for_alerts),
        }

    def load_scjn_federal(self) -> list[dict[str, Any]]:
        p = self.data_dir / "scjn_federal_enriched.json"
        if not p.is_file():
            return []
        try:
            raw = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                return [x for x in raw if isinstance(x, dict)]
            if isinstance(raw, dict):
                for key in ("entries", "rulings", "items", "resoluciones"):
                    val = raw.get(key)
                    if isinstance(val, list):
                        return [x for x in val if isinstance(x, dict)]
        except (OSError, ValueError):
            return []
        return []

    def check_invalidez(self, query: str = "", tipo: str = "all", limit: int = 30) -> dict[str, Any]:
        cap = max(1, min(100, int(limit or 30)))
        q = (query or "").strip()
        t_norm = (tipo or "all").strip().lower()
        kind = "abrogadas" if t_norm in {"abrogada", "abrogadas"} else ("scjn" if t_norm == "scjn" else "all")

        local_rows: list[dict[str, Any]] = []
        primary_db = self.data_dir / "corpus.db"
        if primary_db.is_file() and primary_db.stat().st_size >= 4096:
            con = self._connect(primary_db)
            try:
                has_tbl = bool(
                    con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='invalidez_registro'").fetchone()
                )
                if has_tbl:
                    where: list[str] = []
                    params: list[Any] = []
                    if kind == "scjn":
                        where.append("tipo_invalidez = 'Inválido por SCJN'")
                    elif kind == "abrogadas":
                        where.append("tipo_invalidez = 'Abrogada'")
                    if q:
                        like = f"%{q}%"
                        where.append(
                            "(norma_titulo LIKE ? OR archivo LIKE ? OR articulos_afectados LIKE ? "
                            "OR cambio_o_expediente LIKE ? OR motivo_resumen LIKE ?)"
                        )
                        params.extend([like, like, like, like, like])
                    wsql = f"WHERE {' AND '.join(where)}" if where else ""
                    sql = f"SELECT * FROM invalidez_registro {wsql} ORDER BY id ASC LIMIT ?"
                    params.append(cap)
                    local_rows = [dict(r) for r in con.execute(sql, params).fetchall()]
            finally:
                con.close()

        fed_scjn: list[dict[str, Any]] = []
        if kind in {"all", "scjn"}:
            qn = norm_text(q)
            for item in self.load_scjn_federal():
                if not qn or qn in norm_text(json.dumps(item, ensure_ascii=False)):
                    fed_scjn.append(item)
                if len(fed_scjn) >= cap:
                    break

        return {
            "query": q,
            "tipo": kind,
            "local_registry_count": len(local_rows),
            "local_registry": local_rows,
            "scjn_federal_count": len(fed_scjn),
            "scjn_federal": fed_scjn,
        }

    def alerts_for_hits(self, hits: Sequence[LegalHit]) -> list[dict[str, Any]]:
        if not hits:
            return []
        alerts: list[dict[str, Any]] = []
        archivos = {h.archivo for h in hits}
        primary_db = self.data_dir / "corpus.db"
        if primary_db.is_file() and primary_db.stat().st_size >= 4096 and archivos:
            con = self._connect(primary_db)
            try:
                has_tbl = bool(
                    con.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='invalidez_registro'").fetchone()
                )
                if has_tbl:
                    ph = ",".join("?" for _ in archivos)
                    rows = con.execute(
                        f"SELECT * FROM invalidez_registro WHERE archivo IN ({ph}) LIMIT 10",
                        list(archivos),
                    ).fetchall()
                    alerts.extend(dict(r) for r in rows)
            finally:
                con.close()

        hit_titles = [norm_text(h.titulo) for h in hits if len(h.titulo) >= 8]
        for item in self.load_scjn_federal():
            cand = norm_text(str(item.get("norma_titulo") or item.get("ley") or item.get("titulo") or ""))
            if cand and len(cand) >= 8 and any(cand in t or t in cand for t in hit_titles):
                alerts.append(item)
        return alerts[:10]

    def sync_corpus(self, scope: str = "federal") -> dict[str, Any]:
        from huggingface_hub import snapshot_download

        clean = (scope or "federal").strip().lower()
        if clean == "all":
            patterns: list[str] | None = None
        elif clean == "metadata":
            patterns = ["*.json", "jurisdicciones/*/manifest.json"]
        elif clean == "guerrero":
            patterns = ["corpus.db", "*.json", "jurisdicciones/guerrero/*"]
        else:
            slug = validate_jurisdiction_slug(clean)
            patterns = [f"jurisdicciones/{slug}/*", "*.json"]

        snapshot_download(
            repo_id=HF_DATASET_ID,
            repo_type="dataset",
            local_dir=str(self.data_dir),
            allow_patterns=patterns,
            token=os.environ.get("HF_TOKEN") or None,
        )
        self._manifest_urls_cache.clear()
        indexed = [j for j in self.list_jurisdictions(only_indexed=True)]
        return {
            "synced_scope": clean,
            "data_dir": str(self.data_dir),
            "indexed_jurisdictions": indexed,
            "total_articulos_locales": sum(j["total_articulos"] for j in indexed),
        }
