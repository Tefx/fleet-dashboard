// One page, in display order. The stage and remote use the same row breaks.
// With only a count, keep the original packing for callers without session data.
export function stageLayout(count, items = []) {
  const measured = items.length === count;
  const lines = count <= 3 ? 1 : count <= 6 ? 2 : count <= 12 ? 3 : measured && count > 16 ? 5 : 4;
  const columns = Math.ceil(count / lines);
  const tracks = columns <= 3 ? 6 : columns * (columns - 1);
  const widths = Array.from({ length: lines }, (_, i) =>
    Math.floor(count / lines) + Number(i < count % lines));

  // A shorter row can go first if it fits the leading group of plan owners.
  // Swap row capacities, never agents. Leave small groups on the regular grid.
  const owners = measured ? items.filter(item => item.plan).length : 0;
  const prefix = owners > 0 && items.slice(0, owners).every(item => item.plan);
  if (prefix && owners >= 3 && widths.includes(owners) && owners < widths[0]) {
    widths.unshift(widths.pop());
  }
  const leaders = lines > 1 && prefix && owners === widths[0];

  const spans = [];
  const withPlan = widths.map(width => {
    const start = spans.length;
    for (let i = 0; i < width; i++) spans.push(tracks / width);
    return measured && items.slice(start, start + width).some(item => item.plan);
  });
  // Split the surplus across all rows showing Vectl, including mixed groups.
  // On a five-row stage, reserve 18% per row for identity, work and telemetry.
  const planRows = withPlan.filter(Boolean).length;
  const minimum = (planRows ? .9 : 1) / lines;
  const weights = withPlan.map(plan => minimum + (plan ? .1 / planRows : 0));
  return { lines, columns, tracks, spans, widths, weights, leaders };
}

// Keep the same legible seat widths as the fully visible illustrations.
export function scrollCapacity(width, height) {
  return width >= 1280 && width >= height * 1.5 ? 5 : 3;
}

// Auto reserves the full roster for larger parties. The caller can apply
// hysteresis to this choice using the explicit Scroll and Standard modes.
export function wallLayout(items, width, height, mode = 'auto') {
  const count = items.length;
  const capacity = scrollCapacity(width, height);
  const autoLimit = capacity === 5 ? 8 : 5;
  const featured = count > 0 && mode !== 'standard' && (mode === 'scroll' || count <= autoLimit);
  if (!featured) return { ...stageLayout(count, items), featured: false };
  const columns = Math.min(count, capacity);
  return { featured, lines: 1, columns, tracks: columns, widths: [columns],
    spans: items.map(() => 1), weights: [1], leaders: false, capacity, overflow: count > columns };
}
