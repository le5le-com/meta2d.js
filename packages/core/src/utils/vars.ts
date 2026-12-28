import { getter } from './object';

export function getURLParams(value?: string) {
  let url = value || window.location.search.split('?')[1];
  const urlSearchParams = new URLSearchParams(url);
  const params = Object.fromEntries(urlSearchParams.entries());
  return params;
}

export function getCookies() {
  const cookies = document.cookie.split(';');
  const vars = {};
  for (const cookie of cookies) {
    const [k, v] = cookie.split('=');
    if (k && v !== undefined) {
      const key = k.trim();
      const value = decodeURIComponent(v.trim());
      vars[key] = value;
    }
  }

  return vars;
}

export function getCookie(name?: string) {
  let arr: RegExpMatchArray | null;
  const reg = new RegExp('(^| )' + name + '=([^;]*)(;|$)');
  if ((arr = document.cookie.match(reg))) {
    return decodeURIComponent(arr[2]);
  } else {
    return '';
  }
}

export function getLocalVars() {
  return Object.assign(getCookies(), localStorage, sessionStorage, getURLParams());
}

export function replaceStringTemplateVars(str: string, vars: Record<string, any>, sql?: boolean) {
  return str.replace(/\${(.*?)}/g, (match, key) => {
    const val = getter(vars, key);
    if (sql) {
      if (val == undefined) {
        return 'NULL';
      } else if (typeof val === 'number' || typeof val === 'boolean') {
        return val.toString();
      } else if (val instanceof Date) {
        return `'${val.toISOString()}'`;
      } else {
        // 其它类型转成加引号的字符串。replace(/'/g, "''")防止字符串中包含单引号引起的注入攻击
        return `'${val.toString().replace(/'/g, "''")}'`;
      }
    }

    return val?.toString() || '';
  });
}

/** 是否包含模板表达式（${} 或 {{ }}） */
export function hasTemplate(str: unknown): str is string {
  return typeof str === 'string' && (str.includes('${') || str.includes('{{'));
}

/** 取值路径转成 getter 能识别的点路径：list[0].v → list.0.v */
export function normalizePath(path: string): string {
  return path.trim().replace(/\[\s*['"]?([^'"\]]+?)['"]?\s*\]/g, '.$1').replace(/^\./, '');
}

/**
 * 解析模板表达式，兼容 ${path} 和 {{ path }}。
 * - resolve 按路径取值，查找顺序由调用方决定；
 * - 整个字符串只有一个表达式时返回原始类型，和 replaceJsonTemplateVars 一致；
 * - 和其他文字混写时拼成字符串，取不到的部分为空字符串。
 */
export function renderTemplate(str: string, resolve: (path: string) => unknown): unknown {
  const reg = /\$\{\s*(.*?)\s*\}|\{\{\s*(.*?)\s*\}\}/g;
  const matches = [...str.matchAll(reg)];
  if (matches.length === 1 && matches[0][0] === str.trim()) {
    return resolve(normalizePath(matches[0][1] ?? matches[0][2]));
  }
  return str.replace(reg, (_m, p1?: string, p2?: string) => {
    const val = resolve(normalizePath(p1 ?? p2));
    return val == undefined ? '' : String(val);
  });
}

export function replaceJsonTemplateVars(json: any, vars: Record<string, any>, sql?: boolean) {
  for (const key in json) {
    if (json[key] === `\${${key}}`) {
      json[key] = getter(vars, key);
    } else if (typeof json[key] === 'string') {
      json[key] = replaceStringTemplateVars(json[key], vars, sql);
    } else if (typeof json[key] === 'object') {
      replaceJsonTemplateVars(json[key], vars);
    }
  }
  return json;
}
