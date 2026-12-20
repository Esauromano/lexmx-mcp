# LexMX MCP — Servidor Jurídico Nacional de México para Claude, Cursor, Antigravity, Codex y Hermes

Conecta directamente a **Claude Desktop**, **Claude Code CLI**, **Cursor**, **Antigravity CLI**, **Gemini CLI**, **Codex CLI** y **Hermes** con el corpus legislativo oficial de **LexMX** (**Federación + 32 Estados de México**), registro de **invalidez SCJN** y **auditor determinista anti-alucinación** sobre transporte **MCP `stdio`** (100% local, cero servidores en segundo plano, cero RAM en reposo).

## Instalación rápida (1 comando)

```bash
unzip lexmx-mcp.zip && cd lexmx-mcp
./install.sh --all --sync federal
```

Opciones de `--sync`:
- `--sync metadata` (~3 MB): catálogos de las 33 jurisdicciones + alertas SCJN federales.
- `--sync federal` (~337 MB): toda la legislación federal de México (874 normas · 226,822 artículos).
- `--sync guerrero` (~286 MB): legislación estatal de Guerrero (1,159 normas · 194,944 artículos).
- `--sync all` (~1.34 GB): las 15 bases SQLite indexadas + 33 manifiestos nacionales desde [`esauromano/lexgro-corpus`](https://huggingface.co/datasets/esauromano/lexgro-corpus).

También puedes descargar cualquier estado más tarde desde tu conversación con la herramienta `lexmx_sync_corpus(scope="jalisco")`.

## Clientes soportados

| Cliente | Bandera de `install.sh` | Archivo de configuración |
|---|---|---|
| **Claude Desktop** | `--claude-desktop` | `~/Library/Application Support/Claude/claude_desktop_config.json` |
| **Claude Code CLI** | `--claude-code` | `~/.claude.json` (`claude mcp add`) |
| **Cursor** | `--cursor` | `~/.cursor/mcp.json` |
| **Antigravity CLI / App** | `--antigravity` | `~/.gemini/config/mcp_config.json` |
| **Gemini CLI** | `--gemini` | `~/.gemini/settings.json` |
| **Codex CLI** | `--codex` | `~/.codex/config.toml` |
| **Hermes** | `--hermes` | `~/.hermes/config.yaml` (`lazy: true`) |

## Herramientas MCP incluidas (8)

1. **`lexmx_status`** — Estado del corpus local, artículos indexados y alertas SCJN.
2. **`lexmx_list_jurisdictions`** — Catálogo nacional de las 33 jurisdicciones (Federación + 32 estados).
3. **`lexmx_search`** — Búsqueda jurídica de precisión (`FTS5 BM25 + expansión de siglas/sinónimos mexicanos + RRF`) por jurisdicción simple o combinada (ej. `guerrero+federal`), devolviendo `citation_tag` (`[archivo · articulo_ref · p.X]`) y alertas SCJN.
4. **`lexmx_list_norms`** — Lista leyes, códigos, constituciones y reglamentos disponibles por estado o Federación.
5. **`lexmx_get_article`** — Lectura íntegra de artículos exactos junto con sus aristas del grafo normativo (`article_edges`: reformas, derogaciones, citas).
6. **`lexmx_check_invalidez`** — Registro de invalidez constitucional de la SCJN y normas abrogadas.
7. **`lexmx_verify_citations`** — Auditor determinista **anti false-pass** que valida cada cita `[archivo · articulo_ref · p.X]` contra los fragmentos recuperados antes de entregar el dictamen.
8. **`lexmx_sync_corpus`** — Descarga bajo demanda nuevas jurisdicciones desde Hugging Face Hub (`esauromano/lexgro-corpus`).

## Privacidad y consumo de memoria

- **Transporte `stdio` bajo demanda:** el cliente IA arranca el proceso al consultarlo y lo cierra automáticamente al terminar.
- **100% local y privado:** las búsquedas sobre SQLite FTS5 se ejecutan directamente en tu equipo, sin enviar los hechos confidenciales de tu expediente a servidores externos de búsqueda.

## Pruebas

```bash
.venv/bin/python -m unittest discover -s tests -v
```
