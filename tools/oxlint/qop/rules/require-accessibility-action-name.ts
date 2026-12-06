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

interface ScopeFrame {
  readonly locals: Map<string, FnNode>;
  readonly refs: { readonly name: string; readonly node: ESTree.Node }[];
}

/** Require `onAccessibilityAction` handlers to read `actionName` at runtime (member access or destructuring). */
export const requireAccessibilityActionNameRule = defineRule({
  meta: {
    docs: {
      description:
        "Require onAccessibilityAction handlers to access or destructure actionName at runtime.",
    },
    messages: {
      missingActionCheck:
        "Check `event.nativeEvent.actionName` inside `onAccessibilityAction` instead of running the action unconditionally for every accessibility event.",
    },
    type: "problem",
  },
  create(context) {
    const fnStack: FnNode[] = [];
    const fnChecksActionName = new WeakSet<FnNode>();
    const scopeStack: ScopeFrame[] = [{ locals: new Map(), refs: [] }];

    const markEnclosingFunctions = () => {
      for (const fn of fnStack) {
        fnChecksActionName.add(fn);
      }
    };

    const pushScope = () => {
      scopeStack.push({ locals: new Map(), refs: [] });
    };

    const resolveInAncestors = (name: string): FnNode | null => {
      for (let i = scopeStack.length - 1; i >= 0; i -= 1) {
        const found = scopeStack[i]?.locals.get(name);

        if (found) {
          return found;
        }
      }

      return null;
    };

    const popScope = () => {
      const frame = scopeStack.pop();

      if (!frame) {
        return;
      }

      const parent = scopeStack.at(-1);

      for (const ref of frame.refs) {
        const local = frame.locals.get(ref.name);

        if (local) {
          if (local.params.length === 0 || !fnChecksActionName.has(local)) {
            context.report({
              messageId: "missingActionCheck",
              node: ref.node,
            });
          }
        } else if (parent) {
          parent.refs.push(ref);
        }
      }
    };

    const recordLocal = (name: string, fn: FnNode) => {
      scopeStack.at(-1)?.locals.set(name, fn);
    };

    const enterFn = (node: FnNode) => {
      fnStack.push(node);
      pushScope();
    };

    const exitFn = () => {
      popScope();
      fnStack.pop();
    };

    return {
      ArrowFunctionExpression: enterFn,
      "ArrowFunctionExpression:exit": exitFn,
      BlockStatement: pushScope,
      "BlockStatement:exit": popScope,
      FunctionDeclaration(node) {
        if (node.id?.name) {
          recordLocal(node.id.name, node);
        }

        enterFn(node);
      },
      "FunctionDeclaration:exit": exitFn,
      FunctionExpression: enterFn,
      "FunctionExpression:exit": exitFn,
      VariableDeclarator(node) {
        if (node.id.type !== "Identifier") {
          return;
        }

        const fn = unwrapCallback(node.init ?? null);

        if (fn) {
          recordLocal(node.id.name, fn);
        }
      },
      MemberExpression(node) {
        if (
          !node.computed &&
          node.property.type === "Identifier" &&
          node.property.name === "actionName"
        ) {
          markEnclosingFunctions();
        }
      },
      ObjectPattern(node) {
        for (const prop of node.properties) {
          if (
            prop.type === "Property" &&
            !prop.computed &&
            prop.key.type === "Identifier" &&
            prop.key.name === "actionName"
          ) {
            markEnclosingFunctions();

            return;
          }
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

        if (expr.type === "Identifier") {
          scopeStack.at(-1)?.refs.push({ name: expr.name, node: expr });
        }
      },
      "JSXAttribute:exit"(node) {
        if (
          node.name.type !== "JSXIdentifier" ||
          node.name.name !== "onAccessibilityAction" ||
          node.value?.type !== "JSXExpressionContainer"
        ) {
          return;
        }

        const expr = node.value.expression;

        if (
          (expr.type === "ArrowFunctionExpression" ||
            expr.type === "FunctionExpression") &&
          (expr.params.length === 0 || !fnChecksActionName.has(expr))
        ) {
          context.report({
            messageId: "missingActionCheck",
            node: expr,
          });
        }
      },
      "Program:exit"() {
        const [root] = scopeStack;

        if (!root) {
          return;
        }

        for (const ref of root.refs) {
          const fn = resolveInAncestors(ref.name);

          if (fn && (fn.params.length === 0 || !fnChecksActionName.has(fn))) {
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
