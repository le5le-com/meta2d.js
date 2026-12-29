import { Align, ColorType, TextAlign, TextVertical, TextWrap } from '@meta2d/core';
import { convertIconGradient, parseGradient } from './gradient';
import { ReportField } from './report';

/** 只改名、值不变的属性。 */
const renames: Record<string, string> = {
  globalAlpha: 'opacity',
  title: 'tooltip',
  hoverTextColor: 'textHoverColor',
  activeTextColor: 'textActiveColor',
  textHasShadow: 'textShadow',
  textAutoAdjust: 'textAutoSize',
  gradientSmooth: 'lineSmooth',
};

/** 改名的同时取值也变了的枚举属性。 */
const enums: Record<string, { key: string; values: Record<string, any> }> = {
  hiddenText: { key: 'textVisible', values: { true: false, false: true } },
  textAlign: {
    key: 'textAlign',
    values: { left: TextAlign.Left, center: TextAlign.Center, right: TextAlign.Right },
  },
  textBaseline: {
    key: 'textVertical',
    values: { top: TextVertical.Top, middle: TextVertical.Middle, bottom: TextVertical.Bottom },
  },
  iconAlign: {
    key: 'iconAlign',
    values: {
      center: Align.Center,
      top: Align.Top,
      bottom: Align.Bottom,
      left: Align.Left,
      right: Align.Right,
      'left-top': Align.TopLeft,
      'right-top': Align.TopRight,
      'left-bottom': Align.BottomLeft,
      'right-bottom': Align.BottomRight,
    },
  },
  whiteSpace: {
    key: 'textWrap',
    values: { 'pre-line': TextWrap.Line, nowrap: TextWrap.Nowrap, normal: TextWrap.Normal, 'break-all': TextWrap.Normal },
  },
};

/** 需要结合取值转换的属性，仅有属性名时（绑定、条件）无法自动转换。 */
const valueProps = [
  ...Object.keys(enums),
  'gradientColors',
  'gradientRadius',
  'lineGradientColors',
  'textGradientColors',
  'progressGradientColors',
  'progressColor',
  'strokeType',
  'textType',
  'iconType',
  'iconGradientColors',
  'iconGradientRadius',
];

/** 转换单独出现的属性名（绑定、条件、引用）。pen 为属性所属图元，未知时不传。 */
export const renameKey = (key: string, report: ReportField, pen?: any): string => {
  if (typeof key !== 'string') {
    return key;
  }
  if (Object.hasOwn(renames, key)) {
    return renames[key];
  }
  // 进度类图元的 min / max 在 2.0 中改名，其他图元保持不变
  if (pen?.progress !== undefined && (key === 'min' || key === 'max')) {
    return key === 'min' ? 'progressMin' : 'progressMax';
  }
  if (valueProps.includes(key)) {
    report(key, `绑定、条件或引用使用了旧属性 ${key}，2.0 的取值方式不同，需手动修改`);
  }
  return key;
};

const isReference = (value: any) => !!value && typeof value === 'object' && !!value.id && typeof value.key === 'string';
const isTemplate = (value: any) => typeof value === 'string' && (value.includes('${') || value.includes('{{'));

/** 转换一组属性及其值（SetProps 的值、动画帧）。pen 为属性所属图元，未知时不传。 */
export const convertProps = (props: any, report: ReportField, pen?: any): any => {
  const result: any = {};
  for (const key of Object.keys(props)) {
    const value = props[key];
    if (isReference(value)) {
      result[renameKey(key, report, pen)] = { ...value, key: renameKey(value.key, report) };
    } else if (isTemplate(value)) {
      result[renameKey(key, report, pen)] = value;
    } else if (Object.hasOwn(enums, key)) {
      const { key: newKey, values } = enums[key];
      result[newKey] = Object.hasOwn(values, String(value)) ? values[String(value)] : value;
    } else if (key === 'progressColor') {
      // 同时有渐变时以渐变为准
      if (!props.progressGradientColors) {
        result.progressColors = [{ type: ColorType.Color, color: value }];
      }
    } else if (!valueProps.includes(key)) {
      result[renameKey(key, report, pen)] = value;
    }
  }

  const setGradient = (oldKey: string, newKey: string, radial: boolean) => {
    if (!props[oldKey] || isTemplate(props[oldKey]) || isReference(props[oldKey])) {
      return;
    }
    const gradient = parseGradient(props[oldKey], radial);
    if (!gradient) {
      report(oldKey, '渐变无法解析，已忽略');
      return;
    }
    if (radial && props.gradientRadius !== undefined && newKey === 'gradient') {
      gradient.r1 = props.gradientRadius;
    }
    result[newKey] = newKey === 'progressColors' ? [{ type: ColorType.LinearGradient, gradient }] : gradient;
  };

  setGradient('gradientColors', 'gradient', props.bkType === 2);
  setGradient('progressGradientColors', 'progressColors', false);
  if (props.gradientRadius !== undefined && !result.gradient) {
    report('gradientRadius', '单独设置渐变半径无法转换，已忽略');
  }

  if (props.iconType === 0) {
    result.iconGradient = null;
  } else if (props.iconType !== undefined || props.iconGradientColors) {
    const gradient = convertIconGradient(props.iconGradientColors, props.iconType === 2, props.iconGradientRadius);
    if (gradient) {
      result.iconGradient = gradient;
    } else {
      report('iconGradientColors', '图标渐变缺失或无法解析，已忽略');
    }
  }

  // 2.0 没有线条、文字的渐变开关：0 表示清除渐变，其他值必须带有渐变内容
  for (const [typeKey, oldKey, newKey] of [
    ['strokeType', 'lineGradientColors', 'lineGradient'],
    ['textType', 'textGradientColors', 'textGradient'],
  ]) {
    const type = props[typeKey];
    if (type === 0) {
      result[newKey] = null;
      continue;
    }
    setGradient(oldKey, newKey, typeKey === 'textType' && type === 2);
    if (type !== undefined && !result[newKey]) {
      report(typeKey, '开启渐变时没有渐变内容，无法转换，已忽略');
    }
  }
  return result;
};
