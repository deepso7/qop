import { defineConfig } from "oxlint";
import antiSlop from "ultracite/oxlint/anti-slop";
import core from "ultracite/oxlint/core";
import react from "ultracite/oxlint/react";
import tanstack from "ultracite/oxlint/tanstack";

export default defineConfig({
  extends: [core, react, tanstack, antiSlop],
  ignorePatterns: [
    ...(core.ignorePatterns ?? []),
    ".claude/**",
    "contracts/lib/**",
    "mobile/scripts/**",
    "mobile/src/uniwind-types.d.ts",
    "tools/oxlint/anti-slop/**",
  ],
  jsPlugins: [
    // Tailwind design-system rules (https://github.com/shadcn-ui/lint).
    "@shadcn/lint",
    {
      name: "anti-slop-effect",
      specifier: "./tools/oxlint/anti-slop/effect/index.ts",
    },
    {
      name: "qop",
      specifier: "./tools/oxlint/qop/index.ts",
    },
  ],
  overrides: [
    {
      // React Native has no `htmlFor`, so this web rule can't be met. Name
      // inputs with `accessibilityLabel` (`aria-labelledby` is Android-only).
      files: ["mobile/**"],
      rules: {
        "jsx-a11y/label-has-associated-control": "off",
        "no-restricted-imports": [
          "error",
          {
            paths: [
              {
                importNames: [
                  "AsyncStorage",
                  "Dimensions",
                  "FlatList",
                  "Image",
                  "Picker",
                  "SafeAreaView",
                  "SectionList",
                  "TouchableHighlight",
                  "TouchableOpacity",
                  "TouchableWithoutFeedback",
                  "WebView",
                ],
                message:
                  "Use Pressable, @/components/ui/image (expo-image), FlashList, react-native-safe-area-context, or useWindowDimensions instead.",
                name: "react-native",
              },
              {
                importNames: ["cssInterop", "remapProps"],
                message:
                  "Use Uniwind's `withUniwind` instead of NativeWind's cssInterop/remapProps.",
                name: "uniwind",
              },
              {
                message: "Use native `fetch` instead of axios.",
                name: "axios",
              },
              {
                message:
                  "`expo-permissions` is removed; use each module's own permission hook.",
                name: "expo-permissions",
              },
              {
                message:
                  "Use expo-sqlite or expo-secure-store instead of AsyncStorage.",
                name: "@react-native-async-storage/async-storage",
              },
              {
                message: "QOP uses Uniwind, not NativeWind.",
                name: "nativewind",
              },
              {
                message: "QOP uses Uniwind, not react-native-css-interop.",
                name: "react-native-css-interop",
              },
            ],
            patterns: [
              {
                group: ["**/.repos/**"],
                message: "Do not import from vendored .repos/ directories.",
              },
            ],
          },
        ],
        "qop/no-intl-in-function": "error",
        "qop/no-rn-falsy-and": "error",
        "qop/no-rn-raw-text": "error",
        "qop/no-scroll-state-update": "error",
        "qop/no-unhandled-haptics": "error",
        "qop/no-untransacted-migration": "error",
        "qop/no-with-uniwind-builtin": "error",
        "qop/require-accessibility-action-name": "error",
        "react/forbid-elements": [
          "error",
          {
            forbid: [
              { element: "div", message: "Use React Native <View> instead." },
              { element: "span", message: "Use React Native <Text> instead." },
              {
                element: "img",
                message: "Use @/components/ui/image instead.",
              },
              { element: "p", message: "Use React Native <Text> instead." },
            ],
          },
        ],
      },
    },
    {
      // Web-only mobile files legitimately render HTML elements.
      files: ["mobile/**/*.web.tsx"],
      rules: {
        "qop/no-rn-raw-text": "off",
        "react/forbid-elements": "off",
      },
    },
    {
      // Pure identity primitives: no RN/Expo, HTTP servers, DB drivers, or Node fs.
      files: ["packages/identity/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: [
                  "react-native*",
                  "expo*",
                  "@expo/*",
                  "uniwind",
                  "node:fs*",
                  "node:http*",
                  "drizzle-orm*",
                  "pg",
                  "postgres",
                  "**/.repos/**",
                ],
                message:
                  "@qop/identity must stay runtime-neutral (no RN/Expo/HTTP/DB/fs imports).",
              },
            ],
          },
        ],
      },
    },
    {
      // Pure protocol logic: no RN/Expo or Node built-in modules.
      files: ["packages/protocol/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: [
                  "react-native*",
                  "expo*",
                  "@expo/*",
                  "uniwind",
                  "node:*",
                  "**/.repos/**",
                ],
                message:
                  "@qop/protocol must stay runtime-neutral (no RN/Expo or Node built-ins).",
              },
            ],
          },
        ],
      },
    },
    {
      // Non-mobile packages must never import React Native / Expo UI packages.
      files: ["api/**", "cli/**", "mailbox/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: [
                  "react-native*",
                  "expo*",
                  "@expo/*",
                  "uniwind",
                  "**/.repos/**",
                ],
                message:
                  "React Native / Expo dependencies belong in mobile/ only.",
              },
            ],
          },
        ],
      },
    },
    {
      // The design system itself: primitives style their own internals
      // (the rule's documented setup).
      files: ["mobile/src/components/ui/**"],
      rules: { "shadcn/no-restyle": "off" },
    },
    {
      // Standalone Three.js experiments: Three classes are not Effect services,
      // and voxel code leans on counters and bit math.
      files: ["experiments/**"],
      rules: {
        "anti-slop-effect/no-service-constructor-imports": "off",
        "no-bitwise": "off",
        "no-plusplus": "off",
      },
    },
  ],
  rules: {
    "anti-slop-effect/no-service-constructor-imports": "error",
    "no-restricted-imports": [
      "error",
      {
        patterns: [
          {
            group: ["**/.repos/**"],
            message: "Do not import from vendored .repos/ directories.",
          },
        ],
      },
    ],
    // Tailwind design-system rules, enforced everywhere.
    "shadcn/no-arbitrary-values": "error",
    // Reanimated computes these on the UI thread; name them `animatedStyle`.
    "shadcn/no-inline-styles": [
      "error",
      { allowDynamicIdentifiers: ["animatedStyle"] },
    ],
    "shadcn/no-raw-colors": "error",
    // Layout is the caller's; appearance comes from a component's variants.
    "shadcn/no-restyle": ["error", { allow: ["layout"] }],
    "shadcn/no-unknown-classes": "error",
    "shadcn/require-static-classes": "error",
    "func-names": "off",
    "max-classes-per-file": "off",
    "promise/prefer-await-to-callbacks": "off",
  },
});
