/**
 * Persistent Ruffle + FightPlayer.swf bridge.
 * Keeps the Flash player mounted across UI re-renders, queues frames sequentially,
 * and forwards FightUI user interactions (`operate` events) back to app.js.
 */
export class FightUiBridge {
  constructor({ mountEl, overlayEl, onOperate, onError, onQueueChange }) {
    this.mountEl = mountEl;
    this.overlayEl = overlayEl;
    this.onOperate = onOperate;
    this.onError = onError;
    this.onQueueChange = onQueueChange;

    this.playerEl = null;
    this.ready = false;
    this.playing = false;
    this.queue = [];
    this.version = 1;
    this.activeVersion = null;
    this.uiStyle = 0;
    this.globalVolume = 0;
    this.mapVolume = 0;
    this.inputAllowed = true;
    this.pendingShowPetPanel = false;
    this.pendingClearLogs = false;
    this.callbackName = null;
  }

  ensureMounted() {
    if (this.playerEl) return;
    if (!window.RufflePlayer || typeof window.RufflePlayer.newest !== 'function') {
      this._setOverlay('Ruffle 加载失败，请检查 /fight-ui/ruffle/ruffle.js');
      return;
    }
    this._setOverlay('正在加载 FightPlayer.swf…');
    const ruffle = window.RufflePlayer.newest();
    const el = ruffle.createPlayer();
    const cbName = `fight_ui_cb_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
    this.callbackName = cbName;

    window[cbName] = (event) => {
      this._handleFlashEvent(event);
    };

    el.style.width = '100%';
    el.style.height = '100%';
    el.config = {
      autoplay: 'on',
      unmuteOverlay: 'hidden',
      splashScreen: false,
      contextMenu: 'rightClickOnly',
      backgroundColor: '#070b14',
      wmode: 'direct',
      allowScriptAccess: true,
    };

    this.mountEl.innerHTML = '';
    this.mountEl.appendChild(el);
    this.mountEl.addEventListener('wheel', (e) => {
      e.preventDefault();
    }, { passive: false });
    this.playerEl = el;

    const swfUrl = new URL('/fight-ui/FightPlayer.swf', window.location.href);
    swfUrl.searchParams.set('silence', 'true');
    swfUrl.searchParams.set('cb', cbName);

    void el.load(swfUrl.href).catch((err) => {
      const msg = `FightPlayer.swf 加载失败：${err?.message || err}`;
      this._setOverlay(msg);
      this.onError?.(msg);
    });
  }

  _setOverlay(text) {
    if (!this.overlayEl) return;
    if (!text) {
      this.overlayEl.hidden = true;
    } else {
      this.overlayEl.hidden = false;
      this.overlayEl.textContent = text;
    }
  }

  _callFlash(name, ...args) {
    if (!this.playerEl || !this.ready) return;
    const fn = this.playerEl[name];
    if (typeof fn !== 'function') {
      console.warn(`FightPlayer method not ready: ${name}`);
      return;
    }
    return fn.apply(this.playerEl, args);
  }

  _handleFlashEvent(event) {
    if (!event) return;
    if (event.type === 'init') {
      this.ready = true;
      this._setOverlay('');
      this._callFlash('updateUiStyle', this.uiStyle);
      this._callFlash('updateGlobalSound', this.globalVolume);
      this._callFlash('updateMapSound', this.mapVolume);
      this._pump();
      return;
    }
    if (event.type === 'playEnd') {
      if (event.version === this.activeVersion) {
        this.playing = false;
        this.activeVersion = null;
        this._pump();
      }
      return;
    }
    if (event.type === 'operate') {
      this.onOperate?.(event.data || {});
      return;
    }
    if (event.type === 'error') {
      console.warn('FightPlayer error:', event.data);
      this.onError?.(String(event.data || '未知错误'));
    }
  }

  setUiStyle(style) {
    this.uiStyle = Number(style) || 0;
    if (this.ready) {
      this._callFlash('updateUiStyle', this.uiStyle);
    }
  }

  setInputAllowed(allowed, { showPetPanel = false } = {}) {
    this.inputAllowed = Boolean(allowed);
    this.pendingShowPetPanel = Boolean(showPetPanel);
    if (this.ready && !this.playing && this.queue.length === 0) {
      this._applyIdleControls();
    }
  }

  _applyIdleControls() {
    this._callFlash('setInputEnabled', this.inputAllowed);
    if (this.pendingShowPetPanel) {
      this.pendingShowPetPanel = false;
      this._callFlash('showPetPanel');
    }
  }

  clearLogs() {
    if (this.ready && !this.playing) {
      this.pendingClearLogs = false;
      this._callFlash('clearLogs');
    } else {
      this.pendingClearLogs = true;
    }
  }

  resetAndPlay(frames, { inputAllowed = true, showPetPanel = false, clearLogs = false } = {}) {
    this.ensureMounted();
    this.queue = Array.isArray(frames) ? [...frames] : [];
    this.playing = false;
    this.activeVersion = null;
    this.inputAllowed = Boolean(inputAllowed);
    this.pendingShowPetPanel = Boolean(showPetPanel);
    if (clearLogs) {
      this.pendingClearLogs = true;
    }
    this.onQueueChange?.({ playing: this.queue.length > 0, remaining: this.queue.length });
    if (this.ready) {
      this._pump();
    }
  }

  enqueueFrames(frames, { inputAllowed = true, showPetPanel = false } = {}) {
    this.ensureMounted();
    if (Array.isArray(frames) && frames.length) {
      this.queue.push(...frames);
    }
    this.inputAllowed = Boolean(inputAllowed);
    this.pendingShowPetPanel = Boolean(showPetPanel);
    this.onQueueChange?.({ playing: this.playing || this.queue.length > 0, remaining: this.queue.length });
    if (this.ready && !this.playing) {
      this._pump();
    }
  }

  pushSnapshot(frame, { inputAllowed = true, showPetPanel = false, clearLogs = false } = {}) {
    this.resetAndPlay(frame ? [frame] : [], { inputAllowed, showPetPanel, clearLogs });
  }

  _pump() {
    if (!this.ready || this.playing) return;
    if (this.pendingClearLogs) {
      this.pendingClearLogs = false;
      this._callFlash('clearLogs');
    }
    if (this.queue.length === 0) {
      this._applyIdleControls();
      this.onQueueChange?.({ playing: false, remaining: 0 });
      return;
    }
    const nextFrame = this.queue.shift();
    const ver = this.version++;
    this.playing = true;
    this.activeVersion = ver;
    this.onQueueChange?.({ playing: true, remaining: this.queue.length });
    try {
      this._callFlash('playFrame', nextFrame, ver);
    } catch (err) {
      console.error('playFrame error:', err);
      this.playing = false;
      this.activeVersion = null;
      this._pump();
    }
  }
}
