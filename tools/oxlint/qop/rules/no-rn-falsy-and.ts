import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const LEAKY_PROP_NAMES = new Set(["count", "index", "length", "size", "total"]);

const LEAKY_SUFFIX_RE =
  /(?:Count|Index|Label|Length|Message|Name|Size|Text|Title|Total)$/u;

const LEAKY_IDENT_EXACT = new Set([
  "count",
  "index",
  "label",
  "length",
  "message",
  "name",
  "size",
  "text",
  "title",
  "total",
]);

const ARITHMETIC_OPS = new Set(["%", "*", "+", "-", "/"]);

const isJsxNode = (node: ESTree.Node): boolean =>
  node.type === "JSXElement" || node.type === "JSXFragment";

const isLeakyName = (name: string): boolean =>
  LEAKY_IDENT_EXACT.has(name) || LEAKY_SUFFIX_RE.test(name);

/**
 * Without TS type information, flag operands that syntactically indicate a
 * number or string (which can leak `0` or `""` outside `<Text>` in React Native)
 * without producing false positives on plain booleans like `disabled` or `pinned`.
 */
const mayLeakPrimitive = (node: ESTree.Expression): boolean => {
  if (node.type === "Literal") {
    return (
      node.value !== true &&
      node.value !== false &&
      node.value !== null &&
      !(node.value instanceof RegExp)
    );
  }

  if (node.type === "TemplateLiteral") {
    return true;
  }

  if (node.type === "BinaryExpression") {
    return ARITHMETIC_OPS.has(node.operator);
  }

  if (node.type === "LogicalExpression") {
    if (
      node.operator === "&&" ||
      node.operator === "||" ||
      node.operator === "??"
    ) {
      return mayLeakPrimitive(node.left) || mayLeakPrimitive(node.right);
    }

    return false;
  }

  if (node.type === "Identifier") {
    return isLeakyName(node.name);
  }

  if (
    node.type === "MemberExpression" &&
    !node.computed &&
    node.property.type === "Identifier"
  ) {
    return (
      LEAKY_PROP_NAMES.has(node.property.name) ||
      isLeakyName(node.property.name)
    );
  }

  if (node.type === "CallExpression" && node.callee.type === "Identifier") {
    return node.callee.name === "Number" || node.callee.name === "String";
  }

  return false;
};

/** Reject `{expr && <JSX/>}` in React Native when `expr` can evaluate to `0` or `""`. */
export const noRnFalsyAndRule = defineRule({
  meta: {
    docs: {
      description:
        "Disallow number- or string-shaped left operands in JSX `&&` expressions in React Native.",
    },
    messages: {
      leakedFalsy:
        'Use a boolean comparison or ternary (`cond ? <View /> : null`) so `0` or `""` cannot leak into React Native outside `<Text>`.',
    },
    type: "problem",
  },
  create(context) {
    return {
      JSXExpressionContainer(node) {
        if (
          node.parent?.type !== "JSXElement" &&
          node.parent?.type !== "JSXFragment"
        ) {
          return;
        }

        const expr = node.expression;

        if (expr.type !== "LogicalExpression" || expr.operator !== "&&") {
          return;
        }

        if (!isJsxNode(expr.right) || !mayLeakPrimitive(expr.left)) {
          return;
        }

        context.report({
          messageId: "leakedFalsy",
          node: expr,
        });
      },
    };
  },
});
