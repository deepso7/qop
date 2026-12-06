import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

type FnNode =
  | ESTree.ArrowFunctionExpression
  | ESTree.FunctionDeclaration
  | ESTree.FunctionExpression;

const unwrapCallback = (init: ESTree.Expression | null): FnNode | null => {
  if (!init) {
    return null;
  }

  if (
    init.type === "ArrowFunctionExpression" ||
    init.type === "FunctionExpression"
  ) {
    return init;
  }

  if (
    init.type === "CallExpression" &&
    ((init.callee.type === "Identifier" &&
      init.callee.name === "useCallback") ||
      (init.callee.type === "MemberExpression" &&
        !init.callee.computed &&
        init.callee.property.type === "Identifier" &&
        init.callee.property.name === "useCallback"))
  ) {
    const [first] = init.arguments;

    if (
      first &&
      (first.type === "ArrowFunctionExpression" ||
        first.type === "FunctionExpression")
    ) {
      return first;
    }
  }

  return null;
};

/** Require `onAccessibilityAction` handlers to inspect `actionName` instead of firing unconditionally. */
export const requireAccessibilityActionNameRule = defineRule({
  meta: {
    docs: {
      description:
        "Require onAccessibilityAction handlers (inline or local function references) to inspect actionName as an identifier token.",
    },
    messages: {
      missingActionCheck:
        "Check `event.nativeEvent.actionName` inside `onAccessibilityAction` instead of running the action unconditionally for every accessibility event.",
    },
    type: "problem",
  },
  create(context) {
    const localHandlers = new Map<string, FnNode>();

    const pendingRefs: {
      readonly name: string;
      readonly node: ESTree.Node;
    }[] = [];

    const hasActionNameCheck = (fn: FnNode): boolean =>
      fn.params.length > 0 &&
      context.sourceCode
        .getTokens(fn)
        .some(
          (token) => token.type === "Identifier" && token.value === "actionName"
        );

    return {
      FunctionDeclaration(node) {
        if (node.id?.name) {
          localHandlers.set(node.id.name, node);
        }
      },
      VariableDeclarator(node) {
        if (node.id.type !== "Identifier") {
          return;
        }

        const fn = unwrapCallback(node.init ?? null);

        if (fn) {
          localHandlers.set(node.id.name, fn);
        }
      },
      JSXAttribute(node) {
        if (
          node.name.type !== "JSXIdentifier" ||
          node.name.name !== "onAccessibilityAction" ||
          node.value?.type !== "JSXExpressionContainer"
        ) {
          return;
        }

        const expr = node.value.expression;

        if (
          expr.type === "ArrowFunctionExpression" ||
          expr.type === "FunctionExpression"
        ) {
          if (!hasActionNameCheck(expr)) {
            context.report({
              messageId: "missingActionCheck",
              node: expr,
            });
          }

          return;
        }

        if (expr.type === "Identifier") {
          pendingRefs.push({ name: expr.name, node: expr });
        }
      },
      "Program:exit"() {
        for (const ref of pendingRefs) {
          const fn = localHandlers.get(ref.name);

          if (fn && !hasActionNameCheck(fn)) {
            context.report({
              messageId: "missingActionCheck",
              node: ref.node,
            });
          }
        }
      },
    };
  },
});
