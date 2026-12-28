import type { Meta2d } from '../../meta2d';
import { dispatchEvent, executeActions, shouldExecute } from '../../meta2d-event';
import { loadImages } from '../../meta2d-message';
import { Mode } from '../../types/state';
import { getter } from '../../utils/object';
import { normalizePath, renderTemplate } from '../../utils/vars';
import { Point } from '../point';
import {
  calcFlexLayout,
  EachBinding,
  EachConfig,
  EachInstance,
  EachView,
  EventType,
  getAllPens,
  getClipRect,
  getEachContentRect,
  getEachTemplate,
  getTemplatePens,
  IValue,
  isClipContainer,
  isEachContainer,
  mouseDownFns,
  mouseLeaveFns,
  mouseMoveFns,
  mouseUpFns,
  PatchFlag,
  patchClone,
  Pen,
  resizePen,
  translatePen,
} from '../pen';
import { applyScrollValues, setScrollOffset } from './scroll';

// each 循环容器的主线程逻辑（只在主线程引用，不会打包进 worker）：
// 模板子树只有一份，按数据生成实例表 eachView（每项一个偏移 + 覆盖属性），由 render 的 eachDraw 把模板画 N 遍；
// 实例的命中、事件、状态场景（triggers）、编辑态预览、运行态展开 / 收起都在这里处理。

// 写入这些属性时，each 容器需要重新生成实例表
export const EachRenderKeys = ['data', 'page', 'pageSize', 'offset', 'limit', 'each'];

/**
 * each 运行时表（主线程）：$item / $index / $length 不挂在图元上，避免被深拷贝发给 worker、写进历史和保存数据。
 * - views：each 容器 id → 实例表（主线程以这里为准；图元上的 eachView 只是发给 render 的副本，会被补丁回声覆盖）
 * - items：each 容器 id → 与 views.items 一一对应的数据项
 * - loops：无缝循环追加副本前的实例数（停止自动滚动时截回去）
 * - lengths：each 容器 id → 原始数组总长度（$length）
 * - templateVisible：运行态隐藏模板前的 visible，回到编辑态 / 保存时还原
 */
export class EachRuntime {
  views = new Map<string, EachView>();
  items = new Map<string, { item: unknown; index: number }[]>();
  loops = new Map<string, number>();
  lengths = new Map<string, number>();
  templateVisible = new Map<string, boolean | undefined>();

  // setValue 后待刷新的容器（同一轮多次写入合并成一次，见 prepareEachValues）
  dirty = new Set<string>();
  // 运行态模板自身被改：只重算实例属性，不重新执行状态场景（触发器改模板时避免循环）
  templateDirty = new Set<string>();
  flushScheduled = false;

  // 编辑态预览：等补丁回声写回主线程 penMap 后再刷新（见 scheduleEachPreview）
  previewTimer?: ReturnType<typeof setTimeout>;
  previewWaitSeq = 0;
  appliedPatchSeq = 0;

  clear() {
    this.views.clear();
    this.items.clear();
    this.loops.clear();
    this.lengths.clear();
    this.templateVisible.clear();
  }

  /**
   * 取运行时变量。path 以 $item / $index / $length 开头时返回 { found: true, value }，否则 found 为 false，
   * 由调用方继续查图元自身、全局变量。
   * - $item / $index：只有实例视图对象（带 eachInstance）上才有值
   * - $length：图元自身是 each 容器时取自身，否则取实例所属的容器
   */
  resolve(pen: Pen | undefined, path: string): { found: boolean; value?: unknown } {
    if (!path || path[0] !== '$') {
      return { found: false };
    }
    const p = normalizePath(path);
    const dot = p.indexOf('.');
    const head = dot < 0 ? p : p.slice(0, dot);
    const rest = dot < 0 ? undefined : p.slice(dot + 1);
    const info = pen?.eachInstance;

    if (head === '$length') {
      const eachId = pen && this.lengths.has(pen.id) ? pen.id : info?.eachId;
      return { found: true, value: eachId ? this.lengths.get(eachId) : undefined };
    }
    if (head !== '$item' && head !== '$index') {
      return { found: false };
    }
    if (!info) {
      return { found: true, value: undefined };
    }
    if (head === '$index') {
      return { found: true, value: info.index };
    }
    // getter 遇到 null / undefined 对象会报错，先判断
    const value = rest ? (info.item != null ? getter(info.item, rest) : undefined) : info.item;
    return { found: true, value };
  }
}

/**
 * 按 each 的 flex 布局算出 count 项的位置（画布坐标，未滚动）。
 * 每项都按模板尺寸占位，不参与 grow / shrink（实例只平移、不缩放）
 */
export function calcEachSlots(each: Pen, template: Pen, count: number): { x: number; y: number }[] {
  if (!count) {
    return [];
  }
  const alignSelf = template.flex?.alignSelf;
  const items = Array.from({ length: count }, (_, i) => ({
    id: String(i),
    width: template.width,
    height: template.height,
    flex: alignSelf ? { alignSelf } : undefined,
  })) as Pen[];
  const boxes = calcFlexLayout(each, items);
  if (!boxes.size) {
    // 没有 flex 布局：所有项都叠在模板位置
    return items.map(() => ({ x: template.x, y: template.y }));
  }
  return items.map((item) => {
    const box = boxes.get(item.id);
    return { x: box.x, y: box.y };
  });
}

/** 取 each 配置项：setValue 写在图元顶层的值优先，其次是 each 配置里的默认值 */
function eachOption<K extends keyof EachConfig>(pen: Pen, key: K): EachConfig[K] {
  const top = (pen as Record<string, unknown>)[key];
  return (top !== undefined ? top : pen.each?.[key]) as EachConfig[K];
}

function toInt(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') {
    return;
  }
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? n : undefined;
}

/** 原始数组（setValue 写入的 data 优先） */
export function getEachData(pen: Pen): unknown[] {
  const data = eachOption(pen, 'data');
  return Array.isArray(data) ? data : [];
}

/**
 * 按 page/pageSize（优先）或 offset/limit 切片，返回 { 数据项, 原始下标 } 列表。
 * 值可能来自 ${} 替换后的字符串，统一转成整数。
 */
export function sliceEachData(pen: Pen, data: unknown[]): { item: unknown; index: number }[] {
  let offset = toInt(eachOption(pen, 'offset')) || 0;
  let limit = toInt(eachOption(pen, 'limit')) || 0;
  const page = toInt(eachOption(pen, 'page'));
  const pageSize = toInt(eachOption(pen, 'pageSize'));
  if (page && pageSize && page > 0 && pageSize > 0) {
    offset = (page - 1) * pageSize;
    limit = pageSize;
  }
  offset = Math.max(0, offset);
  const end = limit > 0 ? offset + limit : data.length;
  return data.slice(offset, end).map((item, i) => ({ item, index: offset + i }));
}

/**
 * 还没写入数组数据时，按 limit 生成空数据项（类似 v-for="n in 5"），未设置 limit 时生成 1 项。
 * 已写入数组（包括空数组）时返回 undefined，按数据生成。
 */
export function getPlaceholderItems(pen: Pen): { item: unknown; index: number }[] | undefined {
  if (Array.isArray(eachOption(pen, 'data'))) {
    return;
  }
  const count = Math.max(1, toInt(eachOption(pen, 'limit')) || 1);
  return Array.from({ length: count }, (_, index) => ({ item: {}, index }));
}

/** 数据项唯一标识：配置了 key 取字段值，取不到或未配置时用下标 */
function getItemKey(item: unknown, index: number, key?: string): string {
  if (key && item && typeof item === 'object') {
    const value = getter(item, normalizePath(key));
    if (value !== undefined && value !== null) {
      return 'k:' + String(value);
    }
  }
  return 'i:' + index;
}

/**
 * 按 updateMode 把新写入的数组和已有数组合并，返回合并后的完整数组。
 * - replace：直接替换
 * - merge：按 key 浅合并，找不到的追加到末尾（没有 key 时等同 replace）
 * - append / prepend：加到末尾 / 开头，超过 maxLength 时丢弃最旧的
 */
export function mergeEachData(pen: Pen, incoming: unknown): unknown {
  const mode = pen.each?.updateMode || 'replace';
  if (mode === 'replace' || !Array.isArray(incoming)) {
    return incoming;
  }
  const old = getEachData(pen);
  const key = pen.each?.key;
  const maxLength = toInt(pen.each?.maxLength) || 0;
  let result: unknown[];
  if (mode === 'merge') {
    if (!key) {
      return incoming;
    }
    result = old.slice();
    const indexMap = new Map(result.map((item, i): [string, number] => [getItemKey(item, i, key), i]));
    incoming.forEach((item, i) => {
      const k = getItemKey(item, i, key);
      const at = k.startsWith('k:') ? indexMap.get(k) : undefined;
      if (at === undefined) {
        result.push(item);
      } else if (item && typeof item === 'object' && result[at] && typeof result[at] === 'object') {
        result[at] = { ...(result[at] as object), ...(item as object) };
      } else {
        result[at] = item;
      }
    });
  } else if (mode === 'append') {
    result = old.concat(incoming);
    maxLength > 0 && result.length > maxLength && (result = result.slice(result.length - maxLength));
  } else {
    result = incoming.concat(old);
    maxLength > 0 && result.length > maxLength && (result = result.slice(0, maxLength));
  }
  return result;
}

/**
 * 计算实例属性时的取值函数：$item / $index / $length 取当前数据项，
 * 其余路径（${name} 简写）先在 $item 上取，再取图元自身。
 */
export function makeItemResolver(item: unknown, index: number, length: number, pen: Pen) {
  return (path: string): unknown => {
    const dot = path.indexOf('.');
    const head = dot < 0 ? path : path.slice(0, dot);
    const rest = dot < 0 ? undefined : path.slice(dot + 1);
    if (head === '$index') {
      return index;
    }
    if (head === '$length') {
      return length;
    }
    if (head === '$item') {
      return rest ? (item != null ? getter(item, rest) : undefined) : item;
    }
    const fromItem = item != null && typeof item === 'object' ? getter(item, path) : undefined;
    return fromItem ?? getter(pen, path);
  };
}

/** 模板图元是否命中 binding 的 penTag（tag / tags / id） */
function matchBinding(pen: Pen, binding: EachBinding, isRoot: boolean) {
  if (!binding.penTag) {
    return isRoot;
  }
  return pen.id === binding.penTag || pen.tag === binding.penTag || !!pen.tags?.includes(binding.penTag);
}

/**
 * 计算某个模板图元在当前数据项下的实例覆盖属性：
 * 1. 模板图元顶层字符串属性里的 ${} / {{ }} 表达式（不处理 events / triggers 等对象，它们在触发时取值）；
 * 2. each.bindings 字段映射。
 */
export function calcCloneProps(
  template: Pen,
  isRoot: boolean,
  bindings: EachBinding[] | undefined,
  resolve: (path: string) => unknown,
  item: unknown,
): Record<string, unknown> {
  const props: Record<string, unknown> = {};
  for (const key in template) {
    const value = (template as Record<string, unknown>)[key];
    if (typeof value === 'string' && (value.includes('${') || value.includes('{{')) && key !== 'id') {
      props[key] = renderTemplate(value, resolve);
    }
  }
  bindings?.forEach((binding) => {
    if (binding.prop && binding.field && matchBinding(template, binding, isRoot)) {
      props[binding.prop] = item != null ? getter(item, normalizePath(binding.field)) : undefined;
    }
  });
  return props;
}

/**
 * 每项尺寸：columns 优先（按容器内容区宽度和 gap 均分），其次 item.width / item.height。
 * 返回 undefined 表示保持模板原尺寸。
 */
export function calcEachItemSize(each: Pen, template: Pen): { width: number; height: number } | undefined {
  const item = each.each?.item;
  if (!item) {
    return;
  }
  let width = item.width > 0 ? item.width : template.width;
  const height = item.height > 0 ? item.height : template.height;
  if (item.columns > 0 && each.container) {
    const padding = each.layout?.padding;
    const [, pr, , pl] = Array.isArray(padding) ? padding : [padding || 0, padding || 0, padding || 0, padding || 0];
    const gap = each.layout?.gap || 0;
    const contentWidth = each.width * each.container.width - (pl || 0) - (pr || 0);
    width = Math.max(1, (contentWidth - gap * (item.columns - 1)) / item.columns);
  }
  if (width === template.width && height === template.height) {
    return;
  }
  return { width, height };
}

// ======================= 实例表、命中、事件 =======================

/** 命中的实例：k 为实例表下标，penId 为命中的模板图元 */
interface EachHit {
  eachId: string;
  k: number;
  penId: string;
}

/** 每个 meta2d 的鼠标状态：当前悬停、按下的实例 */
const pointerStates = new WeakMap<Meta2d, { hover?: EachHit; down?: EachHit }>();
/** 待发送的实例表补丁（同一轮多次修改合并成一次） */
const pendingViews = new WeakMap<Meta2d, Set<string>>();
/** 正在生成实例表：期间的实例属性修改直接写入，不单独发补丁 */
let building = false;

function pointerState(meta2d: Meta2d) {
  let state = pointerStates.get(meta2d);
  if (!state) {
    state = {};
    pointerStates.set(meta2d, state);
  }
  return state;
}

/**
 * 按当前数据重新生成 each 的实例表：
 * 1. 运行态首次生成：隐藏模板（实例代替它显示）；
 * 2. 切片数据（还没写入数据时按 limit 生成空数据项）；
 * 3. 模板尺寸按 each.item 配置；
 * 4. 按 flex 布局算出每项位置，模板放到第 1 项（减去已滚动距离），其余项记为相对模板的偏移；
 * 5. 每项按数据计算模板子树各图元的覆盖属性；
 * 6. 运行态执行状态场景（triggers 为 false 时跳过，用于模板自身改动后的刷新，避免触发器改模板造成循环）。
 * preview 为 true 时是编辑态：模板照常显示、作为第 1 项，实例表不含第 1 项
 */
function renderEachView(this: Meta2d, each: Pen, preview: boolean, triggers = true) {
  const rt = this.eachRuntime;
  const template = getEachTemplate(each, this.penMap);
  const beforeUpdate: Pen[] = [];
  const update: Pen[] = [];
  if (!template) {
    // 模板被删除 / 移出：清掉实例
    rt.items.delete(each.id);
    if (rt.views.delete(each.id) || each.eachView) {
      each.eachView = undefined;
      this.patch(undefined, undefined, [patchClone(each)], [patchClone(each, { eachView: undefined })]);
    }
    return;
  }

  // 1. 运行态隐藏模板。用补丁而不是 setValue：不经过 valsToPens，不会再次触发刷新
  if (!preview && !rt.templateVisible.has(template.id)) {
    rt.templateVisible.set(template.id, template.visible);
    beforeUpdate.push(patchClone(template, { visible: template.visible }));
    template.visible = false;
    update.push(patchClone(template, { visible: false }));
  }

  // 2. 数据切片
  const placeholders = getPlaceholderItems(each);
  const items = placeholders || sliceEachData(each, getEachData(each));
  const length = placeholders ? placeholders.length : getEachData(each).length;
  rt.lengths.set(each.id, length);

  // 3. 模板尺寸
  const size = calcEachItemSize(each, template);
  if (size) {
    const oldRect = { x: template.x, y: template.y, width: template.width, height: template.height };
    if (!template.pivot) {
      template.pivot = { x: template.x + template.width / 2, y: template.y + template.height / 2 };
    }
    resizePen(this.penMap, { x: template.x, y: template.y, ...size }, oldRect, template, beforeUpdate, update, PatchFlag.Rect);
  }

  // 4. 布局：模板放在第 1 项（滚动时内容整体平移了 -scroll）
  const slots = calcEachSlots(each, template, Math.max(1, items.length));
  const scroll = this.scrollOffsets.get(each.id) || { x: 0, y: 0 };
  const tx = slots[0].x - scroll.x - template.x;
  const ty = slots[0].y - scroll.y - template.y;
  if (Math.abs(tx) > 0.01 || Math.abs(ty) > 0.01) {
    translatePen(this.penMap, template, tx, ty, beforeUpdate, update, PatchFlag.Rect);
  }

  // 5. 实例表
  const templatePens = getAllPens(this.penMap, [template]);
  const bindings = each.each?.bindings;
  const view: EachView = { template: template.id, x: slots[0].x, y: slots[0].y, items: [] };
  const datas: { item: unknown; index: number }[] = [];
  const images: Pen[] = [];
  const start = preview ? 1 : 0;
  for (let i = start; i < items.length; i++) {
    const { item, index } = items[i];
    const inst: EachInstance = { index, dx: slots[i].x - slots[0].x, dy: slots[i].y - slots[0].y };
    for (const pen of templatePens) {
      const props = calcCloneProps(pen, pen === template, bindings, makeItemResolver(item, index, length, pen), item);
      // 空数据项取不到值时保留模板原值，避免绑定把模板文字清空
      for (const key in props) {
        props[key] === undefined && placeholders && delete props[key];
      }
      if (Object.keys(props).length) {
        (inst.props ||= {})[pen.id] = props;
        collectImage(pen, props, images);
      }
    }
    view.items.push(inst);
    datas.push({ item, index });
  }
  rt.views.set(each.id, view);
  rt.items.set(each.id, datas);
  rt.loops.delete(each.id);

  // 6. 状态场景：按每个实例的数据判断（触发器里改本实例属性会直接写进 view）
  if (!preview && triggers) {
    building = true;
    try {
      runInstanceTriggers.call(this, each, templatePens);
    } finally {
      building = false;
    }
  }

  // 7. 合成一次补丁，不记历史
  beforeUpdate.push(patchClone(each));
  each.eachView = view;
  update.push(patchClone(each, { eachView: view }));
  this.patch(undefined, undefined, beforeUpdate, update);
  // 模板被挪到第 1 项 / 改了尺寸：选中的模板要刷新选中框
  this.updateActiveBoundary(update);
  // 模板图片（运行态模板隐藏后可能不在可视列表里）和实例覆盖的图片
  loadImages.call(
    this,
    templatePens.filter((pen) => pen.image).map((pen) => pen.id),
    images,
  );
}

/** 实例覆盖了图片地址时，借模板图元的 id 加载（加载完成后按模板区域重画，calc 会扩到所在的 each） */
function collectImage(pen: Pen, props: Record<string, unknown>, images: Pen[]) {
  const image = props.image;
  if (typeof image === 'string' && image && image !== pen.image) {
    // GIF 换了地址：按静态图片加载（显示第一帧），不和模板共用播放器
    images.push(Object.assign(Object.create(pen) as Pen, { image, type: pen.type === 'gif' ? 'image' : pen.type }));
  }
}

/** 实例表变化后发给 render（合并到微任务，同一轮多次修改只发一次） */
function scheduleViewPatch(this: Meta2d, eachId: string) {
  if (building) {
    return;
  }
  let set = pendingViews.get(this);
  if (!set) {
    set = new Set();
    pendingViews.set(this, set);
  }
  if (set.size) {
    set.add(eachId);
    return;
  }
  set.add(eachId);
  queueMicrotask(() => {
    const ids = Array.from(set);
    set.clear();
    const beforeUpdate: Pen[] = [];
    const update: Pen[] = [];
    ids.forEach((id) => {
      const each = this.penMap.get(id);
      const view = this.eachRuntime.views.get(id);
      if (each && view) {
        beforeUpdate.push(patchClone(each));
        each.eachView = view;
        update.push(patchClone(each, { eachView: view }));
      }
    });
    update.length && this.patch(undefined, undefined, beforeUpdate, update);
  });
}

/**
 * 实例上的视图对象：以主线程模板图元为原型，叠加该实例的覆盖属性，带上 eachInstance（$item / $index）。
 * 用于事件、条件判断和动作执行；不会写入 penMap
 */
function makeInstancePen(this: Meta2d, eachId: string, k: number, pen: Pen): Pen {
  const view = this.eachRuntime.views.get(eachId);
  const data = this.eachRuntime.items.get(eachId)?.[k];
  const inst = view?.items[k];
  const viewPen = Object.create(pen) as Pen;
  inst?.props?.[pen.id] && Object.assign(viewPen, inst.props[pen.id]);
  viewPen.eachInstance = { eachId, index: data?.index ?? inst?.index ?? k, item: data?.item };
  return viewPen;
}

/** 对每个实例执行模板子树上的状态场景（同一触发器下第一个条件成立的事件执行后，后续事件不再执行） */
function runInstanceTriggers(this: Meta2d, each: Pen, templatePens: Pen[]) {
  const pens = templatePens.filter((pen) => pen.triggers?.length);
  if (!pens.length) {
    return;
  }
  const count = this.eachRuntime.views.get(each.id)?.items.length || 0;
  for (let k = 0; k < count; k++) {
    for (const pen of pens) {
      const viewPen = makeInstancePen.call(this, each.id, k, pen);
      pen.triggers.forEach((trigger) => {
        for (const event of trigger.events || []) {
          if (event.actions?.length && shouldExecute.call(this, viewPen, event)) {
            executeActions.call(this, viewPen, event.actions);
            break;
          }
        }
      });
    }
  }
}

/**
 * 设置属性动作在实例上执行（见 meta2d-event.onSetProps）：
 * 目标为空（自身）或命中模板子树内的图元（id / tag / tags）时，只改该数据项所有实例（含无缝循环副本）的覆盖属性。
 * @returns 是否已处理；目标在模板子树外时返回 false，按普通图元处理
 */
export function setEachInstanceProps(
  this: Meta2d,
  pen: Pen,
  target: string | undefined,
  props: Record<string, unknown>,
): boolean {
  const info = pen.eachInstance;
  const view = info && this.eachRuntime.views.get(info.eachId);
  const root = view && this.penMap.get(view.template);
  if (!root) {
    return false;
  }
  const subtree = getAllPens(this.penMap, [root]);
  const targets = target
    ? subtree.filter((p) => p.id === target || p.tag === target || !!p.tags?.includes(target))
    : subtree.filter((p) => p.id === pen.id);
  if (!targets.length) {
    return false;
  }
  for (const inst of view.items) {
    if (inst.index !== info.index) {
      continue;
    }
    for (const t of targets) {
      const all = (inst.props ||= {});
      all[t.id] = { ...all[t.id], ...props };
    }
  }
  scheduleViewPatch.call(this, info.eachId);
  return true;
}

/** 命中测试：点 pt（画布坐标）落在哪个实例的哪个模板图元上。上层实例、上层图元优先 */
function hitInstance(this: Meta2d, each: Pen, pt: Point): EachHit | undefined {
  const view = this.eachRuntime.views.get(each.id);
  const root = view && this.penMap.get(view.template);
  if (!root || !view.items.length || !each.container) {
    return;
  }
  const clip = getClipRect(each);
  if (pt.x < clip.x || pt.y < clip.y || pt.x > clip.x + clip.width || pt.y > clip.y + clip.height) {
    return;
  }
  for (let k = view.items.length - 1; k >= 0; k--) {
    const inst = view.items[k];
    // 换算到模板坐标
    const x = pt.x - inst.dx;
    const y = pt.y - inst.dy;
    if (x < root.x || y < root.y || x > root.x + root.width || y > root.y + root.height) {
      continue;
    }
    // 按本实例的状态（showChild / visible）筛选，上层图元优先
    const pens = getTemplatePens(this.penMap, root, inst.props).reverse();
    const pen = pens.find((p) => x >= p.x && y >= p.y && x <= p.x + p.width && y <= p.y + p.height) || root;
    return { eachId: each.id, k, penId: pen.id };
  }
}

/** 在实例上派发事件：命中的图元没配该事件时，沿父级冒泡到模板根 */
function dispatchInstance(this: Meta2d, hit: EachHit, type: EventType) {
  const rootId = this.eachRuntime.views.get(hit.eachId)?.template;
  for (let pen = this.penMap.get(hit.penId); pen; pen = pen.parentId ? this.penMap.get(pen.parentId) : undefined) {
    if (pen.events?.some((e) => e.type === type)) {
      dispatchEvent.call(this, makeInstancePen.call(this, hit.eachId, hit.k, pen), type);
      return;
    }
    if (pen.id === rootId) {
      return;
    }
  }
}

function sameHit(a?: EachHit, b?: EachHit) {
  return a?.eachId === b?.eachId && a?.k === b?.k && a?.penId === b?.penId;
}

/** 悬停实例变化：派发移出 / 移入，并把悬停实例发给 render 画悬停样式 */
function setHover(this: Meta2d, each: Pen, hit?: EachHit) {
  const state = pointerState(this);
  if (sameHit(state.hover, hit)) {
    return;
  }
  const old = state.hover;
  state.hover = hit;
  old && dispatchInstance.call(this, old, EventType.Leave);
  hit && dispatchInstance.call(this, hit, EventType.Enter);
  const eachHover = hit ? { k: hit.k, penId: hit.penId } : undefined;
  this.patch(undefined, undefined, [patchClone(each, { eachHover: each.eachHover })], [patchClone(each, { eachHover })]);
  each.eachHover = eachHover;
}

function onMouseMove(this: Meta2d, each: Pen, pt: Point) {
  if (this.options.mode !== Mode.Run) {
    return;
  }
  setHover.call(this, each, hitInstance.call(this, each, pt));
}

function onMouseLeave(this: Meta2d, each: Pen) {
  if (this.options.mode !== Mode.Run) {
    return;
  }
  setHover.call(this, each, undefined);
  pointerState(this).down = undefined;
}

function onMouseDown(this: Meta2d, each: Pen, pt: Point) {
  if (this.options.mode !== Mode.Run) {
    return;
  }
  const hit = hitInstance.call(this, each, pt);
  pointerState(this).down = hit;
  hit && dispatchInstance.call(this, hit, EventType.Mousedown);
}

function onMouseUp(this: Meta2d, each: Pen, pt: Point) {
  if (this.options.mode !== Mode.Run) {
    return;
  }
  const state = pointerState(this);
  const hit = hitInstance.call(this, each, pt);
  const down = state.down;
  state.down = undefined;
  if (!hit) {
    return;
  }
  dispatchInstance.call(this, hit, EventType.Mouseup);
  // 按下和松开在同一实例上、且没有拖动滚动，算一次点击
  if (down && down.k === hit.k && !this.scrollDragMoved) {
    dispatchInstance.call(this, hit, EventType.Click);
  }
}

/** 注册 each 的鼠标钩子（meta2d 注册默认图元时调用） */
export function registerEachHooks() {
  type Hook = (meta2d: unknown, pen: Pen, e?: unknown) => boolean;
  mouseMoveFns.each = onMouseMove as unknown as Hook;
  mouseDownFns.each = onMouseDown as unknown as Hook;
  mouseUpFns.each = onMouseUp as unknown as Hook;
  mouseLeaveFns.each = onMouseLeave as unknown as Hook;
}

/**
 * 无缝循环：把实例表复制一份接在后面（偏移一个周期），返回周期长度；内容没有实例表时返回 0
 */
export function appendEachLoop(this: Meta2d, each: Pen, vertical: boolean, gap: number): number {
  const rt = this.eachRuntime;
  const view = rt.views.get(each.id);
  const rect = getEachContentRect(view, this.penMap);
  if (!view || !rect || rt.loops.has(each.id)) {
    return 0;
  }
  const period = (vertical ? rect.y2 - rect.y1 : rect.x2 - rect.x1) + gap;
  const count = view.items.length;
  // 运行态实例表含第 1 项（模板位置，dx = dy = 0），复制时也要复制它
  const datas = rt.items.get(each.id) || [];
  for (let k = 0; k < count; k++) {
    const inst = view.items[k];
    view.items.push({
      ...inst,
      dx: inst.dx + (vertical ? 0 : period),
      dy: inst.dy + (vertical ? period : 0),
      props: inst.props,
    });
    datas.push(datas[k]);
  }
  rt.loops.set(each.id, count);
  scheduleViewPatch.call(this, each.id);
  return period;
}

/** 停止无缝循环：去掉追加的实例。返回是否有追加的实例 */
export function removeEachLoop(this: Meta2d, eachId: string): boolean {
  const rt = this.eachRuntime;
  const count = rt.loops.get(eachId);
  if (count === undefined) {
    return false;
  }
  rt.loops.delete(eachId);
  const view = rt.views.get(eachId);
  view && (view.items.length = count);
  const datas = rt.items.get(eachId);
  datas && (datas.length = count);
  scheduleViewPatch.call(this, eachId);
  return true;
}

/** 回到编辑态：清掉所有实例表、还原模板可见性 */
function collapseEachViews(this: Meta2d, beforeUpdate: Pen[], update: Pen[]) {
  const rt = this.eachRuntime;
  for (const id of rt.views.keys()) {
    const each = this.penMap.get(id);
    if (each) {
      beforeUpdate.push(patchClone(each));
      each.eachView = undefined;
      each.eachHover = undefined;
      update.push(patchClone(each, { eachView: undefined, eachHover: undefined }));
    }
  }
  for (const [id, visible] of rt.templateVisible) {
    const template = this.penMap.get(id);
    if (template) {
      beforeUpdate.push(patchClone(template, { visible: template.visible }));
      template.visible = visible ?? true;
      update.push(patchClone(template, { visible: template.visible }));
    }
  }
  rt.clear();
  const state = pointerStates.get(this);
  state && (state.hover = state.down = undefined);
}

// ======================= 数据更新、编辑态预览、运行态展开 / 收起 =======================

/** 图元自身或最近的祖先 each 容器 */
function findEachAncestor(this: Meta2d, pen: Pen): Pen | undefined {
  for (let cur: Pen | undefined = pen; cur; cur = cur.parentId ? this.penMap.get(cur.parentId) : undefined) {
    if (isEachContainer(cur)) {
      return cur;
    }
  }
}

/**
 * valsToPens 中调用：
 * - 运行态 each：按 updateMode 合并 data，记录需要重新生成实例表的容器；模板内图元改动时同样刷新；
 * - 运行态滚动容器：写入 scroll.* 时，记录需要按新配置滚动 / 重启自动滚动的容器；
 * - 编辑态：each 配置或模板内的图元有改动时，记录需要刷新预览的容器
 */
export function prepareEachValues(this: Meta2d, penValues: Map<Pen, IValue>) {
  const rt = this.eachRuntime;
  const scrollDirty = this.scrollRuntime.dirty;
  const run = this.options.mode === Mode.Run;
  for (const [pen, val] of penValues) {
    if (!run) {
      const each = findEachAncestor.call(this, pen);
      each && rt.dirty.add(each.id);
      continue;
    }
    if (isClipContainer(pen) && Object.keys(val).some((key) => key.split('.')[0] === 'scroll')) {
      scrollDirty.add(pen.id);
    }
    if (!isEachContainer(pen)) {
      const each = findEachAncestor.call(this, pen);
      each && rt.templateDirty.add(each.id);
      continue;
    }
    if (!Object.keys(val).some((key) => EachRenderKeys.includes(key.split('.')[0]))) {
      continue;
    }
    if ('data' in val) {
      val.data = mergeEachData(pen, val.data);
      // 先更新 $length：同一次 setValue 触发的状态场景里就能取到最新总数
      rt.lengths.set(pen.id, Array.isArray(val.data) ? val.data.length : 0);
    }
    rt.dirty.add(pen.id);
  }
  if ((!rt.dirty.size && !rt.templateDirty.size && !scrollDirty.size) || rt.flushScheduled) {
    return;
  }
  rt.flushScheduled = true;
  // 值在本次 valsToPens 中才写入图元，等它完成后再处理；同一轮的多次写入合并成一次
  queueMicrotask(() => {
    rt.flushScheduled = false;
    const eachIds = Array.from(rt.dirty);
    const templateIds = Array.from(rt.templateDirty).filter((id) => !rt.dirty.has(id));
    const scrollIds = Array.from(scrollDirty);
    rt.dirty.clear();
    rt.templateDirty.clear();
    scrollDirty.clear();
    const preview = this.options.mode !== Mode.Run;
    eachIds.forEach((id) => {
      const pen = this.penMap.get(id);
      pen && renderEach.call(this, pen, preview);
    });
    templateIds.forEach((id) => {
      const pen = this.penMap.get(id);
      pen && renderEach.call(this, pen, preview, false);
    });
    !preview && scrollIds.forEach((id) => applyScrollValues.call(this, id));
  });
}

// 编辑态预览：编辑操作（拖动、缩放、增删、撤销重做等）落地后刷新。增删要等 calc 回声写回主线程 penMap 后才能读到，
// 所以先等本轮任务结束（补丁已发出），再等到这之前发出的补丁全部回声
export function scheduleEachPreview(this: Meta2d) {
  const rt = this.eachRuntime;
  if (this.options.mode === Mode.Run || rt.previewTimer) {
    return;
  }
  rt.previewTimer = setTimeout(() => {
    rt.previewTimer = undefined;
    if (rt.appliedPatchSeq >= this.patchSeq) {
      previewAllEach.call(this);
    } else {
      rt.previewWaitSeq = this.patchSeq;
    }
  });
}

/** patchApplied 时调用：等待中的预览刷新在对应补丁回声后执行 */
export function onEachPatchApplied(this: Meta2d, seq?: number) {
  if (seq == undefined) {
    return;
  }
  const rt = this.eachRuntime;
  rt.appliedPatchSeq = Math.max(rt.appliedPatchSeq, seq);
  if (rt.previewWaitSeq && rt.appliedPatchSeq >= rt.previewWaitSeq) {
    rt.previewWaitSeq = 0;
    this.options.mode !== Mode.Run && previewAllEach.call(this);
  }
}

/** 编辑态：所有 each 容器重新生成预览实例表；已删除容器的实例表一并清掉 */
export function previewAllEach(this: Meta2d) {
  if (this.options.mode === Mode.Run) {
    return;
  }
  const rt = this.eachRuntime;
  for (const id of Array.from(rt.views.keys())) {
    if (!isEachContainer(this.penMap.get(id))) {
      rt.views.delete(id);
      rt.items.delete(id);
    }
  }
  for (const pen of Array.from(this.penMap.values())) {
    isEachContainer(pen) && renderEach.call(this, pen, true);
  }
}

/** 展开所有 each 容器的实例（进入运行态 / 运行态打开图纸时调用） */
export function expandAllEach(this: Meta2d) {
  for (const pen of Array.from(this.penMap.values())) {
    isEachContainer(pen) && renderEach.call(this, pen);
  }
}

/** 收起所有 each 容器：清掉实例表、还原模板可见性和滚动位置（回到编辑态时调用） */
export function collapseAllEach(this: Meta2d) {
  const rt = this.eachRuntime;
  if (!rt.views.size && !rt.templateVisible.size) {
    return;
  }
  const beforeUpdate: Pen[] = [];
  const update: Pen[] = [];
  for (const id of rt.views.keys()) {
    const each = this.penMap.get(id);
    const s = each && this.scrollOffsets.get(id);
    if (!s) {
      continue;
    }
    // each 的滚动只在运行态有意义：模板平移回未滚动的位置
    setScrollOffset.call(this, each, 0, 0, beforeUpdate, update);
    for (const childId of each.children || []) {
      const child = this.penMap.get(childId);
      child && translatePen(this.penMap, child, s.x, s.y, beforeUpdate, update, PatchFlag.Rect);
    }
  }
  collapseEachViews.call(this, beforeUpdate, update);
  this.patch(undefined, undefined, beforeUpdate, update);
}

/**
 * 按当前数据重新生成 each 容器的实例表（不记撤销历史、不广播协作）。
 * preview 为 true 时是编辑态预览：模板照常显示、作为第 1 项；
 * triggers 为 false 时不执行实例的状态场景（模板自身改动后的刷新）
 */
export function renderEach(this: Meta2d, each: Pen, preview = false, triggers = true) {
  // 无缝循环追加的实例和实例表一起重建，先停止自动滚动，最后再开始
  const autoplaying = this.scrollRuntime.autoScrolls.has(each.id);
  autoplaying && this.stopAutoScroll(each.id);
  renderEachView.call(this, each, preview, triggers);
  // 数据变少后可能超出滚动范围：截断到新范围
  const s = this.scrollOffsets.get(each.id);
  s && this.scrollPenTo(each, s.x, s.y);
  // 首次展开时还没开始播放，由 startAllAutoScroll 统一开始；之后的数据更新在这里恢复
  autoplaying && this.startAutoScroll(each);
}
