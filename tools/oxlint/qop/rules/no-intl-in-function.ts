import { defineRule } from "@oxlint/plugins";

/** Hoist `new Intl.*` formatters to module scope so renders and list items do not re-allocate ICU instances. */
export const noIntlInFunctionRule = defineRule({
  meta: {
    docs: {
      description: "Disallow constructing `new Intl.*` inside function bodies.",
    },
    messages: {
      hoistIntl:
        "Hoist `new Intl.{{ctor}}` to module scope instead of constructing it inside a function or component.",
    },
    type: "suggestion",
  },
  create(context) {
    let functionDepth = 0;

    const enter = () => {
      functionDepth += 1;
    };

    const exit = () => {
      functionDepth -= 1;
    };

    return {
      ArrowFunctionExpression: enter,
      "ArrowFunctionExpression:exit": exit,
      FunctionDeclaration: enter,
      "FunctionDeclaration:exit": exit,
      FunctionExpression: enter,
      "FunctionExpression:exit": exit,
      NewExpression(node) {
        if (functionDepth === 0) {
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
