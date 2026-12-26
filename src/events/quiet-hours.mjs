const MINUTE_MS = 60_000;

function parseMinute(value) {
  if (typeof value !== 'string' || !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value) || value.length !== 5) {
    throw new TypeError('Webhook quiet hours require times in HH:MM format');
  }
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
}

/** Return the delay until this destination can start an HTTP request. */
export function createQuietHours(config) {
  if (!config || typeof config.timeZone !== 'string' || !/^[A-Za-z]/.test(config.timeZone)) {
    throw new TypeError('Webhook quiet hours require a named time zone');
  }
  const start = parseMinute(config.start);
  const end = parseMinute(config.end);
  if (start === end) throw new TypeError('Webhook quiet hours require different start and end times');
  const { mode = 'hold' } = config;
  if (mode !== 'hold' && mode !== 'skip') throw new TypeError('Webhook quiet hours mode must be hold or skip');
  let format;
  try {
    format = new Intl.DateTimeFormat('en-GB', { timeZone: config.timeZone, hourCycle: 'h23',
      hour: '2-digit', minute: '2-digit' });
  } catch {
    throw new TypeError('Invalid webhook quiet hours time zone');
  }
  function isQuiet(ts) {
    const time = format.format(ts);
    const minute = Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    return start < end ? minute >= start && minute < end : minute >= start || minute < end;
  }
  function delayUntilOpen(nowMs) {
    if (!isQuiet(nowMs)) return 0;
    // Visit actual minutes. A local DST boundary may repeat or skip the end time.
    let next = (Math.floor(nowMs / MINUTE_MS) + 1) * MINUTE_MS;
    while (isQuiet(next)) next += MINUTE_MS;
    return next - nowMs;
  }
  delayUntilOpen.skipsEvent = tsMs => mode === 'skip' && isQuiet(tsMs);
  return delayUntilOpen;
}
