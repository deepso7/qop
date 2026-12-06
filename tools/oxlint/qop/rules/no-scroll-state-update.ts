import { defineRule } from "@oxlint/plugins";

/** Tracking scroll offsets in React `useState` causes per-frame re-renders; use Reanimated shared values or refs. */
export const noScrollStateUpdateRule = defineRule({
  meta: {
    docs: {
      description:
        "Disallow calling a `useState` setter inside an `onScroll` handler.",
    },
    messages: {
      scrollState:
        'Avoid calling `useState` setter "{{setter}}" inside `onScroll`; use a Reanimated shared value or ref instead.',
    },
    type: "problem",
  },
  create(context) {
    const stateSetters = new Set<string>();
    let inOnScroll = 0;

    return {
      VariableDeclarator(node) {
        if (
          node.id.type !== "ArrayPattern" ||
          node.id.elements.length < 2 ||
          node.init?.type !== "CallExpression"
        ) {
          return;
        }

        const { callee } = node.init;

        const isUseState =
          (callee.type === "Identifier" && callee.name === "useState") ||
          (callee.type === "MemberExpression" &&
            !callee.computed &&
            callee.property.type === "Identifier" &&
            callee.property.name === "useState");

        if (!isUseState) {
          return;
        }

        const [, setter] = node.id.elements;

        if (setter?.type === "Identifier") {
          stateSetters.add(setter.name);
        }
      },
      JSXAttribute(node) {
        if (
          node.name.type === "JSXIdentifier" &&
          node.name.name === "onScroll"
        ) {
          inOnScroll += 1;
        }
      },
      "JSXAttribute:exit"(node) {
        if (
          node.name.type === "JSXIdentifier" &&
          node.name.name === "onScroll"
        ) {
          inOnScroll -= 1;
        }
      },
      CallExpression(node) {
        if (inOnScroll === 0) {
          return;
        }

        if (
          node.callee.type === "Identifier" &&
          stateSetters.has(node.callee.name)
        ) {
          context.report({
            data: { setter: node.callee.name },
            messageId: "scrollState",
            node,
          });
        }
      },
    };
  },
});
