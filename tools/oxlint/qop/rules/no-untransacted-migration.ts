import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const USER_VERSION_RE = /\bPRAGMA\s+user_version\s*=\s*(?<ver>\d+)\b/iu;

const DDL_RE = /\b(?:ALTER|CREATE|DROP)\s+TABLE\b/iu;

const BEGIN_RE =
  /^\s*BEGIN(?:\s+(?:DEFERRED|IMMEDIATE|EXCLUSIVE))?(?:\s+TRANSACTION)?\s*$/iu;

const COMMIT_RE = /^\s*COMMIT(?:\s+TRANSACTION)?\s*$/iu;

/** Strip `--` and block comments while preserving single-quoted SQL string literals. */
const stripSqlComments = (sql: string): string => {
  let out = "";
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === "'") {
      out += ch;
      i += 1;

      while (i < sql.length) {
        const inner = sql[i];
        out += inner;
        i += 1;

        if (inner === "'" && sql[i] === "'") {
          out += "'";
          i += 1;
        } else if (inner === "'") {
          break;
        }
      }

      continue;
    }

    if (ch === "-" && next === "-") {
      i += 2;

      while (i < sql.length && sql[i] !== "\n") {
        i += 1;
      }

      out += " ";
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;

      while (i + 1 < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) {
        i += 1;
      }

      i += 2;
      out += " ";
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
};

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

const isDdlAndVersionInsideSameTransaction = (cleanSql: string): boolean => {
  const statements = cleanSql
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

const getDirectTxnCallbackHandle = (
  fnNode: ESTree.ArrowFunctionExpression | ESTree.FunctionExpression
): string | null => {
  const { parent } = fnNode;

  if (
    !parent ||
    parent.type !== "CallExpression" ||
    parent.arguments[0] !== fnNode ||
    parent.callee.type !== "MemberExpression" ||
    parent.callee.computed ||
    parent.callee.property.type !== "Identifier"
  ) {
    return null;
  }

  const method = parent.callee.property.name;

  if (method === "withExclusiveTransactionAsync") {
    const [param] = fnNode.params;

    return param?.type === "Identifier" ? param.name : null;
  }

  if (method === "withTransactionAsync") {
    const [param] = fnNode.params;

    if (param?.type === "Identifier") {
      return param.name;
    }

    return fnNode.params.length === 0 &&
      parent.callee.object.type === "Identifier"
      ? parent.callee.object.name
      : null;
  }

  return null;
};

/** Require SQLite schema migrations (`user_version >= 6`) with DDL to run inside one transaction. */
export const noUntransactedMigrationRule = defineRule({
  meta: {
    docs: {
      description:
        "Require SQLite schema migrations (user_version >= 6) passed to execAsync to wrap DDL and PRAGMA user_version inside the same BEGIN ... COMMIT transaction or direct transaction callback.",
    },
    messages: {
      untransacted:
        "Wrap schema migration `PRAGMA user_version = {{version}}` and its DDL inside the same `BEGIN; ... COMMIT;` transaction (or execute directly via a transaction callback handle).",
    },
    type: "problem",
  },
  create(context) {
    const fnTxnHandleStack: (string | null)[] = [];

    const enterFn = (
      node:
        | ESTree.ArrowFunctionExpression
        | ESTree.FunctionDeclaration
        | ESTree.FunctionExpression
    ) => {
      const handle =
        node.type === "FunctionDeclaration"
          ? null
          : getDirectTxnCallbackHandle(node);

      fnTxnHandleStack.push(handle);
    };

    const exitFn = () => {
      fnTxnHandleStack.pop();
    };

    return {
      ArrowFunctionExpression: enterFn,
      "ArrowFunctionExpression:exit": exitFn,
      FunctionDeclaration: enterFn,
      "FunctionDeclaration:exit": exitFn,
      FunctionExpression: enterFn,
      "FunctionExpression:exit": exitFn,
      CallExpression(node) {
        if (
          node.callee.type !== "MemberExpression" ||
          node.callee.computed ||
          node.callee.property.type !== "Identifier" ||
          node.callee.property.name !== "execAsync"
        ) {
          return;
        }

        const directTxnHandle = fnTxnHandleStack.at(-1) ?? null;

        if (
          directTxnHandle !== null &&
          node.callee.object.type === "Identifier" &&
          node.callee.object.name === directTxnHandle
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

        if (isDdlAndVersionInsideSameTransaction(cleanSql)) {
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
