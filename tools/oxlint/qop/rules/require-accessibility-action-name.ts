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

/** Require `onAccessibilityAction` handlers to inspect `actionName` in their body instead of firing unconditionally. */
export const requireAccessibilityActionNameRule = defineRule({
  meta: {
    docs: {
      description:
        "Require onAccessibilityAction handlers (inline or lexically scoped local function references) to inspect actionName in the handler body.",
    },
    messages: {
      missingActionCheck:
        "Check `event.nativeEvent.actionName` inside `onAccessibilityAction` instead of running the action unconditionally for every accessibility event.",
    },
    type: "problem",
  },
  create(context) {
    const scopeStack: Map<string, FnNode>[] = [new Map()];

    const pushScope = () => {
      scopeStack.push(new Map());
    };

    const popScope = () => {
      scopeStack.pop();
    };

    const recordLocal = (name: string, fn: FnNode) => {
      const current = scopeStack.at(-1);

      if (current) {
        current.set(name, fn);
      }
    };

    const resolveLocal = (name: string): FnNode | null => {
      for (let i = scopeStack.length - 1; i >= 0; i -= 1) {
        const found = scopeStack[i]?.get(name);

        if (found) {
          return found;
        }
      }

      return null;
    };

    const hasActionNameCheck = (fn: FnNode): boolean =>
      fn.params.length > 0 &&
      context.sourceCode
        .getTokens(fn.body)
        .some(
          (token) => token.type === "Identifier" && token.value === "actionName"
        );

    return {
      ArrowFunctionExpression: pushScope,
      "ArrowFunctionExpression:exit": popScope,
      BlockStatement: pushScope,
      "BlockStatement:exit": popScope,
      FunctionDeclaration(node) {
        if (node.id?.name) {
          recordLocal(node.id.name, node);
        }

        pushScope();
      },
      "FunctionDeclaration:exit": popScope,
      FunctionExpression: pushScope,
      "FunctionExpression:exit": popScope,
      VariableDeclarator(node) {
        if (node.id.type !== "Identifier") {
          return;
        }

        const fn = unwrapCallback(node.init ?? null);

        if (fn) {
          recordLocal(node.id.name, fn);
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
          const fn = resolveLocal(expr.name);

          if (fn && !hasActionNameCheck(fn)) {
            context.report({
              messageId: "missingActionCheck",
              node: expr,
            });
          }
        }
      },
    };
  },
});
