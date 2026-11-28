// The v1 sprite endpoint ships palette-key strings, not literal monochrome bits.
export function bakeSprites({ width, height, palette, sprites }) {
  const cache = new Map();
  for (const [archetype, poses] of Object.entries(sprites)) {
    cache.set(archetype, new Map(Object.entries(poses).map(([pose, frames]) => [pose, frames.map((grid) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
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
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!cache || !panel) return;
  const archetype = cache.get(personaArchetype(panel.meta?.persona));
  const frames = archetype?.get(spritePose(panel, isUrgentState)) ?? archetype?.get('working');
  if (!frames?.length) return;
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(frames[frame % frames.length], 0, 0, canvas.width, canvas.height);
}

export function paintHistory(canvas, series) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.scale(canvas.width / width, canvas.height / height);
  const style = getComputedStyle(canvas);
  const left = 44;
  const right = width - 5;
  const top = 11;
  const bottom = height - 11;
  ctx.font = '16px system-ui';
  ctx.textBaseline = 'middle';
  ctx.strokeStyle = style.getPropertyValue('--chart-grid').trim();
  ctx.fillStyle = style.color;
  for (const [label, y] of [['100%', top], ['0%', bottom]]) {
    ctx.fillText(label, 0, y);
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
  }
  for (const [field, color] of [['cpu_pct', '--cpu'], ['mem_pct', '--ram']]) {
    ctx.strokeStyle = ctx.fillStyle = style.getPropertyValue(color).trim();
    ctx.lineWidth = 2;
    ctx.beginPath();
    let previous = false;
    series.slice(-60).forEach((sample, i, points) => {
      const value = sample?.[field];
      if (!Number.isFinite(value)) { previous = false; return; }
      const x = right - (points.length - 1 - i) * (right - left) / 59;
      const y = bottom - (bottom - top) * value / 100;
      if (previous) ctx.lineTo(x, y);
      else {
        ctx.moveTo(x, y);
        ctx.fillRect(x - 1, y - 1, 2, 2);
      }
      previous = true;
    });
    ctx.stroke();
  }
}
