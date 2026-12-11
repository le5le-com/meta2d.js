import { formPen } from './common';
import { pSBC } from '@meta2d/core/src/utils';
import type { Pen } from '@meta2d/core/src/models/pen';
import type { Meta2d } from '@meta2d/core';

export const switchDefine = {
  type: 'switch',
  mouseDown,
  beforeUpdate,
  draw: le5leSwitch,
  changeTheme,
};

/** 开关扩展属性：开/关值、开关内文字。 */
type SwitchPen = formPen & {
  switchValues?: string; // 预设的开/关值，见 SWITCH_VALUES
  onValue?: unknown; // 打开时写入 value 的值（JS 等高级用法，优先级高于 switchValues）
  offValue?: unknown; // 关闭时写入 value 的值
  onText?: string; // 打开时开关内显示的文字
  offText?: string; // 关闭时开关内显示的文字
  __val?: Record<string, unknown>;
};

/** 预设的开/关值对：[开时的值, 关时的值]。 */
const SWITCH_VALUES: Record<string, [unknown, unknown]> = {
  number: [1, 0],
  boolean: [true, false],
  onOff: ['ON', 'OFF'],
  openClose: ['open', 'close'],
};

/** 当前生效的开/关值对；未配置时返回 undefined，此时只切换 checked、不写 value。 */
function valuePair(pen: SwitchPen): [unknown, unknown] | undefined {
  if (pen.onValue !== undefined || pen.offValue !== undefined) {
    return [pen.onValue ?? true, pen.offValue ?? false];
  }
  return pen.switchValues ? SWITCH_VALUES[pen.switchValues] : undefined;
}

/** 数据绑定只下发 value 时，按开时的值反推 checked；用宽松比较兼容 1 与 '1'。 */
function beforeUpdate(this: Meta2d, pen: SwitchPen) {
  const val = pen.__val;
  if (!val || !('value' in val) || 'checked' in val) return true;
  // 本次更新可能只带 value，配置项需与 penMap 中的当前图元合并
  const current = this.penMap.get(pen.id) as SwitchPen | undefined;
  const pair = valuePair({ ...current, ...pen } as SwitchPen);
  if (pair) {
    pen.checked = String(val.value) === String(pair[0]);
  }
  return true;
}

/** 在开关轨道内、滑块另一侧绘制文字。 */
function drawInnerText(ctx: CanvasRenderingContext2D, pen: SwitchPen, x: number, y: number, w: number, h: number) {
  const text = pen.checked ? pen.onText : pen.offText;
  if (!text) return;
  ctx.save();
  ctx.fillStyle = pen.textColor || '#ffffff';
  ctx.font = `${pen.fontWeight || ''} ${Math.max(10, h * 0.5)}px ${pen.fontFamily || 'Arial'}`.trim();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  // 打开时滑块在右侧，文字放左侧；关闭时相反
  const cx = pen.checked ? x + (w - h) / 2 + h / 4 : x + h + (w - h) / 2 - h / 4;
  ctx.fillText(text, cx, y + h / 2, Math.max(0, w - h - 4));
  ctx.restore();
}

export function le5leSwitch(ctx: CanvasRenderingContext2D, pen: SwitchPen) {
  let x = pen.x;
  let y = pen.y;
  let w = pen.width;
  let h = pen.height;
  if (w < h * 1.5) {
    w = 1.5 * h;
  }
  ctx.beginPath();
  ctx.arc(x + h / 2, y + h / 2, h / 2, Math.PI / 2, (Math.PI * 3) / 2);
  ctx.lineTo(x + w - h / 2, y);
  ctx.arc(x + w - h / 2, y + h / 2, h / 2, -Math.PI / 2, Math.PI / 2);
  ctx.lineTo(x + h / 2, y + h);
  if (pen.checked) {
    ctx.fillStyle = pen.onColor;
    if (pen.disabled || pen.disable) {
      ctx.fillStyle = pen.disableOnColor || pSBC(0.6, pen.onColor);
    }
    if (pen.lineWidth) {
      ctx.strokeStyle = pen.onStrokeColor;
      ctx.stroke();
    }
    ctx.fill();
    ctx.closePath();
    ctx.beginPath();
    ctx.fillStyle = '#ffffff';
    ctx.moveTo(x + h * 2, y + h / 2);
    ctx.arc(x + w - h / 2, y + h / 2, h / 2 > 2 ? h / 2 - 2 : 1, 0, Math.PI * 2);

    ctx.fill();
  } else {
    ctx.fillStyle = pen.offColor;
    if (pen.disabled || pen.disable) {
      ctx.fillStyle = pen.disableOffColor || pSBC(0.6, pen.offColor);
    }
    if (pen.lineWidth) {
      ctx.strokeStyle = pen.offStrokeColor;
      ctx.stroke();
    }
    ctx.fill();
    ctx.closePath();
    ctx.beginPath();
    ctx.fillStyle = '#ffffff';
    ctx.moveTo(x + h, y + h / 2);
    ctx.arc(x + h / 2, y + h / 2, h / 2 > 2 ? h / 2 - 2 : 1, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.closePath();
  drawInnerText(ctx, pen, x, y, w, h);
}

function mouseDown(this: Meta2d, _pen: Pen, e: any) {
  const pen: any = this.penMap.get(_pen.id);
  if (!pen) {
    return;
  }
  if (pen.disableDefaultClick) {
    return;
  }
  if (pen.disabled || pen.disable) {
    return;
  }

  const checked = !pen.checked;
  const pair = valuePair(pen);
  this.setValue(pair ? { id: pen.id, checked, value: checked ? pair[0] : pair[1] } : { id: pen.id, checked });
  this.emitter.emit('valueUpdate', pen);
}

function changeTheme(this: Meta2d, pen: formPen, styles: Record<string, string>) {
  pen.onStrokeColor = styles.borderColor || pen.onStrokeColor;
  pen.offStrokeColor = styles.borderColor || pen.offStrokeColor;
}
