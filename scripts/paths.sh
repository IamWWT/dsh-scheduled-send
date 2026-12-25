#!/usr/bin/env bash

dsh_resolve_harness() {
  local d="${1:-${DSH_PATHS_START:-$PWD}}"
  d="$(cd "$d" 2>/dev/null && pwd)" || d="$PWD"
  local e
  for e in "$DSH_HARNESS_ROOT" "$DSH_HARNESS_DIR"; do
    if [ -n "$e" ] && [ -d "$e/vendor/schemastery" ]; then
      printf '%s' "$e"; return 0
    fi
  done
  while [ -n "$d" ] && [ "$d" != "/" ] && [ "$d" != "." ]; do
    if [ -d "$d/deepseek-harness/vendor/schemastery" ]; then
      printf '%s' "$d/deepseek-harness"; return 0
    fi
    local up; up="$(dirname "$d")"
    [ "$up" = "$d" ] && break
    d="$up"
  done
  return 1
}

dsh_harness_error() {
  echo "错误：找不到 deepseek-harness。" >&2
  echo "  请设置 DSH_HARNESS_ROOT 指向其检出目录，或把 dsh-plugins 与 deepseek-harness 放在同一父目录下。" >&2
}
