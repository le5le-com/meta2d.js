import type { Meta2d } from '../../meta2d';
import { dispatchEvent } from '../../meta2d-event';
import { Mode } from '../../types/state';
import { deepClone } from '../../utils/object';
import {
  dealData,
  EventType,
  getAllPens,
  getClipRect,
  getEachContentRect,
  getEachTemplate,
  getScrollEndPadding,
  isClipContainer,
  makePensId,
  PatchFlag,
  patchClone,
  Pen,
  planAppendToParent,
  translatePen,
} from '../pen';
import { translateRect } from '../rect';
import { appendEachLoop, removeEachLoop } from './each';

// 滚动容器（scroll / each）的主线程逻辑（只在主线程引用，不会打包进 worker）：
// 滚动的实现是真实移动子孙坐标，渲染端只按容器视口裁剪；自动滚动由 requestAnimationFrame 驱动，每帧调用 scrollPenTo。

// 自动滚动的运行状态（每个滚动容器一份）
interface AutoScrollState {
  last: number; // 上一帧时间
  sign: 1 | -1; // alternate 往返时的当前方向
  pauseUntil: number; // 手动滚动后暂停到的时间
  waitUntil: number; // step 模式：本次停顿结束的时间
  target?: number; // step 模式：本次要滚到的位置
  period: number; // seamless：一份内容的长度（含间距），滚过它就跳回
  copies: Pen[]; // seamless：运行时复制出来的内容（不保存）
  // 精确的滚动位置（浮点）。实际滚动位置按屏幕像素取整，见 applyAutoScroll
  pos?: number;
  // 上一帧实际设置的滚动位置：与当前不一致说明被手动滚动过，pos 要重新对齐
  applied?: number;
}

/** 滚动容器运行时状态（主线程，不保存、不进历史） */
export class ScrollRuntime {
  autoScrolls = new Map<string, AutoScrollState>();
  autoScrollRaf?: number;
  // 滚轮平滑滚动：目标位置 + 动画帧
  wheel?: { id: string; x: number; y: number; raf?: number };
  // 运行态 setValue 写入了 scroll.* 的容器（见 each 的 prepareEachValues）
  dirty = new Set<string>();
}

// setValue 的值可能是 ${} 替换后的字符串，转成数字；不是数字时返回 undefined
function toNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') {
    return;
  }
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/** 图元自身或最近的祖先滚动容器 */
export function findScrollContainer(this: Meta2d, pen?: Pen): Pen | undefined {
  let cur = pen && this.penMap.get(pen.id);
  while (cur) {
    if (isClipContainer(cur)) {
      return cur;
    }
    cur = cur.parentId ? this.penMap.get(cur.parentId) : undefined;
  }
}

/** 可滚动范围：按子图元未滚动时的外接矩形与容器视口比较 */
export function getScrollRange(this: Meta2d, pen: Pen) {
  const view = getClipRect(pen);
  const s = this.scrollOffsets.get(pen.id) || { x: 0, y: 0 };
  // each：内容是实例表铺开的范围（运行态模板被隐藏，不能按子图元算）
  const eachRect = pen.type === 'each' ? getEachContentRect(this.eachRuntime.views.get(pen.id), this.penMap, s) : undefined;
  let x1 = eachRect ? eachRect.x1 : Infinity;
  let y1 = eachRect ? eachRect.y1 : Infinity;
  let x2 = eachRect ? eachRect.x2 : -Infinity;
  let y2 = eachRect ? eachRect.y2 : -Infinity;
  for (const id of eachRect ? [] : pen.children || []) {
    const child = this.penMap.get(id);
    if (!child || child.visible === false) {
      continue;
    }
    x1 = Math.min(x1, child.x);
    y1 = Math.min(y1, child.y);
    x2 = Math.max(x2, child.x + child.width);
    y2 = Math.max(y2, child.y + child.height);
  }
  if (x1 === Infinity) {
    return { minX: 0, maxX: 0, minY: 0, maxY: 0 };
  }
  // 加回已滚动距离，得到未滚动时的内容范围；末端加上右 / 下内边距
  const end = getScrollEndPadding(pen);
  x1 += s.x;
  x2 += s.x + end.right;
  y1 += s.y;
  y2 += s.y + end.bottom;
  // 固定内容区尺寸（content.auto === false）
  const content = pen.scroll?.content;
  if (content?.auto === false) {
    content.width > 0 && (x2 = Math.max(x2, view.x + content.width));
    content.height > 0 && (y2 = Math.max(y2, view.y + content.height));
  }
  return {
    minX: Math.min(0, x1 - view.x),
    maxX: Math.max(0, x2 - view.x - view.width),
    minY: Math.min(0, y1 - view.y),
    maxY: Math.max(0, y2 - view.y - view.height),
  };
}

/**
 * 滚动容器滚动到指定位置（相对未滚动时的距离，像素），超出范围自动截断。
 * @returns 是否发生了滚动
 */
export function scrollPenTo(this: Meta2d, target: string | Pen, x?: number, y?: number) {
  const pen = typeof target === 'string' ? this.penMap.get(target) : this.penMap.get(target?.id);
  if (!isClipContainer(pen)) {
    return false;
  }
  const range = getScrollRange.call(this, pen);
  const old = this.scrollOffsets.get(pen.id) || { x: 0, y: 0 };
  const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
  const nx = clamp(x ?? old.x, range.minX, range.maxX);
  const ny = clamp(y ?? old.y, range.minY, range.maxY);
  const dx = nx - old.x;
  const dy = ny - old.y;
  if (!dx && !dy) {
    return false;
  }
  // 内容向反方向平移
  const beforeUpdate: Pen[] = [];
  const update: Pen[] = [];
  setScrollOffset.call(this, pen, nx, ny, beforeUpdate, update);
  for (const id of pen.children || []) {
    const child = this.penMap.get(id);
    child && translatePen(this.penMap, child, -dx, -dy, beforeUpdate, update, PatchFlag.Rect);
  }
  this.patch(undefined, undefined, beforeUpdate, update);
  this.updateActiveBoundary(update);

  // 滚到底 / 最右：派发 ScrollEnd（仅运行态）
  if (
    this.options.mode === Mode.Run &&
    ((dy > 0 && ny >= range.maxY && range.maxY > 0) || (dx > 0 && nx >= range.maxX && range.maxX > 0))
  ) {
    dispatchEvent.call(this, pen, EventType.ScrollEnd);
  }
  return true;
}

/**
 * 滚动容器在当前位置上滚动一段距离。
 * 拖拽走这里（自动滚动只调 scrollPenTo），所以顺带暂停自动滚动 resumeDelay 毫秒
 */
export function scrollPenBy(this: Meta2d, target: string | Pen, dx: number, dy: number) {
  const pen = typeof target === 'string' ? this.penMap.get(target) : target;
  const old = (pen && this.scrollOffsets.get(pen.id)) || { x: 0, y: 0 };
  pen && pauseAutoScroll.call(this, pen.id);
  return scrollPenTo.call(this, pen, old.x + dx, old.y + dy);
}

/**
 * 滚轮滚动：每格滚轮只累加目标位置，按帧逼近。
 * 一次跳太远（画布缩小后一格滚轮能跳过好几项），各项长得一样时看起来像是反方向在动
 */
export function wheelScrollPenBy(this: Meta2d, pen: Pen, dx: number, dy: number) {
  const rt = this.scrollRuntime;
  const cur = this.scrollOffsets.get(pen.id) || { x: 0, y: 0 };
  let w = rt.wheel;
  if (!w || w.id !== pen.id) {
    w?.raf && cancelAnimationFrame(w.raf);
    w = rt.wheel = { id: pen.id, x: cur.x, y: cur.y };
  }
  // 目标截断在滚动范围内：滚过头再反向时不用先「退回」
  const range = getScrollRange.call(this, pen);
  w.x = Math.min(range.maxX, Math.max(range.minX, w.x + dx));
  w.y = Math.min(range.maxY, Math.max(range.minY, w.y + dy));
  pauseAutoScroll.call(this, pen.id);
  if (w.raf) {
    return;
  }
  // each 每帧最多走 0.4 个模板尺寸，避免跳项；普通滚动容器不限
  const template = pen.type === 'each' ? getEachTemplate(pen, this.penMap) : undefined;
  const maxX = template ? template.width * 0.4 : Infinity;
  const maxY = template ? template.height * 0.4 : Infinity;
  const limit = (v: number, max: number) => Math.sign(v) * Math.min(Math.abs(v), max);
  const step = () => {
    const state = rt.wheel;
    if (!state) {
      return;
    }
    state.raf = undefined;
    const s = this.scrollOffsets.get(state.id) || { x: 0, y: 0 };
    const rx = state.x - s.x;
    const ry = state.y - s.y;
    const done = Math.abs(rx) < 0.5 && Math.abs(ry) < 0.5;
    // 每帧走剩余距离的 30%（缓动），最后一帧直接到位
    const nx = done ? state.x : s.x + limit(rx * 0.3 || rx, maxX);
    const ny = done ? state.y : s.y + limit(ry * 0.3 || ry, maxY);
    const moved = scrollPenTo.call(this, state.id, nx, ny);
    if (done || !moved) {
      rt.wheel = undefined;
      return;
    }
    state.raf = requestAnimationFrame(step);
  };
  w.raf = requestAnimationFrame(step);
}

/**
 * 记录容器已滚动的距离：主线程 scrollOffsets（保存还原坐标用），同时写到图元 scrollOffset 上随补丁发给 render（画滚动条用）
 */
export function setScrollOffset(this: Meta2d, pen: Pen, x: number, y: number, beforeUpdate: Pen[], update: Pen[]) {
  const offset = x || y ? { x, y } : undefined;
  offset ? this.scrollOffsets.set(pen.id, offset) : this.scrollOffsets.delete(pen.id);
  beforeUpdate.push(patchClone(pen, { scrollOffset: pen.scrollOffset }));
  pen.scrollOffset = offset;
  update.push(patchClone(pen, { scrollOffset: offset }));
}

/** setValue 写入 scroll.* 之后：滚到 scrollX / scrollY，并按新的 autoplay 配置重启自动滚动 */
export function applyScrollValues(this: Meta2d, id: string) {
  const pen = this.penMap.get(id);
  if (!pen?.scroll) {
    return;
  }
  const { scrollX, scrollY } = pen.scroll;
  if (scrollX !== undefined || scrollY !== undefined) {
    scrollPenTo.call(this, pen, toNumber(scrollX), toNumber(scrollY));
    // 只是一次性的指令，不留在图元上
    delete pen.scroll.scrollX;
    delete pen.scroll.scrollY;
  }
  stopAutoScroll.call(this, id);
  startAutoScroll.call(this, pen);
}

// ---------------- 自动滚动 ----------------

/** 开始自动滚动（仅运行态、配置了 scroll.autoplay.enable 时） */
export function startAutoScroll(this: Meta2d, target: string | Pen) {
  const rt = this.scrollRuntime;
  const pen = typeof target === 'string' ? this.penMap.get(target) : this.penMap.get(target?.id);
  const cfg = pen?.scroll?.autoplay;
  if (!isClipContainer(pen) || !cfg?.enable || this.options.mode !== Mode.Run || rt.autoScrolls.has(pen.id)) {
    return;
  }
  const now = performance.now();
  const state: AutoScrollState = { last: now, sign: 1, pauseUntil: 0, waitUntil: now + (cfg.interval ?? 2000), period: 0, copies: [] };
  rt.autoScrolls.set(pen.id, state);
  cfg.loop === 'seamless' && createSeamlessCopies.call(this, pen, state);
  // 向下 / 向右播放：从末尾开始
  if (cfg.direction === 'down' || cfg.direction === 'right') {
    const range = getScrollRange.call(this, pen);
    const vertical = cfg.direction === 'down';
    scrollPenTo.call(this, pen, vertical ? undefined : range.maxX, vertical ? range.maxY : undefined);
  }
  if (!rt.autoScrollRaf) {
    rt.autoScrollRaf = requestAnimationFrame((t) => autoScrollTick.call(this, t));
  }
}

/** 停止自动滚动，并删除无缝循环复制出来的内容（保留当前滚动位置） */
export function stopAutoScroll(this: Meta2d, id: string) {
  const rt = this.scrollRuntime;
  const state = rt.autoScrolls.get(id);
  if (!state) {
    return;
  }
  rt.autoScrolls.delete(id);
  removeSeamlessCopies.call(this, id, state.copies);
}

export function startAllAutoScroll(this: Meta2d) {
  for (const pen of Array.from(this.penMap.values())) {
    pen.scroll?.autoplay?.enable && startAutoScroll.call(this, pen);
  }
}

export function stopAllAutoScroll(this: Meta2d) {
  Array.from(this.scrollRuntime.autoScrolls.keys()).forEach((id) => stopAutoScroll.call(this, id));
}

/** 手动滚动（滚轮 / 拖拽）后，自动滚动暂停 resumeDelay 毫秒 */
export function pauseAutoScroll(this: Meta2d, id: string) {
  const state = this.scrollRuntime.autoScrolls.get(id);
  if (state) {
    state.pauseUntil = performance.now() + (this.penMap.get(id)?.scroll?.autoplay?.resumeDelay ?? 2000);
  }
}

function autoScrollTick(this: Meta2d, now: number) {
  const rt = this.scrollRuntime;
  rt.autoScrollRaf = undefined;
  for (const [id, state] of rt.autoScrolls) {
    const pen = this.penMap.get(id);
    if (!pen || this.options.mode !== Mode.Run) {
      stopAutoScroll.call(this, id);
      continue;
    }
    const dt = Math.min(now - state.last, 100); // 页面切到后台再回来时，不一次跳太远
    state.last = now;
    const cfg = pen.scroll.autoplay;
    if (now < state.pauseUntil || (cfg.pauseOnHover !== false && isHoverInside.call(this, id))) {
      continue;
    }
    stepAutoScroll.call(this, pen, state, dt, now);
  }
  if (rt.autoScrolls.size) {
    rt.autoScrollRaf = requestAnimationFrame((t) => autoScrollTick.call(this, t));
  }
}

/** 鼠标是否在容器内（悬停暂停用） */
function isHoverInside(this: Meta2d, id: string) {
  for (let p = this.hover && this.penMap.get(this.hover.id); p; p = this.penMap.get(p.parentId)) {
    if (p.id === id) {
      return true;
    }
  }
  return false;
}

function stepAutoScroll(this: Meta2d, pen: Pen, state: AutoScrollState, dt: number, now: number) {
  const cfg = pen.scroll.autoplay;
  const vertical = cfg.direction !== 'left' && cfg.direction !== 'right';
  // up / left：滚动距离增加；down / right：减少
  const dirSign = cfg.direction === 'down' || cfg.direction === 'right' ? -1 : 1;
  const range = getScrollRange.call(this, pen);
  const min = vertical ? range.minY : range.minX;
  const max = vertical ? range.maxY : range.maxX;
  if (max - min <= 0) {
    return; // 内容没有超出视口
  }
  const offset = this.scrollOffsets.get(pen.id) || { x: 0, y: 0 };
  const actual = vertical ? offset.y : offset.x;
  // 用浮点位置累计，速度才准确；被手动滚动（或范围截断）过就以实际位置为准
  const cur = state.pos !== undefined && state.applied === actual ? state.pos : actual;
  const speed = (cfg.speed > 0 ? cfg.speed : 50) * (dt / 1000);
  let next: number;

  if (cfg.mode === 'step') {
    if (now < state.waitUntil) {
      return;
    }
    if (state.target === undefined) {
      state.target = cur + getAutoScrollStep.call(this, pen, vertical) * dirSign * state.sign;
    }
    const remain = state.target - cur;
    next = Math.abs(remain) <= speed ? state.target : cur + Math.sign(remain) * speed;
    if (next === state.target) {
      state.target = undefined;
      state.waitUntil = now + (cfg.interval ?? 2000);
    }
  } else {
    next = cur + speed * dirSign * state.sign;
  }

  // 到头的处理
  const loop = cfg.loop || 'restart';
  let loopEnd = false;
  if (loop === 'seamless' && state.period > 0) {
    // 滚过一份内容就跳回等价位置，复制的内容接在后面，看起来是连续的
    if (dirSign > 0 && next >= min + state.period) {
      next -= state.period;
      state.target !== undefined && (state.target -= state.period);
      loopEnd = true;
    } else if (dirSign < 0 && next <= min) {
      next += state.period;
      state.target !== undefined && (state.target += state.period);
      loopEnd = true;
    }
  } else if (next > max || next < min) {
    next = Math.min(max, Math.max(min, next));
    state.target = undefined;
    if (loop === 'alternate') {
      state.sign = state.sign === 1 ? -1 : 1;
      // 回到起点算完成一轮
      loopEnd = state.sign === 1;
    } else if (loop === 'none') {
      applyAutoScroll.call(this, pen, state, vertical, next);
      stopAutoScroll.call(this, pen.id);
      dispatchEvent.call(this, pen, EventType.LoopEnd);
      return;
    } else {
      // restart：停一下再跳回起点
      loopEnd = true;
      next = dirSign > 0 ? min : max;
      state.waitUntil = now + (cfg.interval ?? 2000);
    }
  }
  applyAutoScroll.call(this, pen, state, vertical, next);
  loopEnd && dispatchEvent.call(this, pen, EventType.LoopEnd);
}

/**
 * 设置自动滚动位置：按屏幕像素取整后再滚动。
 * 画布缩小后每帧移动不到 1 个屏幕像素，填充按亚像素平滑移动，文字 / 细边框却按整像素跳，
 * 同一项里的元素互相错位，看起来就是抖动；取整后所有元素同一帧一起移动整像素
 */
function applyAutoScroll(this: Meta2d, pen: Pen, state: AutoScrollState, vertical: boolean, value: number) {
  const unit = (this.data.scale || 1) * (this.dpr || 1);
  const rounded = Math.round(value * unit) / unit;
  state.pos = value;
  vertical ? scrollPenTo.call(this, pen, undefined, rounded) : scrollPenTo.call(this, pen, rounded, undefined);
  const offset = this.scrollOffsets.get(pen.id) || { x: 0, y: 0 };
  state.applied = vertical ? offset.y : offset.x;
}

/** step 模式每次滚动的距离：数字、'item'（第一个子图元的尺寸 + 间距）、'page'（一个视口） */
function getAutoScrollStep(this: Meta2d, pen: Pen, vertical: boolean) {
  const step = pen.scroll.autoplay.step;
  if (typeof step === 'number' && step > 0) {
    return step;
  }
  const view = getClipRect(pen);
  if (step === 'page') {
    return vertical ? view.height : view.width;
  }
  // each 取模板（运行态被隐藏，但实例按它的尺寸排列）
  const first =
    pen.type === 'each'
      ? getEachTemplate(pen, this.penMap)
      : (pen.children || []).map((id) => this.penMap.get(id)).find((child) => child && child.visible !== false);
  if (!first) {
    return vertical ? view.height : view.width;
  }
  const gap = vertical ? pen.layout?.rowGap ?? pen.layout?.gap ?? 0 : pen.layout?.gap ?? 0;
  return (vertical ? first.height : first.width) + gap;
}

/**
 * 无缝循环：把容器内可见的内容复制一份接在后面（运行时副本，不保存、不进历史）。
 * each 不复制图元，而是把实例表复制一份（见 appendEachLoop）
 */
function createSeamlessCopies(this: Meta2d, pen: Pen, state: AutoScrollState) {
  const cfg = pen.scroll.autoplay;
  const vertical = cfg.direction !== 'left' && cfg.direction !== 'right';
  const range = getScrollRange.call(this, pen);
  if ((vertical ? range.maxY - range.minY : range.maxX - range.minX) <= 0) {
    return; // 内容没有超出视口，不需要循环
  }
  const gap = vertical ? pen.layout?.rowGap ?? pen.layout?.gap ?? 0 : pen.layout?.gap ?? 0;
  if (pen.type === 'each') {
    state.period = appendEachLoop.call(this, pen, vertical, gap);
    return;
  }
  const roots = (pen.children || []).map((id) => this.penMap.get(id)).filter((child) => child && child.visible !== false);
  if (!roots.length) {
    return;
  }
  let start = Infinity;
  let end = -Infinity;
  for (const child of roots) {
    start = Math.min(start, vertical ? child.y : child.x);
    end = Math.max(end, vertical ? child.y + child.height : child.x + child.width);
  }
  state.period = end - start + gap;

  const sources = getAllPens(this.penMap, roots);
  const copies = sources.map((source) => {
    const copy = deepClone(source);
    delete copy.index;
    delete copy.calculative;
    delete copy.active;
    return copy;
  });
  const oldIds = copies.map((copy) => copy.id);
  makePensId(copies);
  const rootIds = new Set(roots.map((root) => root.id));
  const copyRoots: Pen[] = [];
  copies.forEach((copy, i) => {
    const sourceId = oldIds[i];
    translateRect(copy, vertical ? 0 : state.period, vertical ? state.period : 0);
    copy.textBox && translateRect(copy.textBox, vertical ? 0 : state.period, vertical ? state.period : 0);
    if (rootIds.has(sourceId)) {
      copy.parentId = pen.id;
      copyRoots.push(copy);
    }
  });

  const beforeUpdate = [patchClone(pen, { children: pen.children && [...pen.children] })];
  dealData(copies, this.penMap);
  const plan = planAppendToParent(this.penMap, pen, copies);
  copies.forEach((copy) => plan.has(copy.id) && (copy.index = plan.get(copy.id)));
  pen.children = [...(pen.children || []), ...copyRoots.map((copy) => copy.id)];
  this.inViewPenIds || (this.inViewPenIds = []);
  copies.forEach((copy) => {
    this.inViewPenIds.push(copy.id);
    this._inViewPenIdSet?.add(copy.id);
  });
  this.patch(copies, undefined, beforeUpdate, [patchClone(pen, { children: pen.children })]);
  state.copies = copies;
}

function removeSeamlessCopies(this: Meta2d, id: string, copies: Pen[]) {
  // each：截掉追加的实例，滚动范围变小后截断当前位置
  if (removeEachLoop.call(this, id)) {
    const each = this.penMap.get(id);
    const s = this.scrollOffsets.get(id);
    each && s && scrollPenTo.call(this, each, s.x, s.y);
    return;
  }
  if (!copies.length) {
    return;
  }
  const ids = new Set(copies.map((copy) => copy.id));
  const pen = this.penMap.get(id);
  const beforeUpdate: Pen[] = [];
  const update: Pen[] = [];
  if (pen?.children) {
    beforeUpdate.push(patchClone(pen, { children: [...pen.children] }));
    pen.children = pen.children.filter((childId) => !ids.has(childId));
    update.push(patchClone(pen, { children: pen.children }));
  }
  this.patch(undefined, copies, beforeUpdate, update);
  // 删除复制内容后滚动范围变小，截断当前位置
  if (pen) {
    const s = this.scrollOffsets.get(id);
    s && scrollPenTo.call(this, pen, s.x, s.y);
  }
}
