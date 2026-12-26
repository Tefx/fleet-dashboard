// The HTTP representation uses decimal milliseconds and comma-separated metric keys.
const numeric = new Set(['start_ms', 'end_ms', 'at_ms', 'max_age_ms', 'step_ms', 'limit']);

export function parseHistoryParams(search) {
  const args = Object.create(null);
  for (const [key, raw] of search ?? []) {
    if (key === 'token') continue;
    if (Object.hasOwn(args, key)) throw new TypeError('Duplicate history parameter: ' + key);
    if (numeric.has(key)) {
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new TypeError('Invalid integer for ' + key);
      args[key] = Number(raw);
    } else if (key === 'metrics') {
      args[key] = raw.split(',');
    } else {
      args[key] = raw;
    }
  }
  return args;
}
