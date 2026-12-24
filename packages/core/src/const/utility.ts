import { RuleConfig, RuleStyle } from '../types';

export const RuleTextCorlor = '#555'; // 标尺刻度文字颜色
export const RuleLineColor = '#aaa'; // 标尺刻度线颜色
export const GuideLineColor = '#ED4F2F80'; // 鼠标移入标尺的实时刻度线、已添加参考线的颜色
export const GuideLineHoverColor = '#ED4F2F'; // 鼠标移入参考线、未选中直接拖动时的颜色
export const GuideLineActiveColor = '#4583ff'; // 参考线选中、选中后拖动时的颜色
export const RuleHoverTextColor = '#FF8870'; // 实时刻度线的刻度值文字颜色
export const RuleAreaColor = '#4583ff33'; // 标尺区域高亮颜色

export const RuleStyleConfigs: Record<RuleStyle, RuleConfig> = {
  [RuleStyle.Simple]: {
    ruleSize: 20,
    minorStartPos: 0,
    minorEndPos: 8,
    textTop: 10,
  },
  [RuleStyle.Strip]: {
    ruleSize: 22,
    minorStartPos: 14,
    minorEndPos: 21,
    textTop: 2,
  },
  [RuleStyle.Adaptive]: {
    ruleSize: 20,
    minorStartPos: 14,
    minorEndPos: 20,
    textTop: 4,
    lineWidth: 1.5,
  },
};

export const GridColor = '#262D3A'; // 网格颜色

export const MIN_SCALE_THRESHOLD = 0.3;

export interface RuleGapConfig {
  minorInterval: number;
  majorInterval: number;
}

export const RuleGapConfigs: Record<string, RuleGapConfig> = {
  normal: {
    minorInterval: 10,
    majorInterval: 100,
  },
  small: {
    minorInterval: 100,
    majorInterval: 500,
  },
};
