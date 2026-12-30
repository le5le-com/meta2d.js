import { InputMode, InteractiveType, Pen, TextDecoration, TextVertical, TextWrap, TextAlign } from '@meta2d/core';
import { convertIconGradient } from './gradient';
import { convertProps, renameKey } from './props';
import { ReportField } from './report';
import { upgradeScript } from './script';

const domShapes = ['gif', 'iframe', 'video', 'echarts', 'highcharts', 'lightningCharts', 'vue'];

const del = ['scrolling', 'blur', 'blurBackground'];

const sameList = [
  'parentId',
  'id',
  'tags',
  'visible',
  'color',
  'background',
  'backgroundImage',
  'ratio',
  'scrolling',
  'scale',
  'flipX',
  'flipY',
  'fillTexts',
  'hoverColor',
  'hoverBackground',
  'activeColor',
  'activeBackground',
  'blur',
  'blurBackground',
  'lineWidth',
  'lineDash',
  'lineDashOffset',
  'lineCap',
  'lineJoin',
  'lineSmooth',
  'close',
  'length',
  'fromArrow',
  'toArrow',
  'fromArrowSize',
  'toArrowSize',
  'fromArrowColor',
  'toArrowColor',
  'autoFrom',
  'autoTo',
  'fromLineCap',
  'toLineCap',
  'borderWidth',
  'borderColor',
  // 'borderRadius',
  'shadowColor',
  'shadowBlur',
  'shadowOffsetX',
  'shadowOffsetY',
  'text',
  'fontFamily',
  'fontSize',
  'lineHeight',
  'letterSpacing',
  'fontStyle',
  'fontWeight',
  'textWidth',
  'textHeight',
  'textTop',
  'textLeft',
  'textColor',
  'textAlign',
  'textBackground',
  'textFlip',
  'textRotate',
  'ellipsis',
  'keepDecimal',
  'textDecorationDash',
  'textDecorationColor',
  'disabled',
  'disabledColor',
  'disabledBackground',
  'disabledTextColor',
  'image',
  'imageRatio',
  'imageRadius',
  'crossOrigin',
  'icon',
  'iconTop',
  'iconLeft',
  'iconWidth',
  'iconHeight',
  'iconRotate',
  'iconColor',
  'iconFamily',
  'iconWeight',
  'iconSize',
  'iconAlign',
  'pathId',
  'iframe',
  'video',
  'audio',
  'currentAnimation',
  'autoPlay',
  'playLoop',
  'progress',
  'verticalProgress',
  'reverseProgress',
  'children',
  'showChild',
  'isBottom',
  'zIndex',
  'className',
  'styles',
  'operationalRect',
];

const unProcessedList = [
  'lineIsEdge',
  'interactive',
  'backgrounds',
  'gradient',
  'lineGradient',
  'lineType',
  'lineImage',
  'pathFill',
  'attributes',
  'segment',
  'position',
];

const converTwoWay = (twoWay: number) => {
  switch (twoWay) {
    case 3:
      return 2;
    case 4:
      return 1;
    case 10:
      return 3;
    default:
      return twoWay;
  }
};

interface PenRule {
  target: string;
  source: string;
  transform?: (pen: any, report: ReportField) => any;
  convert?: (newPen: any, pen: any, report: ReportField) => void;
}

const converRules: PenRule[] = [
  {
    target: 'category',
    source: 'type',
    transform: (pen: any) => {
      if (domShapes.includes(pen.name) || pen.externElement || pen.name?.endsWith('Dom')) {
        delete pen.type;
        delete pen.externElement;
        if (pen.name === 'gif') {
          return undefined;
        }
        return 2;
      }
      return pen.type || 0;
    },
  },
  {
    target: 'name',
    source: 'description',
  },
  {
    target: 'type',
    source: 'name',
    transform: (pen: any) => {
      if (pen.name === 'combine') {
        return 'group';
      }
      if (pen.name === 'line') {
        if (pen.lineName === 'polyline') {
          return 'orthogonal';
        }
        return pen.lineName;
      }
      if (pen.name === 'table2' || pen.name === 'table') {
        pen.name = 'tablePlus';
      }
      return pen.name;
    },
  },
  {
    target: 'bkType',
    source: 'bkType',
    transform: (pen: any) => {
      if (pen.backgroundImage) {
        return 3;
      }
      return pen.bkType;
    },
  },
  {
    target: 'opacity',
    source: 'globalAlpha',
  },
  {
    // 1.0 鼠标提示文字（Markdown / HTML）保持原内容。
    target: 'tooltip',
    source: 'title',
  },
  {
    target: 'tooltipJs',
    source: 'titleFnJs',
    transform: (pen: any) => upgradeScript(pen.titleFnJs),
  },
  {
    target: 'borderRadius',
    source: 'borderRadius',
    transform: (pen: any) => {
      if (0 < pen.borderRadius && pen.borderRadius < 1) {
        return pen.borderRadius * Math.min(pen.width, pen.height);
      } else {
        return pen.borderRadius;
      }
    },
  },
  {
    target: 'anchors',
    source: 'anchors',
    transform: (pen: any) => {
      return pen.anchors.map((item: any) => {
        const rect = {
          x: pen.x,
          y: pen.y,
          width: pen.width,
          height: pen.height,
        };
        return {
          id: item.id,
          x: rect.x + item.x * rect.width,
          y: rect.y + item.y * rect.height,
          radius: item.radius,
          background: item.background,
          visible: !item.hidden,
          disabled: item.locked > 1,
          title: item.title,
          connectedPen: item.connectTo,
          connectedAnchor: item.anchorId,
          twoWay: converTwoWay(item.twoWay),
          cp2: item.prev
            ? {
                ...item.prev,
                x: rect.x + item.prev.x * rect.width,
                y: rect.y + item.prev.y * rect.height,
              }
            : undefined,
          cp1: item.next
            ? {
                ...item.next,
                x: rect.x + item.next.x * rect.width,
                y: rect.y + item.next.y * rect.height,
              }
            : undefined,
          handleType: item.prevNextType,
          length: item.lineLength,
          temp: item.isTemp,
          direction: item.direction,
          host: item.penId,
        };
      });
    },
  },
  {
    target: 'textVisible',
    source: 'hiddenText',
    transform: (pen: any) => {
      return !pen.hiddenText;
    },
  },
  { target: 'lineSmooth', source: 'lineSmooth' },
  {
    target: 'lineSmooth',
    source: 'gradientSmooth',
    convert: (newPen: any, pen: any) => {
      // gradientSmooth 有值（不为 0）时优先，否则保留 lineSmooth
      if (pen.gradientSmooth) {
        newPen.lineSmooth = pen.gradientSmooth;
      }
    },
  },
  { target: 'textShadow', source: 'textHasShadow' },
  {
    target: 'textVertical',
    source: 'textBaseline',
    transform: (pen: any) => {
      switch (pen.textBaseline) {
        case 'top':
          return TextVertical.Top;
        case 'middle':
          return TextVertical.Middle;
        case 'bottom':
          return TextVertical.Bottom;
        default:
          return TextVertical.Middle;
      }
    },
  },
  {
    target: 'textAlign',
    source: 'textAlign',
    transform: (pen: any) => {
      switch (pen.textAlign) {
        case 'left':
          return TextAlign.Left;
        case 'center':
          return TextAlign.Center;
        case 'right':
          return TextAlign.Right;
        default:
          return TextAlign.Center;
      }
    },
  },
  {
    target: 'textGradient',
    source: 'textGradientColors',
    transform: () => {},
  },
  { target: 'textHoverColor', source: 'hoverTextColor' },
  { target: 'textActiveColor', source: 'activeTextColor' },
  {
    target: 'textWrap',
    source: 'whiteSpace',
    transform: (pen: any) => {
      switch (pen.whiteSpace) {
        case 'pre-line':
          return TextWrap.Line;
        case 'nowrap':
          return TextWrap.Nowrap;
        default:
          return TextWrap.Normal;
      }
    },
  },
  {
    target: 'textDecoration',
    source: 'textDecoration',
    transform: (pen: any) => {
      if (pen.textDecoration) {
        return TextDecoration.Underline;
      }
    },
  },
  {
    target: 'textDecoration',
    source: 'textStrickout',
    convert: (newPen: any, pen: any) => {
      if (pen.textStrickout) {
        newPen.textDecorationDash = pen.textStrickoutDash;
        newPen.textDecorationColor = pen.textStrickoutColor;
        newPen.textDecoration = TextDecoration.LineThrough;
        delete pen.textStrickoutColor;
        delete pen.textStrickoutDash;
      }
    },
  },
  { target: 'textAutoSize', source: 'textAutoAdjust' },
  {
    // 1.0 小于 1 表示图元宽度的比例，且不小于字号；2.0 单位为像素
    target: 'textWidth',
    source: 'textWidth',
    transform: (pen: any) =>
      pen.textWidth > 0 && pen.textWidth < 1
        ? Math.max(pen.textWidth * pen.width, pen.fontSize || 12)
        : pen.textWidth,
  },
  {
    target: 'textHeight',
    source: 'textHeight',
    transform: (pen: any) =>
      pen.textHeight > 0 && pen.textHeight < 1 ? pen.textHeight * pen.height : pen.textHeight,
  },
  {
    target: 'iconAlign',
    source: 'iconAlign',
    transform: (pen: any, report) => convertProps({ iconAlign: pen.iconAlign }, report).iconAlign,
  },
  {
    // iconType 为 1、2 时才启用渐变，否则使用 iconColor
    target: 'iconGradient',
    source: 'iconType',
    transform: (pen: any, report) => {
      if (pen.iconType !== 1 && pen.iconType !== 2) {
        return undefined;
      }
      const gradient = convertIconGradient(pen.iconGradientColors, pen.iconType === 2, pen.iconGradientRadius);
      if (!gradient) {
        report('iconGradientColors', '图标渐变缺失或无法解析，已改为纯色');
      }
      return gradient;
    },
  },
  {
    target: 'input',
    source: 'input',
    transform: (pen: any) => {
      if (pen.input) {
        // inputType 保留，2.0 的输入框组件仍使用该字段
        if (pen.inputType === 'number') {
          return InputMode.Number;
        } else {
          return InputMode.Text;
        }
      }
    },
  },
  {
    target: 'form',
    source: 'formId',
    convert: (newPen: any, pen: any) => {
      if (pen.formId) {
        const mapping = {
          formId: 'id',
          formName: 'name',
          formType: 'type',
          formData: 'data',
          formKey: 'key',
          formValue: 'value',
        };
        newPen.form = {};
        Object.entries(mapping).forEach(([oldKey, newKey]) => {
          if (oldKey in pen) {
            newPen.form[newKey] = pen[oldKey];
            delete pen[oldKey];
          }
        });
      }
    },
  },
  {
    // 早期绑定：dataIds 为单个对象或数组，每个变量生成一条绑定
    target: 'properties',
    source: 'form',
    convert: (newPen: any, pen: any, report) => {
      if (!Array.isArray(pen.form)) {
        return;
      }
      newPen.properties = pen.form.flatMap((item: any) => {
        const binds = [item.dataIds ?? []].flat().filter((bind: any) => bind?.dataId);
        if (binds.length > 1) {
          report('form', `属性 ${item.key} 绑定了多个变量，1.0 依赖 onBinds 合并，2.0 会依次覆盖`);
        }
        const property = { label: item.name, key: renameKey(item.key, report, pen), type: item.type };
        return binds.length
          ? binds.map((bind: any) => ({ ...property, bind: { id: bind.dataId, label: bind.name } }))
          : [property];
      });
    },
  },
  {
    // 与 form 绑定按属性合并，同一属性以 realTimes 为准，没有绑定时用 form 补充
    target: 'properties',
    source: 'realTimes',
    convert: (newPen: any, pen: any, report) => {
      const formProps: any[] = newPen.properties ?? [];
      const realTimes = (pen.realTimes ?? []).map((item: any) => {
        const key = renameKey(item.key, report, pen);
        const bind = item.bind?.id ? item.bind : formProps.find((prop) => prop.key === key)?.bind ?? item.bind;
        return { ...item, key, ...(bind && { bind }) };
      });
      const keys = new Set(realTimes.map((item: any) => item.key));
      newPen.properties = [...realTimes, ...formProps.filter((prop) => !keys.has(prop.key))];
    },
  },
  {
    target: 'connectedLines',
    source: 'connectedLines',
    convert: (newPen: any, pen: any) => {
      newPen.connectedLines = pen.connectedLines.map((item: any) => {
        return {
          penId: item.lineId,
          penAnchor: item.lineAnchor,
          anchor: item.anchor,
        };
      });
    },
  },
  {
    target: 'progressMin',
    source: 'min',
    convert: (newPen: any, pen: any) => {
      if (pen.progress !== undefined) {
        newPen.progressMin = pen.min;
      } else {
        newPen.min = pen.min;
      }
    },
  },
  {
    target: 'progressMax',
    source: 'max',
    convert: (newPen: any, pen: any) => {
      if (pen.progress !== undefined) {
        newPen.progressMax = pen.max;
      } else {
        newPen.max = pen.max;
      }
    },
  },
  {
    target: 'zIndex',
    source: 'zIndex',
    convert: (newPen: Pen, pen: any) => {
      newPen.zIndex = pen.zIndex;
      if (pen.zIndex < 4) {
        newPen.isBottom = true;
      } else {
        newPen.isBottom = undefined;
      }
      delete pen.zIndex;
    },
  },
  {
    target: 'shadowBlur',
    source: 'shadowBlur',
    transform: (pen: any) => {
      // shadowBlur 值过大会造成性能问题，超过 15 时重置为 0
      if (pen.shadowBlur > 15) {
        return 0;
      }
      return pen.shadowBlur;
    },
  },
  {
    // 1.0 的 locked: 10（LockState.Disable）不响应任何鼠标事件；2.0 的 locked 只在编辑模式生效，需补充忽略事件标志
    target: 'interactive',
    source: 'locked',
    convert: (newPen: any, pen: any) => {
      newPen.locked = pen.locked;
      if (pen.locked === 10) {
        newPen.interactive |= InteractiveType.IgnoreEvent;
      }
    },
  },
  {
    target: 'interactive',
    source: 'ignoreEvent',
    convert: (newPen: any, pen: any) => {
      if (pen.ignoreEvent === true) {
        newPen.interactive |= InteractiveType.IgnoreEvent;
      }
    },
  },
];

export function applyPenRules(newPen: any, pen: any, report: ReportField) {
  for (const rule of converRules) {
    if (rule.source in pen || ['type'].includes(rule.source)) {
      if (rule.transform) {
        newPen[rule.target] = rule.transform(pen, report);
      } else if (rule.convert) {
        rule.convert(newPen, pen, report);
      } else {
        newPen[rule.target] = pen[rule.source];
      }
      delete pen[rule.source];
    }
  }
  delete pen.iconGradientColors;
  delete pen.iconGradientRadius;
}
