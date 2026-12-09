#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo 'Usage: bash rsi/verify.sh [--desktop]'
  echo 'Default: Rust formatting, workspace tests, and a locked CLI build.'
  echo '--desktop: also install locked Node dependencies and run Electron tests on macOS.'
}

case "${1:-}" in
  -h|--help) usage; exit 0 ;;
  ''|--desktop) ;;
  *) usage >&2; exit 2 ;;
esac
if (( $# > 1 )); then usage >&2; exit 2; fi
if [[ ${1:-} == --desktop && $(uname -s) != Darwin ]]; then
  echo 'Desktop verification requires macOS; run without --desktop for the portable CLI checks.' >&2
  exit 2
fi

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
cargo fmt --all -- --check
cargo test --workspace --locked
cargo build --locked
if [[ ${1:-} == --desktop ]]; then
  npm --prefix desktop ci
  npm --prefix desktop test
else
  echo 'Desktop tests were not run. On macOS, use --desktop to include them.'
fi
