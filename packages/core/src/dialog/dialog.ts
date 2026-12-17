import { Meta2d } from "../core";
import type { Pen } from '../pen';
import { getMeta2dData } from "../utils";
import { Meta2dStore } from '../store';
import { t } from '../locale';

interface DialogStyle{
  x?: number | string;
  y?: number | string;
  width?: number | string;
  height?: number | string;
  background?:string;
  maskBackground?:string;
  hideClose?:boolean;
  closeTop?:number;
  closeRight?:number;
  relative?:boolean; // 是否相对于图元
  pen?:Pen; // dialog 所属的图元
  modal?:boolean; // 是否模态，默认 true；非模态时无遮罩，不阻挡底层交互
  draggable?:boolean; // 是否允许通过标题栏拖拽，默认 false
}

export class Dialog {
  box: HTMLElement;
  iframe: HTMLIFrameElement;
  dialog: HTMLElement;
  close: HTMLElement;
  title: HTMLElement;
  body: HTMLElement;
  x: number;
  y: number;
  url: string;
  meta2dDiv: HTMLElement;
  dialogMeta2d: Meta2d;
  store: Meta2dStore;
  data:any;
  header: HTMLElement;
  dragBar: HTMLElement; // 无标题时的透明拖动条
  draggable = false;
  static zIndex = 9999; // 多弹窗共享的层级计数，用于置顶
  constructor(public parentElement: HTMLElement, store: Meta2dStore) {
    this.store = store;
    this.box = document.createElement('div');
    this.dialog = document.createElement('div');
    const header = document.createElement('div');
    this.header = header;
    this.title = document.createElement('div');
    this.close = document.createElement('span');
    this.close.innerHTML = `
      <svg fill="none" viewBox="0 0 16 16" width="1em" height="1em">
      <path
        fill="currentColor"
        d="M8 8.92L11.08 12l.92-.92L8.92 8 12 4.92 11.08 4 8 7.08 4.92 4 4 4.92 7.08 8 4 11.08l.92.92L8 8.92z"
        fill-opacity="0.9"
      ></path>
    </svg>`;
    this.body = document.createElement('div');
    this.iframe = document.createElement('iframe');
    this.iframe.setAttribute('frameborder', '0');
    this.meta2dDiv = document.createElement('div');
    this.dragBar = document.createElement('div');

    this.dragBar.className = 'meta2d-dialog-drag';
    this.box.className = 'meta2d-dialog_mask';
    this.dialog.className = 'meta2d-dialog';
    this.body.className = 'meta2d-dialog_body';
    header.className = 'meta2d-dialog_header';
    this.title.className = 'meta2d-dialog-content';
    this.close.className = 'meta2d-dialog-close';
    this.meta2dDiv.className = 'meta2d-dialog-meta2d';

    header.appendChild(this.title);
    header.appendChild(this.close);
    this.body.appendChild(this.iframe);
    this.body.appendChild(this.meta2dDiv);
    this.dialog.appendChild(header);
    this.dialog.appendChild(this.dragBar);
    this.dialog.appendChild(this.body);
    this.box.appendChild(this.dialog);
    parentElement.appendChild(this.box);

    this.box.oncontextmenu = (e) => { e.preventDefault() };

    this.dialog.onclick = (e) => {
      e.stopPropagation();
    };
    this.box.onclick = () => {
      this.hide();
    };
    this.close.onclick = () => {
      this.hide();
    };
    header.onpointerdown = this.onDragStart;
    this.dragBar.onpointerdown = this.onDragStart;
    // 点击弹窗任意位置置顶（iframe 内部点击无法冒泡到此处）
    this.dialog.addEventListener('pointerdown', this.bringToFront);

    let sheet: any;
    for (let i = 0; i < document.styleSheets.length; i++) {
      if (document.styleSheets[i].title === 'le5le.com/dialog') {
        sheet = document.styleSheets[i];
      }
    }

    if (!sheet) {
      let style = document.createElement('style');
      style.type = 'text/css';
      style.title = 'le5le.com/dialog';
      document.head.appendChild(style);

      style = document.createElement('style');
      style.type = 'text/css';
      document.head.appendChild(style);
      sheet = style.sheet;
      sheet.insertRule(
        `.meta2d-dialog_mask {
        display: none;
        position: absolute;
        top: 0%;
        left: 0%;
        width: 100%;
        height: 100%;
        background-color: #0000006f;
        z-index: 9999;`
      );
      sheet.insertRule(
        `.meta2d-dialog_mask .meta2d-dialog {
            position: absolute;
            top: 15vh;
            left: 10%;
            width: 80%;
            height:420px;
            padding: 16px 20px;
            border-radius: 9px;
            z-index: 19999;
            overflow: auto;
        }`
      );
      sheet.insertRule(
        `.meta2d-dialog_header {
            display: flex;
            position: relative;
            z-index: 999;
        }`
      );
      sheet.insertRule(
        `.meta2d-dialog-content {
            width: calc(100% - 20px);
            font-weight: 600;
            font-size: 14px;
            color: #bdc7db;
            padding-bottom:8px;
        }`
      );
      sheet.insertRule(
        `.meta2d-dialog-close {
            width: 20px;
            height: 20px;
            line-height: 20px;
            text-align: center;
            color: #617b91;
            position: absolute;
            right:20px;
            top:2px;
            display:none;
        }`
      );
      sheet.insertRule(
        `.meta2d-dialog-close svg{
            width: 18px;
            height: 18px;
        }`
      );
      sheet.insertRule(
        `.meta2d-dialog-close :hover{
            cursor: pointer;
        }`
      );
      sheet.insertRule(
        `.meta2d-dialog-drag{
          display: none;
          position: absolute;
          top: 0;
          left: 0;
          width: 100%;
          height: 16px;
          cursor: move;
          z-index: 998;
        }`
      );
      sheet.insertRule(
        `.meta2d-dialog-drag:hover{
          background: rgba(255, 255, 255, 0.1);
        }`
      );
      sheet.insertRule(
        `.meta2d-dialog_body{
          width: 100%;
          height: 100%;
        } `
      );
      sheet.insertRule(
        `.meta2d-dialog_body iframe{
            width: 100%;
            height: 100%;
        }`
      );
      sheet.insertRule(
        `.meta2d-dialog_body .meta2d-dialog-meta2d{
          width: 100%;
          height: 100%;
          display: none;
      }`
      );
    }
  }

  async show(title?: string, url?: string, rect?:DialogStyle,data?:any) {
    if(!url){
      return;
    }
    this.data = data;

    title && (this.title.innerText = title ? t(title) : title);
    if(!title){
      this.dialog.style.padding = '0px';
      this.title.style.display = 'none';
      this.body.style.height = '100%';
      this.body.style.overflow= 'hidden';
      this.close.style.top = (rect?.closeTop || 18)+'px';
      this.close.style.right = (rect?.closeRight || 20)+'px';
      this.body.style.background = 'transparent'
    }else{
      this.dialog.style.padding = '16px 20px';
      this.title.style.display = 'block';
      this.body.style.height = 'calc(100% - 30px)';
      this.close.style.top = (rect?.closeTop || 2)+'px';
      this.close.style.right = (rect?.closeRight || 2)+'px';
      this.dialog.style.background = rect?.background || this.store.data.background || '#1e2430';
    }
    this.box.style.display = 'block';
    if(rect) {
      const { x, y, width, height } = this.detailRect(rect);
      this.dialog.style.width = width;
      this.dialog.style.height = height;
      this.dialog.style.top = y;
      this.dialog.style.left = x;
      this.dialog.style.transform = `translate(${x === '50%' ? '-50%' : 0}, ${y === '50%' ? '-50%' : 0})`;
      this.box.style.background = rect.maskBackground || '#0000006f';
    }
    // 非模态：遮罩透明且不响应事件，仅弹窗本身可交互
    const modal = rect?.modal !== false;
    this.box.style.pointerEvents = modal ? 'auto' : 'none';
    this.dialog.style.pointerEvents = 'auto';
    if (!modal) {
      this.box.style.background = 'transparent';
    }
    this.draggable = !!rect?.draggable;
    this.header.style.cursor = this.draggable ? 'move' : '';
    // 无标题时标题栏不可见，用顶部透明拖动条代替
    this.dragBar.style.display = this.draggable && !title ? 'block' : 'none';
    this.bringToFront();
    // if(isIframe && data && isSameOrigin(url)){
    //   let timeout = 0;
    //   const interval = setInterval(() => {
    //     if((this.iframe.contentWindow as any).meta2d){
    //       clearInterval(interval);
    //       setTimeout(()=>{
    //       this.iframe.contentWindow.postMessage(
    //         JSON.stringify({
    //           name:'dialog',
    //           data
    //         }),
    //       '*');
    //       },100);
    //     }
    //     timeout++;
    //     if(timeout > 50){
    //       clearInterval(interval);
    //     }
    //   },300);
    // }

    const isIframe = this.isUrl(url);
    let urlChange = false;
    if(isIframe){
      this.meta2dDiv.style.display = 'none';
      this.iframe.style.display = 'block';
    }else{
      this.iframe.style.display = 'none';
      this.meta2dDiv.style.display = 'block';
    }
    if(isIframe && url !== this.url){
      this.iframe.setAttribute('src', url);
      this.url = url;
      urlChange = true;
    }

    const showDialog = () => {
      this.close.style.display = rect?.hideClose ? 'none' : 'block';
      this.box.style.opacity = '1';
    };
    this.iframe.onload = () => {
      if (isIframe) {
        showDialog();
      }
    };
    if (!isIframe || !urlChange) {
      showDialog();
    }
    if(!isIframe){
      // 记录画面 id，用于多弹窗时按 URL 复用
      this.url = url;
      this.meta2dDiv.style.display = 'block';
      if(!this.dialogMeta2d){
        globalThis.mainMeta2d = globalThis.meta2d;
        this.dialogMeta2d =  new Meta2d(this.meta2dDiv);
        globalThis.meta2d = globalThis.mainMeta2d;
      }
      const meta2dData = await getMeta2dData(this.store, url);
      if(meta2dData){
        this.box.style.display = 'block';
        this.dialogMeta2d.clear(true);
        this.dialogMeta2d.open(meta2dData,false);
        this.dialogMeta2d.lock(1);
        this.dialogMeta2d.resize();
        this.dialogMeta2d.fitView(true, 0);
        this.dialogMeta2d.render(true);
      }
    }
  }
  detailRect(rect?:DialogStyle):{x:string,y:string,width:string,height:string}{
    const x = this.formatRectValue(rect?.x);
    const y = this.formatRectValue(rect?.y);
    const width = this.formatRectValue(rect?.width);
    const height = this.formatRectValue(rect?.height);
    const worldRect = rect?.relative ? rect.pen?.calculative?.worldRect : undefined;

    if (worldRect) {
      const centerX = worldRect.center?.x ?? worldRect.x + worldRect.width / 2;
      const centerY = worldRect.center?.y ?? worldRect.y + worldRect.height / 2;

      return {
        x: `calc(${centerX + this.store.data.x}px + ${x || '0px'})`,
        y: `calc(${centerY + this.store.data.y}px + ${y || '0px'})`,
        width: width || '80%',
        height: height || '420px'
      }
    }

    return {
      x: x || '50%',
      y: y || '50%',
      width: width || '80%',
      height: height || '420px'
    }
  }

  get visible(): boolean {
    return this.box.style.display === 'block';
  }

  // 置顶：所有弹窗共享递增的 zIndex
  bringToFront = () => {
    this.box.style.zIndex = String(++Dialog.zIndex);
  };

  // 标题栏拖拽：将弹窗位置统一换算为相对遮罩层的 px 坐标后移动
  private onDragStart = (e: PointerEvent) => {
    if (!this.draggable || e.button !== 0 || this.close.contains(e.target as Node)) {
      return;
    }
    e.preventDefault();
    const boxRect = this.box.getBoundingClientRect();
    const dialogRect = this.dialog.getBoundingClientRect();
    // 去掉 translate(-50%) 等偏移，避免拖动起始时跳动
    this.dialog.style.transform = 'none';
    this.dialog.style.left = dialogRect.left - boxRect.left + 'px';
    this.dialog.style.top = dialogRect.top - boxRect.top + 'px';
    const startX = e.clientX - dialogRect.left;
    const startY = e.clientY - dialogRect.top;
    // 拖动期间屏蔽 iframe 事件，防止鼠标移入 iframe 后丢失 move/up
    this.iframe.style.pointerEvents = 'none';

    const onMove = (ev: PointerEvent) => {
      this.dialog.style.left = ev.clientX - boxRect.left - startX + 'px';
      this.dialog.style.top = ev.clientY - boxRect.top - startY + 'px';
    };
    const onUp = () => {
      this.iframe.style.pointerEvents = '';
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('pointerup', onUp);
    };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
  };

  private formatRectValue(value: number | string): string | undefined {
    if (value === undefined || value === null || value === '') {
      return undefined;
    }
    if (typeof value === 'number') {
      return value + 'px';
    }
    const cssValue = value.trim();
    if (!isNaN(Number(cssValue))) {
      return Number(cssValue) + 'px';
    }
    if (/^-?\d+(\.\d+)?(px|vh|vw|%)$/.test(cssValue) || /^(calc|min|max|clamp)\(.+\)$/.test(cssValue)) {
      return cssValue;
    }
    const numberValue = parseFloat(cssValue);
    return isNaN(numberValue) ? undefined : numberValue + 'px';
  }
  hide() {
    this.dialogMeta2d?.clear(false);
    this.box.style.display = 'none';
    this.box.style.opacity = '0';
    this.iframe.onload = null;
    this.iframe.setAttribute('src', 'about:blank');
    this.url = 'about:blank';
  }

  isUrl(url: string) {
    if(url.startsWith('http') ||url.includes('?')||url.includes('/')){
      return true;
    }else{
      return false;
    }
  }

  destroy() {
    this.dialog.onclick = undefined;
    this.box.onclick = undefined;
    this.close.onclick = undefined;
    this.dialog.removeEventListener('pointerdown', this.bringToFront);
    this.dialogMeta2d?.destroy(true);
  }
}

function isSameOrigin(url) {
  if (url.startsWith('/')) {
    return true;
  }
  try {
    const _url = new URL(url);
    return (
      location.protocol === _url.protocol &&
      location.hostname === _url.hostname &&
      location.port === _url.port
    );
  } catch (e) {
    return false;
  }
}
