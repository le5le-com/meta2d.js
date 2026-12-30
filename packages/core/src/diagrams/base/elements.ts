import type { Meta2d } from '../../meta2d';
import { cacheIframes, iframeDefine } from './iframe';
import { cacheSubMeta2ds, le5leMeta2dDefine } from './le5le-meta2d';
import { clearCachedElements } from './reuse';
import { videoDefine } from './video';

/**
 * 仅在浏览器主线程注册的内置 HTML 图元。
 *
 * 该文件不能从 diagrams/index.ts 或 base/index.ts 引入，因为这两个入口
 * 会被 render、calc、hover Worker 静态加载，而 Worker 没有 DOM API。
 */
export const baseElementDefines = [videoDefine, iframeDefine, le5leMeta2dDefine];

/** 切换图纸前调用：暂存可复用的 iframe 和嵌入子画布，没有被新图纸复用的自动移除。 */
export function cacheElements(meta2d: Meta2d) {
  clearCachedElements(meta2d);
  meta2d.reusedPenIds.clear();
  cacheIframes(meta2d);
  cacheSubMeta2ds(meta2d);
  // open 是同步执行的，微任务会在新图元全部创建后、浏览器绘制前执行
  queueMicrotask(() => clearCachedElements(meta2d));
}
