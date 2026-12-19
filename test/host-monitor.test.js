import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import { PROBE_CMD, parseProbeOutput, parseHubData, markHubHostsDown } from "../mods/host-monitor/lib/probe.js";
import { recordSample, localSeriesForHost } from "../mods/host-monitor/lib/history.js";
import {
  effectivePrefs,
  reorderHost,
  probeTargets,
  resolveHosts,
  defaultBarHostId,
  formatBarHost,
  suggestAliasMatch,
  setPanelSize,
  stepPanelSize,
  setSourceMode,
} from "../mods/host-monitor/lib/prefs.js";
import { fmtNum, formatRate, metricLevel, worstLevel } from "../mods/host-monitor/lib/format.js";

test("live PROBE_CMD runs on this host and parses load, cores, mem, disk", () => {
  const stdout = execFileSync("sh", ["-c", PROBE_CMD], { encoding: "utf8", timeout: 5000 });
  const parsed = parseProbeOutput(stdout, null, 1_000_000);
  assert.ok(parsed, "expected non-null parsed output");
  assert.ok(parsed.hostname.length > 0, "expected hostname");
  assert.ok(["linux", "macOS"].includes(parsed.os), `unexpected os: ${parsed.os}`);
  assert.ok(typeof parsed.values.cores === "number" && parsed.values.cores >= 1);
  assert.ok(typeof parsed.values.load === "number" && parsed.values.load >= 0);
  assert.ok(typeof parsed.values.mem === "number" && parsed.values.mem >= 0 && parsed.values.mem <= 100);
  assert.ok(typeof parsed.values.disk_pct === "number" && parsed.values.disk_pct >= 0 && parsed.values.disk_pct <= 100);
  assert.ok(typeof parsed.values.disk_free === "number" && parsed.values.disk_free >= 0);
});

test("parseProbeOutput computes exact Linux CPU % and network rx/tx rate from deltas", () => {
  const sample1 = [
    "hostname=devbox",
    "os=linux",
    "cores=8",
    "load=2.5",
    "cpu=12.0",
    "cpu_ticks=1000 600",
    "mem=45.2",
    "disk_pct=62.0",
    "disk_free=180.5",
    "net_rx_b=100000",
    "net_tx_b=50000",
  ].join("\n");

  const sample2 = [
    "hostname=devbox",
    "os=linux",
    "cores=8",
    "load=3.1",
    "cpu=15.0",
    "cpu_ticks=2000 1350",
    "mem=46.0",
    "disk_pct=62.0",
    "disk_free=180.4",
    "net_rx_b=200000",
    "net_tx_b=75000",
  ].join("\n");

  const p1 = parseProbeOutput(sample1, null, 10_000);
  assert.equal(p1.values.cpu, 12);
  assert.equal(p1.values.net_rx, undefined);

  // dt = 10s; dTot = 1000, dIdle = 750 => 25% CPU; dRx = 100000 => 10000 B/s; dTx = 25000 => 2500 B/s
  const p2 = parseProbeOutput(sample2, p1, 20_000);
  assert.equal(p2.values.cpu, 25);
  assert.equal(p2.values.net_rx, 10000);
  assert.equal(p2.values.net_tx, 2500);
});

test("local rolling history records samples, builds series, and downsamples >1h", () => {
  let hist = {};
  const base = 1_700_000_000;
  // Add 3 older points (2 hours ago) in the same 5-min bucket
  hist = recordSample(hist, "devbox", { load: 1.0, cpu: 10, mem: 40, disk_pct: 50 }, base - 7200);
  hist = recordSample(hist, "devbox", { load: 2.0, cpu: 20, mem: 42, disk_pct: 50 }, base - 7170);
  hist = recordSample(hist, "devbox", { load: 3.0, cpu: 30, mem: 44, disk_pct: 50 }, base - 7140);
  // Add 2 recent points
  hist = recordSample(hist, "devbox", { load: 4.0, cpu: 40, mem: 50, disk_pct: 51 }, base - 60);
  hist = recordSample(hist, "devbox", { load: 5.0, cpu: 50, mem: 55, disk_pct: 51 }, base);

  const s1h = localSeriesForHost(hist, "devbox", 1, base);
  assert.equal(s1h.load.length, 2);
  assert.deepEqual(s1h.cpu.map((p) => p[1]), [40, 50]);

  const s6h = localSeriesForHost(hist, "devbox", 6, base);
  // Older 3 points collapsed to 1 bucket + 2 recent = 3 points
  assert.equal(s6h.load.length, 3);
  assert.equal(s6h.load[0][1], 3);
  assert.equal(s6h.load[2][1], 5);
});

test("effectivePrefs defaults to exec-only (empty hubUrl) and compact panel", () => {
  const p = effectivePrefs(null, {});
  assert.equal(p.hubUrl, "");
  assert.equal(p.sourceMode, "exec");
  assert.equal(p.activeHubUrl, "");
  assert.equal(p.panelSize, "compact");
  assert.equal(p.refreshSec, 30);

  const withHub = effectivePrefs(null, { hubUrl: "http://127.0.0.1:8088" });
  assert.equal(withHub.sourceMode, "hub");
  assert.equal(withHub.activeHubUrl, "http://127.0.0.1:8088");
  const forcedExec = effectivePrefs(setSourceMode(withHub, "exec"), { hubUrl: "http://127.0.0.1:8088" });
  assert.equal(forcedExec.sourceMode, "exec");
  assert.equal(forcedExec.activeHubUrl, "");

  const med = stepPanelSize(p, 1);
  assert.equal(med.panelSize, "medium");
  const wide = stepPanelSize(med, 1);
  assert.equal(wide.panelSize, "wide");
  assert.equal(stepPanelSize(wide, 1).panelSize, "wide");
  assert.equal(stepPanelSize(wide, -1).panelSize, "medium");
  assert.equal(setPanelSize(p, "expanded").panelSize, "wide");
});

test("reorderHost moves hosts cleanly for drag-and-drop", () => {
  const prefs = effectivePrefs(null, {});
  const ordered = ["mac", "linux", "gpu", "nas"];

  const down = reorderHost(prefs, ordered, "mac", "gpu");
  assert.deepEqual(down.barOrder, ["linux", "gpu", "mac", "nas"]);

  const up = reorderHost(prefs, ordered, "nas", "linux");
  assert.deepEqual(up.barOrder, ["mac", "nas", "linux", "gpu"]);

  const noop = reorderHost(prefs, ordered, "mac", "mac");
  assert.deepEqual(noop.barOrder, []);
});

test("resolveHosts includes local machine + ready hc machines in exec-only mode", () => {
  const prefs = effectivePrefs(null, {});
  const hcMachines = [
    { name: null, layout: "ready" },
    { name: "gpu-box", layout: "ready" },
    { name: "temp-sandbox", layout: "ready", temporary: true },
  ];
  const targets = probeTargets(hcMachines, "my-mac");
  assert.equal(targets.length, 2);
  assert.equal(targets[0].execOn, null);
  assert.equal(targets[1].execOn, "gpu-box");

  const probes = {
    __local__: { hostname: "my-mac", os: "macOS", values: { load: 1.5, cores: 10, cpu: 18, mem: 55, disk_pct: 40, disk_free: 200 } },
    "gpu-box": { hostname: "gpu-box", os: "linux", values: { load: 8.0, cores: 16, cpu: 60, mem: 70, disk_pct: 65, disk_free: 120 } },
  };

  const hosts = resolveHosts({}, hcMachines, prefs, probes);
  assert.deepEqual(hosts.map((h) => h.id), ["my-mac", "gpu-box"]);
  assert.equal(hosts[0].isLocal, true);
  assert.equal(hosts[0].fallback, false);
  assert.equal(defaultBarHostId(hosts), "my-mac");

  const bar = formatBarHost(hosts[0], prefs);
  assert.equal(bar.level, "ok");
  assert.ok(bar.parts.some((p) => p.key === "load" && p.text === "L 1.5"));
  assert.ok(bar.parts.some((p) => p.key === "ram" && p.text === "R 55%"));
  assert.ok(bar.parts.some((p) => p.key === "disk" && p.text === "D 200G"));
  assert.ok(!bar.parts.some((p) => p.key === "network"));
});

test("optional hub mode merges aliases and falls back cleanly when hub is down", () => {
  const prefs = effectivePrefs(null, { hubUrl: "http://127.0.0.1:8088/" });
  assert.equal(prefs.hubUrl, "http://127.0.0.1:8088");
  assert.equal(suggestAliasMatch("devbox-lan", ["devbox", "laptop"]), "devbox");

  const hub = parseHubData({
    now: 1000,
    hosts: {
      devbox: { os: "linux", online: true, seen: 990, link: "wired", values: { load: 2, cores: 8, mem: 50, disk_pct: 40 } },
    },
    verdict: { ok: true, text: "Network looks fine", warnings: [] },
  });
  const down = markHubHostsDown(hub);
  assert.equal(down.hosts.devbox.live, false);

  const hosts = resolveHosts(down.hosts, [{ name: "devbox-lan", layout: "ready" }], prefs, {
    "devbox-lan": { hostname: "devbox", os: "linux", values: { load: 1.2, cores: 8, mem: 48 } },
  });
  const devbox = hosts.find((h) => h.id === "devbox");
  assert.ok(devbox);
  assert.equal(devbox.live, true);
  assert.equal(devbox.fallback, true);
});

test("formatting and threshold helpers", () => {
  assert.equal(fmtNum(12.0), "12");
  assert.equal(fmtNum(12.34), "12.3");
  assert.equal(formatRate(512), "512B/s");
  assert.equal(formatRate(2048), "2K/s");
  assert.equal(formatRate(3 * 1024 * 1024), "3M/s");
  assert.equal(metricLevel("load", 10, undefined, { values: { cores: 8 } }), "alert");
  assert.equal(worstLevel(["ok", "warn", "ok"]), "warn");
  assert.equal(worstLevel(["ok", "alert", "warn"]), "alert");
});
