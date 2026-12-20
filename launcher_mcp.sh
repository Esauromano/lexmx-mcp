#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PYTHONPATH="${SCRIPT_DIR}${PYTHONPATH:+:${PYTHONPATH}}"
export PYTHONUNBUFFERED=1

if [[ -z "${LEXMX_DATA_DIR:-}" ]]; then
  if [[ -n "${LEXGRO_DATA_DIR:-}" ]]; then
    export LEXMX_DATA_DIR="${LEXGRO_DATA_DIR}"
  elif [[ -d "${SCRIPT_DIR}/data" ]]; then
    export LEXMX_DATA_DIR="${SCRIPT_DIR}/data"
  else
    export LEXMX_DATA_DIR="${HOME}/.lexmx-mcp/data"
  fi
fi

if [[ -x "${SCRIPT_DIR}/.venv/bin/python" ]]; then
  exec "${SCRIPT_DIR}/.venv/bin/python" -m lexmx_mcp.server "$@"
fi

exec python3 -m lexmx_mcp.server "$@"
