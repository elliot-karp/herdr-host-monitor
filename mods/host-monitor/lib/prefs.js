import { num, fmtNum, extractCpu, extractNetRate, formatRate, metricLevel, worstLevel, DEFAULT_THRESHOLDS } from "./format.js";

export const DEFAULT_HUB_URL = "";
export const DEFAULT_REFRESH_SEC = 30;
export const REFRESH_CHOICES = [15, 30, 60, 120];
export const RANGE_CHOICES = [
  { label: "1h", hours: 1 },
  { label: "6h", hours: 6 },
  { label: "24h", hours: 24 },
];

export const STAT_KEYS = ["load", "cpu", "ram", "disk", "network", "ping"];
export const STAT_LABELS = {
  load: "Load",
  cpu: "CPU",
  ram: "RAM",
  disk: "Disk",
  network: "Network",
  ping: "Ping",
};

export const DEFAULT_STATS = {
  load: true,
  cpu: false,
  ram: true,
  disk: true,
  network: false,
  ping: false,
};

export const PANEL_MIN_W = 360;
export const PANEL_MAX_W = 1040;
export const PANEL_MIN_H = 300;
export const PANEL_MAX_H = 680;
export const PANEL_SIZE_ORDER = ["compact", "medium", "wide"];
export const PANEL_SIZES = {
  compact: { width: 520, height: 600, cols: 1 },
  medium: { width: 760, height: 620, cols: 2 },
  wide: { width: 940, height: 640, cols: 2 },
};

export function effectivePrefs(saved, modProps = {}) {
  const s = (saved && typeof saved === "object") ? saved : {};
  const thresholds = {};
  for (const k of Object.keys(DEFAULT_THRESHOLDS)) {
    const src = s.thresholds?.[k] ?? {};
    thresholds[k] = {
      warn: num(src.warn) ?? DEFAULT_THRESHOLDS[k].warn,
      alert: num(src.alert) ?? DEFAULT_THRESHOLDS[k].alert,
    };
  }
  const hosts = {};
  if (s.hosts && typeof s.hosts === "object") {
    for (const [id, cfg] of Object.entries(s.hosts)) {
      if (!cfg || typeof cfg !== "object") continue;
      hosts[id] = {
        bar: typeof cfg.bar === "boolean" ? cfg.bar : undefined,
        bigView: typeof cfg.bigView === "boolean" ? cfg.bigView : undefined,
        stats: { ...DEFAULT_STATS, ...(cfg.stats ?? {}) },
      };
    }
  }
  const aliases = {};
  if (s.aliases && typeof s.aliases === "object") {
    for (const [k, v] of Object.entries(s.aliases)) {
      if (typeof v === "string") aliases[k] = v;
    }
  }
  const rawHub = (modProps?.hubUrl ?? s.hubUrl ?? DEFAULT_HUB_URL);
  const hubUrl = typeof rawHub === "string" ? rawHub.trim().replace(/\/+$/, "") : "";
  const sourceMode = (s.sourceMode === "exec" || s.sourceMode === "hub")
    ? s.sourceMode
    : (hubUrl ? "hub" : "exec");
  const activeHubUrl = sourceMode === "hub" ? hubUrl : "";
  const panelSize = PANEL_SIZE_ORDER.includes(s.panelSize)
    ? s.panelSize
    : (s.panelSize === "expanded" ? "wide" : "compact");
  const panelW = num(s.panelW) !== null ? Math.max(PANEL_MIN_W, Math.min(PANEL_MAX_W, Math.round(num(s.panelW)))) : null;
  const panelH = num(s.panelH) !== null ? Math.max(PANEL_MIN_H, Math.min(PANEL_MAX_H, Math.round(num(s.panelH)))) : null;
  return {
    hubUrl,
    activeHubUrl,
    sourceMode,
    panelSize,
    panelW,
    panelH,
    refreshSec: Math.max(5, Math.min(300, num(s.refreshSec) ?? DEFAULT_REFRESH_SEC)),
    thresholds,
    hosts,
    barOrder: Array.isArray(s.barOrder) ? [...s.barOrder] : [],
    aliases,
  };
}

export function hostPrefs(prefs, id, defaultBar) {
  const cfg = prefs.hosts?.[id];
  return {
    bar: typeof cfg?.bar === "boolean" ? cfg.bar : defaultBar,
    bigView: typeof cfg?.bigView === "boolean" ? cfg.bigView : true,
    stats: { ...DEFAULT_STATS, ...(cfg?.stats ?? {}) },
  };
}

export function toggleHostPlace(prefs, id, place, currentValue) {
  const prev = prefs.hosts?.[id] ?? {};
  return {
    ...prefs,
    hosts: {
      ...prefs.hosts,
      [id]: { ...prev, stats: { ...DEFAULT_STATS, ...(prev.stats ?? {}) }, [place]: !currentValue },
    },
  };
}

export function toggleHostStat(prefs, id, stat, currentValue) {
  const prev = prefs.hosts?.[id] ?? {};
  return {
    ...prefs,
    hosts: {
      ...prefs.hosts,
      [id]: {
        ...prev,
        stats: { ...DEFAULT_STATS, ...(prev.stats ?? {}), [stat]: !currentValue },
      },
    },
  };
}

export function reorderHost(prefs, orderedIds, fromId, toId) {
  if (!fromId || !toId || fromId === toId) return prefs;
  const list = [...orderedIds];
  const fromIdx = list.indexOf(fromId);
  const toIdx = list.indexOf(toId);
  if (fromIdx < 0 || toIdx < 0) return prefs;
  list.splice(fromIdx, 1);
  list.splice(toIdx, 0, fromId);
  return { ...prefs, barOrder: list };
}

export function setAliasMapping(prefs, alias, target) {
  return {
    ...prefs,
    aliases: { ...prefs.aliases, [alias]: target ?? "" },
  };
}

export function setThreshold(prefs, metric, kind, value) {
  const cur = prefs.thresholds?.[metric] ?? DEFAULT_THRESHOLDS[metric];
  const nextVal = Math.max(1, Math.round(value));
  const next = { ...cur, [kind]: nextVal };
  if (kind === "warn" && next.warn > next.alert) next.alert = next.warn;
  if (kind === "alert" && next.alert < next.warn) next.warn = next.alert;
  return {
    ...prefs,
    thresholds: { ...prefs.thresholds, [metric]: next },
  };
}

export function setSourceMode(prefs, mode) {
  return { ...prefs, sourceMode: mode === "hub" ? "hub" : "exec" };
}

export function setRefreshSec(prefs, sec) {
  return { ...prefs, refreshSec: Math.max(5, Math.min(300, Math.round(sec))) };
}

export function setPanelSize(prefs, size) {
  const normalized = size === "expanded" ? "wide" : size;
  return { ...prefs, panelSize: PANEL_SIZE_ORDER.includes(normalized) ? normalized : "compact", panelW: null, panelH: null };
}

export function setPanelDimensions(prefs, w, h) {
  return {
    ...prefs,
    panelW: Math.max(PANEL_MIN_W, Math.min(PANEL_MAX_W, Math.round(w))),
    panelH: Math.max(PANEL_MIN_H, Math.min(PANEL_MAX_H, Math.round(h))),
  };
}

export function stepPanelSize(prefs, delta) {
  const idx = PANEL_SIZE_ORDER.indexOf(prefs.panelSize);
  const cur = idx >= 0 ? idx : 0;
  const next = Math.max(0, Math.min(PANEL_SIZE_ORDER.length - 1, cur + delta));
  return { ...prefs, panelSize: PANEL_SIZE_ORDER[next], panelW: null, panelH: null };
}

// Match an hc machine alias (e.g. devbox-lan, laptop-ts) to a hub host name.
export function suggestAliasMatch(alias, hubHostNames) {
  if (!alias || !Array.isArray(hubHostNames) || !hubHostNames.length) return null;
  const raw = alias.toLowerCase().trim();
  const names = hubHostNames.map((n) => ({ orig: n, low: n.toLowerCase() }));

  const exact = names.find((n) => n.low === raw);
  if (exact) return exact.orig;

  const stripped = raw.replace(/(?:-lan|-tailscale|-ts|-ssh|\.local|\.lan)+$/g, "");
  if (stripped && stripped !== raw) {
    const stripExact = names.find((n) => n.low === stripped);
    if (stripExact) return stripExact.orig;
  }

  const base = stripped || raw;
  const prefixMatches = names.filter((n) => n.low.startsWith(base));
  if (prefixMatches.length === 1) return prefixMatches[0].orig;

  const tokenMatches = names.filter((n) => n.low.split(/[-_.]/).includes(base) || n.low.includes(base));
  if (tokenMatches.length === 1) return tokenMatches[0].orig;

  return null;
}

/**
 * Normalize `machines()` from Herdr into a list of probe targets.
 * Always includes the local machine (`target: null`), plus any non-temporary remote machines.
 */
export function probeTargets(hcMachines = [], localName = "local") {
  const list = Array.isArray(hcMachines) ? hcMachines.filter((m) => m && !m.temporary) : [];
  const targets = [];
  let hasLocal = false;

  for (const m of list) {
    if (m.name === null || m.name === undefined || m.name === "") {
      hasLocal = true;
      targets.push({ key: "__local__", displayName: localName || "local", execOn: null, ready: m.layout !== "unavailable" });
    } else {
      targets.push({ key: m.name, displayName: m.name, execOn: m.name, ready: m.layout === "ready" });
    }
  }

  if (!hasLocal) {
    targets.unshift({ key: "__local__", displayName: localName || "local", execOn: null, ready: true });
  }

  return targets;
}

/**
 * Merge optional hub hosts + Herdr machines (local + remote) + direct `exec` probe snapshots.
 */
export function resolveHosts(hubHosts = {}, hcMachines = [], prefs = effectivePrefs(null), probeHosts = {}) {
  const effectiveHub = prefs.activeHubUrl ?? prefs.hubUrl;
  const hubNames = effectiveHub ? Object.keys(hubHosts ?? {}) : [];
  const hasHub = Boolean(effectiveHub) && hubNames.length > 0;
  const byId = new Map();

  for (const name of hubNames) {
    byId.set(name, { ...hubHosts[name], id: name, hcMachine: null, hcMachines: [], execOnly: false });
  }

  const knownTargets = hubNames.length
    ? hubNames
    : [...new Set([
        ...Object.values(prefs.aliases ?? {}).filter(Boolean),
        ...Object.keys(prefs.hosts ?? {}),
      ])];

  const localProbe = probeHosts?.__local__;
  const localLabel = localProbe?.hostname || "local";
  const targets = probeTargets(hcMachines, localLabel);

  for (const t of targets) {
    const alias = t.execOn === null ? localLabel : t.key;
    const ready = t.ready;
    let target = null;

    if (t.execOn !== null && Object.prototype.hasOwnProperty.call(prefs.aliases ?? {}, alias)) {
      target = prefs.aliases[alias] || null; // explicit "" means do not merge
    } else if (byId.has(alias)) {
      target = alias;
    } else if (hasHub) {
      target = suggestAliasMatch(alias, knownTargets);
    }

    if (target && byId.has(target)) {
      const existing = byId.get(target);
      if (!existing.hcMachines) existing.hcMachines = existing.hcMachine ? [existing.hcMachine] : [];
      if (!existing.hcMachines.includes(t.key)) existing.hcMachines.push(t.key);
      if (!existing.hcMachine || (!existing.hcReady && ready)) {
        existing.hcMachine = t.key;
        existing.hcReady = ready;
      }
    } else {
      const id = target || alias;
      if (!byId.has(id)) {
        byId.set(id, {
          id,
          isLocal: t.execOn === null,
          os: "",
          online: ready,
          seen: null,
          live: false,
          link: "",
          ssid: "",
          speed_at: null,
          values: {},
          source: "exec",
          hcMachine: t.key,
          hcMachines: [t.key],
          hcReady: ready,
          execOnly: true,
        });
      }
    }
  }

  // Apply direct exec probe data for exec-only hosts or hub hosts that are not live.
  for (const [id, host] of byId.entries()) {
    let pb = probeHosts?.[id] ?? (host.hcMachine ? probeHosts?.[host.hcMachine] : null);
    if (!pb && Array.isArray(host.hcMachines)) {
      for (const mKey of host.hcMachines) {
        if (probeHosts?.[mKey]) {
          pb = probeHosts[mKey];
          break;
        }
      }
    }
    if (pb && (!host.live || host.execOnly)) {
      host.values = { ...host.values, ...pb.values };
      if (pb.os && !host.os) host.os = pb.os;
      host.online = true;
      host.live = true;
      host.source = "exec";
      host.fallback = Boolean(effectiveHub) && !host.execOnly;
    }
  }

  // Order: prefs.barOrder first, then local host, then live hosts alphabetically, then offline hosts alphabetically.
  const orderIdx = new Map((prefs.barOrder ?? []).map((id, i) => [id, i]));
  return [...byId.values()].sort((a, b) => {
    const ia = orderIdx.has(a.id) ? orderIdx.get(a.id) : Infinity;
    const ib = orderIdx.has(b.id) ? orderIdx.get(b.id) : Infinity;
    if (ia !== ib) return ia - ib;
    if (a.live !== b.live) return a.live ? -1 : 1;
    if (Boolean(a.isLocal) !== Boolean(b.isLocal)) return a.isLocal ? -1 : 1;
    return a.id.localeCompare(b.id);
  });
}

export function defaultBarHostId(hosts) {
  const localLive = hosts.find((h) => h.isLocal && h.live);
  if (localLive) return localLive.id;
  const firstLive = hosts.find((h) => h.live);
  if (firstLive) return firstLive.id;
  return hosts[0]?.id ?? null;
}

export function formatBarHost(host, prefs) {
  const hp = hostPrefs(prefs, host.id, true);
  const v = host.values ?? {};
  const th = prefs.thresholds;
  const parts = [];

  if (hp.stats.load && num(v.load) !== null) {
    const cores = num(v.cores);
    const loadVal = fmtNum(v.load);
    const fullText = cores ? `load ${loadVal}/${Math.round(cores)}` : `load ${loadVal}`;
    parts.push({ key: "load", text: `L ${loadVal}`, fullText, level: metricLevel("load", v.load, th, host) });
  }
  const cpu = extractCpu(v);
  if (hp.stats.cpu && cpu !== null) {
    const cpuPct = Math.round(cpu);
    parts.push({ key: "cpu", text: `C ${cpuPct}%`, fullText: `cpu ${cpuPct}%`, level: metricLevel("cpu", cpu, th) });
  }
  if (hp.stats.ram && num(v.mem) !== null) {
    const memPct = Math.round(v.mem);
    parts.push({ key: "ram", text: `R ${memPct}%`, fullText: `ram ${memPct}%`, level: metricLevel("mem", v.mem, th) });
  }
  if (hp.stats.disk && (num(v.disk_free) !== null || num(v.disk_pct) !== null)) {
    const hasFree = num(v.disk_free) !== null;
    const hasPct = num(v.disk_pct) !== null;
    const text = hasFree ? `D ${Math.round(v.disk_free)}G` : `D ${Math.round(v.disk_pct)}%`;
    const fullText = hasFree
      ? (hasPct ? `disk ${Math.round(v.disk_free)}G free (${Math.round(v.disk_pct)}%)` : `disk ${Math.round(v.disk_free)}G free`)
      : `disk ${Math.round(v.disk_pct)}%`;
    parts.push({ key: "disk", text, fullText, level: metricLevel("disk", v.disk_pct, th) });
  }
  const net = extractNetRate(v);
  if (hp.stats.network && net !== null) {
    const rate = `↓${formatRate(net.rx)} ↑${formatRate(net.tx)}`;
    parts.push({ key: "network", text: rate, fullText: `network ${rate}`, level: "ok" });
  }
  if (hp.stats.ping && num(v.rtt_internet) !== null) {
    const ms = fmtNum(v.rtt_internet, 0);
    parts.push({ key: "ping", text: `P ${ms}ms`, fullText: `ping ${ms}ms`, level: metricLevel("ping", v.rtt_internet, th) });
  }

  const details = parts.map((p) => p.fullText).join(" · ");
  const suffix = host.fallback ? " (exec fallback)" : "";
  const tooltip = details
    ? `${host.id}${suffix}: ${details}`
    : (host.fallback ? `${host.id} (hub unreachable; live via exec)` : `${host.id} — click for details`);

  return {
    id: host.id,
    live: host.live,
    fallback: Boolean(host.fallback),
    parts,
    tooltip,
    level: worstLevel(parts.map((p) => p.level)),
  };
}
