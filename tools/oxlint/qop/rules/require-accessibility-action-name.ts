import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

type FnNode =
  | ESTree.ArrowFunctionExpression
  | ESTree.FunctionDeclaration
  | ESTree.FunctionExpression;

type LocalBinding = FnNode | "shadowed";

interface ScopeFrame {
  readonly isFunctionScope: boolean;
  readonly locals: Map<string, LocalBinding>;
  readonly refs: { readonly name: string; readonly node: ESTree.Node }[];
}

const RUNTIME_TS_NODE_TYPES = new Set([
  "TSEnumBody",
  "TSEnumDeclaration",
  "TSEnumMember",
  "TSExportAssignment",
  "TSModuleBlock",
  "TSNonNullExpression",
  "TSParameterProperty",
]);

const isInsideTypeNode = (node: ESTree.Node): boolean => {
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
    } else if (cur.type === "TSInstantiationExpression") {
      if (cur.typeArguments === child) {
        return true;
      }
    } else if (cur.type === "TSModuleDeclaration") {
      if (cur.declare) {
        return true;
      }
    } else if (
      cur.type.startsWith("TS") &&
      !RUNTIME_TS_NODE_TYPES.has(cur.type)
    ) {
      return true;
    }

    child = cur;
    cur = cur.parent;
  }

  return false;
};

const collectPatternNames = (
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
    collectPatternNames(pattern.left, names);

    return;
  }

  if (pattern.type === "RestElement") {
    collectPatternNames(pattern.argument, names);

    return;
  }

  if (pattern.type === "ArrayPattern") {
    for (const elem of pattern.elements) {
      collectPatternNames(elem, names);
    }

    return;
  }

  if (pattern.type === "ObjectPattern") {
    for (const prop of pattern.properties) {
      if (prop.type === "Property") {
        collectPatternNames(prop.value, names);
      } else {
        collectPatternNames(prop.argument, names);
      }
    }
  }
};

const isActionNamePropKey = (prop: ESTree.Property): boolean => {
  if (!prop.computed && prop.key.type === "Identifier") {
    return prop.key.name === "actionName";
  }

  if (prop.key.type === "Literal") {
    return prop.key.value === "actionName";
  }

  return false;
};

const isActionNameMember = (node: ESTree.MemberExpression): boolean => {
  if (!node.computed && node.property.type === "Identifier") {
    return node.property.name === "actionName";
  }

  if (node.computed && node.property.type === "Literal") {
    return node.property.value === "actionName";
  }

  return false;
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

    const scopeStack: ScopeFrame[] = [
      { isFunctionScope: true, locals: new Map(), refs: [] },
    ];

    const markEnclosingFunctions = () => {
      for (const fn of fnStack) {
        fnChecksActionName.add(fn);
      }
    };

    const pushScope = (isFunctionScope: boolean) => {
      scopeStack.push({ isFunctionScope, locals: new Map(), refs: [] });
    };

    const pushBlockScope = () => {
      pushScope(false);
    };

    const findTargetScope = (
      hoistToFunction: boolean
    ): ScopeFrame | undefined => {
      if (!hoistToFunction) {
        return scopeStack.at(-1);
      }

      for (let i = scopeStack.length - 1; i >= 0; i -= 1) {
        if (scopeStack[i]?.isFunctionScope) {
          return scopeStack[i];
        }
      }

      return scopeStack[0];
    };

    const recordLocal = (
      name: string,
      binding: LocalBinding,
      hoistToFunction = false
    ) => {
      findTargetScope(hoistToFunction)?.locals.set(name, binding);
    };

    const recordPatternShadowed = (
      pattern: ESTree.Node | null | undefined,
      hoistToFunction = false
    ) => {
      const names: string[] = [];
      collectPatternNames(pattern, names);

      for (const name of names) {
        recordLocal(name, "shadowed", hoistToFunction);
      }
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

    const enterFn = (node: FnNode) => {
      fnStack.push(node);
      pushScope(true);

      if (node.type === "FunctionExpression" && node.id?.name) {
        recordLocal(node.id.name, node);
      }

      for (const param of node.params) {
        recordPatternShadowed(param);
      }
    };

    const exitFn = () => {
      popScope();
      fnStack.pop();
    };

    return {
      ArrowFunctionExpression: enterFn,
      "ArrowFunctionExpression:exit": exitFn,
      BlockStatement: pushBlockScope,
      "BlockStatement:exit": popScope,
      CatchClause(node) {
        pushBlockScope();
        recordPatternShadowed(node.param);
      },
      "CatchClause:exit": popScope,
      ClassDeclaration(node) {
        if (node.id?.name) {
          recordLocal(node.id.name, "shadowed");
        }
      },
      ForInStatement: pushBlockScope,
      "ForInStatement:exit": popScope,
      ForOfStatement: pushBlockScope,
      "ForOfStatement:exit": popScope,
      ForStatement: pushBlockScope,
      "ForStatement:exit": popScope,
      FunctionDeclaration(node) {
        if (node.id?.name) {
          recordLocal(node.id.name, node);
        }

        enterFn(node);
      },
      "FunctionDeclaration:exit": exitFn,
      FunctionExpression: enterFn,
      "FunctionExpression:exit": exitFn,
      ImportDefaultSpecifier(node) {
        recordLocal(node.local.name, "shadowed");
      },
      ImportNamespaceSpecifier(node) {
        recordLocal(node.local.name, "shadowed");
      },
      ImportSpecifier(node) {
        recordLocal(node.local.name, "shadowed");
      },
      StaticBlock() {
        pushScope(true);
      },
      "StaticBlock:exit": popScope,
      TSModuleBlock() {
        pushScope(true);
      },
      "TSModuleBlock:exit": popScope,
      VariableDeclarator(node) {
        const isVar =
          node.parent?.type === "VariableDeclaration" &&
          node.parent.kind === "var";

        if (node.id.type === "Identifier") {
          const fn = unwrapCallback(node.init ?? null);

          if (
            isVar &&
            !node.init &&
            findTargetScope(true)?.locals.has(node.id.name)
          ) {
            return;
          }

          recordLocal(node.id.name, fn ?? "shadowed", isVar);

          return;
        }

        recordPatternShadowed(node.id, isVar);
      },
      MemberExpression(node) {
        if (isActionNameMember(node) && !isInsideTypeNode(node)) {
          markEnclosingFunctions();
        }
      },
      ObjectPattern(node) {
        if (isInsideTypeNode(node)) {
          return;
        }

        for (const prop of node.properties) {
          if (prop.type === "Property" && isActionNamePropKey(prop)) {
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
