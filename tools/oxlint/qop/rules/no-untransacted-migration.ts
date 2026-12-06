import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const USER_VERSION_RE = /PRAGMA\s+user_version\s*=\s*(?<ver>\d+)/iu;

const DDL_RE = /\b(?:ALTER|CREATE|DROP)\s+TABLE\b/iu;

const HAS_BEGIN_RE = /\bBEGIN\b/iu;

const HAS_COMMIT_RE = /\bCOMMIT\b/iu;

const extractStaticSql = (node: ESTree.Node | undefined): string | null => {
  if (!node) {
    return null;
  }

  if (node.type === "Literal") {
    return node.raw?.startsWith('"') || node.raw?.startsWith("'")
      ? String(node.value)
      : null;
  }

  if (node.type === "TemplateLiteral") {
    return node.quasis.map((q) => q.value.cooked ?? q.value.raw).join(" ");
  }

  return null;
};

/** Require SQLite schema migrations (`user_version >= 6`) with DDL to run inside `BEGIN ... COMMIT`. */
export const noUntransactedMigrationRule = defineRule({
  meta: {
    docs: {
      description:
        "Require SQLite schema migrations (user_version >= 6) passed to execAsync to wrap DDL and PRAGMA user_version inside BEGIN ... COMMIT.",
    },
    messages: {
      untransacted:
        "Wrap schema migration `PRAGMA user_version = {{version}}` and its DDL in `BEGIN; ... COMMIT;` with rollback so an interrupted upgrade cannot leave a half-applied schema.",
    },
    type: "problem",
  },
  create(context) {
    return {
      CallExpression(node) {
        if (
          node.callee.type !== "MemberExpression" ||
          node.callee.computed ||
          node.callee.property.type !== "Identifier" ||
          node.callee.property.name !== "execAsync"
        ) {
          return;
        }

        const [arg] = node.arguments;
        const sql = extractStaticSql(arg);

        if (!sql) {
          return;
        }

        const versionStr = USER_VERSION_RE.exec(sql)?.groups?.ver;

        if (!versionStr) {
          return;
        }

        const version = Math.trunc(Number(versionStr));

        if (version < 6 || !DDL_RE.test(sql)) {
          return;
        }

        if (HAS_BEGIN_RE.test(sql) && HAS_COMMIT_RE.test(sql)) {
          return;
        }

        context.report({
          data: { version: versionStr },
          messageId: "untransacted",
          node: arg ?? node,
        });
      },
    };
  },
});
