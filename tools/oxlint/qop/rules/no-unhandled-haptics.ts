import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const isCatchCall = (node: ESTree.Expression): boolean =>
  node.type === "CallExpression" &&
  node.callee.type === "MemberExpression" &&
  !node.callee.computed &&
  node.callee.property.type === "Identifier" &&
  node.callee.property.name === "catch";

/** Reject discarding `expo-haptics` promises with `void` without handling rejection (use `@/lib/haptics` or `.catch`). */
export const noUnhandledHapticsRule = defineRule({
  meta: {
    docs: {
      description:
        "Disallow discarding expo-haptics promises with `void` without handling rejections.",
    },
    messages: {
      unhandledHaptics:
        "Do not discard `expo-haptics` promises with bare `void`; use `@/lib/haptics` or attach `.catch(...)` so unsupported devices do not emit unhandled rejections.",
    },
    type: "problem",
  },
  create(context) {
    const hapticNamespaces = new Set<string>();
    const hapticFunctions = new Set<string>();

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
      UnaryExpression(node) {
        if (node.operator !== "void") {
          return;
        }

        const arg = node.argument;

        if (isCatchCall(arg) || arg.type !== "CallExpression") {
          return;
        }

        const isDirectHaptic =
          arg.callee.type === "Identifier" &&
          hapticFunctions.has(arg.callee.name);

        const isNamespaceHaptic =
          arg.callee.type === "MemberExpression" &&
          arg.callee.object.type === "Identifier" &&
          hapticNamespaces.has(arg.callee.object.name);

        if (isDirectHaptic || isNamespaceHaptic) {
          context.report({
            messageId: "unhandledHaptics",
            node,
          });
        }
      },
    };
  },
});
