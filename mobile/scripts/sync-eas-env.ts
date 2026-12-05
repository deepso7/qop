#!/usr/bin/env -S node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON
// Copies Infisical `/mobile` secrets into an EAS environment so EAS-hosted builds see them.
// Usage: node ./scripts/sync-eas-env.ts <dev|preview|prod> [--dry-run]
// Only variable names, types and visibilities are ever printed; values never are.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

interface EnvironmentMapping {
  readonly infisical: "dev" | "preview" | "prod";
  readonly eas: "development" | "preview" | "production";
}

const ENVIRONMENTS = {
  dev: { eas: "development", infisical: "dev" },
  preview: { eas: "preview", infisical: "preview" },
  prod: { eas: "production", infisical: "prod" },
} as const satisfies Record<string, EnvironmentMapping>;

type EnvironmentName = keyof typeof ENVIRONMENTS;

const isEnvironmentName = (value: string): value is EnvironmentName =>
  Object.hasOwn(ENVIRONMENTS, value);

/** Maps an Infisical env slug (`dev`, `preview`, `prod`) to both environment names. */
export const resolveEnvironmentMapping = (
  input: string
): EnvironmentMapping => {
  if (isEnvironmentName(input)) {
    return ENVIRONMENTS[input];
  }

  throw new Error(
    `Unknown environment "${input}". Use one of: ${Object.keys(ENVIRONMENTS).join(", ")}`
  );
};

export interface InfisicalSecret {
  readonly key: string;
  readonly value: string;
}

const isInfisicalSecret = (entry: unknown): entry is InfisicalSecret =>
  typeof entry === "object" &&
  entry !== null &&
  "key" in entry &&
  typeof entry.key === "string" &&
  "value" in entry &&
  typeof entry.value === "string";

/** Parses `infisical sm secrets export --format json` output into key/value pairs. */
export const parseInfisicalExport = (json: string): InfisicalSecret[] => {
  let parsed: unknown;

  // JSON.parse errors quote the input, which would leak secret values.
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("Infisical export is not valid JSON");
  }

  if (!Array.isArray(parsed)) {
    throw new TypeError("Infisical export is not a JSON array");
  }

  return parsed.map((entry, index) => {
    if (!isInfisicalSecret(entry)) {
      throw new TypeError(
        `Infisical export entry ${index} lacks a string key/value`
      );
    }

    return { key: entry.key, value: entry.value };
  });
};

const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

/** Decodes `GOOGLE_SERVICES_JSON_B64` and checks it holds a non-empty JSON object. */
export const decodeGoogleServicesJson = (base64: string): string => {
  const compact = base64.replaceAll(/\s/gu, "");

  if (compact === "" || !BASE64.test(compact)) {
    throw new Error("GOOGLE_SERVICES_JSON_B64 is not valid base64");
  }

  const json = Buffer.from(compact, "base64").toString("utf8");
  let parsed: unknown;

  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error("GOOGLE_SERVICES_JSON_B64 does not decode to JSON");
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed) ||
    Object.keys(parsed).length === 0
  ) {
    throw new Error(
      "GOOGLE_SERVICES_JSON_B64 does not decode to a non-empty JSON object"
    );
  }

  return json;
};

export type EasVariable =
  | {
      readonly name: string;
      readonly type: "string";
      readonly visibility: "plaintext" | "sensitive";
      readonly value: string;
    }
  | {
      readonly name: "GOOGLE_SERVICES_JSON";
      readonly type: "file";
      readonly visibility: "secret";
      readonly base64Content: string;
    };

// Values the app bundle or config reads in the clear; everything else stays hidden.
const isPlaintext = (key: string) =>
  key.startsWith("EXPO_PUBLIC_") || key === "QOP_APNS_ENVIRONMENT";

/** Classifies exported secrets into EAS variables, validating the Firebase config up front. */
export const buildEasSyncPlan = (
  secrets: readonly InfisicalSecret[]
): EasVariable[] => {
  const hasB64 = secrets.some(({ key }) => key === "GOOGLE_SERVICES_JSON_B64");

  if (hasB64 && secrets.some(({ key }) => key === "GOOGLE_SERVICES_JSON")) {
    throw new Error(
      "Both GOOGLE_SERVICES_JSON_B64 and GOOGLE_SERVICES_JSON are set; keep only GOOGLE_SERVICES_JSON_B64"
    );
  }

  return secrets.map(({ key, value }): EasVariable => {
    if (key === "GOOGLE_SERVICES_JSON_B64") {
      decodeGoogleServicesJson(value);
      return {
        base64Content: value,
        name: "GOOGLE_SERVICES_JSON",
        type: "file",
        visibility: "secret",
      };
    }

    const visibility = isPlaintext(key) ? "plaintext" : "sensitive";

    if (visibility === "plaintext" && value === "") {
      throw new Error(
        `${key} is empty; eas env:set --non-interactive rejects empty values. Remove it or set a non-empty value.`
      );
    }

    return {
      name: key,
      type: "string",
      value,
      visibility,
    };
  });
};

/** Renders the plan as a name/type/visibility table. Never includes values. */
export const formatSyncSummary = (
  easEnvironment: EnvironmentMapping["eas"],
  plan: readonly EasVariable[]
): string => {
  const width = Math.max(4, ...plan.map(({ name }) => name.length));
  const rows = plan.map(
    ({ name, type, visibility }) =>
      `${name.padEnd(width)}  ${type.padEnd(6)}  ${visibility}`
  );

  return [
    `EAS environment: ${easEnvironment} (${plan.length} variables)`,
    `${"NAME".padEnd(width)}  TYPE    VISIBILITY`,
    ...rows,
  ].join("\n");
};

export type EasVisibility = "PUBLIC" | "SENSITIVE" | "SECRET";

export interface ExistingEasVariable {
  readonly name: string;
  readonly environments: readonly string[];
  readonly scope: "PROJECT" | "SHARED";
  readonly visibility: EasVisibility;
}

const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/u;

const parseEasVisibility = (value: unknown): EasVisibility | undefined => {
  if (value === "PUBLIC" || value === "SENSITIVE" || value === "SECRET") {
    return value;
  }

  return undefined;
};

const parseEasScope = (value: unknown): "PROJECT" | "SHARED" | undefined => {
  if (value === "PROJECT" || value === "SHARED") {
    return value;
  }

  return undefined;
};

/** Parses structured EAS GraphQL `environmentVariables` response into typed metadata. */
export const parseEasVariablesResponse = (
  payload: unknown
): ExistingEasVariable[] => {
  if (typeof payload !== "object" || payload === null) {
    throw new Error("Unexpected EAS GraphQL response");
  }

  if (
    "errors" in payload &&
    Array.isArray(payload.errors) &&
    payload.errors.length > 0
  ) {
    const first = payload.errors[0];
    const message =
      typeof first === "object" &&
      first !== null &&
      "message" in first &&
      typeof first.message === "string"
        ? first.message
        : "unknown GraphQL error";

    throw new Error(`EAS metadata query failed: ${message}`);
  }

  const data = "data" in payload ? payload.data : undefined;
  const app =
    typeof data === "object" && data !== null && "app" in data
      ? data.app
      : undefined;
  const byId =
    typeof app === "object" && app !== null && "byId" in app
      ? app.byId
      : undefined;
  const rawList =
    typeof byId === "object" && byId !== null && "environmentVariables" in byId
      ? byId.environmentVariables
      : undefined;

  if (!Array.isArray(rawList)) {
    throw new Error("Unexpected EAS GraphQL response shape");
  }

  return rawList.map((entry, index) => {
    if (
      typeof entry !== "object" ||
      entry === null ||
      !("name" in entry) ||
      typeof entry.name !== "string" ||
      !("environments" in entry) ||
      !Array.isArray(entry.environments) ||
      !entry.environments.every(
        (item: unknown): item is string => typeof item === "string"
      )
    ) {
      throw new Error(`Unexpected EAS variable entry at index ${index}`);
    }

    const scope = "scope" in entry ? parseEasScope(entry.scope) : undefined;
    const visibility =
      "visibility" in entry ? parseEasVisibility(entry.visibility) : undefined;

    if (!(scope && visibility)) {
      throw new Error(`Unexpected EAS variable metadata at index ${index}`);
    }

    return {
      environments: entry.environments,
      name: entry.name,
      scope,
      visibility,
    };
  });
};

/** Returns planned project variables that already belong to another EAS environment as well. */
export const findSharedEnvironmentConflicts = (
  easEnvironment: EnvironmentMapping["eas"],
  plan: readonly EasVariable[],
  existing: readonly ExistingEasVariable[]
): ExistingEasVariable[] => {
  const plannedNames = new Set(plan.map(({ name }) => name));

  return existing.filter(
    (variable) =>
      variable.scope === "PROJECT" &&
      plannedNames.has(variable.name) &&
      variable.environments.some((env) => env.toLowerCase() !== easEnvironment)
  );
};

/**
 * Returns sensitive string variables that collide with a linked account-wide (`SHARED`) variable.
 * `eas env:push` refuses to overwrite account-wide variables, so fail before any writes occur.
 */
export const findSharedScopeConflicts = (
  plan: readonly EasVariable[],
  existing: readonly ExistingEasVariable[]
): ExistingEasVariable[] => {
  const sensitiveNames = new Set(
    plan
      .filter(
        (variable) =>
          variable.type === "string" && variable.visibility === "sensitive"
      )
      .map(({ name }) => name)
  );

  return existing.filter(
    (variable) =>
      variable.scope === "SHARED" && sensitiveNames.has(variable.name)
  );
};

/**
 * Returns sensitive string variables that already exist on EAS with another visibility.
 * `eas env:push` skips unchanged values, so it would leave a plaintext variable public.
 */
export const findVisibilityConflicts = (
  plan: readonly EasVariable[],
  existing: readonly ExistingEasVariable[]
): ExistingEasVariable[] => {
  const sensitiveNames = new Set(
    plan
      .filter(
        (variable) =>
          variable.type === "string" && variable.visibility === "sensitive"
      )
      .map(({ name }) => name)
  );

  return existing.filter(
    (variable) =>
      variable.scope === "PROJECT" &&
      sensitiveNames.has(variable.name) &&
      variable.visibility !== "SENSITIVE"
  );
};

const quoteDotenvValue = (name: string, value: string): string => {
  if (!value.includes("'") && !value.includes("\r")) {
    return `'${value}'`;
  }
  if (!value.includes("`") && !value.includes("\r")) {
    return `\`${value}\``;
  }
  if (!value.includes('"') && !value.includes("\\") && !value.includes("\r")) {
    return `"${value.replaceAll("\n", "\\n")}"`;
  }

  throw new Error(
    `${name} contains characters that cannot be safely encoded for eas env:push`
  );
};

/** Encodes sensitive string variables into a dotenv body that `eas env:push` parses losslessly. */
export const formatDotenv = (
  entries: readonly { readonly name: string; readonly value: string }[]
): string =>
  entries
    .map(({ name, value }) => {
      if (!ENV_KEY.test(name)) {
        throw new Error(`Invalid environment variable name "${name}"`);
      }

      return `${name}=${quoteDotenvValue(name, value)}`;
    })
    .join("\n");

const mobileRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

// `secrets export` has no --project-config-dir, so run it where .infisical.yaml lives.
// Disable personal secret overrides so maintainer overrides never leak into shared EAS builds.
const exportSecrets = (
  infisicalEnvironment: EnvironmentMapping["infisical"]
) => {
  const result = spawnSync(
    "infisical",
    [
      "sm",
      "secrets",
      "export",
      "--env",
      infisicalEnvironment,
      "--path",
      "/mobile",
      "--format",
      "json",
      "--secret-overriding=false",
      "--silent",
    ],
    { cwd: repoRoot, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }
  );

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(
      `infisical export failed (exit ${result.status ?? "signal"})`
    );
  }

  return parseInfisicalExport(result.stdout);
};

const readEasProjectId = (): string => {
  const result = spawnSync(
    "pnpm",
    ["exec", "expo", "config", "--type", "public", "--json"],
    { cwd: mobileRoot, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }
  );

  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`expo config failed (exit ${result.status ?? "signal"})`);
  }

  const parsed: unknown = JSON.parse(result.stdout);
  const extra =
    typeof parsed === "object" && parsed !== null && "extra" in parsed
      ? parsed.extra
      : undefined;
  const eas =
    typeof extra === "object" && extra !== null && "eas" in extra
      ? extra.eas
      : undefined;
  const projectId =
    typeof eas === "object" && eas !== null && "projectId" in eas
      ? eas.projectId
      : undefined;

  if (typeof projectId !== "string" || projectId === "") {
    throw new Error("Could not read extra.eas.projectId from mobile config");
  }

  return projectId;
};

const readEasAuthHeaders = (): Record<string, string> => {
  if (process.env.EXPO_TOKEN) {
    return { authorization: `Bearer ${process.env.EXPO_TOKEN}` };
  }

  const statePath = join(homedir(), ".expo", "state.json");

  let parsed: unknown;

  try {
    parsed = JSON.parse(readFileSync(statePath, "utf8"));
  } catch {
    throw new Error(
      "Not logged in to EAS. Run `pnpm --filter mobile exec eas login` or set EXPO_TOKEN."
    );
  }

  const auth =
    typeof parsed === "object" && parsed !== null && "auth" in parsed
      ? parsed.auth
      : undefined;
  const sessionSecret =
    typeof auth === "object" && auth !== null && "sessionSecret" in auth
      ? auth.sessionSecret
      : undefined;

  if (typeof sessionSecret !== "string" || sessionSecret === "") {
    throw new Error(
      "Not logged in to EAS. Run `pnpm --filter mobile exec eas login` or set EXPO_TOKEN."
    );
  }

  return { "expo-session": sessionSecret };
};

const EAS_GRAPHQL_QUERY = `query EnvironmentVariablesByAppId($appId: String!, $environment: EnvironmentVariableEnvironment) {
  app {
    byId(appId: $appId) {
      environmentVariables(environment: $environment) {
        name
        environments
        scope
        visibility
      }
    }
  }
}`;

const fetchExistingEasVariables = async (
  easEnvironment: EnvironmentMapping["eas"]
): Promise<ExistingEasVariable[]> => {
  const projectId = readEasProjectId();
  const headers = {
    ...readEasAuthHeaders(),
    "content-type": "application/json",
  };
  const response = await fetch("https://api.expo.dev/graphql", {
    body: JSON.stringify({
      query: EAS_GRAPHQL_QUERY,
      variables: {
        appId: projectId,
        environment: easEnvironment.toUpperCase(),
      },
    }),
    headers,
    method: "POST",
  });

  if (!response.ok) {
    throw new Error(`EAS GraphQL request failed (HTTP ${response.status})`);
  }

  return parseEasVariablesResponse(await response.json());
};

// Rejects variables shared across EAS environments or with mismatched visibility, pushes sensitive
// strings via a mode-0600 dotenv file (keeping values out of process argv), and sets plaintext/file
// entries with `eas env:set`.
const applyPlan = async (
  easEnvironment: EnvironmentMapping["eas"],
  plan: readonly EasVariable[]
) => {
  const existing = await fetchExistingEasVariables(easEnvironment);
  const conflicts = findSharedEnvironmentConflicts(
    easEnvironment,
    plan,
    existing
  );

  if (conflicts.length > 0) {
    const details = conflicts
      .map(({ name, environments }) => `${name} (${environments.join(", ")})`)
      .join(", ");

    throw new Error(
      `Refusing to overwrite EAS variable(s) shared with another environment: ${details}. Split them per environment in EAS first.`
    );
  }

  const sharedScopeConflicts = findSharedScopeConflicts(plan, existing);

  if (sharedScopeConflicts.length > 0) {
    const details = sharedScopeConflicts.map(({ name }) => name).join(", ");

    throw new Error(
      `Refusing to sync sensitive variable(s) that collide with linked account-wide EAS variable(s): ${details}. Unlink them from the project in EAS first, then re-run env:sync.`
    );
  }

  const visibilityConflicts = findVisibilityConflicts(plan, existing);

  if (visibilityConflicts.length > 0) {
    const details = visibilityConflicts
      .map(({ name, visibility }) => `${name} (${visibility})`)
      .join(", ");

    throw new Error(
      `Refusing to sync sensitive variable(s) that exist in EAS with another visibility: ${details}. Delete them with \`eas env:delete ${easEnvironment}\` first, then re-run env:sync.`
    );
  }

  const tempDir = mkdtempSync(join(tmpdir(), "qop-eas-env-"));
  let failures = 0;

  try {
    const sensitiveStrings = plan.filter(
      (variable): variable is Extract<EasVariable, { type: "string" }> =>
        variable.type === "string" && variable.visibility === "sensitive"
    );

    if (sensitiveStrings.length > 0) {
      const dotenvPath = join(tempDir, "sensitive.env");

      writeFileSync(dotenvPath, `${formatDotenv(sensitiveStrings)}\n`, {
        mode: 0o600,
      });

      const result = spawnSync(
        "pnpm",
        [
          "exec",
          "eas",
          "env:push",
          easEnvironment,
          "--path",
          dotenvPath,
          "--force",
        ],
        { cwd: mobileRoot, stdio: "ignore" }
      );
      const ok = result.status === 0;

      for (const variable of sensitiveStrings) {
        failures += ok ? 0 : 1;
        console.log(
          `${ok ? "ok  " : "FAIL"} ${variable.name} (${variable.type}, ${variable.visibility}) exit ${result.status ?? "signal"}`
        );
      }
    }

    for (const variable of plan) {
      if (variable.type === "string" && variable.visibility === "sensitive") {
        continue;
      }

      let value: string;

      if (variable.type === "file") {
        value = join(tempDir, "google-services.json");
        writeFileSync(value, decodeGoogleServicesJson(variable.base64Content), {
          mode: 0o600,
        });
      } else {
        ({ value } = variable);
      }

      const result = spawnSync(
        "pnpm",
        [
          "exec",
          "eas",
          "env:set",
          easEnvironment,
          "--name",
          variable.name,
          "--value",
          value,
          "--type",
          variable.type,
          "--visibility",
          variable.visibility,
          "--scope",
          "project",
          "--non-interactive",
        ],
        { cwd: mobileRoot, stdio: "ignore" }
      );
      const ok = result.status === 0;

      failures += ok ? 0 : 1;
      console.log(
        `${ok ? "ok  " : "FAIL"} ${variable.name} (${variable.type}, ${variable.visibility}) exit ${result.status ?? "signal"}`
      );
    }
  } finally {
    rmSync(tempDir, { force: true, recursive: true });
  }

  return failures;
};

const main = async (args: readonly string[]) => {
  const dryRun = args.includes("--dry-run");
  const [environment, ...extra] = args.filter((arg) => arg !== "--dry-run");

  if (environment === undefined || extra.length > 0) {
    throw new Error("usage: sync-eas-env.ts <dev|preview|prod> [--dry-run]");
  }

  const mapping = resolveEnvironmentMapping(environment);
  const plan = buildEasSyncPlan(exportSecrets(mapping.infisical));

  console.log(formatSyncSummary(mapping.eas, plan));

  if (dryRun) {
    console.log("Dry run: nothing was sent to EAS.");
    return;
  }

  const failures = await applyPlan(mapping.eas, plan);

  if (failures > 0) {
    throw new Error(`${failures} variable(s) failed to sync`);
  }
};

if (import.meta.main) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
