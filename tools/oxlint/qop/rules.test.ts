import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";

import { Effect, Schema } from "effect";

const execFileAsync = promisify(execFile);

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

const ExecStdoutErrorSchema = Schema.Struct({
  stdout: Schema.String,
});

const OxlintOutputSchema = Schema.Struct({
  diagnostics: Schema.Array(
    Schema.Struct({
      code: Schema.optional(Schema.String),
      message: Schema.String,
    })
  ),
});

const lintFixture = (relPath: string, code: string) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => {
      const absPath = path.join(REPO_ROOT, relPath);
      await mkdir(path.dirname(absPath), { recursive: true });
      await writeFile(absPath, code, "utf-8");

      return absPath;
    }),
    (absPath) =>
      Effect.promise(async () => {
        const bin = path.join(REPO_ROOT, "node_modules/.bin/oxlint");
        let stdout = "";

        try {
          const res = await execFileAsync(
            bin,
            ["--config", "oxlint.config.ts", "--format=json", absPath],
            { cwd: REPO_ROOT, encoding: "utf-8" }
          );

          ({ stdout } = res);
        } catch (error) {
          ({ stdout } = Schema.decodeUnknownSync(ExecStdoutErrorSchema)(error));
        }

        const parsed = Schema.decodeUnknownSync(OxlintOutputSchema)(
          JSON.parse(stdout)
        );

        return parsed.diagnostics.map((diag) => diag.code ?? "");
      }),
    (absPath) =>
      Effect.promise(() =>
        rm(path.dirname(absPath), { force: true, recursive: true })
      )
  );

describe("QOP mechanical oxlint rules", () => {
  it("flags React Native falsy &&, raw text, withUniwind builtin, Intl in fn, scroll setState, forbidden imports and HTML elements", async () => {
    const codes = await Effect.runPromise(
      lintFixture(
        "mobile/src/__oxlint_fixture_bad__/bad.tsx",
        `import { useState } from "react";
import { ScrollView, TouchableOpacity, View } from "react-native";
import { withUniwind } from "uniwind";

const BadView = withUniwind(View);

export const Bad = ({ count, ts }: { count: number; ts: number }) => {
  const [, setY] = useState(0);
  const fmt = new Intl.DateTimeFormat("en-US");

  return (
    <ScrollView
      onScroll={(event) => {
        setY(event.nativeEvent.contentOffset.y);
      }}
    >
      <BadView>
        <View>raw text</View>
        {count && <TouchableOpacity />}
        <div>{fmt.format(ts)}</div>
      </BadView>
    </ScrollView>
  );
};
`
      )
    );

    assert.ok(
      codes.includes("qop(no-rn-falsy-and)"),
      `got: ${codes.join(",")}`
    );
    assert.ok(codes.includes("qop(no-rn-raw-text)"), `got: ${codes.join(",")}`);
    assert.ok(
      codes.includes("qop(no-with-uniwind-builtin)"),
      `got: ${codes.join(",")}`
    );
    assert.ok(
      codes.includes("qop(no-intl-in-function)"),
      `got: ${codes.join(",")}`
    );
    assert.ok(
      codes.includes("qop(no-scroll-state-update)"),
      `got: ${codes.join(",")}`
    );
    assert.ok(
      codes.includes("eslint(no-restricted-imports)"),
      `got: ${codes.join(",")}`
    );
    assert.ok(
      codes.includes("react(forbid-elements)"),
      `got: ${codes.join(",")}`
    );
  });

  it("allows clean React Native idioms with zero false positives", async () => {
    const codes = await Effect.runPromise(
      lintFixture(
        "mobile/src/__oxlint_fixture_good__/good.tsx",
        `import { Pressable, Text, View } from "react-native";

const fmt = new Intl.DateTimeFormat("en-US");

export const Good = ({
  count,
  isPinned,
  timestamp,
}: {
  count: number;
  isPinned: boolean;
  timestamp: number;
}) => (
  <View>
    {count > 0 ? <Text>{fmt.format(timestamp)}</Text> : null}
    {isPinned && <Pressable />}
  </View>
);
`
      )
    );

    assert.deepEqual(codes, []);
  });

  it("forbids RN/Expo and Node built-in imports in @qop/protocol", async () => {
    const codes = await Effect.runPromise(
      lintFixture(
        "packages/protocol/src/__oxlint_fixture_proto__/bad.ts",
        `import fs from "node:fs";
import { View } from "react-native";

export const bad = [fs, View];
`
      )
    );

    const restrictedCount = codes.filter(
      (code) => code === "eslint(no-restricted-imports)"
    ).length;

    assert.equal(restrictedCount, 2, `got: ${codes.join(",")}`);
  });

  it("flags untransacted SQLite migrations, unguarded accessibility actions, and bare void haptics", async () => {
    const codes = await Effect.runPromise(
      lintFixture(
        "mobile/src/__oxlint_fixture_ablation__/bad.tsx",
        `import * as Haptics from "expo-haptics";
import { Pressable } from "react-native";

export const migrate = async (db: { execAsync: (sql: string) => Promise<void> }) => {
  await db.execAsync(\`
    ALTER TABLE contacts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
    PRAGMA user_version = 7;
  \`);
};

export const Row = ({ onToggle }: { onToggle: () => void }) => (
  <Pressable
    onAccessibilityAction={() => {
      void Haptics.selectionAsync();
      onToggle();
    }}
  />
);
`
      )
    );

    assert.ok(
      codes.includes("qop(no-untransacted-migration)"),
      `got: ${codes.join(",")}`
    );
    assert.ok(
      codes.includes("qop(require-accessibility-action-name)"),
      `got: ${codes.join(",")}`
    );
    assert.ok(
      codes.includes("qop(no-unhandled-haptics)"),
      `got: ${codes.join(",")}`
    );
  });

  it("allows transacted migrations, actionName-checked handlers, and caught haptics", async () => {
    const codes = await Effect.runPromise(
      lintFixture(
        "mobile/src/__oxlint_fixture_ablation_good__/good.tsx",
        `import * as Haptics from "expo-haptics";
import { Pressable } from "react-native";

export const migrate = async (db: { execAsync: (sql: string) => Promise<void> }) => {
  await db.execAsync(\`
    BEGIN;
    ALTER TABLE contacts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
    PRAGMA user_version = 7;
    COMMIT;
  \`);
};

export const Row = ({ onToggle }: { onToggle: () => void }) => (
  <Pressable
    onAccessibilityAction={(event) => {
      if (event.nativeEvent.actionName === "pin") {
        void Haptics.selectionAsync().catch(() => {
          // Best-effort haptics.
        });
        onToggle();
      }
    }}
  />
);
`
      )
    );

    assert.deepEqual(codes, []);
  });
});
