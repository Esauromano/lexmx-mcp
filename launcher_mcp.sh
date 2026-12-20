#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PYTHONPATH="${SCRIPT_DIR}${PYTHONPATH:+:${PYTHONPATH}}"
export PYTHONUNBUFFERED=1

if [[ -z "${LEXGRO_DATA_DIR:-}" ]]; then
  if [[ -d "${SCRIPT_DIR}/data" ]]; then
    export LEXGRO_DATA_DIR="${SCRIPT_DIR}/data"
  else
    export LEXGRO_DATA_DIR="${HOME}/.lexmx-mcp/data"
  fi
fi

if [[ -x "${SCRIPT_DIR}/.venv/bin/python" ]]; then
  exec "${SCRIPT_DIR}/.venv/bin/python" -m lexmx_mcp.server "$@"
fi

exec python3 -m lexmx_mcp.server "$@"
