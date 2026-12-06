import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const NUMERIC_PROPS = new Set(["length", "size"]);

const ARITHMETIC_OPS = new Set(["%", "*", "+", "-", "/"]);

const isJsxNode = (node: ESTree.Node): boolean =>
  node.type === "JSXElement" || node.type === "JSXFragment";

/**
 * Without TS type information, flag only syntactically provable number/string
 * operands (`.length`, `.size`, arithmetic, string/number literals, templates,
 * `Number(...)`/`String(...)`) so plain booleans like `showTitle` never trigger
 * false positives.
 */
const isProvablyPrimitive = (node: ESTree.Expression): boolean => {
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
      return isProvablyPrimitive(node.left) || isProvablyPrimitive(node.right);
    }

    return false;
  }

  if (
    node.type === "MemberExpression" &&
    !node.computed &&
    node.property.type === "Identifier"
  ) {
    return NUMERIC_PROPS.has(node.property.name);
  }

  if (node.type === "CallExpression" && node.callee.type === "Identifier") {
    return node.callee.name === "Number" || node.callee.name === "String";
  }

  return false;
};

/** Reject `{expr && <JSX/>}` in React Native when `expr` syntactically evaluates to a number or string. */
export const noRnFalsyAndRule = defineRule({
  meta: {
    docs: {
      description:
        "Disallow syntactically numeric or string left operands in JSX `&&` expressions in React Native.",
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

        if (!isJsxNode(expr.right) || !isProvablyPrimitive(expr.left)) {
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
