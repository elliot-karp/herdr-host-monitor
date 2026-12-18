import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, props, theme, machines, openOverlay, closeOverlay, checking, shared, setShared, settings, window as appWindow } from "herdr";
import { num, fmtNum, formatAge, extractCpu, extractNetRate, formatRate, metricLevel, levelColor, worstLevel, DEFAULT_THRESHOLDS } from "./lib/format.js";
import { PROBE_CMD, parseProbeOutput, parseHubData, markHubHostsDown } from "./lib/probe.js";
import { recordSample, localSeriesForHost } from "./lib/history.js";
import {
  DEFAULT_STATS,
  STAT_KEYS,
  STAT_LABELS,
  REFRESH_CHOICES,
  RANGE_CHOICES,
  PANEL_SIZES,
  effectivePrefs,
  hostPrefs,
  toggleHostPlace,
  toggleHostStat,
  reorderHost,
  setAliasMapping,
  setThreshold,
  setRefreshSec,
  setPanelSize,
  suggestAliasMatch,
  probeTargets,
  resolveHosts,
  defaultBarHostId,
  formatBarHost,
} from "./lib/prefs.js";

const KEY_PREFS = "host-monitor.prefs";
const KEY_SNAP_MAIN = "host-monitor.snap.main";
const KEY_SNAP_SERIES = "host-monitor.snap.series";
const KEY_LOCAL_HIST = "host-monitor.hist.local";
const KEY_OPEN_OVERLAY = "host-monitor.openOverlay";
const SNAP_CHUNK_SIZE = 330000; // characters per chunk (well under 1 MiB per stored value)
const REFRESH_TICK_MS = 1000;
const BAR_CLEARANCE_PX = 36;
const EDGE_MARGIN_PX = 10;

const hold = (_e, cx) => cx.stop_propagation();

// --- Shared chunked storage helpers ---

function saveChunked(prefix, payload, chunkSize = SNAP_CHUNK_SIZE) {
  try {
    const str = JSON.stringify(payload);
    const n = Math.max(1, Math.ceil(str.length / chunkSize));
    const prevMeta = shared(`${prefix}.meta`);
    const prevN = num(prevMeta?.n) ?? 0;
    for (let k = 0; k < n; k++) {
      setShared(`${prefix}.${k}`, str.slice(k * chunkSize, (k + 1) * chunkSize));
    }
    setShared(`${prefix}.meta`, { n, at: Date.now() });
    for (let k = n; k < prevN; k++) {
      setShared(`${prefix}.${k}`, null);
    }
    return n;
  } catch {
    return 0;
  }
}

function loadChunked(prefix) {
  try {
    const meta = shared(`${prefix}.meta`);
    const n = num(meta?.n);
    if (!n || n <= 0) return null;
    let str = "";
    for (let k = 0; k < n; k++) {
      const part = shared(`${prefix}.${k}`);
      if (typeof part !== "string") return null;
      str += part;
    }
    return JSON.parse(str);
  } catch {
    return null;
  }
}

function anchoredPosition(width, height) {
  try {
    const w = appWindow();
    const winH = num(w?.height);
    if (winH && winH > height + BAR_CLEARANCE_PX) {
      return { x: EDGE_MARGIN_PX, y: Math.max(EDGE_MARGIN_PX, Math.round(winH - height - BAR_CLEARANCE_PX)) };
    }
  } catch {
    // Fall back to default placement if window() is unavailable
  }
  return { x: EDGE_MARGIN_PX, y: 80 };
}

// --- UI primitives ---

function rule(t) {
  return div().h(1).bg(t.border).flex_none();
}

function checkBox(on, t) {
  return div().size(13).rounded(3).border(1).border_color(on ? t.accent : t.input).bg(on ? t.accent : t.popover)
    .flex().items_center().justify_center().text_size(9).text_color(t.accent_foreground).child(on ? "✓" : "");
}

function progressBar(pct, color, t) {
  const clamped = Math.max(0, Math.min(100, num(pct) ?? 0));
  return h_flex().flex_1().min_w(40).h(5).rounded(3).overflow_hidden().bg(t.border)
    .when(clamped > 0, (e) => e.child(div().h_full().rounded(3).w(`${fmtNum(clamped, 1)}%`).bg(color)));
}

function sparklineView(label, pts, unit, color, t) {
  const vals = (pts ?? []).map((p) => num(Array.isArray(p) ? p[1] : p)).filter((v) => v !== null);
  if (vals.length < 2) return null;
  const maxBars = 24;
  const step = Math.max(1, Math.ceil(vals.length / maxBars));
  const sampled = [];
  for (let i = 0; i < vals.length; i += step) sampled.push(vals[i]);
  const lo = Math.min(...sampled);
  const hi = Math.max(...sampled);
  const span = hi - lo || 1;
  const last = sampled[sampled.length - 1];
  const barH = 16;

  return h_flex().gap(6).items_center()
    .child(div().w(40).flex_none().text_size(10).text_color(t.dim).child(label))
    .child(h_flex().flex_1().h(barH).gap(1).items_end()
      .children(sampled.map((v) => {
        const h = Math.max(2, Math.round(((v - lo) / span) * (barH - 2)) + 2);
        return div().flex_1().h(h).rounded(1).bg(color).opacity(0.75);
      })))
    .child(div().w(44).flex_none().text_right().text_size(10).text_color(t.muted).child(`${fmtNum(last)}${unit}`));
}

function meterRow(label, readout, pct, level, t, mono) {
  const color = levelColor(level, t);
  return h_flex().gap(8).items_center()
    .child(div().w(36).flex_none().text_size(11).text_color(t.muted).child(label))
    .child(progressBar(pct, color, t))
    .child(div().flex_none().min_w(52).text_right().whitespace_nowrap().font_family(mono).text_size(11)
      .text_color(level === "ok" ? t.foreground : color).child(readout));
}

function iconBtn(id, glyph, tip, t, onClick, active = false) {
  return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
    .when(active, (e) => e.bg(t.hover))
    .text_color(active ? t.foreground : t.dim)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(tip)
    .on_mouse_down("left", hold)
    .on_click(onClick)
    .child(div().text_size(12.5).child(glyph));
}

export default class HostMonitor extends View {
  init(initProps, cx) {
    const p = initProps ?? props() ?? {};
    this.data = null;
    this.seriesCache = {};
    this.seriesByHost = {};
    this.seriesGen = 0;
    this.probeHosts = {};
    this.localHistory = {};
    this.hubDown = false;
    this.hubError = null;
    this.loading = false;
    this.hours = 6;
    this.tab = p.initialTab === "settings" ? "settings" : "cards";
    this.lastFetchMs = 0;
    this.dragFrom = null;
    this.dragOver = null;

    this.hydrateFromCache(p);

    if (this.isPanel(p) && p.overlay) {
      setShared(KEY_OPEN_OVERLAY, p.overlay);
    }

    if (!checking()) {
      this.refresh(cx);
      cx.timer.every(REFRESH_TICK_MS, (next) => this.maybeRefresh(next));
      if (this.isPanel(p)) {
        cx.timer.every(5000, (next) => next.notify());
      }
    }
  }

  maybeRefresh(cx) {
    const intervalMs = this.prefs().refreshSec * 1000;
    if (Date.now() - this.lastFetchMs >= intervalMs) {
      this.refresh(cx);
    }
  }

  isPanel(p = props() ?? {}) {
    return Boolean(p.overlay || p.window || p.bigView);
  }

  hydrateFromCache(p = props() ?? {}) {
    const prefs = this.prefs();
    const mainSnap = loadChunked(KEY_SNAP_MAIN);
    if (mainSnap && (mainSnap.hubUrl ?? "") === prefs.hubUrl) {
      if (mainSnap.data) this.data = mainSnap.data;
      if (mainSnap.probeHosts && typeof mainSnap.probeHosts === "object") {
        this.probeHosts = mainSnap.probeHosts;
      }
      this.hubDown = Boolean(mainSnap.hubDown);
      this.lastFetchMs = num(mainSnap.at) ?? 0;
    }
    const histSnap = loadChunked(KEY_LOCAL_HIST);
    if (histSnap && typeof histSnap === "object") {
      this.localHistory = histSnap;
    }
    if (this.isPanel(p) && prefs.hubUrl) {
      const seriesSnap = loadChunked(KEY_SNAP_SERIES);
      if (seriesSnap && seriesSnap.hubUrl === prefs.hubUrl && seriesSnap.byHours && typeof seriesSnap.byHours === "object") {
        this.seriesCache = seriesSnap.byHours;
        this.seriesByHost = { ...(this.seriesCache[String(this.hours)] ?? {}) };
      }
    }
  }

  persistMainCache(hubUrl) {
    saveChunked(KEY_SNAP_MAIN, {
      hubUrl,
      at: this.lastFetchMs,
      data: this.data,
      probeHosts: this.probeHosts,
      hubDown: this.hubDown,
    });
  }

  persistSeriesCache(hubUrl) {
    saveChunked(KEY_SNAP_SERIES, {
      hubUrl,
      at: Date.now(),
      byHours: this.seriesCache,
    });
  }

  persistLocalHistory() {
    saveChunked(KEY_LOCAL_HIST, this.localHistory);
  }

  prefs() {
    return effectivePrefs(shared(KEY_PREFS), props() ?? {});
  }

  savePrefs(next, cx) {
    setShared(KEY_PREFS, next);
    cx.notify();
  }

  knownMachines() {
    try {
      return machines() ?? [];
    } catch {
      return [];
    }
  }

  allHosts(prefs = this.prefs()) {
    return resolveHosts(this.data?.hosts ?? {}, this.knownMachines(), prefs, this.probeHosts);
  }

  async runProbe(execOn, prevSample = null) {
    try {
      const opts = { timeout: 5000 };
      if (execOn !== null && execOn !== undefined) opts.on = execOn;
      const r = await exec("sh", ["-c", PROBE_CMD], opts);
      if (r.code !== 0) return null;
      return parseProbeOutput(r.stdout, prevSample, Date.now());
    } catch {
      return null;
    }
  }

  fetchSeriesLazy(cx) {
    const prefs = this.prefs();
    if (!this.isPanel() || this.tab !== "cards" || !prefs.hubUrl || this.hubDown || !this.data) return;
    const gen = ++this.seriesGen;
    const hours = this.hours;
    const visibleLive = this.allHosts(prefs)
      .filter((h) => h.live && !h.fallback && h.source === "hub" && hostPrefs(prefs, h.id, true).bigView)
      .slice(0, 6);
    if (!visibleLive.length) return;

    cx.spawn(async (later) => {
      for (const h of visibleLive) {
        if (gen !== this.seriesGen || this.tab !== "cards") break;
        try {
          const sr = await exec("curl", ["-sfS", "--max-time", "5", `${prefs.hubUrl}/data.json?hours=${hours}&host=${encodeURIComponent(h.id)}`]);
          if (gen !== this.seriesGen) break;
          if (sr.code === 0 && sr.stdout) {
            const sp = parseHubData(JSON.parse(sr.stdout));
            if (sp?.series) {
              this.seriesByHost[h.id] = sp.series;
              const bucket = { ...(this.seriesCache[String(hours)] ?? {}), [h.id]: sp.series };
              this.seriesCache[String(hours)] = bucket;
              this.persistSeriesCache(prefs.hubUrl);
              later.notify();
            }
          }
        } catch {
          // Keep previous series on transient error
        }
      }
    });
  }

  recordExecHistory(prefs) {
    const nowS = Math.floor(Date.now() / 1000);
    const hosts = this.allHosts(prefs);
    let changed = false;
    for (const h of hosts) {
      if (h.live && h.source === "exec") {
        this.localHistory = recordSample(this.localHistory, h.id, h.values, nowS);
        changed = true;
      }
    }
    if (changed) this.persistLocalHistory();
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    const p = props() ?? {};
    const panel = this.isPanel(p);

    cx.spawn(async (later) => {
      let shouldFetchSeries = false;
      try {
        const prefs = this.prefs();

        if (!prefs.hubUrl) {
          // Direct zero-setup exec mode: probe local + all ready hc machines
          this.data = null;
          this.hubDown = false;
          this.hubError = null;
          const targets = probeTargets(this.knownMachines(), this.probeHosts?.__local__?.hostname || "local")
            .filter((t) => t.ready);
          const nextProbes = {};
          await Promise.all(targets.map(async (t) => {
            const prev = this.probeHosts?.[t.key] ?? null;
            const res = await this.runProbe(t.execOn, prev);
            if (res) nextProbes[t.key] = res;
          }));
          this.probeHosts = nextProbes;
          this.lastFetchMs = Date.now();
          this.recordExecHistory(prefs);
          this.persistMainCache(prefs.hubUrl);
        } else {
          // Optional hub mode with automatic exec fallback
          const url = `${prefs.hubUrl}/data.json?hours=1`;
          let hubParsed = null;
          try {
            const r = await exec("curl", ["-sfS", "--max-time", "5", url]);
            if (r.code === 0 && r.stdout) {
              hubParsed = parseHubData(JSON.parse(r.stdout));
            } else {
              this.hubError = r.stderr || `curl exit ${r.code}`;
            }
          } catch (e) {
            this.hubError = String(e);
          }

          if (hubParsed) {
            this.data = hubParsed;
            this.hubDown = false;
            this.hubError = null;
            this.lastFetchMs = Date.now();

            const hostsWithoutProbe = resolveHosts(this.data.hosts, this.knownMachines(), prefs, {});
            const needProbe = hostsWithoutProbe.filter((h) => (!h.live || h.execOnly) && h.hcMachine && h.hcReady !== false);
            if (!needProbe.length) {
              this.probeHosts = {};
            }
            this.persistMainCache(prefs.hubUrl);
            later.notify();

            if (needProbe.length) {
              const nextProbes = {};
              await Promise.all(needProbe.map(async (h) => {
                const execOn = h.hcMachine === "__local__" ? null : h.hcMachine;
                const prev = this.probeHosts?.[h.hcMachine] ?? this.probeHosts?.[h.id] ?? null;
                const res = await this.runProbe(execOn, prev);
                if (res) nextProbes[h.hcMachine] = res;
              }));
              this.probeHosts = nextProbes;
              this.recordExecHistory(prefs);
              this.persistMainCache(prefs.hubUrl);
            }

            shouldFetchSeries = panel && this.tab === "cards";
          } else {
            this.hubDown = true;
            this.data = markHubHostsDown(this.data);
            const targets = probeTargets(this.knownMachines(), this.probeHosts?.__local__?.hostname || "local")
              .filter((t) => t.ready);
            const nextProbes = {};
            await Promise.all(targets.map(async (t) => {
              const prev = this.probeHosts?.[t.key] ?? null;
              const res = await this.runProbe(t.execOn, prev);
              if (res) nextProbes[t.key] = res;
            }));
            this.probeHosts = nextProbes;
            this.lastFetchMs = Date.now();
            this.recordExecHistory(prefs);
            this.persistMainCache(prefs.hubUrl);
          }
        }
      } finally {
        this.loading = false;
        later.notify();
      }
      if (shouldFetchSeries) {
        this.fetchSeriesLazy(later);
      }
    });
  }

  openPanel(initialTab = "cards", sizeOverride = null) {
    const p = props() ?? {};
    const prefs = this.prefs();
    const sizeKey = sizeOverride ?? prefs.panelSize;
    const { width, height } = PANEL_SIZES[sizeKey] ?? PANEL_SIZES.compact;
    const id = openOverlay({
      mod: "host-monitor",
      kind: "window",
      key: "host-monitor",
      width,
      height,
      at: anchoredPosition(width, height),
      props: { window: true, hubUrl: p.hubUrl, initialTab, panelSize: sizeKey },
    });
    if (id) setShared(KEY_OPEN_OVERLAY, id);
  }

  closePanel() {
    const p = props() ?? {};
    const id = p.overlay ?? shared(KEY_OPEN_OVERLAY);
    setShared(KEY_OPEN_OVERLAY, null);
    if (id) closeOverlay(id);
  }

  togglePanelSize(cx) {
    const prefs = this.prefs();
    const nextSize = prefs.panelSize === "expanded" ? "compact" : "expanded";
    this.savePrefs(setPanelSize(prefs, nextSize), cx);
    this.openPanel(this.tab, nextSize);
  }

  toggleFromBar(initialTab = "cards") {
    const existing = shared(KEY_OPEN_OVERLAY);
    if (existing && initialTab === "cards") {
      this.closePanel();
      return;
    }
    this.openPanel(initialTab);
  }

  renderBar(t) {
    const p = props() ?? {};
    const prefs = this.prefs();
    const hosts = this.allHosts(prefs);
    const defId = defaultBarHostId(hosts);
    const barHosts = hosts.filter((h) => hostPrefs(prefs, h.id, h.id === defId).bar && h.live);

    const trigger = h_flex().id("hm-bar-trigger").gap(14).items_center().min_w(0).overflow_hidden().cursor_pointer()
      .on_mouse_down("left", hold)
      .on_click(() => this.toggleFromBar("cards"));

    if (!barHosts.length) {
      const msg = this.loading ? "loading…" : "no data";
      trigger.child(div().whitespace_nowrap().text_color(this.hubDown ? (t.ansi3 ?? t.dim) : t.dim)
        .tooltip(this.hubError ?? "Host monitor — click to open")
        .child(msg));
    } else {
      barHosts.forEach((h) => {
        const fmt = formatBarHost(h, prefs);
        const dotColor = levelColor(fmt.level, t);
        const hostRow = h_flex().id(`hm-bar-host-${h.id}`).gap(8).items_center().flex_none()
          .tooltip(fmt.tooltip)
          .child(h_flex().gap(5).items_center().flex_none()
            .child(div().id(`hm-bar-dot-${h.id}`).size(6).rounded(3).bg(dotColor).flex_none())
            .child(div().whitespace_nowrap().text_color(t.foreground).font_medium().child(h.id)))
          .children(fmt.parts.map((part) => div().id(`hm-bar-stat-${h.id}-${part.key}`).whitespace_nowrap()
            .text_color(levelColor(part.level, t, true))
            .child(part.text)));
        if (h.fallback) {
          hostRow.child(div().text_size(9.5).text_color(t.ansi3 ?? t.dim).child("exec"));
        }
        trigger.child(hostRow);
      });
    }

    return h_flex().id("hm-root").size_full().px(10).gap(6).items_center().justify_start().overflow_hidden()
      .bg(t.chrome)
      .when(p.border !== false, (e) => e.border_t(1).border_color(t.border))
      .text_size(11).text_color(t.muted)
      .child(trigger)
      .child(div().id("hm-bar-settings").size(20).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
        .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Host monitor settings")
        .on_mouse_down("left", hold)
        .on_click(() => this.openPanel("settings"))
        .child(div().text_size(11).child("⚙")));
  }

  renderHostCard(host, prefs, t, mono) {
    const hp = hostPrefs(prefs, host.id, true);
    const v = host.values ?? {};
    const th = prefs.thresholds;
    const nowS = this.data?.now ?? Math.floor(Date.now() / 1000);
    const live = host.live;

    const loadLvl = metricLevel("load", v.load, th, host);
    const cpuVal = extractCpu(v);
    const cpuLvl = metricLevel("cpu", cpuVal, th);
    const memLvl = metricLevel("mem", v.mem, th);
    const diskLvl = metricLevel("disk", v.disk_pct, th);
    const pingLvl = metricLevel("ping", v.rtt_internet, th);
    const enabledLevels = [];
    if (hp.stats.load) enabledLevels.push(loadLvl);
    if (hp.stats.cpu) enabledLevels.push(cpuLvl);
    if (hp.stats.ram) enabledLevels.push(memLvl);
    if (hp.stats.disk) enabledLevels.push(diskLvl);
    if (hp.stats.ping) enabledLevels.push(pingLvl);
    const overall = live ? worstLevel(enabledLevels) : "ok";
    const dotColor = live ? levelColor(overall, t) : t.dim;

    const linkLabel = host.fallback
      ? "exec fallback"
      : host.link === "wifi"
        ? `Wi-Fi${num(v.signal) !== null ? ` · ${fmtNum(v.signal, 0)} dBm` : ""}`
        : host.link === "wired"
          ? "Wired"
          : (host.os || (host.isLocal ? "local" : "hc"));

    const card = v_flex().id(`hm-card-${host.id}`).flex_1().min_w(0).p(11).gap(7)
      .rounded(8).border_1().border_color(t.border).bg(t.surface)
      .opacity(live ? 1 : 0.55);

    const statusText = live
      ? linkLabel
      : (!host.online ? "offline" : host.seen ? `last seen ${formatAge(host.seen, nowS)}` : "offline");

    card.child(h_flex().gap(7).items_center()
      .child(div().id(`hm-card-dot-${host.id}`).size(7).rounded(4).bg(dotColor).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(host.id))
      .child(div().flex_none().text_size(10.5).text_color(t.dim).child(statusText)));

    if (!live) {
      const sub = host.seen ? `Offline · last seen ${formatAge(host.seen, nowS)}` : "Offline";
      return card.child(div().text_size(11).text_color(t.dim).child(sub));
    }

    // Meters
    const meters = v_flex().gap(5);
    if (hp.stats.load && num(v.load) !== null) {
      const cores = num(v.cores);
      const pct = cores ? (v.load / cores) * 100 : 0;
      const readout = cores ? `${fmtNum(v.load)} / ${Math.round(cores)}` : fmtNum(v.load);
      meters.child(meterRow("Load", readout, pct, loadLvl, t, mono));
    }
    if (hp.stats.cpu && cpuVal !== null) {
      meters.child(meterRow("CPU", `${fmtNum(cpuVal, 0)}%`, cpuVal, cpuLvl, t, mono));
    }
    if (hp.stats.ram && num(v.mem) !== null) {
      meters.child(meterRow("RAM", `${fmtNum(v.mem, 0)}%`, v.mem, memLvl, t, mono));
    }
    if (hp.stats.disk && (num(v.disk_pct) !== null || num(v.disk_free) !== null)) {
      const readout = num(v.disk_free) !== null
        ? `${fmtNum(v.disk_free, 0)} GB free (${fmtNum(v.disk_pct, 0)}%)`
        : `${fmtNum(v.disk_pct, 0)}%`;
      meters.child(meterRow("Disk", readout, v.disk_pct ?? 0, diskLvl, t, mono));
    }
    card.child(meters);

    // Network & ping block
    const netRate = extractNetRate(v);
    const hasPing = hp.stats.ping && (num(v.rtt_router) !== null || num(v.rtt_internet) !== null);
    const hasSpeed = hp.stats.network && (num(v.down) !== null || num(v.up) !== null);
    const hasRate = hp.stats.network && netRate !== null;

    if (hasPing || hasSpeed || hasRate) {
      const netBox = v_flex().gap(4).pt(5).border_t(1).border_color(t.border);
      if (hasRate) {
        netBox.child(h_flex().gap(8).items_center().text_size(11)
          .child(div().text_color(t.dim).child("Net"))
          .child(div().font_family(mono).text_color(t.foreground).child(`↓ ${formatRate(netRate.rx)}  ↑ ${formatRate(netRate.tx)}`)));
      }
      if (hasPing) {
        const rttR = num(v.rtt_router) !== null ? `${fmtNum(v.rtt_router)} ms` : "–";
        const rttI = num(v.rtt_internet) !== null ? `${fmtNum(v.rtt_internet)} ms` : "–";
        const lossI = num(v.loss_internet) > 0 ? ` (${fmtNum(v.loss_internet)}% loss)` : "";
        netBox.child(h_flex().gap(10).items_center().text_size(11)
          .child(div().text_color(t.dim).child(`Router ${rttR}`))
          .child(div().text_color(levelColor(pingLvl, t, true)).child(`Internet ${rttI}${lossI}`)));
      }
      if (hasSpeed) {
        const down = num(v.down) !== null ? `↓ ${fmtNum(v.down, 0)}` : "↓ –";
        const up = num(v.up) !== null ? `↑ ${fmtNum(v.up, 0)}` : "↑ –";
        const ageStr = host.speed_at ? ` · ${formatAge(host.speed_at, nowS)}` : "";
        netBox.child(h_flex().gap(8).items_center().text_size(10.5).text_color(t.dim)
          .child(div().child(`Speed ${down} / ${up} Mbps${ageStr}`)));
      }
      card.child(netBox);
    }

    // Sparklines: hub series when connected to hub, otherwise local rolling history
    const series = (host.source === "hub" && this.seriesByHost[host.id])
      ? this.seriesByHost[host.id]
      : localSeriesForHost(this.localHistory, host.id, this.hours, nowS);
    const sparks = [];
    if (hp.stats.load && series.load) sparks.push(sparklineView("Load", series.load, "", t.accent ?? t.ansi4, t));
    if (hp.stats.cpu && (series.cpu || series.cpu_pct)) sparks.push(sparklineView("CPU", series.cpu ?? series.cpu_pct, "%", t.ansi5 ?? t.accent, t));
    if (hp.stats.ram && series.mem) sparks.push(sparklineView("RAM", series.mem, "%", t.ansi2 ?? t.accent, t));
    if (hp.stats.disk && series.disk_pct) sparks.push(sparklineView("Disk", series.disk_pct, "%", t.ansi3 ?? t.accent, t));
    if (hp.stats.ping && (series.rtt_router || this.data?.spark?.[host.id])) {
      sparks.push(sparklineView("Ping", series.rtt_router ?? this.data.spark[host.id], "ms", t.ansi6 ?? t.accent, t));
    }
    const validSparks = sparks.filter(Boolean);
    if (validSparks.length) {
      card.child(v_flex().gap(4).pt(5).border_t(1).border_color(t.border).children(validSparks));
    }

    return card;
  }

  renderSettings(t, cx) {
    const prefs = this.prefs();
    const hosts = this.allHosts(prefs);
    const orderedIds = hosts.map((h) => h.id);
    const defId = defaultBarHostId(hosts);
    const hubNames = Object.keys(this.data?.hosts ?? {}).sort();
    const hcList = this.knownMachines().filter((m) => m && m.name && !m.temporary);
    const dragFromIdx = this.dragFrom ? orderedIds.indexOf(this.dragFrom) : -1;

    const body = v_flex().id("hm-settings-body").flex_1().min_h(0).overflow_y_scrollbar().p(12).gap(10)
      .text_size(12).text_color(t.foreground)
      .on_mouse_up("left", (_e, c) => {
        if (this.dragFrom !== null) {
          this.dragFrom = null;
          this.dragOver = null;
          c.notify();
        }
      });

    // Back header
    body.child(h_flex().gap(6).items_center().h(24)
      .child(iconBtn("hm-back", "←", "Back to hosts", t, (_e, c) => {
        this.tab = "cards";
        c.notify();
        this.fetchSeriesLazy(c);
      }))
      .child(div().font_semibold().child("Settings"))
      .child(div().flex_1())
      .child(div().text_size(10.5).text_color(t.dim).child("Drag rows to reorder")));

    // Column headers: Bar (left) / Panel (right)
    body.child(h_flex().items_center().text_size(11).text_color(t.dim).px(4)
      .child(div().child("Bar"))
      .child(div().flex_1())
      .child(div().child("Panel")));

    // Per-host rows with drag-and-drop reordering + indented stat checkboxes
    const hostList = v_flex().gap(2);
    hosts.forEach((h, idx) => {
      const hp = hostPrefs(prefs, h.id, h.id === defId);
      const badge = h.hcMachine && h.hcMachine !== "__local__" && h.hcMachine !== h.id
        ? ` (${h.hcMachine})`
        : (h.isLocal ? " (local)" : "");
      const isDragging = this.dragFrom === h.id;
      const isDropTarget = this.dragFrom !== null && this.dragOver === h.id && this.dragFrom !== h.id;

      const hostBlock = v_flex().id(`hm-set-host-${h.id}`).relative().rounded(5)
        .opacity(isDragging ? 0.45 : 1)
        .when(isDropTarget, (el) => el.child(
          div().absolute().left(4).right(4).h(2).rounded(1).bg(t.accent)
            .when(dragFromIdx < idx, (line) => line.bottom(0))
            .when(dragFromIdx > idx, (line) => line.top(0)),
        ))
        .on_mouse_move((_e, c) => {
          if (this.dragFrom !== null && this.dragOver !== h.id) {
            this.dragOver = h.id;
            c.notify();
          }
        })
        .on_mouse_up("left", (_e, c) => {
          if (this.dragFrom !== null) {
            const from = this.dragFrom;
            const over = this.dragOver;
            this.dragFrom = null;
            this.dragOver = null;
            if (over === h.id && from !== h.id) {
              this.savePrefs(reorderHost(this.prefs(), orderedIds, from, h.id), c);
            } else {
              c.notify();
            }
          }
        });

      const headRow = h_flex().items_center().py(4).px(4).gap(7).rounded(4).hover((s) => s.bg(t.hover))
        // Drag handle (stops window drag, initiates row reorder)
        .child(div().id(`hm-drag-${h.id}`).px(2).cursor_pointer().text_size(11).text_color(t.dim)
          .hover((s) => s.text_color(t.foreground))
          .tooltip("Drag to reorder")
          .on_mouse_down("left", (_e, c) => {
            c.stop_propagation();
            this.dragFrom = h.id;
            this.dragOver = h.id;
            c.notify();
          })
          .child("⋮⋮"))
        // Bar checkbox (stops drag so clicking checkbox toggles cleanly)
        .child(div().id(`hm-set-bar-${h.id}`).cursor_pointer()
          .on_mouse_down("left", hold)
          .on_click((_e, c) => this.savePrefs(toggleHostPlace(this.prefs(), h.id, "bar", hp.bar), c))
          .child(checkBox(hp.bar, t)))
        // Host name (also draggable to reorder; click toggles bar if not dragged)
        .child(div().id(`hm-set-label-${h.id}`).flex_1().min_w(0).truncate().cursor_pointer()
          .text_color(h.live ? t.foreground : t.dim)
          .on_mouse_down("left", (_e, c) => {
            c.stop_propagation();
            this.dragFrom = h.id;
            this.dragOver = h.id;
            c.notify();
          })
          .child(`${h.id}${badge}`))
        // Panel visibility checkbox
        .child(div().id(`hm-set-big-${h.id}`).w(40).flex_none().flex().justify_end().items_center().cursor_pointer()
          .on_mouse_down("left", hold)
          .on_click((_e, c) => this.savePrefs(toggleHostPlace(this.prefs(), h.id, "bigView", hp.bigView), c))
          .child(checkBox(hp.bigView, t)));

      hostBlock.child(headRow);

      // Indented stat checkboxes
      const visibleStats = prefs.hubUrl ? STAT_KEYS : STAT_KEYS.filter((sk) => sk !== "ping");
      const statRow = h_flex().pl(34).py(2).gap(10).flex_wrap()
        .children(visibleStats.map((sk) => h_flex().id(`hm-set-stat-${h.id}-${sk}`).gap(5).items_center().cursor_pointer()
          .on_mouse_down("left", hold)
          .on_click((_e, c) => this.savePrefs(toggleHostStat(this.prefs(), h.id, sk, hp.stats[sk]), c))
          .child(checkBox(hp.stats[sk], t))
          .child(div().text_size(11).text_color(hp.bar || hp.bigView ? t.muted : t.dim).child(STAT_LABELS[sk]))));
      hostBlock.child(statRow);

      hostList.child(hostBlock);
    });
    body.child(hostList);

    // Optional hub alias matching section (only shown when a hub is active)
    const aliasCandidates = hcList.filter((m) => !hubNames.includes(m.name));
    if (prefs.hubUrl && aliasCandidates.length && hubNames.length) {
      body.child(rule(t));
      const aliasSec = v_flex().gap(6)
        .child(div().font_semibold().text_size(11.5).child("Machine aliases → hub hosts"))
        .child(div().text_size(10.5).text_color(t.dim).child("Click a machine to cycle its hub match."));
      const options = [...hubNames, ""];
      for (const m of aliasCandidates) {
        const cur = Object.prototype.hasOwnProperty.call(prefs.aliases, m.name)
          ? prefs.aliases[m.name]
          : (suggestAliasMatch(m.name, hubNames) ?? "");
        const nextIdx = (options.indexOf(cur) + 1) % options.length;
        const nextTarget = options[nextIdx];
        aliasSec.child(h_flex().id(`hm-alias-${m.name}`).gap(8).items_center().py(3).px(6).rounded(4).cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", hold)
          .on_click((_e, c) => this.savePrefs(setAliasMapping(this.prefs(), m.name, nextTarget), c))
          .child(div().text_color(t.foreground).child(m.name))
          .child(div().text_color(t.dim).child("→"))
          .child(div().px(6).py(2).rounded(4).bg(t.surface).border_1().border_color(t.border).text_size(11)
            .text_color(cur ? t.accent : t.dim).child(cur || "(none / exec only)")));
      }
      body.child(aliasSec);
    }

    // Global settings: refresh interval + thresholds
    body.child(rule(t));
    body.child(h_flex().gap(6).items_center().flex_wrap()
      .child(div().flex_1().font_semibold().text_size(11.5).child("Refresh"))
      .children(REFRESH_CHOICES.map((sec) => div().id(`hm-refresh-${sec}`).px(7).py(2).rounded(5).cursor_pointer()
        .border_1().border_color(prefs.refreshSec === sec ? t.accent : t.border)
        .bg(prefs.refreshSec === sec ? t.hover : t.surface)
        .text_size(11).text_color(prefs.refreshSec === sec ? t.foreground : t.muted)
        .on_mouse_down("left", hold)
        .on_click((_e, c) => this.savePrefs(setRefreshSec(this.prefs(), sec), c))
        .child(`${sec}s`))));

    const thBox = v_flex().gap(4)
      .child(h_flex().items_center()
        .child(div().flex_1().font_semibold().text_size(11.5).child("Thresholds (warn / alert)"))
        .child(div().id("hm-reset-th").px(6).py(2).rounded(4).cursor_pointer().text_size(10.5).text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", hold)
          .on_click((_e, c) => this.savePrefs({ ...this.prefs(), thresholds: DEFAULT_THRESHOLDS }, c))
          .child("Reset")));

    const thMetrics = [
      ["load", "Load (% cores)", "%", 5],
      ["cpu", "CPU", "%", 5],
      ["mem", "RAM", "%", 5],
      ["disk", "Disk", "%", 5],
    ];
    if (prefs.hubUrl) thMetrics.push(["ping", "Internet ping", "ms", 10]);

    for (const [key, label, unit, step] of thMetrics) {
      const cur = prefs.thresholds[key];
      thBox.child(h_flex().gap(6).items_center().py(2)
        .child(div().flex_1().text_size(11).text_color(t.muted).child(label))
        .child(h_flex().gap(3).items_center()
          .child(div().text_size(10).text_color(t.ansi3 ?? t.done).child("W"))
          .child(div().id(`hm-th-${key}-warn-dec`).px(5).rounded(3).bg(t.surface).cursor_pointer().on_mouse_down("left", hold)
            .on_click((_e, c) => this.savePrefs(setThreshold(this.prefs(), key, "warn", cur.warn - step), c)).child("−"))
          .child(div().w(36).text_center().text_size(11).child(`${cur.warn}${unit}`))
          .child(div().id(`hm-th-${key}-warn-inc`).px(5).rounded(3).bg(t.surface).cursor_pointer().on_mouse_down("left", hold)
            .on_click((_e, c) => this.savePrefs(setThreshold(this.prefs(), key, "warn", cur.warn + step), c)).child("+")))
        .child(h_flex().gap(3).items_center()
          .child(div().text_size(10).text_color(t.ansi1 ?? t.blocked).child("A"))
          .child(div().id(`hm-th-${key}-alert-dec`).px(5).rounded(3).bg(t.surface).cursor_pointer().on_mouse_down("left", hold)
            .on_click((_e, c) => this.savePrefs(setThreshold(this.prefs(), key, "alert", cur.alert - step), c)).child("−"))
          .child(div().w(36).text_center().text_size(11).child(`${cur.alert}${unit}`))
          .child(div().id(`hm-th-${key}-alert-inc`).px(5).rounded(3).bg(t.surface).cursor_pointer().on_mouse_down("left", hold)
            .on_click((_e, c) => this.savePrefs(setThreshold(this.prefs(), key, "alert", cur.alert + step), c)).child("+"))));
    }
    body.child(thBox);

    return body;
  }

  renderPanel(t, cx) {
    const prefs = this.prefs();
    const hosts = this.allHosts(prefs);
    const mono = settings().font_family ?? "JetBrains Mono";
    const expanded = prefs.panelSize === "expanded";
    const liveCount = hosts.filter((h) => h.live).length;

    const verdict = this.data?.verdict;
    const verdictOk = prefs.hubUrl ? (!this.hubDown && (verdict ? verdict.ok : true)) : liveCount > 0;
    const verdictText = prefs.hubUrl
      ? (this.hubDown ? "Hub unreachable (exec)" : (verdict?.text || (this.loading ? "Loading…" : "Connected")))
      : (this.loading && !liveCount ? "Loading…" : `${liveCount} ${liveCount === 1 ? "host" : "hosts"} live`);

    const updatedText = this.lastFetchMs > 0
      ? `updated ${formatAge(Math.floor(this.lastFetchMs / 1000))}`
      : (this.loading ? "updating…" : "");

    const rangePills = h_flex().gap(2).p(2).rounded(6).bg(t.surface).border_1().border_color(t.border)
      .children(RANGE_CHOICES.map((r) => div().id(`hm-range-${r.hours}`).px(6).py(1).rounded(4).cursor_pointer()
        .when(this.hours === r.hours, (el) => el.bg(t.hover))
        .text_size(10.5).text_color(this.hours === r.hours ? t.foreground : t.muted)
        .on_mouse_down("left", hold)
        .on_click((_ev, c) => {
          if (this.hours !== r.hours) {
            this.hours = r.hours;
            this.seriesByHost = { ...(this.seriesCache[String(this.hours)] ?? {}) };
            c.notify();
            this.fetchSeriesLazy(c);
          }
        })
        .child(r.label)));

    // Draggable header: no stop_propagation on header background, so grabbing anywhere empty drags the window!
    const header = h_flex().id("hm-win-header").h(36).flex_none().pl(12).pr(8).gap(6).items_center()
      .border_b(1).border_color(t.border)
      .child(div().flex_none().text_size(12.5).font_semibold().text_color(t.foreground).child("Host monitor"))
      .child(h_flex().gap(5).px(7).py(2).rounded(999).bg(t.surface).border_1().border_color(t.border).items_center()
        .child(div().size(6).rounded(3).bg(verdictOk ? (t.ansi2 ?? t.working) : (t.ansi1 ?? t.blocked)))
        .child(div().text_size(10).text_color(t.muted).child(verdictText)))
      .when(expanded && Boolean(updatedText), (e) => e.child(div().id("hm-updated-at").flex_none().text_size(10).text_color(t.dim).child(updatedText)))
      .child(div().flex_1())
      .when(expanded && this.tab === "cards", (e) => e.child(rangePills))
      .child(iconBtn("hm-win-refresh", "↻", "Refresh now", t, (_ev, c) => this.refresh(c)))
      .child(iconBtn("hm-win-settings", "⚙", "Settings", t, (_ev, c) => {
        this.tab = this.tab === "settings" ? "cards" : "settings";
        c.notify();
        if (this.tab === "cards") this.fetchSeriesLazy(c);
      }, this.tab === "settings"))
      .child(iconBtn(
        "hm-win-size",
        expanded ? "↙" : "↗",
        expanded ? "Compact view" : "Expand size",
        t,
        (_ev, c) => this.togglePanelSize(c),
      ))
      .child(iconBtn("hm-win-close", "×", "Close", t, () => this.closePanel()));

    const root = v_flex().size_full().bg(t.popover).child(header);
    if (this.tab === "settings") {
      return root.child(this.renderSettings(t, cx));
    }

    const scroll = v_flex().id("hm-cards-body").flex_1().min_h(0).overflow_y_scrollbar().p(10).gap(8);

    // Compact mode sub-bar with updated timestamp + range selector
    if (!expanded) {
      scroll.child(h_flex().items_center().px(2)
        .child(div().text_size(10.5).text_color(t.dim).child(updatedText || " "))
        .child(div().flex_1())
        .child(rangePills));
    }

    // Optional hub warnings strip
    const warnings = verdict?.warnings ?? [];
    if (warnings.length) {
      scroll.child(h_flex().gap(6).flex_wrap()
        .children(warnings.map((w, i) => h_flex().id(`hm-warn-${i}`).gap(4).px(8).py(3).rounded(999)
          .bg(t.surface).border_1().border_color(t.border).items_center()
          .child(div().text_size(10.5).text_color(t.ansi3 ?? t.done).child("▲"))
          .child(div().text_size(11).text_color(t.muted).child(w)))));
    }

    const visibleHosts = hosts.filter((h) => hostPrefs(prefs, h.id, true).bigView);
    if (!visibleHosts.length) {
      scroll.child(div().p(12).text_size(12).text_color(t.muted)
        .child(this.hubDown ? "No data — hub unreachable and no hosts responded." : "No hosts enabled. Open Settings (⚙) to pick hosts."));
    } else if (!expanded) {
      // Compact 1-column stack (usage-limits style)
      for (const h of visibleHosts) {
        scroll.child(this.renderHostCard(h, prefs, t, mono));
      }
    } else {
      // Expanded 2-column grid
      for (let i = 0; i < visibleHosts.length; i += 2) {
        const pair = visibleHosts.slice(i, i + 2);
        const row = h_flex().gap(10).items_stretch()
          .children(pair.map((h) => this.renderHostCard(h, prefs, t, mono)));
        if (pair.length === 1) row.child(div().flex_1());
        scroll.child(row);
      }
    }

    return root.child(scroll);
  }

  render(cx) {
    const p = props() ?? {};
    const t = theme();
    if (this.isPanel(p)) return this.renderPanel(t, cx);
    return this.renderBar(t);
  }
}
