import { describe, expect, it } from "vitest";

import {
  buildEasSyncPlan,
  decodeGoogleServicesJson,
  findSharedEnvironmentConflicts,
  findSharedScopeConflicts,
  findVisibilityConflicts,
  formatDotenv,
  formatSyncSummary,
  parseEasVariablesResponse,
  parseInfisicalExport,
  resolveEnvironmentMapping,
} from "../scripts/sync-eas-env.ts";

const toBase64 = (text: string) => Buffer.from(text).toString("base64");
const GOOGLE_SERVICES = JSON.stringify({ project_info: { project_id: "qop" } });

describe("resolveEnvironmentMapping", () => {
  it.each([
    ["dev", "dev", "development"],
    ["preview", "preview", "preview"],
    ["prod", "prod", "production"],
  ])("maps %s", (input, infisical, eas) => {
    expect(resolveEnvironmentMapping(input)).toEqual({ eas, infisical });
  });

  it("rejects unknown environments", () => {
    expect(() => resolveEnvironmentMapping("staging")).toThrow(
      /Unknown environment "staging"/u
    );
    expect(() => resolveEnvironmentMapping("production")).toThrow(
      /Unknown environment "production"/u
    );
  });
});

describe("parseInfisicalExport", () => {
  it("keeps only key and value", () => {
    const json = JSON.stringify([
      { _id: "1", key: "A", type: "shared", value: "1" },
    ]);

    expect(parseInfisicalExport(json)).toEqual([{ key: "A", value: "1" }]);
  });

  it("rejects non-arrays and malformed entries", () => {
    expect(() => parseInfisicalExport("{}")).toThrow(/not a JSON array/u);
    expect(() => parseInfisicalExport('[{"key":"A"}]')).toThrow(/entry 0/u);
  });

  it("does not echo input when the JSON is invalid", () => {
    expect(() => parseInfisicalExport("[hunter2")).toThrow(
      /^Infisical export is not valid JSON$/u
    );
  });
});

describe("decodeGoogleServicesJson", () => {
  it("decodes base64 JSON", () => {
    expect(decodeGoogleServicesJson(toBase64(GOOGLE_SERVICES))).toBe(
      GOOGLE_SERVICES
    );
  });

  it("rejects invalid base64, non-JSON and empty objects", () => {
    expect(() => decodeGoogleServicesJson("not base64!")).toThrow(
      /not valid base64/u
    );
    expect(() => decodeGoogleServicesJson(toBase64("nope"))).toThrow(
      /does not decode to JSON/u
    );
    expect(() => decodeGoogleServicesJson(toBase64("{}"))).toThrow(
      /non-empty JSON object/u
    );
    expect(() => decodeGoogleServicesJson(toBase64("[1]"))).toThrow(
      /non-empty JSON object/u
    );
  });
});

describe("buildEasSyncPlan", () => {
  it("classifies variables by visibility and type", () => {
    const base64Content = toBase64(GOOGLE_SERVICES);

    expect(
      buildEasSyncPlan([
        { key: "EXPO_PUBLIC_API_URL", value: "https://api" },
        { key: "QOP_APNS_ENVIRONMENT", value: "production" },
        { key: "SENTRY_AUTH_TOKEN", value: "token" },
        { key: "GOOGLE_SERVICES_JSON_B64", value: base64Content },
      ])
    ).toEqual([
      {
        name: "EXPO_PUBLIC_API_URL",
        type: "string",
        value: "https://api",
        visibility: "plaintext",
      },
      {
        name: "QOP_APNS_ENVIRONMENT",
        type: "string",
        value: "production",
        visibility: "plaintext",
      },
      {
        name: "SENTRY_AUTH_TOKEN",
        type: "string",
        value: "token",
        visibility: "sensitive",
      },
      {
        base64Content,
        name: "GOOGLE_SERVICES_JSON",
        type: "file",
        visibility: "secret",
      },
    ]);
  });

  it("rejects an invalid Firebase config before syncing anything", () => {
    expect(() =>
      buildEasSyncPlan([
        { key: "GOOGLE_SERVICES_JSON_B64", value: toBase64("nope") },
      ])
    ).toThrow(/does not decode to JSON/u);
  });

  it("rejects empty plaintext values before syncing anything", () => {
    expect(() =>
      buildEasSyncPlan([{ key: "EXPO_PUBLIC_QOP_MAILBOX_PUSH", value: "" }])
    ).toThrow(/EXPO_PUBLIC_QOP_MAILBOX_PUSH is empty/u);
  });

  it("rejects both GOOGLE_SERVICES_JSON forms at once", () => {
    expect(() =>
      buildEasSyncPlan([
        { key: "GOOGLE_SERVICES_JSON", value: "/tmp/google-services.json" },
        { key: "GOOGLE_SERVICES_JSON_B64", value: toBase64(GOOGLE_SERVICES) },
      ])
    ).toThrow(/Both GOOGLE_SERVICES_JSON_B64 and GOOGLE_SERVICES_JSON/u);
  });
});

describe("formatSyncSummary", () => {
  it("lists names, types and visibilities without values", () => {
    const base64Content = toBase64(GOOGLE_SERVICES);

    const summary = formatSyncSummary(
      "production",
      buildEasSyncPlan([
        { key: "EXPO_PUBLIC_API_URL", value: "https://public-value" },
        { key: "SENTRY_AUTH_TOKEN", value: "super-secret-token" },
        { key: "GOOGLE_SERVICES_JSON_B64", value: base64Content },
      ])
    );

    expect(summary).toContain("EAS environment: production (3 variables)");
    expect(summary).toMatch(/SENTRY_AUTH_TOKEN\s+string\s+sensitive/u);
    expect(summary).toMatch(/GOOGLE_SERVICES_JSON\s+file\s+secret/u);

    for (const value of [
      "https://public-value",
      "super-secret-token",
      base64Content,
      "project_id",
    ]) {
      expect(summary).not.toContain(value);
    }
  });
});

describe("parseEasVariablesResponse, shared-env and visibility conflicts", () => {
  it("parses structured EAS metadata and detects shared-env and visibility conflicts", () => {
    const existing = parseEasVariablesResponse({
      data: {
        app: {
          byId: {
            environmentVariables: [
              {
                environments: ["PREVIEW", "PRODUCTION"],
                name: "EXPO_PUBLIC_API_URL",
                scope: "PROJECT",
                visibility: "PUBLIC",
              },
              {
                environments: ["PREVIEW"],
                name: "EXPO_PUBLIC_RPC_URL",
                scope: "PROJECT",
                visibility: "PUBLIC",
              },
              {
                environments: ["preview"],
                name: "SENTRY_AUTH_TOKEN",
                scope: "PROJECT",
                visibility: "PUBLIC",
              },
              {
                environments: ["preview", "production"],
                name: "SENTRY_AUTH_TOKEN",
                scope: "SHARED",
                visibility: "SENSITIVE",
              },
            ],
          },
        },
      },
    });

    const plan = buildEasSyncPlan([
      { key: "EXPO_PUBLIC_API_URL", value: "https://api" },
      { key: "EXPO_PUBLIC_RPC_URL", value: "https://rpc" },
      { key: "SENTRY_AUTH_TOKEN", value: "secret" },
    ]);

    expect(findSharedEnvironmentConflicts("preview", plan, existing)).toEqual([
      {
        environments: ["PREVIEW", "PRODUCTION"],
        name: "EXPO_PUBLIC_API_URL",
        scope: "PROJECT",
        visibility: "PUBLIC",
      },
    ]);
    expect(findSharedScopeConflicts(plan, existing)).toEqual([
      {
        environments: ["preview", "production"],
        name: "SENTRY_AUTH_TOKEN",
        scope: "SHARED",
        visibility: "SENSITIVE",
      },
    ]);
    expect(findVisibilityConflicts(plan, existing)).toEqual([
      {
        environments: ["preview"],
        name: "SENTRY_AUTH_TOKEN",
        scope: "PROJECT",
        visibility: "PUBLIC",
      },
    ]);
  });

  it("rejects GraphQL errors and malformed responses", () => {
    expect(() =>
      parseEasVariablesResponse({ errors: [{ message: "unauthorized" }] })
    ).toThrow(/EAS metadata query failed: unauthorized/u);

    expect(() => parseEasVariablesResponse({ data: {} })).toThrow(
      /Unexpected EAS GraphQL response shape/u
    );
  });
});

describe("formatDotenv", () => {
  it("quotes values without leaking characters to shell or dotenv", () => {
    expect(
      formatDotenv([
        { name: "PLAIN", value: 'has "quotes" and \\slash\nline2' },
        { name: "SINGLE", value: "it's quoted" },
        { name: "BOTH", value: "it's `backticked`" },
      ])
    ).toBe(
      [
        `PLAIN='has "quotes" and \\slash\nline2'`,
        "SINGLE=`it's quoted`",
        'BOTH="it\'s `backticked`"',
      ].join("\n")
    );
  });

  it("rejects unencodable quote combinations without echoing the value", () => {
    expect(() =>
      formatDotenv([{ name: "BAD", value: `' " \` secret-val` }])
    ).toThrow(/^BAD contains characters that cannot be safely encoded/u);
  });
});
