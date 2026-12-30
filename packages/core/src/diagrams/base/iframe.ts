import { Meta2d } from '../../meta2d';
import { Pen } from '../../models';
import { Mode } from '../../types';
import { moveToTop, resetElement } from './reuse';

interface IframePen extends Pen {
  /**
   * 判断是否为同一页面的方式，相同则不重新加载：
   * - id（默认）：比较地址中的 id 参数，没有 id 参数时比较完整地址
   * - url：比较完整地址
   */
  iframeMatch?: 'id' | 'url';
  /** iframe 的 allow 属性，如 'camera; microphone'。 */
  allow?: string;
  /** iframe 的 referrerPolicy 属性。 */
  referrerPolicy?: ReferrerPolicy;
  /** iframe 的 sandbox 属性，如 'allow-scripts allow-same-origin'。 */
  sandbox?: string;
}

/**
 * 切换图纸前调用：把当前 iframe 容器移出图元表，避免随旧图元一起销毁。
 * 容器必须一直留在 DOM 中，iframe 移出后再插入会重新加载。
 */
export function cacheIframes(meta2d: Meta2d) {
  for (const pen of meta2d.penMap.values()) {
    const div = pen.type === 'iframe' && meta2d.componentElementMap.get(pen.id);
    if (!div || div.children[0]?.tagName !== 'IFRAME') {
      continue;
    }
    if (div.hasAttribute(OPERATIONAL_RECT_ATTR)) {
      closeOperationalRect(meta2d, div);
    }
    meta2d.componentElementMap.delete(pen.id);
    meta2d.cachedElements.add(div);
  }
}

function getIframeKey(url: string, match: IframePen['iframeMatch']): string {
  if (match === 'url') {
    return url;
  }
  try {
    return new URL(url, window.location.href).searchParams.get('id') || url;
  } catch {
    return url;
  }
}

function isSameIframe(pen: IframePen, iframe: Element, url: string) {
  const src = iframe.getAttribute('src') || '';
  return getIframeKey(src, pen.iframeMatch) === getIframeKey(url, pen.iframeMatch);
}

// 取出可复用的 iframe 容器，并清除旧图元留下的样式和可操作区域
function takeCachedIframe(meta2d: Meta2d, pen: IframePen, parent: HTMLElement): HTMLElement | undefined {
  if (!pen.iframe) {
    return undefined;
  }
  // 权限等属性只在加载时生效，不一致时不能复用
  const matched = Array.from(meta2d.cachedElements).filter((div) => {
    const iframe = div.children[0];
    return (
      iframe?.tagName === 'IFRAME' &&
      div.parentElement === parent &&
      isSameIframe(pen, iframe, pen.iframe) &&
      (iframe.getAttribute('allow') || '') === (pen.allow || '') &&
      (iframe.getAttribute('referrerpolicy') || '') === (pen.referrerPolicy || '') &&
      (iframe.getAttribute('sandbox') || '') === (pen.sandbox || '') &&
      iframe.getAttribute('scrolling') === (pen.scrolling || 'no')
    );
  });
  // 存在多个相同 id 时，优先使用完整地址一致的
  const div = matched.find((item) => item.children[0].getAttribute('src') === pen.iframe) || matched[0];
  if (!div) {
    return undefined;
  }
  meta2d.cachedElements.delete(div);

  removeAllButFirst(div);
  div.removeAttribute(OPERATIONAL_RECT_ATTR);
  resetElement(div);
  (div.children[0] as HTMLElement).style.pointerEvents = '';
  return div;
}

export const iframeDefine = {
  type: 'iframe',
  create,
  mouseMove,
  destroy,
  beforeUpdate,
  toPng,
};

function create(this: Meta2d, pen: IframePen) {
  let div = this.componentElementMap.get(pen.id);
  if (div) {
    return div;
  }

  const parent = pen.isBottom ? this.bottomElement : this.topElement;
  const cachedDiv = takeCachedIframe(this, pen, parent);
  div = cachedDiv || document.createElement('div');
  div.style.position = 'absolute';
  div.style.outline = 'none';
  const scale = this.data.scale;
  div.style.left = pen.x * scale + this.data.x + 'px';
  div.style.top = pen.y * scale + this.data.y + 'px';
  div.style.width = pen.width * scale + 'px';
  div.style.height = pen.height * scale + 'px';

  if (cachedDiv) {
    moveToTop(this, div);
  } else {
    div.appendChild(createContent(this, pen, pen.iframe, div));
    parent.appendChild(div);
  }
  this.componentElementMap.set(pen.id, div);
  if (cachedDiv) {
    // 立即应用新图元的层级、旋转等样式，并在视口结果返回前保持显示
    this.reusedPenIds.add(pen.id);
    this.setElementStyle(div, pen);
  }
  generateAroundDiv.call(this, pen);
}

// 创建容器的首个子元素：有地址时为 iframe，无地址时为占位内容
function createContent(meta2d: Meta2d, pen: IframePen, url: string, div: HTMLElement): HTMLElement {
  if (!url) {
    const placeholder = document.createElement('div');
    placeholder.style.width = '100%';
    placeholder.style.height = '100%';
    placeholder.style.boxSizing = 'border-box';
    placeholder.style.display = 'flex';
    placeholder.style.alignItems = 'center';
    placeholder.style.justifyContent = 'center';
    placeholder.style.backgroundColor = '#f5f5f5';
    placeholder.style.border = '1px dashed #d9d9d9';
    placeholder.style.color = '#999';
    placeholder.style.fontSize = '14px';
    placeholder.textContent = '请配置 iframe 地址';
    return placeholder;
  }

  const iframe = document.createElement('iframe');
  iframe.style.width = '100%';
  iframe.style.height = '100%';
  iframe.scrolling = pen.scrolling || 'no';
  iframe.frameBorder = '0';
  iframe.style.border = 'none';
  iframe.allowFullscreen = true;
  // 权限相关属性必须在设置 src 之前配置，否则对首次加载不生效
  pen.allow && (iframe.allow = pen.allow);
  pen.referrerPolicy && (iframe.referrerPolicy = pen.referrerPolicy);
  pen.sandbox && iframe.setAttribute('sandbox', pen.sandbox);
  iframe.src = url;
  iframe.onload = () => {
    iframe.setAttribute('document.domain', '');
  };
  iframe.onmouseleave = () => {
    closeOperationalRect(meta2d, div);
  };
  return iframe;
}

function mouseMove(this: Meta2d, _pen: Pen, e: any) {
  const pen = this.penMap.get(_pen.id);
  // 与 setElementStyle 一致：运行模式或锁定时 iframe 才可交互
  if (!pen || (this.options.mode === Mode.Edit && !pen.locked)) {
    return;
  }
  if (!initOperationalRect(pen.operationalRect)) {
    return;
  }
  const rect = pen.operationalRect;
  // 鼠标在画布上移入四个 div 包围的矩形区域时，交给 iframe 响应
  if (
    e.x > pen.x + pen.width * rect.x &&
    e.x < pen.x + pen.width * (rect.x + rect.width) &&
    e.y > pen.y + pen.height * rect.y &&
    e.y < pen.y + pen.height * (rect.y + rect.height)
  ) {
    openOperationalRect(this, pen);
  }
}

function beforeUpdate(this: Meta2d, pen: IframePen, oldPen: Pen) {
  const value: any = pen.__val;
  if (!value) {
    return;
  }
  const div = this.componentElementMap.get(pen.id);
  if (value.iframe !== undefined && div) {
    const content = div.children[0] as HTMLElement;
    if (value.iframe && content.tagName === 'IFRAME') {
      if (!isSameIframe(pen, content, value.iframe)) {
        (content as HTMLIFrameElement).src = value.iframe;
      }
    } else {
      // 有无地址发生切换：只替换首个子元素，保留四周的可操作区域 div 及当前鼠标交互状态
      const newContent = createContent(this, pen, value.iframe, div);
      newContent.style.pointerEvents = content.style.pointerEvents;
      div.replaceChild(newContent, content);
    }
  }

  if (
    value.operationalRect ||
    value['operationalRect.x'] !== undefined ||
    value['operationalRect.y'] !== undefined ||
    value['operationalRect.width'] !== undefined ||
    value['operationalRect.height'] !== undefined
  ) {
    if (!pen.operationalRect) {
      pen.operationalRect = {};
    }
    let _value = structuredClone(value);
    if (!_value.operationalRect) {
      _value.operationalRect = {};
    }
    if (_value['operationalRect.x'] !== undefined) {
      _value.operationalRect.x = _value['operationalRect.x'];
    }
    if (_value['operationalRect.y'] !== undefined) {
      _value.operationalRect.y = _value['operationalRect.y'];
    }
    if (_value['operationalRect.width'] !== undefined) {
      _value.operationalRect.width = _value['operationalRect.width'];
    }
    if (_value['operationalRect.height'] !== undefined) {
      _value.operationalRect.height = _value['operationalRect.height'];
    }
    Object.assign(pen.operationalRect, _value.operationalRect);
    if (div) {
      let length = div.children.length;
      if (length === 1) {
        //没有创建
        generateAroundDiv.call(this, pen);
      } else {
        //有更新值
        (div.children[1] as HTMLElement).style.height = pen.operationalRect.y * 100 + '%';
        (div.children[1] as HTMLElement).style.left = pen.operationalRect.x * 100 + '%';
        (div.children[1] as HTMLElement).style.width = pen.operationalRect.width * 100 + '%';
        (div.children[2] as HTMLElement).style.width =
          (1 - pen.operationalRect.x - pen.operationalRect.width) * 100 + '%';

        (div.children[3] as HTMLElement).style.height =
          (1 - pen.operationalRect.y - pen.operationalRect.height) * 100 + '%';
        (div.children[3] as HTMLElement).style.left = pen.operationalRect.x * 100 + '%';
        (div.children[3] as HTMLElement).style.width = pen.operationalRect.width * 100 + '%';

        (div.children[4] as HTMLElement).style.width = pen.operationalRect.x * 100 + '%';
      }
    }
  }
  if (value.blur !== undefined) {
    for (let i = 1; i < 5; i++) {
      div.children[i] && ((div.children[i] as HTMLElement).style.backdropFilter = `blur(${value.blur}px)`);
    }
  }
  if (value.blurBackground !== undefined) {
    for (let i = 1; i < 5; i++) {
      div.children[i] && ((div.children[i] as HTMLElement).style.backgroundColor = value.blurBackground);
    }
  }

  return true;
}

async function toPng(this: Meta2d, pen: Pen): Promise<ImageBitmap> {
  const thumbImg = pen.thumbImg;
  if (!thumbImg) {
    return undefined;
  }

  try {
    const image = new Image();
    image.crossOrigin = pen.crossOrigin || 'anonymous';
    image.src = thumbImg;
    await image.decode();
    return await createImageBitmap(image);
  } catch {
    // 缩略图无法加载时跳过 iframe，不能影响其他图元导出。
    return undefined;
  }
}

function destroy(this: Meta2d, pen: Pen) {
  const div = this.componentElementMap.get(pen.id);
  if (div) {
    div.remove();
    this.componentElementMap.delete(pen.id);
    // 移除 DOM 后不会再触发 mouseleave，需主动恢复画布的鼠标事件
    if (div.hasAttribute(OPERATIONAL_RECT_ATTR)) {
      closeOperationalRect(this, div);
    }
  }
}

function generateAroundDiv(this: Meta2d, pen: any) {
  if (!initOperationalRect(pen.operationalRect)) {
    return;
  }
  const div = this.componentElementMap.get(pen.id);
  if (!div) {
    return;
  }

  div.childNodes.length > 1 && removeAllButFirst(div);
  const isLinux = navigator.userAgent.indexOf('Linux') > -1; //Kylin OS会闪屏
  const top = document.createElement('div');
  top.style.position = 'absolute';
  top.style.left = pen.operationalRect.x * 100 + '%';
  top.style.top = '0px';
  top.style.width = pen.operationalRect.width * 100 + '%';
  top.style.height = pen.operationalRect.y * 100 + '%';
  top.style.zIndex = '1'; // 确保覆盖在 iframe 上方
  top.style.pointerEvents = 'auto'; // 确保能接收鼠标事件
  if (!isLinux && pen.blur) {
    top.style.backdropFilter = `blur(${pen.blur}px)`;
  }
  top.style.backgroundColor = pen.blurBackground;
  div.appendChild(top);

  const right = document.createElement('div');
  right.style.position = 'absolute';
  right.style.right = '0px';
  right.style.top = '0px';
  right.style.width = (1 - pen.operationalRect.x - pen.operationalRect.width) * 100 + '%';
  right.style.height = '100%';
  right.style.zIndex = '1'; // 确保覆盖在 iframe 上方
  right.style.pointerEvents = 'auto'; // 确保能接收鼠标事件
  if (!isLinux && pen.blur) {
    right.style.backdropFilter = `blur(${pen.blur}px)`;
  }
  right.style.backgroundColor = pen.blurBackground;
  div.appendChild(right);

  const bottom = document.createElement('div');
  bottom.style.position = 'absolute';
  bottom.style.left = pen.operationalRect.x * 100 + '%';
  bottom.style.bottom = '0px';
  bottom.style.width = pen.operationalRect.width * 100 + '%';
  bottom.style.height = (1 - pen.operationalRect.y - pen.operationalRect.height) * 100 + '%';
  bottom.style.zIndex = '1'; // 确保覆盖在 iframe 上方
  bottom.style.pointerEvents = 'auto'; // 确保能接收鼠标事件
  if (!isLinux && pen.blur) {
    bottom.style['backdrop-filter'] = `blur(${pen.blur}px)`;
  }
  bottom.style.backgroundColor = pen.blurBackground;
  div.appendChild(bottom);

  const left = document.createElement('div');
  left.style.position = 'absolute';
  left.style.left = '0px';
  left.style.top = '0px';
  left.style.width = pen.operationalRect.x * 100 + '%';
  left.style.height = '100%';
  left.style.zIndex = '1'; // 确保覆盖在 iframe 上方
  left.style.pointerEvents = 'auto'; // 确保能接收鼠标事件
  if (!isLinux && pen.blur) {
    left.style['backdrop-filter'] = `blur(${pen.blur}px)`;
  }
  left.style.backgroundColor = pen.blurBackground;
  div.appendChild(left);

  // 外层容器由样式强制不接收鼠标事件（见 meta2d.ts 中的 [data-operational-rect]），
  // 默认 iframe 和四周 div 也不接收，鼠标事件全部交给画布；移入中间区域时由 mouseMove 打开
  div.setAttribute(OPERATIONAL_RECT_ATTR, '');
  setChildrenPointerEvents(div, 'none');

  // 鼠标从中间区域移到四周 div，或移出容器时，恢复画布默认交互
  const close = () => closeOperationalRect(this, div);
  top.onmouseenter = close;
  bottom.onmouseenter = close;
  right.onmouseenter = close;
  left.onmouseenter = close;
  div.onmouseleave = close;
}

const OPERATIONAL_RECT_ATTR = 'data-operational-rect';

function setChildrenPointerEvents(div: HTMLElement, value: string) {
  for (const child of Array.from(div.children)) {
    (child as HTMLElement).style.pointerEvents = value;
  }
}

// 打开可操作区域：iframe 接收中间区域的事件，四周 div 接收事件用于检测鼠标移出
function openOperationalRect(meta2d: Meta2d, pen: Pen) {
  const div = meta2d.componentElementMap.get(pen.id);
  if (!div?.hasAttribute(OPERATIONAL_RECT_ATTR)) {
    return;
  }
  setChildrenPointerEvents(div, 'auto');
  // 底层 iframe 被画布盖住，需要让画布各层放行鼠标事件
  pen.isBottom && disableOverlayPointerEvents(meta2d);
}

// 关闭可操作区域：鼠标事件重新交给画布
function closeOperationalRect(meta2d: Meta2d, div: HTMLElement) {
  if (div.hasAttribute(OPERATIONAL_RECT_ATTR)) {
    setChildrenPointerEvents(div, 'none');
  }
  enableOverlayPointerEvents(meta2d);
}

function initOperationalRect(operationalRect: any) {
  if (operationalRect) {
    if (!operationalRect.width || !operationalRect.height) {
      return false;
    }
    //默认居中
    if (operationalRect.x === undefined) {
      operationalRect.x = (1 - operationalRect.width) / 2;
    }
    if (operationalRect.y === undefined) {
      operationalRect.y = (1 - operationalRect.height) / 2;
    }
    return true;
  } else {
    return false;
  }
}

function removeAllButFirst(parent) {
  while (parent.childNodes.length > 1) {
    parent.removeChild(parent.lastChild);
  }
}

function disableOverlayPointerEvents(meta2d: Meta2d) {
  meta2d.renderCanvas.style.pointerEvents = 'none';
  meta2d.hoverCanvas.style.pointerEvents = 'none';
  meta2d.ruleCanvas.style.pointerEvents = 'none';
  meta2d.topElement.style.pointerEvents = 'none';
  meta2d.inputElement.parentElement.style.pointerEvents = 'none';
}

function enableOverlayPointerEvents(meta2d: Meta2d) {
  meta2d.renderCanvas.style.pointerEvents = '';
  meta2d.hoverCanvas.style.pointerEvents = '';
  meta2d.ruleCanvas.style.pointerEvents = '';
  meta2d.topElement.style.pointerEvents = '';
  meta2d.inputElement.parentElement.style.pointerEvents = '';
}
