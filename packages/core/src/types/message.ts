export enum WorkerMessage {
  Init,
  Resize,
  Option,
  RegisterPen,
  Data,
  /** 仅同步视口及可见图元集合；允许复用像素或跳过绘制，强制全量重绘请调用 Meta2d.render()。 */
  UpdateView,
  DragOver,
  Patch,
  Pick,
  PickAnchor,
  PickSize,
  PickRotate,
  PickLinePosition, // 拾取点在线上的位置
  Hover,
  Active,
  ActiveAnchor,
  TranslateScale,
  SelectPens, // 鼠标框选图元动作
  DragPens,
  DrawingLine,
  DragLineFrom,
  DragLineTo,
  DragLineAnchor,
  DragLineAnchorCp1,
  DragLineAnchorCp2,
  DrawingPencil,
  FetchImage,
  ImageFetched,
  GifFetched,
  IconFetch,
  CalcPenBoundary,
  TextOutside,
  TextAutoSize,
  TextInputting,
  AddPath,
  RenderGuidelines,
  RegisterConnection,
  SetConnections,
  AddOrUpdateConnect,
  StartConnect,
  StopConnect,
  SendData,
  AddOrUpdateDataPoint,
  DeleteDataPoints,
  MessageCallback,
  StartAnimate,
  PauseAnimate,
  StopAnimate,
  RenderAnimation,
  UpdateAnimationElement,
  UpdateAnimateState,
  NextAnimation,
  Magnifier,
  ToPng,
  Esc,
  Destory,
  FontLoad,
  JoinRoom,
  LeaveRoom, // 主线程 → utility：退出当前协作房间
  Collaborate,
  PerfProbe, // 主线程 → worker：索要性能探针数据
  PerfReport, // worker → 主线程：回传性能探针数据
  ViewRendered, // render worker → 主线程：上一条 UpdateView 已画完（视口背压用，见 meta2d-message.onUpdateView）
  SwitchDrawingLineType, // 主线程 → hover：画线过程中换线型，整条线按用户点过的拐点重算
  PatchRendered, // render worker → 主线程：setValue 队列发出的 Patch 已画完（数据刷新背压用，见 Meta2d.consumePatchQueue）
  DataChunk, // 主线程 → render / calc：分批打开时视口外的后续图元（见 Meta2d.planProgressiveLoad）
  DataChunkDone, // render / calc → 主线程：一批 DataChunk 处理完（分批打开的背压）
  AnimRendered, // render → 主线程 → calc：一批 RenderAnimation 已画完（动画背压，见 calc/animate.ts 的 animInFlight）
  AddVectors,
  /** 主线程 → render：清屏并全量重绘当前视口，不经过视口快路径。 */
  Render,
  Locale,
  /** 主线程 → render / hover：注册 / 替换 / 注销动态组件（AI 自研组件）的 canvas 绘制函数（见 dynamic/runtime.ts） */
  DynamicComponent,
  /** render / hover → 主线程：动态组件运行时错误 */
  DynamicComponentError,
  /** 主线程 ⇄ render：动态组件试渲染（离屏执行 setup / update / draw 收集错误） */
  DynamicComponentTest,
  /** 主线程 → utility：同步最新协作序号，断线重连时作为 lastSeq，避免重放已应用的补丁 */
  CollaborateSeq,
}
