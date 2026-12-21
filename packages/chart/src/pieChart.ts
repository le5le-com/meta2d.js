import { ChartPen, getColors, getItemName, getNumericValue, getSeries, parseRadius } from './common';
import { animatedValues, ChartDrawEnv } from './animate';

const START_ANGLE = -Math.PI / 2;

/** 绘制单环或多环饼图，并支持标签及引导线。 */
export function pieChart(ctx: CanvasRenderingContext2D, pen: ChartPen, env?: ChartDrawEnv) {
  const series = getSeries(pen);
  if (!series.length) return;
  const colors = getColors(pen);
  const centerX = pen.x + pen.width / 2;
  const centerY = pen.y + pen.height / 2;
  const baseRadius = Math.min(pen.width, pen.height) / 2;

  // 动画对象是每个扇区的结束角（累计角度）：数据变化时扇区边界平滑移动；入场时整圈从起始角展开
  const targetEnds = series.flatMap((items) => {
    const total = items.reduce<number>((sum, item) => sum + Math.max(0, getNumericValue(item)), 0);
    let acc = START_ANGLE;
    return items.map((item) => (acc += total ? (Math.max(0, getNumericValue(item)) / total) * Math.PI * 2 : 0));
  });
  const shownEnds = animatedValues(pen, env, targetEnds, () => START_ANGLE);

  let colorIndex = 0;
  let offset = 0;
  series.forEach((items, seriesIndex) => {
    const seriesOffset = offset;
    offset += items.length;
    const radius = pen.chartsRadius?.[seriesIndex] || [];
    const inner = parseRadius(radius[0], baseRadius, series.length > 1 ? (baseRadius * seriesIndex) / series.length : 0);
    const outer = parseRadius(radius[1], baseRadius, (baseRadius * (seriesIndex + 1)) / series.length);
    if (outer <= inner) return;
    const total = items.reduce<number>((sum, item) => sum + Math.max(0, getNumericValue(item)), 0);
    if (!total) return;
    let start = START_ANGLE;
    items.forEach((item, itemIndex) => {
      const end = shownEnds[seriesOffset + itemIndex];
      const color = colors[colorIndex++ % colors.length];
      // 动画中扇区可能还没展开（宽度为 0），跳过绘制避免出现零宽描边和重叠标签
      if (end - start <= 1e-4) {
        start = end;
        return;
      }
      ctx.save();
      ctx.beginPath();
      ctx.arc(centerX, centerY, outer, start, end);
      ctx.arc(centerX, centerY, inner, end, start, true);
      ctx.closePath();
      ctx.fillStyle = color;
      // 扇区分隔线颜色：深色大屏上需与背景一致，默认白色
      ctx.strokeStyle = pen.borderColor || '#fff';
      ctx.lineWidth = Math.max(1, pen.lineWidth || 2);
      ctx.fill();
      ctx.stroke();
      const angle = (start + end) / 2;
      const labelLine = pen.tickLabel?.labelLine?.show !== false;
      const showLabel = pen.tickLabel?.show !== false;
      const inside = !!(pen.tickLabel as any)?.position && ['inner', 'inside'].includes((pen.tickLabel as any).position);
      const labelRadius = inside ? (inner + outer) / 2 : outer + 10;
      const lx = centerX + labelRadius * Math.cos(angle);
      const ly = centerY + labelRadius * Math.sin(angle);
      if (!inside && labelLine) {
        ctx.beginPath();
        ctx.moveTo(centerX + outer * Math.cos(angle), centerY + outer * Math.sin(angle));
        ctx.lineTo(lx, ly);
        ctx.strokeStyle = color;
        ctx.stroke();
      }
      if (showLabel) {
        ctx.fillStyle = inside ? '#fff' : pen.tickLabel?.color || pen.color || '#666';
        ctx.font = `${pen.tickLabel?.fontSize || pen.fontSize || 12}px ${pen.tickLabel?.fontFamily || pen.fontFamily || 'Arial'}`;
        ctx.textAlign = Math.cos(angle) < 0 ? 'right' : 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(getItemName(item, 0), lx + (inside ? 0 : Math.cos(angle) < 0 ? -5 : 5), ly);
      }
      ctx.restore();
      start = end;
    });
  });
}
