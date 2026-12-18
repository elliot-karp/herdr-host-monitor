# herdr-host-monitor

A zero-setup multi-host system monitor mod for the [Herdr desktop app](https://herdr.dev).

![Host monitor preview](preview.png)

Monitor your local machine and every remote Linux/macOS host connected to Herdr Core (`hc`) directly from the bottom status bar — with a hover/click-to-pin popover, live border resizing, wider pop-out floating window, local 1h/6h/24h sparklines, drag-and-drop host ordering, and customizable warning/alert thresholds.

## Features

- **Zero setup:** Auto-discovers your local machine plus every connected `hc` machine and probes load, CPU %, RAM %, disk free/%, and live network rx/tx rate (~0.15s per host, no daemon required).
- **Compact status bar:** Fits neatly in a 28px bottom bar (pairs side-by-side with [`herdr-usage-limits`](https://github.com/nozikov/herdr-usage-limits)).
- **Hover preview + click-to-pin popover:** Hover the bottom bar to preview right above it; click the bar to pin it in place until you click outside.
- **Border & corner resizing:** Drag any outer edge or corner to resize live (automatically switches between 1- and 2-column grids and remembers your size).
- **Pop-out movable window:** Click `↗` to pop out a wider floating window you can drag anywhere on screen and resize live.
- **Built-in sparklines:** Records a rolling 1h/6h/24h local history in Herdr shared storage so you get sparklines out of the box.
- **Customizable:** Drag-and-drop host ordering in Settings, per-host bar/panel visibility, per-metric toggles, refresh interval (`15s`–`120s`), and warn/alert thresholds.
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

## Optional hub mode (`netmon` / custom `/data.json`)

Out of the box, `host-monitor` needs no daemon or server — it probes your local machine and every connected `hc` machine directly and records local 1h/6h/24h sparklines.

If you also run a lightweight metrics hub such as `netmon` (or any service exposing `GET /data.json?hours=1|6|24[&host=<id>]`), pass `hubUrl` in layout props to unlock 24/7 history while Herdr is closed, Wi-Fi signal / ping / speedtest stats, and non-Herdr hosts:

```json
{
  "mod": "host-monitor",
  "props": { "border": false, "hubUrl": "http://100.64.0.10:8088" }
}
```

If the hub is ever unreachable, the mod automatically falls back to direct `hc exec` probes.

## Development

```sh
npm run check
npm test
```

## License

MIT
