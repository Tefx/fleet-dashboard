// Both inputs are the JSON values actually sent on the stream, after frame
// shedding. Each change replaces an existing value at its path.
function collectChanges(before, after, path, changes) {
  if (before === after) return;
  if (before !== null && after !== null && typeof before === 'object' && typeof after === 'object') {
    const array = Array.isArray(after);
    const keys = Object.keys(after);
    if (Array.isArray(before) === array && Object.keys(before).length === keys.length &&
        (array || keys.every((key) => Object.hasOwn(before, key) &&
          key !== '__proto__' && key !== 'constructor' && key !== 'prototype'))) {
      const start = changes.length;
      for (const key of keys) {
        if (!path.length && key === 'snapshot_rev') continue;
        path.push(array ? Number(key) : key);
        collectChanges(before[key], after[key], path, changes);
        path.pop();
      }
      // When a history rolls over, sending the array once can be cheaper
      // than addressing every timestamp and sample separately.
      if (path.length && changes.length - start > 1) {
        const replacement = JSON.stringify([path, after]);
        let size = 0;
        for (let i = start; i < changes.length; i++) size += changes[i].length + 1;
        if (replacement.length < size) changes.splice(start, changes.length - start, replacement);
      }
      return;
    }
  }
  changes.push(JSON.stringify([path, after]));
}

// Clients can skip different revisions under backpressure. Share encodings
// only when they start from the same frame. A newly connected client always
// receives the current full frame.
export function streamFrame(next, base) {
  if (!base) return next.wire;
  next.deltas ??= new WeakMap();
  if (next.deltas.has(base)) return next.deltas.get(base);
  base.value ??= JSON.parse(base.json);
  next.value ??= JSON.parse(next.json);
  const changes = [];
  collectChanges(base.value, next.value, [], changes);
  const json = `{"base_rev":${base.value.snapshot_rev},"snapshot_rev":${next.value.snapshot_rev},"changes":[${changes.join(',')}]}`;
  const wire = Buffer.byteLength(json) < Buffer.byteLength(next.json)
    ? `id: ${next.value.seq}\nevent: delta\ndata: ${json}\n\n` : next.wire;
  next.deltas.set(base, wire);
  return wire;
}
