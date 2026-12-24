import { Pen, PenFit, s8 } from '@meta2d/core';

/**
 * 1.0 自适应区域（data.fits）转成 2.0 透明容器图元。
 *
 * 1.0 区域不是图元：x / y / width / height 为相对画布宽高的 0~1 比例，children 为图元 id 列表，
 * left / right / top / bottom 为布尔开关，leftValue 等为贴边后的偏移值。
 * 2.0 只认容器：每个区域生成一个完全透明的容器，区域内的顶层图元挂到容器下，
 * 自适应设置写入容器的 fit，预览时由 Meta2d.fillView 统一处理。
 *
 * 另外把 1.0 运行时“背景 iframe / video 铺满”的规则也转成容器，见 convertBackgroundDoms。
 *
 * 必须在 convertPens 之后调用（此时图元已是 2.0 格式、绝对坐标）。
 */
export function convertFits(data: any, pens: Pen[]): Pen[] {
  const fits: any[] = data.fits;
  if (!Array.isArray(fits) || !fits.length) {
    return pens;
  }

  const penMap = new Map<string, Pen>();
  pens.forEach((pen) => pen.id && penMap.set(pen.id, pen));
  // 1.0 允许同一图元出现在多个区域，2.0 一个图元只能有一个父级：只归入第一个区域
  const assigned = new Set<string>();
  const result = [...pens];

  for (const item of fits) {
    const fit = convertFit(item);
    // 四边都没开的区域在 1.0 中也不产生任何效果，不生成容器
    if (!fit) {
      continue;
    }

    // 只收顶层图元；已在组合 / 容器中的图元由其父级带动
    const children = (item.children || [])
      .map((id: string) => penMap.get(id))
      .filter((pen: Pen | undefined): pen is Pen => !!pen && !pen.parentId && !assigned.has(pen.id));
    if (!children.length) {
      continue;
    }

    insertContainer(result, children, getFitRect(data, item, children), fit, item.name || '自适应容器', assigned);
  }

  convertBackgroundDoms(data, result, assigned);

  return result;
}

/**
 * 1.0 fillView 的运行时规则：不在任何区域中的 iframe / video，宽（高）≥ 画布 80% 时视为背景，
 * 随屏幕在该方向铺满。2.0 运行时只认容器，迁移时为其单独套一个透明容器：
 * 宽度达标勾选左右，高度达标勾选上下。
 */
function convertBackgroundDoms(data: any, result: Pen[], assigned: Set<string>) {
  const width = data.width;
  const height = data.height;
  if (!(width > 0 && height > 0)) {
    return;
  }
  // 先筛出再插入，避免遍历过程中 splice 影响下标
  const doms = result.filter(
    (pen) => (pen.type === 'iframe' || pen.type === 'video') && !pen.parentId && !assigned.has(pen.id)
  );
  doms.forEach((pen) => {
    const fit: PenFit = {};
    if (pen.width / width >= 0.8) {
      fit.left = true;
      fit.right = true;
    }
    if (pen.height / height >= 0.8) {
      fit.top = true;
      fit.bottom = true;
    }
    if (!Object.keys(fit).length) {
      return;
    }
    insertContainer(
      result,
      [pen],
      { x: pen.x, y: pen.y, width: pen.width, height: pen.height },
      fit,
      '背景铺满容器',
      assigned
    );
  });
}

/** 生成完全透明的自适应容器，挂载子图元并插入到图元列表中 */
function insertContainer(
  result: Pen[],
  children: Pen[],
  rect: { x: number; y: number; width: number; height: number },
  fit: PenFit,
  name: string,
  assigned: Set<string>
) {
  const id = s8();
  const container: Pen = {
    id,
    type: 'rectangle',
    name,
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    container: { x: 0, y: 0, width: 1, height: 1 },
    fit,
    children: children.map((pen) => pen.id),
    // 完全透明：显式写入透明值，避免被主题 / 全局 penBackground、color 染色
    background: 'transparent',
    color: 'transparent',
    lineWidth: 0,
    hoverColor: 'transparent',
    hoverBackground: 'transparent',
    activeColor: 'transparent',
    activeBackground: 'transparent',
  };

  children.forEach((pen) => {
    pen.parentId = id;
    assigned.add(pen.id);
  });

  // 层级：插到子图元中最靠下的那个之前，既不遮挡子图元，也尽量少压住其他图元
  const index = Math.min(...children.map((pen) => result.indexOf(pen)));
  result.splice(index, 0, container);
}

/** 1.0 区域开关 + 偏移 → 2.0 PenFit；四边都未开启时返回 undefined */
function convertFit(item: any): PenFit | undefined {
  if (!item || !(item.left || item.right || item.top || item.bottom)) {
    return;
  }
  const fit: PenFit = {};
  if (item.left) {
    fit.left = true;
    item.leftValue && (fit.leftOffset = Number(item.leftValue) || 0);
  }
  if (item.right) {
    fit.right = true;
    item.rightValue && (fit.rightOffset = Number(item.rightValue) || 0);
  }
  if (item.top) {
    fit.top = true;
    item.topValue && (fit.topOffset = Number(item.topValue) || 0);
  }
  if (item.bottom) {
    fit.bottom = true;
    item.bottomValue && (fit.bottomOffset = Number(item.bottomValue) || 0);
  }
  return fit;
}

/** 容器矩形：有画布尺寸时按区域比例换算，否则取子图元外接矩形 */
function getFitRect(data: any, item: any, children: Pen[]) {
  const width = data.width;
  const height = data.height;
  if (width > 0 && height > 0 && item.width > 0 && item.height > 0) {
    return {
      x: (item.x || 0) * width,
      y: (item.y || 0) * height,
      width: item.width * width,
      height: item.height * height,
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  children.forEach((pen) => {
    minX = Math.min(minX, pen.x);
    minY = Math.min(minY, pen.y);
    maxX = Math.max(maxX, pen.x + pen.width);
    maxY = Math.max(maxY, pen.y + pen.height);
  });
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}
