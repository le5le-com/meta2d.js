import { cssToCanvasLinerGradient, cssToCanvasRadialGradient, Gradient } from '@meta2d/core';

/** 1.0 早期的起止颜色渐变，0 度为从左到右；CSS 渐变 90 度才是从左到右，因此角度加 90。 */
export const convertLegacyGradient = (from: string, to: string, angle: number, radius?: number): Gradient | undefined => {
  if (!from || !to) {
    return undefined;
  }
  const colorStops = [
    { i: 0, color: from },
    { i: 1, color: to },
  ];
  if (radius !== undefined) {
    // 1.0 外圆半径为长边的一半，内圆半径为外圆的 radius 倍
    return { type: 2, x0: 0.5, y0: 0.5, x1: 0.5, y1: 0.5, r0: radius / 2, r1: 0.5, colorStops };
  }
  // 仅借用坐标计算；颜色直接赋值，兼容 red 等颜色名
  return { ...cssToCanvasLinerGradient(`linear-gradient(${(Number(angle) || 0) + 90}deg,#000 0%,#000 100%)`), colorStops };
};

/** 图标渐变。径向时与 1.0 一致：居中，外圆半径为长边的一半，内圆半径为外圆的 radius 倍。 */
export const convertIconGradient = (css: any, radial: boolean, radius?: number): Gradient | undefined => {
  const gradient = parseGradient(css);
  if (!gradient || !radial) {
    return gradient;
  }
  return { type: 2, x0: 0.5, y0: 0.5, x1: 0.5, y1: 0.5, r0: (radius || 0) / 2, r1: 0.5, colorStops: gradient.colorStops };
};

/** 解析 1.0 渐变字符串；缺失或没有有效颜色时返回 undefined，由调用方回退为纯色。 */
export const parseGradient = (css: any, radial = false): Gradient | undefined => {
  if (typeof css !== 'string') {
    return undefined;
  }
  const gradient = radial ? cssToCanvasRadialGradient(css) : cssToCanvasLinerGradient(css);
  return gradient?.colorStops?.length ? gradient : undefined;
};
