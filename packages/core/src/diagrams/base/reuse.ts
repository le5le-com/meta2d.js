import type { Meta2d } from '../../meta2d';

/** 移除切换图纸后没有被复用的 DOM 元素。 */
export function clearCachedElements(meta2d: Meta2d) {
  meta2d.cachedElements.forEach((elem) => elem.remove());
  meta2d.cachedElements.clear();
}

/** 清除旧图元留下的样式，由新图元重新设置。 */
export function resetElement(elem: HTMLElement) {
  elem.removeAttribute('class');
  elem.removeAttribute('style');
}

/**
 * 按新图纸的创建顺序调整层级。
 * 后面只剩等待复用的元素时顺序已经正确，不移动，避免触发子画布重绘。
 */
export function moveToTop(meta2d: Meta2d, elem: HTMLElement) {
  let next = elem.nextElementSibling;
  while (next && meta2d.cachedElements.has(next as HTMLElement)) {
    next = next.nextElementSibling;
  }
  if (next) {
    // moveBefore 移动时不会重新加载 iframe；浏览器不支持时保持原位置
    (elem.parentElement as any).moveBefore?.(elem, null);
  }
}
