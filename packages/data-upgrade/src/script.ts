import { Node, parse } from 'acorn';
import { Meta2d } from '@meta2d/core';
import { isOldProp } from './props';
import { ReportField } from './report';

interface Replacement {
  start: number;
  end: number;
  text: string;
}

const isNode = (value: any): value is Node => !!value && typeof value.type === 'string' && typeof value.start === 'number';

/** 静态属性名：a.b 和 a['b'] 都返回 b，动态属性返回 undefined。 */
const propName = (node: any): string | undefined => {
  if (!node.computed) {
    return node.property.name;
  }
  return node.property.type === 'Literal' ? String(node.property.value) : undefined;
};

/** meta2d、context.meta2d、window.meta2d */
const isMeta2d = (node: any): boolean =>
  (node.type === 'Identifier' && node.name === 'meta2d') ||
  (node.type === 'MemberExpression' && propName(node) === 'meta2d');

/** meta2d.store */
const isStore = (node: any): boolean =>
  node.type === 'MemberExpression' && propName(node) === 'store' && isMeta2d(node.object);

/** meta2d.store.data */
const isStoreData = (node: any): boolean =>
  node.type === 'MemberExpression' && propName(node) === 'data' && isStore(node.object);

/**
 * 将 1.0 脚本中的接口迁移为 2.0 格式。
 * 按语法树定位后只替换对应片段，不影响注释、字符串和普通对象；没有对应接口的写入未转换清单，不做猜测。
 */
export function upgradeScript(script: string | undefined, report?: ReportField, field = 'script'): string | undefined {
  if (!script || typeof script !== 'string') {
    return script;
  }

  let ast: Node;
  try {
    ast = parse(script, { ecmaVersion: 'latest', allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true });
  } catch (error) {
    report?.(field, `脚本语法无法解析，保持原样：${error instanceof Error ? error.message : error}`);
    return script;
  }

  const replacements: Replacement[] = [];
  const unsupported = new Set<string>();
  const source = (node: any) => script.slice(node.start, node.end);
  const replace = (start: number, end: number, text: string) => replacements.push({ start, end, text });

  // setValue 的选项：history → record；doEvent 与 preventEvent 语义相反，需要取反
  const convertOptions = (options: any) => {
    if (options.type !== 'ObjectExpression') {
      unsupported.add('setValue 的选项不是对象字面量');
      return;
    }
    for (const prop of options.properties) {
      if (prop.type !== 'Property' || prop.computed) {
        continue;
      }
      const name = prop.key.name ?? prop.key.value;
      if (name === 'history') {
        prop.shorthand
          ? replace(prop.start, prop.end, 'record: history')
          : replace(prop.key.start, prop.key.end, 'record');
      } else if (name === 'doEvent') {
        const { value } = prop;
        if (value.type === 'Literal' && typeof value.value === 'boolean') {
          replace(prop.key.start, prop.key.end, 'preventEvent');
          replace(value.start, value.end, String(!value.value));
        } else if (prop.shorthand) {
          replace(prop.start, prop.end, 'preventEvent: !doEvent');
        } else {
          replace(prop.key.start, prop.key.end, 'preventEvent');
          replace(value.start, value.start, '!(');
          replace(value.end, value.end, ')');
        }
      }
    }
  };

  const convertCall = (node: any) => {
    const { callee } = node;
    if (callee.type !== 'MemberExpression') {
      return;
    }
    const name = propName(callee);
    if (name === 'setValue' && node.arguments[1]) {
      convertOptions(node.arguments[1]);
    }
    if (!isMeta2d(callee.object) || callee.computed || !name) {
      return;
    }
    if (name === 'data' && !node.arguments.length) {
      replace(callee.property.start, callee.property.end, 'getData');
    } else if (name === 'emit') {
      replace(callee.property.start, callee.property.end, 'emitter.emit');
    } else if (name === 'inactive' && !node.arguments.length) {
      replace(callee.property.start, callee.property.end, 'clearActive');
    } else if (name === 'delete' && node.arguments.length === 1) {
      replace(callee.property.start, callee.property.end, 'deletePens');
    } else if (!(name in Meta2d.prototype) && !['on', 'off', 'getMeta2dData'].includes(name)) {
      unsupported.add(`meta2d.${name}()`);
    }
  };

  /** 转换 meta2d.store 相关访问，返回 true 表示整个表达式已处理。 */
  const convertMember = (node: any, parent: any): boolean => {
    const name = propName(node);
    if (name === 'calculative') {
      unsupported.add('calculative');
      return false;
    }
    if (node.object.type === 'Identifier' && node.object.name === 'pen' && name && isOldProp(name)) {
      unsupported.add(`pen.${name}`);
      return false;
    }
    // 对 pens 赋值或删除在 2.0 中没有等价写法
    const isWrite =
      (parent?.type === 'AssignmentExpression' && parent.left === node) ||
      parent?.type === 'UpdateExpression' ||
      (parent?.type === 'UnaryExpression' && parent.operator === 'delete');

    if (isStoreData(node.object) && name === 'pens') {
      if (isWrite) {
        unsupported.add('修改 meta2d.store.data.pens');
      } else {
        // 2.0 打开图纸后会清空 data.pens，实时数据在 penMap 中
        replace(node.start, node.end, `Array.from(${source(node.object.object.object)}.penMap.values())`);
      }
      return true;
    }
    if (node.object.type === 'MemberExpression' && propName(node.object) === 'pens' && isStore(node.object.object)) {
      if (isWrite) {
        unsupported.add('修改 meta2d.store.pens');
        return true;
      }
      // meta2d.store.pens[id] → meta2d.penMap.get(id)，id 中可能还有需要转换的内容，因此只替换两侧
      const { object } = node;
      if (node.computed) {
        replace(object.object.object.end, node.property.start, '.penMap.get(');
        replace(node.property.end, node.end, ')');
      } else {
        replace(object.object.object.end, node.end, `.penMap.get(${JSON.stringify(name)})`);
      }
      return false;
    }
    if (isStore(node.object)) {
      const target = { data: 'data', active: 'activePens', emitter: 'emitter', options: 'options' }[name ?? ''];
      if (target) {
        replace(node.object.object.end, node.end, `.${target}`);
      } else if (name !== 'pens' || !(parent?.type === 'MemberExpression' && parent.object === node)) {
        unsupported.add(`meta2d.store.${name ?? '[...]'}`);
      }
    }
    return false;
  };

  const visit = (node: any, parent?: any) => {
    if (node.type === 'CallExpression') {
      convertCall(node);
    } else if (node.type === 'MemberExpression' && convertMember(node, parent)) {
      return;
    }
    for (const key of Object.keys(node)) {
      const child = node[key];
      // 简写属性的 key 与 value 是同一段代码，只访问一次
      if (node.type === 'Property' && node.shorthand && key === 'key') {
        continue;
      }
      if (Array.isArray(child)) {
        child.forEach((item) => isNode(item) && visit(item, node));
      } else if (isNode(child)) {
        visit(child, node);
      }
    }
  };
  visit(ast);

  if (unsupported.size) {
    report?.(field, `脚本使用了 2.0 不支持或有变化的内容，需手动修改：${[...unsupported].join('、')}`);
  }

  // 从后往前替换，避免位置偏移
  return replacements
    .sort((a, b) => b.start - a.start || b.end - a.end)
    .reduce((text, item) => text.slice(0, item.start) + item.text + text.slice(item.end), script);
}
