#!/usr/bin/env bash
# Installs Session stats and Context+ (an override of the built-in Context plugin) for OpenCode Desktop.
#
# One command, downloads the latest plugins from GitHub:
#   curl -fsSL https://raw.githubusercontent.com/Kingoff8/opencode-session-stats/main/install.sh | bash
#
# From a cloned repository:
#   ./install.sh
#   ./install.sh --no-context
#   ./install.sh --uninstall
#   ./install.sh --dir "/path/to/rune-opencode.stable"

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
MODE="install"
WITH_CONTEXT=1
APP_DIR="${OC_APP_DIR:-}"
CLEANUP=""

cleanup() {
  if [ -n "$CLEANUP" ] && [ -d "$CLEANUP" ]; then
    rm -rf "$CLEANUP"
  fi
}
trap cleanup EXIT

for arg in "$@"; do
  case "$arg" in
    --uninstall) MODE="uninstall" ;;
    --no-context) WITH_CONTEXT=0 ;;
    --dir=*) APP_DIR="${arg#--dir=}" ;;
    -h|--help)
      echo "Usage: ./install.sh [--no-context] [--uninstall] [--dir=<path>]"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

ensure_sources() {
  if [ -f "$ROOT/plugins/session-stats/plugin.toml" ]; then
    return 0
  fi
  local url="https://github.com/Kingoff8/opencode-session-stats/archive/refs/heads/main.tar.gz"
  CLEANUP="$(mktemp -d)"
  echo "Downloading plugins from $url"
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL "$url" | tar -xz -C "$CLEANUP"
  elif command -v wget >/dev/null 2>&1; then
    wget -qO- "$url" | tar -xz -C "$CLEANUP"
  else
    echo "curl or wget is required to download the plugins." >&2
    exit 1
  fi
  local downloaded=""
  local dir
  for dir in "$CLEANUP"/opencode-session-stats-*/; do
    if [ -f "$dir/plugins/session-stats/plugin.toml" ]; then
      downloaded="${dir%/}"
      break
    fi
  done
  if [ -z "$downloaded" ]; then
    echo "The downloaded archive does not contain the plugins." >&2
    exit 1
  fi
  ROOT="$downloaded"
}

case "$(uname -s)" in
  Darwin)
    DATA_BASE="$HOME/Library/Application Support"
    CONFIG_BASE="$DATA_BASE"
    ;;
  *)
    DATA_BASE="${XDG_DATA_HOME:-$HOME/.local/share}"
    CONFIG_BASE="${XDG_CONFIG_HOME:-$HOME/.config}"
    ;;
esac

if [ -n "$APP_DIR" ]; then
  DATA_DIR="$APP_DIR"
  CONFIG_DIR="$APP_DIR"
else
  CHANNEL=""
  for name in rune-opencode.stable rune-opencode.beta rune-opencode; do
    if [ -d "$DATA_BASE/$name" ] || [ -d "$CONFIG_BASE/$name" ]; then
      CHANNEL="$name"
      break
    fi
  done
  if [ -z "$CHANNEL" ]; then
    echo "OpenCode Desktop folders were not found under:" >&2
    echo "  $DATA_BASE" >&2
    echo "  $CONFIG_BASE" >&2
    echo "Start OpenCode Desktop once, quit it, and run this script again." >&2
    echo "Or pass --dir=<path> pointing at your rune-opencode folder." >&2
    exit 1
  fi
  DATA_DIR="$DATA_BASE/$CHANNEL"
  CONFIG_DIR="$CONFIG_BASE/$CHANNEL"
fi

STATS_DIR="$DATA_DIR/plugins/session-stats"
OVERRIDE_DIR="$CONFIG_DIR/plugins-override/context"

if [ "$MODE" = "uninstall" ]; then
  rm -rf "$STATS_DIR" "$OVERRIDE_DIR"
  echo "Removed Session stats and Context+."
  echo "Restart OpenCode Desktop to return to the built-in Context plugin."
  exit 0
fi

ensure_sources

mkdir -p "$DATA_DIR/plugins"
rm -rf "$STATS_DIR"
cp -R "$ROOT/plugins/session-stats" "$STATS_DIR"
echo "Installed Session stats 1.4.0 -> $STATS_DIR"

if [ "$WITH_CONTEXT" = "1" ]; then
  if [ ! -f "$ROOT/plugins/context-plus/plugin.toml" ]; then
    echo "Context+ sources are missing: $ROOT/plugins/context-plus" >&2
    exit 1
  fi
  mkdir -p "$CONFIG_DIR/plugins-override"
  rm -rf "$OVERRIDE_DIR"
  cp -R "$ROOT/plugins/context-plus" "$OVERRIDE_DIR"
  echo "Installed Context+ 1.0.0 -> $OVERRIDE_DIR (replaces the built-in Context plugin)"
fi

echo ""
echo "Next steps:"
echo "  1. Restart OpenCode Desktop."
echo "  2. Press Enable in the Enable plugin prompts (Session stats, and Context+ unless --no-context)."
echo "     Context+ replaces a built-in plugin, so the prompt describes it as an override."
