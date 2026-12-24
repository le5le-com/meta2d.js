import { PatchFlag, PenCategory } from './const';
import { Pen } from './pen';
import { FlexLayout } from './types';
import { isFlexContainer, patchClone, resizePen, translatePen } from './service';

/**
 * 容器 flex 布局（设计：主线程计算、结果并入当前操作的同一个 patch）。
 *
 * 子图元保存的是画布绝对坐标，布局只是算出每个子图元的新矩形再写回，
 * 渲染 / 拾取 / 撤销 / 协作都按普通几何变更处理，不需要感知布局。
 *
 * 支持：direction / justify / align / gap / padding / wrap / rowGap / alignContent，
 * 子图元 grow / shrink / alignSelf。
 * 限制：按子图元未旋转的矩形占位；flex 容器禁止旋转；不支持按内容自适应尺寸；
 * 只在编辑操作中触发，运行态（setValue 队列、动画）不重新布局。
 */

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

// 宽松矩形：Pen 的几何字段是可选的
type Sized = Partial<Box>;

interface XY {
  x: number;
  y: number;
}

/** 插入位置指示线（画布坐标） */
export interface FlexInsertLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

const EPS = 0.001;

function getPadding(padding: number | number[] | undefined): [number, number, number, number] {
  if (Array.isArray(padding)) {
    return [padding[0] || 0, padding[1] || 0, padding[2] || 0, padding[3] || 0];
  }
  const p = padding || 0;
  return [p, p, p, p];
}

/** 参与布局的子图元：排除连线和隐藏图元（等同 display:none，不占位） */
function isLayoutItem(pen?: Pen): pen is Pen {
  return !!pen && pen.category !== PenCategory.Line && pen.visible !== false;
}

/** 布局区域 = container 比例区域 - padding（画布绝对坐标） */
function getContentArea(container: Pen): Box {
  const [pt, pr, pb, pl] = getPadding(container.layout.padding);
  const c = container.container;
  return {
    x: container.x + container.width * c.x + pl,
    y: container.y + container.height * c.y + pt,
    width: Math.max(0, container.width * c.width - pl - pr),
    height: Math.max(0, container.height * c.height - pt - pb),
  };
}

/**
 * 按 justify / alignContent 分配剩余空间。
 * offset：首个元素前的空白；between：元素之间在 gap 之外额外分配的空白。
 * 空间不足（free <= 0）时 space-* 退化为 start，与 CSS 行为一致
 */
function distribute(mode: string | undefined, free: number, n: number) {
  let offset = 0;
  let between = 0;
  if (mode === 'end') {
    offset = free;
  } else if (mode === 'center') {
    offset = free / 2;
  } else if (free > 0) {
    if (mode === 'space-between') {
      between = n > 1 ? free / (n - 1) : 0;
    } else if (mode === 'space-around') {
      between = free / n;
      offset = between / 2;
    } else if (mode === 'space-evenly') {
      between = free / (n + 1);
      offset = between;
    }
  }
  return { offset, between };
}

function getAlign(layout: FlexLayout, item: Pen) {
  const self = item.flex?.alignSelf;
  return self && self !== 'auto' ? self : layout.align || 'start';
}

/**
 * 纯计算：按 container.layout 计算 items 的目标矩形。不修改任何图元。
 * items 需已按排布顺序排列。
 */
export function calcFlexLayout(container: Pen, items: Pen[]): Map<string, Box> {
  const result = new Map<string, Box>();
  const layout = container.layout;
  if (!layout || !container.container || !items.length) {
    return result;
  }

  const area = getContentArea(container);
  const row = layout.direction !== 'column';
  const wrap = !!layout.wrap;
  const gap = layout.gap || 0;
  const rowGap = layout.rowGap ?? gap;
  const mainStart = row ? area.x : area.y;
  const crossStart = row ? area.y : area.x;
  const areaMain = row ? area.width : area.height;
  const areaCross = row ? area.height : area.width;
  const mainOf = (p: Sized) => (row ? p.width : p.height);
  const crossOf = (p: Sized) => (row ? p.height : p.width);

  // 1. 分行：按图元自身尺寸（grow/shrink 之前）累加，放不下就另起一行；不换行时只有一行
  const lines: Pen[][] = [];
  let current: Pen[] = [];
  let used = 0;
  for (const item of items) {
    const size = mainOf(item);
    if (wrap && current.length && used + gap + size > areaMain + EPS) {
      lines.push(current);
      current = [];
      used = 0;
    }
    used += (current.length ? gap : 0) + size;
    current.push(item);
  }
  lines.push(current);

  // 2. 每行：主轴尺寸（grow / shrink）、剩余空间、行高
  const infos = lines.map((line) => {
    const sizes = line.map(mainOf);
    const sum = () => sizes.reduce((s, v) => s + v, 0) + gap * (line.length - 1);
    let free = areaMain - sum();
    // 锁定比例的图元不参与伸缩，避免单轴变化破坏比例
    const grow = (p: Pen) => (p.ratio ? 0 : p.flex?.grow || 0);
    const shrink = (p: Pen) => (p.ratio ? 0 : p.flex?.shrink || 0);

    if (free > EPS) {
      const totalGrow = line.reduce((s, p) => s + grow(p), 0);
      if (totalGrow > 0) {
        line.forEach((p, i) => (sizes[i] += (free * grow(p)) / totalGrow));
        free = 0;
      }
    } else if (free < -EPS) {
      // 同 CSS：按 shrink × 自身尺寸加权收缩，最小保留 1
      const base = [...sizes];
      const totalWeight = line.reduce((s, p, i) => s + shrink(p) * base[i], 0);
      if (totalWeight > 0) {
        line.forEach((p, i) => (sizes[i] = Math.max(1, base[i] + (free * shrink(p) * base[i]) / totalWeight)));
        free = areaMain - sum();
      }
    }

    // 行高取行内最大交叉尺寸（传入的是原始尺寸，拉伸过的图元不会把行高撑住）
    const cross = Math.max(...line.map(crossOf));
    return { line, sizes, free, cross };
  });

  // 3. 交叉轴：不换行时唯一一行占满容器；换行时各行按 alignContent 分布
  let crossCursor = crossStart;
  let lineBetween = 0;
  if (!wrap) {
    infos[0].cross = areaCross;
  } else {
    const n = infos.length;
    const freeCross = areaCross - infos.reduce((s, info) => s + info.cross, 0) - rowGap * (n - 1);
    const alignContent = layout.alignContent || 'start';
    if (alignContent === 'stretch') {
      freeCross > 0 && infos.forEach((info) => (info.cross += freeCross / n));
    } else {
      const { offset, between } = distribute(alignContent, freeCross, n);
      crossCursor += offset;
      lineBetween = between;
    }
  }

  // 4. 行内：主轴按 justify 排列，交叉轴按 align / alignSelf 在行内对齐
  for (const info of infos) {
    const { offset, between } = distribute(layout.justify, info.free, info.line.length);
    let cursor = mainStart + offset;
    info.line.forEach((item, i) => {
      const main = info.sizes[i];
      const align = getAlign(layout, item);
      // 锁定比例的图元不拉伸，按 start 处理
      const cross = align === 'stretch' && !item.ratio ? info.cross : crossOf(item);
      const crossPos =
        align === 'end'
          ? crossCursor + info.cross - cross
          : align === 'center'
            ? crossCursor + (info.cross - cross) / 2
            : crossCursor;

      result.set(
        item.id,
        row
          ? { x: cursor, y: crossPos, width: main, height: cross }
          : { x: crossPos, y: cursor, width: cross, height: main },
      );
      cursor += main + gap + between;
    });
    crossCursor += info.cross + rowGap + lineBetween;
  }

  return result;
}

/**
 * 点 point 是否应排在兄弟图元 sibling 之前。
 * 不换行：只比较主轴中心；换行：先比较所在行（在兄弟之上即为更早的行），同一行内再比较主轴中心
 */
function isBefore(row: boolean, wrap: boolean, point: XY, sibling: Pen): boolean {
  const main = row ? point.x : point.y;
  const siblingMainCenter = row ? sibling.x + sibling.width / 2 : sibling.y + sibling.height / 2;
  if (!wrap) {
    return main < siblingMainCenter;
  }
  const cross = row ? point.y : point.x;
  const siblingCrossStart = row ? sibling.y : sibling.x;
  const siblingCrossEnd = siblingCrossStart + (row ? sibling.height : sibling.width);
  if (cross < siblingCrossStart) {
    return true;
  }
  return cross <= siblingCrossEnd && main < siblingMainCenter;
}

const centerOf = (p: Sized): XY => ({ x: p.x + p.width / 2, y: p.y + p.height / 2 });

/**
 * 按落点把被拖动的子图元插入到合适位置（实现拖动排序）。
 * 未拖动的子图元保持原有相对顺序。返回顺序是否变化。
 */
function reorderChildren(penMap: Map<string, Pen>, container: Pen, moved: Set<string>): boolean {
  const ids = container.children || [];
  const movingPens = ids
    .filter((id) => moved.has(id))
    .map((id) => penMap.get(id))
    .filter(isLayoutItem);
  if (!movingPens.length) {
    return false;
  }

  const row = container.layout.direction !== 'column';
  const wrap = !!container.layout.wrap;
  // 被拖动的多个图元之间按落点先后排序：换行时先按行（交叉轴）再按主轴
  const key = (p: Pen) => {
    const c = centerOf(p);
    return row ? [wrap ? c.y : 0, c.x] : [wrap ? c.x : 0, c.y];
  };
  movingPens.sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    return ka[0] - kb[0] || ka[1] - kb[1];
  });
  const movingIds = new Set(movingPens.map((p) => p.id));

  const result = ids.filter((id) => !movingIds.has(id));
  for (const pen of movingPens) {
    const point = centerOf(pen);
    // 插到第一个应排在它之后的未拖动兄弟之前；逐个插入，拖动的多个图元之间保持上面排好的顺序
    let i = result.findIndex((id) => {
      if (movingIds.has(id)) {
        return false;
      }
      const sibling = penMap.get(id);
      return isLayoutItem(sibling) && isBefore(row, wrap, point, sibling);
    });
    if (i < 0) {
      i = result.length;
    }
    result.splice(i, 0, pen.id);
  }

  if (result.every((id, i) => id === ids[i])) {
    return false;
  }
  container.children = result;
  return true;
}

/**
 * 拖动过程中的插入位置指示线：与 reorderChildren 使用同一判定，松手后的顺序与指示一致。
 * @param movingIds 正在拖动的图元 id（不参与比较）
 * @param point 拖动图元当前的中心点
 */
export function getFlexInsertLine(
  penMap: Map<string, Pen>,
  container: Pen,
  movingIds: Set<string>,
  point: XY,
): FlexInsertLine | undefined {
  if (!isFlexContainer(container)) {
    return;
  }
  const row = container.layout.direction !== 'column';
  const wrap = !!container.layout.wrap;
  const half = (container.layout.gap || 0) / 2;
  const siblings = (container.children || [])
    .filter((id) => !movingIds.has(id))
    .map((id) => penMap.get(id))
    .filter(isLayoutItem);

  if (!siblings.length) {
    // 空容器：画在布局区域的起始边
    const area = getContentArea(container);
    return row
      ? { x1: area.x, y1: area.y, x2: area.x, y2: area.y + area.height }
      : { x1: area.x, y1: area.y, x2: area.x + area.width, y2: area.y };
  }

  const next = siblings.find((sibling) => isBefore(row, wrap, point, sibling));
  const ref = next || siblings[siblings.length - 1];
  // 插在 next 之前 ⇒ 画在 next 的前沿；追加到末尾 ⇒ 画在最后一个兄弟的后沿。偏移半个 gap 落在间隙中间
  const edge = next ? (row ? ref.x : ref.y) - half : (row ? ref.x + ref.width : ref.y + ref.height) + half;
  return row
    ? { x1: edge, y1: ref.y, x2: edge, y2: ref.y + ref.height }
    : { x1: ref.x, y1: edge, x2: ref.x + ref.width, y2: edge };
}

/** calcFlexLayout 需要的字段（尺寸另行替换为原始尺寸） */
function pickLayoutFields(item: Pen): Pen {
  return { id: item.id, ratio: item.ratio, flex: item.flex } as Pen;
}

/**
 * 图元参与布局的原始尺寸（相当于 CSS 的 flex-basis），按轴分别判断：
 * 当前尺寸仍等于布局上次给出的尺寸 ⇒ 该轴尺寸由布局决定，用记录的原始尺寸；
 * 否则说明被手动缩放 / 撤销 / 远端修改过 ⇒ 以当前尺寸为准（记录过期也不会误用）
 */
function getBaseSize(item: Pen): Box {
  const basis = item.flexBasis;
  const same = (a: number, b: number) => Math.abs(a - b) <= EPS;
  return {
    x: item.x,
    y: item.y,
    width: basis && same(item.width, basis.layoutWidth) ? basis.width : item.width,
    height: basis && same(item.height, basis.layoutHeight) ? basis.height : item.height,
  };
}

/** 布局结果与原始尺寸不同则记录（供下次布局还原），相同则清除记录 */
function recordBaseSize(item: Pen, base: Box, rect: Box) {
  if (Math.abs(rect.width - base.width) > EPS || Math.abs(rect.height - base.height) > EPS) {
    item.flexBasis = { width: base.width, height: base.height, layoutWidth: rect.width, layoutHeight: rect.height };
  } else if (item.flexBasis) {
    delete item.flexBasis;
  }
}

/**
 * 对单个 flex 容器重新布局，直接修改 penMap 中的图元，并把快照追加到 before / after。
 * 所有参与布局的子图元都会记录快照（即使位置没变），保证拖拽 / 缩放过程中首帧快照完整，撤销可还原。
 */
function applyFlexLayout(
  penMap: Map<string, Pen>,
  container: Pen,
  before: Pen[],
  after: Pen[],
  patchFlag: PatchFlag,
  moved?: Set<string>,
) {
  if (!isFlexContainer(container)) {
    return;
  }

  if (moved?.size) {
    const oldChildren = container.children ? [...container.children] : undefined;
    if (reorderChildren(penMap, container, moved)) {
      before.push(patchClone(container, { children: oldChildren, patchFlag }));
      after.push(patchClone(container, { children: container.children, patchFlag }));
    }
  }

  const items = (container.children || []).map((id) => penMap.get(id)).filter(isLayoutItem);
  // 用原始尺寸参与计算：放大 / 收缩 / 拉伸之后容器再变化时，图元能回到原来的尺寸
  const bases = new Map(items.map((item): [string, Box] => [item.id, getBaseSize(item)]));
  const rects = calcFlexLayout(
    container,
    items.map((item) => ({ ...pickLayoutFields(item), ...bases.get(item.id) }) as Pen),
  );
  for (const item of items) {
    const rect = rects.get(item.id);
    if (!rect) {
      continue;
    }
    // 先记操作前快照（merge 时同一图元以最早一份为准），再改原始尺寸记录，
    // 这样下面 resizePen / translatePen 生成的操作后快照才带上新记录，撤销 / 重做都能还原
    before.push(patchClone(item, { patchFlag }));
    recordBaseSize(item, bases.get(item.id), rect);
    const sizeChanged = Math.abs(rect.width - item.width) > EPS || Math.abs(rect.height - item.height) > EPS;
    if (sizeChanged && item.width > 0 && item.height > 0) {
      // stretch / grow / shrink 改变尺寸：复用 resizePen，锚点 / 旋转中心 / 后代按同一套规则换算
      if (!item.pivot) {
        item.pivot = { x: item.x + item.width / 2, y: item.y + item.height / 2 };
      }
      const oldRect = { x: item.x, y: item.y, width: item.width, height: item.height };
      resizePen(penMap, rect, oldRect, item, before, after, patchFlag);
      // 嵌套：子图元本身也是 flex 容器，尺寸变了，它的子图元要重新排（resizePen 不会缩放 flex 容器的子图元）
      applyFlexLayout(penMap, item, before, after, patchFlag);
    } else {
      // 仅位移：后代随之平移，嵌套容器内部相对位置不变，无需重新布局
      translatePen(penMap, item, rect.x - item.x, rect.y - item.y, before, after, patchFlag);
    }
  }
}

/**
 * 把布局产生的快照合并进调用方的 beforeUpdate / update：
 * - beforeUpdate 同一图元只保留最早的一份（操作前的状态）；
 * - update 同一图元以布局结果为准（布局在操作之后执行）。
 */
function mergePatch(beforeUpdate: Pen[], update: Pen[], before: Pen[], after: Pen[]) {
  const beforeIds = new Set(beforeUpdate.map((p) => p.id));
  for (const pen of before) {
    if (!beforeIds.has(pen.id)) {
      beforeIds.add(pen.id);
      beforeUpdate.push(pen);
    }
  }

  const updateIndex = new Map(update.map((p, i): [string, number] => [p.id, i]));
  for (const pen of after) {
    const i = updateIndex.get(pen.id);
    if (i === undefined) {
      updateIndex.set(pen.id, update.length);
      update.push(pen);
    } else {
      const old = update[i];
      update[i] = Object.assign(old, pen, { patchFlag: (old.patchFlag || 0) | (pen.patchFlag || 0) });
    }
  }
}

/**
 * 对一组容器重新布局（非 flex 容器自动忽略），结果合并进 beforeUpdate / update。
 * @param moved 本次被拖动 / 新加入的子图元 id，用于按位置调整顺序；不传则保持现有顺序
 * @returns 是否有 flex 容器参与了布局
 */
export function relayoutFlexContainers(
  penMap: Map<string, Pen>,
  containers: Iterable<Pen | undefined>,
  beforeUpdate: Pen[],
  update: Pen[],
  patchFlag: PatchFlag = PatchFlag.Rect,
  moved?: Set<string>,
): boolean {
  const before: Pen[] = [];
  const after: Pen[] = [];
  const done = new Set<string>();
  for (const container of containers) {
    if (!isFlexContainer(container) || done.has(container.id)) {
      continue;
    }
    done.add(container.id);
    applyFlexLayout(penMap, container, before, after, patchFlag, moved);
  }
  if (!done.size) {
    return false;
  }
  mergePatch(beforeUpdate, update, before, after);
  return true;
}

// setValue 修改这些属性时，需要对所在 flex 容器（或自身作为 flex 容器）重新布局
export const FlexRelayoutKeys: string[] = ['x', 'y', 'width', 'height', 'visible', 'layout', 'container', 'ratio', 'flex'];

/** 绝对值小于 1 按参考尺寸的比例换算，否则按逻辑像素 */
function toFitOffset(value: number | undefined, size: number) {
  if (!value) {
    return 0;
  }
  return Math.abs(value) < 1 ? value * size : value;
}

/**
 * fillView 单轴计算：容器原始位置 / 尺寸 → 目标位置 / 尺寸
 * @param delta 该方向多出来的逻辑长度（画布对称扩展，两侧各 delta / 2）
 * @param extSize 扩展后的画布尺寸（比例偏移的参考值）
 * @param start / end 贴左（上）/ 贴右（下），两者都开为拉伸
 */
export function fitAxis(
  pos: number,
  size: number,
  delta: number,
  extSize: number,
  start?: boolean,
  end?: boolean,
  startOffset?: number,
  endOffset?: number,
): [number, number] {
  // 多出不足 1 像素（比例与设计稿一致）或未设置时保持原位
  if (Math.abs(delta) < 1 || (!start && !end)) {
    return [pos, size];
  }
  const so = toFitOffset(startOffset, extSize);
  const eo = toFitOffset(endOffset, extSize);
  if (start && end) {
    return [pos - delta / 2 + so, Math.max(size + delta - so - eo, 1)];
  }
  if (start) {
    return [pos - delta / 2 + so, size];
  }
  return [pos + delta / 2 - eo, size];
}
