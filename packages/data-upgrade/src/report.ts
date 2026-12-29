/** 升级时无法转换（或只能降级处理）的内容。 */
export interface UnconvertedItem {
  penId?: string;
  /** 1.0 图元名称，便于在图纸中定位。 */
  penName?: string;
  field: string;
  reason: string;
}

export type ReportUnconverted = (item: UnconvertedItem) => void;

/** 记录当前图元的未转换字段。 */
export type ReportField = (field: string, reason: string) => void;
