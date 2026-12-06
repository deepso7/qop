import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const USER_VERSION_RE =
  /\bPRAGMA\s+user_version\s*=\s*['"]?(?<ver>\d+)['"]?\b/giu;

const USER_VERSION_STMT_RE =
  /\bPRAGMA\s+user_version\s*=\s*['"]?(?<ver>\d+)['"]?\b/iu;

const DDL_RE = /\b(?:ALTER|CREATE|DROP)\s+TABLE\b/iu;

const BEGIN_RE =
  /^\s*BEGIN(?:\s+(?:DEFERRED|IMMEDIATE|EXCLUSIVE))?(?:\s+TRANSACTION)?\s*$/iu;

const COMMIT_RE = /^\s*COMMIT(?:\s+TRANSACTION)?\s*$/iu;

const scanDoubledQuote = (
  sql: string,
  start: number,
  quote: string
): number => {
  let i = start + 1;

  while (i < sql.length) {
    if (sql[i] === quote) {
      if (sql[i + 1] === quote) {
        i += 2;
        continue;
      }

      return i + 1;
    }

    i += 1;
  }

  return sql.length;
};

const scanBracketIdentifier = (sql: string, start: number): number => {
  let i = start + 1;

  while (i < sql.length) {
    if (sql[i] === "]") {
      return i + 1;
    }

    i += 1;
  }

  return sql.length;
};

const scanLineComment = (sql: string, start: number): number => {
  let i = start + 2;

  while (i < sql.length && sql[i] !== "\n") {
    i += 1;
  }

  return i;
};

const scanBlockComment = (sql: string, start: number): number => {
  let i = start + 2;

  while (i + 1 < sql.length && !(sql[i] === "*" && sql[i + 1] === "/")) {
    i += 1;
  }

  return i + 2;
};

const PURE_DIGITS_RE = /^\d+$/u;

const unquoteDoubled = (raw: string, quote: string): string =>
  raw.slice(1, -1).replaceAll(quote + quote, quote);

/**
 * Strip SQLite comments and neutralize single-quoted string literals and
 * quoted identifiers (`"..."`, `` `...` ``, `[...]`) while preserving safe
 * pragma tokens (`user_version` identifiers and pure-digit values) so
 * `PRAGMA "user_version" = '7'` is detected without letting arbitrary strings
 * or identifiers spoof keywords or comments.
 */
const sanitizeSql = (sql: string): string => {
  let out = "";
  let i = 0;

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (ch === "'") {
      const end = scanDoubledQuote(sql, i, "'");
      const content = unquoteDoubled(sql.slice(i, end), "'");

      out += PURE_DIGITS_RE.test(content) ? `'${content}'` : "''";
      i = end;
      continue;
    }

    if (ch === '"' || ch === "`") {
      const end = scanDoubledQuote(sql, i, ch);
      const content = unquoteDoubled(sql.slice(i, end), ch);

      if (content.toLowerCase() === "user_version") {
        out += " user_version ";
      } else if (PURE_DIGITS_RE.test(content)) {
        out += ` "${content}" `;
      } else {
        out += ' "_" ';
      }

      i = end;
      continue;
    }

    if (ch === "[") {
      const end = scanBracketIdentifier(sql, i);
      const content = sql.slice(i + 1, end - 1);

      out +=
        content.toLowerCase() === "user_version" ? " user_version " : ' "_" ';
      i = end;
      continue;
    }

    if (ch === "-" && next === "-") {
      i = scanLineComment(sql, i);
      out += " ";
      continue;
    }

    if (ch === "/" && next === "*") {
      i = scanBlockComment(sql, i);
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

const findMaxMigrationVersion = (cleanSql: string): number | null => {
  let maxVersion: number | null = null;

  for (const match of cleanSql.matchAll(USER_VERSION_RE)) {
    const verStr = match.groups?.ver;

    if (!verStr) {
      continue;
    }

    const version = Math.trunc(Number(verStr));

    if (maxVersion === null || version > maxVersion) {
      maxVersion = version;
    }
  }

  return maxVersion;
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
    const isVersion = USER_VERSION_STMT_RE.test(stmt);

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

        const cleanSql = sanitizeSql(sql);
        const version = findMaxMigrationVersion(cleanSql);

        if (version === null || version < 6 || !DDL_RE.test(cleanSql)) {
          return;
        }

        if (isDdlAndVersionInsideSameTransaction(cleanSql)) {
          return;
        }

        context.report({
          data: { version: String(version) },
          messageId: "untransacted",
          node: arg ?? node,
        });
      },
    };
  },
});
