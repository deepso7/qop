import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

const NON_TEXT_CONTAINERS = new Set([
  "Animated.ScrollView",
  "Animated.View",
  "FlashList",
  "FlatList",
  "KeyboardAvoidingView",
  "Pressable",
  "SafeAreaView",
  "ScrollView",
  "SectionList",
  "View",
]);

const getJsxName = (name: ESTree.JSXTagNameExpression): string | null => {
  if (name.type === "JSXIdentifier") {
    return name.name;
  }

  if (
    name.type === "JSXMemberExpression" &&
    name.object.type === "JSXIdentifier" &&
    name.property.type === "JSXIdentifier"
  ) {
    return `${name.object.name}.${name.property.name}`;
  }

  return null;
};

const isRawTextLiteral = (node: ESTree.Literal): boolean =>
  node.value !== null &&
  node.value !== true &&
  node.value !== false &&
  !(node.value instanceof RegExp);

/** Reject raw text or string/number literals directly inside React Native container views. */
export const noRnRawTextRule = defineRule({
  meta: {
    docs: {
      description:
        "Disallow raw text or literal string/number children directly inside React Native layout containers.",
    },
    messages: {
      rawText:
        "Wrap text inside `<Text>` instead of placing raw text directly inside `<{{container}}>`.",
    },
    type: "problem",
  },
  create(context) {
    return {
      JSXElement(node) {
        const container = getJsxName(node.openingElement.name);

        if (!container || !NON_TEXT_CONTAINERS.has(container)) {
          return;
        }

        for (const child of node.children) {
          if (child.type === "JSXText" && child.value.trim().length > 0) {
            context.report({
              data: { container },
              messageId: "rawText",
              node: child,
            });
          } else if (
            child.type === "JSXExpressionContainer" &&
            ((child.expression.type === "Literal" &&
              isRawTextLiteral(child.expression)) ||
              child.expression.type === "TemplateLiteral")
          ) {
            context.report({
              data: { container },
              messageId: "rawText",
              node: child,
            });
          }
        }
      },
    };
  },
});
