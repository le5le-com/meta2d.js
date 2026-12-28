import { getAncestorClipRects, getClipRect, getEachContentRect, getScrollEndPadding, isEffectiveVisible, Pen, Rect } from '../../models';

// render 线程：滚动容器 / each 容器的滚动条绘制（renderPens 画完图元后调用）

/**
 * 滚动容器 / each 容器的滚动条：内容（直接子图元外接矩形，加回已滚动距离）超出视口时显示。
 * 计算与主线程 getScrollRange 一致；scrollOffset 由主线程随补丁同步过来。
 * 默认：手动滚动方向上显示；开启自动滚动时默认不显示（无缝循环会复制内容，滚动条没有意义），可用 scrollbar.show 指定
 */
export function renderScrollbar(ctx: OffscreenCanvasRenderingContext2D, pen: Pen, penMap: Map<string, Pen>) {
  const cfg = pen.scroll;
  const bar = cfg?.scrollbar;
  const show = bar?.show ?? (cfg?.autoplay?.enable ? 'none' : 'always');
  if (show === 'none' || !pen.children?.length || !isEffectiveVisible(pen, penMap)) {
    return;
  }
  const view = getClipRect(pen);
  if (!(view.width > 0 && view.height > 0)) {
    return;
  }
  // each：内容是实例表铺开的范围（模板在运行态被隐藏，不能按子图元算）
  const eachRect = pen.eachView && getEachContentRect(pen.eachView, penMap, pen.scrollOffset);
  let x1 = eachRect ? eachRect.x1 : Infinity;
  let y1 = eachRect ? eachRect.y1 : Infinity;
  let x2 = eachRect ? eachRect.x2 : -Infinity;
  let y2 = eachRect ? eachRect.y2 : -Infinity;
  for (const id of eachRect ? [] : pen.children) {
    const child = penMap.get(id);
    if (!child || child.visible === false) {
      continue;
    }
    x1 = Math.min(x1, child.x);
    y1 = Math.min(y1, child.y);
    x2 = Math.max(x2, child.x + child.width);
    y2 = Math.max(y2, child.y + child.height);
  }
  if (x1 === Infinity) {
    return;
  }
  const s = pen.scrollOffset || { x: 0, y: 0 };
  // 末端加上右 / 下内边距（与主线程 getScrollRange 一致）
  const end = getScrollEndPadding(pen);
  x1 += s.x;
  x2 += s.x + end.right;
  y1 += s.y;
  y2 += s.y + end.bottom;
  if (cfg?.content?.auto === false) {
    cfg.content.width > 0 && (x2 = Math.max(x2, view.x + cfg.content.width));
    cfg.content.height > 0 && (y2 = Math.max(y2, view.y + cfg.content.height));
  }
  const minX = Math.min(0, x1 - view.x);
  const maxX = Math.max(0, x2 - view.x - view.width);
  const minY = Math.min(0, y1 - view.y);
  const maxY = Math.max(0, y2 - view.y - view.height);

  const direction = cfg?.direction || 'vertical';
  const showY = direction !== 'horizontal' && maxY - minY > 0.5;
  const showX = direction !== 'vertical' && maxX - minX > 0.5;
  if (!showX && !showY) {
    return;
  }

  const size = bar?.size > 0 ? bar.size : 6;
  const radius = bar?.radius ?? size / 2;
  const gap = 2; // 滚动条离视口边缘的距离
  const minThumb = size * 3;

  ctx.save();
  // 嵌套在其他滚动容器里时，同样被外层视口裁剪
  getAncestorClipRects(pen, penMap)?.forEach((r) => {
    ctx.beginPath();
    ctx.rect(r.x, r.y, r.width, r.height);
    ctx.clip();
  });
  ctx.beginPath();
  ctx.rect(view.x, view.y, view.width, view.height);
  ctx.clip();

  const drawBar = (track: Rect, thumb: Rect) => {
    if (bar?.trackColor) {
      ctx.fillStyle = bar.trackColor;
      ctx.beginPath();
      ctx.roundRect(track.x, track.y, track.width, track.height, radius);
      ctx.fill();
    }
    ctx.fillStyle = bar?.color || '#8c8c8c99';
    ctx.beginPath();
    ctx.roundRect(thumb.x, thumb.y, thumb.width, thumb.height, radius);
    ctx.fill();
  };

  // 两个方向都显示时，各自让出另一个滚动条的位置，避免在右下角交叠
  if (showY) {
    const len = view.height - gap * 2 - (showX ? size + gap : 0);
    const total = view.height + maxY - minY;
    const thumbLen = Math.min(len, Math.max(minThumb, (len * view.height) / total));
    const pos = ((s.y - minY) / (maxY - minY)) * (len - thumbLen);
    const x = view.x + view.width - gap - size;
    const y = view.y + gap;
    drawBar({ x, y, width: size, height: len }, { x, y: y + pos, width: size, height: thumbLen });
  }
  if (showX) {
    const len = view.width - gap * 2 - (showY ? size + gap : 0);
    const total = view.width + maxX - minX;
    const thumbLen = Math.min(len, Math.max(minThumb, (len * view.width) / total));
    const pos = ((s.x - minX) / (maxX - minX)) * (len - thumbLen);
    const x = view.x + gap;
    const y = view.y + view.height - gap - size;
    drawBar({ x, y, width: len, height: size }, { x: x + pos, y, width: thumbLen, height: size });
  }
  ctx.restore();
}
