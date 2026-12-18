import { num, extractCpu } from "./format.js";

const MAX_AGE_S = 24 * 3600;
const RECENT_WINDOW_S = 3600;       // keep full resolution for last 1h
const OLDER_BUCKET_S = 300;         // downsample points older than 1h to 5-min buckets
const MAX_POINTS_PER_HOST = 480;    // hard safety cap per host

function round1(v) {
  return v === null ? null : Math.round(v * 10) / 10;
}

/**
 * Append a new sample for `hostId` into the local rolling history object.
 * Mutates a shallow copy of the host's point array and prunes/downsamples old points
 * so 24h of history stays compact in Herdr shared storage.
 */
export function recordSample(history, hostId, values, nowS = Math.floor(Date.now() / 1000)) {
  if (!hostId || !values || typeof values !== "object") return history ?? {};
  const next = { ...(history ?? {}) };
  const prev = Array.isArray(next[hostId]) ? next[hostId] : [];

  const pt = {
    t: nowS,
    l: round1(num(values.load)),
    c: round1(extractCpu(values)),
    m: round1(num(values.mem)),
    d: round1(num(values.disk_pct)),
  };

  if (pt.l === null && pt.c === null && pt.m === null && pt.d === null) {
    return next;
  }

  // Avoid duplicate timestamps within 10s
  const filtered = prev.filter((p) => p && num(p.t) !== null && (nowS - p.t) <= MAX_AGE_S && (nowS - p.t) >= 10);
  filtered.push(pt);

  // Split into recent (< 1h, full res) and older (>= 1h, 5-min buckets)
  const cutoffRecent = nowS - RECENT_WINDOW_S;
  const recent = [];
  const buckets = new Map();

  for (const p of filtered) {
    if (p.t >= cutoffRecent) {
      recent.push(p);
    } else {
      const bKey = Math.floor(p.t / OLDER_BUCKET_S) * OLDER_BUCKET_S;
      buckets.set(bKey, { ...p, t: bKey });
    }
  }

  const older = [...buckets.values()].sort((a, b) => a.t - b.t);
  let combined = [...older, ...recent];
  if (combined.length > MAX_POINTS_PER_HOST) {
    combined = combined.slice(combined.length - MAX_POINTS_PER_HOST);
  }

  next[hostId] = combined;
  return next;
}

/**
 * Build sparkline series arrays (`[[ts, val], ...]`) for `hostId` over the last `hours`.
 */
export function localSeriesForHost(history, hostId, hours = 6, nowS = Math.floor(Date.now() / 1000)) {
  const pts = history?.[hostId];
  if (!Array.isArray(pts) || pts.length < 2) return {};
  const since = nowS - hours * 3600;
  const inRange = pts.filter((p) => p && num(p.t) !== null && p.t >= since);
  if (inRange.length < 2) return {};

  const load = [];
  const cpu = [];
  const mem = [];
  const disk_pct = [];

  for (const p of inRange) {
    if (num(p.l) !== null) load.push([p.t, p.l]);
    if (num(p.c) !== null) cpu.push([p.t, p.c]);
    if (num(p.m) !== null) mem.push([p.t, p.m]);
    if (num(p.d) !== null) disk_pct.push([p.t, p.d]);
  }

  const out = {};
  if (load.length >= 2) out.load = load;
  if (cpu.length >= 2) out.cpu = cpu;
  if (mem.length >= 2) out.mem = mem;
  if (disk_pct.length >= 2) out.disk_pct = disk_pct;
  return out;
}
