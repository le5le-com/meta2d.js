import type { Meta2d, Pen, Point, Rect } from '@meta2d/core';
import { dispatchEvent } from '@meta2d/core/src/meta2d-event';
import {EventType} from '@meta2d/core/src/models';
import { pSBC } from '@meta2d/core/src/utils';
import { formPen } from './common';

/** 刻度标记：数组形式 [0, 50, 100] 或对象形式 { 0: '低', 100: '高' }。 */
type SliderMarks = number[] | Record<string, string>;

type SliderPen = Omit<formPen, 'value'> & {
  value?: number | string | number[];
  barRect?: Rect;
  ballRect?: Rect;
  /** 范围模式下第二个滑块 */
  ballRect2?: Rect;
  step?: number; // 步长
  range?: boolean; // 范围选择，value 为 [起, 止]
  vertical?: boolean; // 垂直方向，最小值在下
  marks?: SliderMarks;
  /** 范围模式当前拖动的滑块：0 起点，1 终点（运行态） */
  __sliderDragIndex?: number;
  /** 是否正在拖动滑块（运行态） */
  __sliderDragging?: boolean;
  /** 鼠标悬停 / 拖动中的滑块：0 起点，1 终点，-1 无（运行态） */
  __sliderActive?: number;
  /** 激活滑块的放大比例，由主线程动画驱动（运行态） */
  __sliderScale?: number;
};

/** 激活滑块的放大倍数与动画时长。 */
const BALL_SCALE = 1.3;
const SCALE_DURATION = 150;

export const sliderDefine = {
  type: 'slider',
  draw: slider,
  create,
  beforeUpdate,
  afterUpdate,
  mouseDown,
  mouseMove,
  mouseUp,
  mouseLeave,
  destroy,
  changeTheme,
};

function bounds(pen: SliderPen) {
  return { min: Number(pen.min ?? 0), max: Number(pen.max ?? 100) };
}

/** 按最小值、最大值、步长规范化单个值。 */
function normalizeOne(pen: SliderPen, value: number) {
  const { min, max } = bounds(pen);
  let v = Number.isFinite(value) ? value : min;
  const step = Number(pen.step) > 0 ? Number(pen.step) : 0;
  if (step) {
    // 以最小值为起点对齐步长，toFixed 消除浮点误差
    const decimals = (String(step).split('.')[1] || '').length;
    v = Number((min + Math.round((v - min) / step) * step).toFixed(decimals));
  } else {
    // 未设置步长时保持原有行为：保留两位小数
    v = Math.round(v * 100) / 100;
  }
  return Math.min(max, Math.max(min, v));
}

/** 读取当前值：范围模式返回 [起, 止]，否则返回 [值]。 */
function values(pen: SliderPen, raw: unknown = pen.value): number[] {
  const { min, max } = bounds(pen);
  if (pen.range) {
    const arr = Array.isArray(raw) ? raw : typeof raw === 'string' && raw.includes(',') ? raw.split(',') : [min, max];
    const a = normalizeOne(pen, Number(arr[0] ?? min));
    const b = normalizeOne(pen, Number(arr[1] ?? max));
    return a <= b ? [a, b] : [b, a];
  }
  return [normalizeOne(pen, Number(Array.isArray(raw) ? raw[0] : raw ?? 0))];
}

function percentOf(pen: SliderPen, value: number) {
  const { min, max } = bounds(pen);
  return max === min ? 0 : (value - min) / (max - min);
}

/** 返回值在轨道上的坐标点（垂直方向最小值在下）。 */
function pointOf(pen: SliderPen, value: number) {
  const bar = pen.barRect;
  const p = percentOf(pen, value);
  return pen.vertical
    ? { x: bar.x + bar.width / 2, y: bar.y + bar.height * (1 - p) }
    : { x: bar.x + bar.width * p, y: bar.y + bar.height / 2 };
}

function initLayout(pen: SliderPen) {
  const length = pen.vertical ? pen.height : pen.width;
  const thickness = pen.vertical ? pen.width : pen.height;
  const inset = Math.min(20, length / 4);
  const barHeight = Math.max(2, Math.min(pen.barHeight || 4, thickness));
  const barLength = Math.max(1, length - inset * 2);
  // 有刻度文字时轨道往上 / 左偏，给文字留位置
  const markOffset = pen.marks ? Math.min(thickness / 4, 8) : 0;
  pen.barRect = pen.vertical
    ? { x: pen.x + (pen.width - barHeight) / 2 - markOffset, y: pen.y + inset, width: barHeight, height: barLength }
    : { x: pen.x + inset, y: pen.y + (pen.height - barHeight) / 2 - markOffset, width: barLength, height: barHeight };
  const ballSize = Math.max(barHeight * 3.5, 8);
  const [first, second] = values(pen);
  const p1 = pointOf(pen, first);
  pen.ballRect = { x: p1.x, y: p1.y, width: ballSize, height: ballSize };
  if (pen.range) {
    const p2 = pointOf(pen, second);
    pen.ballRect2 = { x: p2.x, y: p2.y, width: ballSize, height: ballSize };
  } else {
    pen.ballRect2 = undefined;
  }
}

/** 解析刻度标记为 [值, 文字] 列表。 */
function markList(pen: SliderPen): Array<[number, string]> {
  const marks = pen.marks;
  if (!marks) return [];
  if (Array.isArray(marks)) return marks.map((v) => [Number(v), String(v)]);
  return Object.entries(marks).map(([k, v]) => [Number(k), String(v)]);
}

/** 绘制滑块；index 与 __sliderActive 一致时按 __sliderScale 放大，并加一圈半透明光晕。 */
function drawBall(ctx: CanvasRenderingContext2D, pen: SliderPen, ball: Rect, color: string, index: number) {
  const scale = pen.__sliderActive === index ? Math.max(1, Number(pen.__sliderScale) || 1) : 1;
  const r = (ball.width / 2) * scale;
  if (scale > 1) {
    // 光晕透明度随放大进度渐显
    ctx.save();
    ctx.globalAlpha *= 0.2 * Math.min(1, (scale - 1) / (BALL_SCALE - 1));
    ctx.beginPath();
    ctx.arc(ball.x, ball.y, r + Math.max(3, ball.width / 4), 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }
  ctx.beginPath();
  ctx.arc(ball.x, ball.y, r, 0, Math.PI * 2);
  ctx.fillStyle = pen.btnBackground || '#fff';
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, ball.width / 10);
  ctx.fill();
  ctx.stroke();
}

export function slider(ctx: CanvasRenderingContext2D, pen: SliderPen) {
  initLayout(pen);
  const bar = pen.barRect;
  const activeColor = pen.disabled
    ? pen.disabledColor || pSBC(0.6, pen.activeColor) || '#999'
    : pen.activeColor || '#1890ff';
  const background = pen.disabled
    ? pen.disabledBackground || pSBC(0.6, pen.background) || '#d9d9d9'
    : pen.background || '#d9d9d9';
  const radius = Math.min(bar.width, bar.height) / 2;

  ctx.beginPath();
  ctx.roundRect(bar.x, bar.y, bar.width, bar.height, radius);
  ctx.fillStyle = background;
  ctx.fill();

  // 激活段：普通模式从最小值到滑块，范围模式在两个滑块之间
  ctx.beginPath();
  if (pen.vertical) {
    const top = (pen.range ? pen.ballRect2 : pen.ballRect).y;
    const bottom = pen.range ? pen.ballRect.y : bar.y + bar.height;
    ctx.roundRect(bar.x, top, bar.width, Math.max(0, bottom - top), radius);
  } else {
    const left = pen.range ? pen.ballRect.x : bar.x;
    const right = (pen.range ? pen.ballRect2 : pen.ballRect).x;
    ctx.roundRect(left, bar.y, Math.max(0, right - left), bar.height, radius);
  }
  ctx.fillStyle = activeColor;
  ctx.fill();

  // 刻度点与文字
  const marks = markList(pen);
  if (marks.length) {
    const fontSize = Math.max(10, Number(pen.fontSize) || 12);
    const textColor = pen.textColor || '#8f97a5';
    const offset = pen.ballRect.width / 2 + 4;
    ctx.font = `${fontSize}px ${pen.fontFamily || 'Arial'}`;
    ctx.textAlign = pen.vertical ? 'left' : 'center';
    ctx.textBaseline = pen.vertical ? 'middle' : 'top';
    for (const [value, label] of marks) {
      if (!Number.isFinite(value)) continue;
      const p = pointOf(pen, value);
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(2, radius), 0, Math.PI * 2);
      ctx.fillStyle = background;
      ctx.fill();
      ctx.fillStyle = textColor;
      pen.vertical ? ctx.fillText(label, p.x + offset, p.y) : ctx.fillText(label, p.x, p.y + offset);
    }
  }

  drawBall(ctx, pen, pen.ballRect, activeColor, 0);
  pen.range && pen.ballRect2 && drawBall(ctx, pen, pen.ballRect2, activeColor, 1);
}

function create(this: Meta2d, pen: SliderPen) {
  initLayout(pen);
}

function beforeUpdate(this: Meta2d, pen: SliderPen) {
  const value = pen.__val?.value;
  if (value !== undefined) {
    // 增量 pen 可能缺少 range / min / max 等字段，从当前图元补齐后再规范化
    const merged = { ...(this.penMap.get(pen.id) || {}), ...pen } as SliderPen;
    const next = values(merged, value);
    pen.value = merged.range ? next : next[0];
  }
  return true;
}

function afterUpdate(this: Meta2d, pen: SliderPen) {
  initLayout(pen);
}

/** 由坐标换算为值。 */
function valueAt(pen: SliderPen, point: Point) {
  const { min, max } = bounds(pen);
  const bar = pen.barRect;
  const percent = pen.vertical
    ? Math.min(1, Math.max(0, (bar.y + bar.height - point.y) / bar.height))
    : Math.min(1, Math.max(0, (point.x - bar.x) / bar.width));
  return normalizeOne(pen, min + (max - min) * percent);
}

function setByPoint(meta2d: Meta2d, source: Pen, point: Point, pick = false) {
  const pen = meta2d.penMap.get(source.id) as SliderPen;
  if (!pen || pen.disabled) {
    return;
  }
  initLayout(pen);
  const value = valueAt(pen, point);
  if (!pen.range) {
    meta2d.setValue({ id: pen.id, value });
    return;
  }
  const current = values(pen);
  // 按下时选离点击位置最近的滑块，拖动过程中保持不变
  if (pick || pen.__sliderDragIndex === undefined) {
    pen.__sliderDragIndex = Math.abs(value - current[0]) <= Math.abs(value - current[1]) ? 0 : 1;
  }
  const next = [...current];
  next[pen.__sliderDragIndex] = value;
  // 拖过另一个滑块时交换，保证起点 <= 终点
  if (next[0] > next[1]) {
    next.reverse();
    pen.__sliderDragIndex = 1 - pen.__sliderDragIndex;
  }
  meta2d.setValue({ id: pen.id, value: next });
}

/**
 * 鼠标是否位于滑块的可操作区域：沿轨道方向覆盖整条轨道（两端各多出半个滑块），
 * 垂直于轨道方向取滑块直径，即轨道与滑块实际绘制的范围。
 */
function inSliderArea(pen: SliderPen, point: Point) {
  initLayout(pen);
  const bar = pen.barRect;
  const half = pen.ballRect.width / 2;
  if (pen.vertical) {
    const cx = bar.x + bar.width / 2;
    return Math.abs(point.x - cx) <= half && point.y >= bar.y - half && point.y <= bar.y + bar.height + half;
  }
  const cy = bar.y + bar.height / 2;
  return Math.abs(point.y - cy) <= half && point.x >= bar.x - half && point.x <= bar.x + bar.width + half;
}

/**
 * 只有在滑块区域内按下才进入滑块拖动（__sliderDragging），并阻止核心的默认处理；
 * 区域外按下交给核心，编辑模式下可正常选中、拖动图元。
 */
/* ---------------- 滑块放大动画（主线程） ---------------- */

/** 每个图元一个缩放动画帧，新动画取消旧动画。 */
const scaleFrames = new Map<string, number>();

/** 运行态字段只用于绘制，不记录历史、不触发事件。 */
function publish(meta2d: Meta2d, pen: SliderPen, patch: Partial<SliderPen>) {
  meta2d.setValue({ id: pen.id, ...patch }, { render: true, preventEvent: true, record: false });
}

/** 把 __sliderScale 从当前值缓动（ease-out）到目标值；缩回到 1 后清除激活滑块。 */
function animateScale(meta2d: Meta2d, id: string, to: number) {
  const previous = scaleFrames.get(id);
  if (previous !== undefined) cancelAnimationFrame(previous);
  const from = Number((meta2d.penMap.get(id) as SliderPen | undefined)?.__sliderScale) || 1;
  const start = performance.now();
  const step = (now: number) => {
    const pen = meta2d.penMap.get(id) as SliderPen | undefined;
    if (!pen) return scaleFrames.delete(id);
    const t = Math.min(1, (now - start) / SCALE_DURATION);
    const scale = from + (to - from) * (1 - (1 - t) ** 3);
    const done = t >= 1;
    publish(meta2d, pen, done && to === 1 ? { __sliderScale: 1, __sliderActive: -1 } : { __sliderScale: scale });
    if (done) scaleFrames.delete(id);
    else scaleFrames.set(id, requestAnimationFrame(step));
  };
  scaleFrames.set(id, requestAnimationFrame(step));
}

/** 鼠标所在的滑块：0 起点，1 终点，-1 不在滑块上（命中半径略大于滑块，便于选中）。 */
function ballAt(pen: SliderPen, point: Point) {
  initLayout(pen);
  const hit = (ball?: Rect) => Boolean(ball) && Math.hypot(point.x - ball.x, point.y - ball.y) <= ball.width / 2 + 3;
  if (pen.range && hit(pen.ballRect2)) return 1;
  return hit(pen.ballRect) ? 0 : -1;
}

/** 切换激活（放大）的滑块；index 为 -1 时缩回。 */
function setActiveBall(meta2d: Meta2d, pen: SliderPen, index: number) {
  if (index >= 0) {
    if (pen.__sliderActive !== index) publish(meta2d, pen, { __sliderActive: index, __sliderScale: 1 });
    if ((Number(pen.__sliderScale) || 1) < BALL_SCALE) animateScale(meta2d, pen.id, BALL_SCALE);
  } else if (pen.__sliderActive !== undefined && pen.__sliderActive >= 0) {
    animateScale(meta2d, pen.id, 1);
  }
}

function mouseDown(this: Meta2d, source: Pen, point: Point) {
  const pen = this.penMap.get(source.id) as SliderPen | undefined;
  if (!pen) return true;
  // 上次拖动若在图元外松开，收不到 mouseUp，这里先复位，避免本次拖动图元时误改值
  pen.__sliderDragging = false;
  if (pen.disabled || !inSliderArea(pen, point)) {
    return true;
  }
  pen.__sliderDragging = true;
  setByPoint(this, pen, point, true);
  // 点击轨道时滑块跳到点击处，放大正在拖动的那个滑块
  setActiveBall(this, pen, pen.range ? pen.__sliderDragIndex ?? 0 : 0);
  return false;
}

function mouseMove(this: Meta2d, source: Pen, point: Point) {
  const pen = this.penMap.get(source.id) as SliderPen | undefined;
  if (!pen) return true;
  // 拖动中：跟随鼠标改值，保持当前滑块放大（范围模式交叉后索引会互换）
  if (this.mousedown && pen.__sliderDragging) {
    setByPoint(this, pen, point);
    if (pen.range && pen.__sliderDragIndex !== undefined && pen.__sliderActive !== pen.__sliderDragIndex) {
      publish(this, pen, { __sliderActive: pen.__sliderDragIndex });
    }
    return false;
  }
  // 未按下：悬停在滑块上放大，离开缩回；按下拖动图元时不处理
  if (!this.mousedown && !pen.disabled) {
    setActiveBall(this, pen, ballAt(pen, point));
  }
  return true;
}

function mouseUp(this: Meta2d, source: Pen, point: Point) {
  const pen = this.penMap.get(source.id) as SliderPen | undefined;
  if (!pen?.__sliderDragging) return true;
  pen.__sliderDragging = false;
  pen.__sliderDragIndex = undefined;
  // 松开后鼠标仍在滑块上则保持放大，否则缩回
  setActiveBall(this, pen, point ? ballAt(pen, point) : -1);
  this.emitter.emit('change', pen);
  dispatchEvent.call(this, pen, EventType.Change);
  return false;
}

/** 鼠标移出图元：缩回（拖动中保持放大，松开时再处理）。 */
function mouseLeave(this: Meta2d, source: Pen) {
  const pen = this.penMap.get(source.id) as SliderPen | undefined;
  if (pen && !pen.__sliderDragging) setActiveBall(this, pen, -1);
}

function destroy(this: Meta2d, pen: Pen) {
  const frame = scaleFrames.get(pen.id);
  if (frame !== undefined) cancelAnimationFrame(frame);
  scaleFrames.delete(pen.id);
}

function changeTheme(this: Meta2d, pen: SliderPen, styles: Record<string, string>) {
  pen.background = styles.sliderBg || pen.background;
  pen.btnBackground = styles.sliderBtnBg || pen.btnBackground;
  pen.activeColor = styles.tabActiveBg || pen.activeColor;
}
