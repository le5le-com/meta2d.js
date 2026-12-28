import { Mode } from '../../types';
import { BackgroundType, ColorType, GradientType } from './const';

export interface ConnectLine {
  penId: string;
  penAnchor: string;
  anchor: string;
  in?: boolean; // 默认方向：出
}

// 容器 flex 布局配置，语义参照 CSS flexbox 的子集
export interface FlexLayout {
  type: 'flex';
  direction?: 'row' | 'column'; // 主轴方向，默认 row
  justify?: 'start' | 'end' | 'center' | 'space-between' | 'space-around' | 'space-evenly'; // 主轴对齐，默认 start
  align?: 'start' | 'end' | 'center' | 'stretch'; // 交叉轴对齐，默认 start
  gap?: number; // 子图元间距（主轴方向）
  padding?: number | [number, number, number, number]; // 内边距，数组顺序同 CSS：上 右 下 左
  wrap?: boolean; // 是否换行，默认不换行
  rowGap?: number; // 换行时行与行之间的间距，未设置时同 gap
  alignContent?: 'start' | 'end' | 'center' | 'space-between' | 'space-around' | 'stretch'; // 多行在交叉轴上的分布，默认 start
}

// flex 容器中子图元自身的布局属性
export interface FlexItem {
  grow?: number; // 剩余空间分配比例，默认 0（不放大）
  shrink?: number; // 空间不足时的收缩比例，默认 0（不收缩，保持图元固定尺寸）
  alignSelf?: 'auto' | 'start' | 'end' | 'center' | 'stretch'; // 覆盖容器的 align，默认 auto
}

// 容器自适应设置：预览时屏幕比例与设计稿不同，按此分配多出来的空间（仅顶层容器生效）
export interface PenFit {
  left?: boolean; // 贴左
  right?: boolean; // 贴右（同时开左、右 = 水平拉伸）
  top?: boolean; // 贴上
  bottom?: boolean; // 贴下（同时开上、下 = 垂直拉伸）
  // 贴边后再向内偏移：绝对值小于 1 按扩展后画布尺寸的比例计算，否则按逻辑像素计算
  leftOffset?: number;
  rightOffset?: number;
  topOffset?: number;
  bottomOffset?: number;
}

// each 循环容器：字段映射，把 $item 上的字段写入模板内某个图元的属性
export interface EachBinding {
  penTag?: string; // 模板内图元的 tag（推荐）或 id；不填表示模板根图元
  prop: string; // 要写入的图元属性，如 text、color、background、value、image
  field: string; // 相对 $item 的路径，支持 'device.name'、'list.0.v'、'list[0].v'
}

// each 循环容器配置。排布复用容器自身的 layout（FlexLayout）
export interface EachConfig {
  template?: string; // 模板图元 id（容器唯一的子图元）
  data?: Record<string, unknown>[]; // 数组数据，运行时由 setValue / 数据源写入
  key?: string; // 唯一标识字段名，updateMode 为 merge 时按它合并数据
  limit?: number; // 最多显示条数，0 / 不填表示不限制
  offset?: number; // 起始下标
  page?: number; // 分页器联动：页码，从 1 开始；和 pageSize 同时设置时优先于 offset / limit
  pageSize?: number;
  item?: {
    width?: number; // 每项固定宽度
    height?: number; // 每项固定高度
    columns?: number; // 每行列数，优先于 width
  };
  bindings?: EachBinding[];
  updateMode?: 'replace' | 'merge' | 'append' | 'prepend'; // 写入 data 时的更新方式，默认 replace
  maxLength?: number; // append / prepend 时保留的最大条数
}

/**
 * each 实例化渲染：不复制图元，render 按实例表把模板子树平移后各画一遍。
 * 偏移相对模板根图元当前位置，模板跟着滚动平移时实例一起移动
 */
export interface EachInstance {
  index: number; // 数据下标（$index）
  dx: number;
  dy: number;
  props?: Record<string, Record<string, unknown>>; // 模板图元 id → 本项覆盖的属性（字段映射、模板表达式、状态动作）
}

export interface EachView {
  template: string; // 模板根图元 id
  // 第 1 项（模板根）未滚动时的位置。实例按它减去容器 scrollOffset 定位，不依赖模板根的实时坐标
  x: number;
  y: number;
  items: EachInstance[]; // 编辑态不含第 1 项（模板自己显示）；无缝循环时末尾追加一份
}

/** each 悬停的实例图元：items 中的位置 + 模板图元 id */
export interface EachHover {
  k: number;
  penId: string;
}

/** 实例视图对象（主线程）上的数据项信息 */
export interface EachInstanceInfo {
  eachId: string;
  index: number; // $index
  item: unknown; // $item
}

// 滚动容器配置（each 容器也可以带此配置实现滚动）
export interface ScrollConfig {
  direction?: 'vertical' | 'horizontal' | 'both'; // 手动滚动方向，默认 vertical
  content?: {
    auto?: boolean; // 按子图元外接矩形自动计算内容区，默认 true
    width?: number;
    height?: number;
  };
  scrollX?: number; // 当前滚动位置（像素），运行时状态
  scrollY?: number;
  wheel?: boolean; // 允许滚轮，默认 true
  drag?: boolean; // 允许拖拽内容滚动，默认 false
  scrollbar?: {
    show?: 'always' | 'none';
    size?: number;
    color?: string;
    trackColor?: string;
    radius?: number;
  };
  autoplay?: {
    enable?: boolean;
    direction?: 'up' | 'down' | 'left' | 'right';
    mode?: 'continuous' | 'step';
    speed?: number; // px/s
    step?: number | 'item' | 'page'; // step 模式每次滚动的距离
    interval?: number; // step 模式每次停顿 ms
    loop?: 'seamless' | 'restart' | 'alternate' | 'none';
    pauseOnHover?: boolean;
    resumeDelay?: number; // 手动滚动后恢复自动滚动的延迟 ms
  };
}

// SetValue 方法参数类型
export type IValue = { id?: string; tag?: string; [key: string]: any };

export type ValueOptions = {
  render?: boolean; // 是否立即重绘。for循环中建议不要设置此参数
  preventEvent?: boolean; // 是否阻止触发数据变化时对应的事件。监听数据变化的事件脚本中应通过条件或设置此参数避免死循环调用
  mode?: Mode; // 是否编辑模式。同时也会立即重绘，防止记录数据混杂其他缓存队列数据
  record?: boolean; // 是否记录编辑日志logAction或录制数据变化，以便数据回放
  fromData?: boolean; // 内部使用：数据通信/模拟数据推送。编辑态也实时刷新，但不计入图纸修改
};

export type Dropdown = string | IValue;

export interface ColorStop {
  i: number; //取值0-1,色标位置
  color: string;
}

export interface Background {
  type?: BackgroundType; // 背景类型:  0 -  纯色， 1 - 线性渐变  2 - 径向渐变  3 - 图片。默认纯色

  color?: string;
  gradient?: Gradient;
  image?: string;
  imageRepetition?: string; // 'repeat' | 'repeat-x' | 'repeat-y' | 'no-repeat'
}

export interface ProgressColor {
  type?: ColorType.Color | ColorType.LinearGradient;
  color?: string;
  gradient?: Gradient;
}

export interface Gradient {
  type?: GradientType; // 渐变类型: Linear - 线性渐变  Radial - 径向渐变。默认线性渐变

  x0?: number; //
  y0?: number;
  r0?: number; // 径向渐变内圆半径，默认0
  x1?: number; //
  y1?: number;
  r1?: number; // 径向渐变外圆半径，默认整个区域

  colorStops?: ColorStop[];
}

export enum EventType {
  Click,
  Dblclick,
  Contextmenu,
  Enter,
  Leave,
  Active,
  Inactive,
  Mousedown,
  Mouseup,
  Message,
  ValueUpdate,
  Input,
  Change,
  Submit,
  Reset,
  ScrollEnd, // 滚动容器 / each 容器滚动到底部（或最右）
  LoopEnd, // 自动滚动完成一轮
}

export interface Bind {
  label?: string;
  id?: string;
  class?: 'iot' | 'sql';
}

/** 物联网原始属性与历史聚合绑定。 */
export interface IotBind extends Bind {
  class: 'iot';
  datasourceId?: string;
  sourceId?: string;
  deviceId?: string;
  key?: string;
  compute_name?: string;
  aggregate?: string;
  start?: string | number;
  end?: string | number;
  groupBy?: string;
  recent?: string;
  limit?: number | string;
  times?: number;
}

export interface Property {
  label?: string;
  key?: string;
  type?: string;
  bind?: Bind | IotBind;
  value?: string;
  mock?: string; //模拟数据范围
  enableMock?: boolean; //是否开启模拟数据
}

export type Comparison =
  | '='
  | '=='
  | '!='
  | '>'
  | '<'
  | '>='
  | '<='
  | '[)' // 介于，数学中的开闭区间
  | '![)' // 非介于，与上一个相反
  /**
   * 属于，类似于 数组的 includes
   * .. 属于范围语法，30..50 等价于 介于的 [30, 50]
   * [1, 2, 3]  2 // true  1.5 // false
   * [1,20,30..50,65] 1 // true 20 // true 30 // true 30.1 // true
   */
  | '[]'
  | '![]'; // 非属于，与上一个相反

export enum ConditionType {
  Compare, // 关系比较条件
  Function, // 高级条件 - 函数
}

export enum TargetType {
  Value, // 固定值
  Pen, // 图元
  Tag, // 标签（相同标签的多个图元）
}

export interface Condition {
  type?: ConditionType;
  fn?: string; // 高级条件函数的js代码

  source?: string;
  key?: string;
  label?: string;
  operator?: Comparison;
  targetType?: TargetType;
  target?: string; // 固定值或图元id
  targetKey?: string;
  targetLabel?: string;
}

export enum PenActionType {
  Link,
  SetProps,
  StartAnimate,
  PauseAnimate,
  StopAnimate,
  JS, //Function
  GlobalFn,
  Emit,
  StartVideo,
  PauseVideo,
  StopVideo,
  SendPropData, // 废弃
  SendVarData, // 废弃
  Navigator,
  Dialog,
  SendData, // 数据源选择
  PostMessage, // 发送场景数据
  PostMessageToParent, // 向父窗口发送消息
  MessageBox, // 消息提示
}

export interface PenAction {
  type?: PenActionType; // 动作类型
  targetType?: TargetType; // 涉及到的图元或标签下图元
  target?: string; // 图元id或标签
  payload?: any; // 不同动作类型对应的参数
  timeout?: number; // 动作超时时间，默认0，不超时执行
}

export interface Event {
  type?: EventType; // 事件类型，主要用于鼠标、键盘、消息等交互事件
  name?: string; // 事件名称，交互事件事件可忽略
  message?: string; // EventType.Message 时监听的消息名
  confirm?: boolean; // 执行动作前是否二次确认
  confirmTitle?: string; // 二次确认文案
  isAny?: boolean; // 是否满足任意条件即可触发
  conditions?: Condition[]; // 条件列表
  actions?: PenAction[];
}

// 图元触发器，用于监听数据变化触发的联动场景
export interface Trigger {
  name?: string;
  events?: Event[]; // 事件列表
}
