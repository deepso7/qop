import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const isCatchCall = (node: ESTree.Expression): boolean =>
  node.type === "CallExpression" &&
  node.callee.type === "MemberExpression" &&
  !node.callee.computed &&
  node.callee.property.type === "Identifier" &&
  node.callee.property.name === "catch";

/** Reject discarding `expo-haptics` promises without handling rejection (with or without `void`). */
export const noUnhandledHapticsRule = defineRule({
  meta: {
    docs: {
      description:
        "Disallow discarding expo-haptics promises without handling rejections.",
    },
    messages: {
      unhandledHaptics:
        "Do not discard `expo-haptics` promises without handling rejection; use `@/lib/haptics` or attach `.catch(...)` so unsupported devices do not emit unhandled rejections.",
    },
    type: "problem",
  },
  create(context) {
    const hapticNamespaces = new Set<string>();
    const hapticFunctions = new Set<string>();

    const isUnhandledHapticCall = (expr: ESTree.Expression): boolean => {
      if (isCatchCall(expr) || expr.type !== "CallExpression") {
        return false;
      }

      const isDirectHaptic =
        expr.callee.type === "Identifier" &&
        hapticFunctions.has(expr.callee.name);

      const isNamespaceHaptic =
        expr.callee.type === "MemberExpression" &&
        expr.callee.object.type === "Identifier" &&
        hapticNamespaces.has(expr.callee.object.name);

      return isDirectHaptic || isNamespaceHaptic;
    };

    return {
      ImportDeclaration(node) {
        if (
          node.importKind === "type" ||
          node.source.value !== "expo-haptics"
        ) {
          return;
        }

        for (const spec of node.specifiers) {
          if (spec.type === "ImportNamespaceSpecifier") {
            hapticNamespaces.add(spec.local.name);
          } else if (
            spec.type === "ImportSpecifier" &&
            spec.importKind !== "type"
          ) {
            hapticFunctions.add(spec.local.name);
          }
        }
      },
      ExpressionStatement(node) {
        const expr = node.expression;

        if (
          expr.type === "UnaryExpression" &&
          expr.operator === "void" &&
          isUnhandledHapticCall(expr.argument)
        ) {
          context.report({
            messageId: "unhandledHaptics",
            node: expr,
          });

          return;
        }

        if (isUnhandledHapticCall(expr)) {
          context.report({
            messageId: "unhandledHaptics",
            node: expr,
          });
        }
      },
    };
  },
});
