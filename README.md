# Vault Dashboard

An opening page for Obsidian: today's actions you can tick off, your whole vault as a slowly turning neural sphere, folder shortcuts, new-note buttons, and (optionally) weather and a Claude Code chat. It follows your Obsidian theme and accent colour, in light and dark.

![Dark mode](docs/images/dark.png)

![Light mode](docs/images/light.png)

*The screenshots use a sample vault and sample usage figures, not real data.*

## What it does

- **Today**: reads a list from a note (your daily note, say) and shows it as ticks. Ticking an item adds a `Done:` line to a log note, so you keep a record.
- **The sphere**: every note is a point, every link a line, with little pulses travelling along links. Drag to turn it any way, click a point to open that note. It updates as you add notes.
- **Shortcuts**: folder buttons down the side, labelled buttons round the sphere, `+ Note`, `+ Line` (adds a line to today's log) and a search button.
- **Panels**: an optional second list from your daily note, recent notes, weather.
- **Mobile**: built for it, with a single-column layout and drag-to-turn. It has not been tested on a real phone yet, so treat mobile as unverified.
- **Desktop only, optional**: an Ask Claude chat and a Claude usage card (see below).

## Install

**With BRAT (easiest while this is not in the community list)**

1. Install the *BRAT* plugin from Community plugins.
2. In BRAT choose *Add beta plugin* and paste this repository's address.
3. Enable *Vault Dashboard* in Settings, Community plugins.

**By hand**

1. Download `main.js`, `manifest.json` and `styles.css` from the latest release.
2. Put them in `<your vault>/.obsidian/plugins/vault-dashboard/` (create the folder).
3. Restart Obsidian and enable *Vault Dashboard* in Settings, Community plugins.

The dashboard then opens in a tab. Open it again any time with the ribbon icon, or the command **Open dashboard**.

## Set it up for your vault

Open Settings, **Vault Dashboard**. Nothing personal is built in, so out of the box you get the sphere, shortcut buttons for your top-level folders, and a Today panel that looks for `Daily/<date>.md`. Change what you want:

| Setting | What it does | Example |
| --- | --- | --- |
| Your name | Greeting. Empty gives "Good morning." | `Sam` |
| Where today's actions come from | A note path with `{{date}}` (the date is `YYYY-MM-DD`), or a folder ending in `/` to use its newest note with a date in the file name | `Daily/{{date}}.md` or `Briefings/` |
| Actions heading | The heading in that note whose list becomes the ticks. Any heading level works. Task boxes (`- [ ]`) are fine | `Today` |
| Second list heading | An optional second panel from the same note. Empty hides it | `Worth knowing` |
| Where ticks are logged | Note that gets `- Done: ...` lines. Created if missing | `Dashboard log/{{date}}.md` |
| Log heading | Heading inside the log note those lines go under | `What happened` |
| Log template | Optional note to copy when a new log is created. `{{date}}` and `{{title}}` are filled | `Templates/Log` |
| Folder buttons | One per line as `folder\|icon`, down the left edge (up to 8). The icon is optional and can be any [Lucide](https://lucide.dev/icons) name. Empty uses your first top-level folders | `Work\|briefcase` |
| Buttons around the sphere | `Label\|note or folder`, up to 6. Empty uses your top-level folders | `Home\|Home` |
| New notes go in | Folder for `+ Note` | `Inbox` |
| Hide folders | Left out of the sphere and the recent list | `Templates` |
| Accent colour | Pick a colour, or *Use theme* to follow Obsidian | |
| Sphere spin speed, signals | Slider each. 0 stops the spin or removes the pulses | |
| Textured background | Hexagons, stars, orbit lines on or off | |
| Show weather | Off by default. See privacy below | |

Changes apply straight away.

### A starting daily note

```markdown
## Today
- [ ] Reply to the landlord
- [ ] Book the dentist

## Worth knowing
- Library books are due on Friday.
```

With the defaults above, save that as `Daily/2026-12-12.md` (use today's date).

## Weather

Off until you turn it on. It uses [Open-Meteo](https://open-meteo.com), which needs no account or key. Only your rounded coordinates (about 1 km) are sent. You can type a latitude and longitude, or let the device give its location. Celsius or Fahrenheit.

## Claude Code features (desktop only, optional)

Both are off by default and need the [Claude Code](https://claude.com/claude-code) program installed and signed in on the same computer. They use your own login, with no API key, and do nothing on mobile.

- **Ask Claude**: a chat panel over the sphere. It starts `claude` in your vault folder in restricted mode: it can read, search and edit files in the vault, but not outside it, not in `.obsidian`, and it cannot run commands. Your Claude settings and MCP servers are not loaded. It needs a Claude Code version with `--restricted` (tested with 2.1.346). Keep this in mind before turning it on: it can change your notes.
- **Claude usage**: bars for the 5-hour and 7-day plan limits, with a week graph. Claude Code reports these during every chat, so the bars update after each message. *Check now* makes one tiny call to get a fresh reading, which uses a few percent of your 5-hour allowance, so it is never automatic. Readings are stored on the device only.

If `claude` is somewhere unusual, set its path in settings. On Windows the native install is found automatically; an npm `claude.cmd` will not work.

## Privacy

- Nothing is sent anywhere unless you turn on weather (coordinates to Open-Meteo) or the Claude features (your text to Claude, through the program you installed).
- Settings live in your vault's plugin folder (`data.json`). Usage readings live in the app's local storage.
- Text from your notes is shown as plain text, never as HTML.

## Known limits

- It uses a few Obsidian internals (the command list and the file explorer reveal) that are not public API. If one is missing the button shows a notice instead of failing.
- In very large vaults, linked notes are grouped less tightly on the sphere. The layout does a fixed amount of work and is cached until your links change.
- Nobody has run it on a phone yet. Reports welcome.

## Development

```
npm test
```

There is no build step: `main.js` and `styles.css` are the plugin. The logic that does not need Obsidian is tested in `test.js`. To try changes, copy the three files into a test vault's plugin folder and use *Reload app without saving*.

Releases: push a tag that matches the version in `manifest.json` and the workflow attaches `main.js`, `manifest.json` and `styles.css`.

## Licence

MIT
