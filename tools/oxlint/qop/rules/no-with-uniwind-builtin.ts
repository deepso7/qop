import { defineRule } from "@oxlint/plugins";

const BUILTIN_UNIWIND_SOURCES = new Set([
  "react-native",
  "react-native-reanimated",
]);

/** Uniwind already patches built-in React Native and Reanimated components; wrapping them with `withUniwind` breaks styling. */
export const noWithUniwindBuiltinRule = defineRule({
  meta: {
    docs: {
      description:
        "Disallow wrapping react-native or react-native-reanimated components with `withUniwind`.",
    },
    messages: {
      redundantWrap:
        'Do not wrap "{{name}}" from "{{source}}" with `withUniwind`; Uniwind supports built-in React Native and Reanimated components directly.',
    },
    type: "problem",
  },
  create(context) {
    const builtinLocals = new Map<string, string>();
    const withUniwindLocals = new Set<string>();

    return {
      ImportDeclaration(node) {
        if (node.importKind === "type") {
          return;
        }

        const source = node.source.value;

        if (source === "uniwind") {
          for (const spec of node.specifiers) {
            if (
              spec.type === "ImportSpecifier" &&
              spec.importKind !== "type" &&
              spec.imported.type === "Identifier" &&
              spec.imported.name === "withUniwind"
            ) {
              withUniwindLocals.add(spec.local.name);
            }
          }
        }

        if (BUILTIN_UNIWIND_SOURCES.has(source)) {
          for (const spec of node.specifiers) {
            if (spec.type === "ImportSpecifier" && spec.importKind === "type") {
              continue;
            }

            builtinLocals.set(spec.local.name, source);
          }
        }
      },
      CallExpression(node) {
        if (
          node.callee.type !== "Identifier" ||
          !withUniwindLocals.has(node.callee.name)
        ) {
          return;
        }

        const [arg] = node.arguments;

        if (!arg) {
          return;
        }

        if (arg.type === "Identifier") {
          const source = builtinLocals.get(arg.name);

          if (source) {
            context.report({
              data: { name: arg.name, source },
              messageId: "redundantWrap",
              node: arg,
            });
          }

          return;
        }

        if (
          arg.type === "MemberExpression" &&
          arg.object.type === "Identifier"
        ) {
          const source = builtinLocals.get(arg.object.name);

          if (source) {
            const propName =
              !arg.computed && arg.property.type === "Identifier"
                ? `${arg.object.name}.${arg.property.name}`
                : arg.object.name;

            context.report({
              data: { name: propName, source },
              messageId: "redundantWrap",
              node: arg,
            });
          }
        }
      },
    };
  },
});
