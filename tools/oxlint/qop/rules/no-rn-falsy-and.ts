import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const BOOLEAN_PREFIX =
  /^(?:is|has|can|should|show|did|was|are|were|allow|enable)[A-Z]/u;

const BOOLEAN_METHODS = new Set([
  "endsWith",
  "every",
  "has",
  "includes",
  "some",
  "startsWith",
  "test",
]);

const COMPARISON_OPS = new Set([
  "!=",
  "!==",
  "<",
  "<=",
  "==",
  "===",
  ">",
  ">=",
  "in",
  "instanceof",
]);

const isJsxNode = (node: ESTree.Node): boolean =>
  node.type === "JSXElement" || node.type === "JSXFragment";

const isBooleanCall = (node: ESTree.CallExpression): boolean => {
  if (node.callee.type === "Identifier") {
    return node.callee.name === "Boolean";
  }

  if (
    node.callee.type !== "MemberExpression" ||
    node.callee.computed ||
    node.callee.property.type !== "Identifier"
  ) {
    return false;
  }

  if (
    node.callee.object.type === "Identifier" &&
    node.callee.object.name === "Array" &&
    node.callee.property.name === "isArray"
  ) {
    return true;
  }

  return BOOLEAN_METHODS.has(node.callee.property.name);
};

const isProbablyBoolean = (node: ESTree.Expression): boolean => {
  if (node.type === "Literal") {
    return node.value === true || node.value === false;
  }

  if (node.type === "UnaryExpression") {
    return node.operator === "!";
  }

  if (node.type === "BinaryExpression") {
    return COMPARISON_OPS.has(node.operator);
  }

  if (node.type === "LogicalExpression") {
    return (
      (node.operator === "&&" || node.operator === "||") &&
      isProbablyBoolean(node.left) &&
      isProbablyBoolean(node.right)
    );
  }

  if (node.type === "CallExpression") {
    return isBooleanCall(node);
  }

  if (node.type === "Identifier") {
    return BOOLEAN_PREFIX.test(node.name);
  }

  if (
    node.type === "MemberExpression" &&
    !node.computed &&
    node.property.type === "Identifier"
  ) {
    return BOOLEAN_PREFIX.test(node.property.name);
  }

  return false;
};

/** Reject `{value && <JSX/>}` in React Native when `value` could be `""` or `0` (crashes outside `<Text>`). */
export const noRnFalsyAndRule = defineRule({
  meta: {
    docs: {
      description:
        "Disallow non-boolean left operands in JSX `&&` expressions in React Native.",
    },
    messages: {
      leakedFalsy:
        'Coerce the left operand to boolean or use a ternary (`cond ? <View /> : null`) so `0` or `""` cannot leak into React Native outside `<Text>`.',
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

        if (!isJsxNode(expr.right) || isProbablyBoolean(expr.left)) {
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
