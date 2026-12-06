import { createPrivateKey, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import http2 from "node:http2";
import type {
  ClientHttp2Session,
  IncomingHttpHeaders,
  IncomingHttpStatusHeader,
} from "node:http2";

import { MAILBOX_PUSH_CHANNEL_ID } from "@qop/protocol";
import { Data, Option, Schema } from "effect";

/**
 * Content-free visible push alerts ("New message") for devices that registered
 * a push target with the mailbox. Alerts carry no sender, message, or envelope
 * data; the app fetches the encrypted envelopes itself when opened.
 *
 * Uses only Node built-ins: APNs over HTTP/2 with an ES256 provider JWT, and
 * FCM HTTP v1 with an OAuth2 token minted from a service account (RS256).
 */

export const PUSH_TTL_SECONDS = 86_400;
export const PUSH_COLLAPSE_ID = "qop-mailbox";
export const PUSH_TIMEOUT_MS = 5000;

const APNS_JWT_TTL_MS = 45 * 60 * 1000;
const APNS_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const APNS_MAX_BODY_BYTES = 4096;
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const FCM_DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token";
const FCM_TOKEN_LIFETIME_SECONDS = 3600;
const FCM_TOKEN_REFRESH_MARGIN_MS = 60_000;

export const apnsAlertPayload = {
  aps: { alert: { body: "New message", title: "qop" }, sound: "default" },
} as const;

export const fcmAlertMessage = (token: string) => ({
  message: {
    android: {
      collapse_key: PUSH_COLLAPSE_ID,
      notification: {
        channel_id: MAILBOX_PUSH_CHANNEL_ID,
        tag: PUSH_COLLAPSE_ID,
      },
      priority: "HIGH",
      ttl: `${PUSH_TTL_SECONDS}s`,
    },
    notification: {
      body: "New message",
      title: "qop",
    },
    token,
  },
});

export type PushResult = "sent" | "unregistered";

/** Sends one alert to `token`; rejects with `PushProviderError` on provider failure. */
export type PushSend = (token: string) => Promise<PushResult>;

/** Provider failure whose `diagnostic` is safe to log (never tokens, JWTs, or keys). */
export class PushProviderError extends Data.TaggedError("PushProviderError")<{
  readonly diagnostic: string;
}> {}

// Provider reasons/codes are short enumerated identifiers. Anything else,
// including hex that could be an echoed device token, collapses to "unknown".
const safeIdentifier = (value: string | undefined) =>
  value !== undefined &&
  /^[A-Za-z_]{1,31}$/u.test(value) &&
  !/^[a-f0-9]+$/iu.test(value)
    ? value
    : "unknown";

const httpError = (status: number, code: string | undefined) =>
  new PushProviderError({
    diagnostic: `HTTP ${Math.trunc(status)} ${safeIdentifier(code)}`,
  });

/** Run a provider call, mapping transport failures to safe `PushProviderError`s. */
const guarded = async <A>(run: () => Promise<A>): Promise<A> => {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PushProviderError) {
      throw error;
    }

    const timedOut =
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError");

    throw new PushProviderError({
      diagnostic: timedOut ? "timeout" : "network",
    });
  }
};

type JwtSegment = Readonly<Record<string, number | string>>;

const base64UrlJson = (value: JwtSegment) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");

const signJwt = (
  header: JwtSegment,
  claims: JwtSegment,
  sigOptions: { readonly dsaEncoding?: "ieee-p1363"; readonly key: KeyObject }
) => {
  const unsigned = `${base64UrlJson(header)}.${base64UrlJson(claims)}`;
  const signature = sign("sha256", Buffer.from(unsigned), sigOptions);

  return `${unsigned}.${signature.toString("base64url")}`;
};

const envValue = (env: NodeJS.ProcessEnv, name: string) =>
  env[name]?.trim() || undefined;

const BASE64 =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

/**
 * Read a secret from an inline env var or a `*_FILE` path, never both. Inline
 * values starting with `rawPrefix` are used as-is; anything else must be base64.
 */
const loadSecret = async (
  env: NodeJS.ProcessEnv,
  inline: string,
  file: string,
  rawPrefix: string
) => {
  const value = envValue(env, inline);
  const filePath = envValue(env, file);

  if (value && filePath) {
    throw new Error(`Set only one of ${inline} or ${file}`);
  }

  if (filePath) {
    return await readFile(filePath, "utf-8");
  }

  if (!value) {
    return;
  }

  if (value.startsWith(rawPrefix)) {
    return value;
  }

  const compact = value.replaceAll(/\s/gu, "");

  if (compact === "" || !BASE64.test(compact)) {
    throw new Error(`${inline} is not valid base64 or raw ${rawPrefix} data`);
  }

  return Buffer.from(compact, "base64").toString("utf-8");
};

const decodeReason = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ reason: Schema.optional(Schema.String) })
  )
);

// Reads at most APNS_MAX_BODY_BYTES of an error response body.
const readBody = async (stream: AsyncIterable<Buffer>) => {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of stream) {
    chunks.push(chunk);
    size += chunk.byteLength;

    if (size >= APNS_MAX_BODY_BYTES) {
      break;
    }
  }

  return Buffer.concat(chunks)
    .subarray(0, APNS_MAX_BODY_BYTES)
    .toString("utf-8");
};

export interface ApnsConfig {
  readonly environment: "development" | "production";
  readonly key: KeyObject;
  readonly keyId: string;
  readonly teamId: string;
  readonly topic: string;
}

export interface ApnsDeps {
  readonly now?: (() => number) | undefined;
  /** Test-only override of the APNs origin. */
  readonly origin?: string | undefined;
}

/** APNs alert sender over a reused HTTP/2 session; call `close()` on shutdown. */
export const makeApns = (config: ApnsConfig, deps: ApnsDeps = {}) => {
  const now = deps.now ?? Date.now;

  const origin =
    deps.origin ??
    (config.environment === "production"
      ? "https://api.push.apple.com"
      : "https://api.sandbox.push.apple.com");

  let jwt: { readonly issuedAt: number; readonly value: string } | undefined;
  let session: ClientHttp2Session | undefined;
  let closed = false;

  const authorization = () => {
    const nowMs = now();

    if (!jwt || nowMs - jwt.issuedAt >= APNS_JWT_TTL_MS) {
      jwt = {
        issuedAt: nowMs,
        value: signJwt(
          { alg: "ES256", kid: config.keyId },
          { iat: Math.floor(nowMs / 1000), iss: config.teamId },
          { dsaEncoding: "ieee-p1363", key: config.key }
        ),
      };
    }

    return `bearer ${jwt.value}`;
  };

  const connect = () => {
    if (session && !session.closed && !session.destroyed) {
      return session;
    }

    const next = http2.connect(origin);

    const forget = () => {
      if (session === next) {
        session = undefined;
      }
    };

    // Errors also fail in-flight streams, which reject their own sends.
    next.on("error", forget);
    next.on("close", forget);
    next.on("goaway", () => {
      forget();
      next.close();
    });
    next.setTimeout(APNS_IDLE_TIMEOUT_MS, () => {
      forget();
      next.close();
    });
    session = next;

    return next;
  };

  const post = async (token: string) => {
    if (closed) {
      throw new PushProviderError({ diagnostic: "closed" });
    }

    const nowMs = now();

    const request = connect().request(
      {
        ":method": "POST",
        ":path": `/3/device/${token.toLowerCase()}`,
        "apns-collapse-id": PUSH_COLLAPSE_ID,
        "apns-expiration": String(Math.floor(nowMs / 1000) + PUSH_TTL_SECONDS),
        "apns-priority": "10",
        "apns-push-type": "alert",
        "apns-topic": config.topic,
        authorization: authorization(),
        "content-type": "application/json",
      },
      { signal: AbortSignal.timeout(PUSH_TIMEOUT_MS) }
    );

    request.end(JSON.stringify(apnsAlertPayload));

    const [headers]: (IncomingHttpHeaders & IncomingHttpStatusHeader)[] =
      await once(request, "response");

    const status = Number(headers?.[":status"]);

    if (status === 200) {
      request.on("error", () => {
        // Response status already accepted; ignore late stream resets while draining.
      });
      request.resume();

      return { status };
    }

    // SAFETY: http2 client streams yield Buffer chunks (no encoding is set).
    return { body: await readBody(request as AsyncIterable<Buffer>), status };
  };

  const send: PushSend = (token) =>
    guarded(async () => {
      const { body, status } = await post(token);

      if (status === 200) {
        return "sent";
      }

      const reason = Option.getOrUndefined(decodeReason(body))?.reason;

      if (
        status === 410 ||
        (status === 400 &&
          (reason === "BadDeviceToken" || reason === "Unregistered"))
      ) {
        return "unregistered";
      }

      throw httpError(status, reason);
    });

  const close = () => {
    closed = true;
    const current = session;
    session = undefined;

    if (current && !current.destroyed) {
      current.close();
      // Don't let a stuck graceful close hold the process open.
      current.destroy();
    }
  };

  return { close, send };
};

const ServiceAccount = Schema.Struct({
  client_email: Schema.NonEmptyString,
  private_key: Schema.NonEmptyString,
  project_id: Schema.NonEmptyString,
  token_uri: Schema.optional(Schema.NonEmptyString),
});

export interface FcmConfig {
  readonly clientEmail: string;
  readonly key: KeyObject;
  readonly projectId: string;
  readonly tokenUri: string;
}

export interface FcmDeps {
  readonly fetch?: typeof fetch | undefined;
  readonly now?: (() => number) | undefined;
}

const OAuthToken = Schema.Struct({
  access_token: Schema.NonEmptyString,
  expires_in: Schema.Number.check(Schema.isGreaterThan(0)),
});

const decodeOAuthToken = Schema.decodeUnknownOption(OAuthToken);

/** Mint and cache FCM OAuth2 access tokens, coalescing concurrent refreshes. */
export const makeFcmAccessToken = (config: FcmConfig, deps: FcmDeps = {}) => {
  const fetchFn = deps.fetch ?? fetch;
  const now = deps.now ?? Date.now;

  let cached:
    | { readonly expiresAt: number; readonly token: string }
    | undefined;

  let inflight: Promise<string> | undefined;

  const mint = () =>
    guarded(async () => {
      const iat = Math.floor(now() / 1000);

      const assertion = signJwt(
        { alg: "RS256", typ: "JWT" },
        {
          aud: config.tokenUri,
          exp: iat + FCM_TOKEN_LIFETIME_SECONDS,
          iat,
          iss: config.clientEmail,
          scope: FCM_SCOPE,
        },
        { key: config.key }
      );

      const response = await fetchFn(config.tokenUri, {
        body: new URLSearchParams({
          assertion,
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        }),
        method: "POST",
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
      });

      const json: unknown = await response.json().catch(() => null);
      const token = decodeOAuthToken(json);

      if (!response.ok || token._tag === "None") {
        throw new PushProviderError({
          diagnostic: `oauth HTTP ${Math.trunc(response.status)}`,
        });
      }

      cached = {
        expiresAt:
          now() + token.value.expires_in * 1000 - FCM_TOKEN_REFRESH_MARGIN_MS,
        token: token.value.access_token,
      };

      return cached.token;
    });

  return (): Promise<string> => {
    if (cached && now() < cached.expiresAt) {
      return Promise.resolve(cached.token);
    }

    inflight ??= mint().finally(() => {
      inflight = undefined;
    });

    return inflight;
  };
};

const FcmErrorBody = Schema.Struct({
  error: Schema.Struct({
    details: Schema.optional(
      Schema.Array(
        Schema.Struct({
          "@type": Schema.optional(Schema.String),
          errorCode: Schema.optional(Schema.String),
        })
      )
    ),
    status: Schema.optional(Schema.String),
  }),
});

const decodeFcmError = Schema.decodeUnknownOption(FcmErrorBody);

const FCM_ERROR_TYPE = "type.googleapis.com/google.firebase.fcm.v1.FcmError";

/** FCM HTTP v1 alert sender. */
export const makeFcm = (config: FcmConfig, deps: FcmDeps = {}) => {
  const fetchFn = deps.fetch ?? fetch;
  const accessToken = makeFcmAccessToken(config, deps);
  const url = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}/messages:send`;

  const send: PushSend = (token) =>
    guarded(async () => {
      const response = await fetchFn(url, {
        body: JSON.stringify(fcmAlertMessage(token)),
        headers: {
          authorization: `Bearer ${await accessToken()}`,
          "content-type": "application/json",
        },
        method: "POST",
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
      });

      if (response.status === 200) {
        await response.body?.cancel();

        return "sent";
      }

      const json: unknown = await response.json().catch(() => null);
      const error = Option.getOrUndefined(decodeFcmError(json))?.error;

      const errorCode = error?.details?.find(
        (detail) => detail["@type"] === FCM_ERROR_TYPE
      )?.errorCode;

      if (response.status === 404 && errorCode === "UNREGISTERED") {
        return "unregistered";
      }

      throw httpError(response.status, errorCode ?? error?.status);
    });

  return { send };
};

/** Read optional APNs config; throws if partially configured or invalid. */
export const loadApnsConfig = async (
  env: NodeJS.ProcessEnv
): Promise<ApnsConfig | undefined> => {
  const keyPem = await loadSecret(
    env,
    "QOP_APNS_KEY",
    "QOP_APNS_KEY_FILE",
    "-----BEGIN"
  );

  const keyId = envValue(env, "QOP_APNS_KEY_ID");
  const teamId = envValue(env, "QOP_APNS_TEAM_ID");
  const topic = envValue(env, "QOP_APNS_TOPIC");
  const environment = envValue(env, "QOP_APNS_ENVIRONMENT") ?? "production";
  const values = [keyPem, keyId, teamId, topic];

  if (values.every((value) => value === undefined)) {
    if (envValue(env, "QOP_APNS_ENVIRONMENT") !== undefined) {
      throw new Error("QOP_APNS_ENVIRONMENT is set without APNs credentials");
    }

    return undefined;
  }

  if (!keyPem || !keyId || !teamId || !topic) {
    throw new Error(
      "APNs push requires QOP_APNS_KEY (or QOP_APNS_KEY_FILE), QOP_APNS_KEY_ID, QOP_APNS_TEAM_ID, and QOP_APNS_TOPIC"
    );
  }

  if (environment !== "production" && environment !== "development") {
    throw new Error(
      'QOP_APNS_ENVIRONMENT must be "production" or "development"'
    );
  }

  if (!/^[A-Z0-9]{10}$/u.test(keyId) || !/^[A-Z0-9]{10}$/u.test(teamId)) {
    throw new Error(
      "QOP_APNS_KEY_ID and QOP_APNS_TEAM_ID must be 10-character Apple IDs"
    );
  }

  if (!/^[\w.-]+$/u.test(topic)) {
    throw new Error("QOP_APNS_TOPIC must be an app bundle ID");
  }

  // Single-line env vars often carry PEM newlines as literal `\n` escapes.
  const key = createPrivateKey(keyPem.replaceAll("\\n", "\n"));

  if (
    key.asymmetricKeyType !== "ec" ||
    key.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  ) {
    throw new Error("QOP_APNS_KEY must be a P-256 (.p8) private key");
  }

  return { environment, key, keyId, teamId, topic };
};

/** Read optional FCM service-account config; throws if partially configured or invalid. */
export const loadFcmConfig = async (
  env: NodeJS.ProcessEnv
): Promise<FcmConfig | undefined> => {
  const json = await loadSecret(
    env,
    "QOP_FCM_SERVICE_ACCOUNT_JSON",
    "QOP_FCM_SERVICE_ACCOUNT_FILE",
    "{"
  );

  const projectOverride = envValue(env, "QOP_FCM_PROJECT_ID");

  if (json === undefined) {
    if (projectOverride !== undefined) {
      throw new Error(
        "QOP_FCM_PROJECT_ID is set without QOP_FCM_SERVICE_ACCOUNT_JSON or QOP_FCM_SERVICE_ACCOUNT_FILE"
      );
    }

    return undefined;
  }

  const account = Schema.decodeUnknownOption(
    Schema.fromJsonString(ServiceAccount)
  )(json);

  if (account._tag === "None") {
    throw new Error(
      "FCM service account must be JSON with client_email, private_key, and project_id"
    );
  }

  const tokenUri = account.value.token_uri ?? FCM_DEFAULT_TOKEN_URI;

  if (new URL(tokenUri).protocol !== "https:") {
    throw new Error("FCM service account token_uri must use https");
  }

  return {
    clientEmail: account.value.client_email,
    key: createPrivateKey(account.value.private_key),
    projectId: projectOverride ?? account.value.project_id,
    tokenUri,
  };
};

/** Build the configured push providers from env; providers left unset are disabled. */
export const createPushWake = async (env: NodeJS.ProcessEnv) => {
  const [apnsConfig, fcmConfig] = await Promise.all([
    loadApnsConfig(env),
    loadFcmConfig(env),
  ]);

  const apns = apnsConfig && makeApns(apnsConfig);
  const fcm = fcmConfig && makeFcm(fcmConfig);

  return {
    apns: apns?.send,
    close: () => apns?.close(),
    fcm: fcm?.send,
  };
};
