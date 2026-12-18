# Host monitor

Live CPU, load, RAM, disk, and network telemetry for your local machine and every
Linux/macOS host connected to Herdr Core (`hc`), right in the Herdr status bar.
Works out of the box with zero daemons via fast `hc exec` probes (~0.15s per host)
and records local 1h/6h/24h sparklines in Herdr shared storage. Optionally connects
to a `netmon`-style `/data.json` hub for 24/7 history, Wi-Fi signal, ping, and
non-Herdr hosts.

![Host monitor](preview.png)

## What you see

- A 28px bottom status bar block (`chrome` background, optional 1px top border)
  that sits standalone or side-by-side with `usage-limits`.
- Each enabled host renders as a colored status dot (worst active metric), host
  name, and compact letter-prefixed stats (`L` load, `C` CPU %, `R` RAM %,
  `D` disk free, `↓/↑` network rate; muted when healthy, amber/red past
  thresholds).
- Hover the bar to open a rounded popover right above it; click the bar to pin
  it in place until you click outside (or press Esc).
- Drag any outer border or corner to resize live (automatically switches between
  1-column and 2-column host cards and remembers your size).
- Click `↗` in the header to pop out a wider movable floating window you can
  drag anywhere on screen and resize live.
- Click `⚙` to drag-and-drop reorder hosts, toggle per-host bar/panel visibility
  and metrics, set the refresh interval (`15s`–`120s`), and tune warn/alert
  thresholds.

## Install

1. Copy `mods/host-monitor/` into `~/.config/herdr-app/mods/host-monitor/`.
2. Clone your layout (`layout.clone`) if you are on a shipped read-only layout,
   then add a 28px `host-monitor` block at the bottom of your `work` column:

```json
{
  "id": "host-monitor",
  "type": "block",
  "size": { "px": 28 },
  "content": { "mod": "host-monitor", "props": { "border": false } }
}
```

Or share a 28px row with `usage-limits`:

```json
{
  "id": "status-row",
  "type": "row",
  "size": { "px": 28 },
  "resizable": false,
  "children": [
    {
      "id": "host-monitor",
      "type": "block",
      "size": { "weight": 1 },
      "content": { "mod": "host-monitor", "props": { "border": false } }
    },
    {
      "id": "usage-limits",
      "type": "block",
      "size": { "weight": 1 },
      "content": { "mod": "usage-limits", "props": { "border": false } }
    }
  ]
}
```

3. Optionally pass `"hubUrl": "http://<hub>:8088"` in `props` if you run a
   `netmon`-compatible `/data.json` hub.
4. Validate with `herdr-app check ~/.config/herdr-app/mods/host-monitor`.
