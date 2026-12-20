# LexMX MCP — Servidor Jurídico Nacional e Internacional de México (v1.2.0)

Conecta directamente a **Claude Desktop**, **Claude Code CLI**, **Cursor**, **Antigravity CLI**, **Gemini CLI**, **Codex CLI** y **Hermes** con el acervo jurídico oficial de **LexMX** en **modo consulta remota en vivo (0 descargas de bases · 0 MB en disco · Node.js 18+)**:

- **33 jurisdicciones de México:** Legislación Federal (DOF / Cámara de Diputados) + 32 entidades federativas.
- **Tratados Internacionales de Derechos Humanos (`tratados-internacionales`):** Convención Americana sobre Derechos Humanos (Pacto de San José), PIDCP, PIDESC, DUDH, CEDAW, Convención sobre los Derechos del Niño, Convenio 169 OIT, Convención contra la Tortura, Personas con Discapacidad, Desapariciones Forzadas y catálogo oficial SCJN + Cámara de Diputados.
- **Sentencias de la Corte Interamericana de Derechos Humanos (`corte-idh`):** Casos contra México (*Campo Algodonero*, *Atenco*, *Fernández Ortega*, *Alvarado Espinoza*, *Digna Ochoa*), Opiniones Consultivas y resúmenes oficiales SCJN.
- **Jurisprudencias y Criterios Vigentes de la SCJN (`jurisprudencia-scjn`):** Sentencias relevantes y emblemáticas de Derechos Humanos, Declaratorias Generales y Acciones de Inconstitucionalidad, Controversias Constitucionales y actualización semanal.
- **Auditor determinista anti false-pass (`lexmx_verify_citations`):** Valida que toda cita `[archivo · artículo · p.X]` coincida con los fragmentos recuperados y adjunta enlaces oficiales directos (`official_source_url`: DOF, SCJN, Congreso estatal, Corte IDH) para cotejo.

---

## Cómo conectar o instalar (elige tu ruta preferida)

### Opción 0 (Sin instalar nada): Conector Remoto Directo para TODOS los agentes IA (Streamable HTTP)
URL oficial en Hugging Face Space:
```text
https://esauromano-lexmx.hf.space/api/mcp
```
- **Claude Desktop (Connectors):** Configuración → Connectors → Agregar conector personalizado → pega la URL anterior.
- **Claude Code CLI:** `claude mcp add --transport http lexmx https://esauromano-lexmx.hf.space/api/mcp`
- **Google Antigravity (CLI & Desktop):** ver `configs/antigravity_cli_and_desktop.json` (`serverUrl`)
- **OpenAI Codex CLI:** `codex mcp add lexmx --url https://esauromano-lexmx.hf.space/api/mcp` (o `configs/codex_config.toml`)
- **Hermes Agent:** ver `configs/hermes_config.yaml`
- **Gemini CLI:** ver `configs/gemini_cli_settings.json` (`httpUrl`)
- **Cursor:** ver `configs/cursor_mcp.json` (`url`)
- **Windsurf (Cascade):** ver `configs/windsurf_mcp.json` (`serverUrl`)
- **VS Code / GitHub Copilot:** ver `configs/vscode_copilot_mcp.json` (`type: "http"`)
- **DeepSeek (Cherry Studio / Cline / Roo Code / Open WebUI / Continue):** ver `configs/deepseek_cline_cherrystudio.json` (`type: "streamableHttp"`)
- **ChatGPT (Developer Mode / Connectors):** pega directamente `https://esauromano-lexmx.hf.space/api/mcp`
- **OpenCode / Zed / Goose:** ver `configs/opencode.json`

### Opción 1 (Windows y macOS sin consola): Extensión 1-Clic `.mcpb` para Claude Desktop
No descarga bases de datos locales (0 escrituras en disco), no requiere `node:sqlite`, funciona con **Node.js 18+**:
1. Descarga **`lexmx-mcp.mcpb`** (7.8 KB) desde [Releases](https://github.com/Esauromano/lexmx-mcp/releases) o desde `https://esauromano-lexmx.hf.space/mcp/download/mcpb`.
2. Haz **doble clic** en `lexmx-mcp.mcpb` o arrástralo a **Claude Desktop → Configuración → Extensiones** (no al chat).

### Opción 2 (Windows 1-Clic): Instalador PowerShell `.bat` / `.ps1`
1. Descarga **`Instalar_LexMX_MCP.bat`** y **`instalar_lexmx_mcp.ps1`** en la misma carpeta.
2. Haz doble clic en `Instalar_LexMX_MCP.bat` — instala Node.js LTS si falta vía `winget` y configura `%APPDATA%\Claude\claude_desktop_config.json` en UTF-8 sin BOM usando `cmd /c npx`.

### Opción 3 (Windows Comercial): Ejecutable `.exe` + Asistente Inno Setup
Incluye `dist/lexmx-mcp-win-x64.exe` (compilado con Bun `--compile`) y `distribution/windows/LexMX-MCP.iss` para generar el instalador `LexMX-MCP-Setup.exe`.

### Opción 4 (1 comando vía `npx` — macOS, Windows y Linux)
```bash
# Configura Claude Desktop en modo consulta remota (sin descargar bases):
npx -y github:Esauromano/lexmx-mcp

# Configurar los 7 clientes a la vez:
npx -y github:Esauromano/lexmx-mcp --all
```

---

## 7 Herramientas MCP de solo consulta (cero descargas)

1. **`lexmx_status`** — Estado del servidor remoto LexMX, jurisdicciones indexadas y totales nacionales.
2. **`lexmx_list_jurisdictions`** — Catálogo de 36 ámbitos: Federación + 32 estados + `tratados-internacionales` + `corte-idh` + `jurisprudencia-scjn`.
3. **`lexmx_search`** — Búsqueda jurídica en vivo (`FTS5 BM25 + expansión legal mexicana + RRF`) por ámbito simple o combinado (ej. `guerrero+federal`, `federal+tratados-internacionales+jurisprudencia-scjn`).
4. **`lexmx_list_norms`** — Lista leyes, tratados, sentencias y criterios disponibles por jurisdicción.
5. **`lexmx_get_article`** — Lectura íntegra de artículos y relaciones del grafo normativo (`article_edges`).
6. **`lexmx_check_invalidez`** — Registro de invalidez constitucional de la SCJN y normas abrogadas.
7. **`lexmx_verify_citations`** — Auditor determinista anti false-pass con enlaces oficiales (`official_source_url`) para cotejo.

## Pruebas
```bash
.venv/bin/python -m unittest discover -s tests -v
node --test tests/test_npx_installer.test.mjs tests/test_distributions.test.mjs
```
