import { defineRule } from "@oxlint/plugins";

/** Require inline `onAccessibilityAction` handlers to inspect `actionName` instead of firing unconditionally. */
export const requireAccessibilityActionNameRule = defineRule({
  meta: {
    docs: {
      description:
        "Require inline onAccessibilityAction handlers to inspect event.nativeEvent.actionName.",
    },
    messages: {
      missingActionCheck:
        "Check `event.nativeEvent.actionName` inside `onAccessibilityAction` instead of running the action unconditionally for every accessibility event.",
    },
    type: "problem",
  },
  create(context) {
    return {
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
          expr.type !== "ArrowFunctionExpression" &&
          expr.type !== "FunctionExpression"
        ) {
          return;
        }

        const sourceText = context.sourceCode.getText(expr);

        if (expr.params.length === 0 || !/\bactionName\b/u.test(sourceText)) {
          context.report({
            messageId: "missingActionCheck",
            node: expr,
          });
        }
      },
    };
  },
});
