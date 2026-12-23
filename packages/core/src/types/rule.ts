export enum RuleStyle {
  Simple,
  Strip,
  Adaptive = 2,
}

// 添加配置对象与RuleStyle关联
export interface RuleConfig {
  ruleSize: number;
  minorStartPos: number;
  minorEndPos: number;
  textTop: number;
  lineWidth?: number; // 刻度线宽度（逻辑像素），不设置时为 1 物理像素
}
