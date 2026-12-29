import { intPenCoordinates, Meta2dData, PenCategory } from '@meta2d/core';
import { buildMeta2dData, linkSendData } from './canvas';
import { convertPens } from './pen';
import { convertFits } from './fits';
import { convertPlatformBinds, PlatformConfig } from './platform';
import { logUnconverted, ReportUnconverted, UnconvertedItem } from './report';

/**
 * 1.0 图纸升级到 2.0，返回新数据，不修改传入的数据；已是 2.0 的数据原样返回。
 * @param onUnconverted 可选，每发现一项无法转换的内容时回调一次；不传时汇总打印到控制台
 * @param platform 可选，SQL、物联网平台的接口配置，由编辑器提供；不传时相关数据源需重新保存
 */
export function dataUpgrade(source: any, onUnconverted?: ReportUnconverted, platform?: PlatformConfig) {
  if (!needUpgrade(source)) {
    return source;
  }

  const data = structuredClone(source);
  data.pens ??= [];
  calcCoordinates(data, data.pens);
  // 1.0 自适应区域转成 2.0 透明容器，需在图元转换（绝对坐标、2.0 格式）之后执行
  const items: UnconvertedItem[] = [];
  const report = onUnconverted ?? ((item) => items.push(item));
  const pens = convertPens(data.pens, report);
  setLineColor(data, pens);
  const result = buildMeta2dData(data, convertFits(data, pens), report, platform);
  logUnconverted(items, data.name);
  return result;
}

/** 1.0 组件升级到 2.0，规则同 dataUpgrade。 */
export function componentsUpgrade(source: any, onUnconverted?: ReportUnconverted) {
  if (!needUpgrade(source)) {
    return source;
  }

  const data = structuredClone(source);
  calcCoordinates(data, data.componentDatas);
  // convertPens 会生成新版图元数组，必须回写，否则原图元的 type 已在转换过程中被删除。
  const items: UnconvertedItem[] = [];
  const report = onUnconverted ?? ((item) => items.push(item));
  data.componentDatas = convertPens(data.componentDatas, report);
  // 组件不带数据源，仅记录需要重新选择数据源的动作
  linkSendData(data.componentDatas, [], report);
  convertPlatformBinds(data.componentDatas);
  logUnconverted(items, data.name);
  data.version = '2.0.0';
  return data;
}

/** 1.0 连线没有设置颜色时使用图纸的 lineColor，2.0 没有该字段，直接写入连线。 */
function setLineColor(data: any, pens: any[]) {
  if (!data.lineColor) {
    return;
  }
  pens.forEach((pen) => {
    if (pen.category !== PenCategory.Line || pen.color || pen.lineGradient) {
      return;
    }
    // 2.0 文字颜色会优先沿用 color，1.0 不受 lineColor 影响，需保持原来的文字颜色
    const textColor = data.textColor || data.color;
    if (pen.text && !pen.textColor && textColor) {
      pen.textColor = textColor;
    }
    pen.color = data.lineColor;
  });
}

function calcCoordinates(data: any, pens: any[]) {
  // 早期图纸可能没有原点或缩放，按未平移、未缩放处理
  const originX = data.origin?.x || 0;
  const originY = data.origin?.y || 0;
  const scale = data.scale || 1;

  pens.forEach((pen: any) => {
    if (!pen.parentId) {
      pen.x = (pen.x - originX) / scale;
      pen.y = (pen.y - originY) / scale;
      pen.width /= scale;
      pen.height /= scale;
      intPenCoordinates(pen);
      delete pen.ex;
      delete pen.ey;
      delete pen.center;
      deepgetRect(pen, pens);
    }
  });

  data.origin = {
    x: 0,
    y: 0,
  };
  data.scale = 1;
}

function deepgetRect(pen: any, pens: any[]) {
  if (pen.children?.length) {
    pens
      .filter((item: any) => pen.children.includes(item.id) || item.parentId === pen.id)
      .forEach((cpen) => {
        cpen.x = pen.x + cpen.x * pen.width;
        cpen.y = pen.y + cpen.y * pen.height;
        cpen.width = cpen.width * pen.width;
        cpen.height = cpen.height * pen.height;
        delete cpen.ex;
        delete cpen.ey;
        delete cpen.center;
        intPenCoordinates(cpen);
        deepgetRect(cpen, pens);
      });
  }
}

/**
 * 判断数据是否需要从 1.0 升级。
 * 没有版本号的不一定是 1.0（2.0 新建画布保存的组件也可能没有），此时按图元结构判断：
 * 1.0 的 pen.type 是数字或空，2.0 是字符串。没有图元时视为无需升级。
 */
export function needUpgrade(data: any): boolean {
  if (!data) {
    return false;
  }
  if (data.version) {
    return versionIsBefore(data.version);
  }
  const pens = [data.pens, data.componentDatas].find((item) => Array.isArray(item) && item.length);
  return !!pens && !pens.some((pen: any) => typeof pen?.type === 'string');
}

/** 仅比较主版本号；version1 为空时按 1.0.0 处理。 */
export function versionIsBefore(version1: string | undefined, version2: string = '2.0.0') {
  const v1 = (version1 || '1.0.0').split('.').map(Number);
  const v2 = version2.split('.').map(Number);

  if (v1[0] !== v2[0]) {
    return v1[0] < v2[0];
  }
  return false;
}

export type { Meta2dData };
export type { UnconvertedItem, ReportUnconverted } from './report';
export type { PlatformConfig } from './platform';
