import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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

const lintFixture = (baseDir: string, fileName: string, code: string) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => {
      const fixtureDir = await mkdtemp(
        path.join(REPO_ROOT, baseDir, ".oxlint-fixture-")
      );

      const filePath = path.join(fixtureDir, fileName);
      await writeFile(filePath, code, "utf-8");

      return { filePath, fixtureDir };
    }),
    ({ filePath }) =>
      Effect.promise(async () => {
        const bin = path.join(REPO_ROOT, "node_modules/.bin/oxlint");
        let stdout = "";

        try {
          const res = await execFileAsync(
            bin,
            ["--config", "oxlint.config.ts", "--format=json", filePath],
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
    ({ fixtureDir }) =>
      Effect.promise(() => rm(fixtureDir, { force: true, recursive: true }))
  );

describe("QOP mechanical oxlint rules", () => {
  it("flags React Native falsy &&, raw text, withUniwind builtin, Intl in fn/factory, scroll setState, forbidden imports and HTML elements", async () => {
    const codes = await Effect.runPromise(
      lintFixture(
        "mobile/src",
        "bad.tsx",
        `import { useMemo, useState } from "react";
import { ScrollView, TouchableOpacity, View } from "react-native";
import { withUniwind } from "uniwind";

const BadView = withUniwind(View);

interface User {
  readonly name: string;
}

export const LocalShadowedUser = () => {
  interface User {
    readonly name: boolean;
  }

  const local: User = { name: true };

  return <View>{local.name && <TouchableOpacity />}</View>;
};

export const Bad = ({
  items,
  ts,
  user,
}: {
  items: readonly string[];
  ts: number;
  user: User;
}) => {
  const [, setY] = useState(0);
  const fmt = new Intl.DateTimeFormat("en-US");
  const makeFmt = useMemo(() => () => new Intl.DateTimeFormat("en-US"), []);

  return (
    <ScrollView
      onScroll={(event) => {
        setY(event.nativeEvent.contentOffset.y);
      }}
    >
      <BadView>
        <View>raw text</View>
        {items.length && <TouchableOpacity />}
        {user.name && <TouchableOpacity />}
        {new Set().size && <TouchableOpacity />}
        <div>{fmt.format(ts) + makeFmt().format(ts)}</div>
      </BadView>
    </ScrollView>
  );
};
`
      )
    );

    assert.equal(
      codes.filter((c) => c === "qop(no-rn-falsy-and)").length,
      3,
      `got: ${codes.join(",")}`
    );
    assert.ok(codes.includes("qop(no-rn-raw-text)"), `got: ${codes.join(",")}`);
    assert.ok(
      codes.includes("qop(no-with-uniwind-builtin)"),
      `got: ${codes.join(",")}`
    );
    assert.equal(
      codes.filter((c) => c === "qop(no-intl-in-function)").length,
      2,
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

  it("allows clean React Native idioms including plain booleans like showTitle and direct useMemo Intl", async () => {
    const codes = await Effect.runPromise(
      lintFixture(
        "mobile/src",
        "good.tsx",
        `import { useMemo } from "react";
import { Pressable, Text, View } from "react-native";

export const Good = ({
  count,
  getProps,
  showTitle,
  locale,
  timestamp,
}: {
  count: number;
  getProps: () => { readonly length: boolean };
  showTitle: boolean;
  locale: string;
  timestamp: number;
}) => {
  const fmt = useMemo(() => new Intl.DateTimeFormat(locale), [locale]);

  return (
    <View>
      {count > 0 ? <Text>{fmt.format(timestamp)}</Text> : null}
      {showTitle && <Pressable />}
      {{ length: true }.length && <Pressable />}
      {{ size: true }.size && <Pressable />}
      {getProps().length && <Pressable />}
    </View>
  );
};
`
      )
    );

    assert.deepEqual(codes, []);
  });

  it("forbids RN/Expo and Node built-in imports in @qop/protocol", async () => {
    const codes = await Effect.runPromise(
      lintFixture(
        "packages/protocol/src",
        "bad.ts",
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

  it("flags quoted-SQL migrations, computed type keys, wrong-connection exclusive txn, and bare/void haptics", async () => {
    const codes = await Effect.runPromise(
      lintFixture(
        "mobile/src",
        "bad-ablation.tsx",
        `import * as Haptics from "expo-haptics";
import { Pressable } from "react-native";

interface SqliteDb {
  readonly execAsync: (sql: string) => Promise<void>;
  readonly withExclusiveTransactionAsync: (fn: () => Promise<void>) => Promise<void>;
}

const keys = { actionName: "actionName" } as const;

export const migrate = async (db: SqliteDb) => {
  await db.execAsync(\`
    CREATE TABLE contacts (note TEXT DEFAULT '-- PRAGMA user_version = 5');
    PRAGMA user_version = 7;
  \`);

  await db.execAsync(\`
    CREATE TABLE "contact--archive" (id INTEGER);
    PRAGMA "user_version" = '8';
  \`);

  await db.withExclusiveTransactionAsync(async () => {
    await db.execAsync(\`
      ALTER TABLE contacts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
      PRAGMA user_version = 9;
    \`);
  });
};

const outerUnchecked = () => {
  // Missing actionName check.
};

export const LoopLeak = ({ handlers }: { handlers: readonly (() => void)[] }) => {
  for (const outerUnchecked of handlers) {
    outerUnchecked();
  }

  return <Pressable onAccessibilityAction={outerUnchecked} />;
};

export const Row = ({ onToggle }: { onToggle: () => void }) => {
  const handleCast = (event: { readonly [keys.actionName]?: string }) => {
    if (event) {
      Haptics.selectionAsync();
      onToggle();
    }
  };

  return (
    <>
      <Pressable
        onAccessibilityAction={handleCast}
        onPress={() => void Haptics.selectionAsync()}
      />
      <Pressable onAccessibilityAction={handleHoisted} />
    </>
  );

  function handleHoisted() {
    onToggle();
  }
};
`
      )
    );

    assert.equal(
      codes.filter((c) => c === "qop(no-untransacted-migration)").length,
      3,
      `got: ${codes.join(",")}`
    );
    assert.equal(
      codes.filter((c) => c === "qop(require-accessibility-action-name)")
        .length,
      3,
      `got: ${codes.join(",")}`
    );
    assert.equal(
      codes.filter((c) => c === "qop(no-unhandled-haptics)").length,
      2,
      `got: ${codes.join(",")}`
    );
  });

  it("allows BEGIN..COMMIT, SQL keyword strings, shadowed a11y params, quoted destructuring keys, and caught haptics", async () => {
    const codes = await Effect.runPromise(
      lintFixture(
        "mobile/src",
        "good-ablation.tsx",
        `import * as Haptics from "expo-haptics";
import { Pressable } from "react-native";

interface SqliteDb {
  readonly execAsync: (sql: string) => Promise<void>;
  readonly withExclusiveTransactionAsync: (
    fn: (txn: { readonly execAsync: (sql: string) => Promise<void> }) => Promise<void>
  ) => Promise<void>;
  readonly withTransactionAsync: (fn: () => Promise<void>) => Promise<void>;
}

export const migrate = async (db: SqliteDb) => {
  await db.execAsync("SELECT 'ALTER TABLE contacts ADD COLUMN x INT; PRAGMA user_version = 7';");

  await db.execAsync(\`
    BEGIN;
    ALTER TABLE contacts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
    PRAGMA user_version = 7;
    COMMIT;
  \`);

  await db.withExclusiveTransactionAsync(async (txn) => {
    await txn.execAsync(\`
      ALTER TABLE contacts ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
      PRAGMA user_version = 8;
    \`);
  });

  await db.withTransactionAsync(async () => {
    await db.execAsync(\`
      ALTER TABLE contacts ADD COLUMN muted INTEGER NOT NULL DEFAULT 0;
      PRAGMA user_version = 9;
    \`);
  });
};

// oxlint-disable-next-line func-style
function handleAction() {
  return "outer";
}

export const DirectShadowedRow = ({
  // oxlint-disable-next-line no-shadow
  handleAction,
}: {
  handleAction: (event: { readonly nativeEvent: { readonly actionName: string } }) => void;
}) => <Pressable onAccessibilityAction={handleAction} />;

export const outerRef = handleAction;

// oxlint-disable-next-line typescript/no-namespace
export namespace Actions {
  export const Row = ({ onToggle }: { onToggle: () => void }) => {
    const handleDestructured = ({
      nativeEvent: { "actionName": action },
    }: {
      readonly nativeEvent: { readonly actionName: string };
    }) => {
      if (action === "pin") {
        void Haptics.selectionAsync().catch(() => {
          // Best-effort haptics.
        });
        onToggle();
      }
    };

    return <Pressable onAccessibilityAction={handleDestructured} />;
  };
}
`
      )
    );

    assert.deepEqual(codes, []);
  });
});
