/**
 * 动态组件（Dynamic Component）运行时：主线程与 render / hover worker 共用。
 */

import type { Pen } from '../models';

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
  /** 图元属性名（setValue / 数据绑定 / 属性面板使用的 key），必须是扁平驼峰命名（不支持 a.b 路径） */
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
  /** 事件名，组件内 c.emit(name, data) 触发；图元事件 type 为该字符串时执行 */
  name: string;
  label: string;
  description?: string;
}

export interface DynamicComponentDef {
  /** 组件名，即图元的 pen.type，全局唯一 */
  name: string;
  /** 中文显示名 */
  title: string;
  description?: string;
  mode: DynamicComponentMode;
  /** 组件代码（函数体字符串，可用参数 helpers，必须 return 组件对象） */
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
  /** 出错的线程：main / render / hover / test */
  thread?: string;
  version?: number;
  time: number;
}

/** 下发给 worker 的精简定义（只含绘制需要的字段） */
export interface DynamicWorkerSpec {
  name: string;
  code: string;
  version: number;
  animate?: boolean | number;
  baseShape?: boolean;
  props: { key: string; default?: any }[];
}

export interface DynamicComponentModule {
  setup?: (c: DynamicComponentContext) => void;
  draw?: (ctx: CanvasRenderingContext2D, c: DynamicComponentContext) => void;
  mount?: (el: HTMLElement, c: DynamicComponentContext) => void;
  update?: (c: DynamicComponentContext, changed: Record<string, any>) => void;
  resize?: (c: DynamicComponentContext) => void;
  destroy?: (c: DynamicComponentContext) => void;
  onClick?: (c: DynamicComponentContext, e: { x: number; y: number }) => void;
  onMouseEnter?: (c: DynamicComponentContext, e?: { x: number; y: number }) => void;
  onMouseLeave?: (c: DynamicComponentContext, e?: { x: number; y: number }) => void;
  onMouseDown?: (c: DynamicComponentContext, e: { x: number; y: number }) => void;
  onMouseUp?: (c: DynamicComponentContext, e: { x: number; y: number }) => void;
  onMouseMove?: (c: DynamicComponentContext, e: { x: number; y: number }) => void;
}

export interface DynamicComponentContext {
  readonly pen: Pen;
  props: Record<string, any>;
  readonly style: Record<string, any>;
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  readonly time: number;
  readonly helpers: typeof dynamicHelpers;
  state: Record<string, any>;
  /** 主线程：是否运行（预览）态 */
  readonly locked?: boolean;
  /** 主线程：meta2d 实例 */
  readonly meta2d?: any;
  /** dom 模式容器 */
  readonly el?: HTMLElement;
  /** 主线程：修改属性（等同 setValue） */
  setProps?: (values: Record<string, any>) => void;
  /** 主线程：触发组件事件 */
  emit?: (eventName: string, data?: any) => void;
  /** 请求重绘：render 线程内为续一帧，主线程为重画该图元 */
  render: () => void;
  /** render 线程：请求下一帧（数值过渡等非持续动画使用） */
  requestFrame: () => void;
}

export const DYNAMIC_NAME_REG = /^[A-Za-z][A-Za-z0-9_]{1,63}$/;

export const DYNAMIC_PROP_TYPES: DynamicComponentPropType[] = [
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
export const DYNAMIC_RESERVED_KEYS = new Set([
  'id',
  'type',
  'name',
  'x',
  'y',
  'ex',
  'ey',
  'width',
  'height',
  'category',
  'children',
  'parent',
  'parentId',
  'calculative',
  'events',
  'triggers',
  'properties',
  'realTimes',
  'props',
  'anchors',
  'rotate',
  'pivot',
  'visible',
  'locked',
  'index',
  'patchFlag',
  'pathVals',
  'fillStyles',
  'text',
  'image',
  'icon',
  'animations',
]);

/** 提供给组件代码使用的工具函数（worker 安全） */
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
  roundRect(ctx: CanvasRenderingContext2D | Path2D, x: number, y: number, w: number, h: number, r: number) {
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

export function validateDynamicComponentDef(def: DynamicComponentDef): {
  errors: string[];
  warnings: string[];
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!def || typeof def !== 'object') {
    return { errors: ['组件定义必须是对象'], warnings };
  }
  if (!def.name || !DYNAMIC_NAME_REG.test(def.name)) {
    errors.push(`name「${def.name}」不合法：必须以字母开头，只能包含字母、数字、下划线，长度 2-64`);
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
    if (prop.key.includes('.')) {
      errors.push(`属性 key「${prop.key}」不能包含「.」，请使用扁平驼峰命名（嵌套数据用 json 类型）`);
    }
    if (DYNAMIC_RESERVED_KEYS.has(prop.key)) {
      errors.push(`属性 key「${prop.key}」与引擎保留字段冲突`);
    }
    if (!DYNAMIC_PROP_TYPES.includes(prop.type)) {
      errors.push(`属性「${prop.key}」类型「${prop.type}」不支持，可选：${DYNAMIC_PROP_TYPES.join('/')}`);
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
  if (def.animate !== undefined && typeof def.animate !== 'boolean' && typeof def.animate !== 'number') {
    errors.push('animate 必须是 boolean 或 number');
  }
  if (def.mode === 'dom' && def.animate) {
    warnings.push('animate 仅对 canvas 模式生效，dom 模式请使用 CSS 动画或 requestAnimationFrame');
  }
  return { errors, warnings };
}

/* ---------------------------------------------------------------- 编译 */

export function errorMessage(e: any) {
  if (!e) {
    return '未知错误';
  }
  return e.message || String(e);
}

/** 编译组件代码：new Function('helpers', code)，返回组件对象 */
export function compileDynamicCode(
  code: string,
  mode?: DynamicComponentMode,
): { mod?: DynamicComponentModule; error?: string } {
  let mod: any;
  try {
    const factory = new Function('helpers', code) as (helpers: any) => any;
    mod = factory(dynamicHelpers);
  } catch (e) {
    return { error: `代码编译失败：${errorMessage(e)}` };
  }
  if (!mod || typeof mod !== 'object') {
    return { error: '组件代码必须 return 一个对象，例如 return { draw(ctx, c) {} }' };
  }
  for (const key of Object.keys(mod)) {
    if (MODULE_HOOKS.includes(key) && typeof mod[key] !== 'function') {
      return { error: `组件对象的 ${key} 必须是函数` };
    }
  }
  if (mode === 'canvas' && typeof mod.draw !== 'function') {
    return { error: 'canvas 模式的组件必须提供 draw(ctx, c) 函数' };
  }
  if (mode === 'dom' && typeof mod.mount !== 'function') {
    return { error: 'dom 模式的组件必须提供 mount(el, c) 函数' };
  }
  return { mod };
}

/* ---------------------------------------------------------------- 属性 */

/** 声明属性的当前值（图元值优先，缺省使用默认值） */
export function resolveDynamicProps(pen: any, props: { key: string; default?: any }[] = []) {
  const out: Record<string, any> = {};
  for (const prop of props) {
    const value = pen[prop.key];
    out[prop.key] = value === undefined ? prop.default : value;
  }
  return out;
}

/** 通用样式（设计单位） */
export function dynamicStyle(pen: any) {
  return {
    color: pen.color,
    background: pen.background,
    textColor: pen.textColor ?? pen.color,
    fontSize: pen.fontSize ?? 12,
    fontFamily: pen.fontFamily ?? 'Arial',
    fontWeight: pen.fontWeight ?? 'normal',
    lineWidth: pen.lineWidth ?? 1,
    borderRadius: pen.borderRadius ?? 0,
    globalAlpha: pen.globalAlpha ?? pen.opacity ?? 1,
  };
}

function sameValue(a: any, b: any) {
  if (a === b) {
    return true;
  }
  // 对象 / 数组跨线程传输后引用必然不同：按内容比较（组件配置一般很小）
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      return false;
    }
  }
  return false;
}

/** 比较两次属性值，返回变化的字段；无变化返回 undefined */
export function diffProps(prev: Record<string, any>, next: Record<string, any>) {
  let changed: Record<string, any> | undefined;
  for (const key in next) {
    if (!sameValue(prev[key], next[key])) {
      (changed ??= {})[key] = next[key];
    }
  }
  return changed;
}

export function toWorkerSpec(def: DynamicComponentDef): DynamicWorkerSpec {
  return {
    name: def.name,
    code: def.code,
    version: def.version || 0,
    animate: def.animate,
    baseShape: def.baseShape,
    props: (def.props || []).map((p) => ({ key: p.key, default: p.default })),
  };
}

export function animateFps(animate?: boolean | number) {
  if (!animate) {
    return 0;
  }
  return typeof animate === 'number' ? Math.min(60, Math.max(1, animate)) : 30;
}

/* ---------------------------------------------------------------- worker 端（canvas 绘制） */

export interface DynamicDrawEnv {
  /** 当前画布缩放 */
  scale: () => number;
  /** 上报运行时错误（每个组件版本 + 阶段 + 消息只上报一次） */
  report: (err: Omit<DynamicComponentError, 'time'>) => void;
  /** 请求在 delay ms 后重画该图元（render 线程实现；hover 线程为空操作） */
  requestFrame?: (penId: string, delay: number) => void;
  thread: string;
}

interface WorkerPenState {
  state: Record<string, any>;
  c: DynamicComponentContext;
  props: Record<string, any>;
  w: number;
  h: number;
  pen: any;
}

interface WorkerComponent {
  spec: DynamicWorkerSpec;
  mod?: DynamicComponentModule;
  error?: string;
  fps: number;
  states: Map<string, WorkerPenState>;
  reported: Set<string>;
}

/** worker 中已注册的动态组件：name → 组件 */
const workerComponents = new Map<string, WorkerComponent>();

export function isDynamicType(type: string) {
  return workerComponents.has(type);
}

function reportOnce(comp: WorkerComponent, env: DynamicDrawEnv, phase: string, e: any, penId?: string) {
  const message = errorMessage(e);
  const key = phase + '|' + message;
  if (comp.reported.has(key)) {
    return;
  }
  comp.reported.add(key);
  env.report({ name: comp.spec.name, version: comp.spec.version, phase, message, penId, thread: env.thread });
}

function callWorkerHook(comp: WorkerComponent, env: DynamicDrawEnv, hook: string, penId: string, ...args: any[]) {
  const fn = comp.mod?.[hook];
  if (!fn) {
    return true;
  }
  try {
    fn.apply(comp.mod, args);
    return true;
  } catch (e) {
    reportOnce(comp, env, hook, e, penId);
    return false;
  }
}

function destroyWorkerStates(comp: WorkerComponent, env: DynamicDrawEnv) {
  if (comp.mod?.destroy) {
    comp.states.forEach((st, id) => callWorkerHook(comp, env, 'destroy', id, st.c));
  }
  comp.states.clear();
}

/**
 * worker：按消息注册 / 替换 / 注销动态组件绘制函数。
 * @returns 本次变化的组件名（调用方据此决定是否重绘）
 */
export function applyDynamicWorkerMessage(
  data: { op: 'reset' | 'register' | 'unregister'; specs?: DynamicWorkerSpec[]; name?: string },
  penDraws: Record<string, any>,
  env: DynamicDrawEnv,
): Set<string> {
  const changed = new Set<string>();
  const remove = (name: string) => {
    const comp = workerComponents.get(name);
    if (!comp) {
      return;
    }
    destroyWorkerStates(comp, env);
    workerComponents.delete(name);
    if (penDraws[name]?.__dynamic) {
      delete penDraws[name];
    }
    changed.add(name);
  };
  if (data.op === 'reset') {
    const keep = new Set((data.specs || []).map((s) => s.name));
    for (const name of [...workerComponents.keys()]) {
      if (!keep.has(name)) {
        remove(name);
      }
    }
  }
  if (data.op === 'unregister') {
    data.name && remove(data.name);
    return changed;
  }
  for (const spec of data.specs || []) {
    const prev = workerComponents.get(spec.name);
    if (prev && prev.spec.version === spec.version && prev.spec.code === spec.code) {
      continue;
    }
    if (prev) {
      destroyWorkerStates(prev, env);
    }
    if (penDraws[spec.name] && !penDraws[spec.name].__dynamic) {
      // 与内置 / 已注册图元重名：主线程已拦截，这里兜底不覆盖
      continue;
    }
    const { mod, error } = compileDynamicCode(spec.code, 'canvas');
    const comp: WorkerComponent = {
      spec,
      mod,
      error,
      fps: animateFps(spec.animate),
      states: new Map(),
      reported: new Set(),
    };
    workerComponents.set(spec.name, comp);
    const draw = (ctx: CanvasRenderingContext2D, pen: Pen) => drawDynamicPen(comp, env, ctx, pen);
    (draw as any).__dynamic = true;
    penDraws[spec.name] = draw;
    changed.add(spec.name);
  }
  return changed;
}

/** 清理已不存在的图元的组件状态（render 线程定期 / 换图纸时调用） */
export function sweepDynamicStates(alive: (id: string) => boolean, env: DynamicDrawEnv) {
  workerComponents.forEach((comp) => {
    comp.states.forEach((st, id) => {
      if (!alive(id)) {
        comp.mod?.destroy && callWorkerHook(comp, env, 'destroy', id, st.c);
        comp.states.delete(id);
      }
    });
  });
}

export function clearDynamicStates(env: DynamicDrawEnv) {
  workerComponents.forEach((comp) => destroyWorkerStates(comp, env));
}

function createWorkerContext(comp: WorkerComponent, env: DynamicDrawEnv, st: WorkerPenState): DynamicComponentContext {
  const request = () => env.requestFrame?.(st.pen.id, 16);
  return {
    get pen() {
      return st.pen;
    },
    props: st.props,
    get style() {
      return dynamicStyle(st.pen);
    },
    get width() {
      return st.pen.width;
    },
    get height() {
      return st.pen.height;
    },
    get scale() {
      return env.scale();
    },
    get time() {
      return performance.now();
    },
    helpers: dynamicHelpers,
    state: st.state,
    render: request,
    requestFrame: request,
  };
}

/** 基础矩形：填充 background（pen.fillStyles），设置了 color 时描边 */
function drawBaseShape(ctx: CanvasRenderingContext2D, pen: any) {
  const { x, y, width, height } = pen;
  let r = pen.borderRadius || 0;
  if (r > 0 && r < 1) {
    r *= Math.min(width, height);
  }
  ctx.beginPath();
  dynamicHelpers.roundRect(ctx, x, y, width, height, r);
  if (pen.fillStyles?.length) {
    for (const fillStyle of pen.fillStyles) {
      ctx.fillStyle = fillStyle;
      ctx.fill();
    }
  }
  if (pen.color && pen.lineWidth !== 0) {
    ctx.stroke();
  }
}

function drawDynamicPen(comp: WorkerComponent, env: DynamicDrawEnv, ctx: CanvasRenderingContext2D, pen: any) {
  if (comp.error || !comp.mod) {
    reportOnce(comp, env, 'compile', comp.error || '组件未编译');
    drawMessage(ctx, pen, `[${comp.spec.name}] ${comp.error}`);
    return;
  }
  const props = resolveDynamicProps(pen, comp.spec.props);
  let st = comp.states.get(pen.id);
  let ok = true;
  if (!st) {
    st = { state: {}, props, w: pen.width, h: pen.height, pen } as WorkerPenState;
    st.c = createWorkerContext(comp, env, st);
    comp.states.set(pen.id, st);
    ok = callWorkerHook(comp, env, 'setup', pen.id, st.c);
  } else {
    // worker 中的 pen 对象在 open / 替换时会换新：始终指向本次绘制的 pen
    st.pen = pen;
    const changed = diffProps(st.props, props);
    st.props = props;
    st.c.props = props;
    if (changed) {
      ok = callWorkerHook(comp, env, 'update', pen.id, st.c, changed);
    }
    if (ok && (st.w !== pen.width || st.h !== pen.height)) {
      st.w = pen.width;
      st.h = pen.height;
      ok = callWorkerHook(comp, env, 'resize', pen.id, st.c);
    }
  }

  ctx.save();
  try {
    if (comp.spec.baseShape !== false) {
      drawBaseShape(ctx, pen);
    }
    ctx.translate(pen.x, pen.y);
    ctx.beginPath();
    comp.mod.draw(ctx, st.c);
  } catch (e) {
    ok = false;
    ctx.restore();
    ctx.save();
    reportOnce(comp, env, 'draw', e, pen.id);
    drawMessage(ctx, pen, `[${comp.spec.name}] draw 执行出错：${errorMessage(e)}`);
  } finally {
    ctx.restore();
  }
  // 引擎随后可能按当前路径绘制进度条等：恢复为图元矩形路径
  ctx.beginPath();
  ctx.rect(pen.x, pen.y, pen.width, pen.height);

  if (ok && comp.fps) {
    env.requestFrame?.(pen.id, 1000 / comp.fps);
  }
}

function drawMessage(ctx: CanvasRenderingContext2D, pen: any, message: string, color = '#f5222d') {
  const { x, y, width, height } = pen;
  ctx.save();
  ctx.setLineDash([4, 3]);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.strokeRect(x, y, width, height);
  ctx.setLineDash([]);
  ctx.fillStyle = color;
  const fontSize = Math.max(8, Math.min(14, height / 6));
  const lineHeight = fontSize * 1.25;
  ctx.font = `${fontSize}px monospace`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  const maxWidth = Math.max(20, width - 8);
  let line = '';
  let lineY = y + 4;
  for (const ch of message) {
    if (ctx.measureText(line + ch).width > maxWidth) {
      ctx.fillText(line, x + 4, lineY);
      line = ch;
      lineY += lineHeight;
      if (lineY > y + height - lineHeight) {
        break;
      }
    } else {
      line += ch;
    }
  }
  line && lineY <= y + height - lineHeight && ctx.fillText(line, x + 4, lineY);
  ctx.restore();
}

/**
 * 试渲染：在离屏画布上用临时状态执行 setup → update → draw（两帧，覆盖动画分支），收集运行时错误。
 * 不影响正式实例状态。render worker 在注册与 test 请求时调用，覆盖不在视口内的实例。
 */
export function testDynamicDraw(
  name: string,
  pens: any[],
  thread: string,
): { phase: string; message: string; penId?: string }[] {
  const comp = workerComponents.get(name);
  if (!comp) {
    return [{ phase: 'register', message: `组件「${name}」未在 ${thread} 线程注册` }];
  }
  if (comp.error || !comp.mod) {
    return [{ phase: 'compile', message: comp.error || '组件未编译' }];
  }
  if (typeof OffscreenCanvas === 'undefined') {
    return [];
  }
  const errors: { phase: string; message: string; penId?: string }[] = [];
  const seen = new Set<string>();
  const push = (phase: string, e: any, penId?: string) => {
    const message = errorMessage(e);
    if (!seen.has(phase + message)) {
      seen.add(phase + message);
      errors.push({ phase, message, penId });
    }
  };
  for (const source of pens) {
    const pen = { ...source, x: 0, y: 0 };
    pen.width = Math.max(1, pen.width || 100);
    pen.height = Math.max(1, pen.height || 100);
    const canvas = new OffscreenCanvas(Math.min(512, Math.ceil(pen.width)), Math.min(512, Math.ceil(pen.height)));
    const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
    const props = resolveDynamicProps(pen, comp.spec.props);
    const st = { state: {}, props, w: pen.width, h: pen.height, pen } as WorkerPenState;
    let frames = 0;
    st.c = createWorkerContext(comp, { scale: () => 1, report: () => {}, thread }, st);
    Object.defineProperty(st.c, 'time', { get: () => performance.now() + frames * 500 });
    const mod = comp.mod;
    const run = (phase: string, fn: () => void) => {
      try {
        fn();
        return true;
      } catch (e) {
        push(phase, e, source.id);
        return false;
      }
    };
    if (!run('setup', () => mod.setup?.(st.c))) {
      continue;
    }
    for (frames = 0; frames < 2; frames++) {
      ctx.save();
      const ok = run('draw', () => mod.draw(ctx, st.c));
      ctx.restore();
      if (!ok) {
        break;
      }
      if (frames === 0 && mod.update) {
        // 模拟一次全部属性变化，覆盖 update 分支
        if (!run('update', () => mod.update(st.c, { ...props }))) {
          break;
        }
      }
    }
    mod.destroy && run('destroy', () => mod.destroy(st.c));
  }
  return errors;
}
