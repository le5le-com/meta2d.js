import { EachView, getClipRect, getTemplatePens, Pen } from '../../models';
import { rectangle } from './rectangle';

/**
 * each 循环容器的绘制（render 线程）：先画容器自身，再把实例表里每一项的模板子树平移后各画一遍。
 *
 * 实例不是真实图元。每项用「影子对象」代替模板图元：以模板图元为原型、叠加本项覆盖属性，
 * 交给 render 原有的 renderPens 绘制。影子对象上：
 * - id 换成唯一的实例 id：render 按 id 判断的悬停 / 选中 / 文字外溢不会误认成模板；
 *   GIF 且图片地址没变时保留模板 id，共用模板的 GIF 播放器，所有实例同步播放；
 * - 去掉 parentId：可见性在 getTemplatePens 里按模板子树判断（运行态模板根被隐藏，实例照常画）；
 * - 文字排版（textLines / textBox）、填充样式写在影子对象自身，各项互不影响。
 */

export interface EachDrawHost {
  penMap: () => Map<string, Pen>;
  renderPens: (ctx: OffscreenCanvasRenderingContext2D, pens: Pen[]) => void;
}

let host: EachDrawHost | undefined;

/** render 线程初始化时调用，提供 penMap 与绘制函数 */
export function setEachDrawHost(value: EachDrawHost) {
  host = value;
}

// 影子对象缓存：实例表对象换了（主线程重新生成、补丁送来新对象）就整体作废
const shadowCache = new WeakMap<EachView, Map<string, Shadow>>();

type Shadow = Pen & {
  // 影子对象排版文字时模板根图元的位置和尺寸：模板平移（滚动）时整体平移文字，尺寸变了重新排版
  __rootX?: number;
  __rootY?: number;
  __rootW?: number;
  __rootH?: number;
};

export function eachDraw(ctx: OffscreenCanvasRenderingContext2D, pen: Pen) {
  rectangle(ctx as unknown as CanvasRenderingContext2D, pen);

  const view = pen.eachView;
  if (!host || !view?.items?.length) {
    return;
  }
  const penMap = host.penMap();
  const root = penMap.get(view.template);
  if (!root || !pen.container) {
    return;
  }
  const templatePens = getTemplatePens(penMap, root);
  let cache = shadowCache.get(view);
  if (!cache) {
    cache = new Map();
    shadowCache.set(view, cache);
  }

  const clip = getClipRect(pen);
  // 第 1 项当前位置 = 未滚动原点 - 容器滚动距离（与主线程 getScrollRange、滚动条同一套算法）
  const s = pen.scrollOffset;
  const ox = view.x - (s?.x || 0);
  const oy = view.y - (s?.y || 0);
  ctx.save();
  ctx.beginPath();
  ctx.rect(clip.x, clip.y, clip.width, clip.height);
  ctx.clip();
  view.items.forEach((inst, k) => {
    const x = ox + inst.dx;
    const y = oy + inst.dy;
    // 只画落在容器视口内的项（数据再多，每次也只画看得见的几项）
    if (x > clip.x + clip.width || x + root.width < clip.x || y > clip.y + clip.height || y + root.height < clip.y) {
      return;
    }
    // 实例改了状态（showChild）或显隐时，按实例自己的值筛选要画的模板图元
    const pens = overridesTree(inst.props) ? getTemplatePens(penMap, root, inst.props) : templatePens;
    const shadows = pens.map((tpl) => {
      const shadow = getShadow(cache, k, inst.props?.[tpl.id], tpl, root);
      return pen.eachHover?.k === k && pen.eachHover.penId === tpl.id ? hoverShadow(shadow) : shadow;
    });
    ctx.save();
    // 影子对象按模板根的坐标画（继承自原型），平移到本项的位置
    ctx.translate(x - root.x, y - root.y);
    host.renderPens(ctx, shadows);
    ctx.restore();
    // renderPens 绘制时会把半像素对齐写到影子对象自身的 x / y 上：删掉，继续跟随模板的实时几何
    for (const shadow of shadows) {
      delete shadow.x;
      delete shadow.y;
      delete shadow.ex;
      delete shadow.ey;
      // 第一次排版后记下模板根的位置和尺寸（见 syncTextCache）
      if (shadow.textLines && Object.prototype.hasOwnProperty.call(shadow, 'textLines') && (shadow as Shadow).__rootX === undefined) {
        recordRoot(shadow as Shadow, root);
      }
    }
  });
  ctx.restore();
}

/** 实例是否覆盖了影响子树筛选的属性 */
function overridesTree(props?: Record<string, Record<string, unknown>>) {
  for (const id in props) {
    if ('showChild' in props[id] || 'visible' in props[id]) {
      return true;
    }
  }
  return false;
}

function getShadow(cache: Map<string, Shadow>, k: number, props: Record<string, unknown> | undefined, tpl: Pen, root: Pen) {
  const key = k + ':' + tpl.id;
  let shadow = cache.get(key);
  // render 收到补丁时可能换掉模板图元对象：原型不对就重建
  if (!shadow || Object.getPrototypeOf(shadow) !== tpl) {
    shadow = Object.create(tpl) as Shadow;
    props && Object.assign(shadow, props);
    // 文字排版、绘制缓存都要影子对象自己的：不能顺着原型用模板的（模板的文字是模板自己的值）
    shadow.textLines = undefined;
    shadow.textBox = undefined;
    shadow.calculative = tpl.calculative ? { ...tpl.calculative } : undefined;
    // GIF 且图片地址没变：保留模板 id，共用模板的 GIF 播放器
    const shareGif = tpl.type === 'gif' && shadow.image === tpl.image;
    shadow.id = shareGif ? tpl.id : `${tpl.id}@${k}`;
    shadow.parentId = undefined;
    // 运行态模板根被隐藏，实例按模板原来的显隐照常画（隐藏的子孙已被 getTemplatePens 过滤）；
    // 实例自己覆盖了 visible: false（字段映射 / 设置属性）时不画
    shadow.visible = props?.visible !== false;
    cache.set(key, shadow);
    return shadow;
  }
  syncTextCache(shadow, root);
  return shadow;
}

/** 影子对象自身排过的文字：模板根平移了就跟着平移，尺寸变了就清掉重新排版 */
function syncTextCache(shadow: Shadow, root: Pen) {
  if (shadow.__rootX === undefined) {
    return;
  }
  if (shadow.__rootW !== root.width || shadow.__rootH !== root.height) {
    shadow.textLines = undefined;
    shadow.textBox = undefined;
    shadow.__rootX = undefined;
    return;
  }
  const dx = root.x - shadow.__rootX;
  const dy = root.y - shadow.__rootY;
  if (!dx && !dy) {
    return;
  }
  shadow.textLines?.forEach((line) => shiftRect(line, dx, dy));
  shadow.textBox && shiftRect(shadow.textBox as Pen, dx, dy);
  recordRoot(shadow, root);
}

function recordRoot(shadow: Shadow, root: Pen) {
  shadow.__rootX = root.x;
  shadow.__rootY = root.y;
  shadow.__rootW = root.width;
  shadow.__rootH = root.height;
}

function shiftRect(rect: { x?: number; y?: number; ex?: number; ey?: number }, dx: number, dy: number) {
  rect.x !== undefined && (rect.x += dx);
  rect.y !== undefined && (rect.y += dy);
  rect.ex !== undefined && (rect.ex += dx);
  rect.ey !== undefined && (rect.ey += dy);
}

/** 悬停的实例图元：在影子对象上再叠一层悬停样式（render 只按 hoverId 判断，实例要自己处理） */
function hoverShadow(shadow: Pen): Pen {
  const hover = Object.create(shadow) as Pen;
  shadow.hoverColor && (hover.color = shadow.hoverColor);
  shadow.hoverBackground && (hover.background = shadow.hoverBackground);
  shadow.textHoverColor && (hover.textColor = shadow.textHoverColor);
  return hover;
}
