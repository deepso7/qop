import { defineRule } from "@oxlint/plugins";
import type { ESTree } from "@oxlint/plugins";

type ExprKind =
  | "array-or-string"
  | "boolean"
  | "number-or-string"
  | "set-or-map"
  | "unknown"
  | { readonly props: ReadonlyMap<string, ExprKind> };

type TypeMap = Map<string, ESTree.TypeNode | ESTree.TSInterfaceBody>;

const ARITHMETIC_OPS = new Set(["%", "*", "**", "+", "-", "/"]);

const COMPARISON_OPS = new Set([
  "!=",
  "!==",
  "<",
  "<=",
  "==",
  "===",
  ">",
  ">=",
  "in",
  "instanceof",
]);

const SET_OR_MAP_TYPES = new Set(["Map", "ReadonlyMap", "ReadonlySet", "Set"]);

const ARRAY_LIKE_TYPES = new Set([
  "Array",
  "Float32Array",
  "Float64Array",
  "Int16Array",
  "Int32Array",
  "Int8Array",
  "ReadonlyArray",
  "Uint16Array",
  "Uint32Array",
  "Uint8Array",
  "Uint8ClampedArray",
]);

const isJsxNode = (node: ESTree.Node): boolean =>
  node.type === "JSXElement" || node.type === "JSXFragment";

const isObjectKind = (
  kind: ExprKind
): kind is { readonly props: ReadonlyMap<string, ExprKind> } =>
  kind !== "array-or-string" &&
  kind !== "boolean" &&
  kind !== "number-or-string" &&
  kind !== "set-or-map" &&
  kind !== "unknown";

const readStaticKey = (key: ESTree.Node, computed: boolean): string | null => {
  if (!computed && key.type === "Identifier") {
    return key.name;
  }

  if (key.type === "Literal" && key.raw?.startsWith('"')) {
    return String(key.value);
  }

  if (key.type === "Literal" && key.raw?.startsWith("'")) {
    return String(key.value);
  }

  return null;
};

const resolveMembersToKind = (
  members: readonly ESTree.TypeElement[],
  typeMap: TypeMap,
  seen: Set<string>
): ExprKind => {
  const props = new Map<string, ExprKind>();

  for (const member of members) {
    if (member.type !== "TSPropertySignature" || !member.typeAnnotation) {
      continue;
    }

    const key = readStaticKey(member.key, member.computed);

    if (key) {
      props.set(
        key,
        resolveTypeNode(member.typeAnnotation.typeAnnotation, typeMap, seen)
      );
    }
  }

  return { props };
};

const resolveTypeReference = (
  node: ESTree.TSTypeReference,
  typeMap: TypeMap,
  seen: Set<string>
): ExprKind => {
  if (node.typeName.type !== "Identifier") {
    return "unknown";
  }

  const { name } = node.typeName;

  if (SET_OR_MAP_TYPES.has(name)) {
    return "set-or-map";
  }

  if (ARRAY_LIKE_TYPES.has(name)) {
    return "array-or-string";
  }

  if (seen.has(name)) {
    return "unknown";
  }

  const target = typeMap.get(name);

  if (!target) {
    return "unknown";
  }

  const nextSeen = new Set(seen);
  nextSeen.add(name);

  if (target.type === "TSInterfaceBody") {
    return resolveMembersToKind(target.body, typeMap, nextSeen);
  }

  return resolveTypeNode(target, typeMap, nextSeen);
};

const resolveUnionType = (
  node: ESTree.TSUnionType,
  typeMap: TypeMap,
  seen: Set<string>
): ExprKind => {
  const nonNullish: ExprKind[] = [];

  for (const member of node.types) {
    if (
      member.type === "TSNullKeyword" ||
      member.type === "TSUndefinedKeyword" ||
      member.type === "TSVoidKeyword"
    ) {
      continue;
    }

    const resolved = resolveTypeNode(member, typeMap, seen);

    if (resolved === "number-or-string") {
      return "number-or-string";
    }

    nonNullish.push(resolved);
  }

  const [first] = nonNullish;

  if (!first) {
    return "unknown";
  }

  if (nonNullish.every((item) => item === first)) {
    return first;
  }

  return "unknown";
};

const resolveLiteralType = (node: ESTree.TSLiteralType): ExprKind => {
  if (node.literal.type === "Literal") {
    if (node.literal.value === true || node.literal.value === false) {
      return "boolean";
    }

    if (node.literal.value === null) {
      return "unknown";
    }

    return "number-or-string";
  }

  if (node.literal.type === "UnaryExpression") {
    return "number-or-string";
  }

  return "unknown";
};

const resolveTypeNode = (
  node: ESTree.TypeNode | undefined,
  typeMap: TypeMap,
  seen = new Set<string>()
): ExprKind => {
  if (!node) {
    return "unknown";
  }

  if (
    node.type === "TSNumberKeyword" ||
    node.type === "TSStringKeyword" ||
    node.type === "TSBigIntKeyword" ||
    node.type === "TSTemplateLiteralType"
  ) {
    return "number-or-string";
  }

  if (node.type === "TSBooleanKeyword") {
    return "boolean";
  }

  if (node.type === "TSLiteralType") {
    return resolveLiteralType(node);
  }

  if (node.type === "TSArrayType" || node.type === "TSTupleType") {
    return "array-or-string";
  }

  if (node.type === "TSParenthesizedType") {
    return resolveTypeNode(node.typeAnnotation, typeMap, seen);
  }

  if (node.type === "TSTypeLiteral") {
    return resolveMembersToKind(node.members, typeMap, seen);
  }

  if (node.type === "TSTypeReference") {
    return resolveTypeReference(node, typeMap, seen);
  }

  if (node.type === "TSUnionType") {
    return resolveUnionType(node, typeMap, seen);
  }

  if (node.type === "TSIntersectionType") {
    const merged = new Map<string, ExprKind>();

    for (const part of node.types) {
      const partKind = resolveTypeNode(part, typeMap, seen);

      if (isObjectKind(partKind)) {
        for (const [k, v] of partKind.props) {
          merged.set(k, v);
        }
      }
    }

    return merged.size > 0 ? { props: merged } : "unknown";
  }

  return "unknown";
};

const lookupBinding = (
  name: string,
  scopes: readonly Map<string, ExprKind>[]
): ExprKind => {
  for (let i = scopes.length - 1; i >= 0; i -= 1) {
    const found = scopes[i]?.get(name);

    if (found !== undefined) {
      return found;
    }
  }

  return "unknown";
};

const resolveObjectExpression = (
  node: ESTree.ObjectExpression,
  scopes: readonly Map<string, ExprKind>[],
  typeMap: TypeMap
): ExprKind => {
  const props = new Map<string, ExprKind>();

  for (const prop of node.properties) {
    if (prop.type !== "Property") {
      continue;
    }

    const key = readStaticKey(prop.key, prop.computed);

    if (key) {
      props.set(key, resolveExprKind(prop.value, scopes, typeMap));
    }
  }

  return { props };
};

const resolveMemberKind = (
  node: ESTree.MemberExpression,
  scopes: readonly Map<string, ExprKind>[],
  typeMap: TypeMap
): ExprKind => {
  if (node.computed || node.property.type !== "Identifier") {
    return "unknown";
  }

  const propName = node.property.name;
  const objKind = resolveExprKind(node.object, scopes, typeMap);

  if (isObjectKind(objKind)) {
    return objKind.props.get(propName) ?? "unknown";
  }

  if (propName === "size" && objKind === "set-or-map") {
    return "number-or-string";
  }

  if (
    propName === "length" &&
    (objKind === "array-or-string" ||
      objKind === "number-or-string" ||
      objKind === "unknown")
  ) {
    return "number-or-string";
  }

  return "unknown";
};

const resolveCallKind = (node: ESTree.CallExpression): ExprKind => {
  if (node.callee.type !== "Identifier") {
    return "unknown";
  }

  const { name } = node.callee;

  if (
    name === "Number" ||
    name === "String" ||
    name === "parseInt" ||
    name === "parseFloat"
  ) {
    return "number-or-string";
  }

  if (name === "Boolean") {
    return "boolean";
  }

  return "unknown";
};

const resolveNewKind = (node: ESTree.NewExpression): ExprKind => {
  if (node.callee.type !== "Identifier") {
    return "unknown";
  }

  const { name } = node.callee;

  if (name === "Set" || name === "Map") {
    return "set-or-map";
  }

  if (name === "Array" || name === "String") {
    return "array-or-string";
  }

  if (name === "Number") {
    return "number-or-string";
  }

  return "unknown";
};

const resolveLiteralExprKind = (node: ESTree.Literal): ExprKind => {
  if (node.value === true || node.value === false) {
    return "boolean";
  }

  if (node.value === null || node.value instanceof RegExp) {
    return "unknown";
  }

  return "number-or-string";
};

const resolveBinaryKind = (node: ESTree.BinaryExpression): ExprKind => {
  if (ARITHMETIC_OPS.has(node.operator)) {
    return "number-or-string";
  }

  if (COMPARISON_OPS.has(node.operator)) {
    return "boolean";
  }

  return "unknown";
};

const resolveUnaryKind = (node: ESTree.UnaryExpression): ExprKind => {
  if (node.operator === "!") {
    return "boolean";
  }

  if (
    node.operator === "+" ||
    node.operator === "-" ||
    node.operator === "~" ||
    node.operator === "typeof"
  ) {
    return "number-or-string";
  }

  return "unknown";
};

const resolveSimpleExprKind = (
  node: ESTree.Expression | ESTree.PrivateIdentifier
): ExprKind | null => {
  if (node.type === "Literal") {
    return resolveLiteralExprKind(node);
  }

  if (node.type === "TemplateLiteral") {
    return "number-or-string";
  }

  if (node.type === "ArrayExpression") {
    return "array-or-string";
  }

  if (node.type === "NewExpression") {
    return resolveNewKind(node);
  }

  if (node.type === "CallExpression") {
    return resolveCallKind(node);
  }

  if (node.type === "BinaryExpression") {
    return resolveBinaryKind(node);
  }

  if (node.type === "UnaryExpression") {
    return resolveUnaryKind(node);
  }

  return null;
};

const resolveExprKind = (
  node: ESTree.Expression | ESTree.PrivateIdentifier | undefined,
  scopes: readonly Map<string, ExprKind>[],
  typeMap: TypeMap
): ExprKind => {
  if (!node) {
    return "unknown";
  }

  if (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSTypeAssertion"
  ) {
    const annotated = resolveTypeNode(node.typeAnnotation, typeMap);

    return annotated === "unknown"
      ? resolveExprKind(node.expression, scopes, typeMap)
      : annotated;
  }

  if (node.type === "TSNonNullExpression" || node.type === "ChainExpression") {
    return resolveExprKind(node.expression, scopes, typeMap);
  }

  const simple = resolveSimpleExprKind(node);

  if (simple !== null) {
    return simple;
  }

  if (node.type === "ObjectExpression") {
    return resolveObjectExpression(node, scopes, typeMap);
  }

  if (node.type === "LogicalExpression") {
    const leftKind = resolveExprKind(node.left, scopes, typeMap);
    const rightKind = resolveExprKind(node.right, scopes, typeMap);

    return leftKind === "number-or-string" || rightKind === "number-or-string"
      ? "number-or-string"
      : "unknown";
  }

  if (node.type === "Identifier") {
    return lookupBinding(node.name, scopes);
  }

  if (node.type === "MemberExpression") {
    return resolveMemberKind(node, scopes, typeMap);
  }

  return "unknown";
};

const bindPattern = (
  pattern: ESTree.Node | null | undefined,
  kind: ExprKind,
  scope: Map<string, ExprKind>,
  scopes: readonly Map<string, ExprKind>[],
  typeMap: TypeMap
): void => {
  if (!pattern) {
    return;
  }

  if (pattern.type === "Identifier") {
    const annotated = pattern.typeAnnotation
      ? resolveTypeNode(pattern.typeAnnotation.typeAnnotation, typeMap)
      : "unknown";

    scope.set(pattern.name, annotated === "unknown" ? kind : annotated);

    return;
  }

  if (pattern.type === "AssignmentPattern") {
    const fallbackKind =
      kind === "unknown"
        ? resolveExprKind(pattern.right, scopes, typeMap)
        : kind;

    bindPattern(pattern.left, fallbackKind, scope, scopes, typeMap);

    return;
  }

  if (pattern.type === "ObjectPattern") {
    const annotated = pattern.typeAnnotation
      ? resolveTypeNode(pattern.typeAnnotation.typeAnnotation, typeMap)
      : "unknown";

    const objKind = annotated === "unknown" ? kind : annotated;

    for (const prop of pattern.properties) {
      if (prop.type !== "Property") {
        continue;
      }

      const key = readStaticKey(prop.key, prop.computed);

      const propKind =
        key && isObjectKind(objKind)
          ? (objKind.props.get(key) ?? "unknown")
          : "unknown";

      bindPattern(prop.value, propKind, scope, scopes, typeMap);
    }
  }
};

const registerTypeDeclaration = (
  stmt: ESTree.Statement | ESTree.ModuleDeclaration,
  typeMap: TypeMap
): void => {
  const decl =
    stmt.type === "ExportNamedDeclaration" && stmt.declaration
      ? stmt.declaration
      : stmt;

  if (decl.type === "TSInterfaceDeclaration") {
    typeMap.set(decl.id.name, decl.body);
  } else if (decl.type === "TSTypeAliasDeclaration") {
    typeMap.set(decl.id.name, decl.typeAnnotation);
  }
};

/** Reject `{expr && <JSX/>}` in React Native when `expr` evaluates to a number or string by syntax or local type annotation. */
export const noRnFalsyAndRule = defineRule({
  meta: {
    docs: {
      description:
        "Disallow numeric or string left operands in JSX `&&` expressions in React Native.",
    },
    messages: {
      leakedFalsy:
        'Use a boolean comparison or ternary (`cond ? <View /> : null`) so `0` or `""` cannot leak into React Native outside `<Text>`.',
    },
    type: "problem",
  },
  create(context) {
    const typeMap: TypeMap = new Map();
    const scopes: Map<string, ExprKind>[] = [new Map()];

    const pushScope = () => {
      scopes.push(new Map());
    };

    const popScope = () => {
      scopes.pop();
    };

    const enterFn = (
      node:
        | ESTree.ArrowFunctionExpression
        | ESTree.FunctionDeclaration
        | ESTree.FunctionExpression
    ) => {
      const scope = new Map<string, ExprKind>();
      scopes.push(scope);

      for (const param of node.params) {
        bindPattern(param, "unknown", scope, scopes, typeMap);
      }
    };

    return {
      Program(node) {
        for (const stmt of node.body) {
          registerTypeDeclaration(stmt, typeMap);
        }
      },
      TSInterfaceDeclaration(node) {
        typeMap.set(node.id.name, node.body);
      },
      TSTypeAliasDeclaration(node) {
        typeMap.set(node.id.name, node.typeAnnotation);
      },
      BlockStatement: pushScope,
      "BlockStatement:exit": popScope,
      ArrowFunctionExpression: enterFn,
      "ArrowFunctionExpression:exit": popScope,
      FunctionDeclaration: enterFn,
      "FunctionDeclaration:exit": popScope,
      FunctionExpression: enterFn,
      "FunctionExpression:exit": popScope,
      VariableDeclarator(node) {
        const currentScope = scopes.at(-1);

        if (!currentScope) {
          return;
        }

        const initKind = resolveExprKind(
          node.init ?? undefined,
          scopes,
          typeMap
        );

        bindPattern(node.id, initKind, currentScope, scopes, typeMap);
      },
      JSXExpressionContainer(node) {
        if (
          node.parent?.type !== "JSXElement" &&
          node.parent?.type !== "JSXFragment"
        ) {
          return;
        }

        const expr = node.expression;

        if (expr.type !== "LogicalExpression" || expr.operator !== "&&") {
          return;
        }

        if (
          !isJsxNode(expr.right) ||
          resolveExprKind(expr.left, scopes, typeMap) !== "number-or-string"
        ) {
          return;
        }

        context.report({
          messageId: "leakedFalsy",
          node: expr,
        });
      },
    };
  },
});
