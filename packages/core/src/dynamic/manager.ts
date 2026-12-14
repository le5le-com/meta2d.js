/**
 * 动态组件（AI 自研组件）主线程管理器，每个 Meta2d 实例一个。
 *
 * 职责：
 * - 定义的注册 / 更新 / 注销（定义保存在实例上，**不放进 meta2d.data**：data 会随每次视口更新克隆并序列化发给 worker，
 *   组件代码可能很长，放进去会拖慢平移 / 缩放；getData() 导出时再合并回 data.dynamicComponents）
 * - canvas 模式：绘制函数下发 render / hover worker；主线程只注册用到的鼠标钩子（不注册 before/afterUpdate，保留差量补丁快路径）
 * - dom 模式：createFns / afterUpdateFns / scaleFns / destroyFns，容器按 CSS transform 缩放，组件按设计单位布局
 * - 组件事件（c.emit）→ 图元 events 中 type 为同名字符串的事件
 * - 运行时错误收集与试渲染
 */
import { dispatchEvent } from '../meta2d-event';
import {
  afterUpdateFns,
  createFns,
  destroyFns,
  EventType,
  mouseDownFns,
  mouseEnterFns,
  mouseLeaveFns,
  mouseMoveFns,
  mouseUpFns,
  Pen,
  PenCategory,
  registeredPenTypes,
  scaleFns,
} from '../models';
import { Mode, WorkerMessage } from '../types';
import { deepClone, s8 } from '../utils';
import {
  compileDynamicCode,
  DynamicComponentContext,
  DynamicComponentDef,
  DynamicComponentError,
  DynamicComponentModule,
  DynamicComponentProp,
  DynamicComponentPropType,
  diffProps,
  dynamicHelpers,
  dynamicStyle,
  errorMessage,
  resolveDynamicProps,
  toWorkerSpec,
  validateDynamicComponentDef,
} from './runtime';

export interface DynamicRegisterResult {
  success: boolean;
  errors: string[];
  warnings: string[];
  def?: DynamicComponentDef;
  /** 已按新定义重建的图元 id */
  pens?: string[];
}

interface MainInstance {
  name: string;
  version: number;
  state: Record<string, any>;
  c: DynamicComponentContext;
  props: Record<string, any>;
  w: number;
  h: number;
  /** dom 模式 */
  wrapper?: HTMLElement;
  el?: HTMLElement;
  /** 按下位置（判定 onClick） */
  down?: { x: number; y: number };
  failed?: boolean;
}

/** 已被动态组件占用的类型名（区分内置 / 插件图元，避免覆盖） */
const dynamicTypes = new Set<string>();

const MAX_ERRORS_PER_COMPONENT = 20;
const CLICK_TOLERANCE = 5;

export class DynamicComponentManager {
  private defs: Record<string, DynamicComponentDef> = {};
  private mods = new Map<string, { version: number; mod?: DynamicComponentModule; error?: string }>();
  private insts = new Map<string, MainInstance>();
  private errors = new Map<string, DynamicComponentError[]>();
  private testWaiters = new Map<string, (errors: any[]) => void>();

  constructor(private meta2d: any) {}

  /* ------------------------------------------------------------ 查询 */

  get(name: string) {
    return this.defs[name];
  }

  list() {
    return Object.values(this.defs);
  }

  has(name: string) {
    return !!this.defs[name];
  }

  /** getData 导出用：无组件时返回 undefined */
  export(): Record<string, DynamicComponentDef> | undefined {
    const names = Object.keys(this.defs);
    return names.length ? deepClone(this.defs) : undefined;
  }

  getErrors(name?: string): DynamicComponentError[] {
    if (name) {
      return [...(this.errors.get(name) || [])];
    }
    return [...this.errors.values()].flat();
  }

  clearErrors(name?: string) {
    name ? this.errors.delete(name) : this.errors.clear();
  }

  /* ------------------------------------------------------------ 注册 */

  /** open 时加载图纸中的组件（替换上一张图纸的组件） */
  load(components?: Record<string, DynamicComponentDef>) {
    this.destroyAllInstances();
    for (const name of Object.keys(this.defs)) {
      this.uninstallHooks(name);
    }
    this.defs = {};
    this.mods.clear();
    this.errors.clear();
    for (const def of Object.values(components || {})) {
      if (!def?.name) {
        continue;
      }
      const { errors } = validateDynamicComponentDef(def);
      if (errors.length) {
        console.warn(`[meta2d] 动态组件「${def.name}」定义不合法，已忽略：`, errors);
        continue;
      }
      if (this.conflicts(def.name)) {
        console.warn(`[meta2d] 动态组件「${def.name}」与内置图元重名，已忽略`);
        continue;
      }
      this.defs[def.name] = def;
      this.installHooks(def);
    }
    this.postWorkers({ op: 'reset', specs: this.canvasSpecs() });
  }

  /**
   * 注册（新增或更新）组件。校验与编译失败时不覆盖旧定义。
   * 已存在的同名图元按新定义重建。
   */
  register(input: DynamicComponentDef, options: { remote?: boolean } = {}): DynamicRegisterResult {
    const { errors, warnings } = this.check(input);
    if (errors.length) {
      return { success: false, errors, warnings };
    }
    const prev = this.defs[input.name];
    // 协作远端（或历史回放）发来的定义与本地完全一致时不重建实例
    if (options.remote && prev && JSON.stringify(prev) === JSON.stringify(input)) {
      return { success: true, errors: [], warnings, def: prev, pens: [] };
    }
    const now = Date.now();
    const def: DynamicComponentDef = deepClone({
      ...input,
      title: input.title || input.name,
      props: input.props || [],
      events: input.events || [],
      // 远端定义保留发送方的版本与时间戳，各端保持一致
      version: options.remote && input.version ? input.version : (prev?.version || 0) + 1,
      createdAt: options.remote && input.createdAt ? input.createdAt : prev?.createdAt || now,
      updatedAt: options.remote && input.updatedAt ? input.updatedAt : now,
    });

    // 旧实例（dom）先按旧代码销毁
    const pens = this.pensOf(def.name);
    for (const pen of pens) {
      this.destroyInstance(pen.id);
    }
    this.uninstallHooks(def.name);
    this.defs[def.name] = def;
    this.mods.delete(def.name);
    this.errors.delete(def.name);
    this.installHooks(def);

    if (def.mode === 'canvas') {
      this.postWorkers({ op: 'register', specs: [toWorkerSpec(def)] });
    } else if (prev?.mode === 'canvas') {
      this.postWorkers({ op: 'unregister', name: def.name });
    }

    // 模式切换：同步图元分类（dom 图元必须是 HtmlElement）
    const category = def.mode === 'dom' ? PenCategory.HtmlElement : PenCategory.Node;
    const recategorize = pens.filter((pen) => (pen.category || PenCategory.Node) !== category);
    if (recategorize.length) {
      this.meta2d.setValue(
        recategorize.map((pen) => ({ id: pen.id, category })),
        { render: true },
      );
    }
    if (def.mode === 'dom') {
      for (const pen of pens) {
        const elem = this.createElement(pen);
        elem && this.meta2d.setElementStyle(elem, pen);
      }
    } else if (prev?.mode === 'dom') {
      for (const pen of pens) {
        this.removeElement(pen.id);
      }
    }
    this.notify('register', def.name);
    return { success: true, errors: [], warnings, def, pens: pens.map((pen) => pen.id) };
  }

  /** 校验 + 冲突检查 + 编译，不修改任何状态（协作补丁预校验也用它） */
  check(input: DynamicComponentDef): { errors: string[]; warnings: string[] } {
    const { errors, warnings } = validateDynamicComponentDef(input);
    if (errors.length) {
      return { errors, warnings };
    }
    if (this.conflicts(input.name)) {
      return { errors: [`组件名「${input.name}」与已有内置图元冲突，请换一个名字`], warnings };
    }
    const { error } = compileDynamicCode(input.code, input.mode);
    return { errors: error ? [error] : [], warnings };
  }

  /** 删除组件定义；removePens 为 true 时同时删除画布上的实例 */
  unregister(name: string, removePens = false) {
    const def = this.defs[name];
    if (!def) {
      return false;
    }
    const pens = this.pensOf(name);
    for (const pen of pens) {
      this.destroyInstance(pen.id);
      def.mode === 'dom' && this.removeElement(pen.id);
    }
    this.uninstallHooks(name);
    delete this.defs[name];
    this.mods.delete(name);
    this.errors.delete(name);
    def.mode === 'canvas' && this.postWorkers({ op: 'unregister', name });
    if (removePens && pens.length) {
      this.meta2d.deletePens(pens, Mode.Edit);
    } else {
      this.meta2d.render();
    }
    this.notify('unregister', name);
    return true;
  }

  /** 按组件定义生成可直接 addPens 的图元数据（默认属性值 + 可绑定属性 properties） */
  createPen(name: string, overrides: Record<string, any> = {}): Pen | undefined {
    const def = this.defs[name];
    if (!def) {
      return;
    }
    const pen: any = {
      id: s8(),
      type: def.name,
      width: def.width || 200,
      height: def.height || 120,
    };
    if (def.mode === 'dom') {
      pen.category = PenCategory.HtmlElement;
    }
    for (const prop of def.props || []) {
      if (prop.default !== undefined) {
        pen[prop.key] = deepClone(prop.default);
      }
    }
    const properties = dynamicProperties(def);
    properties.length && (pen.properties = properties);
    return Object.assign(pen, overrides);
  }

  /**
   * 试渲染并收集错误：canvas 由 render worker 离屏执行 setup/update/draw（覆盖不在视口内的实例），
   * dom 在脱离文档的容器中执行 setup/mount/update/destroy。同时合并当前版本已记录的运行时错误。
   * @param pens 用于试渲染的图元（缺省为该组件已有实例的前 3 个，或默认属性）
   */
  async test(name: string, pens?: Pen[], timeout = 1500) {
    const def = this.defs[name];
    if (!def) {
      return [{ phase: 'register', message: `未找到动态组件「${name}」` }];
    }
    const samples = (pens?.length ? pens : this.pensOf(name).slice(0, 3)).map((pen) => plainPen(pen));
    if (!samples.length) {
      samples.push(plainPen(this.createPen(name)));
    }
    let errors: any[] = [];
    if (def.mode === 'canvas') {
      const reqId = s8();
      errors = await new Promise<any[]>((resolve) => {
        const timer = setTimeout(() => {
          this.testWaiters.delete(reqId);
          resolve([]);
        }, timeout);
        this.testWaiters.set(reqId, (list) => {
          clearTimeout(timer);
          resolve(list || []);
        });
        this.meta2d.renderWorker.postMessage({
          action: WorkerMessage.DynamicComponentTest,
          reqId,
          name,
          pens: samples,
        });
      });
    } else {
      errors = this.testDom(def, samples);
    }
    const seen = new Set<string>();
    const out: { phase: string; message: string; penId?: string }[] = [];
    for (const err of [...errors, ...this.getErrors(name).filter((e) => e.version === def.version)]) {
      const key = err.phase + '|' + err.message;
      if (!seen.has(key)) {
        seen.add(key);
        out.push({ phase: err.phase, message: err.message, penId: err.penId });
      }
    }
    return out;
  }

  /* ------------------------------------------------------------ worker 消息 */

  onWorkerError(error: DynamicComponentError) {
    const def = this.defs[error?.name];
    if (!def || (error.version !== undefined && error.version !== def.version)) {
      return;
    }
    this.record(error.name, error.phase, error.message, error.penId, error.thread);
  }

  onTestResult(reqId: string, errors: any[]) {
    const fn = this.testWaiters.get(reqId);
    if (fn) {
      this.testWaiters.delete(reqId);
      fn(errors);
    }
  }

  /* ------------------------------------------------------------ 事件 */

  /**
   * 触发组件事件：广播 dynamicComponentEvent，并在运行态执行图元上 type 为同名字符串的事件
   * （change / input 同时触发内置 Change / Input 事件）。事件 JS 中通过 pen.calculative.eventData 读取 data。
   */
  emit(pen: Pen, eventName: string, data?: any) {
    if (!pen || !eventName) {
      return;
    }
    const meta2d = this.meta2d;
    meta2d.emitter.emit('dynamicComponentEvent', { pen, name: eventName, data });
    if (meta2d.options.mode !== Mode.Run || pen.disabled || !pen.events?.length) {
      return;
    }
    const builtin = eventName === 'change' ? EventType.Change : eventName === 'input' ? EventType.Input : undefined;
    const events = pen.events.filter(
      (e) => (e.type as unknown) === eventName || (builtin !== undefined && e.type === builtin),
    );
    if (!events.length) {
      return;
    }
    setEventData(pen, data);
    dispatchEvent.call(meta2d, pen, events);
  }

  /* ------------------------------------------------------------ 销毁 */

  dispose() {
    this.destroyAllInstances();
    for (const name of Object.keys(this.defs)) {
      this.uninstallHooks(name);
    }
    this.defs = {};
    this.mods.clear();
    this.testWaiters.forEach((fn) => fn([]));
    this.testWaiters.clear();
  }

  /* ------------------------------------------------------------ 内部：钩子 */

  private conflicts(name: string) {
    return !dynamicTypes.has(name) && registeredPenTypes.has(name);
  }

  private installHooks(def: DynamicComponentDef) {
    const name = def.name;
    dynamicTypes.add(name);
    const self = this;
    destroyFns[name] = function (pen: Pen) {
      self.destroyInstance(pen.id);
      def.mode === 'dom' && self.removeElement(pen.id);
    };
    if (def.mode === 'dom') {
      createFns[name] = function (pen: Pen) {
        return self.createElement(pen);
      };
      afterUpdateFns[name] = function (pen: Pen) {
        self.domUpdate(pen);
      };
      scaleFns[name] = function (pen: Pen) {
        self.domScale(pen);
        return true;
      };
      return;
    }
    // canvas：只注册组件实际用到的鼠标钩子，且仅运行态生效
    const mod = this.mod(def);
    if (!mod) {
      return;
    }
    // 实际调用为 fn.call(meta2d, pen, e)（handle.ts 的类型签名与调用不一致），按 any 注册
    const pointer = (hook: string): any =>
      function (this: any, hoverPen: Pen, e?: any) {
        if (self.meta2d.options.mode !== Mode.Run) {
          return;
        }
        const pen = self.meta2d.penMap.get(hoverPen?.id);
        pen && self.pointer(pen, hook, e);
      };
    if (mod.onMouseDown || mod.onClick) {
      mouseDownFns[name] = pointer('onMouseDown');
    }
    if (mod.onMouseUp || mod.onClick) {
      mouseUpFns[name] = pointer('onMouseUp');
    }
    if (mod.onMouseMove) {
      mouseMoveFns[name] = pointer('onMouseMove');
    }
    if (mod.onMouseEnter) {
      mouseEnterFns[name] = pointer('onMouseEnter');
    }
    if (mod.onMouseLeave) {
      mouseLeaveFns[name] = pointer('onMouseLeave');
    }
  }

  private uninstallHooks(name: string) {
    if (!dynamicTypes.has(name)) {
      return;
    }
    for (const table of [
      createFns,
      afterUpdateFns,
      scaleFns,
      destroyFns,
      mouseDownFns,
      mouseUpFns,
      mouseMoveFns,
      mouseEnterFns,
      mouseLeaveFns,
    ]) {
      delete (table as any)[name];
    }
  }

  private mod(def: DynamicComponentDef) {
    let cached = this.mods.get(def.name);
    if (!cached || cached.version !== def.version) {
      const { mod, error } = compileDynamicCode(def.code, def.mode);
      cached = { version: def.version, mod, error };
      this.mods.set(def.name, cached);
      error && this.record(def.name, 'compile', error);
    }
    return cached.mod;
  }

  /* ------------------------------------------------------------ 内部：实例 */

  private pensOf(name: string): Pen[] {
    const pens: Pen[] = [];
    for (const pen of this.meta2d.penMap.values()) {
      pen.type === name && pens.push(pen);
    }
    return pens;
  }

  private ensureInstance(pen: Pen): MainInstance | undefined {
    const def = this.defs[pen.type];
    if (!def) {
      return;
    }
    let inst = this.insts.get(pen.id);
    if (inst && (inst.name !== def.name || inst.version !== def.version)) {
      this.destroyInstance(pen.id);
      inst = undefined;
    }
    if (inst) {
      return inst;
    }
    const props = resolveDynamicProps(pen, def.props);
    inst = { name: def.name, version: def.version, state: {}, props, w: pen.width, h: pen.height } as MainInstance;
    inst.c = this.createContext(pen.id, inst);
    this.insts.set(pen.id, inst);
    const mod = this.mod(def);
    if (!mod) {
      inst.failed = true;
      return inst;
    }
    // canvas 模式的 setup 在 render 线程执行；主线程实例只服务鼠标钩子（state 不与绘制共享）
    if (def.mode === 'dom' && !this.call(pen, inst, 'setup', inst.c)) {
      inst.failed = true;
    }
    return inst;
  }

  private destroyInstance(penId: string) {
    const inst = this.insts.get(penId);
    if (!inst) {
      return;
    }
    this.insts.delete(penId);
    const def = this.defs[inst.name];
    const cached = this.mods.get(inst.name);
    if (def?.mode === 'dom' && cached?.mod?.destroy && !inst.failed) {
      try {
        cached.mod.destroy.call(cached.mod, inst.c);
      } catch (e) {
        this.record(inst.name, 'destroy', errorMessage(e), penId);
      }
    }
    if (inst.el) {
      inst.el.innerHTML = '';
    }
  }

  private destroyAllInstances() {
    for (const id of [...this.insts.keys()]) {
      this.destroyInstance(id);
    }
  }

  private createContext(penId: string, inst: MainInstance): DynamicComponentContext {
    const meta2d = this.meta2d;
    const self = this;
    const pen = () => meta2d.penMap.get(penId) || ({} as Pen);
    return {
      get pen() {
        return pen();
      },
      props: inst.props,
      get style() {
        return dynamicStyle(pen());
      },
      get width() {
        return pen().width;
      },
      get height() {
        return pen().height;
      },
      get scale() {
        return meta2d.data.scale || 1;
      },
      get locked() {
        return meta2d.options.mode === Mode.Run;
      },
      get time() {
        return performance.now();
      },
      get meta2d() {
        return meta2d;
      },
      get el() {
        return inst.el;
      },
      helpers: dynamicHelpers,
      state: inst.state,
      setProps(values: Record<string, any>) {
        if (!values || typeof values !== 'object') {
          return;
        }
        meta2d.setValue({ ...values, id: penId });
      },
      emit(eventName: string, data?: any) {
        const p = meta2d.penMap.get(penId);
        p && self.emit(p, eventName, data);
      },
      render() {
        // 空 setValue：只重画该图元所在区域
        meta2d.penMap.has(penId) && meta2d.setValue({ id: penId });
      },
      requestFrame() {
        meta2d.penMap.has(penId) && meta2d.setValue({ id: penId });
      },
    };
  }

  private call(pen: Pen, inst: MainInstance, hook: string, ...args: any[]) {
    const mod = this.mods.get(inst.name)?.mod;
    const fn = mod?.[hook];
    if (!fn) {
      return true;
    }
    try {
      fn.apply(mod, args);
      return true;
    } catch (e) {
      this.record(inst.name, hook, errorMessage(e), pen.id);
      return false;
    }
  }

  private pointer(pen: Pen, hook: string, e?: any) {
    const inst = this.ensureInstance(pen);
    if (!inst || inst.failed) {
      return;
    }
    const props = resolveDynamicProps(pen, this.defs[pen.type]?.props);
    inst.props = props;
    inst.c.props = props;
    const point = e && localPoint(pen, e);
    if (hook === 'onMouseDown') {
      inst.down = point;
      this.call(pen, inst, hook, inst.c, point);
      return;
    }
    if (hook === 'onMouseUp') {
      this.call(pen, inst, hook, inst.c, point);
      const down = inst.down;
      inst.down = undefined;
      if (
        down &&
        point &&
        Math.abs(point.x - down.x) <= CLICK_TOLERANCE &&
        Math.abs(point.y - down.y) <= CLICK_TOLERANCE
      ) {
        this.call(pen, inst, 'onClick', inst.c, point);
      }
      return;
    }
    if (hook === 'onMouseLeave') {
      inst.down = undefined;
    }
    this.call(pen, inst, hook, inst.c, point);
  }

  /* ------------------------------------------------------------ 内部：dom 模式 */

  private createElement(pen: Pen) {
    const meta2d = this.meta2d;
    let wrapper: HTMLElement = meta2d.componentElementMap.get(pen.id);
    if (wrapper) {
      if (!this.insts.has(pen.id)) {
        // 重新挂载（定义更新）：换一个干净的容器，避免旧代码留下的行内样式 / 监听
        const el = createInnerElement();
        wrapper.replaceChildren(el);
        this.mountInto(pen, el);
      }
      return wrapper;
    }
    const def = this.defs[pen.type];
    if (!def) {
      return;
    }
    wrapper = document.createElement('div');
    wrapper.style.position = 'absolute';
    wrapper.style.overflow = 'hidden';
    wrapper.style.visibility = 'hidden';
    wrapper.dataset.dynamicComponent = def.name;
    const el = createInnerElement();
    wrapper.appendChild(el);
    (pen.isBottom ? meta2d.bottomElement : meta2d.topElement).appendChild(wrapper);
    meta2d.componentElementMap.set(pen.id, wrapper);
    this.mountInto(pen, el);
    return wrapper;
  }

  private mountInto(pen: Pen, el: HTMLElement) {
    const inst = this.ensureInstance(pen);
    if (!inst) {
      return;
    }
    inst.el = el;
    inst.wrapper = el.parentElement;
    this.layoutDom(pen, inst);
    if (inst.failed) {
      renderDomError(el, this.defs[pen.type], this.mods.get(inst.name)?.error || '组件初始化失败');
      return;
    }
    if (!this.call(pen, inst, 'mount', el, inst.c)) {
      inst.failed = true;
      const errs = this.errors.get(inst.name);
      renderDomError(el, this.defs[pen.type], errs?.[errs.length - 1]?.message || 'mount 执行出错');
    }
  }

  private layoutDom(pen: Pen, inst: MainInstance) {
    const el = inst.el;
    if (!el) {
      return;
    }
    el.style.width = `${pen.width}px`;
    el.style.height = `${pen.height}px`;
    el.style.transform = `scale(${this.meta2d.data.scale || 1})`;
  }

  private domUpdate(pen: Pen) {
    const inst = this.insts.get(pen.id);
    if (!inst || !inst.el) {
      // 尚未挂载（如定义更新后首次补丁）：按当前定义挂载
      const elem = this.createElement(pen);
      elem && this.meta2d.setElementStyle(elem, pen);
      return;
    }
    if (inst.failed) {
      return;
    }
    const props = resolveDynamicProps(pen, this.defs[pen.type]?.props);
    const changed = diffProps(inst.props, props);
    inst.props = props;
    inst.c.props = props;
    if (changed) {
      this.call(pen, inst, 'update', inst.c, changed);
    }
    if (inst.w !== pen.width || inst.h !== pen.height) {
      inst.w = pen.width;
      inst.h = pen.height;
      this.layoutDom(pen, inst);
      this.call(pen, inst, 'resize', inst.c);
    }
  }

  private domScale(pen: Pen) {
    const inst = this.insts.get(pen.id);
    // 画布缩放只改 CSS transform，不触发组件重排
    inst && this.layoutDom(pen, inst);
  }

  private removeElement(penId: string) {
    const meta2d = this.meta2d;
    const elem = meta2d.componentElementMap.get(penId);
    if (elem) {
      elem.remove();
      meta2d.componentElementMap.delete(penId);
    }
  }

  private testDom(def: DynamicComponentDef, pens: any[]) {
    const errors: { phase: string; message: string; penId?: string }[] = [];
    const { mod, error } = compileDynamicCode(def.code, 'dom');
    if (!mod) {
      return [{ phase: 'compile', message: error }];
    }
    for (const pen of pens) {
      const el = document.createElement('div');
      el.style.width = `${pen.width}px`;
      el.style.height = `${pen.height}px`;
      const props = resolveDynamicProps(pen, def.props);
      const inst = { state: {}, props, el } as any;
      const c: any = {
        pen,
        props,
        style: dynamicStyle(pen),
        width: pen.width,
        height: pen.height,
        scale: 1,
        locked: false,
        time: performance.now(),
        meta2d: this.meta2d,
        el,
        helpers: dynamicHelpers,
        state: inst.state,
        setProps() {},
        emit() {},
        render() {},
        requestFrame() {},
      };
      const run = (phase: string, fn: () => void) => {
        try {
          fn();
          return true;
        } catch (e) {
          errors.push({ phase, message: errorMessage(e), penId: pen.id });
          return false;
        }
      };
      run('setup', () => mod.setup?.(c)) &&
        run('mount', () => mod.mount(el, c)) &&
        run('update', () => mod.update?.(c, { ...props })) &&
        run('resize', () => mod.resize?.(c));
      run('destroy', () => mod.destroy?.(c));
    }
    return errors;
  }

  /* ------------------------------------------------------------ 内部：其他 */

  private canvasSpecs() {
    return Object.values(this.defs)
      .filter((def) => def.mode === 'canvas')
      .map(toWorkerSpec);
  }

  private postWorkers(data: any) {
    const message = { action: WorkerMessage.DynamicComponent, ...data };
    this.meta2d.renderWorker?.postMessage(message);
    this.meta2d.hoverWorker?.postMessage(message);
  }

  private record(name: string, phase: string, message: string, penId?: string, thread = 'main') {
    let list = this.errors.get(name);
    if (!list) {
      list = [];
      this.errors.set(name, list);
    }
    const version = this.defs[name]?.version;
    const existing = list.find((e) => e.phase === phase && e.message === message);
    if (existing) {
      existing.time = Date.now();
      return;
    }
    list.push({ name, phase, message, penId, thread, version, time: Date.now() });
    list.length > MAX_ERRORS_PER_COMPONENT && list.shift();
    console.warn(`[meta2d] 动态组件 ${name} ${phase} 出错：`, message);
    this.meta2d.emitter.emit('dynamicComponentError', { name, phase, message, penId });
  }

  private notify(type: 'register' | 'unregister', name: string) {
    this.meta2d.emitter.emit('dynamicComponents', { type, name });
  }
}

/* ---------------------------------------------------------------- 工具 */

function createInnerElement() {
  const el = document.createElement('div');
  el.style.position = 'absolute';
  el.style.left = '0';
  el.style.top = '0';
  el.style.overflow = 'hidden';
  el.style.boxSizing = 'border-box';
  el.style.transformOrigin = '0 0';
  return el;
}

function plainPen(pen: any) {
  // 试渲染只需要可序列化的数据字段
  const out: any = {};
  for (const key in pen) {
    const v = pen[key];
    if (key === 'calculative' || typeof v === 'function') {
      continue;
    }
    out[key] = v;
  }
  try {
    return structuredClone(out);
  } catch {
    return JSON.parse(JSON.stringify(out));
  }
}

/** 世界坐标 → 图元局部坐标（左上角为原点，已反旋转） */
function localPoint(pen: Pen, e: { x: number; y: number }) {
  let { x, y } = e;
  if (pen.rotate) {
    const cx = pen.pivot?.x ?? pen.x + pen.width / 2;
    const cy = pen.pivot?.y ?? pen.y + pen.height / 2;
    const r = (-pen.rotate * Math.PI) / 180;
    const dx = x - cx;
    const dy = y - cy;
    x = cx + dx * Math.cos(r) - dy * Math.sin(r);
    y = cy + dx * Math.sin(r) + dy * Math.cos(r);
  }
  return { x: x - pen.x, y: y - pen.y };
}

function setEventData(pen: Pen, data: any) {
  // 不可枚举：不随 getData / structuredClone 导出或跨线程传输
  let calc: any = pen.calculative;
  if (!calc) {
    calc = {};
    Object.defineProperty(pen, 'calculative', { value: calc, writable: true, configurable: true, enumerable: false });
  }
  Object.defineProperty(calc, 'eventData', { value: data, writable: true, configurable: true, enumerable: false });
}

function renderDomError(el: HTMLElement, def: DynamicComponentDef | undefined, message: string) {
  el.innerHTML = '';
  const box = document.createElement('div');
  box.style.cssText =
    'width:100%;height:100%;box-sizing:border-box;border:1px dashed #f5222d;' +
    'color:#f5222d;font-size:12px;padding:6px;overflow:auto;background:rgba(245,34,45,0.06);' +
    'word-break:break-all;font-family:monospace;';
  box.textContent = `[${def?.title || def?.name || ''}] ${message}`;
  el.appendChild(box);
}

/** 可绑定属性 → pen.properties（数据绑定面板使用） */
export function dynamicProperties(def: DynamicComponentDef) {
  return (def.props || [])
    .filter((prop) => isBindable(prop))
    .map((prop) => ({ label: prop.label || prop.key, key: prop.key, type: propertyType(prop.type) }));
}

function isBindable(prop: DynamicComponentProp) {
  if (prop.bindable !== undefined) {
    return prop.bindable;
  }
  return prop.type !== 'code' && prop.type !== 'json';
}

function propertyType(type: DynamicComponentPropType) {
  switch (type) {
    case 'number':
    case 'slider':
      return 'number';
    case 'boolean':
      return 'bool';
    case 'color':
      return 'color';
    default:
      return 'string';
  }
}
