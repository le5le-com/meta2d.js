import type { ChartPen } from './common';

/**
 * 图表数据过渡动画。
 *
 * 运行在 render Worker：每个图元记一份"当前显示值"，数据变化后逐帧从显示值插值到目标值，
 * 通过 env.requestFrame 请求下一帧（复用动态组件的逐帧重绘机制，只重绘该图元及其重叠区域）。
 * hover / calc 线程调用绘制函数时不传 env，直接按终态绘制。
 */

/** render Worker 传给绘制函数的第三个参数（core 的 DynamicDrawEnv 子集） */
export interface ChartDrawEnv {
  requestFrame?: (penId: string, delay: number) => void;
}

interface AnimState {
  /** 当前显示值（扁平数组） */
  from: number[];
  /** 目标值 */
  to: number[];
  /** 过渡开始时间；-1 表示已结束 */
  start: number;
  /** 最近一次绘制时间，用于清理已删除 / 长期不在视口的图元 */
  lastDraw: number;
}

const DURATION = 600;
const states = new Map<string, AnimState>();

// 图元的 destroy 钩子只在主线程执行，render Worker 拿不到删除通知 ⇒ 按最近绘制时间定期清理。
// 被清理的图元再次绘制时会重新播放入场动画（例如长时间滚出视口后再滚回来）
const SWEEP_INTERVAL = 60_000;
const STALE_TIME = 5 * 60_000;
let lastSweep = 0;

function sweep(now: number) {
  if (now - lastSweep < SWEEP_INTERVAL) return;
  lastSweep = now;
  for (const [id, state] of states) {
    if (now - state.lastDraw > STALE_TIME) states.delete(id);
  }
}

/** ease-out cubic：开始快、结尾慢，数据变化看起来更自然 */
function ease(t: number) {
  return 1 - (1 - t) ** 3;
}

function sameValues(a: number[], b: number[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * 取本帧应显示的值。
 * @param target 目标值（扁平数组），调用方保证同一图元每次的排列顺序一致
 * @param initial 首次显示时的起始值（入场动画），如柱高为 0、仪表盘为最小值
 * @returns 与 target 等长的显示值；无动画时直接返回 target
 */
export function animatedValues(
  pen: ChartPen,
  env: ChartDrawEnv | undefined,
  target: number[],
  initial: (index: number) => number,
): number[] {
  if (!env?.requestFrame || !pen.id || pen.chartAnimation === false) {
    return target;
  }

  const now = performance.now();
  sweep(now);
  let state = states.get(pen.id);
  if (!state) {
    // 首次绘制：从初始值开始入场动画
    state = { from: target.map((_, i) => initial(i)), to: [...target], start: now, lastDraw: now };
    states.set(pen.id, state);
  } else if (!sameValues(state.to, target)) {
    // 目标变化：从当前显示值出发（动画进行中也能平滑衔接），新增的项从初始值开始
    const current = currentValues(state, now);
    state.from = target.map((_, i) => (i < current.length ? current[i] : initial(i)));
    state.to = [...target];
    state.start = now;
  }

  state.lastDraw = now;
  const values = currentValues(state, now);
  if (state.start >= 0) {
    env.requestFrame(pen.id, 0);
  }
  return values;
}

function currentValues(state: AnimState, now: number): number[] {
  if (state.start < 0) {
    return state.to;
  }
  const t = Math.min(1, (now - state.start) / DURATION);
  if (t >= 1) {
    state.start = -1;
    state.from = state.to;
    return state.to;
  }
  const k = ease(t);
  return state.to.map((to, i) => state.from[i] + (to - state.from[i]) * k);
}
