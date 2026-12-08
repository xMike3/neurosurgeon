#!/usr/bin/env bash
# NeuroSurgeon: lanzador para macOS / Linux
cd "$(dirname "$0")"
PY=.venv/bin/python
[ -x "$PY" ] || python3 -m venv --system-site-packages .venv
"$PY" -c "import flask" 2>/dev/null || "$PY" -m pip install flask
"$PY" -c "import transformers" 2>/dev/null || "$PY" -m pip install transformers
"$PY" -c "import torch" 2>/dev/null || echo "[AVISO] Falta torch: instálalo desde https://pytorch.org/get-started/locally"
"$PY" server.py
