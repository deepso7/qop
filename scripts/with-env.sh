#!/usr/bin/env bash
# Runs a command with one app's Infisical secrets injected (folder `/<app>`, project in `.infisical.yaml`).
# Sets QOP_INFISICAL_ACTIVE=1 so nested scripts skip their own `.env` loading.
# Disables personal secret overrides for `preview` and `prod` so shared builds never pick them up.
# Contributors without Infisical: set QOP_SKIP_INFISICAL=1 to run the command as-is with local `.env` files.
#   scripts/with-env.sh <api|mobile|cli|mailbox|desktop|contracts> [--env <dev|preview|prod>] -- <command...>
set -euo pipefail

usage() {
  echo "usage: scripts/with-env.sh <api|mobile|cli|mailbox|desktop|contracts> [--env <dev|preview|prod>] -- <command...>" >&2
  exit 2
}

[ $# -ge 1 ] || usage
app=$1
shift
case "$app" in
  api | mobile | cli | mailbox | desktop | contracts) ;;
  *) echo "with-env.sh: unknown app '$app'" >&2; usage ;;
esac

env_slug=${QOP_INFISICAL_ENV:-dev}
if [ "${1:-}" = "--env" ]; then
  [ $# -ge 2 ] || usage
  env_slug=$2
  shift 2
fi
case "$env_slug" in
  dev | preview | prod) ;;
  *) echo "with-env.sh: unknown env '$env_slug'" >&2; usage ;;
esac

[ "${1:-}" = "--" ] || usage
shift
[ $# -ge 1 ] || usage

if [ "${QOP_SKIP_INFISICAL:-0}" = 1 ]; then
  exec "$@"
fi

if ! command -v infisical >/dev/null 2>&1; then
  cat >&2 <<'EOF'
with-env.sh: the Infisical CLI is not installed.
  Install and log in:  brew install infisical/get-cli/infisical && infisical login
  Or use local .env files instead:  QOP_SKIP_INFISICAL=1
EOF
  exit 1
fi

repo_root=$(cd "$(dirname "$0")/.." && pwd)
secret_overriding=true
if [ "$env_slug" != dev ]; then
  secret_overriding=false
fi
exec env QOP_INFISICAL_ACTIVE=1 QOP_INFISICAL_APP="$app" QOP_INFISICAL_ENV="$env_slug" \
  infisical sm run --project-config-dir "$repo_root" --env "$env_slug" --path "/$app" \
  --secret-overriding="$secret_overriding" -- "$@"
