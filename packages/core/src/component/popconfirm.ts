import type { Meta2d } from '../meta2d';
import type { Pen } from '../models/pen/pen';
import { t } from '../locale';

/** 画布交互事件的轻量确认框。 */
export class Popconfirm {
  readonly box = document.createElement('dialog');
  private readonly title = document.createElement('p');
  private readonly cancel = document.createElement('button');
  private readonly confirm = document.createElement('button');
  private readonly arrow = document.createElement('div');
  private resolve?: (confirmed: boolean) => void;
  private destroyed = false;

  constructor(private meta2d: Meta2d) {
    const style = document.createElement('style');
    const actions = document.createElement('div');

    this.box.className = 'meta2d-popconfirm';
    this.box.setAttribute('aria-labelledby', 'meta2d-popconfirm-title');
    this.title.id = 'meta2d-popconfirm-title';
    this.title.className = 'meta2d-popconfirm-title';
    this.cancel.type = 'button';
    this.cancel.className = 'meta2d-popconfirm-cancel';
    this.cancel.autofocus = true;
    this.cancel.addEventListener('click', () => this.box.close('cancel'));
    this.confirm.type = 'button';
    this.confirm.className = 'meta2d-popconfirm-confirm';
    this.confirm.addEventListener('click', () => this.box.close('confirm'));
    actions.className = 'meta2d-popconfirm-actions';
    actions.append(this.cancel, this.confirm);
    this.arrow.className = 'meta2d-popconfirm-arrow';
    this.arrow.setAttribute('aria-hidden', 'true');
    this.box.append(this.title, actions, this.arrow);
    this.box.addEventListener('close', this.onClose);

    style.textContent = `
      .meta2d-popconfirm {
        position: absolute;
        inset: auto;
        z-index: 1000;
        box-sizing: border-box;
        width: max-content;
        height: auto;
        overflow: visible;
        max-width: min(320px, calc(100% - 16px));
        margin: 0;
        padding: 16px;
        border: 1px solid #e7e7e7;
        border-radius: 6px;
        background: #fff;
        color: rgba(0, 0, 0, 0.9);
        box-shadow: 0 3px 14px 2px rgba(0, 0, 0, 0.12);
        font: 13px/22px Arial, sans-serif;
      }
      .meta2d-popconfirm[open] { display: block; }
      .meta2d-popconfirm-arrow {
        position: absolute;
        width: 0;
        height: 0;
        border: 10px solid transparent;
        border-top-color: #fff;
        bottom: -19px;
        left: 50%;
        transform: translateX(-50%);
        pointer-events: none;
      }
      .meta2d-popconfirm.below .meta2d-popconfirm-arrow {
        top: -19px;
        bottom: auto;
        border-top-color: transparent;
        border-bottom-color: #fff;
      }
      .meta2d-popconfirm-title { margin: 0 0 16px; overflow-wrap: anywhere; }
      .meta2d-popconfirm-actions { display: flex; justify-content: flex-end; gap: 8px; }
      .meta2d-popconfirm-actions button {
        min-width: 48px;
        min-height: 28px;
        padding: 2px 8px;
        border: 1px solid #dcdcdc;
        border-radius: 3px;
        background: #fff;
        color: inherit;
        cursor: pointer;
      }
      .meta2d-popconfirm-actions .meta2d-popconfirm-confirm {
        border-color: #0052d9;
        background: #0052d9;
        color: #fff;
      }
      .meta2d-popconfirm-actions button:focus-visible { outline: 2px solid #0052d9; outline-offset: 2px; }
    `;
    meta2d.shadowRoot.append(style, this.box);
  }

  showModal(pen: Pen, title?: string): Promise<boolean> {
    if (this.destroyed) return Promise.resolve(false);

    this.title.textContent = title || t('确认执行操作吗？');
    this.cancel.textContent = t('取消');
    this.confirm.textContent = t('确定');
    this.box.show();
    this.position(pen);

    return new Promise((resolve) => {
      this.resolve = resolve;
      this.cancel.focus();
    });
  }

  destroy() {
    this.destroyed = true;
    this.resolve?.(false);
    this.resolve = undefined;
    if (this.box.open) this.box.close('cancel');
    this.box.remove();
  }

  private onClose = () => {
    const confirmed = this.box.returnValue === 'confirm';
    this.box.returnValue = '';
    this.resolve?.(confirmed);
    this.resolve = undefined;
  };

  private position(pen: Pen) {
    const hostRect = this.meta2d.getBoundingClientRect();
    const canvasRect = this.meta2d.topElement.getBoundingClientRect();
    const mouse = this.meta2d.mousePos;
    let x = canvasRect.left - hostRect.left + mouse.offsetX;
    let y = canvasRect.top - hostRect.top + mouse.offsetY;

    if (!Number.isFinite(mouse.offsetX) || !Number.isFinite(mouse.offsetY)) {
      const rect = (pen.calculative as { worldRect?: { x: number; y: number; width: number; height: number } })
        ?.worldRect;
      const scale = this.meta2d.data.scale || 1;
      x = this.meta2d.data.x + ((rect?.x ?? pen.x) + (rect?.width ?? pen.width) / 2) * scale;
      y = this.meta2d.data.y + ((rect?.y ?? pen.y) + (rect?.height ?? pen.height) / 2) * scale;
    }

    const boxRect = this.box.getBoundingClientRect();
    const gap = 10;
    const left = Math.max(8, Math.min(x - boxRect.width / 2, hostRect.width - boxRect.width - 8));
    let top = y - boxRect.height - gap;
    const below = top < 8;
    if (below) top = y + gap;
    top = Math.max(8, Math.min(top, hostRect.height - boxRect.height - 8));
    this.box.classList.toggle('below', below);
    // 弹框靠近左右边缘时，箭头仍指向触发位置，并避开圆角。
    this.arrow.style.left = `${Math.max(16, Math.min(x - left, boxRect.width - 16))}px`;
    this.box.style.left = `${left}px`;
    this.box.style.top = `${top}px`;
  }
}
