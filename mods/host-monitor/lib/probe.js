import { num } from "./format.js";

export const STALE_AFTER_S = 150;

// Fast portable Linux + macOS one-shot probe (~0.15s) for local and `hc` machines.
export const PROBE_CMD = `os=$(uname -s 2>/dev/null || echo unknown)
host=$(hostname -s 2>/dev/null || hostname 2>/dev/null || echo local)
echo "hostname=$host"
case "$os" in
  Darwin)
    echo "os=macOS"
    cores=$(sysctl -n hw.ncpu 2>/dev/null || echo 1)
    load=$(uptime 2>/dev/null | awk -F'load averages?: ' '{print $2}' | awk '{gsub(/,/,""); print $1}')
    cpu=$(ps -A -o %cpu= 2>/dev/null | awk -v c="$cores" '{s+=$1} END{if(c>0){v=s/c; if(v>100)v=100; printf "%.1f", v}}')
    total=$(sysctl -n hw.memsize 2>/dev/null || echo 0)
    mem=$(vm_stat 2>/dev/null | awk -v total="$total" '
      /page size of/ { gsub(/[^0-9]/,"",$8); ps=$8 }
      /Pages active:/ { gsub(/[^0-9]/,"",$3); a=$3 }
      /Pages wired down:/ { gsub(/[^0-9]/,"",$4); w=$4 }
      /Pages occupied by compressor:/ { gsub(/[^0-9]/,"",$5); c=$5 }
      END { if (total > 0 && ps > 0) printf "%.1f", ((a+w+c)*ps/total)*100 }')
    net=$(netstat -ibn 2>/dev/null | awk 'NR>1 && $1 !~ /^lo/ && $3 ~ /Link#/ && NF>=10 && $(NF-4) ~ /^[0-9]+$/ && $(NF-1) ~ /^[0-9]+$/ {if(!seen[$1]++){rx+=$(NF-4); tx+=$(NF-1)}} END{if(rx+tx>0) printf "%.0f %.0f", rx, tx}')
    disk_mount=/System/Volumes/Data
    [ -d "$disk_mount" ] || disk_mount=/
    ;;
  *)
    echo "os=linux"
    cores=$(nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo 2>/dev/null || echo 1)
    load=$(uptime 2>/dev/null | awk -F'load average: ' '{print $2}' | awk -F',' '{gsub(/ /,"",$1); print $1}')
    cpu_ticks=$(awk '/^cpu /{t=0; for(i=2;i<=NF;i++) t+=$i; print t, $5+$6; exit}' /proc/stat 2>/dev/null)
    cpu=$(ps -A -o %cpu= 2>/dev/null | awk -v c="$cores" '{s+=$1} END{if(c>0){v=s/c; if(v>100)v=100; printf "%.1f", v}}')
    mem=$(awk '/^MemTotal:/{t=$2} /^MemAvailable:/{a=$2} END{if(t>0) printf "%.1f", (t-a)/t*100}' /proc/meminfo 2>/dev/null)
    net=$(awk -F: 'NR>2 {gsub(/^ +| +$/, "", $1); if ($1 != "lo" && $1 != "") {gsub(/^ +/, "", $2); split($2, a, / +/); rx+=a[1]; tx+=a[9]}} END{if(rx+tx>0) printf "%.0f %.0f", rx, tx}' /proc/net/dev 2>/dev/null)
    disk_mount=/
    ;;
esac
df_line=$(df -k "$disk_mount" 2>/dev/null | awk 'NR==2{gsub(/%/,"",$5); printf "%.1f %.2f", $5+0, $4/1048576}')
disk_pct=$(printf "%s" "$df_line" | awk '{print $1}')
disk_free=$(printf "%s" "$df_line" | awk '{print $2}')
net_rx_b=$(printf "%s" "$net" | awk '{print $1}')
net_tx_b=$(printf "%s" "$net" | awk '{print $2}')
[ -n "$load" ] && echo "load=$load"
[ -n "$cores" ] && echo "cores=$cores"
[ -n "$cpu" ] && echo "cpu=$cpu"
[ -n "$cpu_ticks" ] && echo "cpu_ticks=$cpu_ticks"
[ -n "$mem" ] && echo "mem=$mem"
[ -n "$disk_pct" ] && echo "disk_pct=$disk_pct"
[ -n "$disk_free" ] && echo "disk_free=$disk_free"
[ -n "$net_rx_b" ] && echo "net_rx_b=$net_rx_b"
[ -n "$net_tx_b" ] && echo "net_tx_b=$net_tx_b"
exit 0`;

export function parseProbeOutput(stdout, prev = null, nowMs = Date.now()) {
  if (!stdout || typeof stdout !== "string") return null;
  const kv = {};
  for (const line of stdout.split(/\r?\n/)) {
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    kv[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }

  const load = num(kv.load);
  const cores = num(kv.cores);
  const mem = num(kv.mem);
  const disk_pct = num(kv.disk_pct);
  const disk_free = num(kv.disk_free);
  let cpu = num(kv.cpu);

  if (load === null && mem === null && disk_pct === null) return null;

  const counters = { atMs: nowMs };

  // Prefer exact /proc/stat delta for CPU % when available on Linux.
  if (kv.cpu_ticks) {
    const [totStr, idleStr] = kv.cpu_ticks.trim().split(/\s+/);
    const total = num(totStr);
    const idle = num(idleStr);
    if (total !== null && idle !== null) {
      counters.cpuTotal = total;
      counters.cpuIdle = idle;
      if (prev?.counters && num(prev.counters.cpuTotal) !== null && num(prev.counters.cpuIdle) !== null) {
        const dTot = total - prev.counters.cpuTotal;
        const dIdle = idle - prev.counters.cpuIdle;
        if (dTot > 0 && dIdle >= 0) {
          cpu = Math.max(0, Math.min(100, ((dTot - dIdle) / dTot) * 100));
        }
      }
    }
  }

  const values = {};
  if (load !== null) values.load = load;
  if (cores !== null) values.cores = cores;
  if (cpu !== null) values.cpu = Math.round(cpu * 10) / 10;
  if (mem !== null) values.mem = mem;
  if (disk_pct !== null) values.disk_pct = disk_pct;
  if (disk_free !== null) values.disk_free = disk_free;

  // Compute network rx/tx bytes/sec from cumulative interface byte counters.
  const rxB = num(kv.net_rx_b);
  const txB = num(kv.net_tx_b);
  if (rxB !== null && txB !== null) {
    counters.netRxB = rxB;
    counters.netTxB = txB;
    if (prev?.counters && num(prev.counters.netRxB) !== null && num(prev.counters.netTxB) !== null && num(prev.counters.atMs) !== null) {
      const dtSec = (nowMs - prev.counters.atMs) / 1000;
      const dRx = rxB - prev.counters.netRxB;
      const dTx = txB - prev.counters.netTxB;
      if (dtSec >= 1 && dRx >= 0 && dTx >= 0) {
        values.net_rx = Math.round(dRx / dtSec);
        values.net_tx = Math.round(dTx / dtSec);
      }
    }
  }

  return {
    hostname: kv.hostname || "",
    os: kv.os || "",
    values,
    counters,
  };
}

export function parseHubData(raw) {
  if (!raw || typeof raw !== "object" || !raw.hosts || typeof raw.hosts !== "object") return null;
  const now = num(raw.now) ?? Math.floor(Date.now() / 1000);
  const hosts = {};
  for (const [id, h] of Object.entries(raw.hosts)) {
    if (!h || typeof h !== "object") continue;
    const seen = num(h.seen);
    const live = seen !== null && (now - seen) < STALE_AFTER_S;
    hosts[id] = {
      id,
      os: h.os ?? "",
      online: Boolean(h.online),
      seen,
      live,
      link: h.link ?? "",
      ssid: h.ssid ?? "",
      speed_at: num(h.speed_at),
      values: (h.values && typeof h.values === "object") ? h.values : {},
      source: "hub",
    };
  }
  const verdict = raw.verdict && typeof raw.verdict === "object"
    ? { ok: Boolean(raw.verdict.ok), text: String(raw.verdict.text ?? ""), warnings: Array.isArray(raw.verdict.warnings) ? raw.verdict.warnings : [] }
    : { ok: true, text: "", warnings: [] };
  return {
    now,
    from: num(raw.from),
    step: num(raw.step) ?? 30,
    hosts,
    series: (raw.series && typeof raw.series === "object") ? raw.series : {},
    spark: (raw.spark && typeof raw.spark === "object") ? raw.spark : {},
    verdict,
    outages: Array.isArray(raw.outages) ? raw.outages : [],
  };
}

export function markHubHostsDown(data) {
  if (!data?.hosts || typeof data.hosts !== "object") return null;
  const hosts = {};
  for (const [id, h] of Object.entries(data.hosts)) {
    if (!h || typeof h !== "object") continue;
    hosts[id] = { ...h, id, online: false, live: false, values: {} };
  }
  return { ...data, hosts };
}
