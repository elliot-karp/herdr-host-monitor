# herdr-host-monitor

A zero-setup multi-host system monitor mod for the [Herdr desktop app](https://herdr.dev).

Monitor your local machine and every remote Linux/macOS host connected to Herdr Core (`hc`) directly from the bottom status bar — with a draggable floating popover, expandable 2-column dashboard, local 1h/6h/24h sparklines, drag-and-drop host ordering, and customizable warning/alert thresholds.

## Features

- **Zero setup:** Auto-discovers your local machine plus every connected `hc` machine and probes load, CPU %, RAM %, disk free/%, and live network rx/tx rate (~0.15s per host, no daemon required).
- **Compact status bar:** Fits neatly in a 28px bottom bar (pairs side-by-side with [`herdr-usage-limits`](https://github.com/nozikov/herdr-usage-limits)).
- **Draggable floating popover:** Click the bar to open a compact popover right above it; drag it anywhere by the header, or click `↗` / `↙` to toggle between compact (1-column) and expanded (2-column) views.
- **Built-in sparklines:** Records a rolling 1h/6h/24h local history in Herdr shared storage so you get sparklines out of the box.
- **Customizable:** Drag-and-drop host ordering, per-host bar/panel visibility, per-metric toggles, refresh interval (`15s`–`120s`), and warn/alert thresholds.
- **Optional hub mode:** Point `props.hubUrl` at a compatible `/data.json` endpoint for 24/7 history, Wi-Fi signal, ping, and non-Herdr hosts (with automatic `hc exec` fallback).

## Install

1. Copy `mods/host-monitor/` into `~/.config/herdr-app/mods/host-monitor/`.
2. Clone a Herdr layout (shipped layouts are read-only) and add `host-monitor` to your bottom bar.

Standalone 28px bottom bar:

```json
{
  "id": "host-monitor",
  "type": "block",
  "size": { "px": 28 },
  "content": { "mod": "host-monitor", "props": { "border": false } }
}
```

Side-by-side with `usage-limits`:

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

3. Validate the mod:

```sh
herdr-app check ~/.config/herdr-app/mods/host-monitor
```

## Optional hub mode

If you run a central metrics hub serving `GET /data.json?hours=1|6|24[&host=<id>]`, pass `hubUrl` in layout props:

```json
{
  "mod": "host-monitor",
  "props": { "border": false, "hubUrl": "http://100.64.0.10:8088" }
}
```

If the hub is unreachable, the mod automatically falls back to direct `hc exec` probes.

## Development

```sh
npm run check
npm test
```

## License

MIT
