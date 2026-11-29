import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createMailboxPushRegistration,
  INITIAL_RETRY_MS,
  MAX_RETRY_MS,
  REFRESH_MS,
} from "@/lib/mailbox-push-registration-core";
import type { PushRegistrationOutcome } from "@/lib/mailbox-push-registration-core";

const setup = (outcomes: PushRegistrationOutcome[] = []) => {
  let active = true;

  const register = vi.fn(() =>
    Promise.resolve(outcomes.shift() ?? ("registered" as const))
  );

  const registration = createMailboxPushRegistration({
    isActive: () => active,
    register,
  });

  return {
    register,
    registration,
    setActive: (value: boolean) => {
      active = value;
    },
  };
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createMailboxPushRegistration", () => {
  it("backs off retries exponentially up to the cap, then refreshes daily", async () => {
    const { register, registration } = setup(
      Array.from({ length: 8 }, () => "retry" as const)
    );

    registration.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(register).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(INITIAL_RETRY_MS - 1);
    expect(register).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(register).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(INITIAL_RETRY_MS * 2);
    expect(register).toHaveBeenCalledTimes(3);

    // 20s, 40s, 80s, 160s, then capped at 300s.
    await vi.advanceTimersByTimeAsync(20_000 + 40_000 + 80_000 + 160_000);
    expect(register).toHaveBeenCalledTimes(7);
    await vi.advanceTimersByTimeAsync(MAX_RETRY_MS);
    expect(register).toHaveBeenCalledTimes(8);
    await vi.advanceTimersByTimeAsync(MAX_RETRY_MS);
    expect(register).toHaveBeenCalledTimes(9);

    // Ninth attempt registered: next run is a day later.
    await vi.advanceTimersByTimeAsync(REFRESH_MS - 1);
    expect(register).toHaveBeenCalledTimes(9);
    await vi.advanceTimersByTimeAsync(1);
    expect(register).toHaveBeenCalledTimes(10);
  });

  it("treats a thrown attempt as a retry", async () => {
    const { register, registration } = setup();
    register.mockRejectedValueOnce(new Error("offline"));

    registration.refresh();
    await vi.advanceTimersByTimeAsync(INITIAL_RETRY_MS);
    expect(register).toHaveBeenCalledTimes(2);
  });

  it("stop() cancels pending timers", async () => {
    const { register, registration } = setup(["retry"]);

    registration.refresh();
    await vi.advanceTimersByTimeAsync(0);
    registration.stop();
    await vi.advanceTimersByTimeAsync(MAX_RETRY_MS);
    registration.refresh();
    expect(register).toHaveBeenCalledTimes(1);
  });

  it("does not schedule while inactive and resumes on refresh()", async () => {
    const { register, registration, setActive } = setup(["retry"]);

    registration.refresh();
    await vi.advanceTimersByTimeAsync(0);
    setActive(false);
    registration.refresh();
    await vi.advanceTimersByTimeAsync(MAX_RETRY_MS);
    expect(register).toHaveBeenCalledTimes(1);

    setActive(true);
    registration.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(register).toHaveBeenCalledTimes(2);
  });

  it("waits for the next refresh() after permission is denied", async () => {
    const { register, registration } = setup(["permission-denied"]);

    registration.refresh();
    await vi.advanceTimersByTimeAsync(REFRESH_MS);
    expect(register).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);

    registration.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(register).toHaveBeenCalledTimes(2);
  });

  it("reset() re-registers immediately, even during a daily wait", async () => {
    const { register, registration } = setup();

    registration.refresh();
    await vi.advanceTimersByTimeAsync(0);
    registration.reset();
    await vi.advanceTimersByTimeAsync(0);
    expect(register).toHaveBeenCalledTimes(2);
  });

  it("reset() during an in-flight attempt re-registers once it settles", async () => {
    const { register, registration } = setup();
    const inFlight = Promise.withResolvers<PushRegistrationOutcome>();
    register.mockReturnValueOnce(inFlight.promise);

    registration.refresh();
    registration.reset();
    expect(register).toHaveBeenCalledTimes(1);

    inFlight.resolve("registered");
    await vi.advanceTimersByTimeAsync(0);
    expect(register).toHaveBeenCalledTimes(2);
  });
});
