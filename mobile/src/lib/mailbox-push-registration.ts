import { MAILBOX_PUSH_CHANNEL_ID, parseMailboxAddrs } from "@qop/protocol";
import * as Notifications from "expo-notifications";
import { AppState, Platform } from "react-native";

import { createMailboxPushRegistration } from "./mailbox-push-registration-core";
import { useP2pStore } from "./p2p-store";

/** Push alerts need both the opt-in flag and at least one configured mailbox. */
export const mailboxPushEnabled =
  process.env.EXPO_PUBLIC_QOP_MAILBOX_PUSH === "1" &&
  Boolean(process.env.EXPO_PUBLIC_QOP_MAILBOX_ADDRS);

if (mailboxPushEnabled) {
  // Foreground messages already arrive live, so suppress in-app alerts.
  Notifications.setNotificationHandler({
    handleNotification: () =>
      Promise.resolve({
        shouldPlaySound: false,
        shouldSetBadge: false,
        shouldShowBanner: false,
        shouldShowList: false,
      }),
  });
}

const dismissDelivered = () => {
  void Notifications.dismissAllNotificationsAsync().catch(() => {
    // Best effort: stale alerts are harmless.
  });
};

/**
 * Register this device's native push token with every configured mailbox while
 * foregrounded, re-registering daily and on token rotation. Call once P2P is
 * running; returns a cleanup function, or undefined when push is unavailable.
 */
export const startMailboxPushRegistration = () => {
  if (
    !mailboxPushEnabled ||
    (Platform.OS !== "ios" && Platform.OS !== "android")
  ) {
    return;
  }

  const mailboxes = parseMailboxAddrs(
    process.env.EXPO_PUBLIC_QOP_MAILBOX_ADDRS
  );

  if (mailboxes.length === 0) {
    return;
  }

  // Consumed once so daily refreshes always fetch a fresh token.
  let pendingRotatedToken: Notifications.DevicePushToken | undefined;
  let observedToken: string | undefined;
  let fetchingToken = false;

  const registration = createMailboxPushRegistration({
    isActive: () => AppState.currentState === "active",
    register: async (canRegister) => {
      if (Platform.OS === "android") {
        await Notifications.setNotificationChannelAsync(
          MAILBOX_PUSH_CHANNEL_ID,
          { importance: Notifications.AndroidImportance.HIGH, name: "Messages" }
        );
      }

      let permission = await Notifications.getPermissionsAsync();

      const shouldPrompt =
        Platform.OS === "android"
          ? !permission.granted && permission.canAskAgain
          : permission.status === "undetermined";

      if (shouldPrompt && canRegister()) {
        permission = await Notifications.requestPermissionsAsync();
      }

      if (!canRegister()) {
        return "retry";
      }

      if (
        !permission.granted &&
        permission.ios?.status !==
          Notifications.IosAuthorizationStatus.PROVISIONAL
      ) {
        return "permission-denied";
      }

      let token: Notifications.DevicePushToken;

      if (pendingRotatedToken) {
        token = pendingRotatedToken;
        pendingRotatedToken = undefined;
      } else {
        fetchingToken = true;

        try {
          const fetched = await Notifications.getDevicePushTokenAsync();
          // If the listener delivered a newer token while fetching, prefer it.
          token = pendingRotatedToken ?? fetched;
          pendingRotatedToken = undefined;
        } finally {
          fetchingToken = false;
        }
      }

      // Narrowing on `type` types `data` as the native token string.
      if (
        !canRegister() ||
        (token.type !== "ios" && token.type !== "android") ||
        token.data.length === 0
      ) {
        return "retry";
      }

      observedToken = token.data;

      const registered = await useP2pStore.getState().registerMailboxPush({
        platform: token.type === "ios" ? "apns" : "fcm",
        token: token.data,
      });

      if (registered.length !== mailboxes.length) {
        return "retry";
      }

      return "registered";
    },
  });

  const appStateSubscription = AppState.addEventListener("change", (state) => {
    if (state === "active") {
      dismissDelivered();
    }

    registration.refresh();
  });

  const tokenSubscription = Notifications.addPushTokenListener((token) => {
    if (token.data === observedToken) {
      return;
    }

    observedToken = token.data;
    pendingRotatedToken = token;

    // Expo emits a token event during getDevicePushTokenAsync(); the in-flight
    // call picks up pendingRotatedToken right after the getter resolves.
    if (!fetchingToken) {
      registration.reset();
    }
  });

  if (AppState.currentState === "active") {
    dismissDelivered();
  }

  registration.refresh();

  return () => {
    registration.stop();
    appStateSubscription.remove();
    tokenSubscription.remove();
  };
};
