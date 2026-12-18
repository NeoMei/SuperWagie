import { isReactiveAssign, type ASTNode, type ElementNode } from '@openuidev/lang-core';
import { z } from 'zod';

import type { ExtensionBlocks } from './catalog';

type ElementProp = ElementNode['props'][string];

const astKind = z.enum([
  'Comp', 'Ref', 'StateRef', 'RuntimeRef', 'BinOp', 'UnaryOp', 'Ternary', 'Member', 'Index',
  'Assign', 'Str', 'Num', 'Bool', 'Null', 'Arr', 'Obj', 'Ph',
] satisfies ASTNode['k'][]);

const plainObject = z.looseObject({});

const elementNodeSchema = z.object({
  type: z.literal('element'),
  typeName: z.string(),
  props: plainObject,
  partial: z.boolean(),
  hasDynamicProps: z.boolean().optional(),
  statementId: z.string().optional(),
});

function parseElementNode(value: ElementProp): ElementNode | null {
  const parsed = elementNodeSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function isDynamic(value: ElementProp, stepsAreData: boolean): boolean {
  if (Array.isArray(value)) return value.some((item) => isDynamic(item, stepsAreData));
  const record = plainObject.safeParse(value);
  if (!record.success) return false;
  if (astKind.safeParse(record.data.k).success) return true;
  const element = parseElementNode(value);
  if (element) return stepsAreData || (element.hasDynamicProps ?? Object.values(element.props).some((prop) => isDynamic(prop, false)));
  if (stepsAreData ? isReactiveAssign(record.data) : 'steps' in record.data && Array.isArray(record.data.steps)) return true;
  return Object.values(record.data).some((item) => isDynamic(item, stepsAreData));
}

export function protectLiteralExtensionArgs(root: ElementNode, extensions: ExtensionBlocks): ElementNode {
  if (!root.hasDynamicProps || !extensions.size) return root;
  const jsonArgs = extensions.get(root.typeName)?.jsonArgs;
  const props = Object.fromEntries(Object.entries(root.props).map(([name, value]) => [
    name,
    jsonArgs?.includes(name) && isDynamic(value, false) && !isDynamic(value, true)
      ? JSON.stringify(value)
      : protectChildren(value, extensions),
  ]));
  if (Object.entries(props).every(([name, value]) => value === root.props[name])) return root;
  return { ...root, props, hasDynamicProps: Object.values(props).some((value) => isDynamic(value, false)) };
}

function protectChildren(value: ElementProp, extensions: ExtensionBlocks): ElementProp {
  const element = parseElementNode(value);
  if (element) return protectLiteralExtensionArgs(element, extensions);
  if (!Array.isArray(value)) return value;
  const items = value.map((item) => protectChildren(item, extensions));
  return items.every((item, index) => item === value[index]) ? value : items;
}
