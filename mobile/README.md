# QOP Mobile

Expo React Native messaging client (`mobile/src/app` uses Expo Router file-based routing).

## Configuration

Set `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_RPC_URL`, `EXPO_PUBLIC_REGISTRY_ADDRESS`, `EXPO_PUBLIC_REGISTRY_CHAIN_ID`, and `EXPO_PUBLIC_RELAY_ADDRS` before running the app (plus optional `EXPO_PUBLIC_QOP_MAILBOX_ADDRS` / push flags for offline delivery). `EXPO_PUBLIC_RELAY_ADDRS` is a comma-separated list of minip2p relay multiaddresses. Native devices and emulators must use API and RPC addresses that can reach the development machine; `127.0.0.1` only works inside that device's network namespace.

Local registration records are scoped to the configured chain and registry address. Switching registries requires registration again; existing identity keys and conversation history remain on the device.

Chat authorization is checked against the registry on first use of each transport connection, in both directions, then reused for at most 60 seconds of monotonic running time. Resume from background invalidates that cache. Disconnecting clears verification; reconnecting requires a fresh registry check before sending or accepting chat messages. Profile → Devices links and removes additional devices (including CLI and desktop clients) without deleting conversation history.

## Secrets (Infisical)

App config lives in Infisical under `/mobile` (project in root `.infisical.yaml`). Run `infisical login` once, then:

- **Dev:** `pnpm with-env mobile -- pnpm --filter mobile dev` injects `dev` secrets.
- **Release:** `pnpm --filter mobile release:preview` / `pnpm --filter mobile release:production` re-runs under Infisical with the matching env (`preview`, `prod`). `GOOGLE_SERVICES_JSON_B64` is decoded to a temporary `GOOGLE_SERVICES_JSON` file. Set `QOP_SKIP_INFISICAL=1` to build with local env vars instead.
- **EAS-hosted builds:** `pnpm --filter mobile env:sync <dev|preview|prod> [--dry-run]` copies `/mobile` into the matching EAS environment. `EXPO_PUBLIC_*` and `QOP_APNS_ENVIRONMENT` are plaintext, `GOOGLE_SERVICES_JSON_B64` becomes a secret file, and everything else is sensitive.

## Running locally

From the repository root (Node.js 24.22.1, pnpm 12.15.0):

```sh
pnpm install
pnpm --filter mobile ios
pnpm --filter mobile android
```

Both commands build the native development client and connect it to Metro. After native dependency changes, regenerate the native projects and reinstall iOS pods before reusing an existing Xcode workspace. Expo Go cannot load `@minip2p/react-native`.

## Checks

```sh
pnpm --filter mobile test
pnpm --filter mobile typecheck
pnpm check
```

## Native verification before merging

These checks require two development builds connected to the configured registry and relay. Automated tests cover SQL, wire validation, session authorization, and store lifecycle; they do not exercise the native transport.

- Register two distinct accounts and exchange messages in both directions. Confirm acknowledgements, persistence after restart, and matching arrival order and bubble times.
- Interrupt a send by closing the app, then reopen it. The message should be retryable with its original ID without duplicating on the recipient.
- Disconnect and reconnect a peer, then exchange messages again. A new connection must verify against the registry.
- After establishing a verified connection, make RPC unavailable. Messages on that connection should continue; a new connection should fail verification.
- Add and remove a device. An active live connection may continue until closed, but a removed device key must fail verification after reconnecting.
- Trigger dropped native events or queue overflow in a debug build. Check that invalidated connections cannot deliver chat messages and that relay reservation and messaging recover after restarting the endpoint.

EAS profiles pin Node.js 24.22.1 and pnpm 12.15.0 to match the root `package.json`.
