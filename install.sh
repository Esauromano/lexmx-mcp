#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DATA_DIR="${LEXMX_DATA_DIR:-${LEXGRO_DATA_DIR:-${HOME}/.lexmx-mcp/data}}"
SYNC_SCOPE="metadata"
CLIENTS=()

usage() {
  cat <<EOF
Instalador oficial de LexMX MCP (v1.0.0)

Uso:
  ./install.sh [opciones]

Opciones:
  --all                 Configura TODOS los clientes (Claude Desktop, Claude Code, Cursor, Antigravity, Gemini, Codex y Hermes)
  --claude-desktop      Registra en Claude Desktop
  --claude-code         Registra en Claude Code CLI
  --cursor              Registra en Cursor
  --antigravity         Registra en Antigravity CLI/App
  --gemini              Registra en Gemini CLI
  --codex               Registra en Codex CLI
  --hermes              Registra en Hermes
  --sync <scope>        Descarga corpus desde Hugging Face tras instalar:
                        metadata (defecto, ~3 MB) | federal (~337 MB) | guerrero (~286 MB) | all (~1.3 GB) | none
  --data-dir <ruta>     Carpeta donde guardar el corpus SQLite (defecto: ${DATA_DIR})
  -h, --help            Muestra esta ayuda
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --all) CLIENTS=(claude-desktop claude-code cursor antigravity gemini codex hermes); shift ;;
    --claude-desktop) CLIENTS+=(claude-desktop); shift ;;
    --claude-code) CLIENTS+=(claude-code); shift ;;
    --cursor) CLIENTS+=(cursor); shift ;;
    --antigravity) CLIENTS+=(antigravity); shift ;;
    --gemini) CLIENTS+=(gemini); shift ;;
    --codex) CLIENTS+=(codex); shift ;;
    --hermes) CLIENTS+=(hermes); shift ;;
    --sync) SYNC_SCOPE="${2:-metadata}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:-$DATA_DIR}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Opción desconocida: $1" >&2; usage; exit 1 ;;
  esac
done

chmod +x "${SCRIPT_DIR}/launcher_mcp.sh"

echo "==> 1/3 Creando entorno virtual aislado en ${SCRIPT_DIR}/.venv ..."
if command -v uv >/dev/null 2>&1; then
  uv venv "${SCRIPT_DIR}/.venv" --allow-existing
  uv pip install --python "${SCRIPT_DIR}/.venv/bin/python" -e "${SCRIPT_DIR}"
else
  python3 -m venv "${SCRIPT_DIR}/.venv"
  "${SCRIPT_DIR}/.venv/bin/pip" install --upgrade pip -q
  "${SCRIPT_DIR}/.venv/bin/pip" install -e "${SCRIPT_DIR}" -q
fi

if [[ "${SYNC_SCOPE}" != "none" ]]; then
  echo "==> 2/3 Sincronizando corpus LexMX (scope=${SYNC_SCOPE}) en ${DATA_DIR} ..."
  mkdir -p "${DATA_DIR}"
  LEXMX_DATA_DIR="${DATA_DIR}" "${SCRIPT_DIR}/.venv/bin/python" -c "
from pathlib import Path
from lexmx_mcp.engine import LexMxEngine
eng = LexMxEngine(Path('${DATA_DIR}'))
res = eng.sync_corpus('${SYNC_SCOPE}')
print('   Corpus listo:', res['data_dir'], '| artículos locales:', res['total_articulos_locales'])
"
else
  echo "==> 2/3 Saltando descarga de corpus (--sync none)."
fi

if [[ ${#CLIENTS[@]} -eq 0 ]]; then
  CLIENTS=(claude-desktop claude-code)
fi

echo "==> 3/3 Registrando LexMX MCP en: ${CLIENTS[*]} ..."
"${SCRIPT_DIR}/.venv/bin/python" - "${SCRIPT_DIR}/launcher_mcp.sh" "${DATA_DIR}" "${CLIENTS[@]}" <<'PY'
import json, pathlib, shutil, subprocess, sys, yaml

launcher = sys.argv[1]
data_dir = sys.argv[2]
clients = sys.argv[3:]
home = pathlib.Path.home()

entry = {"command": launcher, "args": [], "env": {"LEXMX_DATA_DIR": data_dir}}

def upsert_json(path: pathlib.Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        shutil.copy2(path, path.with_suffix(path.suffix + ".bak-lexmx"))
        data = json.loads(path.read_text(encoding="utf-8"))
    else:
        data = {}
    if not isinstance(data.get("mcpServers"), dict):
        data["mcpServers"] = {}
    data["mcpServers"]["lexmx"] = entry
    path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"   ✓ {path}")

for c in clients:
    if c == "claude-desktop":
        if sys.platform == "darwin":
            upsert_json(home / "Library/Application Support/Claude/claude_desktop_config.json")
        else:
            upsert_json(home / ".config/Claude/claude_desktop_config.json")
    elif c == "claude-code":
        if shutil.which("claude"):
            subprocess.run(["claude", "mcp", "remove", "-s", "user", "lexmx"], capture_output=True)
            r = subprocess.run(["claude", "mcp", "add", "-s", "user", "lexmx", "-e", f"LEXMX_DATA_DIR={data_dir}", "--", launcher], capture_output=True, text=True)
            if r.returncode == 0:
                print("   ✓ Claude Code CLI (~/.claude.json)")
            else:
                upsert_json(home / ".claude.json")
        else:
            upsert_json(home / ".claude.json")
    elif c == "cursor":
        upsert_json(home / ".cursor/mcp.json")
    elif c == "antigravity":
        upsert_json(home / ".gemini/config/mcp_config.json")
    elif c == "gemini":
        upsert_json(home / ".gemini/settings.json")
    elif c == "codex":
        p = home / ".codex/config.toml"
        p.parent.mkdir(parents=True, exist_ok=True)
        txt = p.read_text(encoding="utf-8") if p.exists() else ""
        if p.exists():
            shutil.copy2(p, p.with_suffix(".toml.bak-lexmx"))
        if "[mcp_servers.lexmx]" not in txt:
            block = f'\n[mcp_servers.lexmx]\ncommand = "{launcher}"\nargs = []\nenv = {{ LEXMX_DATA_DIR = "{data_dir}" }}\n'
            p.write_text(txt.rstrip() + ("\n" if txt.strip() else "") + block, encoding="utf-8")
        print(f"   ✓ {p}")
    elif c == "hermes":
        p = home / ".hermes/config.yaml"
        if p.exists():
            shutil.copy2(p, p.with_suffix(".yaml.bak-lexmx"))
            hd = yaml.safe_load(p.read_text(encoding="utf-8")) or {}
            if not isinstance(hd.get("mcp_servers"), dict):
                hd["mcp_servers"] = {}
            hd["mcp_servers"]["lexmx"] = {
                "command": launcher, "args": [], "enabled": True,
                "lazy": True, "idle_timeout_seconds": 180, "timeout": 120,
                "env": {"LEXMX_DATA_DIR": data_dir},
            }
            p.write_text(yaml.safe_dump(hd, sort_keys=False, allow_unicode=True), encoding="utf-8")
            print(f"   ✓ {p}")
PY

echo ""
echo "Listo: LexMX MCP instalado. Reinicia o abre una nueva sesión en tu cliente IA para usar las 8 herramientas jurídicas."
