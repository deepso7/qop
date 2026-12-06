import { generateKeyPairSync, verify } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http2 from "node:http2";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  apnsAlertPayload,
  fcmAlertMessage,
  loadApnsConfig,
  loadFcmConfig,
  makeApns,
  makeFcm,
  makeFcmAccessToken,
  PUSH_TTL_SECONDS,
  PushProviderError,
} from "../src/push.ts";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

type JsonValue =
  | boolean
  | number
  | string
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

interface Json {
  readonly [key: string]: JsonValue;
}

const parseSegment = (segment: string): Json =>
  // SAFETY: test-only; JWT segments produced by push.ts are JSON objects.
  JSON.parse(Buffer.from(segment, "base64url").toString()) as Json;

const decodeJwt = (jwt: string) => {
  const [header = "", claims = "", signature = ""] = jwt.split(".");

  return {
    claims: parseSegment(claims),
    header: parseSegment(header),
    signature: Buffer.from(signature, "base64url"),
    unsigned: Buffer.from(`${header}.${claims}`),
  };
};

const ecKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const rsaKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const apnsToken = "AB".repeat(32);

/** Plaintext (h2c) stand-in for APNs replying with `replies` in order. */
const startApnsServer = async (replies: [number, Json?][]) => {
  const requests: { body: string; headers: http2.IncomingHttpHeaders }[] = [];
  const server = http2.createServer();

  server.on("stream", (stream: http2.ServerHttp2Stream, headers) => {
    let body = "";

    stream.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    stream.on("end", () => {
      const [status, reply] = replies.shift() ?? [500];

      requests.push({ body, headers });
      stream.respond({ ":status": status });
      stream.end(reply ? JSON.stringify(reply) : undefined);
    });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(async () => {
    server.close();
    await once(server, "close");
  });

  // SAFETY: a listening TCP server always reports an AddressInfo.
  const { port } = server.address() as AddressInfo;

  return { origin: `http://127.0.0.1:${port}`, requests };
};

const fcmConfig = {
  clientEmail: "push@example.iam.gserviceaccount.com",
  key: rsaKeys.privateKey,
  projectId: "qop-test",
  tokenUri: "https://oauth2.example/token",
};

const jsonResponse = (status: number, body: Json) =>
  Response.json(body, { status });

describe("push payloads", () => {
  it("are content-free visible alerts", () => {
    expect(apnsAlertPayload).toEqual({
      aps: { alert: { body: "New message", title: "qop" }, sound: "default" },
    });
    expect(fcmAlertMessage("tok").message).toMatchObject({
      android: {
        notification: { channel_id: "mailbox", tag: "qop-mailbox" },
        ttl: "86400s",
      },
      notification: { body: "New message", title: "qop" },
      token: "tok",
    });
  });
});

describe("APNs", () => {
  const config = {
    environment: "development" as const,
    key: ecKeys.privateKey,
    keyId: "KEYID12345",
    teamId: "TEAMID1234",
    topic: "dev.qop.app",
  };

  it("sends signed alert requests and maps provider responses", async () => {
    const { origin, requests } = await startApnsServer([
      [200],
      [410, { reason: "Unregistered" }],
      [400, { reason: "BadDeviceToken" }],
      [500, { reason: "InternalServerError" }],
      [403, { reason: apnsToken }],
    ]);

    const apns = makeApns(config, { now: () => 1_700_000_000_000, origin });

    cleanups.push(() => Promise.resolve(apns.close()));

    expect(await apns.send(apnsToken)).toBe("sent");
    expect(await apns.send(apnsToken)).toBe("unregistered");
    expect(await apns.send(apnsToken)).toBe("unregistered");

    await expect(apns.send(apnsToken)).rejects.toEqual(
      new PushProviderError({ diagnostic: "HTTP 500 InternalServerError" })
    );

    // Unexpected reasons (here an echoed token) never leak into diagnostics.
    await expect(apns.send(apnsToken)).rejects.toMatchObject({
      diagnostic: "HTTP 403 unknown",
    });

    const [first] = requests;
    expect(JSON.parse(first?.body ?? "")).toEqual(apnsAlertPayload);
    expect(first?.headers).toMatchObject({
      ":method": "POST",
      ":path": `/3/device/${apnsToken.toLowerCase()}`,
      "apns-collapse-id": "qop-mailbox",
      "apns-expiration": String(1_700_000_000 + PUSH_TTL_SECONDS),
      "apns-priority": "10",
      "apns-push-type": "alert",
      "apns-topic": "dev.qop.app",
    });

    const jwt = decodeJwt(
      String(first?.headers.authorization).replace(/^bearer /u, "")
    );

    expect(jwt.header).toEqual({ alg: "ES256", kid: "KEYID12345" });
    expect(jwt.claims).toEqual({ iat: 1_700_000_000, iss: "TEAMID1234" });
    expect(
      verify(
        "sha256",
        jwt.unsigned,
        { dsaEncoding: "ieee-p1363", key: ecKeys.publicKey },
        jwt.signature
      )
    ).toBe(true);

    // One reused HTTP/2 session and one cached JWT across all requests.
    expect(new Set(requests.map((r) => r.headers.authorization)).size).toBe(1);
  });

  it("rejects partial or non-P-256 configuration", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "qop-push-"));
    cleanups.push(() => rm(dir, { force: true, recursive: true }));
    const keyFile = path.join(dir, "key.p8");

    const env = {
      QOP_APNS_KEY_FILE: keyFile,
      QOP_APNS_KEY_ID: "KEYID12345",
      QOP_APNS_TEAM_ID: "TEAMID1234",
      QOP_APNS_TOPIC: "dev.qop.app",
    };

    await expect(loadApnsConfig({})).resolves.toBeUndefined();
    await expect(
      loadApnsConfig({ QOP_APNS_KEY_ID: "KEYID12345" })
    ).rejects.toThrow("requires");

    await writeFile(
      keyFile,
      rsaKeys.privateKey.export({ format: "pem", type: "pkcs8" })
    );
    await expect(loadApnsConfig(env)).rejects.toThrow("P-256");

    await writeFile(
      keyFile,
      ecKeys.privateKey.export({ format: "pem", type: "pkcs8" })
    );
    await expect(loadApnsConfig(env)).resolves.toMatchObject({
      environment: "production",
    });
    await expect(
      loadApnsConfig({ ...env, QOP_APNS_ENVIRONMENT: "staging" })
    ).rejects.toThrow("QOP_APNS_ENVIRONMENT");
    await expect(
      loadApnsConfig({ ...env, QOP_APNS_KEY: "inline" })
    ).rejects.toThrow("Set only one of QOP_APNS_KEY or QOP_APNS_KEY_FILE");

    await writeFile(keyFile, "");
    await expect(loadApnsConfig(env)).rejects.toThrow("requires");
  });

  it("reads inline keys as raw, escaped, or base64 PEM", async () => {
    const pem = ecKeys.privateKey
      .export({ format: "pem", type: "pkcs8" })
      .toString();

    const env = {
      QOP_APNS_KEY_ID: "KEYID12345",
      QOP_APNS_TEAM_ID: "TEAMID1234",
      QOP_APNS_TOPIC: "dev.qop.app",
    };

    const loaded = await Promise.all(
      [
        pem,
        pem.replaceAll("\n", "\\n"),
        Buffer.from(pem).toString("base64"),
      ].map((key) => loadApnsConfig({ ...env, QOP_APNS_KEY: key }))
    );

    expect(
      loaded.map((apns) =>
        apns?.key.export({ format: "pem", type: "pkcs8" }).toString()
      )
    ).toEqual([pem, pem, pem]);

    await expect(loadApnsConfig({ ...env, QOP_APNS_KEY: "!" })).rejects.toThrow(
      "not valid base64"
    );
  });
});

describe("FCM", () => {
  it("mints, caches, and coalesces OAuth tokens", async () => {
    let nowMs = 1_700_000_000_000;
    let minted = 0;

    const fetchMock = vi.fn<typeof fetch>((_url, init) => {
      minted += 1;

      const assertion = new URLSearchParams(String(init?.body)).get(
        "assertion"
      );

      const jwt = decodeJwt(assertion ?? "");

      expect(
        verify("sha256", jwt.unsigned, rsaKeys.publicKey, jwt.signature)
      ).toBe(true);
      expect(jwt.claims).toMatchObject({
        aud: fcmConfig.tokenUri,
        iss: fcmConfig.clientEmail,
        scope: "https://www.googleapis.com/auth/firebase.messaging",
      });

      return Promise.resolve(
        jsonResponse(200, {
          access_token: `access-${minted}`,
          expires_in: 3600,
        })
      );
    });

    const token = makeFcmAccessToken(fcmConfig, {
      fetch: fetchMock,
      now: () => nowMs,
    });

    expect(await Promise.all([token(), token()])).toEqual([
      "access-1",
      "access-1",
    ]);

    nowMs += 3_539_000;
    expect(await token()).toBe("access-1");

    nowMs += 1000;
    expect(await token()).toBe("access-2");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("sends alerts and maps UNREGISTERED and failures safely", async () => {
    const sendResponses = [
      jsonResponse(200, { name: "projects/qop-test/messages/1" }),
      jsonResponse(404, {
        error: {
          details: [
            {
              "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
              errorCode: "UNREGISTERED",
            },
          ],
          status: "NOT_FOUND",
        },
      }),
      jsonResponse(503, {
        error: { message: "fcm-token-secret", status: "UNAVAILABLE" },
      }),
    ];

    const sent: { body: unknown; url: string }[] = [];

    const fetchMock = vi.fn<typeof fetch>((url, init) => {
      if (String(url) === fcmConfig.tokenUri) {
        return Promise.resolve(
          jsonResponse(200, { access_token: "access", expires_in: 3600 })
        );
      }

      sent.push({ body: JSON.parse(String(init?.body)), url: String(url) });

      return Promise.resolve(sendResponses.shift() ?? jsonResponse(500, {}));
    });

    const fcm = makeFcm(fcmConfig, { fetch: fetchMock });

    expect(await fcm.send("fcm-token-secret")).toBe("sent");
    expect(await fcm.send("fcm-token-secret")).toBe("unregistered");

    await expect(fcm.send("fcm-token-secret")).rejects.toEqual(
      new PushProviderError({ diagnostic: "HTTP 503 UNAVAILABLE" })
    );
    expect(sent[0]).toEqual({
      body: fcmAlertMessage("fcm-token-secret"),
      url: "https://fcm.googleapis.com/v1/projects/qop-test/messages:send",
    });
  });

  it("validates service account files", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "qop-push-"));
    cleanups.push(() => rm(dir, { force: true, recursive: true }));
    const file = path.join(dir, "sa.json");

    await expect(loadFcmConfig({})).resolves.toBeUndefined();
    await expect(loadFcmConfig({ QOP_FCM_PROJECT_ID: "x" })).rejects.toThrow(
      "QOP_FCM_SERVICE_ACCOUNT_FILE"
    );

    await writeFile(
      file,
      JSON.stringify({ client_email: "a@b", project_id: "p" })
    );
    await expect(
      loadFcmConfig({ QOP_FCM_SERVICE_ACCOUNT_FILE: file })
    ).rejects.toThrow("service account");

    await writeFile(
      file,
      JSON.stringify({
        client_email: "a@b",
        private_key: rsaKeys.privateKey.export({
          format: "pem",
          type: "pkcs8",
        }),
        project_id: "p",
        type: "service_account",
      })
    );

    const loaded = await loadFcmConfig({
      QOP_FCM_PROJECT_ID: "override",
      QOP_FCM_SERVICE_ACCOUNT_FILE: file,
    });

    expect(loaded).toMatchObject({
      projectId: "override",
      tokenUri: "https://oauth2.googleapis.com/token",
    });
    expect(loaded?.key satisfies KeyObject | undefined).toBeDefined();
    await expect(
      loadFcmConfig({
        QOP_FCM_SERVICE_ACCOUNT_FILE: file,
        QOP_FCM_SERVICE_ACCOUNT_JSON: "{}",
      })
    ).rejects.toThrow(
      "Set only one of QOP_FCM_SERVICE_ACCOUNT_JSON or QOP_FCM_SERVICE_ACCOUNT_FILE"
    );

    await writeFile(file, "");
    await expect(
      loadFcmConfig({ QOP_FCM_SERVICE_ACCOUNT_FILE: file })
    ).rejects.toThrow("service account");
  });

  it("reads inline service accounts as raw or base64 JSON", async () => {
    const json = JSON.stringify({
      client_email: "a@b",
      private_key: rsaKeys.privateKey.export({ format: "pem", type: "pkcs8" }),
      project_id: "p",
    });

    const loaded = await Promise.all(
      [json, Buffer.from(json).toString("base64")].map((value) =>
        loadFcmConfig({ QOP_FCM_SERVICE_ACCOUNT_JSON: value })
      )
    );

    for (const config of loaded) {
      expect(config).toMatchObject({ clientEmail: "a@b", projectId: "p" });
    }

    await expect(
      loadFcmConfig({ QOP_FCM_SERVICE_ACCOUNT_JSON: "!" })
    ).rejects.toThrow("not valid base64");
  });
});
