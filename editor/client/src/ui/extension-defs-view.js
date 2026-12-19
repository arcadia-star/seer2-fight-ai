import * as defsView from './defs-view.js';
import * as effectsView from './effects-view.js';

export function mount(container, ctx) {
  const tab = ctx.store.ui.extensionTab;
  if (tab === 'functions') defsView.mount(container, ctx, 'extendedFunctions');
  else effectsView.mount(container, ctx);
}

export function unmount() {
  defsView.unmount?.();
  effectsView.unmount?.();
}

export default { mount, unmount };
