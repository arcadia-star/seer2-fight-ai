/**
 * battle-view.js —— 编辑器内嵌「对战演练」页签
 * 永久挂载于 .main 下，切页时仅切换 display，不卸载 iframe，保证对局与编队零丢失。
 */

let persistentWrap = null;
let persistentIframe = null;
let activeViewEl = null;

function ensureContainer(viewEl, ctx) {
  if (persistentWrap) return persistentWrap;

  const wrap = document.createElement('div');
  wrap.className = 'battle-embed-wrap';
  wrap.style.cssText = 'display:none;flex-direction:column;flex:1;min-height:0;width:100%;';

  const bar = document.createElement('div');
  bar.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:6px 14px;border-bottom:1px solid var(--border);background:var(--surface-2, var(--surface));font-size:12px;flex-shrink:0;';

  const left = document.createElement('div');
  left.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;';
  const title = document.createElement('strong');
  title.textContent = '对战演练（与编辑器实时同步）';
  const hint = document.createElement('span');
  hint.className = 'faint';
  hint.textContent = '在编辑器修改 DSL 或静态配置后会自动推送至此，重开游戏即生效。';
  left.append(title, hint);

  const right = document.createElement('div');
  right.style.cssText = 'display:flex;align-items:center;gap:8px;';

  const syncBtn = document.createElement('button');
  syncBtn.type = 'button';
  syncBtn.className = 'btn btn-ghost';
  syncBtn.style.cssText = 'padding:3px 9px;font-size:12px;';
  syncBtn.textContent = '立即推送配置';
  syncBtn.addEventListener('click', () => {
    ctx.publishLiveConfig?.({ force: true, targetWindow: persistentIframe?.contentWindow });
  });

  const popout = document.createElement('a');
  popout.href = '/battle/';
  popout.target = '_blank';
  popout.rel = 'noopener';
  popout.className = 'btn btn-ghost';
  popout.style.cssText = 'padding:3px 9px;font-size:12px;text-decoration:none;';
  popout.textContent = '新标签页打开（分屏）↗';

  right.append(syncBtn, popout);
  bar.append(left, right);

  const iframe = document.createElement('iframe');
  iframe.src = '/battle/?embedded=1';
  iframe.title = '赛尔号 DSL 对战演练';
  iframe.style.cssText = 'flex:1;width:100%;height:100%;border:0;background:#0b1120;';
  iframe.addEventListener('load', () => {
    ctx.publishLiveConfig?.({ force: true, targetWindow: iframe.contentWindow });
  });

  wrap.append(bar, iframe);
  viewEl.parentNode?.insertBefore(wrap, viewEl.nextSibling);
  persistentWrap = wrap;
  persistentIframe = iframe;
  return wrap;
}

export function getBattleIframeWindow() {
  return persistentIframe?.contentWindow || null;
}

export function mount(viewEl, ctx) {
  activeViewEl = viewEl;
  const wrap = ensureContainer(viewEl, ctx);
  viewEl.style.display = 'none';
  wrap.style.display = 'flex';
  ctx.publishLiveConfig?.({ force: false, targetWindow: persistentIframe?.contentWindow });
}

export function unmount() {
  if (persistentWrap) persistentWrap.style.display = 'none';
  if (activeViewEl) activeViewEl.style.display = '';
}
