import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const isDirectUseMemoCallback = (node: ESTree.Node): boolean => {
  const { parent } = node;

  if (
    !parent ||
    parent.type !== "CallExpression" ||
    parent.arguments[0] !== node
  ) {
    return false;
  }

  if (parent.callee.type === "Identifier") {
    return parent.callee.name === "useMemo";
  }

  return (
    parent.callee.type === "MemberExpression" &&
    !parent.callee.computed &&
    parent.callee.property.type === "Identifier" &&
    parent.callee.property.name === "useMemo"
  );
};

/** Hoist `new Intl.*` formatters to module scope (or directly inside a `useMemo` callback when locale is dynamic). */
export const noIntlInFunctionRule = defineRule({
  meta: {
    docs: {
      description:
        "Disallow unmemoized `new Intl.*` constructions inside function bodies.",
    },
    messages: {
      hoistIntl:
        "Hoist `new Intl.{{ctor}}` to module scope (or construct directly in `useMemo`) instead of constructing it on every call.",
    },
    type: "suggestion",
  },
  create(context) {
    const fnIsMemoStack: boolean[] = [];

    const enter = (node: ESTree.Node) => {
      fnIsMemoStack.push(isDirectUseMemoCallback(node));
    };

    const exit = () => {
      fnIsMemoStack.pop();
    };

    return {
      ArrowFunctionExpression: enter,
      "ArrowFunctionExpression:exit": exit,
      FunctionDeclaration: enter,
      "FunctionDeclaration:exit": exit,
      FunctionExpression: enter,
      "FunctionExpression:exit": exit,
      NewExpression(node) {
        if (fnIsMemoStack.length === 0 || fnIsMemoStack.at(-1) === true) {
          return;
        }

        if (
          node.callee.type === "MemberExpression" &&
          !node.callee.computed &&
          node.callee.object.type === "Identifier" &&
          node.callee.object.name === "Intl" &&
          node.callee.property.type === "Identifier"
        ) {
          context.report({
            data: { ctor: node.callee.property.name },
            messageId: "hoistIntl",
            node,
          });
        }
      },
    };
  },
});
