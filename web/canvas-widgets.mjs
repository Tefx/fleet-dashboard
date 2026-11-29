// The v1 sprite endpoint ships palette-key strings, not literal monochrome bits.
export function bakeSprites({ width, height, palette, sprites }) {
  const cache = new Map();
  for (const [archetype, poses] of Object.entries(sprites)) {
    cache.set(archetype, new Map(Object.entries(poses).map(([pose, frames]) => [pose, frames.map((grid) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return canvas;
      grid.forEach((row, y) => Array.from(row).forEach((key, x) => {
        if (palette[key]) {
          ctx.fillStyle = palette[key];
          ctx.fillRect(x, y, 1, 1);
        }
      }));
      return canvas;
    })])));
  }
  return cache;
}

export function spritePose(panel, isUrgentState) {
  if (panel.stale) return 'sleep';
  const state = panel.display_state ?? panel.effective_state;
  if (isUrgentState(state)) return 'blocked';
  // The terminal HUD uses the radio-wave pose for both kinds of wait.
  if (state === 'sub_wait' || state === 'rem_wait') return 'sub_wait';
  return state === 'done' || state === 'idle' ? state : 'working';
}

export function paintSprite(canvas, cache, panel, frame, personaArchetype, isUrgentState) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!cache || !panel) return;
  const archetype = cache.get(personaArchetype(panel.meta?.persona));
  const frames = archetype?.get(spritePose(panel, isUrgentState)) ?? archetype?.get('working');
  if (!frames?.length) return;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(frames[frame % frames.length], 0, 0, canvas.width, canvas.height);
}

export function paintHistory(canvas, series, options = {}) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.scale(canvas.width / width, canvas.height / height);
  // Resolve inherited theme ink on every paint; canvas pixels do not follow CSS changes.
  const style = getComputedStyle(canvas);
  const inline = options.inline ?? (canvas.clientHeight <= 44);
  const left = inline ? 0 : 44;
  const right = width - (inline ? 0.5 : 5);
  const top = inline ? 0.5 : Math.min(11, height / 3);
  const bottom = height - top;
  if (!inline) {
    ctx.font = '16px system-ui';
    ctx.textBaseline = 'middle';
  }
  ctx.lineWidth = 1;
  ctx.strokeStyle = style.getPropertyValue('--chart-grid').trim();
  ctx.fillStyle = style.color;
  const grid = inline ? [100, 0] : [100, 50, 0];
  for (const percent of grid) {
    const y = bottom - (bottom - top) * percent / 100;
    if (!inline) ctx.fillText(`${percent}%`, 0, y);
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
  }
  const points = series.slice(-60);
  const traceWidth = inline ? 1 : 2;
  const dataLeft = inline ? 0.5 : left;
  for (const [field, color] of [['cpu_pct', '--cpu'], ['mem_pct', '--ram']]) {
    ctx.strokeStyle = ctx.fillStyle = style.getPropertyValue(color).trim();
    ctx.lineWidth = traceWidth;
    ctx.beginPath();
    let previous = false;
    points.forEach((sample, i) => {
      const value = sample?.[field];
      if (!Number.isFinite(value)) { previous = false; return; }
      const x = right - (points.length - 1 - i) * (right - dataLeft) / 59;
      const y = bottom - (bottom - top) * value / 100;
      if (previous) ctx.lineTo(x, y);
      else {
        ctx.moveTo(x, y);
        ctx.fillRect(x - traceWidth / 2, y - traceWidth / 2, traceWidth, traceWidth);
      }
      previous = true;
    });
    ctx.stroke();
  }
}
