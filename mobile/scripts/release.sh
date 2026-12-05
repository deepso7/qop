#!/usr/bin/env bash
# Build locally and publish a variant with EAS.
# Usage: scripts/release.sh <preview|production> [all|ios|android]   (platform defaults to all)
# `all` releases iOS, then Android, stopping at the first failure.
# e.g.   pnpm release:preview          (both)
#        pnpm release:preview android  (one)
set -euo pipefail

profile="${1:?usage: release.sh <preview|production> [all|ios|android]}"
platform="${2:-all}"

cd "$(dirname "$0")/.."
repo_root="$(cd .. && pwd)"

case "$profile" in
  preview) infisical_env=preview ;;
  production) infisical_env=prod ;;
  *)
    echo "unknown profile: $profile (expected preview or production)" >&2
    exit 1
    ;;
esac

# Re-run under `infisical sm run` so the build sees the profile's shared /mobile secrets.
# QOP_SKIP_INFISICAL=1 builds with the current shell's env instead.
if [[ "${QOP_SKIP_INFISICAL:-}" != 1 ]]; then
  if [[ "${QOP_INFISICAL_ACTIVE:-}" == 1 ]]; then
    if [[ "${QOP_INFISICAL_APP:-}" != mobile || "${QOP_INFISICAL_ENV:-}" != "$infisical_env" ]]; then
      echo "release.sh: Infisical already injected ${QOP_INFISICAL_APP:-<unknown>}/${QOP_INFISICAL_ENV:-<unknown>}, expected mobile/$infisical_env" >&2
      exit 1
    fi
  else
    if ! command -v infisical >/dev/null; then
      echo "infisical CLI not found. Install it (brew install infisical/get-cli/infisical)," >&2
      echo "run 'infisical login', or set QOP_SKIP_INFISICAL=1 to use your local env." >&2
      exit 1
    fi
    exec env QOP_INFISICAL_ACTIVE=1 QOP_INFISICAL_APP=mobile QOP_INFISICAL_ENV="$infisical_env" \
      infisical sm run --project-config-dir "$repo_root" \
      --env "$infisical_env" --path /mobile --secret-overriding=false -- "$PWD/scripts/release.sh" "$@"
  fi
fi

# Infisical stores the Firebase config as base64; app.config.ts wants a file path.
# Decode with node to avoid BSD/GNU base64 flag differences and to validate the JSON.
if [[ -n "${GOOGLE_SERVICES_JSON_B64:-}" && -z "${GOOGLE_SERVICES_JSON+set}" ]]; then
  google_services="$(mktemp)"
  chmod 600 "$google_services"
  trap 'rm -f "$google_services"' EXIT
  GOOGLE_SERVICES_JSON_B64="$GOOGLE_SERVICES_JSON_B64" node -e '
    const json = Buffer.from(process.env.GOOGLE_SERVICES_JSON_B64, "base64").toString("utf8");
    const parsed = JSON.parse(json);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed) || Object.keys(parsed).length === 0) {
      throw new Error("empty");
    }
    require("node:fs").writeFileSync(process.argv[1], json);
  ' "$google_services" 2>/dev/null || {
    echo "GOOGLE_SERVICES_JSON_B64 is not base64-encoded non-empty JSON" >&2
    exit 1
  }
  export GOOGLE_SERVICES_JSON="$google_services"
fi

# eas submit reads app.config.ts outside the build profile's env, so pin the
# variant for it to resolve the right bundle identifier and stored API key.
export APP_VARIANT="$profile"
# CocoaPods crashes under a non-UTF-8 locale; EAS only sets LANG, which a
# C/POSIX LC_CTYPE or LC_ALL from the shell still overrides.
export LC_ALL=en_US.UTF-8

# Builds and submits one platform.
release() {
  case "$1" in
    ios)
      artifact="./build-$profile.ipa"
      # Xcode 26 + macOS 27 CLT mismatch: pin clang to Xcode's SDK. Drop after Xcode 27.
      SDKROOT="$(xcrun --sdk macosx --show-sdk-path)" \
        pnpm eas build -p ios --profile "$profile" --local --non-interactive --output "$artifact"
      pnpm eas submit -p ios --profile "$profile" --non-interactive --path "$artifact"
      ;;
    android)
      artifact="./build-$profile.aab"
      # Local Gradle builds need the SDK; default to Android Studio's install path.
      ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}" \
        pnpm eas build -p android --profile "$profile" --local --non-interactive --output "$artifact"
      pnpm eas submit -p android --profile "$profile" --non-interactive --path "$artifact"
      ;;
    *)
      echo "unknown platform: $1" >&2
      exit 1
      ;;
  esac
}

if [[ "$platform" == all ]]; then
  release ios
  release android
else
  release "$platform"
fi
