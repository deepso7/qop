import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const SQL_LINE_COMMENT_RE = /--[^\n]*/gu;

const SQL_BLOCK_COMMENT_RE = /\/\*[\s\S]*?\*\//gu;

const USER_VERSION_RE = /\bPRAGMA\s+user_version\s*=\s*(?<ver>\d+)\b/iu;

const DDL_RE = /\b(?:ALTER|CREATE|DROP)\s+TABLE\b/iu;

const BEGIN_RE =
  /^\s*BEGIN(?:\s+(?:DEFERRED|IMMEDIATE|EXCLUSIVE))?(?:\s+TRANSACTION)?\s*$/iu;

const COMMIT_RE = /^\s*COMMIT(?:\s+TRANSACTION)?\s*$/iu;

const TXN_WRAPPER_METHODS = new Set([
  "withExclusiveTransactionAsync",
  "withTransactionAsync",
]);

const stripSqlComments = (sql: string): string =>
  sql
    .replaceAll(SQL_BLOCK_COMMENT_RE, " ")
    .replaceAll(SQL_LINE_COMMENT_RE, " ");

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

const isDdlAndVersionInsideSameTransaction = (rawSql: string): boolean => {
  const statements = stripSqlComments(rawSql)
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  let inTxn = false;
  let sawDdlInTxn = false;
  let sawVersionInTxn = false;
  let sawDdlOutside = false;
  let sawVersionOutside = false;

  for (const stmt of statements) {
    if (BEGIN_RE.test(stmt)) {
      inTxn = true;
      sawDdlInTxn = false;
      sawVersionInTxn = false;
      continue;
    }

    if (COMMIT_RE.test(stmt)) {
      if (sawDdlInTxn && sawVersionInTxn) {
        inTxn = false;
        continue;
      }

      if (sawDdlInTxn) {
        sawDdlOutside = true;
      }

      if (sawVersionInTxn) {
        sawVersionOutside = true;
      }

      inTxn = false;
      continue;
    }

    const isDdl = DDL_RE.test(stmt);
    const isVersion = USER_VERSION_RE.test(stmt);

    if (inTxn) {
      if (isDdl) {
        sawDdlInTxn = true;
      }

      if (isVersion) {
        sawVersionInTxn = true;
      }
    } else {
      if (isDdl) {
        sawDdlOutside = true;
      }

      if (isVersion) {
        sawVersionOutside = true;
      }
    }
  }

  if (inTxn && (sawDdlInTxn || sawVersionInTxn)) {
    return false;
  }

  return !sawDdlOutside && !sawVersionOutside;
};

const getTxnHandleName = (node: ESTree.CallExpression): string | null => {
  if (
    node.callee.type !== "MemberExpression" ||
    node.callee.computed ||
    node.callee.property.type !== "Identifier" ||
    !TXN_WRAPPER_METHODS.has(node.callee.property.name)
  ) {
    return null;
  }

  const [callback] = node.arguments;

  if (
    !callback ||
    (callback.type !== "ArrowFunctionExpression" &&
      callback.type !== "FunctionExpression")
  ) {
    return null;
  }

  const [param] = callback.params;

  if (param?.type === "Identifier") {
    return param.name;
  }

  if (
    callback.params.length === 0 &&
    node.callee.object.type === "Identifier"
  ) {
    return node.callee.object.name;
  }

  return null;
};

/** Require SQLite schema migrations (`user_version >= 6`) with DDL to run inside one transaction. */
export const noUntransactedMigrationRule = defineRule({
  meta: {
    docs: {
      description:
        "Require SQLite schema migrations (user_version >= 6) passed to execAsync to wrap DDL and PRAGMA user_version inside the same BEGIN ... COMMIT transaction or a transaction callback handle.",
    },
    messages: {
      untransacted:
        "Wrap schema migration `PRAGMA user_version = {{version}}` and its DDL inside the same `BEGIN; ... COMMIT;` transaction (or execute via a transaction callback handle).",
    },
    type: "problem",
  },
  create(context) {
    const activeTxnHandles: string[] = [];

    return {
      CallExpression(node) {
        const txnHandle = getTxnHandleName(node);

        if (txnHandle) {
          activeTxnHandles.push(txnHandle);

          return;
        }

        if (
          node.callee.type !== "MemberExpression" ||
          node.callee.computed ||
          node.callee.property.type !== "Identifier" ||
          node.callee.property.name !== "execAsync"
        ) {
          return;
        }

        if (
          node.callee.object.type === "Identifier" &&
          activeTxnHandles.includes(node.callee.object.name)
        ) {
          return;
        }

        const [arg] = node.arguments;
        const sql = extractStaticSql(arg);

        if (!sql) {
          return;
        }

        const cleanSql = stripSqlComments(sql);
        const versionStr = USER_VERSION_RE.exec(cleanSql)?.groups?.ver;

        if (!versionStr) {
          return;
        }

        const version = Math.trunc(Number(versionStr));

        if (version < 6 || !DDL_RE.test(cleanSql)) {
          return;
        }

        if (isDdlAndVersionInsideSameTransaction(sql)) {
          return;
        }

        context.report({
          data: { version: versionStr },
          messageId: "untransacted",
          node: arg ?? node,
        });
      },
      "CallExpression:exit"(node) {
        if (getTxnHandleName(node)) {
          activeTxnHandles.pop();
        }
      },
    };
  },
});
