import { Pen, setElemImg, setElemPosition } from '../pen';
import { Point } from '../point';
import { deepClone, getter, makeSafeFn } from '../utils';
import { rectangle } from './rectangle';

/**
 * 动态组件（Dynamic Component）
 *
 * 允许在运行时以「原生 JS 代码字符串」定义新的图元组件（通常由 AI 生成），
 * 定义随图纸保存在 data.dynamicComponents 中，open 时自动注册，无需改动引擎代码或重新打包。
 *
 * 渲染模式：
 * - canvas：在画布上绘制（draw(ctx, c)），坐标原点已平移到图元左上角，单位为画布像素（已乘缩放）
 * - dom：引擎创建一个随图元定位/缩放的容器 div，组件在 mount(el, c) 中自行创建 DOM
 *
 * 组件代码约定（函数体，必须 return 组件对象）：
 *   // 可用参数：meta2d（当前实例）、helpers（工具函数）
 *   return {
 *     setup(c) {},              // 可选：每个图元实例初始化一次，可在 c.state 上保存状态
 *     draw(ctx, c) {},          // canvas 模式必填
 *     mount(el, c) {},          // dom 模式必填
 *     update(c, changed) {},    // 可选：属性变化（setValue / 数据绑定 / 属性面板）
 *     resize(c) {},             // 可选：尺寸 / 缩放变化
 *     destroy(c) {},            // 可选：销毁时清理定时器、事件监听等
 *     onClick(c, e) {}, onMouseEnter(c, e) {}, onMouseLeave(c, e) {},
 *     onMouseDown(c, e) {}, onMouseUp(c, e) {}, onMouseMove(c, e) {}, // 可选：仅预览（锁定）态触发，e 为相对图元左上角的坐标
 *   };
 *
 * 上下文 c：pen / props（声明属性 + 默认值合并结果）/ style / width / height / scale / locked /
 *   state / el / time / meta2d / helpers / setProps(values) / emit(eventName, data) / render()
 */

export type DynamicComponentMode = 'canvas' | 'dom';

export type DynamicComponentPropType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'color'
  | 'select'
  | 'slider'
  | 'json'
  | 'code'
  | 'date';

export interface DynamicComponentProp {
  /** 图元属性名（setValue / 数据绑定 / 属性面板使用的 key），推荐扁平驼峰命名 */
  key: string;
  /** 属性面板显示名 */
  label: string;
  type: DynamicComponentPropType;
  default?: any;
  description?: string;
  /** select 类型选项 */
  options?: { label: string; value: any }[];
  min?: number;
  max?: number;
  step?: number;
  /** 是否允许绑定数据点位，未设置时 json/code 以外的类型默认可绑定 */
  bindable?: boolean;
  /** code 类型使用的语言，默认 javascript */
  language?: 'javascript' | 'json' | 'markdown';
}

export interface DynamicComponentEvent {
  /** 事件名，通过 c.emit(name, data) 触发；可在图元事件中配置同名事件 */
  name: string;
  label: string;
  description?: string;
}

export interface DynamicComponentDef {
  /** 组件名，即图元的 pen.name，全局唯一 */
  name: string;
  /** 中文显示名 */
  title: string;
  description?: string;
  mode: DynamicComponentMode;
  /** 组件代码（函数体字符串，必须 return 组件对象） */
  code: string;
  props?: DynamicComponentProp[];
  events?: DynamicComponentEvent[];
  /** 默认宽高 */
  width?: number;
  height?: number;
  /** canvas 模式持续重绘：true 为 30fps，数字为指定帧率（1-60） */
  animate?: boolean | number;
  /** canvas 模式是否先绘制基础矩形（background / color / borderRadius 等通用样式），默认 true */
  baseShape?: boolean;
  version?: number;
  createdAt?: number;
  updatedAt?: number;
}

export interface DynamicComponentError {
  name: string;
  phase: string;
  message: string;
  penId?: string;
  time: number;
}

export interface DynamicComponentModule {
  setup?: (c: DynamicComponentContext) => void;
  draw?: (ctx: CanvasRenderingContext2D, c: DynamicComponentContext) => void;
  mount?: (el: HTMLElement, c: DynamicComponentContext) => void;
  update?: (c: DynamicComponentContext, changed: Record<string, any>) => void;
  resize?: (c: DynamicComponentContext) => void;
  destroy?: (c: DynamicComponentContext) => void;
  onClick?: (c: DynamicComponentContext, e: Point) => void;
  onMouseEnter?: (c: DynamicComponentContext, e: Point) => void;
  onMouseLeave?: (c: DynamicComponentContext, e: Point) => void;
  onMouseDown?: (c: DynamicComponentContext, e: Point) => void;
  onMouseUp?: (c: DynamicComponentContext, e: Point) => void;
  onMouseMove?: (c: DynamicComponentContext, e: Point) => void;
}

export interface DynamicComponentContext {
  readonly pen: Pen;
  readonly props: Record<string, any>;
  readonly style: Record<string, any>;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly locked: boolean;
  readonly time: number;
  readonly meta2d: any;
  readonly el?: HTMLElement;
  readonly helpers: typeof dynamicHelpers;
  state: Record<string, any>;
  setProps: (values: Record<string, any>) => void;
  emit: (eventName: string, data?: any) => void;
  render: () => void;
}

interface DynamicInstance {
  def: DynamicComponentDef;
  mod?: DynamicComponentModule;
  ctx: DynamicComponentContext;
  state: Record<string, any>;
  wrapper?: HTMLElement;
  el?: HTMLElement;
  changed?: Record<string, any>;
  lastFrame?: number;
  error?: string;
}

const NAME_REG = /^[A-Za-z][A-Za-z0-9_]{1,63}$/;
const PROP_TYPES: DynamicComponentPropType[] = [
  'string',
  'number',
  'boolean',
  'color',
  'select',
  'slider',
  'json',
  'code',
  'date',
];
const MODULE_HOOKS = [
  'setup',
  'draw',
  'mount',
  'update',
  'resize',
  'destroy',
  'onClick',
  'onMouseEnter',
  'onMouseLeave',
  'onMouseDown',
  'onMouseUp',
  'onMouseMove',
];
/** 组件属性不得覆盖的引擎保留字段 */
const RESERVED_KEYS = new Set([
  'id',
  'name',
  'x',
  'y',
  'width',
  'height',
  'type',
  'children',
  'parentId',
  'calculative',
  'events',
  'realTimes',
  'props',
  'anchors',
  'rotate',
  'visible',
  'locked',
]);

/** 已注册为动态组件分发器的组件名（与内置图元区分，避免覆盖内置图元） */
export const dynamicComponentNames = new Set<string>();

/** 编译缓存：定义对象变化（更新 / 重新打开图纸）即重新编译 */
const compiledCache = new WeakMap<
  DynamicComponentDef,
  { mod?: DynamicComponentModule; error?: string; allowScript: boolean }
>();

/** 运行时错误：按 store 隔离，name → 最近一次错误 */
const errorStore = new WeakMap<object, Record<string, DynamicComponentError>>();

/** 提供给组件代码使用的工具函数 */
export const dynamicHelpers = {
  clamp(v: number, min: number, max: number) {
    return Math.min(max, Math.max(min, v));
  },
  lerp(a: number, b: number, t: number) {
    return a + (b - a) * t;
  },
  toNumber(v: any, fallback = 0) {
    const n = typeof v === 'number' ? v : parseFloat(v);
    return Number.isFinite(n) ? n : fallback;
  },
  formatNumber(v: any, decimals = 0) {
    const n = typeof v === 'number' ? v : parseFloat(v);
    return Number.isFinite(n) ? n.toFixed(decimals) : String(v ?? '');
  },
  /** #rgb / #rrggbb → rgba(r,g,b,a)；其他格式原样返回 */
  alpha(color: string, a: number) {
    if (typeof color !== 'string' || color[0] !== '#') {
      return color;
    }
    let hex = color.slice(1);
    if (hex.length === 3) {
      hex = hex
        .split('')
        .map((ch) => ch + ch)
        .join('');
    }
    if (hex.length < 6) {
      return color;
    }
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${a})`;
  },
  easeOutCubic(t: number) {
    return 1 - Math.pow(1 - t, 3);
  },
  easeInOutQuad(t: number) {
    return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
  },
  roundRect(
    ctx: CanvasRenderingContext2D | Path2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number
  ) {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  },
};

/* ---------------------------------------------------------------- 定义校验 */

/** 校验并规范化组件定义，返回错误列表（为空表示合法） */
export function validateDynamicComponentDef(def: DynamicComponentDef): {
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!def || typeof def !== 'object') {
    return { errors: ['组件定义必须是对象'], warnings };
  }
  if (!def.name || !NAME_REG.test(def.name)) {
    errors.push(
      `name「${def.name}」不合法：必须以字母开头，只能包含字母、数字、下划线，长度 2-64`
    );
  }
  if (!def.title) {
    warnings.push('缺少 title，将使用 name 作为显示名');
  }
  if (def.mode !== 'canvas' && def.mode !== 'dom') {
    errors.push(`mode 必须是 canvas 或 dom，当前为「${def.mode}」`);
  }
  if (!def.code || typeof def.code !== 'string') {
    errors.push('code 不能为空');
  }
  const keys = new Set<string>();
  (def.props || []).forEach((prop, i) => {
    if (!prop || !prop.key) {
      errors.push(`props[${i}] 缺少 key`);
      return;
    }
    if (keys.has(prop.key)) {
      errors.push(`属性 key「${prop.key}」重复`);
    }
    keys.add(prop.key);
    if (RESERVED_KEYS.has(prop.key.split('.')[0])) {
      errors.push(`属性 key「${prop.key}」与引擎保留字段冲突`);
    }
    if (!PROP_TYPES.includes(prop.type)) {
      errors.push(
        `属性「${prop.key}」类型「${prop.type}」不支持，可选：${PROP_TYPES.join('/')}`
      );
    }
    if (prop.type === 'select' && !prop.options?.length) {
      errors.push(`select 属性「${prop.key}」必须提供 options`);
    }
    if (!prop.label) {
      warnings.push(`属性「${prop.key}」缺少 label`);
    }
  });
  const eventNames = new Set<string>();
  (def.events || []).forEach((event, i) => {
    if (!event?.name) {
      errors.push(`events[${i}] 缺少 name`);
      return;
    }
    if (eventNames.has(event.name)) {
      errors.push(`事件「${event.name}」重复`);
    }
    eventNames.add(event.name);
  });
  if (
    def.animate !== undefined &&
    typeof def.animate !== 'boolean' &&
    typeof def.animate !== 'number'
  ) {
    errors.push('animate 必须是 boolean 或 number');
  }
  return { errors, warnings };
}

/* ---------------------------------------------------------------- 编译 */

export function compileDynamicComponent(
  def: DynamicComponentDef,
  meta2d: any
): { mod?: DynamicComponentModule; error?: string } {
  const allowScript = !!meta2d?.store?.options?.allowScript;
  const cached = compiledCache.get(def);
  if (cached && cached.allowScript === allowScript) {
    return cached;
  }
  let result: { mod?: DynamicComponentModule; error?: string };
  if (!allowScript) {
    result = { error: '当前图纸未开启脚本执行（allowScript），动态组件无法运行' };
  } else {
    try {
      const factory = makeSafeFn(meta2d.store.options, 'meta2d', 'helpers', def.code);
      const mod = factory(meta2d, dynamicHelpers);
      result = checkModule(def, mod);
    } catch (e) {
      result = { error: `代码编译失败：${errorMessage(e)}` };
    }
  }
  compiledCache.set(def, { ...result, allowScript });
  return result;
}

function checkModule(
  def: DynamicComponentDef,
  mod: any
): { mod?: DynamicComponentModule; error?: string } {
  if (!mod || typeof mod !== 'object') {
    return { error: '组件代码必须 return 一个对象，例如 return { draw(ctx, c) {} }' };
  }
  for (const key of Object.keys(mod)) {
    if (MODULE_HOOKS.includes(key) && typeof mod[key] !== 'function') {
      return { error: `组件对象的 ${key} 必须是函数` };
    }
  }
  if (def.mode === 'canvas' && typeof mod.draw !== 'function') {
    return { error: 'canvas 模式的组件必须提供 draw(ctx, c) 函数' };
  }
  if (def.mode === 'dom' && typeof mod.mount !== 'function') {
    return { error: 'dom 模式的组件必须提供 mount(el, c) 函数' };
  }
  return { mod };
}

/* ---------------------------------------------------------------- 错误记录 */

function errorMessage(e: any) {
  if (!e) {
    return '未知错误';
  }
  return e.message || String(e);
}

function getStore(pen: Pen) {
  return pen.calculative?.canvas?.store;
}

export function recordDynamicError(
  store: any,
  name: string,
  phase: string,
  e: any,
  penId?: string
) {
  if (!store) {
    return;
  }
  let map = errorStore.get(store);
  if (!map) {
    map = {};
    errorStore.set(store, map);
  }
  const message = errorMessage(e);
  const prev = map[name];
  map[name] = { name, phase, message, penId, time: Date.now() };
  if (!prev || prev.message !== message) {
    console.warn(`[meta2d] 动态组件 ${name} ${phase} 出错：`, e);
  }
}

export function getDynamicErrors(
  store: any,
  name?: string
): DynamicComponentError[] {
  const map = errorStore.get(store) || {};
  if (name) {
    return map[name] ? [map[name]] : [];
  }
  return Object.values(map);
}

export function clearDynamicErrors(store: any, name?: string) {
  const map = errorStore.get(store);
  if (!map) {
    return;
  }
  if (name) {
    delete map[name];
  } else {
    errorStore.delete(store);
  }
}

/* ---------------------------------------------------------------- 属性 */

export function getDynamicDef(pen: Pen): DynamicComponentDef | undefined {
  return getStore(pen)?.data?.dynamicComponents?.[pen.name];
}

/** 声明属性的当前值（图元值优先，缺省使用默认值） */
export function resolveDynamicProps(
  pen: Pen,
  def: DynamicComponentDef
): Record<string, any> {
  const props: Record<string, any> = {};
  for (const prop of def.props || []) {
    const value = getter(pen, prop.key);
    props[prop.key] = value === undefined ? prop.default : value;
  }
  return props;
}

/** 根据定义生成默认图元数据（含默认属性值与可绑定属性 realTimes） */
export function createDynamicPenData(
  def: DynamicComponentDef,
  overrides: Record<string, any> = {}
): Pen {
  const pen: any = {
    name: def.name,
    width: def.width || 200,
    height: def.height || 120,
  };
  for (const prop of def.props || []) {
    if (prop.default !== undefined && !prop.key.includes('.')) {
      pen[prop.key] = deepClone(prop.default);
    }
  }
  const realTimes = (def.props || [])
    .filter((prop) => isBindable(prop))
    .map((prop) => ({
      label: prop.label || prop.key,
      key: prop.key,
      type: realTimeType(prop.type),
    }));
  if (realTimes.length) {
    pen.realTimes = realTimes;
  }
  return Object.assign(pen, overrides);
}

function isBindable(prop: DynamicComponentProp) {
  if (prop.bindable !== undefined) {
    return prop.bindable;
  }
  return prop.type !== 'code' && prop.type !== 'json';
}

function realTimeType(type: DynamicComponentPropType) {
  switch (type) {
    case 'number':
    case 'slider':
      return 'number';
    case 'boolean':
      return 'bool';
    case 'color':
      return 'color';
    default:
      return 'string';
  }
}

/* ---------------------------------------------------------------- 实例 */

function getMeta2d(pen: Pen) {
  return pen.calculative?.canvas?.parent;
}

function createContext(pen: Pen, inst: DynamicInstance): DynamicComponentContext {
  return {
    get pen() {
      return pen;
    },
    get props() {
      return resolveDynamicProps(pen, inst.def);
    },
    get style() {
      const calc: any = pen.calculative;
      const scale = calc.canvas.store.data.scale;
      return {
        color: calc.color ?? pen.color,
        background: calc.background ?? pen.background,
        textColor: calc.textColor ?? pen.textColor ?? calc.color ?? pen.color,
        fontSize: (calc.fontSize ?? pen.fontSize ?? 12) * (calc.fontSize ? 1 : scale),
        fontFamily: calc.fontFamily ?? pen.fontFamily ?? 'Arial',
        fontWeight: calc.fontWeight ?? pen.fontWeight ?? 'normal',
        lineWidth: calc.lineWidth ?? pen.lineWidth ?? 1,
        globalAlpha: calc.globalAlpha ?? pen.globalAlpha ?? 1,
      };
    },
    get width() {
      return pen.calculative.worldRect.width;
    },
    get height() {
      return pen.calculative.worldRect.height;
    },
    get scale() {
      return pen.calculative.canvas.store.data.scale;
    },
    get locked() {
      return !!pen.calculative.canvas.store.data.locked;
    },
    get time() {
      return performance.now();
    },
    get meta2d() {
      return getMeta2d(pen);
    },
    get el() {
      return inst.el;
    },
    helpers: dynamicHelpers,
    state: inst.state,
    setProps(values: Record<string, any>) {
      if (!values || typeof values !== 'object') {
        return;
      }
      getMeta2d(pen)?.setValue({ ...values, id: pen.id }, { render: true });
    },
    emit(eventName: string, data?: any) {
      getMeta2d(pen)?.triggerPenEvent?.(pen, eventName, data);
    },
    render() {
      pen.calculative.canvas?.render();
    },
  };
}

function callHook(pen: Pen, inst: DynamicInstance, hook: string, ...args: any[]) {
  const fn = inst.mod?.[hook];
  if (!fn) {
    return;
  }
  try {
    return fn.apply(inst.mod, args);
  } catch (e) {
    inst.error = `${hook} 执行出错：${errorMessage(e)}`;
    recordDynamicError(getStore(pen), inst.def.name, hook, e, pen.id);
  }
}

/**
 * 实例挂在 calculative.dynamic 上，且必须不可枚举：
 * 历史记录 / 复制会 deepClone(pen, true) 连同 calculative 一起拷贝，实例上下文引用了 pen 本身，可枚举会造成循环递归
 */
function setInstance(pen: Pen, inst: DynamicInstance | undefined) {
  Object.defineProperty(pen.calculative, 'dynamic', {
    value: inst,
    writable: true,
    configurable: true,
    enumerable: false,
  });
}

/** 获取（必要时创建 / 重建）图元的组件实例；定义缺失时返回 undefined */
function ensureInstance(pen: Pen): DynamicInstance | undefined {
  const calc: any = pen.calculative;
  if (!calc?.canvas) {
    return;
  }
  const def = getDynamicDef(pen);
  let inst: DynamicInstance = calc.dynamic;
  if (inst && inst.def !== def) {
    // 定义被更新或删除：销毁旧实例
    destroyInstance(pen);
    inst = undefined;
  }
  if (!def) {
    return;
  }
  if (inst) {
    return inst;
  }
  inst = { def, state: {} } as DynamicInstance;
  inst.ctx = createContext(pen, inst);
  setInstance(pen, inst);

  const { mod, error } = compileDynamicComponent(def, getMeta2d(pen));
  inst.mod = mod;
  inst.error = error;
  if (error) {
    recordDynamicError(calc.canvas.store, def.name, 'compile', error, pen.id);
  }

  if (def.mode === 'dom') {
    mountDom(pen, inst);
  }
  if (mod) {
    callHook(pen, inst, 'setup', inst.ctx);
    if (def.mode === 'dom' && inst.el && !inst.error) {
      callHook(pen, inst, 'mount', inst.el, inst.ctx);
    }
  }
  if (inst.error && inst.el) {
    renderDomError(inst.el, def, inst.error);
  }
  if (def.mode === 'canvas' && def.animate) {
    animatedPens.add(pen);
    startTicker();
  }
  return inst;
}

function destroyInstance(pen: Pen) {
  const calc: any = pen.calculative;
  const inst: DynamicInstance = calc?.dynamic;
  if (!inst) {
    return;
  }
  callHook(pen, inst, 'destroy', inst.ctx);
  inst.wrapper?.remove();
  animatedPens.delete(pen);
  setInstance(pen, undefined);
  if (inst.wrapper && calc.singleton?.div === inst.wrapper) {
    calc.singleton.div = undefined;
  }
}

function mountDom(pen: Pen, inst: DynamicInstance) {
  const calc: any = pen.calculative;
  const parent = calc.canvas.externalElements?.parentElement;
  if (!parent) {
    return;
  }
  const wrapper = document.createElement('div');
  wrapper.style.position = 'absolute';
  wrapper.style.outline = 'none';
  wrapper.style.left = '-9999px';
  wrapper.style.top = '-9999px';
  wrapper.style.overflow = 'hidden';
  wrapper.dataset.dynamicComponent = inst.def.name;
  const el = document.createElement('div');
  el.style.width = '100%';
  el.style.height = '100%';
  el.style.position = 'relative';
  el.style.overflow = 'hidden';
  el.style.boxSizing = 'border-box';
  wrapper.appendChild(el);
  parent.appendChild(wrapper);
  inst.wrapper = wrapper;
  inst.el = el;
  !calc.singleton && (calc.singleton = {});
  calc.singleton.div = wrapper;
  setElemPosition(pen, wrapper);
}

function renderDomError(el: HTMLElement, def: DynamicComponentDef, message: string) {
  el.innerHTML = '';
  const box = document.createElement('div');
  box.style.cssText =
    'width:100%;height:100%;box-sizing:border-box;border:1px dashed #f5222d;' +
    'color:#f5222d;font-size:12px;padding:6px;overflow:auto;background:rgba(245,34,45,0.06);' +
    'word-break:break-all;font-family:monospace;';
  box.textContent = `[${def.title || def.name}] ${message}`;
  el.appendChild(box);
}

function drawCanvasMessage(
  ctx: CanvasRenderingContext2D,
  pen: Pen,
  message: string,
  color = '#f5222d'
) {
  const { x, y, width, height } = pen.calculative.worldRect;
  ctx.save();
  ctx.setLineDash([4, 3]);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, width, height);
  ctx.setLineDash([]);
  ctx.fillStyle = color;
  ctx.font = '12px monospace';
  ctx.textBaseline = 'top';
  // 简单按宽度折行
  const maxWidth = Math.max(20, width - 8);
  let line = '';
  let lineY = y + 4;
  for (const ch of message) {
    if (ctx.measureText(line + ch).width > maxWidth) {
      ctx.fillText(line, x + 4, lineY);
      line = ch;
      lineY += 15;
      if (lineY > y + height - 12) {
        break;
      }
    } else {
      line += ch;
    }
  }
  line && lineY <= y + height - 12 && ctx.fillText(line, x + 4, lineY);
  ctx.restore();
}

/* ---------------------------------------------------------------- 动画 */

const animatedPens = new Set<Pen>();
let tickerId = 0;

function startTicker() {
  if (tickerId || typeof requestAnimationFrame === 'undefined') {
    return;
  }
  tickerId = requestAnimationFrame(tick);
}

function tick(now: number) {
  tickerId = 0;
  const canvases = new Set<any>();
  animatedPens.forEach((pen) => {
    const calc: any = pen.calculative;
    const store = calc?.canvas?.store;
    if (!store || store.pens[pen.id] !== pen || !calc.dynamic) {
      animatedPens.delete(pen);
      return;
    }
    if (calc.inView === false || pen.visible === false) {
      return;
    }
    const inst: DynamicInstance = calc.dynamic;
    const animate = inst.def.animate;
    const fps =
      typeof animate === 'number' ? Math.min(60, Math.max(1, animate)) : 30;
    if (!inst.lastFrame || now - inst.lastFrame >= 1000 / fps - 2) {
      inst.lastFrame = now;
      canvases.add(calc.canvas);
    }
  });
  canvases.forEach((canvas) => canvas.render());
  if (animatedPens.size) {
    startTicker();
  }
}

/* ---------------------------------------------------------------- 图元钩子 */

function localPoint(pen: Pen, e: Point): Point {
  const rect = pen.calculative.worldRect;
  return { ...e, x: e.x - rect.x, y: e.y - rect.y };
}

function pointerHook(hook: string) {
  return (pen: Pen, e: Point) => {
    const inst = ensureInstance(pen);
    if (!inst?.mod || !pen.calculative.canvas.store.data.locked) {
      return;
    }
    callHook(pen, inst, hook, inst.ctx, localPoint(pen, e));
  };
}

function onDestroy(pen: Pen) {
  destroyInstance(pen);
}

function onPosition(pen: Pen) {
  const inst = ensureInstance(pen);
  if (!inst) {
    return;
  }
  inst.wrapper && setElemPosition(pen, inst.wrapper);
}

function onResize(pen: Pen) {
  const inst = ensureInstance(pen);
  if (!inst) {
    return;
  }
  inst.wrapper && setElemPosition(pen, inst.wrapper);
  !inst.error && callHook(pen, inst, 'resize', inst.ctx);
}

function onBeforeValue(pen: Pen, value: any) {
  const inst: DynamicInstance = (pen.calculative as any)?.dynamic;
  if (inst && value && typeof value === 'object') {
    inst.changed = { ...(inst.changed || {}), ...value };
    delete inst.changed.id;
  }
  return value;
}

function onValue(pen: Pen) {
  const inst = ensureInstance(pen);
  if (!inst) {
    return;
  }
  const changed = inst.changed || {};
  inst.changed = undefined;
  inst.wrapper && setElemPosition(pen, inst.wrapper);
  if (!inst.error) {
    callHook(pen, inst, 'update', inst.ctx, changed);
    if (
      changed.width !== undefined ||
      changed.height !== undefined ||
      changed.scale !== undefined
    ) {
      callHook(pen, inst, 'resize', inst.ctx);
    }
  }
}

function onRenderPenRaw(pen: Pen) {
  const inst: DynamicInstance = (pen.calculative as any)?.dynamic;
  inst?.el && setElemImg(pen, inst.el);
}

function attachHooks(pen: Pen) {
  if ((pen as any).onDestroy === onDestroy) {
    return;
  }
  pen.onDestroy = onDestroy;
  pen.onMove = onPosition;
  pen.onRotate = onPosition;
  pen.onResize = onResize;
  pen.onBeforeValue = onBeforeValue;
  pen.onValue = onValue;
  pen.onRenderPenRaw = onRenderPenRaw;
  pen.onClick = pointerHook('onClick');
  pen.onMouseEnter = pointerHook('onMouseEnter');
  pen.onMouseLeave = pointerHook('onMouseLeave');
  pen.onMouseDown = pointerHook('onMouseDown');
  pen.onMouseUp = pointerHook('onMouseUp');
  pen.onMouseMove = pointerHook('onMouseMove');
}

/* ---------------------------------------------------------------- 分发器 */

/** path2d 分发器：挂载钩子、确保实例；canvas 模式返回矩形路径以支持通用背景 / 边框 */
export function dynamicComponentPath(pen: Pen, ctx?: CanvasRenderingContext2D): Path2D {
  attachHooks(pen);
  const inst = ensureInstance(pen);
  if (inst?.def.mode === 'canvas' && inst.def.baseShape !== false) {
    return rectangle(pen, ctx);
  }
  inst?.wrapper && setElemPosition(pen, inst.wrapper);
  const path = !ctx ? new Path2D() : ctx;
  if (path instanceof Path2D) {
    return path;
  }
}

/** canvas 分发器：canvas 模式调用组件 draw，并在出错 / 缺少定义时绘制占位提示 */
export function dynamicComponentCanvasDraw(ctx: CanvasRenderingContext2D, pen: Pen) {
  const inst = ensureInstance(pen);
  if (!inst) {
    drawCanvasMessage(ctx, pen, `未找到动态组件定义：${pen.name}`, '#faad14');
    return;
  }
  if (inst.def.mode !== 'canvas') {
    return;
  }
  if (inst.error) {
    drawCanvasMessage(ctx, pen, `[${inst.def.title || inst.def.name}] ${inst.error}`);
    return;
  }
  const { x, y } = pen.calculative.worldRect;
  ctx.save();
  ctx.translate(x, y);
  try {
    inst.mod.draw(ctx, inst.ctx);
    ctx.restore();
  } catch (e) {
    ctx.restore();
    recordDynamicError(getStore(pen), inst.def.name, 'draw', e, pen.id);
    drawCanvasMessage(
      ctx,
      pen,
      `[${inst.def.title || inst.def.name}] draw 执行出错：${errorMessage(e)}`
    );
  }
}

/** 定义变更后强制重建该组件的所有图元实例 */
export function refreshDynamicPens(meta2d: any, name: string) {
  const pens: Pen[] = meta2d.store.data.pens.filter((pen: Pen) => pen.name === name);
  for (const pen of pens) {
    destroyInstance(pen);
    meta2d.canvas.updatePenRect(pen);
  }
  return pens;
}
