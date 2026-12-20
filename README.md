# LexMX MCP — Servidor Jurídico Nacional e Internacional de México (v1.1.0)

Conecta directamente a **Claude Desktop**, **Claude Code CLI**, **Cursor**, **Antigravity CLI**, **Gemini CLI**, **Codex CLI** y **Hermes** con el acervo jurídico oficial de **LexMX**:

- **33 jurisdicciones de México:** Legislación Federal (DOF / Cámara de Diputados) + 32 entidades federativas.
- **Tratados Internacionales de Derechos Humanos ratificados por México (`tratados-internacionales`):** Convención Americana sobre Derechos Humanos (Pacto de San José), PIDCP, PIDESC, DUDH, CEDAW, Convención sobre los Derechos del Niño, Convenio 169 OIT, Convención contra la Tortura, Personas con Discapacidad, Desapariciones Forzadas y catálogo oficial SCJN + Cámara de Diputados (334 normas · 1,515 artículos/fichas).
- **Sentencias de la Corte Interamericana de Derechos Humanos (`corte-idh`):** Casos contra México (*Campo Algodonero*, *Atenco*, *Fernández Ortega*, *Alvarado Espinoza*, *Digna Ochoa*), Opiniones Consultivas y 80 resúmenes oficiales SCJN de criterios vinculantes (94 PDFs oficiales · 1,053 secciones).
- **Jurisprudencias y Criterios Vigentes de la SCJN (`jurisprudencia-scjn`):** Sentencias relevantes y emblemáticas de Derechos Humanos, Declaratorias Generales y Acciones de Inconstitucionalidad, Controversias Constitucionales e importador oficial semanal de Datos Abiertos SJF (1,416 resoluciones · 3,090 secciones/criterios).
- **Auditor determinista anti false-pass (`lexmx_verify_citations`):** Valida que toda cita `[archivo · artículo · p.X]` exista en los documentos recuperados y exija aviso ante normas abrogadas.

---

## Cómo instalar (elige tu ruta preferida)

### Opción 1 (Windows y macOS sin consola): Extensión 1-Clic `.mcpb` / `.dxt` para Claude Desktop
No requiere instalar Node.js, ni Python, ni abrir terminal (usa el entorno Node.js integrado de Claude Desktop):
1. Descarga **`lexmx-mcp.mcpb`** (o `lexmx-mcp.dxt`) desde los Releases o desde LexMX `/mcp`.
2. Arrástralo a **Claude Desktop → Settings → Extensions** (o haz doble clic).

### Opción 2 (Windows 1-Clic): Instalador PowerShell `.bat` / `.ps1`
1. Descarga **`Instalar_LexMX_MCP.bat`** y **`instalar_lexmx_mcp.ps1`** en la misma carpeta.
2. Haz doble clic en `Instalar_LexMX_MCP.bat` — instala Node.js LTS si falta vía `winget` y configura `%APPDATA%\Claude\claude_desktop_config.json` en UTF-8 sin BOM usando `cmd /c npx` (evitando errores `ENOENT`).

### Opción 3 (Windows Comercial): Ejecutable `.exe` + Asistente Inno Setup
Incluye `distribution/windows/LexMX-MCP.iss` y el workflow `.github/workflows/build-windows-installer.yml` que compila `lexmx-mcp.exe` con Bun y genera `LexMX-MCP-Setup.exe` con Inno Setup automáticamente.

### Opción 4 (1 comando vía `npx` — macOS, Windows y Linux)
```bash
# Configura Claude Desktop automáticamente + descarga corpus federal
npx -y github:Esauromano/lexmx-mcp

# Versión rápida (solo catálogos ~3 MB; descarga estados desde el chat)
npx -y github:Esauromano/lexmx-mcp --sync metadata

# Configurar los 7 clientes a la vez (Claude Desktop, Claude Code, Cursor, Antigravity, Gemini, Codex, Hermes)
npx -y github:Esauromano/lexmx-mcp --all
```

### Opción 5 (macOS / Linux desde ZIP)
```bash
unzip lexmx-mcp.zip && cd lexmx-mcp
./install.sh --all --sync federal
```

---

## 8 Herramientas MCP incluidas

1. **`lexmx_status`** — Estado del corpus local, jurisdicciones indexadas, Tratados DH, Corte IDH y alertas SCJN.
2. **`lexmx_list_jurisdictions`** — Catálogo de 36 ámbitos: Federación + 32 estados + `tratados-internacionales` + `corte-idh` + `jurisprudencia-scjn`.
3. **`lexmx_search`** — Búsqueda jurídica de precisión (`FTS5 BM25 + expansión legal mexicana + RRF`) por ámbito simple o combinado (ej. `federal+tratados-internacionales+jurisprudencia-scjn`).
4. **`lexmx_list_norms`** — Lista leyes, tratados, sentencias y criterios disponibles por jurisdicción.
5. **`lexmx_get_article`** — Lectura íntegra de artículos y relaciones del grafo normativo (`article_edges`).
6. **`lexmx_check_invalidez`** — Registro de invalidez constitucional de la SCJN y normas abrogadas.
7. **`lexmx_verify_citations`** — Auditor determinista anti false-pass para validar borradores jurídicos.
8. **`lexmx_sync_corpus`** — Descarga bajo demanda bases SQLite oficiales desde `esauromano/lexgro-corpus`.

## Pruebas
```bash
.venv/bin/python -m unittest discover -s tests -v
node --test tests/test_npx_installer.test.mjs tests/test_distributions.test.mjs
```
