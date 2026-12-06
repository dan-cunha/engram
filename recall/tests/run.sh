#!/usr/bin/env bash
# Run the recall-search test suite. No dependencies beyond python3.
set -euo pipefail
cd "$(dirname "$0")/.."
exec python3 -m unittest tests.test_search "$@"
