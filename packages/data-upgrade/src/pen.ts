import {
  Animation,
  ColorType,
  Condition,
  ConditionType,
  cssToCanvasLinerGradient,
  cssToCanvasRadialGradient,
  deepClone,
  EventType,
  Gradient,
  LineAnimation,
  LineAnimationType,
  OrbitAnimation,
  Pen,
  PenAction,
  PenActionType,
  pSBC,
  TargetType,
  BackgroundType,
} from '@meta2d/core';
import { convertLegacyGradient, parseGradient } from './gradient';
import { applyPenRules } from './pen-rules';
import { convertProps, renameKey } from './props';
import { upgradeScript } from './script';
import { ReportField, ReportUnconverted } from './report';

// 提示函数是运行时缓存；升级只保留提示文字和脚本，由新版悬停时重新编译。
const delProps = ['props','canvasLayer','zIndex', 'titleFn', 'tooltipFn'];

/** 1.0 中始终平滑过渡的属性，不受 linear 影响。 */
const geometryProps = ['x', 'y', 'width', 'height', 'rotate', 'scale'];
/** 1.0 中数值也不平滑过渡的属性。 */
const jumpProps = ['strokeType', 'bkType', 'showChild'];

const convertFrames = (frames: any[], linear: boolean, pen: any, report: ReportField) => {
  // 1.0 的旋转、宽高每帧是增量，2.0 是目标值，需从图元初始值开始逐帧累加
  const totals: Record<string, number> = { rotate: pen.rotate || 0, width: pen.width || 0, height: pen.height || 0 };
  return frames.map((item: any) => {
    const { duration, ...props } = deepClone(item);
    const frame = convertProps(props, report, pen);
    Object.keys(totals).forEach((key) => {
      // 未填写的保持不填；变量模板等非数值无法累加，保持原样
      const value = typeof frame[key] === 'string' && frame[key].trim() ? Number(frame[key]) : frame[key];
      if (Number.isFinite(value)) {
        totals[key] += value;
        frame[key] = totals[key];
      }
    });
    return {
      duration,
      transitional: Object.fromEntries(
        Object.keys(frame).map((key) => [
          key,
          geometryProps.includes(key) || (linear !== false && typeof frame[key] === 'number' && !jumpProps.includes(key)),
        ]),
      ),
      properties: frame,
      timingFunction: undefined,
    };
  });
};

/** 2.0 从图元当前值开始过渡，没有初始值会算出 NaN：有明确默认值的补上，其他属性改为直接变化。 */
const checkTransitional = (pen: any) => {
  const defaults: Record<string, number> = { opacity: 1, rotate: 0 };
  pen.animations?.forEach((animation: any) => {
    animation.frames?.forEach(({ transitional }: any) => {
      Object.keys(transitional).forEach((key) => {
        // x、y、scale 的初始值由 2.0 播放器处理
        if (!transitional[key] || ['x', 'y', 'scale'].includes(key) || typeof pen[key] === 'number') {
          return;
        }
        if (key in defaults) {
          pen[key] = defaults[key];
        } else {
          transitional[key] = false;
        }
      });
    });
  });
};

/** 将 1.0 的下一个动画名称转为 2.0 的序号，需在全部图元转换后执行。 */
const linkNextAnimations = (pens: any[], onUnconverted?: ReportUnconverted) => {
  pens.forEach((pen) => {
    pen.animations?.forEach((animation: any) => {
      const { next, nextAnimateName: name } = animation;
      delete animation.nextAnimateName;
      if (!next || !name) {
        return;
      }
      const report = (reason: string) =>
        onUnconverted?.({ penId: pen.id, penName: pen.type, field: 'nextAnimateName', reason });
      const indexes = pens
        .filter((item) => item.id === next || item.tags?.includes(next))
        .map((item) => (item.animations ?? []).findIndex((el: any) => el.name === name));
      const valid = [...new Set(indexes.filter((index) => index >= 0))];
      if (!valid.length) {
        // 与 1.0 一致：找不到指定动画时不播放，避免 2.0 改为播放第一个
        delete animation.next;
        report(`目标没有名为“${name}”的动画，已取消衔接`);
        return;
      }
      animation.nextAnimation = valid[0];
      if (valid.length > 1 || indexes.includes(-1)) {
        report(`动画“${name}”在各目标图元中的序号不同，2.0 只能统一使用第 ${valid[0] + 1} 个`);
      }
    });
  });
};

/** 1.0 连线动画类型：0~4 与 2.0 相同，5 为自定义，6 为呼吸（2.0 的 5、6 是图片、图标，不能直接使用）。 */
const CustomLineAnimate = 5;
const BreathLineAnimate = 6;

/** 转换连线动画。item 为动画项，早期单动画直接写在图元上，此时 item 就是 pen。返回 undefined 表示无法播放，应跳过。 */
const convertLineAnimation = (item: any, pen: any, report: ReportField): LineAnimation | undefined => {
  const lineAnimation: LineAnimation = {
    color: item.animateColor,
    lineWidth: item.animateLineWidth || item.animateDotSize,
    span: item.animateSpan || 1,
    lineDash: item.animateLineDash,
    reverse: item.animateReverse,
    markerSpacing: item.animateInterval,
    shadow: item.animateShadow,
    shadowColor: item.animateShadowColor,
    shadowBlur: item.animateShadowBlur,
    count: item.lineAnimateElementCount,
  };

  let type = item.lineAnimateType;
  if (Array.isArray(type)) {
    if (type.length > 1) {
      report('lineAnimateType', '2.0 不支持叠加多种连线动画，仅保留第一种');
    }
    type = type[0];
  }
  if (type === BreathLineAnimate) {
    type = LineAnimationType.Breath;
  }
  if (type !== CustomLineAnimate) {
    lineAnimation.type = type ?? LineAnimationType.Default;
    return lineAnimation;
  }

  lineAnimation.lineDash = item.lineAnimateDash;
  lineAnimation.lineWidth = item.lineAnimateElementWidth;
  switch (item.lineAnimateTargetType ?? 0) {
    case 0: {
      // 图片、图标保存在图元上，由所有动画共用
      const images = item.lineAnimateImages ?? pen.lineAnimateImages;
      if (!images?.[0]) {
        report('lineAnimateImages', `连线动画“${item.name || ''}”缺少图片，已跳过`);
        return undefined;
      }
      if (images.length > 1) {
        report('lineAnimateImages', '2.0 连线动画只支持一张图片，仅保留第一张');
      }
      lineAnimation.type = LineAnimationType.Image;
      lineAnimation.image = images[0];
      break;
    }
    case 1:
      lineAnimation.type = LineAnimationType.Icon;
      lineAnimation.icon = item.lineAnimateIcon ?? pen.lineAnimateIcon;
      lineAnimation.iconFamily = pen.iconFamily;
      break;
    case 2:
      lineAnimation.type = LineAnimationType.Pen;
      lineAnimation.target = item.lineAnimatePens;
      lineAnimation.targetType = item.temType === 'id' ? TargetType.Pen : TargetType.Tag;
      break;
    case 3:
      lineAnimation.type = LineAnimationType.Element;
      break;
  }
  return lineAnimation;
};

/** 2.0 编辑器中自定义连线动画的类型名称。 */
const lineAnimateNames: Record<number, string> = {
  [LineAnimationType.Image]: '图片',
  [LineAnimationType.Icon]: '图标',
  [LineAnimationType.Pen]: '图元',
  [LineAnimationType.Element]: '代码',
};

/** 转换环绕动画。1.0 没有速度时不播放，因此缺少速度按 0 处理。 */
const convertOrbit = (item: any): OrbitAnimation => {
  let speed = Number(item.speed) || 0;
  if (speed > 0 && speed <= 0.1) {
    // 1.0 旧配置为弧度/帧，5 档对应 0.012
    speed = (speed / 0.012) * 5;
  }
  return {
    target: item.orbitTargetId,
    semiMajor: Number(item.semiMajor) || 180,
    semiMinor: Number(item.semiMinor) || 80,
    ellipseRotate: Number(item.ellipseRotate) || 0,
    speed,
    startAngle: Number(item.startAngle) || 0,
    lookAtCenter: !!item.lookAtCenter,
    showLine: !!item.showOrbitLine,
    lineColor: item.orbitColor || '#42b98355',
    lineWidth: Number(item.orbitLineWidth) || 1,
  };
};

/** 暂存下一个动画的名称，全部图元转换后由 linkNextAnimations 换成序号。 */
type PendingAnimation = Animation & { nextAnimateName?: string };

const convertAnimations = (newPen: Pen, pen: any, report: ReportField) => {
  if (!pen.animations?.length) {
    if (!pen.type && pen.frames?.length) {
      newPen.animations = [
        {
          name: '动画1',
          cycle: pen.animateCycle,
          keepAnimationState: pen.keepAnimateState,
          next: pen.nextAnimate,
          nextAnimateName: pen.nextAnimateName,
          animate: 'custom',
          frames: convertFrames(pen.frames, pen.linear, pen, report),
        } as PendingAnimation,
      ];
    } else if (pen.type && pen.lineAnimateType !== undefined) {
      const lineAnimation = convertLineAnimation(pen, pen, report);
      newPen.animations = lineAnimation
        ? [
            {
              name: '动画1',
              lineAnimation,
              cycle: pen.animateCycle,
              keepAnimationState: pen.keepAnimateState,
              next: pen.nextAnimate,
              nextAnimateName: pen.nextAnimateName,
              animate: lineAnimateNames[lineAnimation.type] ?? 'custom',
            } as PendingAnimation,
          ]
        : [];
    }
    newPen.autoPlay = pen.autoPlay;
    if (pen.autoPlay) {
      newPen.currentAnimation = 0;
    }
  } else if (pen.type) {
    newPen.animations = [];
    pen.animations.forEach((item: any) => {
      const lineAnimation = convertLineAnimation(item, pen, report);
      if (!lineAnimation) {
        return;
      }
      const animation: PendingAnimation = {
        name: item.name,
        animate: lineAnimateNames[lineAnimation.type],
        lineAnimation,
        // 与 1.0 播放时一致：动画项没有循环次数即无限循环，其他字段沿用图元上的值
        cycle: item.animateCycle,
        keepAnimationState: item.keepAnimateState ?? pen.keepAnimateState,
        nextType: item.temType === 'id' ? TargetType.Pen : TargetType.Tag,
        next: item.nextAnimate ?? pen.nextAnimate,
        nextAnimateName: item.nextAnimateName,
      };
      if (item.autoPlay) {
        // 前面可能有动画被跳过，需使用新数组中的序号
        newPen.currentAnimation = newPen.animations.length;
        newPen.autoPlay = true;
      }
      newPen.animations.push(animation);
    });
  } else {
    // 没有帧的动画无法播放；环绕动画本来就没有帧
    const isValid = (item: any) => item.animate === 'orbit' || item.frames?.length;
    pen.animations
      .filter((item: any) => !isValid(item))
      .forEach((item: any) => report('animations', `动画“${item.name || item.animate || ''}”没有动画帧，已跳过`));
    newPen.animations = pen.animations.filter(isValid).map((item: any, index: number) => {
      const animation = {
        name: item.name,
        cycle: item.animateCycle,
        keepAnimationState: item.keepAnimateState,
        nextType: item.temType === 'id' ? TargetType.Pen : TargetType.Tag,
        next: item.nextAnimate,
        nextAnimateName: item.nextAnimateName,
        animate: item.animate,
        ...(item.animate === 'orbit'
          ? { orbit: convertOrbit(item) }
          : { frames: convertFrames(item.frames, item.linear, pen, report) }),
      };
      if (item.autoPlay) {
        newPen.currentAnimation = index;
        newPen.autoPlay = true;
      }
      return animation;
    });
  }
  if (pen.name === 'gif') {
    newPen.autoPlay = true;
  }
  const propsToDelete = [
    'animations',
    'animateCycle',
    'keepAnimateState',
    'nextAnimate',
    'nextAnimateName',
    'iframes',
    'linear',
    'lineAnimateType',
    'animateAnimateType',
    'animateColor',
    'animateLineWidth',
    'animateDotSize',
    'animateSpan',
    'animateLineDash',
    'animateReverse',
    'animateInterval',
    'animateShadow',
    'animateShadowColor',
    'animateShadowBlur',
    'animateCount',
    'animatePosition',
    'autoPlay',
    'lineAnimateElementCount',
    'lineAnimateImages',
    'lineAnimateIcon',
    'lineAnimatePens',
    'lineAnimateType',
    'lineAnimateDash',
    'lineAnimateElementWidth',
    'lineAnimateElementHeight',
  ];

  propsToDelete.forEach((prop) => delete pen[prop]);
};

const convertNetworkToDatasource = (network: any): any => {
  if (!network) {
    return undefined;
  }

  // 参考 convertDatasources 的转换逻辑
  if (network.protocol === 'http') {
    return {
      name: network.name || 'HTTP',
      type: 'HTTP',
      connectConfig: {
        url: network.url,
        headers: network.headers,
        method: network.method,
        body: network.body,
        // interval: network.once ? undefined : network.interval || 1000,
      },
      enable: network.enable,
    };
  } else if (network.protocol === 'mqtt') {
    return {
      name: network.name || 'MQTT',
      type: 'MQTT',
      connectConfig: {
        topics: network.topics,
        options: network.options,
        url: network.url,
      },
      enable: network.enable,
    };
  } else if (network.protocol === 'websocket') {
    return {
      name: network.name || 'WebSocket',
      type: 'WebSocket',
      connectConfig: {
        url: network.url,
        protocols: network.protocols,
      },
      enable: network.enable,
    };
  } else if (network.protocol === 'SSE') {
    return {
      name: network.name,
      type: 'SSE',
      connectConfig: {
        url: network.url,
        withCredentials: network.withCredentials,
      },
      enable: network.enable,
    };
  }

  if (network.protocol === 'iot') {
    // 数据源 id 在图纸数据源生成后由 linkSendData 写入
    return { name: '物联网平台', type: 'IOT' };
  }

  // 如果未识别的协议，返回原始对象
  return network;
};

// 1.0 动作统一带 timeout（延迟执行），2.0 同名字段，需随动作保留。
const transformAction = (action: any, pen: any, report: ReportField): PenAction => {
  const newAction = transformActionPayload(action, pen, report);
  if (newAction && action.timeout) {
    newAction.timeout = action.timeout;
  }
  return newAction;
};

// 废弃动作（SendPropData/SendVarData 等）返回 undefined，由调用方过滤，避免 2.0 执行时 events[type] 不存在而报错。
const transformActions = (actions: any[], pen: any, report: ReportField): PenAction[] => {
  return (actions || [])
    .filter((item: any) => item && Object.keys(item).length > 0)
    .map((item: any) => transformAction(item, pen, report))
    .filter(Boolean);
};

/**
 * 1.0 发送数据有三种格式，按优先级统一为 2.0 的 data 数组：
 * data（与 2.0 相同）、list（[{ params: 图元, value: { 属性: 值 } }]）、value（{ 属性: 值 }，仅 SendData）。
 * list、value 中值为空表示取图元属性的当前值。
 */
const toSendData = (action: any, pen: any, report: ReportField, useValue = false): any[] | undefined => {
  if (action.data?.length && (useValue || !action.list)) {
    return action.data.map((item: any) =>
      item?.id && item.id !== '固定值' ? { ...item, key: renameKey(item.key, report) } : item,
    );
  }

  let groups: any[] = [];
  if (action.list?.length) {
    groups = action.list;
  } else if (useValue && action.value && typeof action.value === 'object' && action.targetType === 'id') {
    groups = [{ params: action.params, value: action.value }];
  }
  if (!groups.length) {
    return action.data;
  }

  const data: any[] = [];
  groups.forEach(({ params, value }) => {
    const id = params || pen.id;
    const owner = id === pen.id ? pen : undefined;
    Object.keys(value ?? {}).forEach((prop) => {
      const item = value[prop];
      if (item === undefined || item === '') {
        data.push({ prop, id, key: renameKey(prop, report, owner) });
        return;
      }
      // 1.0 的模板只取第一个变量，优先读取图元属性，取不到时读取全局变量
      const key = typeof item === 'string' ? item.match(/\$\{([^}]+)\}/)?.[1] : undefined;
      if (key === undefined) {
        data.push({ prop, value: item });
      } else if (!owner || key in pen) {
        data.push({ prop, id, key: renameKey(key, report, owner) });
      } else {
        data.push({ prop, value: `\${${key}}` });
      }
    });
  });

  if (useValue) {
    // 1.0 会自动附加设备 ID 和表单数据
    if (pen.deviceId && (action.list?.length || !action.params || action.params === pen.id)) {
      data.push({ prop: 'deviceId', value: pen.deviceId });
    }
  }
  return data;
};

/** 1.0 通过发送数据查询历史聚合：包含 name，且有属性的值为 aggregate。 */
const isIotAggregate = (action: any) => {
  const entries: [string, any][] = [
    ...(action.data ?? []).map((item: any) => [item?.prop, item?.value]),
    ...(action.list ?? []).flatMap((item: any) => Object.entries(item?.value ?? {})),
    ...(action.value && typeof action.value === 'object' ? Object.entries(action.value) : []),
  ];
  return entries.some(([key, value]) => key === 'name' && value) && entries.some(([, value]) => value === 'aggregate');
};

const transformActionPayload = (action: any, pen: any, report: ReportField): PenAction => {
  switch (action.action) {
    case PenActionType.Link:
      return {
        type: PenActionType.Link,
        payload: {
          value: action.value,
          params: action.params,
        },
      };
    case PenActionType.SetProps:
      return {
        type: PenActionType.SetProps,
        payload: {
          value:
            action.value && typeof action.value === 'object'
              ? convertProps(action.value, report, !action.params || action.params === pen.id ? pen : undefined)
              : action.value,
        },
        target: action.params,
        targetType: action.targetType === 'tag' ? TargetType.Tag : TargetType.Pen,
      };
    case PenActionType.StartAnimate:
    case PenActionType.PauseAnimate:
    case PenActionType.StopAnimate:
      return {
        type: action.action,
        payload: {
          params: action.params,
        },
        target: action.value,
        targetType: action.targetType === 'tag' ? TargetType.Tag : TargetType.Pen,
      };
    case PenActionType.GlobalFn:
    case PenActionType.Emit:
      return {
        type: action.action,
        payload: {
          value: action.value,
          params: action.params,
        },
      };
    case PenActionType.JS:
      return {
        type: action.action,
        payload: {
          value: upgradeScript(action.value),
          params: action.params,
        },
      };
    case PenActionType.StartVideo:
    case PenActionType.PauseVideo:
    case PenActionType.StopVideo:
      return {
        type: action.action,
        target: action.value,
        targetType: action.targetType === 'tag' ? TargetType.Tag : TargetType.Pen,
      };
    case PenActionType.Navigator:
      return {
        type: PenActionType.Navigator,
        payload: {
          value: action.value,
        },
      };
    case PenActionType.Dialog:
      return {
        type: PenActionType.Dialog,
        payload: {
          params: action.params,
          value: action.value,
          mode:0,
          ...action.extend,
        },
      };
    case PenActionType.SendData:
      // 1.0: action.network (datasource), action.data (data array), action.callback
      // 2.0: payload.datasource, payload.data, payload.callback
      const datasource = action.network ? convertNetworkToDatasource(action.network) : undefined;
      if (action.network && !['http', 'mqtt', 'websocket', 'iot'].includes(action.network.protocol)) {
        report('events.SendData', `2.0 不支持通过 ${action.network.protocol} 发送数据`);
      }
      if (action.network?.protocol === 'iot' && isIotAggregate(action)) {
        // 不能转成下发，否则会把“aggregate”当作属性值写入设备
        report('events.SendData', '2.0 不支持通过发送数据查询历史聚合，需改用属性绑定中的历史聚合');
        return undefined;
      }
      if (pen.formId) {
        report('events.SendData', '1.0 会自动附加表单数据，2.0 需在发送数据中手动添加');
      }
      return {
        type: PenActionType.SendData,
        payload: {
          datasource, // network → datasource 格式转换
          data: toSendData(action, pen, report, true),
          callback: upgradeScript(action.callback),
        },
      };
    case PenActionType.PostMessage:
      return {
        type: PenActionType.PostMessage,
        // 1.0 未指定时发送给自身
        target: action.params || pen.id,
        payload: {
          value: action.value,
          data: toSendData(action, pen, report),
        },
      };
    case PenActionType.PostMessageToParent:
      return {
        type: PenActionType.PostMessageToParent,
        payload: {
          value: action.value,
          data: toSendData(action, pen, report),
        },
      };
    case PenActionType.MessageBox:
      return {
        type: PenActionType.MessageBox,
        payload: {
          value: action.value,
          params: action.params,
        },
      };
  }
};

/**
 * 1.0 老格式 where，判断顺序与 1.0 一致：脚本 → 比较 → 没有 type 时无条件执行。
 * 返回空数组表示无条件执行，返回 undefined 表示条件永远不成立，不生成事件。
 */
const transformWhere = (where: any, pen: any, report: ReportField): Condition[] | undefined => {
  if (where?.fnJs) {
    return [{ type: ConditionType.Function, fn: upgradeScript(where.fnJs) }];
  }
  if (!where?.comparison) {
    return where?.type ? undefined : [];
  }
  if (!where.key) {
    // 没有选择属性时，1.0 相当于用 undefined 比较
    const isEmpty = where.value === undefined || where.value === null;
    const matched = where.comparison === '!=' ? !isEmpty : ['=', '=='].includes(where.comparison) && isEmpty;
    return matched ? [] : undefined;
  }
  const key = renameKey(where.key, report, pen);
  return [
    {
      type: ConditionType.Compare,
      operator: where.comparison,
      // 固定值，不是图元 id，否则 2.0 会按图元 id 取值而报错
      targetType: TargetType.Value,
      target: where.value,
      key,
      label: key,
    },
  ];
};

// 1.0 conditionType 取值为 'and' | 'or'
const isAnyCondition = (conditionType: string) => conditionType === 'or';

// defaultKey：realTimes 联动的条件不带 key，比较的是所属 realTime.key
const transCondition = (condition: any, pen: any, report: ReportField, defaultKey?: string): Condition => {
  if (defaultKey && !condition.key) {
    condition = { ...condition, key: defaultKey };
  }
  if (condition.type === 'fn') {
    return {
      type: ConditionType.Function,
      fn: upgradeScript(condition.fnJs),
    };
  }

  const key = renameKey(condition.key, report, pen);
  if (condition.valueType === 'prop') {
    return {
      type: ConditionType.Compare,
      operator: condition.operator,
      key,
      label: condition.keyLabel,
      targetType: TargetType.Pen,
      target: condition.target,
      targetKey: renameKey(condition.value, report, condition.target === pen.id ? pen : undefined),
      targetLabel: condition.label,
    };
  }

  return {
    type: ConditionType.Compare,
    operator: condition.operator,
    key,
    label: condition.keyLabel,
    targetType: TargetType.Value,
    target: condition.value,
  };
};

const EventTypeMap: Record<string, EventType> = {
  enter: EventType.Enter,
  leave: EventType.Leave,
  active: EventType.Active,
  inactive: EventType.Inactive,
  click: EventType.Click,
  mousedown: EventType.Mousedown,
  mouseup: EventType.Mouseup,
  dblclick: EventType.Dblclick,
  valueUpdate: EventType.ValueUpdate,
  message: EventType.Message,
  contextmenu: EventType.Contextmenu,
  input: EventType.Input,
  change: EventType.Change,
  submit: EventType.Submit,
  reset: EventType.Reset,
};

// EventType.Message 需带上监听的消息名，2.0 按 event.message 建立消息索引；
// 二次确认必须保留，否则升级后点击会直接执行动作
const withEventOptions = (newEvent: any, event: any) => {
  if (newEvent.type === EventType.Message && event.message) {
    newEvent.message = event.message;
  }
  if (event.confirm) {
    newEvent.confirm = true;
    newEvent.confirmTitle = event.confirmTitle;
  }
  return newEvent;
};

const convertEvents = (newPen: Pen, pen: any, report: ReportField) => {
  for (const event of pen.events ?? []) {
    // 与 1.0 一致，逐个判断新老格式：有 actions 为新格式，否则事件本身就是动作
    const isNew = event.actions?.length > 0;
    const actions = transformActions(isNew ? event.actions : [event], pen, report);
    const conditions: Condition[] | undefined = isNew
      ? (event.conditions ?? []).map((item: any) => transCondition(item, pen, report))
      : transformWhere(event.where, pen, report);
    if (!actions.length || !conditions) {
      continue;
    }
    const isAny = isNew && isAnyCondition(event.conditionType);

    if (event.name === 'valueUpdate') {
      // 2.0 由触发器响应数据变化；同一触发器只执行第一个成立的事件，因此每条单独生成，保持各自独立执行
      newPen.triggers ??= [];
      newPen.triggers.push({ name: '联动场景', events: [{ name: '联动1', isAny, conditions, actions }] });
      if (isNew && event.confirm) {
        report('events.confirm', '数据变化触发的动作在 2.0 中不支持二次确认，会直接执行');
      }
      continue;
    }

    newPen.events ??= [];
    newPen.events.push(
      withEventOptions(
        {
          // 动态组件的自定义事件没有对应枚举，2.0 直接使用事件名
          type: EventTypeMap[event.name] ?? event.name,
          name: event.name,
          isAny,
          conditions,
          actions,
        },
        event,
      ),
    );
  }
  delete pen.events;
};

// 1.0 有两处联动：pen.triggers[].status（状态，命中第一条即停止）和 realTimes[].triggers（每条独立执行）。
// 2.0 每个 Trigger 内命中第一条 event 即停止，因此 realTimes 的每条联动各自转为一个 Trigger，保持独立执行。
// convertEvents 可能已把老格式 valueUpdate 写入 newPen.triggers，这里追加而不是覆盖。
const convertTriggers = (newPen: Pen, pen: any, report: ReportField) => {
  const triggers = newPen.triggers ?? [];
  for (const trigger of pen.triggers ?? []) {
    triggers.push({
      name: trigger.name,
      events: (trigger.status ?? []).map((event: any) => ({
        name: event.name,
        isAny: isAnyCondition(event.conditionType),
        conditions: (event.conditions ?? []).map((item: any) => transCondition(item, pen, report)),
        actions: transformActions(event.actions, pen, report),
      })),
    });
  }

  for (const realTime of pen.realTimes ?? []) {
    for (const trigger of realTime.triggers ?? []) {
      triggers.push({
        name: `${realTime.label || realTime.key}-${trigger.name}`,
        events: [
          {
            name: trigger.name,
            isAny: isAnyCondition(trigger.conditionType),
            conditions: (trigger.conditions ?? []).map((item: any) => transCondition(item, pen, report, realTime.key)),
            actions: transformActions(trigger.actions, pen, report),
          },
        ],
      });
    }
    // 联动已迁移到 pen.triggers，realTimes 会原样转为 properties，不再保留
    delete realTime.triggers;
  }

  if (triggers.length) {
    newPen.triggers = triggers;
  }
  delete pen.triggers;
};

const convertGradientColors = (newPen: Pen, pen: any, report: ReportField) => {
  if (pen.progressGradientColors) {
    newPen.progressColors = [
      {
        type: ColorType.LinearGradient,
        gradient: cssToCanvasLinerGradient(pen.progressGradientColors),
      },
    ];
  } else {
    newPen.progressColors = [
      {
        type: ColorType.Color,
        color: pen.progressColor,
      },
    ];
  }

  if (pen.backgroundImage) {
    report('backgroundImage', '2.0 不加载图元背景图片，按纯色背景显示');
  }

  // 1.0 的线条只有线性渐变，类型 2 也按线性绘制
  if (pen.strokeType === 1 || pen.strokeType === 2) {
    newPen.lineGradient = pen.lineGradientColors
      ? parseGradient(pen.lineGradientColors)
      : convertLegacyGradient(pen.lineGradientFromColor, pen.lineGradientToColor, pen.lineGradientAngle);
    if (!newPen.lineGradient) {
      newPen.color = pen.color;
      report('lineGradientColors', '线条渐变缺失或无法解析，已改为纯色');
    }
  } else if (pen.strokeType === 2) {
  } else {
    newPen.color = pen.color;
  }

  // 1.0 未启用渐变类型时，background 也可直接写线性渐变字符串；未设置 bkType 时 gradientColors 优先
  if (
    !pen.bkType &&
    pen.name !== 'text' &&
    typeof pen.background === 'string' &&
    /^\s*linear-gradient\s*\(/.test(pen.background)
  ) {
    pen.gradientColors = (pen.bkType !== 0 && pen.gradientColors) || pen.background.trim();
    pen.bkType = 1;
    delete pen.background;
  }

  if ((pen.bkType === 1 || pen.bkType === 2) && pen.name !== 'text') {
    const radial = pen.bkType === 2;
    let gradient: Gradient | undefined;
    if (pen.gradientColors) {
      gradient = parseGradient(pen.gradientColors, radial);
      if (gradient && radial) {
        gradient.r1 = pen.gradientRadius;
      }
    } else {
      gradient = convertLegacyGradient(
        pen.gradientFromColor,
        pen.gradientToColor,
        pen.gradientAngle,
        radial ? pen.gradientRadius || 0 : undefined,
      );
    }
    if (gradient) {
      newPen.gradient = gradient;
      newPen.bkType = radial ? BackgroundType.RadialGradient : BackgroundType.LinearGradient;
    } else {
      // 渐变值缺失或无法解析时，回退为纯色背景，避免整张图纸打不开
      newPen.background = pen.background;
      newPen.bkType = BackgroundType.Color;
      report('gradientColors', '背景渐变缺失或无法解析，已改为纯色');
    }
  } else {
    newPen.background = pen.background;
    newPen.bkType = BackgroundType.Color;
  }

  if (pen.textType === 1 || pen.textType === 2) {
    newPen.textGradient = parseGradient(pen.textGradientColors, pen.textType === 2);
    if (!newPen.textGradient) {
      newPen.textColor = pen.textColor;
      report('textGradientColors', '文字渐变缺失或无法解析，已改为纯色');
    }
  } else {
    newPen.textColor = pen.textColor;
  }

  delete pen.progressGradientColors;
  delete pen.progressColor;
  delete pen.lineGradientColors;
  delete pen.color;
  delete pen.strokeType;
  delete pen.bkType;
  delete pen.gradientColors;
  delete pen.gradientRadius;
  delete pen.textType;
  delete pen.textColor;
  delete pen.textGradientColors;
  delete pen.gradientFromColor;
  delete pen.gradientToColor;
  delete pen.gradientAngle;
  delete pen.lineGradientFromColor;
  delete pen.lineGradientToColor;
  delete pen.lineGradientAngle;
};

/** 将 1.0 的普通按钮和状态按钮转换为 2.0 button 图元。 */
const convertButton = (newPen: any, pen: any, isButton: boolean, oldBkType: number | undefined) => {
  if (!isButton) {
    return;
  }

  newPen.type = 'button';
  if(newPen.gradient) {
    newPen.bkType = 1;
  }

  // 状态按钮的 onGradientColors 表示选中/按下态，2.0 统一使用 mouseDownGradient。
  if (typeof pen.onGradientColors === 'string' && pen.onGradientColors) {
    const gradient = oldBkType === 2
      ? cssToCanvasRadialGradient(pen.onGradientColors)
      : cssToCanvasLinerGradient(pen.onGradientColors);
    if (gradient) {
      if (oldBkType === 2 && pen.gradientRadius !== undefined) {
        gradient.r1 = pen.gradientRadius;
      }
      newPen.mouseDownGradient = gradient;
    }
  }
  if (pen.onBackground !== undefined) {
    newPen.mouseDownBackground = pen.onBackground;
  }

  // 1.0 普通按钮通过 mouseDownValid 自动压暗默认背景，转换为 2.0 的显式按下背景。
  if (
    pen.mouseDownValid &&
    newPen.mouseDownGradient === undefined &&
    newPen.mouseDownBackground === undefined &&
    typeof newPen.background === 'string'
  ) {
    newPen.mouseDownBackground = pSBC(-0.4, newPen.background) || newPen.background;
  }

  // 1.0 的 onGradientColors、onBackground 和 mouseDownValid 已由新版按钮协议替代。
  delete pen.onGradientColors;
  delete pen.onBackground;
  delete pen.mouseDownValid;
};

/** 2.0 单元格样式支持的字段。 */
const cellStyleProps = [
  'color', 'textColor', 'background', 'fontSize', 'fontWeight', 'fontStyle', 'fontFamily', 'lineHeight', 'textAlign', 'textLeft',
];

/** 写入单元格样式；图纸中已有的单元格样式优先。 */
const setCellStyle = (pen: any, row: number, col: number, style: any, report: ReportField) => {
  const lost = Object.keys(style).filter((key) => !cellStyleProps.includes(key));
  if (lost.length) {
    report('data', `单元格（第 ${row + 1} 行第 ${col + 1} 列）的 ${lost.join('、')} 无法按单元格设置，需手动处理`);
  }
  const old = pen.styles.find((item: any) => item.row === row && item.col === col && !item.wheres);
  if (old) {
    Object.assign(old, { ...style, ...old });
  } else {
    // 放在最前：有条件样式时，2.0 在条件都不满足时使用第一项
    pen.styles.unshift({ ...style, row, col });
  }
};

/** 收集由列按钮生成的子图元及其后代。1.0 生成时会写入所在的行、列，没有行列信息的无法确认，保留。 */
const collectColumnPens = (pen: any, columns: Set<number>, penMap: Map<string, any>, report: ReportField) => {
  const ids = new Set<string>();
  const visit = (id: string) => {
    if (!ids.has(id)) {
      ids.add(id);
      penMap.get(id)?.children?.forEach(visit);
    }
  };
  let unknown = false;
  const children = Array.isArray(pen.children) ? pen.children : [];
  children.forEach((id: string) => {
    const child = penMap.get(id);
    if (child?.row !== undefined && columns.has(child.col)) {
      visit(id);
    } else if (child && child.col === undefined) {
      unknown = true;
    }
  });
  if (unknown) {
    report('children', '表格中有无法确认来源的子图元，已保留，可能与列按钮重复');
  }
  return ids;
};

const convertTablePlus = (pen: any, penMap: Map<string, any>, report: ReportField): Set<string> => {
  // 用于收集需要删除的子图元 ID
  let childrenToDelete = new Set<string>();
  const buttonColumns = new Set<number>();

  // 仅处理滚动表格
  if (!pen.swiper || !pen.styles || !Array.isArray(pen.styles)) {
    return childrenToDelete;
  }

  // 确保 columns 存在
  if (!pen.columns || !Array.isArray(pen.columns)) {
    return childrenToDelete;
  }

  // 遍历 styles，查找仅有 col 属性且包含 pens 的项
  pen.styles.forEach((style: any) => {
    // 检查是否有 col 属性且 pens 长度为 1
    if (
      style.col !== undefined &&
      style.pens &&
      Array.isArray(style.pens) &&
      style.pens.length === 1 &&
      style.row === undefined // 确保没有 row 属性，即仅有 col
    ) {
      const colIndex = style.col;
      const penConfig = style.pens[0];

      // 没有对应的列配置时无法转成按钮列，保留原样式和子图元
      if (!pen.columns[colIndex]) {
        return;
      }
      pen.columns[colIndex].type = 'button';
      pen.columns[colIndex].rect = { ...penConfig };
      buttonColumns.add(colIndex);

      // 从 style 中删除 pens 属性
      delete style.pens;
    }
  });

  // 只删除已转成按钮列的子图元，其余保留
  if (buttonColumns.size) {
    childrenToDelete = collectColumnPens(pen, buttonColumns, penMap, report);
    if (childrenToDelete.size) {
      pen.children = pen.children.filter((id: string) => !childrenToDelete.has(id));
      if (!pen.children.length) {
        delete pen.children;
      }
    }
  }

  // 处理 data 中的对象格式数据
  if (pen.data && Array.isArray(pen.data)) {
    // 每列按文字分组：colIndex -> Map<text, 使用该文字的单元格>
    const columnCells = new Map<number, Map<any, { row: number; style?: any }[]>>();
    // 2.0 的样式行号包含表头；未配置列标题时，数据第一行就是表头
    const firstColumn = pen.columns[0];
    const headerFromData = !firstColumn || (firstColumn.text === undefined && firstColumn.type !== 'selection');
    const rowOffset = pen.colHeaders && !headerFromData ? 1 : 0;

    pen.data.forEach((row: any[], rowIndex: number) => {
      if (!Array.isArray(row)) {
        return;
      }

      row.forEach((cell: any, colIndex: number) => {
        let text = cell;
        let style: any;
        if (cell && typeof cell === 'object') {
          if (cell.text === undefined) {
            return;
          }
          const { text: cellText, visible, ...rest } = cell;
          text = cellText;
          style = Object.keys(rest).length ? rest : undefined;
          // 将单元格替换为纯文本
          row[colIndex] = text;
        }
        if (!columnCells.has(colIndex)) {
          columnCells.set(colIndex, new Map());
        }
        const cells = columnCells.get(colIndex);
        cells.has(text) || cells.set(text, []);
        cells.get(text).push({ row: rowIndex + rowOffset, style });
      });
    });

    // 同列同文字的样式都相同才能按文字生成函数，否则（或列上已有函数时）逐个写入单元格样式
    const columnStyleMaps = new Map<number, Map<any, any>>();
    columnCells.forEach((textMap, colIndex) => {
      const styleMap = new Map<any, any>();
      const column = pen.columns[colIndex];
      textMap.forEach((cells, text) => {
        const same = new Set(cells.map((item) => JSON.stringify(item.style))).size === 1;
        if (same && column && !column.fnJs) {
          cells[0].style && styleMap.set(text, cells[0].style);
          return;
        }
        cells.forEach((item) => item.style && setCellStyle(pen, item.row, colIndex, item.style, report));
      });
      columnStyleMaps.set(colIndex, styleMap);
    });

    // 为每个包含样式映射的列生成 fnJs
    columnStyleMaps.forEach((styleMap, colIndex) => {
      if (styleMap.size > 0 && pen.columns[colIndex]) {
        // 生成 fnJs 函数代码
        let fnJsCode = '';
        const entries = Array.from(styleMap.entries());

        entries.forEach(([textValue, styleConfig], index) => {
          const condition = index === 0 ? 'if' : 'else if';
          const styleStr = JSON.stringify({ text: 'data', ...styleConfig }, null, 2)
            .replace('"text": "data"', 'text: data');

          fnJsCode += `${condition} (data === ${JSON.stringify(textValue)}) {
  return ${styleStr};
} `;
        });

        if (fnJsCode) {
          pen.columns[colIndex].fnJs = fnJsCode.trim();
        }
      }
    });
  }

  return childrenToDelete;
}

const removeUndefinedProperties = (value: any) => {
  if (!value || typeof value !== 'object') {
    return value;
  }

  Object.keys(value).forEach((key) => {
    if (value[key] === undefined) {
      delete value[key];
    }
  });

  return value;
};

/**
 * 在基础层级排序的结果上追加父子关系约束。
 * 父图元依赖所有子图元先输出，因此采用稳定拓扑排序；候选节点始终
 * 按基础排序位置选取，尽量保持没有父子关系的图元原有顺序。
 */
const sortPensByHierarchy = (pens: any[]) => {
  const sortedPens = pens
    .map((pen: any, originalIndex: number) => ({ pen, originalIndex }))
    .sort((item1, item2) => {
      const zIndexDiff = (item1.pen.zIndex ?? (item1.pen.externElement?5:3)) - (item2.pen.zIndex ?? (item2.pen.externElement?5:3));
      if (zIndexDiff !== 0) {
        return zIndexDiff;
      }

      const canvasLayerDiff =
        (item1.pen.canvasLayer ?? 3) - (item2.pen.canvasLayer ?? 3);
      if (canvasLayerDiff !== 0) {
        return canvasLayerDiff;
      }

      // 显式使用原始下标兜底，确保相同层级的图元始终保持原有顺序。
      return item1.originalIndex - item2.originalIndex;
    });

  type SortedPen = (typeof sortedPens)[number] & { baseIndex: number };
  const items = sortedPens.map((item, baseIndex) => ({ ...item, baseIndex }));
  const itemById = new Map<any, SortedPen>();

  // 仅使用第一个同 ID 图元建立关系，避免异常重复 ID 导致排序结果不确定。
  items.forEach((item) => {
    if (
      item.pen.id !== undefined &&
      item.pen.id !== null &&
      !itemById.has(item.pen.id)
    ) {
      itemById.set(item.pen.id, item);
    }
  });

  // pendingChildren 表示仍未输出的直接子图元数量，数量归零后父图元才可输出。
  const pendingChildren = new Map<SortedPen, number>();
  const parentByChild = new Map<SortedPen, SortedPen>();
  items.forEach((item) => pendingChildren.set(item, 0));
  items.forEach((item) => {
    const parentId = item.pen.parentId;
    if (parentId === undefined || parentId === null || parentId === '') {
      return;
    }

    const parent = itemById.get(parentId);
    if (!parent) {
      // 父图元不存在时无法建立约束，保留基础排序结果。
      return;
    }

    parentByChild.set(item, parent);
    pendingChildren.set(parent, (pendingChildren.get(parent) ?? 0) + 1);
  });

  // 小顶堆按基础排序位置取出候选节点，避免父图元提前于任意后代输出。
  const available: SortedPen[] = [];
  const pushAvailable = (item: SortedPen) => {
    available.push(item);
    let index = available.length - 1;
    while (index > 0) {
      const parentIndex = Math.floor((index - 1) / 2);
      if (available[parentIndex].baseIndex <= available[index].baseIndex) {
        break;
      }
      [available[parentIndex], available[index]] = [available[index], available[parentIndex]];
      index = parentIndex;
    }
  };
  const popAvailable = () => {
    const first = available[0];
    const last = available.pop();
    if (last && available.length > 0) {
      available[0] = last;
      let index = 0;
      while (true) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (
          left < available.length &&
          available[left].baseIndex < available[smallest].baseIndex
        ) {
          smallest = left;
        }
        if (
          right < available.length &&
          available[right].baseIndex < available[smallest].baseIndex
        ) {
          smallest = right;
        }
        if (smallest === index) {
          break;
        }
        [available[index], available[smallest]] = [available[smallest], available[index]];
        index = smallest;
      }
    }
    return first;
  };

  items.forEach((item) => {
    if (pendingChildren.get(item) === 0) {
      pushAvailable(item);
    }
  });

  const orderedPens: SortedPen[] = [];
  const emitted = new Set<SortedPen>();
  while (available.length > 0) {
    const item = popAvailable();
    if (!item) {
      break;
    }
    emitted.add(item);
    orderedPens.push(item);

    const parent = parentByChild.get(item);
    if (parent) {
      const remaining = (pendingChildren.get(parent) ?? 0) - 1;
      pendingChildren.set(parent, remaining);
      if (remaining === 0) {
        pushAvailable(parent);
      }
    }
  }

  if (orderedPens.length !== items.length) {
    // 环形父子关系无法同时满足约束，按基础顺序追加未处理节点，保证不丢数据。
    items.forEach((item) => {
      if (!emitted.has(item)) {
        orderedPens.push(item);
      }
    });
  }

  return orderedPens;
};

/** 图元转换失败时只保留的基础字段，保证位置、父子和连线关系不丢。 */
const basicProps = [
  'id', 'parentId', 'children', 'tags', 'name', 'type', 'lineName', 'description', 'x', 'y', 'width', 'height',
  'rotate', 'visible', 'text', 'color', 'background', 'lineWidth', 'image', 'pathId',
];

const convertBasicPen = (pen: any) => {
  const basic: any = {};
  basicProps.forEach((key) => {
    if (pen[key] !== undefined) {
      basic[key] = pen[key];
    }
  });
  ['anchors', 'connectedLines'].forEach((key) => {
    if (Array.isArray(pen[key])) {
      basic[key] = pen[key].filter(Boolean);
    }
  });
  const newPen: any = {};
  applyPenRules(newPen, basic, () => {});
  return removeUndefinedProperties(Object.assign(newPen, basic));
};

export function convertPens(pens: any[], onUnconverted?: ReportUnconverted) {
  const sortedPens = sortPensByHierarchy(pens);

  // 用于收集所有需要删除的子图元 ID
  const allChildrenToDelete = new Set<string>();

  // 用于按 ID 查找子图元；转换不会改动其中的行、列和 children
  const penMap = new Map<string, any>(pens.map((pen) => [pen.id, pen]));

  const newPens: any[] = [];
  sortedPens.forEach(({ pen }, index) => {
    // 保留原方法对入参数组的原地排序行为，兼容忽略返回值的调用场景。
    pens[index] = pen;
    // 转换过程会逐个删除旧字段，浅拷贝一份用于失败时恢复基础信息
    const source = { ...pen };
    const report: ReportField = (field, reason) =>
      onUnconverted?.({ penId: source.id, penName: source.name, field, reason });
    try {
      newPens.push(convertPen(pen, report, allChildrenToDelete, penMap));
    } catch (error) {
      // 单个图元出错不影响整张图纸
      report('pen', `转换失败，仅保留基础信息：${error instanceof Error ? error.message : error}`);
      newPens.push(convertBasicPen(source));
    }
  });

  // 从 newPens 中过滤掉需要删除的子图元
  const result = newPens.filter((pen) => !allChildrenToDelete.has(pen.id));
  linkNextAnimations(result, onUnconverted);
  return result;
}

const convertPen = (
  pen: any,
  report: ReportField,
  allChildrenToDelete: Set<string>,
  penMap: Map<string, any>,
) => {
  const newPen: any = {};
  // 1.0 没有 customType 按钮标识：mouseDownValid 表示普通按钮，switch 表示状态按钮。
  const isButton = pen.mouseDownValid === true || pen.switch === true;
  const oldBkType = pen.bkType;
  convertAnimations(newPen, pen, report);
  convertEvents(newPen, pen, report);
  convertTriggers(newPen, pen, report);
  convertGradientColors(newPen, pen, report);
  applyPenRules(newPen, pen, report);
  convertButton(newPen, pen, isButton, oldBkType); // 按钮转换
  const childrenToDelete = convertTablePlus(pen, penMap, report);
  // 收集需要删除的子图元 ID
  childrenToDelete.forEach((id) => allChildrenToDelete.add(id));
  Object.assign(newPen, pen);
  removeUndefinedProperties(newPen);
  if (newPen.type === 'text') {
    delete newPen.background;
  }
  delProps.forEach((prop) => {
    delete newPen[prop];
  });
  checkTransitional(newPen);

  return newPen;
};
