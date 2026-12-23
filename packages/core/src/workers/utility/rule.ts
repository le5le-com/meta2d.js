import { Meta2dData, Options, GuideLine, RuleStyle, RuleConfig } from '../../types';
import {
  RuleStyleConfigs,
  RuleLineColor,
  RuleTextCorlor,
  GuideLineColor,
  GuideLineHoverColor,
  GuideLineActiveColor,
  RuleHoverTextColor,
  RuleAreaColor,
  RuleGapConfigs,
  MIN_SCALE_THRESHOLD,
  RuleGapConfig,
} from '../../const';

let dpr = 1;
let ctx: CanvasRenderingContext2D;
let width: number;
let height: number;

/** 标尺区域高亮使用的逻辑坐标矩形 */
export interface RuleArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function setRuleCtx(_ctx: CanvasRenderingContext2D, _dpr: number, w: number, h: number) {
  ctx = _ctx;
  dpr = _dpr || 1;
  width = w;
  height = h;
}

export function renderRule(
  options: Options,
  data: Meta2dData,
  guideLines?: GuideLine[],
  hoverLine?: GuideLine,
  activeRect?: RuleArea,
) {
  ctx.resetTransform();
  ctx.clearRect(0, 0, width, height);
  ctx.setTransform(new DOMMatrix().scale(dpr));

  const rule = { ...options.rule };
  if (!rule.enable) return;

  const ruleStyleConfig = RuleStyleConfigs[rule.style || RuleStyle.Simple];
  const { ruleSize } = ruleStyleConfig;
  const scale = data.scale || 1;
  const ruleGapConfig = scale < MIN_SCALE_THRESHOLD ? RuleGapConfigs.small : RuleGapConfigs.normal;

  // 计算逻辑尺寸（物理像素 / dpr）
  const logicalWidth = width / dpr;
  const logicalHeight = height / dpr;

  if (rule.background) {
    ctx.fillStyle = rule.background;
    ctx.fillRect(0, 0, logicalWidth, ruleSize);
    ctx.fillRect(0, 0, ruleSize, logicalHeight);
  }

  if (rule.areaEnable) {
    // 有选中图元时高亮选中区域，否则高亮画布区域（无固定画布尺寸时不绘制）
    const area = activeRect || (data.width && data.height ? { x: 0, y: 0, width: data.width, height: data.height } : undefined);
    area && drawRuleArea(area, data.x ?? 0, data.y ?? 0, scale, ruleSize, logicalWidth, logicalHeight, rule.areaColor);
  }

  ctx.strokeStyle = rule.color || RuleLineColor;
  ctx.lineWidth = 1;
  ctx.textBaseline = 'top';
  ctx.fillStyle = rule.textColor || rule.color || RuleTextCorlor;

  ctx.beginPath();
  if (rule.style === RuleStyle.Strip) {
    ctx.moveTo(0, ruleSize);
    ctx.lineTo(logicalWidth, ruleSize);
    ctx.moveTo(ruleSize, 0);
    ctx.lineTo(ruleSize, logicalHeight);
  }

  if (rule.style === RuleStyle.Adaptive) {
    drawAdaptiveAxis(data.x ?? 0, logicalWidth, scale, ruleStyleConfig);
    ctx.save();
    ctx.translate(0, logicalHeight);
    ctx.rotate(-Math.PI / 2);
    drawAdaptiveAxis(data.y ?? 0, logicalHeight, scale, ruleStyleConfig, true);
    ctx.restore();

    ctx.save();
    ctx.lineWidth = 1 / dpr;
    ctx.beginPath();
    const edge = alignStrokeCoordinate(ruleSize);
    ctx.moveTo(0, edge);
    ctx.lineTo(logicalWidth, edge);
    ctx.moveTo(edge, 0);
    ctx.lineTo(edge, logicalHeight);
    ctx.stroke();
    ctx.restore();
  } else {
    drawRulerAxis(data.x, logicalWidth, scale, ruleGapConfig, ruleStyleConfig);

    ctx.save();
    ctx.translate(0, logicalHeight);
    ctx.rotate(-Math.PI / 2);
    drawRulerAxis(data.y, logicalHeight, scale, ruleGapConfig, ruleStyleConfig, true);
    ctx.restore();
    ctx.stroke();
  }

  if (guideLines?.length) {
    drawGuideLines(guideLines, data.x, data.y, scale, logicalWidth, logicalHeight, rule, ruleSize);
  }

  if (hoverLine) {
    drawHoverLine(hoverLine, data.x ?? 0, data.y ?? 0, scale, ruleSize, logicalWidth, logicalHeight, rule.guidelineColor, rule.hoverTextColor);
  }
}

function getAdaptiveStep(minStep: number): number {
  const unit = 10 ** Math.floor(Math.log10(minStep));
  return [1, 2, 2.5, 5, 10].find((factor) => factor * unit >= minStep) * unit;
}

/**
 * 将线条中心对齐到物理像素网格，避免模糊：
 * 物理线宽为奇数时中心落在半像素上，偶数时落在整像素上
 */
function alignStrokeCoordinate(value: number, lineWidth = 1 / dpr): number {
  const half = (Math.max(1, Math.round(lineWidth * dpr)) % 2) / 2;
  return (Math.round(value * dpr - half) + half) / dpr;
}

function formatRuleValue(value: number, step: number): string {
  // 科学计数法同时覆盖 2.5、0.025 等步长，按有效小数位消除浮点尾差。
  const [mantissa, exponent] = step.toExponential().split('e');
  const digits = Math.min(100, Math.max(0, (mantissa.split('.')[1]?.length || 0) - Number(exponent)));
  return Number(value.toFixed(digits)).toString();
}

function drawAdaptiveAxis(
  offset: number,
  viewSize: number,
  scale: number,
  ruleStyleConfig: RuleConfig,
  isVertical = false,
) {
  const { ruleSize, minorStartPos, minorEndPos, textTop, lineWidth = 1 / dpr } = ruleStyleConfig;
  if (viewSize <= ruleSize || !Number.isFinite(offset) || !Number.isFinite(scale) || scale <= 0) return;

  ctx.save();
  ctx.lineWidth = lineWidth;
  ctx.font = '10px sans-serif';
  ctx.textAlign = 'center';
  ctx.beginPath();
  // 纵轴已逆时针旋转，其左上角空白位于局部坐标的末端。
  ctx.rect(isVertical ? 0 : ruleSize, 0, viewSize - ruleSize, ruleSize);
  ctx.clip();

  let step = getAdaptiveStep(100 / scale);
  let ticks: { pos: number; text: string }[] = [];
  while (Number.isFinite(step) && step > 0) {
    const gap = step * scale;
    const first = Math.ceil((ruleSize - offset) / gap);
    const last = Math.floor((viewSize - offset) / gap);
    // 超出安全整数范围时无法可靠区分相邻刻度，避免索引递增失效。
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last)) break;

    ticks = [];
    let minGap = 100;
    for (let index = first; index <= last; index++) {
      const text = formatRuleValue(index * step, step);
      ticks.push({ pos: offset + index * step * scale, text });
      minGap = Math.max(minGap, ctx.measureText(text).width + 16);
    }
    if (gap >= minGap) break;
    // 大数值需要更宽的文字空间；重新选档后再次测量，直至所有标签可读。
    // 除法舍入可能仍选中当前档位，强制递增以保证循环收敛。
    const nextStep = getAdaptiveStep(minGap / scale);
    step = nextStep > step ? nextStep : getAdaptiveStep(step * (1 + Number.EPSILON));
    ticks = [];
  }

  ctx.beginPath();
  for (const { pos, text } of ticks) {
    const textPos = isVertical ? viewSize - pos : pos;
    const alignedPos = alignStrokeCoordinate(pos, lineWidth);
    const strokePos = isVertical ? viewSize - alignedPos : alignedPos;
    ctx.moveTo(strokePos, minorStartPos);
    ctx.lineTo(strokePos, minorEndPos);
    ctx.fillText(text, textPos, textTop);
  }
  ctx.stroke();
  ctx.restore();
}

function drawRulerAxis(
  offset: number,
  viewSize: number,
  scale: number,
  ruleGapConfig: RuleGapConfig,
  ruleStyleConfig: RuleConfig,
  isVertical = false,
) {
  const { minorInterval, majorInterval } = ruleGapConfig;
  const { ruleSize, minorStartPos, minorEndPos, textTop } = ruleStyleConfig;
  const gap = minorInterval * scale;
  let tickIndex = -Math.ceil(offset / gap);

  for (let pos = offset + tickIndex * gap; pos <= viewSize; pos += gap, tickIndex++) {
    const renderPos = isVertical ? viewSize - pos : pos;
    const logicValue = tickIndex * minorInterval;

    if (logicValue % majorInterval === 0) {
      ctx.moveTo(renderPos, 0);
      ctx.lineTo(renderPos, ruleSize);
      ctx.fillText(logicValue.toString(), renderPos + 4, textTop);
    } else {
      ctx.moveTo(renderPos, minorStartPos);
      ctx.lineTo(renderPos, minorEndPos);
    }
  }
}

function drawGuideLines(
  guideLines: GuideLine[],
  offsetX: number,
  offsetY: number,
  scale: number,
  logicalWidth: number,
  logicalHeight: number,
  rule: Options['rule'],
  ruleSize: number,
) {
  // 按状态分组描边：普通 → 悬停 / 直接拖动 → 选中（2px），后绘制的覆盖在上层
  const groups: { color: string; width: number; match: (line: GuideLine) => boolean }[] = [
    { color: rule.guidelineColor || GuideLineColor, width: 1, match: (line) => !line.active && !line.hover },
    { color: rule.guidelineHoverColor || GuideLineHoverColor, width: 1, match: (line) => !line.active && line.hover },
    { color: rule.guidelineActiveColor || GuideLineActiveColor, width: 2, match: (line) => line.active },
  ];
  ctx.save();
  for (const { color, width, match } of groups) {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    for (const guideLine of guideLines) {
      if (!match(guideLine)) continue;
      const pos = guideLine.pos * scale;
      if (guideLine.isVertical) {
        const posX = pos + offsetX;
        ctx.moveTo(posX, 0);
        ctx.lineTo(posX, logicalHeight);
      } else {
        const posY = pos + offsetY;
        ctx.moveTo(0, posY);
        ctx.lineTo(logicalWidth, posY);
      }
    }
    ctx.stroke();
  }
  ctx.restore();

  // 悬停、拖动、选中的参考线在标尺上显示刻度值，文字颜色与线的状态色一致
  for (const guideLine of guideLines) {
    if (!guideLine.active && !guideLine.hover) continue;
    const screenPos = guideLine.pos * scale + (guideLine.isVertical ? offsetX : offsetY);
    if (screenPos < ruleSize || screenPos > (guideLine.isVertical ? logicalWidth : logicalHeight)) continue;
    const color = guideLine.active
      ? rule.guidelineActiveColor || GuideLineActiveColor
      : rule.guidelineHoverColor || GuideLineHoverColor;
    drawRuleValue(guideLine, screenPos, ruleSize, color);
  }
}

/** 在横纵标尺上绘制区域高亮，裁剪掉左上角交汇处 */
function drawRuleArea(
  area: RuleArea,
  offsetX: number,
  offsetY: number,
  scale: number,
  ruleSize: number,
  logicalWidth: number,
  logicalHeight: number,
  color?: string,
) {
  ctx.save();
  ctx.fillStyle = color || RuleAreaColor;
  const left = Math.max(ruleSize, offsetX + area.x * scale);
  const right = Math.min(logicalWidth, offsetX + (area.x + area.width) * scale);
  if (right > left) ctx.fillRect(left, 0, right - left, ruleSize);
  const top = Math.max(ruleSize, offsetY + area.y * scale);
  const bottom = Math.min(logicalHeight, offsetY + (area.y + area.height) * scale);
  if (bottom > top) ctx.fillRect(0, top, ruleSize, bottom - top);
  ctx.restore();
}

/** 绘制鼠标所在位置的实时刻度线，并在标尺上显示整数刻度值 */
function drawHoverLine(
  line: GuideLine,
  offsetX: number,
  offsetY: number,
  scale: number,
  ruleSize: number,
  logicalWidth: number,
  logicalHeight: number,
  color?: string,
  textColor?: string,
) {
  const lineColor = color || GuideLineColor;
  const screenPos = line.pos * scale + (line.isVertical ? offsetX : offsetY);
  if (screenPos < ruleSize || screenPos > (line.isVertical ? logicalWidth : logicalHeight)) return;

  ctx.save();
  ctx.strokeStyle = lineColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (line.isVertical) {
    ctx.moveTo(screenPos, 0);
    ctx.lineTo(screenPos, logicalHeight);
  } else {
    ctx.moveTo(0, screenPos);
    ctx.lineTo(logicalWidth, screenPos);
  }
  ctx.stroke();
  ctx.restore();

  drawRuleValue(line, screenPos, ruleSize, textColor || RuleHoverTextColor);
}

/** 在标尺上绘制刻度值：只绘制文字，位于线的右侧（纵向标尺旋转后为上方），与线留 3px 间距 */
function drawRuleValue(line: GuideLine, screenPos: number, ruleSize: number, color: string) {
  ctx.save();
  // 纵向标尺上的数值与刻度文字一致，旋转 -90° 后按横向方式绘制
  if (!line.isVertical) {
    ctx.translate(0, screenPos);
    ctx.rotate(-Math.PI / 2);
  } else {
    ctx.translate(screenPos, 0);
  }
  ctx.font = '10px sans-serif';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(String(line.pos), 3, ruleSize / 2);
  ctx.restore();
}
