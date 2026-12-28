import { Pen } from './pen';
import { EachView } from './types';

// each 循环容器：主线程和 worker（render 的 eachDraw、滚动条）共用的纯函数。
// 主线程逻辑（实例表、命中、事件、预览、滚动联动）在 models/container/each.ts

export function isEachContainer(pen?: Pen): boolean {
  return !!pen && pen.type === 'each' && !!pen.container;
}

/** each 的模板根图元：配置的 template，没配时取第一个子图元；必须仍挂在该 each 下 */
export function getEachTemplate(each: Pen, penMap: Map<string, Pen>): Pen | undefined {
  const template = penMap.get(each.each?.template || each.children?.[0]);
  return template && template.parentId === each.id ? template : undefined;
}

/**
 * 模板子树中要绘制的图元（含根，按层级从下到上）：
 * 根图元的 visible 不看（运行态模板被隐藏，实例照常画）；子孙按自身 visible 和祖先的 showChild 过滤。
 * props 为某个实例的覆盖属性（模板图元 id → 属性）：实例改了 showChild / visible 时按实例的值过滤
 */
export function getTemplatePens(
  penMap: Map<string, Pen>,
  root: Pen,
  props?: Record<string, Record<string, unknown>>,
): Pen[] {
  const list: Pen[] = [];
  const walk = (pen: Pen) => {
    list.push(pen);
    const own = props?.[pen.id];
    // 字段映射来的值可能是字符串，转成数字；空值表示显示全部
    const raw = own && 'showChild' in own ? own.showChild : pen.showChild;
    const showChild = raw === undefined || raw === null || raw === '' ? undefined : Number(raw);
    pen.children?.forEach((id, i) => {
      const child = penMap.get(id);
      const visible = props?.[id] && 'visible' in props[id] ? props[id].visible : child?.visible;
      if (!child || visible === false || (showChild !== undefined && showChild !== i)) {
        return;
      }
      walk(child);
    });
  };
  walk(root);
  return list.sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
}

/**
 * 实例内容范围（画布坐标，当前滚动位置下）：模板根图元矩形按所有实例偏移求并集。
 * 起点用实例表记录的未滚动原点减去滚动距离，不读模板根的实时坐标
 */
export function getEachContentRect(
  view: EachView | undefined,
  penMap: Map<string, Pen>,
  scroll?: { x: number; y: number },
) {
  const root = view && penMap.get(view.template);
  if (!root) {
    return;
  }
  const ox = view.x - (scroll?.x || 0);
  const oy = view.y - (scroll?.y || 0);
  let x1 = ox;
  let y1 = oy;
  let x2 = ox + root.width;
  let y2 = oy + root.height;
  for (const inst of view.items) {
    x1 = Math.min(x1, ox + inst.dx);
    y1 = Math.min(y1, oy + inst.dy);
    x2 = Math.max(x2, ox + inst.dx + root.width);
    y2 = Math.max(y2, oy + inst.dy + root.height);
  }
  return { x1, y1, x2, y2 };
}
