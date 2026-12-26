// A historical TV screen can be opened directly without mounting the live wall.
export function mountTvTrends(root, ui, query, initial, mountTrends) {
  const wallUrl = new URL(location.href);
  for (const field of ['view', 'history', 'domain', 'host', 'metric', 'start_ms', 'end_ms', 'cursor_ms']) {
    wallUrl.searchParams.delete(field);
  }
  const back = () => location.replace(wallUrl.href);
  const home = ui.b('wt-back wflex', back, ui.ico('ChevronLeft'), 'Wallboard');
  const heading = ui.el('h1', '', 'Trends');
  const navigationHelp = '↑ ↓  Move     ← →  Change     CH ±  Scroll     Back  Return';
  const help = ui.sp('wt-help', navigationHelp);
  const scroller = ui.div('wt-scroll');
  const body = ui.div('host-history wt-content');
  scroller.append(body);
  const shell = ui.div('wall wt-history', ui.div('wt-sheet', ui.el('header', 'wt-head', heading, home), scroller, help));
  root.textContent = '';
  root.append(shell);
  const dispose = mountTrends(body, ui, query, initial);
  const html = document.documentElement;
  const mountId = initial.get('embed') === 'tizen' && window.parent !== window && initial.get('mount');
  const post = (type, fields = {}) => {
    if (mountId) window.parent.postMessage({ type, mountId, ...fields }, '*');
  };
  let shellTheme = initial.get('theme');
  shell.classList.toggle('dark', html.classList.contains('dark'));
  try {
    shell.dataset.light = initial.get('light') || localStorage.getItem(mountId ? 'fleet.tv.tizen.light' : 'fleet.tv.light') || 'original';
  } catch { /* Display preferences are optional. */ }

  // The widget can keep DOM focus while forwarding a remote key to its iframe.
  let lastControl = home;
  const remember = event => {
    lastControl = event.target;
    if (lastControl.type === 'range') help.textContent = '← →  Inspect time     OK  Zoom     ↑ ↓  Move     Back  Return';
    else if (lastControl.id === 'history-host') help.textContent = '← →  Select host     OK  Inspect timeline     ↑ ↓  Move';
    else help.textContent = navigationHelp;
  };
  shell.addEventListener('focusin', remember);
  const focused = () => shell.contains(document.activeElement) ? document.activeElement : lastControl;
  function move(direction) {
    const controls = Array.from(shell.querySelectorAll('button, select, input, a[href], summary'))
      .filter(item => !item.disabled && item.getClientRects().length > 0);
    const index = controls.indexOf(focused());
    const item = controls[Math.max(0, Math.min(controls.length - 1, index + direction))];
    if (item) {
      item.focus({ preventScroll: true });
      item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }
  function changeSelect(select, direction) {
    const count = select.options.length;
    if (count <= 1) return;
    select.selectedIndex = (select.selectedIndex + direction + count) % count;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }
  function command(key, forwarded = false) {
    if (document.hidden) return false;
    const field = focused();
    if (key === 'Back') {
      const zoomOut = body.querySelector('[data-history-zoom-out]');
      if (zoomOut && !zoomOut.disabled && zoomOut.getClientRects().length) zoomOut.click();
      else back();
    }
    // Physical keydowns reach the timeline directly. The Tizen shell forwards
    // keys from its own focus, so send those to the same timeline handler.
    else if (field?.matches('[data-history-cursor]') && ['ArrowLeft', 'ArrowRight', 'Enter'].includes(key)) {
      if (!forwarded) return false;
      field.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    }
    else if (field?.type === 'range' && ['ArrowLeft', 'ArrowRight', 'Enter'].includes(key)) {
      if (key === 'Enter') field.closest('section')?.querySelector('[data-history-zoom]')?.click();
      else {
        if (key === 'ArrowLeft') field.stepDown();
        else field.stepUp();
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    else if (key === 'Setup' && mountId) post('fleet:open-hub-setup');
    else if (key === 'ChannelDown' || key === 'ChannelUp') {
      scroller.scrollTop += scroller.clientHeight * .8 * (key === 'ChannelDown' ? 1 : -1);
    } else if (key === 'ArrowDown' || key === 'ArrowUp') move(key === 'ArrowDown' ? 1 : -1);
    else if (key === 'ArrowRight' || key === 'ArrowLeft') {
      const direction = key === 'ArrowRight' ? 1 : -1;
      if (field?.tagName === 'SELECT') changeSelect(field, direction);
      else if (field?.type === 'datetime-local' && Number.isFinite(field.valueAsNumber)) {
        field.valueAsNumber += direction * 60000;
        field.dispatchEvent(new Event('input', { bubbles: true }));
      } else move(direction);
    } else if (key === 'Enter' && shell.contains(field)) {
      const timeline = body.querySelector('[data-history-cursor]');
      if (timeline && (field.id === 'history-host' || field.closest('.invest-row'))) {
        if (field.closest('.invest-row')) field.click();
        timeline.focus();
      } else if (field.tagName === 'SELECT') changeSelect(field, 1);
      else if (field.type === 'datetime-local' && typeof field.showPicker === 'function') {
        try { field.showPicker(); } catch { field.click(); }
      } else field.click();
    } else return false;
    return true;
  }
  function keydown(event) {
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.keyCode === 10182) return;
    const key = ({ 10009: 'Back', 10135: 'Setup', 427: 'ChannelUp', 428: 'ChannelDown' })[event.keyCode] ||
      ({ Escape: 'Back', Backspace: 'Back', PageUp: 'ChannelUp', PageDown: 'ChannelDown', F2: 'Setup' })[event.key] || event.key;
    if (event.repeat && (key === 'Enter' || key === 'Back')) return event.preventDefault();
    if (command(key)) event.preventDefault();
  }
  function receive(event) {
    const data = event.data;
    if (!mountId || event.source !== window.parent || data?.mountId !== mountId) return;
    if (data.type === 'fleet:tizen-key' && typeof data.key === 'string') command(data.key, true);
    if (data.type === 'fleet:set-theme' && ['light', 'dark'].includes(data.theme) && data.theme !== shellTheme) {
      shellTheme = data.theme;
      const dark = shellTheme === 'dark';
      shell.classList.toggle('dark', dark);
      html.classList.toggle('dark', dark);
      html.classList.toggle('theme-dark', dark);
      // Keep this embedded wallboard's theme when returning to the live view.
      wallUrl.searchParams.set('theme', shellTheme);
    }
  }
  document.addEventListener('keydown', keydown);
  if (mountId) window.addEventListener('message', receive);
  home.focus({ preventScroll: true });
  post('fleet:ready');
  // A fixed history window can release the Smart screen-awake hold.
  post('fleet:power-state', { dim: true });
  return () => {
    document.removeEventListener('keydown', keydown);
    shell.removeEventListener('focusin', remember);
    window.removeEventListener('message', receive);
    dispose?.();
    shell.remove();
  };
}
