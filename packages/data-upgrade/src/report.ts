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

/** 汇总打印未转换清单，没有内容时不输出。 */
export const logUnconverted = (items: UnconvertedItem[], name?: string) => {
  if (items.length) {
    console.warn(`[meta2d] 1.0 数据升级${name ? `（${name}）` : ''}：${items.length} 项未能自动转换`, items);
  }
};
