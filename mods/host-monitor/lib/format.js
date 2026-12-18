export function num(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export function fmtNum(v, decimals = 1) {
  const n = num(v);
  if (n === null) return "–";
  if (Math.abs(n) >= 100 || decimals === 0) return String(Math.round(n));
  const fixed = n.toFixed(decimals);
  return fixed.endsWith(".0") ? fixed.slice(0, -2) : fixed;
}

export function formatAge(epochS, nowS = Math.floor(Date.now() / 1000)) {
  const ts = num(epochS);
  if (ts === null) return "";
  const diff = Math.max(0, Math.floor(nowS - ts));
  if (diff < 5) return "just now";
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export function extractCpu(values) {
  if (!values || typeof values !== "object") return null;
  for (const k of ["cpu", "cpu_pct", "cpu_percent"]) {
    const v = num(values[k]);
    if (v !== null) return v;
  }
  return null;
}

export function extractNetRate(values) {
  if (!values || typeof values !== "object") return null;
  let rx = null;
  let tx = null;
  for (const k of ["net_rx", "rx_bps", "net_rx_bps", "net_in"]) {
    const v = num(values[k]);
    if (v !== null) { rx = v; break; }
  }
  for (const k of ["net_tx", "tx_bps", "net_tx_bps", "net_out"]) {
    const v = num(values[k]);
    if (v !== null) { tx = v; break; }
  }
  if (rx === null && tx === null) return null;
  return { rx: rx ?? 0, tx: tx ?? 0 };
}

export function formatRate(bytesPerSec) {
  const n = num(bytesPerSec);
  if (n === null) return "–";
  if (n < 1024) return `${Math.round(n)}B/s`;
  if (n < 1024 * 1024) return `${fmtNum(n / 1024, n >= 100 * 1024 ? 0 : 1)}K/s`;
  if (n < 1024 * 1024 * 1024) return `${fmtNum(n / (1024 * 1024), 1)}M/s`;
  return `${fmtNum(n / (1024 * 1024 * 1024), 1)}G/s`;
}

export const DEFAULT_THRESHOLDS = {
  load: { warn: 80, alert: 125 },   // % of core count
  cpu: { warn: 80, alert: 95 },     // %
  mem: { warn: 80, alert: 92 },     // %
  disk: { warn: 85, alert: 90 },    // %
  ping: { warn: 80, alert: 200 },   // ms
};

export function metricLevel(metric, value, thresholds = DEFAULT_THRESHOLDS, host = null) {
  const n = num(value);
  if (n === null) return "ok";
  const th = thresholds?.[metric] ?? DEFAULT_THRESHOLDS[metric];
  if (!th) return "ok";
  let check = n;
  if (metric === "load") {
    const cores = num(host?.cores ?? host?.values?.cores);
    if (!cores || cores <= 0) return "ok";
    check = (n / cores) * 100;
  }
  if (check >= th.alert) return "alert";
  if (check >= th.warn) return "warn";
  return "ok";
}

export function levelColor(level, t, mutedOk = false) {
  if (level === "alert") return t.ansi1 ?? t.blocked;
  if (level === "warn") return t.ansi3 ?? t.done;
  return mutedOk ? t.muted : (t.ansi2 ?? t.working);
}

export function worstLevel(levels) {
  if (levels.includes("alert")) return "alert";
  if (levels.includes("warn")) return "warn";
  return "ok";
}
