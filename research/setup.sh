#!/bin/sh
# The research environment: CPU-only PyTorch, Timestral and FinBERT's runtime, in research/.venv.
set -e
cd "$(dirname "$0")"
python3 -m venv .venv
.venv/bin/pip install -q --upgrade pip
.venv/bin/pip install -q torch --index-url https://download.pytorch.org/whl/cpu
.venv/bin/pip install -q numpy "git+https://github.com/mistralai/timestral.git" transformers
