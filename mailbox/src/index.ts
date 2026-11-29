export { loadOrCreateKey } from "./main.ts";

export {
  apnsAlertPayload,
  createPushWake,
  fcmAlertMessage,
  makeApns,
  makeFcm,
  makeFcmAccessToken,
  PushProviderError,
} from "./push.ts";

export type { PushResult, PushSend } from "./push.ts";

export {
  createDeviceAuthorizer,
  createMailboxHandler,
  createPeerRateLimiter,
  startMailboxServer,
} from "./server.ts";

export type {
  DeviceAuthorizer,
  DeviceAuthResult,
  MailboxHandlerDeps,
  MailboxRegistry,
  MailboxServerConfig,
  MailboxWakeProviders,
  RunningMailboxServer,
} from "./server.ts";

export {
  DEFAULT_MAILBOX_TTL_MS,
  DEFAULT_MAX_BYTES_PER_RECIPIENT,
  DEFAULT_MAX_ENVELOPES_PER_RECIPIENT,
  DEFAULT_MAX_ENVELOPES_PER_SENDER,
  defaultMailboxLimits,
  MailboxStoreError,
  openMailboxStore,
} from "./store.ts";

export type {
  DepositedItem,
  DepositRecord,
  DepositResult,
  MailboxLimits,
  MailboxStore,
} from "./store.ts";
