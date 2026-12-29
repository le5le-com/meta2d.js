import { Datasource, Meta2dData, PenActionType, s8, Pen } from '@meta2d/core';
import { convertIot, convertPlatformBinds, convertSqls, PlatformConfig } from './platform';
import { ReportField, ReportUnconverted } from './report';
import { upgradeScript } from './script';

export function buildMeta2dData(
  data: any,
  pens: Pen[],
  onUnconverted?: ReportUnconverted,
  platform?: PlatformConfig,
): Meta2dData {
  const report: ReportField = (field, reason) => onUnconverted?.({ field, reason });
  const datasources = convertDatasources(data, pens, report, platform);
  linkSendData(pens, datasources, onUnconverted);
  return {
    id: data.id,
    // 标记为已升级，避免再次打开时重复转换
    version: '2.0.0',
    name: data.name,
    pens,
    x: 0,
    y: 0,
    width: data.width,
    height: data.height,
    scale: 1,
    background: data.background,
    backgroundImage: data.bkImage,
    color: data.color,
    textColor: data.textColor,
    penBackground: data.penBackground,
    smoothNum: data.smoothNum,
    minScale: data.minScale,
    maxScale: data.maxScale,
    disableTranslate: data.disableTranslate,
    disableScale: data.disableScale,
    initJs: upgradeScript(data.initJs),
    layoutBoxs: data.fits,
    template: data.template,
    theme: data.theme,
    datasources,
    mock: data.enableMock,
    messageNormalizer: data.socketCbJs,
    paths: data.paths,
    iconfonts: data.iconUrls,
    vectors: data.vectors,
    dynamicComponents: convertDynamicComponents(data.dynamicComponents),
  };
}

/** 忽略地址末尾的斜杠，与 1.0 按连接地址匹配的结果一致。 */
const normalizeUrl = (url: any) => String(url ?? '').replace(/\/+$/, '');

/**
 * 1.0 发送 MQTT、WebSocket 数据时按地址查找已有连接，2.0 按数据源 id 查找。
 * 因此为动作补上图纸中同类型、同地址数据源的 id；动作自己的主题等配置保持不变。
 */
export function linkSendData(pens: Pen[], datasources: Datasource[], onUnconverted?: ReportUnconverted) {
  pens.forEach((pen) => {
    const events = [...(pen.events ?? []), ...(pen.triggers ?? []).flatMap((trigger) => trigger.events ?? [])];
    events.flatMap((event) => event.actions ?? []).forEach((action) => {
      const target = action.type === PenActionType.SendData ? action.payload?.datasource : undefined;
      if (target?.type === 'IOT') {
        // 组件没有数据源，不写 id，发送时使用图纸中的物联网平台
        target.id = datasources.find((item) => item.type === 'IOT')?.id;
        return;
      }
      if (!target || !['MQTT', 'WebSocket'].includes(target.type)) {
        return;
      }
      const url = normalizeUrl(target.connectConfig?.url);
      const matched = datasources.find(
        (item) => item.type === target.type && item.enable !== false && normalizeUrl(item.connectConfig?.url) === url,
      );
      if (matched) {
        target.id = matched.id;
        return;
      }
      // 1.0 会临时建立连接，2.0 只能使用图纸中已有的数据源
      onUnconverted?.({
        penId: pen.id,
        penName: pen.type,
        field: 'events.SendData',
        reason: `没有找到相同地址的 ${target.type} 数据源，无法发送，需在图纸中添加数据源后重新选择`,
      });
    });
  });
}

/** 定义格式与 2.0 相同，仅迁移代码中的旧接口。 */
function convertDynamicComponents(components: any) {
  if (!components) {
    return undefined;
  }
  return Object.fromEntries(
    Object.entries<any>(components).map(([name, def]) => [
      name,
      { ...def, code: upgradeScript(def.code) },
    ]),
  );
}

/** 间隔为 0 表示只请求一次，未设置时默认 1 秒。 */
const convertInterval = (interval: any) => (interval === 0 ? undefined : interval || 1000);

/** 1.0 发送前会序列化请求体，2.0 直接传给 fetch，因此转换时处理；GET 不能带请求体。 */
const convertBody = (method: string | undefined, body: any) => {
  if (!method || method.toUpperCase() === 'GET' || body === undefined || body === null) {
    return undefined;
  }
  return typeof body === 'string' ? body : JSON.stringify(body);
};

/** 未自定义客户端标识时由 MQTT 库随机生成，避免多个页面互相挤下线。 */
const convertMqttOptions = (options: any) => {
  if (!options) {
    return options;
  }
  const result = { ...options };
  if (!result.customClientId) {
    delete result.clientId;
  }
  if (!result.username) {
    delete result.username;
  }
  if (!result.password) {
    delete result.password;
  }
  return result;
};

export function convertDatasources(
  data: any,
  pens: Pen[],
  report: ReportField,
  platform?: PlatformConfig,
): Datasource[] {
  const datasources: Datasource[] = [];

  if (data.mqtt) {
    datasources.push({
      id: s8(),
      name: 'mqtt',
      type: 'MQTT',
      connectConfig: {
        topics: data.mqttTopics,
        options: convertMqttOptions(data.mqttOptions),
        url: data.mqtt,
      },
      dataPoints: [],
    });
  }

  if (data.websocket) {
    datasources.push({
      id: s8(),
      name: 'websocket',
      type: 'WebSocket',
      connectConfig: {
        url: data.websocket,
        protocols: data.websocketProtocols,
      },
      dataPoints: [],
    });
  }

  if (data.https) {
    data.https.forEach((item: any, index: number) => {
      datasources.push({
        id: s8(),
        name: `https${index + 1}`,
        type: 'HTTP',
        connectConfig: {
          url: item.http,
          headers: item.httpHeaders,
          method: item.method,
          // 早期 https 只有 POST 才发送请求体
          body: item.method === 'POST' ? convertBody(item.method, item.body) : undefined,
          interval: convertInterval(item.httpTimeInterval),
        },
        dataPoints: [],
      });
    });
  } else if (data.http) {
    // 更早期的单个 HTTP 地址，仅在没有 https 时生效；始终轮询，间隔为 0 也按 1 秒
    datasources.push({
      id: s8(),
      name: 'http',
      type: 'HTTP',
      connectConfig: {
        url: data.http,
        headers: data.httpHeaders,
        interval: data.httpTimeInterval || 1000,
      },
      dataPoints: [],
    });
  }

  if (data.networks) {
    data.networks.forEach((item: any) => {
      if (item.preJs) {
        report('networks.preJs', `数据源 ${item.name || item.url} 的请求前处理脚本在 2.0 中没有对应功能`);
      }
      if (item.protocol === 'http') {
        datasources.push({
          id: s8(),
          name: item.name,
          type: 'HTTP',
          connectConfig: {
            url: item.url,
            headers: item.headers,
            method: item.method,
            body: convertBody(item.method, item.body),
            interval: item.once ? undefined : convertInterval(item.interval),
          },
          enable: item.enable,
          dataPoints: convertDataPoints(item.children),
        });
      } else if (item.protocol === 'mqtt') {
        datasources.push({
          id: s8(),
          name: item.name,
          type: 'MQTT',
          connectConfig: {
            topics: item.topics,
            options: convertMqttOptions(item.options),
            url: item.url,
          },
          enable: item.enable,
          dataPoints: convertDataPoints(item.children),
        });
      } else if (item.protocol === 'websocket') {
        datasources.push({
          id: s8(),
          name: item.name,
          type: 'WebSocket',
          connectConfig: {
            url: item.url,
            protocols: item.protocols,
          },
          enable: item.enable,
          dataPoints: convertDataPoints(item.children),
        });
      } else if (item.protocol === 'SSE') {
        datasources.push({
          id: s8(),
          name: item.name,
          type: 'SSE',
          connectConfig: {
            url: item.url,
            withCredentials: item.withCredentials,
          },
          enable: item.enable,
          dataPoints: convertDataPoints(item.children),
        });
      } else {
        report('networks', `数据源 ${item.name || item.url || ''} 的协议 ${item.protocol} 在 2.0 中不支持，相关绑定需重新配置`);
      }
    });
  }

  // 2.0 会丢弃没有数据点的数据源发来的 { 数据点: 值 } 消息，用图元已绑定的数据点补齐
  const boundPoints = new Map<string, any>();
  pens.forEach((pen) => {
    pen.properties?.forEach(({ bind }: any) => {
      // IoT、SQL 的数据点只属于各自的数据源
      if (bind?.id && !['iot', 'sql'].includes(bind.class) && !boundPoints.has(bind.id)) {
        boundPoints.set(bind.id, { key: bind.id, name: bind.label });
      }
    });
  });
  datasources.forEach((datasource) => {
    if (!datasource.dataPoints?.length) {
      datasource.dataPoints = [...boundPoints.values()].map((point) => ({ ...point }));
    }
  });

  datasources.push(...convertSqls(data.sqls, pens, report, platform?.sql));
  const iot = convertIot(data.iot, pens, report, platform?.iot);
  if (iot) {
    datasources.push(iot);
  }
  convertPlatformBinds(pens, iot);

  return datasources;
}

function convertDataPoints(children: any[]) {
  return (
    children?.map((child: any) => {
      return {
        key: child.value || child.id,
        name: child.label,
        type: child.type,
        mock: child.mock,
      };
    }) || []
  );
}
