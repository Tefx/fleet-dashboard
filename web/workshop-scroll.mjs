const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Describe a viewport over stable session keys. Keep the selected seat in its
// previous screen column through inventory changes when that seat survives.
// Selection within the middle columns needs no camera motion.
export function workshopViewport(keys, columns, previous, { selected, reveal = false, center = false } = {}) {
  const width = Math.max(1, columns);
  const max = Math.max(0, keys.length - width);
  const position = keys.indexOf(selected);
  let offset = previous?.offset || 0;
  if (previous) {
    const visible = previous.keys.slice(previous.first, previous.last);
    const anchor = visible.includes(selected) && position !== -1 ? selected :
      visible.find(key => keys.includes(key));
    if (anchor !== undefined) offset = keys.indexOf(anchor) - visible.indexOf(anchor);
  }
  const aligned = clamp(offset, 0, max);
  offset = aligned;
  if (position !== -1 && (reveal || center)) {
    const inset = width >= 3 ? 1 : 0;
    if (center) offset = position - Math.floor(width / 2);
    else if (position < offset + inset) offset = position - inset;
    else if (position >= offset + width - inset) offset = position - width + inset + 1;
    offset = clamp(offset, 0, max);
  }
  const first = offset;
  const last = Math.min(first + width, keys.length);
  return {
    keys, columns: width, offset, first, last,
    start: Math.max(0, first - 1), end: Math.min(keys.length, last + 1),
    progress: max === 0 ? .5 : offset / max,
    jump: Math.abs(offset - aligned) > 1,
  };
}
