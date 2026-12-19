import { View, div } from "gpui-kit";
import { h_flex, v_flex, Popover } from "gpui-base";
import { exec, props, theme, machines, openOverlay, closeOverlay, checking, shared, setShared, settings } from "herdr";
import { num, fmtNum, formatAge, extractCpu, extractNetRate, formatRate, metricLevel, levelColor, worstLevel, DEFAULT_THRESHOLDS } from "./lib/format.js";
import { PROBE_CMD, parseProbeOutput, parseHubData, markHubHostsDown } from "./lib/probe.js";
import { recordSample, localSeriesForHost } from "./lib/history.js";
import {
  STAT_KEYS,
  STAT_LABELS,
  REFRESH_CHOICES,
  RANGE_CHOICES,
  PANEL_MIN_W,
  PANEL_MAX_W,
  PANEL_MIN_H,
  PANEL_MAX_H,
  PANEL_SIZES,
  effectivePrefs,
  hostPrefs,
  toggleHostPlace,
  toggleHostStat,
  reorderHost,
  setAliasMapping,
  setThreshold,
  setRefreshSec,
  setSourceMode,
  setPanelDimensions,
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
const KEY_DETACHED_ID = "host-monitor.detachedId";
const SNAP_CHUNK_SIZE = 330000; // characters per chunk (well under 1 MiB per stored value)
const REFRESH_TICK_MS = 1000;
const PROBE_TIMEOUT_MS = 8000;
const PROBE_MAX_MISSES = 2;
const DETACH_DRAG_PX = 8;
const PANEL_OPEN_DELAY_MS = 150;
const PANEL_CLOSE_DELAY_MS = 300;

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
  const bars = sampled.slice(-maxBars);
  const padCount = Math.max(0, maxBars - bars.length);
  const last = bars[bars.length - 1];
  const barH = 16;

  // Percentage metrics scale on 0..100 so flat/nearly-flat readings (e.g. 81% disk)
  // render at their real proportion instead of a 100% cliff or 2px flat line.
  let lo;
  let hi;
  if (unit === "%") {
    lo = 0;
    hi = 100;
  } else {
    const minV = Math.min(...bars);
    const maxV = Math.max(...bars);
    lo = Math.min(0, minV);
    hi = Math.max(maxV, lo + 1);
  }
  const span = hi - lo || 1;

  const slots = [];
  for (let i = 0; i < padCount; i++) {
    slots.push(div().flex_1().h(2).rounded(1).bg(t.border).opacity(0.45));
  }
  for (const v of bars) {
    const h = Math.max(2, Math.round(((v - lo) / span) * (barH - 2)) + 2);
    slots.push(div().flex_1().h(h).rounded(1).bg(color).opacity(0.8));
  }

  return h_flex().gap(6).items_center()
    .child(div().w(40).flex_none().text_size(10).text_color(t.dim).child(label))
    .child(h_flex().flex_1().h(barH).gap(2).items_end().children(slots))
    .child(div().w(44).flex_none().text_right().text_size(10).text_color(t.muted).child(`${fmtNum(last)}${unit}`));
}

function meterRow(label, readout, pct, level, t, mono) {
  const color = levelColor(level, t);
  return h_flex().gap(8).items_center().min_w(0)
    .child(div().w(34).flex_none().text_size(11).text_color(t.muted).child(label))
    .child(progressBar(pct, color, t))
    .child(div().w(74).flex_none().text_right().whitespace_nowrap().font_family(mono).text_size(11)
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
    this.popoverOpen = false;
    this.popoverPinned = false;
    this.hoveringBar = false;
    this.hoveringPanel = false;
    this.hoverGen = 0;
    this.lastFetchMs = 0;
    this.dragFrom = null;
    this.dragOver = null;
    this.headerDragStart = null;
    this.resizing = null;
    this.liveW = null;
    this.liveH = null;

    this.hydrateFromCache(p);

    if (!checking()) {
      this.refresh(cx);
      cx.timer.every(REFRESH_TICK_MS, (next) => this.maybeRefresh(next));
      cx.timer.every(5000, (next) => {
        if (this.popoverOpen || this.isDetached(props() ?? {})) next.notify();
      });
    }
  }

  maybeRefresh(cx) {
    const intervalMs = this.prefs().refreshSec * 1000;
    if (Date.now() - this.lastFetchMs >= intervalMs) {
      this.refresh(cx);
    }
  }

  isDetached(p = props() ?? {}) {
    return Boolean(p.overlay || p.window);
  }

  panelShowing(p = props() ?? {}) {
    return this.isDetached(p) || this.popoverOpen;
  }

  hydrateFromCache(p = props() ?? {}) {
    const prefs = this.prefs();
    const hub = prefs.activeHubUrl;
    const mainSnap = loadChunked(KEY_SNAP_MAIN);
    if (mainSnap && (mainSnap.hubUrl ?? "") === hub) {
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
    if (hub) {
      const seriesSnap = loadChunked(KEY_SNAP_SERIES);
      if (seriesSnap && seriesSnap.hubUrl === hub && seriesSnap.byHours && typeof seriesSnap.byHours === "object") {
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
      const opts = { timeout: PROBE_TIMEOUT_MS };
      if (execOn !== null && execOn !== undefined) opts.on = execOn;
      const r = await exec("sh", ["-c", PROBE_CMD], opts);
      if (r.code !== 0) return null;
      return parseProbeOutput(r.stdout, prevSample, Date.now());
    } catch {
      return null;
    }
  }

  async probeAllTargets(targets) {
    const nextProbes = {};
    await Promise.all(targets.map(async (t) => {
      const prev = this.probeHosts?.[t.key] ?? null;
      const res = t.ready ? await this.runProbe(t.execOn, prev) : null;
      if (res) {
        nextProbes[t.key] = { ...res, misses: 0 };
      } else if (prev && (prev.misses ?? 0) < PROBE_MAX_MISSES) {
        nextProbes[t.key] = { ...prev, misses: (prev.misses ?? 0) + 1 };
      }
    }));
    return nextProbes;
  }

  fetchSeriesLazy(cx) {
    const prefs = this.prefs();
    const hub = prefs.activeHubUrl;
    if (!this.panelShowing() || this.tab !== "cards" || !hub || this.hubDown || !this.data) return;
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
          const sr = await exec("curl", ["-sfS", "--max-time", "5", `${hub}/data.json?hours=${hours}&host=${encodeURIComponent(h.id)}`]);
          if (gen !== this.seriesGen) break;
          if (sr.code === 0 && sr.stdout) {
            const sp = parseHubData(JSON.parse(sr.stdout));
            if (sp?.series) {
              this.seriesByHost[h.id] = sp.series;
              const bucket = { ...(this.seriesCache[String(hours)] ?? {}), [h.id]: sp.series };
              this.seriesCache[String(hours)] = bucket;
              this.persistSeriesCache(hub);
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

    cx.spawn(async (later) => {
      let shouldFetchSeries = false;
      try {
        const prefs = this.prefs();
        const hub = prefs.activeHubUrl;

        if (!hub) {
          this.data = null;
          this.hubDown = false;
          this.hubError = null;
          const targets = probeTargets(this.knownMachines(), this.probeHosts?.__local__?.hostname || "local");
          this.probeHosts = await this.probeAllTargets(targets);
          this.lastFetchMs = Date.now();
          this.recordExecHistory(prefs);
          this.persistMainCache("");
        } else {
          const url = `${hub}/data.json?hours=1`;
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
            this.persistMainCache(hub);
            later.notify();

            if (needProbe.length) {
              const nextProbes = {};
              await Promise.all(needProbe.map(async (h) => {
                const execOn = h.hcMachine === "__local__" ? null : h.hcMachine;
                const prev = this.probeHosts?.[h.hcMachine] ?? this.probeHosts?.[h.id] ?? null;
                const res = await this.runProbe(execOn, prev);
                if (res) {
                  nextProbes[h.hcMachine] = { ...res, misses: 0 };
                } else if (prev && (prev.misses ?? 0) < PROBE_MAX_MISSES) {
                  nextProbes[h.hcMachine] = { ...prev, misses: (prev.misses ?? 0) + 1 };
                }
              }));
              this.probeHosts = nextProbes;
              this.recordExecHistory(prefs);
              this.persistMainCache(hub);
            }

            shouldFetchSeries = this.panelShowing() && this.tab === "cards";
          } else {
            this.hubDown = true;
            this.data = markHubHostsDown(this.data);
            const targets = probeTargets(this.knownMachines(), this.probeHosts?.__local__?.hostname || "local");
            this.probeHosts = await this.probeAllTargets(targets);
            this.lastFetchMs = Date.now();
            this.recordExecHistory(prefs);
            this.persistMainCache(hub);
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

  currentDims(prefs = this.prefs(), detached = false) {
    const p = props() ?? {};
    const preset = PANEL_SIZES[prefs.panelSize] ?? PANEL_SIZES.compact;
    const baseW = prefs.panelW ?? preset.width;
    const width = this.liveW ?? (detached ? (p.popoutW ?? Math.min(PANEL_MAX_W, Math.max(baseW + 120, 720))) : baseW);
    const height = this.liveH ?? prefs.panelH ?? preset.height;
    return { width, height };
  }

  detachToWindow(atPos, cx, initialTab = null) {
    const p = props() ?? {};
    const prefs = this.prefs();
    const { width, height } = this.currentDims(prefs, false);
    if (this.liveW !== null || this.liveH !== null) {
      setShared(KEY_PREFS, setPanelDimensions(prefs, width, height));
      this.liveW = null;
      this.liveH = null;
    }
    const popoutW = Math.min(PANEL_MAX_W, Math.max(width + 120, 720));
    this.headerDragStart = null;
    const prevId = shared(KEY_DETACHED_ID);
    if (prevId) closeOverlay(prevId);
    const at = atPos
      ? { x: Math.max(8, Math.round(atPos.x)), y: Math.max(8, Math.round(atPos.y)) }
      : undefined;
    // Omit width/height + use frame:"none" so the window sizes natively to our shell
    // and resizes live at 60fps without ever closing/reopening.
    const id = openOverlay({
      mod: "host-monitor",
      kind: "window",
      frame: "none",
      at,
      props: { window: true, hubUrl: p.hubUrl, initialTab: initialTab ?? this.tab, popoutW },
    });
    setShared(KEY_DETACHED_ID, id ?? null);
    this.popoverOpen = false;
    this.popoverPinned = false;
    cx.notify();
  }

  finishResize(cx) {
    if (!this.resizing) return;
    const finalW = this.liveW;
    const finalH = this.liveH;
    this.resizing = null;
    if (finalW !== null && finalH !== null) {
      const clampedW = Math.max(PANEL_MIN_W, Math.min(PANEL_MAX_W, Math.round(finalW)));
      const clampedH = Math.max(PANEL_MIN_H, Math.min(PANEL_MAX_H, Math.round(finalH)));
      this.liveW = null;
      this.liveH = null;
      setShared(KEY_PREFS, setPanelDimensions(this.prefs(), clampedW, clampedH));
    }
    cx.notify();
  }

  onHoverBar(on, cx) {
    this.hoveringBar = on;
    const gen = ++this.hoverGen;
    if (on) {
      if (!this.popoverOpen) {
        cx.timer.after(PANEL_OPEN_DELAY_MS, (c) => {
          if (this.hoverGen === gen && this.hoveringBar && !this.popoverOpen) {
            this.popoverOpen = true;
            this.popoverPinned = false;
            this.tab = "cards";
            this.fetchSeriesLazy(c);
            c.notify();
          }
        });
      }
    } else if (this.popoverOpen && !this.popoverPinned) {
      cx.timer.after(PANEL_CLOSE_DELAY_MS, (c) => {
        if (this.hoverGen === gen && !this.hoveringBar && !this.hoveringPanel && !this.popoverPinned && !this.resizing) {
          this.popoverOpen = false;
          c.notify();
        }
      });
    }
  }

  onHoverPanel(on, cx) {
    this.hoveringPanel = on;
    const gen = ++this.hoverGen;
    if (!on && this.popoverOpen && !this.popoverPinned) {
      cx.timer.after(PANEL_CLOSE_DELAY_MS, (c) => {
        if (this.hoverGen === gen && !this.hoveringBar && !this.hoveringPanel && !this.popoverPinned && !this.resizing) {
          this.popoverOpen = false;
          c.notify();
        }
      });
    }
  }

  renderBar(t, cx) {
    const p = props() ?? {};
    const prefs = this.prefs();
    const hosts = this.allHosts(prefs);
    const defId = defaultBarHostId(hosts);
    const barHosts = hosts.filter((h) => hostPrefs(prefs, h.id, h.id === defId).bar && h.live);

    const trigger = h_flex().id("hm-bar-trigger").gap(14).items_center().min_w(0).overflow_hidden().cursor_pointer()
      .on_hover((on, c) => this.onHoverBar(on, c));

    if (!barHosts.length) {
      const msg = this.loading ? "loading…" : "no data";
      trigger.child(div().whitespace_nowrap().text_color(this.hubDown ? (t.ansi3 ?? t.dim) : t.dim)
        .tooltip(this.hubError ?? "Host monitor")
        .child(msg));
    } else {
      barHosts.forEach((h, i) => {
        if (i > 0) {
          trigger.child(div().w(1).h(12).bg(t.border).flex_none());
        }
        const fmt = formatBarHost(h, prefs);
        const dotColor = levelColor(fmt.level, t);
        const hostRow = h_flex().id(`hm-bar-host-${h.id}`).gap(7).items_center().flex_none()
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

    const popover = Popover.new("hm-popover")
      .anchor("bottom_left")
      .open(this.popoverOpen)
      .overlay_closable(true)
      .on_open_change((open, c) => {
        if (!open && this.hoveringBar && !this.popoverPinned) {
          // Clicking the bar while hovered keeps the popover pinned right in place
          this.popoverPinned = true;
          this.popoverOpen = true;
          c.notify();
          return;
        }
        this.popoverOpen = open;
        this.popoverPinned = open;
        if (open) {
          this.tab = "cards";
          this.fetchSeriesLazy(c);
        } else {
          this.hoveringPanel = false;
        }
        c.notify();
      })
      .trigger(trigger)
      .content(this.renderPanel(t, cx, false));

    return h_flex().id("hm-root").size_full().px(10).gap(6).items_center().justify_start().overflow_hidden()
      .bg(t.chrome)
      .when(p.border !== false, (e) => e.border_t(1).border_color(t.border))
      .text_size(11).text_color(t.muted)
      .child(div().flex_1().min_w(0).overflow_hidden().child(popover));
  }

  renderHostCard(host, prefs, t, mono, cardW) {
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

    const card = v_flex().id(`hm-card-${host.id}`).w(cardW).flex_none().overflow_hidden().p(11).gap(7)
      .rounded(8).border_1().border_color(t.border).bg(t.surface)
      .opacity(live ? 1 : 0.55);

    const statusText = live
      ? linkLabel
      : (!host.online ? "offline" : host.seen ? `last seen ${formatAge(host.seen, nowS)}` : "offline");

    card.child(h_flex().gap(7).items_center().min_w(0)
      .child(div().id(`hm-card-dot-${host.id}`).size(7).rounded(4).bg(dotColor).flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(host.id))
      .child(div().flex_none().text_size(10.5).text_color(t.dim).child(statusText)));

    if (!live) {
      const sub = host.seen ? `Offline · last seen ${formatAge(host.seen, nowS)}` : "Offline";
      return card.child(div().text_size(11).text_color(t.dim).child(sub));
    }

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
        ? `${fmtNum(v.disk_free, 0)}G (${fmtNum(v.disk_pct, 0)}%)`
        : `${fmtNum(v.disk_pct, 0)}%`;
      meters.child(meterRow("Disk", readout, v.disk_pct ?? 0, diskLvl, t, mono));
    }
    card.child(meters);

    const netRate = extractNetRate(v);
    const hasPing = hp.stats.ping && (num(v.rtt_router) !== null || num(v.rtt_internet) !== null);
    const hasSpeed = hp.stats.network && (num(v.down) !== null || num(v.up) !== null);
    const hasRate = hp.stats.network && netRate !== null;

    if (hasPing || hasSpeed || hasRate) {
      const netBox = v_flex().gap(4).pt(5).border_t(1).border_color(t.border).min_w(0);
      if (hasRate) {
        netBox.child(h_flex().gap(8).items_center().text_size(11).min_w(0)
          .child(div().flex_none().text_color(t.dim).child("Net"))
          .child(div().flex_1().min_w(0).truncate().font_family(mono).text_color(t.foreground).child(`↓ ${formatRate(netRate.rx)}  ↑ ${formatRate(netRate.tx)}`)));
      }
      if (hasPing) {
        const rttR = num(v.rtt_router) !== null ? `${fmtNum(v.rtt_router)} ms` : "–";
        const rttI = num(v.rtt_internet) !== null ? `${fmtNum(v.rtt_internet)} ms` : "–";
        const lossI = num(v.loss_internet) > 0 ? ` (${fmtNum(v.loss_internet)}% loss)` : "";
        netBox.child(h_flex().gap(10).items_center().text_size(11).min_w(0)
          .child(div().flex_none().text_color(t.dim).child(`Router ${rttR}`))
          .child(div().flex_1().min_w(0).truncate().text_color(levelColor(pingLvl, t, true)).child(`Internet ${rttI}${lossI}`)));
      }
      if (hasSpeed) {
        const down = num(v.down) !== null ? `↓ ${fmtNum(v.down, 0)}` : "↓ –";
        const up = num(v.up) !== null ? `↑ ${fmtNum(v.up, 0)}` : "↑ –";
        const ageStr = host.speed_at ? ` · ${formatAge(host.speed_at, nowS)}` : "";
        netBox.child(div().min_w(0).truncate().text_size(10.5).text_color(t.dim)
          .child(`Speed ${down} / ${up} Mbps${ageStr}`));
      }
      card.child(netBox);
    }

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

    body.child(h_flex().gap(6).items_center().h(24)
      .child(iconBtn("hm-back", "←", "Back to hosts", t, (_e, c) => {
        this.tab = "cards";
        c.notify();
        this.fetchSeriesLazy(c);
      }))
      .child(div().font_semibold().child("Settings"))
      .child(div().flex_1())
      .child(div().text_size(10.5).text_color(t.dim).child("Drag rows to reorder")));

    body.child(h_flex().items_center().text_size(11).text_color(t.dim).px(4)
      .child(div().child("Bar"))
      .child(div().flex_1())
      .child(div().child("Panel")));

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
        .child(div().id(`hm-set-bar-${h.id}`).cursor_pointer()
          .on_mouse_down("left", hold)
          .on_click((_e, c) => this.savePrefs(toggleHostPlace(this.prefs(), h.id, "bar", hp.bar), c))
          .child(checkBox(hp.bar, t)))
        .child(div().id(`hm-set-label-${h.id}`).flex_1().min_w(0).truncate().cursor_pointer()
          .text_color(h.live ? t.foreground : t.dim)
          .on_mouse_down("left", (_e, c) => {
            c.stop_propagation();
            this.dragFrom = h.id;
            this.dragOver = h.id;
            c.notify();
          })
          .child(`${h.id}${badge}`))
        .child(div().id(`hm-set-big-${h.id}`).w(40).flex_none().flex().justify_end().items_center().cursor_pointer()
          .on_mouse_down("left", hold)
          .on_click((_e, c) => this.savePrefs(toggleHostPlace(this.prefs(), h.id, "bigView", hp.bigView), c))
          .child(checkBox(hp.bigView, t)));

      hostBlock.child(headRow);

      const visibleStats = prefs.activeHubUrl ? STAT_KEYS : STAT_KEYS.filter((sk) => sk !== "ping");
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

    const aliasCandidates = hcList.filter((m) => !hubNames.includes(m.name));
    if (prefs.activeHubUrl && aliasCandidates.length && hubNames.length) {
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

    body.child(rule(t));
    // Data source mode toggle (Direct hc exec vs optional Hub)
    const sourceSec = v_flex().gap(4)
      .child(h_flex().gap(6).items_center().flex_wrap()
        .child(div().flex_1().font_semibold().text_size(11.5).child("Data source"))
        .children([
          ["exec", "Direct (hc exec)"],
          ["hub", "Hub (netmon)"],
        ].map(([mode, label]) => {
          const active = prefs.sourceMode === mode;
          const disabled = mode === "hub" && !prefs.hubUrl;
          return div().id(`hm-mode-${mode}`).px(8).py(2).rounded(5)
            .when(!disabled, (el) => el.cursor_pointer())
            .opacity(disabled ? 0.45 : 1)
            .border_1().border_color(active ? t.accent : t.border)
            .bg(active ? t.hover : t.surface)
            .text_size(11).text_color(active ? t.foreground : t.muted)
            .when(disabled, (el) => el.tooltip("Set props.hubUrl in your layout to enable Hub mode"))
            .on_mouse_down("left", hold)
            .on_click((_e, c) => {
              if (disabled || active) return;
              this.savePrefs(setSourceMode(this.prefs(), mode), c);
              this.refresh(c);
            })
            .child(label);
        })));
    if (prefs.hubUrl) {
      sourceSec.child(div().text_size(10).text_color(t.dim).truncate().child(`Hub URL: ${prefs.hubUrl}`));
    } else {
      sourceSec.child(div().text_size(10).text_color(t.dim).child("To use a hub, add props.hubUrl in your layout."));
    }
    body.child(sourceSec);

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
    if (prefs.activeHubUrl) thMetrics.push(["ping", "Internet ping", "ms", 10]);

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

  renderPanel(t, cx, detached = false) {
    const p = props() ?? {};
    const prefs = this.prefs();
    const hosts = this.allHosts(prefs);
    const mono = settings().font_family ?? "JetBrains Mono";
    const { width: panelW, height: panelH } = this.currentDims(prefs, detached);
    const isWide = panelW >= 620;
    const liveCount = hosts.filter((h) => h.live).length;

    const verdict = this.data?.verdict;
    const verdictOk = prefs.activeHubUrl ? (!this.hubDown && (verdict ? verdict.ok : true)) : liveCount > 0;
    const verdictText = prefs.activeHubUrl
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

    const visibleHosts = hosts.filter((h) => hostPrefs(prefs, h.id, true).bigView);
    const hasCustomH = this.liveH !== null || prefs.panelH !== null;
    const rowCount = Math.max(1, isWide ? Math.ceil(visibleHosts.length / 2) : visibleHosts.length);
    const estCardH = visibleHosts.some((h) => {
      const s = (h.source === "hub" && this.seriesByHost[h.id])
        ? this.seriesByHost[h.id]
        : localSeriesForHost(this.localHistory, h.id, this.hours, this.data?.now ?? Math.floor(Date.now() / 1000));
      return Boolean(s.load || s.cpu || s.mem || s.disk_pct);
    }) ? 250 : 170;
    const snugH = this.tab === "settings"
      ? panelH
      : Math.max(220, Math.min(panelH, 36 + (isWide ? 0 : 28) + rowCount * estCardH + (rowCount - 1) * 10 + 24));
    const effectiveH = hasCustomH ? panelH : snugH;

    const startResize = (mode) => (e, c) => {
      c.stop_propagation();
      this.resizing = {
        mode,
        startX: e?.position?.x ?? 0,
        startY: e?.position?.y ?? 0,
        startW: panelW,
        startH: effectiveH,
      };
      c.notify();
    };

    // Header: ALWAYS pinned at top (flex_none).
    // In detached window mode, grabbing the header drags the window natively via Herdr.
    const header = h_flex().id("hm-win-header").h(36).flex_none().pl(12).pr(8).gap(6).items_center()
      .border_b(1).border_color(t.border)
      .child(div().flex_none().text_size(12.5).font_semibold().text_color(t.foreground).child("Host monitor"))
      .child(h_flex().gap(5).px(7).py(2).rounded(999).bg(t.surface).border_1().border_color(t.border).items_center()
        .child(div().size(6).rounded(3).bg(verdictOk ? (t.ansi2 ?? t.working) : (t.ansi1 ?? t.blocked)))
        .child(div().text_size(10).text_color(t.muted).child(verdictText)))
      .when(isWide && Boolean(updatedText), (e) => e.child(div().id("hm-updated-at").flex_none().text_size(10).text_color(t.dim).child(updatedText)))
      .child(div().flex_1())
      .when(isWide && this.tab === "cards", (e) => e.child(rangePills))
      .child(iconBtn("hm-win-refresh", "↻", "Refresh now", t, (_ev, c) => this.refresh(c)))
      .child(iconBtn("hm-win-settings", "⚙", "Settings", t, (_ev, c) => {
        this.tab = this.tab === "settings" ? "cards" : "settings";
        c.notify();
        if (this.tab === "cards") this.fetchSeriesLazy(c);
      }, this.tab === "settings"))
      .when(!detached, (e) => e.child(
        div().id("hm-win-popout").size(24).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
          .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Pop out movable window")
          .on_mouse_down("left", (ev, c) => {
            c.stop_propagation();
            const at = ev?.position
              ? { x: Math.max(8, Math.round(ev.position.x - panelW + 60)), y: Math.max(8, Math.round(ev.position.y - 54)) }
              : { x: 46, y: 80 };
            this.detachToWindow(at, c);
          })
          .child(div().text_size(12.5).child("↗")),
      ))
      .when(detached, (e) => e.child(iconBtn("hm-win-close", "×", "Close", t, () => {
        setShared(KEY_DETACHED_ID, null);
        closeOverlay(p.overlay);
      })));

    let mainBody;
    if (this.tab === "settings") {
      mainBody = this.renderSettings(t, cx);
    } else {
      const scroll = v_flex().id("hm-cards-body").flex_1().min_h(0).overflow_y_scrollbar().p(10).gap(8);

      if (!isWide) {
        scroll.child(h_flex().items_center().px(2)
          .child(div().text_size(10.5).text_color(t.dim).child(updatedText || " "))
          .child(div().flex_1())
          .child(rangePills));
      }

      const warnings = verdict?.warnings ?? [];
      if (warnings.length) {
        scroll.child(h_flex().gap(6).flex_wrap()
          .children(warnings.map((w, i) => h_flex().id(`hm-warn-${i}`).gap(4).px(8).py(3).rounded(999)
            .bg(t.surface).border_1().border_color(t.border).items_center()
            .child(div().text_size(10.5).text_color(t.ansi3 ?? t.done).child("▲"))
            .child(div().text_size(11).text_color(t.muted).child(w)))));
      }

      const innerW = panelW - 20;
      const cardW = isWide ? Math.floor((innerW - 10) / 2) : innerW;
      if (!visibleHosts.length) {
        scroll.child(div().p(12).text_size(12).text_color(t.muted)
          .child(this.hubDown ? "No data — hub unreachable and no hosts responded." : "No hosts enabled. Open Settings (⚙) to pick hosts."));
      } else if (!isWide) {
        for (const h of visibleHosts) {
          scroll.child(this.renderHostCard(h, prefs, t, mono, cardW));
        }
      } else {
        for (let i = 0; i < visibleHosts.length; i += 2) {
          const pair = visibleHosts.slice(i, i + 2);
          const row = h_flex().gap(10).items_stretch()
            .children(pair.map((h) => this.renderHostCard(h, prefs, t, mono, cardW)));
          scroll.child(row);
        }
      }
      mainBody = scroll;
    }

    // Invisible OS-native border & corner resize handles (cursor changes naturally, no color highlight or tooltips)
    const rightEdge = div().id("hm-resize-right").absolute().top(14).bottom(14).right(0).w(8)
      .cursor_ew_resize()
      .on_mouse_down("left", startResize("right"));

    const verticalEdge = div().id("hm-resize-vert").absolute().left(14).right(14).h(8)
      .when(!detached, (el) => el.top(0))
      .when(detached, (el) => el.bottom(0))
      .cursor_ns_resize()
      .on_mouse_down("left", startResize("vert"));

    const cornerHandle = div().id("hm-resize-corner").absolute().size(16)
      .when(!detached, (el) => el.top(0).right(0).cursor_nesw_resize())
      .when(detached, (el) => el.bottom(0).right(0).cursor_nwse_resize())
      .on_mouse_down("left", startResize("corner"));

    const topRightDetached = detached
      ? div().id("hm-resize-tr").absolute().top(0).right(0).size(12).cursor_ew_resize()
          .on_mouse_down("left", startResize("right"))
      : null;

    const shell = v_flex().id("hm-panel-shell").relative().bg(t.popover).overflow_hidden()
      .on_window_mouse_move((e, c) => {
        if (this.resizing && e?.position) {
          if (e.pressed_button && e.pressed_button !== "left") {
            this.finishResize(c);
            return;
          }
          const { mode, startX, startY, startW, startH } = this.resizing;
          const dx = e.position.x - startX;
          const dy = detached ? (e.position.y - startY) : (startY - e.position.y);
          const nextW = (mode === "right" || mode === "corner")
            ? Math.max(PANEL_MIN_W, Math.min(PANEL_MAX_W, Math.round(startW + dx)))
            : startW;
          const nextH = (mode === "vert" || mode === "corner")
            ? Math.max(PANEL_MIN_H, Math.min(PANEL_MAX_H, Math.round(startH + dy)))
            : startH;
          if (nextW !== this.liveW || nextH !== this.liveH) {
            this.liveW = nextW;
            this.liveH = nextH;
            c.notify();
          }
        }
      })
      .on_window_mouse_up("left", (_e, c) => {
        if (this.resizing) this.finishResize(c);
      })
      .w(panelW)
      .h(effectiveH)
      .rounded(8)
      .border(1)
      .border_color(t.border)
      .shadow_lg()
      .when(!detached, (el) => el.on_hover((on, c) => this.onHoverPanel(on, c)))
      .child(header)
      .child(mainBody)
      .child(rightEdge)
      .child(verticalEdge)
      .child(cornerHandle)
      .when(Boolean(topRightDetached), (el) => el.child(topRightDetached));

    return shell;
  }

  render(cx) {
    const p = props() ?? {};
    const t = theme();
    if (this.isDetached(p)) return this.renderPanel(t, cx, true);
    return this.renderBar(t, cx);
  }
}
