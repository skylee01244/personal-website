// Number / money / time formatters shared by the UI shell.
// Pure functions: no DOM access, so they run under `node --test` (see tests/ui/format.test.js).

const nf = new Intl.NumberFormat('en-US');

function isNum(n) {
  return typeof n === 'number' && Number.isFinite(n);
}

/** Trim a number to at most one decimal, dropping a trailing ".0". 12.34 -> "12.3", 12.04 -> "12". */
function oneDecimal(x) {
  return (Math.round(x * 10) / 10).toFixed(1).replace(/\.0$/, '');
}

/** Full chip count with thousands separators: 12345 -> "12,345". Non-numbers -> "–". */
export function chips(n) {
  if (!isNum(n)) return '–';
  return nf.format(Math.round(n));
}

/**
 * Compact chip count: 950 -> "950", 1200 -> "1.2K", 12345 -> "12.3K", 123456 -> "123K",
 * 3400000 -> "3.4M", 50000000 -> "50M", 999999 -> "1M".
 */
export function compact(n) {
  if (!isNum(n)) return '–';
  const sign = n < 0 ? '-' : '';
  const a = Math.abs(n);
  if (a < 1000) return sign + nf.format(Math.round(a));
  const units = [[1e3, 'K'], [1e6, 'M'], [1e9, 'B'], [1e12, 'T']];
  for (let i = 0; i < units.length; i++) {
    const [v, s] = units[i];
    const next = units[i + 1];
    if (next && a >= next[0]) continue;
    const x = a / v;
    const str = x >= 100 ? String(Math.round(x)) : oneDecimal(x);
    // Rounding can overflow into the next unit: 999,999 -> "1000K" -> "1M".
    if (next && Number(str) >= 1000) return sign + oneDecimal(a / next[0]) + next[1];
    return sign + str + s;
  }
  return sign + nf.format(Math.round(a));
}

/** Korean won, full: 600000 -> "₩600,000". */
export function krw(n) {
  if (!isNum(n)) return '–';
  return (n < 0 ? '-₩' : '₩') + nf.format(Math.round(Math.abs(n)));
}

/** Korean won, compact: 50000000 -> "₩50M", 600000 -> "₩600K". */
export function krwCompact(n) {
  if (!isNum(n)) return '–';
  return (n < 0 ? '-₩' : '₩') + compact(Math.abs(n));
}

/** Big blinds as a number (one decimal below 100 BB, integer from 100 BB up). Returns null without a big blind. */
export function bbValue(amount, bigBlind) {
  if (!isNum(amount) || !isNum(bigBlind) || bigBlind <= 0) return null;
  const v = amount / bigBlind;
  return v >= 100 ? Math.round(v) : Math.round(v * 10) / 10;
}

/** Big-blind label: (4700, 200) -> "23.5 BB", (30000, 200) -> "150 BB". Empty string without a big blind. */
export function bb(amount, bigBlind) {
  const v = bbValue(amount, bigBlind);
  if (v == null) return '';
  return (v >= 100 ? nf.format(v) : oneDecimal(v)) + ' BB';
}

/** Milliseconds -> "mm:ss" (or "h:mm:ss" from one hour). Rounds UP so a countdown never shows 00:00 early. */
export function mmss(ms) {
  if (!isNum(ms) || ms <= 0) return '00:00';
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (x) => String(x).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** Duration in words for results: 3_900_000 -> "1h 05m", 125_000 -> "2m". */
export function duration(ms) {
  if (!isNum(ms) || ms < 0) return '–';
  const totalMin = Math.round(ms / 60000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  return `${h}h ${String(m).padStart(2, '0')}m`;
}

/** 1 -> "1st", 2 -> "2nd", 11 -> "11th", 23 -> "23rd", 112 -> "112th". */
export function ordinal(n) {
  if (!isNum(n)) return '–';
  const v = Math.round(n);
  const mod100 = v % 100;
  if (mod100 >= 11 && mod100 <= 13) return v + 'th';
  switch (v % 10) {
    case 1: return v + 'st';
    case 2: return v + 'nd';
    case 3: return v + 'rd';
    default: return v + 'th';
  }
}

/** Fraction 0..1 -> "54%" (digits decimals). */
export function pct(x, digits = 0) {
  if (!isNum(x)) return '–';
  return (x * 100).toFixed(digits) + '%';
}

/**
 * Harrington's M: stack / cost of one orbit.
 * anteType 'bb' (big-blind ante): one ante per orbit. 'all': every player antes. 'none': no ante.
 */
export function mRatio(stack, level, { anteType = 'bb', players = 9 } = {}) {
  if (!isNum(stack) || !level) return null;
  const sb = level.sb || 0;
  const bigBlind = level.bb || 0;
  const ante = level.ante || 0;
  const anteCost = anteType === 'all' ? ante * players : anteType === 'none' ? 0 : ante;
  const orbit = sb + bigBlind + anteCost;
  return orbit > 0 ? stack / orbit : null;
}

/** M ratio label: 14.123 -> "14", 7.46 -> "7.5", 250 -> "99+". */
export function mLabel(m) {
  if (!isNum(m)) return '–';
  if (m >= 100) return '99+';
  if (m < 10) return oneDecimal(m);
  return String(Math.round(m));
}

/** "500/1,000" (or compact "10K/20K" when shortForm is set or the blinds are >= 10,000). */
export function blinds(level, { short = false } = {}) {
  if (!level) return '–';
  const f = short || (level.bb >= 10000) ? compact : chips;
  return `${f(level.sb)}/${f(level.bb)}`;
}

/** Ante label for a level: 1000 -> "1,000" ("" without an ante). */
export function ante(level, { short = false } = {}) {
  if (!level || !level.ante) return '';
  return (short || level.ante >= 10000) ? compact(level.ante) : chips(level.ante);
}

/** Days/hours/minutes/seconds until a target time. */
export function countdownParts(targetMs, nowMs = Date.now()) {
  const diff = targetMs - nowMs;
  if (!(diff > 0)) return { done: true, days: 0, hours: 0, minutes: 0, seconds: 0 };
  const s = Math.floor(diff / 1000);
  return {
    done: false,
    days: Math.floor(s / 86400),
    hours: Math.floor((s % 86400) / 3600),
    minutes: Math.floor((s % 3600) / 60),
    seconds: s % 60,
  };
}

/** "1 hand" / "4 hands". */
export function plural(n, word, pluralWord = word + 's') {
  return `${n} ${n === 1 ? word : pluralWord}`;
}

/** Parse user-typed chip amounts: "2,400" -> 2400, "2.5k" -> 2500, "1.2m" -> 1200000. NaN when unparsable. */
export function parseAmount(text) {
  if (typeof text === 'number') return Number.isFinite(text) ? Math.round(text) : NaN;
  if (typeof text !== 'string') return NaN;
  const t = text.trim().toLowerCase().replace(/[,\s₩_]/g, '');
  const m = /^(\d+(?:\.\d+)?)([km]?)$/.exec(t);
  if (!m) return NaN;
  const mult = m[2] === 'k' ? 1e3 : m[2] === 'm' ? 1e6 : 1;
  return Math.round(Number(m[1]) * mult);
}
