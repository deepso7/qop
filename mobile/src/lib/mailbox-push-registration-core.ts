// Pure scheduling for mailbox push registration (no React Native imports, so
// Vitest covers it directly). Native wiring lives in mailbox-push-registration.ts.

/** Re-register daily so mailboxes never hold a stale token for long. */
export const REFRESH_MS = 24 * 60 * 60 * 1000;
export const INITIAL_RETRY_MS = 5000;
export const MAX_RETRY_MS = 5 * 60 * 1000;

export type PushRegistrationOutcome =
  | "permission-denied"
  | "registered"
  | "retry";

interface MailboxPushRegistrationOptions {
  /** Whether registering is currently allowed (e.g. the app is foregrounded). */
  readonly isActive: () => boolean;
  /** One registration attempt; re-check `canRegister` after each await. */
  readonly register: (
    canRegister: () => boolean
  ) => Promise<PushRegistrationOutcome>;
}

/**
 * Serializes registration attempts with exponential retry backoff and a daily
 * refresh. Call `refresh()` on foreground changes, `reset()` when the push
 * token rotates, and `stop()` on teardown.
 */
export const createMailboxPushRegistration = ({
  isActive,
  register,
}: MailboxPushRegistrationOptions) => {
  let nextRefresh = 0;
  let retryMs = INITIAL_RETRY_MS;
  let running = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tokenVersion = 0;

  const canRegister = () => !stopped && isActive();

  const clearTimer = () => {
    clearTimeout(timer);
    timer = undefined;
  };

  const settle = (outcome: PushRegistrationOutcome) => {
    if (outcome === "registered") {
      nextRefresh = Date.now() + REFRESH_MS;
      retryMs = INITIAL_RETRY_MS;
      refresh();
    } else if (outcome === "retry") {
      nextRefresh = Date.now() + retryMs;
      retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
      refresh();
    } else {
      // No timer: denied permission only changes in Settings, so wait for the
      // next foreground refresh() instead of spinning.
      nextRefresh = 0;
      retryMs = INITIAL_RETRY_MS;
    }
  };

  const run = async () => {
    running = true;
    const version = tokenVersion;
    const outcome = await register(canRegister).catch(() => "retry" as const);
    running = false;

    if (version === tokenVersion) {
      settle(outcome);
    } else {
      // The token rotated mid-flight: register the new one right away.
      refresh();
    }
  };

  const refresh = () => {
    clearTimer();

    if (running || !canRegister()) {
      return;
    }

    const waitMs = nextRefresh - Date.now();

    if (waitMs > 0) {
      timer = setTimeout(refresh, waitMs);

      return;
    }

    void run();
  };

  return {
    refresh,
    reset: () => {
      tokenVersion += 1;
      nextRefresh = 0;
      retryMs = INITIAL_RETRY_MS;
      refresh();
    },
    stop: () => {
      stopped = true;
      clearTimer();
    },
  };
};
