import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

type FnNode =
  | ESTree.ArrowFunctionExpression
  | ESTree.FunctionDeclaration
  | ESTree.FunctionExpression;

type LocalBinding = FnNode | "shadowed";

interface ScopeFrame {
  readonly locals: Map<string, LocalBinding>;
  readonly refs: { readonly name: string; readonly node: ESTree.Node }[];
}

const isInsideTypeAnnotation = (node: ESTree.Node): boolean => {
  let child: ESTree.Node = node;
  let cur = node.parent;

  while (cur) {
    if (
      cur.type === "TSAsExpression" ||
      cur.type === "TSSatisfiesExpression" ||
      cur.type === "TSTypeAssertion"
    ) {
      if (cur.typeAnnotation === child) {
        return true;
      }
    } else if (
      cur.type === "TSTypeAnnotation" ||
      cur.type === "TSTypeAliasDeclaration" ||
      cur.type === "TSInterfaceDeclaration" ||
      cur.type === "TSTypeLiteral"
    ) {
      return true;
    }

    child = cur;
    cur = cur.parent;
  }

  return false;
};

const collectParamNames = (
  pattern: ESTree.Node | null | undefined,
  names: string[]
): void => {
  if (!pattern) {
    return;
  }

  if (pattern.type === "Identifier") {
    names.push(pattern.name);

    return;
  }

  if (pattern.type === "AssignmentPattern") {
    collectParamNames(pattern.left, names);

    return;
  }

  if (pattern.type === "ObjectPattern") {
    for (const prop of pattern.properties) {
      if (prop.type === "Property") {
        collectParamNames(prop.value, names);
      }
    }
  }
};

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

    const popScope = () => {
      const frame = scopeStack.pop();

      if (!frame) {
        return;
      }

      const parent = scopeStack.at(-1);

      for (const ref of frame.refs) {
        const local = frame.locals.get(ref.name);

        if (local === "shadowed") {
          continue;
        }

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

    const recordLocal = (name: string, binding: LocalBinding) => {
      scopeStack.at(-1)?.locals.set(name, binding);
    };

    const enterFn = (node: FnNode) => {
      fnStack.push(node);
      pushScope();

      const names: string[] = [];

      for (const param of node.params) {
        collectParamNames(param, names);
      }

      for (const name of names) {
        recordLocal(name, "shadowed");
      }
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
        recordLocal(node.id.name, fn ?? "shadowed");
      },
      MemberExpression(node) {
        if (
          !node.computed &&
          node.property.type === "Identifier" &&
          node.property.name === "actionName" &&
          !isInsideTypeAnnotation(node)
        ) {
          markEnclosingFunctions();
        }
      },
      ObjectPattern(node) {
        if (isInsideTypeAnnotation(node)) {
          return;
        }

        for (const prop of node.properties) {
          if (
            prop.type === "Property" &&
            !prop.computed &&
            ((prop.key.type === "Identifier" &&
              prop.key.name === "actionName") ||
              (prop.key.type === "Literal" && prop.key.value === "actionName"))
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
        popScope();
      },
    };
  },
});
