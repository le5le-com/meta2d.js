import { DataPoint, Datasource, IotDevice, Pen, s8 } from '@meta2d/core';
import { ReportField } from './report';

/** 平台接口的鉴权请求头，token 由宿主页面在请求时提供。 */
const platformHeaders = () => ({ Authorization: 'Bearer ${token}', 'Content-Type': 'application/json' });

/** 历史聚合查询的参数。 */
const computeProps = ['compute_name', 'aggregate', 'start', 'end', 'groupBy', 'recent', 'limit', 'times'];

const getBinds = (pens: Pen[]): any[] =>
  pens.flatMap((pen) => (pen.properties ?? []).map((item) => item.bind)).filter((bind) => bind?.id);

/** 1.0 SQL 数据源。接口地址在 1.0 中写死在代码里，2.0 需保存在数据源中，与 2.0 编辑器的默认值一致。 */
export function convertSqls(sqls: any[], pens: Pen[], report: ReportField): Datasource[] {
  const binds = getBinds(pens);
  return (sqls ?? []).flatMap((item: any) => {
    const method = item.method || 'get';
    if (!['get', 'list'].includes(method)) {
      report('sqls', `SQL 数据源 ${item.bindId} 的查询方式 ${method} 在 2.0 中不支持`);
      return [];
    }

    // 图元按 bindId、bindId#字段、bindId#行#字段 绑定，编号必须保持不变
    const points = new Map<string, DataPoint>([[item.bindId, { key: item.bindId, name: item.bindId }]]);
    const visit = (children: any) => {
      if (Array.isArray(children)) {
        children.forEach((child) => {
          child.value && points.set(child.value, { key: child.value, name: child.label });
          visit(child.children);
        });
      }
    };
    visit(item.children);
    binds
      .filter((bind) => bind.id.startsWith(`${item.bindId}#`) && !points.has(bind.id))
      .forEach((bind) => points.set(bind.id, { key: bind.id, name: bind.label }));

    // 语句已自带分页时 1.0 不再追加，2.0 用 -1 表示不处理分页
    const paging = String(item.dbType).toLowerCase() === 'oracle' ? /\bOFFSET\b/i : /\bLIMIT\b/i;
    return [
      {
        id: s8(),
        name: item.bindId,
        type: 'SQL',
        connectConfig: {
          url: `/api/iot/data/sql/${method}`,
          method,
          headers: platformHeaders(),
          db: item.dbId || item.dbid,
          sql: item.sql,
          dataPoint: item.bindId,
          params: {
            dbType: item.dbType,
            current: item.current || 1,
            pageSize: paging.test(item.sql) ? -1 : item.pageSize || 20,
          },
          interval: item.interval || undefined,
        },
        enable: item.enable,
        dataPoints: [...points.values()],
      },
    ];
  });
}

/**
 * 解析 IoT 绑定所属的设备和属性。
 * 绑定 ID 通常为“设备ID#属性”，部分平台只有属性名，此时从已勾选的数据点中查找设备。
 */
const parseIotBind = (bind: any, points: DataPoint[]) => {
  if (bind.deviceId && bind.key) {
    return { deviceId: bind.deviceId, key: bind.key };
  }
  const point = points.find((item) => item.key === bind.id);
  if (point) {
    return { deviceId: point.deviceId, key: point.propertyKey };
  }
  const index = bind.id.indexOf('#');
  if (index < 0) {
    return undefined;
  }
  let key = bind.id.slice(index + 1);
  const suffix = `_${bind.compute_name}`;
  if (bind.compute_name && key.endsWith(suffix)) {
    key = key.slice(0, -suffix.length);
  }
  return { deviceId: bind.id.slice(0, index), key };
};

/** 1.0 物联网平台配置。没有设备也没有绑定时返回 undefined。 */
export function convertIot(iot: any, pens: Pen[], report: ReportField): Datasource | undefined {
  const points: DataPoint[] = [];
  const devices = new Map<string, IotDevice>();
  const addPoint = (point: DataPoint, token?: string) => {
    const { deviceId, propertyKey } = point;
    if (!devices.has(deviceId)) {
      devices.set(deviceId, { deviceId, token, properties: [] });
    }
    const device = devices.get(deviceId);
    device.token ||= token;
    if (!device.properties.includes(propertyKey)) {
      device.properties.push(propertyKey);
      points.push(point);
    }
  };

  // 已勾选的设备和属性；children 为 true 表示尚未加载，没有属性信息
  (Array.isArray(iot?.tree) ? iot.tree : []).forEach((device: any) => {
    const deviceId = device.deviceId || device.id || device.value;
    (Array.isArray(device.children) ? device.children : []).forEach((child: any) => {
      if (!deviceId || !child.value) {
        return;
      }
      const prefix = `${deviceId}#`;
      addPoint(
        {
          key: child.value,
          name: child.label,
          type: child.type,
          deviceId,
          propertyKey: child.value.startsWith(prefix) ? child.value.slice(prefix.length) : child.value,
          deviceName: device.name || device.label,
        },
        device.token || child.token,
      );
    });
  });

  // 1.0 打开图纸时按图元绑定重新计算订阅设备，因此勾选信息不完整时用绑定补齐
  getBinds(pens).forEach((bind) => {
    if (bind.class !== 'iot') {
      return;
    }
    const parsed = parseIotBind(bind, points);
    if (!parsed) {
      report('iot', `物联网绑定 ${bind.id} 找不到所属设备，需重新绑定`);
      return;
    }
    const { deviceId, key } = parsed;
    // 绑定名称为“设备名#属性名”
    const [deviceName, name] = String(bind.label ?? '').split('#');
    addPoint(
      { key: `${deviceId}#${key}`, name: name || deviceName || key, deviceId, propertyKey: key, deviceName: name ? deviceName : undefined },
      bind.token,
    );
  });

  if (!points.length) {
    return undefined;
  }

  const headers = platformHeaders();
  return {
    id: s8(),
    name: '物联网平台',
    type: 'IOT',
    enable: iot?.enable,
    connectConfig: { url: '', topics: '', options: {} },
    subscribeConfig: {
      url: '/api/iot/subscribe/properties',
      method: 'POST',
      headers,
      // 非 https 页面没有 crypto.randomUUID
      body: JSON.stringify({
        devices: [...devices.values()],
        room: iot?.room || globalThis.crypto?.randomUUID?.() || s8() + s8(),
      }),
      mqttConfig: { url: '/api/iot/app/mqtt', method: 'GET', headers: { ...headers } },
      mqttTopic: 'le5le-iot/properties/{token}',
      roomTopic: 'le5le-iot/{room}/properties/get',
      aggregateTopic: 'le5le-iot/{room}/property/aggregate',
      heartbeat: { topic: 'le5le-iot/subscribe/ping', interval: 300000 },
    },
    unsubscribeConfig: { url: '/api/iot/unsubscribe/properties', method: 'POST', headers: { ...headers } },
    dataPoints: points,
  };
}

/** 将图元的 IoT、SQL 绑定转为 2.0 格式，并关联数据源。组件没有数据源，iot 不传。 */
export function convertPlatformBinds(pens: Pen[], iot?: Datasource) {
  pens.forEach((pen) => {
    pen.properties?.forEach((item: any) => {
      const { bind } = item;
      if (!bind?.id || !['iot', 'sql'].includes(bind.class)) {
        return;
      }
      const result: any = { id: bind.id, label: bind.label, class: bind.class };
      const parsed = bind.class === 'iot' ? parseIotBind(bind, iot?.dataPoints ?? []) : undefined;
      if (parsed) {
        const point = iot?.dataPoints.find((el) => el.deviceId === parsed.deviceId && el.propertyKey === parsed.key);
        Object.assign(result, parsed, { sourceId: point?.key ?? `${parsed.deviceId}#${parsed.key}` });
        if (iot) {
          result.datasourceId = iot.id;
        }
        if (bind.compute_name) {
          computeProps.forEach((key) => bind[key] !== undefined && (result[key] = bind[key]));
        }
      }
      item.bind = result;
    });
  });
}
