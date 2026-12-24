// The v1 sprite endpoint ships palette-key strings, not literal monochrome bits.
export function bakeSprites({ width, height, palette, sprites, human, companions }) {
  const bake = (frames, w, h) => frames.map((grid) => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return canvas;
    ctx.imageSmoothingEnabled = false;
    grid.forEach((row, y) => Array.from(row).forEach((key, x) => {
      if (palette[key]) {
        ctx.fillStyle = palette[key];
        ctx.fillRect(x, y, 1, 1);
      }
    }));
    return canvas;
  });
  const cache = new Map(Object.entries(sprites).map(([archetype, poses]) => [archetype,
    new Map(Object.entries(poses).map(([pose, frames]) => [pose, bake(frames, width, height)]))]));
  if (human) cache.human = bake(human, width, height);
  if (companions) {
    cache.companions = new Map(Object.entries(companions.sprites).map(([archetype, frames]) =>
      [archetype, bake(frames, companions.width, companions.height)]));
  }
  return cache;
}

const spriteUrls = new WeakMap();

/** Encode a single baked frame on demand; missing assets leave room for a monogram. */
export function spriteDataUrl(frame) {
  if (!frame) return undefined;
  if (!spriteUrls.has(frame)) spriteUrls.set(frame, frame.toDataURL('image/png'));
  return spriteUrls.get(frame);
}

export function spritePose(panel, isUrgentState, { standby = false } = {}) {
  if (panel.stale || standby) return 'sleep';
  const state = panel.display_state ?? panel.effective_state;
  if (isUrgentState(state)) return 'blocked';
  // The terminal HUD uses the radio-wave pose for both kinds of wait.
  if (state === 'sub_wait' || state === 'rem_wait') return 'sub_wait';
  return state === 'done' || state === 'idle' ? state : 'working';
}

function pixelContext(canvas) {
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  return ctx;
}

export function paintSprite(canvas, cache, panel, frame, personaArchetype, isUrgentState, options) {
  const ctx = pixelContext(canvas);
  if (!ctx || !cache || !panel) return;
  const archetype = cache.get(personaArchetype(panel.meta?.persona));
  const frames = archetype?.get(spritePose(panel, isUrgentState, options)) ?? archetype?.get('working');
  if (!frames?.length) return;
  ctx.drawImage(frames[frame % frames.length], 0, 0, canvas.width, canvas.height);
}

/** Use producer-ordered subagent rows and the reported total (panel.meta.sub). */
export function paintCompanionStrip(canvas, { cache, subagents = [], total = 0, frame = 0, personaArchetype,
  scale = canvas.height >= 16 ? 2 : 1 } = {}) {
  const ctx = pixelContext(canvas);
  if (!ctx) return;
  const style = getComputedStyle(canvas);
  const zoom = scale === 2 ? 2 : 1;
  const count = Math.max(subagents.length, Number.isSafeInteger(total) ? total : 0);
  const slots = count > 4 ? 3 : count;
  for (let i = 0; i < slots; i++) {
    const x = i * 9 * zoom;
    const observed = i < subagents.length;
    const frames = observed && cache?.companions?.get(personaArchetype?.(subagents[i].persona));
    if (frames?.length) ctx.drawImage(frames[(frame + i) % frames.length], x, 0, 8 * zoom, 8 * zoom);
    else {
      ctx.fillStyle = style.getPropertyValue(observed ? '--muted' : '--cpu').trim();
      ctx.fillRect(x + 3 * zoom, 3 * zoom, 2 * zoom, 2 * zoom);
    }
  }
  if (count > slots) {
    const x = slots * 9 * zoom;
    if (x >= canvas.width) return;
    ctx.fillStyle = style.color;
    ctx.font = `${8 * zoom}px ${style.getPropertyValue('--font-mono').trim() || 'monospace'}`;
    ctx.textBaseline = 'top';
    ctx.fillText(`+${count - slots}`, x, 0, canvas.width - x);
  }
}

const hostSensorFields = [
  ['cpu_temp_c', 'CPU temp'], ['gpu_temp_c', 'GPU temp'], ['battery_temp_c', 'Battery temp'],
  ['fan_rpm', 'Fastest fan'],
];

export function hostSensorReadings(sys) {
  const readings = [];
  for (const [field, label] of hostSensorFields) {
    const value = sys?.[field];
    if (Number.isFinite(value))
      readings.push([label, field === 'fan_rpm' ? Math.round(value) + ' RPM' : +value.toFixed(1) + ' °C']);
  }
  return readings;
}

/** Paint inside an 8×12 logical grid; backing size controls the default integer scale. */
export function paintHostRack(canvas, host, {
  level = host.load_level ?? (host.reachable === false ? 'offline' : host.eco ? 'eco' : undefined),
  scale = Math.floor(Math.min(canvas.width / 8, canvas.height / 12)), frame = 0 } = {}) {
  const ctx = pixelContext(canvas);
  if (!ctx || scale < 1) return;
  const zoom = Math.floor(scale);
  const style = getComputedStyle(canvas);
  const pixel = (x, y, w, h) => ctx.fillRect(x * zoom, y * zoom, w * zoom, h * zoom);
  const ink = (name) => style.getPropertyValue(name).trim();
  if (level === 'offline') {
    ctx.fillStyle = ink('--muted');
    for (let i = 0; i < 4; i++) {
      pixel(2 + i, 4 + i, 1, 1);
      pixel(5 - i, 4 + i, 1, 1);
    }
  } else if (level === 'stale' || host.stale) {
    ctx.fillStyle = ink('--warning');
    pixel(1, 5, 2, 1);
    pixel(5, 5, 2, 1);
  } else if (level === 'eco') {
    ctx.fillStyle = ink(frame % 2 === 0 ? '--good' : '--chart-grid');
    pixel(4, 9, 1, 1);
  } else if (level !== 'unavailable') {
    const unlit = ink('--chart-grid');
    const metrics = [[host.sys?.cpu_pct, '--cpu'], [host.sys?.mem_pct, '--ram']];
    metrics.forEach(([value, color], i) => {
      // No column means no sample; four unlit rungs mean a measured zero.
      if (!Number.isFinite(value)) return;
      const lit = ink(color);
      const bars = Math.ceil(Math.min(100, Math.max(0, value)) / 25);
      for (let rung = 0; rung < 4; rung++) {
        ctx.fillStyle = rung < bars ? lit : unlit;
        pixel(1 + i * 4, 9 - rung * 2, 2, 1);
      }
    });
  }
}

const pulseInks = [null, '--muted', '--accent', '--good', '--violet', '--danger'];

function pulseRank({ kind, to }) {
  if (kind === 'blocked' || kind === 'error' || to === 'blocked' || to === 'error' || to === 'unattended') return 5;
  if (kind === 'subagents_spawned') return 4;
  if (kind === 'vectl_progress' || kind === 'finished' || to === 'done') return 3;
  return to === 'working' || kind === 'started_working' ? 2 : 1;
}

/**
 * Paint 2px cells at a fixed snapshot time. Coverage is opt-in: the bounded
 * event ring cannot establish continuous observation, even when empty.
 * coveredSinceMs certifies coverage through generatedAtMs, except gaps
 * supplied as [startMs, endMs] pairs. frame is the caller's 1000ms tick.
 */
export function paintSeismograph(canvas, events, { snapshot, generatedAtMs = snapshot?.generated_at_ms,
  windowMs = 900000, coveredSinceMs, gaps = [], omitted = snapshot?.omitted_sections?.includes('events'),
  frame = 0 } = {}) {
  const ctx = pixelContext(canvas);
  const cells = Math.floor(canvas.width / 2);
  if (!ctx || !cells || canvas.height < 16) return;
  const style = getComputedStyle(canvas);
  const start = generatedAtMs - windowMs;
  const valid = Number.isFinite(start) && Number.isFinite(generatedAtMs) && start < generatedAtMs;
  const ranks = new Map();
  if (valid && !omitted) {
    for (const event of events ?? []) {
      if (!Number.isFinite(event?.ts) || event.ts < start || event.ts > generatedAtMs) continue;
      const i = Math.min(cells - 1, Math.floor((event.ts - start) / windowMs * cells));
      ranks.set(i, Math.max(ranks.get(i) ?? 0, pulseRank(event)));
    }
  }
  const coverageKnown = valid && Array.isArray(events) && !omitted && Number.isFinite(coveredSinceMs);
  const cellMs = windowMs / cells;
  const quietInk = style.getPropertyValue('--meter-track').trim();
  const unknownInk = style.getPropertyValue('--chart-grid').trim();
  for (let i = 0; i < cells; i++) {
    const from = start + i * cellMs;
    const covered = coverageKnown && from >= coveredSinceMs &&
      !gaps.some(([begin, end]) => from < end && from + cellMs > begin);
    ctx.fillStyle = covered ? quietInk : unknownInk;
    ctx.fillRect(i * 2, covered || i % 2 === 0 ? 14 : 12, 2, 2);
  }
  for (const [i, rank] of ranks) {
    const height = rank * 2;
    ctx.fillStyle = style.getPropertyValue(pulseInks[rank]).trim();
    ctx.fillRect(i * 2, 12 - height, 2, height);
  }
  if (valid && !omitted && Array.isArray(events) && frame % 2 === 0) {
    ctx.fillStyle = style.getPropertyValue('--accent').trim();
    ctx.fillRect((cells - 1) * 2, 0, 2, 2);
  }
}

export function paintHistory(canvas, series, options = {}) {
  const { width, height } = canvas.getBoundingClientRect();
  if (!width || !height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const scaleX = canvas.width / width, scaleY = canvas.height / height;
  ctx.scale(scaleX, scaleY);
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
  // The solid CPU stroke remains visible in the gaps of the overlaid RAM stroke.
  for (const [field, color, dash] of [['cpu_pct', '--cpu', []], ['mem_pct', '--ram', [2, 2]]]) {
    ctx.strokeStyle = ctx.fillStyle = style.getPropertyValue(color).trim();
    ctx.lineWidth = traceWidth;
    ctx.setLineDash(dash);
    ctx.lineDashOffset = dash.length ? 1 : 0;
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
        let left = x - traceWidth / 2, top = y - traceWidth / 2;
        const coincidentDots = sample.cpu_pct === sample.mem_pct && [-1, 1].every((offset) => {
          const neighbor = points[i + offset];
          return !Number.isFinite(neighbor?.cpu_pct) && !Number.isFinite(neighbor?.mem_pct);
        });
        if (coincidentDots) {
          // Adjacent device-aligned marks keep both inks visible, even at DPR 1.
          if (dash.length) left += x > (dataLeft + right) / 2 ? -traceWidth : traceWidth;
          left = Math.round(left * scaleX) / scaleX;
          top = Math.round(top * scaleY) / scaleY;
        }
        ctx.fillRect(left, top, traceWidth, traceWidth);
      }
      previous = true;
    });
    ctx.stroke();
  }
}
