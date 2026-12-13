const { Plugin, PluginSettingTab, Setting, ItemView, Modal, Notice, Platform, setIcon, debounce, requestUrl } = require('obsidian');

const VIEW = 'vault-dashboard';

// Everything personal lives in these settings, never in the code. Empty means "work it out" or "leave it off".
const DEFAULTS = {
  name: '',
  tasksSource: 'Daily/{{date}}.md', // a note path with {{date}}, or a folder ending in / to use its newest dated note
  todoHeading: 'Today',
  attentionHeading: '',
  logPath: 'Dashboard log/{{date}}.md',
  logHeading: 'What happened',
  logTemplate: '',
  rail: '',
  hubs: '',
  newNoteFolder: '',
  hideFolders: '',
  showRecent: true,
  weather: false, weatherManual: false, lat: '', lon: '', fahrenheit: false,
  chat: false, usage: false, claudePath: '',
  accent: '', spin: 1, signals: 35, background: true, openOnStart: true,
};

// ---------- text (pure) ----------

// Heading level of each line, 0 for ordinary text and for "#" lines inside code fences.
function headingLevels(lines) {
  let fenced = false;
  return lines.map((l) => {
    if (/^\s*(```|~~~)/.test(l)) fenced = !fenced;
    return fenced ? 0 : (l.match(/^(#{1,6})\s/) || [])[1]?.length || 0;
  });
}

// The section under a heading of any level and case, up to the next heading of the same or higher level.
function findSection(lines, heading) {
  const level = headingLevels(lines), want = heading.trim().toLowerCase();
  const start = lines.findIndex((l, i) => level[i] && l.replace(/^#+\s+/, '').trim().toLowerCase() === want);
  if (start < 0) return null;
  const end = level.findIndex((v, i) => i > start && v && v <= level[start]);
  return { start, end: end < 0 ? lines.length : end };
}

// List items under the heading. Pass a Set as `done` to collect the ones already marked [x].
function parseSection(md, heading, done) {
  const lines = md.split(/\r?\n/), at = findSection(lines, heading), out = [];
  if (!at) return out;
  for (const line of lines.slice(at.start + 1, at.end)) {
    const m = line.match(/^\s*(?:\d+[.)]|[-*])\s+(.*\S)/);
    if (!m) continue;
    const text = m[1].replace(/^\[[ xX]\]\s+/, '').replace(/\*\*/g, '');
    if (done && /^\[[xX]\]\s/.test(m[1])) done.add(text);
    out.push(text);
  }
  return out;
}

// The newest note whose name contains a YYYY-MM-DD date.
function newestDated(paths) {
  let best = null;
  for (const path of paths) {
    const m = path.match(/(\d{4}-\d{2}-\d{2})[^/]*\.md$/);
    if (m && (!best || m[1] > best.date)) best = { path, date: m[1] };
  }
  return best;
}

const fillPath = (pattern, date) => pattern.replace(/\{\{date\}\}/g, date);

// Lines of "folder|icon-name" for the left-hand buttons; the icon is optional.
function parseRail(text, max) {
  return String(text || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, max).map((l) => {
    const [target, icon] = l.split('|').map((x) => x.trim());
    return { target, icon: icon || 'folder' };
  });
}

// Lines of "Label|target" or just "target", capped at max.
function parseTargets(text, max) {
  return String(text || '').split('\n').map((l) => l.trim()).filter(Boolean).slice(0, max).map((l) => {
    const i = l.indexOf('|');
    const target = (i < 0 ? l : l.slice(i + 1)).trim(), label = i < 0 ? '' : l.slice(0, i).trim();
    return { label: label || target.split('/').pop().replace(/\.md$/, ''), target };
  });
}

// Briefing text quotes outside email: strip anything that could become a link, embed, tag or heading.
const clean = (text) => text.replace(/[[\]<>`%#]/g, '').replace(/\s+/g, ' ').trim();

// Ticks on yesterday's briefing live in yesterday's recap.
const ticked = (line, todayMd, briefMd) =>
  todayMd.split(/\r?\n/).includes(line) ? 'today' : briefMd.split(/\r?\n/).includes(line) ? 'earlier' : null;

const fillTemplate = (tpl, date) => tpl.replace(/\{\{(date|title)\}\}/g, date);

const touch = (md, date) => md.replace(/^updated:.*$/m, `updated: ${date}`);

// Split on either line ending and join with the note's own, so Windows notes stay as they are.
const eol = (md) => (md.includes('\r\n') ? '\r\n' : '\n');

function addLine(md, line, date, heading = 'What happened') {
  const lines = md.split(/\r?\n/);
  if (lines.includes(line)) return md;
  const found = findSection(lines, heading);
  if (!found) {
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return touch([...lines, '', `## ${heading}`, line, ''].join(eol(md)), date);
  }
  const { start, end } = found;
  const empty = lines.findIndex((l, i) => i > start && i < end && /^-\s*$/.test(l));
  if (empty >= 0) lines[empty] = line;
  else {
    let at = end;
    while (at > start + 1 && !lines[at - 1].trim()) at--;
    lines.splice(at, 0, line);
  }
  return touch(lines.join(eol(md)), date);
}

function removeLine(md, line, date) {
  const lines = md.split(/\r?\n/);
  const kept = lines.filter((l) => l !== line);
  return kept.length === lines.length ? md : touch(kept.join(eol(md)), date);
}

// ---------- layout (pure) ----------

// Evenly filled ball of slots, then swap notes between slots so linked ones end up close.
function layout(n, edges) {
  const slots = Array.from({ length: n }, (_, i) => {
    const y = 1 - 2 * ((i * 0.754877) % 1), r = Math.sqrt(1 - y * y), g = i * 2.39996, R = Math.cbrt((i + 0.5) / n);
    return [r * Math.cos(g) * R, y * R, r * Math.sin(g) * R];
  });
  const adj = slots.map(() => []);
  for (const [a, b] of edges) { adj[a].push(b); adj[b].push(a); }
  const at = [...slots.keys()];
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const cost = (i, p, j, q) => adj[i].reduce((t, k) => t + dist(p, k === j ? q : slots[at[k]]), 0) / Math.sqrt(adj[i].length || 1);
  for (let k = 0, seed = 1; n > 1 && k < 60000; k++) {
    seed = (seed * 48271) % 2147483647; const i = seed % n;
    seed = (seed * 48271) % 2147483647; const j = seed % n;
    const p = slots[at[i]], q = slots[at[j]];
    if (i !== j && cost(i, q, j, p) + cost(j, p, i, q) < cost(i, p, j, q) + cost(j, q, i, p)) [at[i], at[j]] = [at[j], at[i]];
  }
  return at.map((i) => slots[i]);
}

// ---------- helpers ----------

const pad = (v) => String(v).padStart(2, '0');
const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const rnd = (i) => { const v = Math.sin(i * 127.1) * 43758.5453; return v - Math.floor(v); };

// ---------- modal ----------

class LineModal extends Modal {
  constructor(app, submit) { super(app); this.submit = submit; }
  onOpen() {
    this.titleEl.setText("Add a line to today's log");
    const input = this.contentEl.createEl('input', { type: 'text', attr: { 'aria-label': 'Log line', style: 'width:100%' } });
    const done = () => {
      const text = input.value.replace(/\s+/g, ' ').trim();
      if (text) this.submit(text);
      this.close();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) done(); });
    this.contentEl.createEl('button', { text: 'Add', cls: 'mod-cta', attr: { style: 'margin-top:12px' } }).onclick = done;
    input.focus();
  }
}

// ---------- view ----------

class DashboardView extends ItemView {
  constructor(leaf, plugin) { super(leaf); this.plugin = plugin; }
  getViewType() { return VIEW; }
  getDisplayText() { return 'Dashboard'; }
  getIcon() { return 'layout-dashboard'; }
  get s() { return this.plugin.settings; }
  skip(path) { return this.s.hideFolders.split('\n').map((f) => f.trim().replace(/\/$/, '')).filter(Boolean).some((f) => path === f || path.startsWith(f + '/')); }
  autoFolders(max) { return this.app.vault.getRoot().children.filter((f) => f.children && !f.name.startsWith('.') && !this.skip(f.path)).slice(0, max).map((f) => ({ label: f.name, target: f.path })); }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass('vd');
    if (/^#[0-9a-f]{6}$/i.test(this.s.accent)) {
      root.style.setProperty('--vd-base', this.s.accent);
      root.style.setProperty('--vd-ac', this.s.accent);
      root.style.setProperty('--vd-ac2', `color-mix(in srgb, ${this.s.accent} 70%, white)`);
    }
    this.bg = root.createEl('canvas', { cls: 'vd-bg', attr: { 'aria-hidden': 'true' } });
    const wrap = root.createDiv('vd-scroll').createDiv('vd-wrap');

    const header = wrap.createDiv('vd-head');
    const hello = header.createDiv();
    this.dateEl = hello.createEl('small');
    const h1 = hello.createEl('h1');
    this.greetEl = h1.createSpan();
    if (this.s.name) h1.createEl('b', { text: this.s.name });
    h1.appendText('.');
    const side = header.createDiv('vd-side');
    this.clockEl = side.createDiv('vd-clock');
    this.button(side, '', 'Switch light or dark', () => this.run('theme:toggle-light-dark'), 'sun-moon');

    const rail = wrap.createDiv('vd-rail');
    const railList = this.s.rail.trim() ? parseRail(this.s.rail, 8) : this.autoFolders(5);
    for (const { target, icon = 'folder' } of railList) {
      const b = this.button(rail, '', 'Show ' + target, () => this.reveal(target), icon);
      if (!b.querySelector('svg')) setIcon(b, 'folder'); // a mistyped icon name draws nothing
    }

    this.left = wrap.createDiv('vd-left');
    this.mid = wrap.createDiv('vd-mid');
    this.cv = this.mid.createEl('canvas', { attr: { 'aria-label': 'Graph of notes. Drag to rotate, click a node to open it.', role: 'img' } });
    const hubList = this.s.hubs.trim() ? parseTargets(this.s.hubs, 6) : this.autoFolders(6);
    hubList.forEach(({ label, target }, i) => {
      const b = this.button(this.mid, label, 'Open ' + target, () => this.openTarget(target));
      const a = (i / hubList.length) * 6.283 - 3.1416;
      b.addClass('vd-orbit');
      b.style.left = 50 + 38 * Math.cos(a) + '%';
      b.style.top = 50 + (i % 3 ? 40 : 34) * Math.sin(a) + '%';
    });
    this.right = wrap.createDiv('vd-right');

    const dock = wrap.createDiv('vd-dock');
    this.button(dock, '+ Note', 'New note', () => this.newNote());
    this.button(dock, '+ Line', "Add a line to today's log", () => new LineModal(this.app, (t) => this.addToRecap(t)).open());
    if (Platform.isDesktopApp && this.s.chat) this.button(dock, ' Ask Claude', 'Chat with Claude Code in this vault (desktop only)', () => this.toggleChat(), 'sparkles');
    this.button(dock, 'Search the vault', 'Search the vault', () => this.run('omnisearch:show-modal', 'switcher:open')).addClass('vd-search');

    this.tick();
    this.registerInterval(window.setInterval(() => this.tick(), 5000));

    const refresh = debounce(() => this.refresh(), 500, true);
    for (const ev of ['modify', 'create', 'delete', 'rename']) this.registerEvent(this.app.vault.on(ev, refresh));
    this.registerEvent(this.app.metadataCache.on('resolved', debounce(() => this.loadGraph(), 3000, true)));
    this.registerEvent(this.app.workspace.on('css-change', () => this.readColours()));

    this.usage = this.app.loadLocalStorage('vd-usage');
    this.history = this.app.loadLocalStorage('vd-usage-history') || [];
    if (!this.history.length && this.usage) this.history = addReading([], this.usage, this.usage.at);
    if (this.s.weather) {
      this.updateWeather();
      this.registerInterval(window.setInterval(() => this.updateWeather(), 30 * 60 * 1000));
    }
    this.initGraph();
    this.readColours();
    this.loadGraph();
    await this.refresh();
  }

  // Typed-in coordinates, else the device location if allowed, else null. Only rounded coordinates go to Open-Meteo.
  async whereAmI() {
    const { weatherManual, lat, lon } = this.s;
    if (weatherManual) return Number.isFinite(parseFloat(lat)) && Number.isFinite(parseFloat(lon)) ? { lat: +parseFloat(lat).toFixed(2), lon: +parseFloat(lon).toFixed(2) } : null;
    if (this.where !== undefined) return this.where;
    this.where = await new Promise((res) => {
      if (!navigator.geolocation) return res(null);
      navigator.geolocation.getCurrentPosition((p) => res({ lat: +p.coords.latitude.toFixed(2), lon: +p.coords.longitude.toFixed(2) }), () => res(null), { timeout: 4000, maximumAge: 3600000 });
    });
    return this.where;
  }

  drawWeather() {
    const el = this.weatherCard, w = this.weather;
    if (!el) return;
    el.querySelectorAll('.vd-wx').forEach((n) => n.remove());
    if (!w) {
      if (this.noWhere) el.createDiv({ cls: 'vd-wx vd-wx-r', text: 'No location. Allow it, or type coordinates in the dashboard settings.' });
      return;
    }
    const row = el.createDiv('vd-wx');
    row.createSpan({ cls: 'vd-wx-t', text: w.temp + '°' });
    const side = row.createDiv('vd-wx-d');
    side.createDiv({ text: w.desc });
    side.createDiv({ cls: 'vd-wx-r', text: `Low ${w.lo}° · High ${w.hi}°` });
  }

  async updateWeather() {
    try {
      const here = await this.whereAmI();
      if (!here) { this.noWhere = true; this.drawWeather(); return; }
      this.noWhere = false;
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${here.lat}&longitude=${here.lon}&current=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1${this.s.fahrenheit ? '&temperature_unit=fahrenheit' : ''}`;
      const w = parseWeather((await requestUrl({ url })).json);
      if (w && !this.closed) { this.weather = w; this.drawWeather(); }
    } catch (e) { /* offline: keep the last reading */ }
  }

  // Desktop only: runs the installed Claude Code CLI with the user's own login, in the vault folder. Limits are in chatArgs.
  toggleChat() {
    if (this.chat) { this.chat.toggleClass('vd-hide', !this.chat.hasClass('vd-hide')); return; }
    const box = this.chat = this.mid.createDiv('vd-chat');
    const log = box.createDiv('vd-chat-log');
    const row = box.createDiv('vd-chat-row');
    const input = row.createEl('textarea', { attr: { rows: '2', placeholder: 'Ask Claude about your vault' } });
    const send = this.button(row, 'Send', 'Send', () => go());
    const stop = this.button(row, 'Stop', 'Stop the reply', () => this.proc && this.proc.kill());
    const fresh = this.button(row, 'New chat', 'Start a fresh conversation', () => { this.session = null; log.empty(); });
    stop.hide();
    let buf = '', out = null;
    const go = () => {
      const q = input.value.trim();
      if (!q || this.proc) return;
      input.value = '';
      log.createDiv({ cls: 'vd-me', text: q });
      out = log.createDiv({ cls: 'vd-ai', text: '' });
      send.disabled = true; stop.show();
      const { spawn } = require('child_process');
      const bin = claudeBin(this.s.claudePath);
      if (!bin) { out.setText('Could not find the claude program.'); send.disabled = false; stop.hide(); return; }
      const p = this.proc = spawn(bin, chatArgs(q, this.session, this.app.vault.configDir), { cwd: this.app.vault.adapter.basePath, stdio: ['ignore', 'pipe', 'pipe'] });
      let err = '';
      const handle = (line) => {
        const r = parseStream(line);
        if (!r) return;
        if (r.usage) this.setUsage(r.usage);
        if (r.text) out.appendText(r.text);
        if (r.done) { this.session = r.session; if (r.error) out.appendText('\n[' + r.error + ']'); }
        log.scrollTop = log.scrollHeight;
      };
      p.stdout.setEncoding('utf8'); // a character can be split across two chunks
      p.stdout.on('data', (d) => { buf += d; const lines = buf.split('\n'); buf = lines.pop(); lines.forEach(handle); });
      p.stderr.on('data', (d) => { err += d; });
      const end = (msg) => { if (this.proc !== p) return; this.proc = null; if (buf) handle(buf); buf = ''; if (msg && !out.textContent) out.setText(msg); send.disabled = false; stop.hide(); };
      p.on('error', (e) => end('Could not start Claude: ' + e.message));
      p.on('close', (code) => end(code ? 'Claude stopped (code ' + code + '). ' + err.slice(0, 300) : ''));
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } });
    input.focus();
  }

  setUsage(usage) {
    this.usage = { ...usage, at: Date.now() };
    this.history = addReading(this.history, usage, this.usage.at);
    this.app.saveLocalStorage('vd-usage', this.usage);
    this.app.saveLocalStorage('vd-usage-history', this.history);
    this.drawUsage();
  }

  drawUsage() {
    const el = this.usageCard;
    if (!el) return;
    el.querySelectorAll('.vd-us').forEach((n) => n.remove());
    const box = el.createDiv('vd-us');
    const bars = usageBars(this.usage, Date.now() / 1000);
    if (!bars.length) box.createDiv({ cls: 'vd-wx-r', text: 'No reading yet.' });
    for (const b of bars) {
      const row = box.createDiv('vd-bar');
      row.createSpan({ text: b.label });
      const track = row.createDiv('vd-track');
      track.createDiv('vd-fill').style.width = b.pct + '%';
      row.createSpan({ cls: 'vd-pct', text: b.pct + '%' });
      if (b.resetsAt) row.setAttr('title', 'Resets ' + new Date(b.resetsAt * 1000).toLocaleString('en-GB', { weekday: 'short', hour: '2-digit', minute: '2-digit' }));
    }
    const W = 220, H = 60, now = Date.now();
    const svg = box.createSvg('svg', { cls: 'vd-chart', attr: { viewBox: `-6 -6 ${W + 12} ${H + 12}` } });
    for (const y of [0, 0.5, 1]) svg.createSvg('line', { cls: 'vd-grid', attr: { x1: 0, x2: W, y1: y * H, y2: y * H } });
    svg.createSvg('path', { cls: 'vd-l7', attr: { d: linePath(this.history, 's', now, W, H) } });
    svg.createSvg('path', { cls: 'vd-l5', attr: { d: linePath(this.history, 'f', now, W, H) } });
    for (const [k, cls] of [['s', 'vd-d7'], ['f', 'vd-d5']]) for (const r of this.history) if (typeof r[k] === 'number' && r.t >= now - WEEK) svg.createSvg('circle', { cls, attr: { cx: Math.max(0, (r.t - (now - WEEK)) / WEEK * W), cy: H - r[k] / 100 * H, r: 2.5 } });
    const key = box.createDiv('vd-wx-r');
    key.createSpan({ cls: 'vd-k5', text: '5 hours' });
    key.createSpan({ cls: 'vd-k7', text: '7 days' });
    key.createSpan({ text: 'past week' });
    const foot = box.createDiv('vd-wx-r');
    foot.setText(this.usage ? 'As of ' + new Date(this.usage.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '');
    if (Platform.isDesktopApp) {
      const btn = this.button(foot, 'Check now', 'Ask Claude for a fresh reading (uses about 3% of the 5 hour allowance)', () => this.checkUsage());
      btn.addClass('vd-mini');
    }
  }

  // One tiny Claude Code call, only to read the usage figures it reports. Costs a few percent, so never automatic.
  checkUsage() {
    if (this.checking || !Platform.isDesktopApp) return;
    const bin = claudeBin(this.s.claudePath);
    if (!bin) return new Notice('Could not find the claude program.');
    this.checking = true;
    new Notice('Checking Claude usage...');
    const p = require('child_process').spawn(bin, ['-p', 'hi', '--model', 'haiku', '--output-format', 'stream-json', '--verbose'], { cwd: this.app.vault.adapter.basePath, stdio: ['ignore', 'pipe', 'ignore'] });
    let buf = '', got = false, why = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      buf += d; const lines = buf.split('\n'); buf = lines.pop();
      for (const l of lines) {
        const r = parseStream(l);
        if (r && r.usage) { got = true; this.setUsage(r.usage); }
        if (r && r.error) why = r.error;
      }
    });
    p.on('error', (e) => { why = e.message; this.checking = false; });
    p.on('close', () => { this.checking = false; if (!got) new Notice(('Could not read Claude usage. ' + why).trim()); });
  }

  async onClose() {
    this.closed = true;
    if (this.proc) this.proc.kill();
    cancelAnimationFrame(this.frame);
  }

  button(parent, text, label, onClick, icon) {
    const b = parent.createEl('button', { text, cls: 'vd-k', attr: { 'aria-label': label } });
    if (icon) setIcon(b, icon); // this empties the button
    if (icon && text) b.appendText(text);
    b.addEventListener('click', onClick);
    return b;
  }

  tick() {
    const now = new Date(), h = now.getHours();
    this.clockEl.setText(`${pad(h)}:${pad(now.getMinutes())}`);
    this.dateEl.setText(now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }));
    this.greetEl.setText(`Good ${h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening'}${this.s.name ? ', ' : ''}`);
    const date = today(now);
    if (this.date && this.date !== date) this.refresh();
    this.date = date;
  }

  // ----- actions -----

  // Command ids and the file explorer are private APIs, so fail loudly but safely.
  run(...ids) {
    const commands = this.app.commands;
    const id = ids.find((i) => commands?.commands?.[i]);
    if (!id) return void new Notice('That command is not available here.');
    commands.executeCommandById(id);
  }

  reveal(path) {
    const explorer = this.app.internalPlugins?.getPluginById?.('file-explorer')?.instance;
    const folder = this.app.vault.getAbstractFileByPath(path);
    if (!folder || !explorer?.revealInFolder) return void new Notice(`Cannot show ${path}.`);
    this.app.workspace.leftSplit?.expand?.();
    explorer.revealInFolder(folder);
  }

  openFile(file) { return this.app.workspace.getLeaf('tab').openFile(file); }

  // A hub can point at a note (opens it) or a folder (shows it in the file explorer).
  openTarget(target) {
    const file = this.app.metadataCache.getFirstLinkpathDest(target, '');
    if (file) this.openFile(file);
    else if (this.app.vault.getAbstractFileByPath(target)?.children) this.reveal(target);
    else new Notice(`Nothing called ${target}.`);
  }

  async newNote() {
    const dir = this.s.newNoteFolder.trim().replace(/^\/|\/$/g, ''), at = (n) => (dir ? dir + '/' : '') + n;
    let path = at('Untitled.md');
    for (let i = 1; this.app.vault.getAbstractFileByPath(path); i++) path = at(`Untitled ${i}.md`);
    try {
      if (dir && !this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir);
      await this.openFile(await this.app.vault.create(path, ''));
    } catch (e) {
      new Notice('Could not create the note: ' + e.message);
    }
  }

  async editRecap(change) {
    const { vault } = this.app;
    const date = today(), path = fillPath(this.s.logPath, date);
    try {
      let file = vault.getAbstractFileByPath(path);
      if (!file) {
        const tpl = this.s.logTemplate && vault.getAbstractFileByPath(this.app.metadataCache.getFirstLinkpathDest(this.s.logTemplate, '')?.path ?? this.s.logTemplate);
        const text = tpl ? await vault.cachedRead(tpl) : `# {{title}}\n\n## ${this.s.logHeading}\n- \n`;
        const dir = path.split('/').slice(0, -1).join('/');
        if (dir && !vault.getAbstractFileByPath(dir)) await vault.createFolder(dir);
        try { file = await vault.create(path, fillTemplate(text, date)); }
        catch (e) { file = vault.getAbstractFileByPath(path); if (!file) throw e; }
      }
      await vault.process(file, (md) => change(md, date));
    } catch (e) {
      new Notice("Could not write today's log: " + e.message);
      this.refresh();
    }
  }

  addToRecap(text) {
    const d = new Date();
    return this.editRecap((md, date) => addLine(md, `- ${pad(d.getHours())}:${pad(d.getMinutes())} ${text}`, date, this.s.logHeading));
  }

  // ----- panels -----

  async refresh() {
    const run = (this.refreshes = (this.refreshes || 0) + 1);
    const { vault } = this.app;
    const files = vault.getMarkdownFiles();
    const src = this.s.tasksSource.trim();
    const brief = !src ? null : src.endsWith('/')
      ? newestDated(files.filter((f) => f.path.startsWith(src)).map((f) => f.path))
      : vault.getAbstractFileByPath(fillPath(src, today())) ? { path: fillPath(src, today()), date: today() } : null;
    const md = brief ? await vault.cachedRead(vault.getAbstractFileByPath(brief.path)) : '';
    const recapText = async (date) => {
      const file = vault.getAbstractFileByPath(fillPath(this.s.logPath, date));
      return file ? vault.cachedRead(file) : '';
    };
    const now = await recapText(today());
    const then = brief && brief.date !== today() ? await recapText(brief.date) : '';
    if (run !== this.refreshes) return;

    const section = (parent, title) => {
      const s = parent.createEl('section');
      s.createEl('h2', { text: title });
      return s;
    };
    this.left.empty();
    this.right.empty();
    this.weatherCard = this.usageCard = null;
    if (this.s.weather) { this.weatherCard = section(this.right, 'Weather'); this.drawWeather(); }
    if (this.s.usage && Platform.isDesktopApp) {
      this.usageCard = section(this.left, 'Claude usage');
      this.usageCard.addClass('vd-usage');
      this.drawUsage();
    }
    const stale = brief && brief.date !== today() ? ` (from ${brief.date})` : '';

    const todo = section(this.left, 'Today' + stale);
    const done = new Set(), items = parseSection(md, this.s.todoHeading, done);
    if (!brief) todo.createEl('p', { text: 'No note for today yet. Set where actions come from in the dashboard settings.' });
    else if (!items.length) todo.createEl('p', { text: 'Nothing to do.' });
    for (const item of items) {
      const line = `- Done: ${clean(item)}`;
      const label = todo.createEl('label');
      const box = label.createEl('input', { type: 'checkbox' });
      const state = ticked(line, now, then);
      box.checked = done.has(item) || state !== null;
      box.disabled = done.has(item) || state === 'earlier'; // already done in the note, or recorded on that day
      label.createSpan({ text: item });
      box.addEventListener('change', () => {
        const change = box.checked ? addLine : removeLine;
        this.editRecap((text, date) => change(text, line, date));
      });
    }

    if (this.s.attentionHeading.trim()) {
      const attention = section(this.right, 'Attention' + stale);
      const worth = parseSection(md, this.s.attentionHeading);
      if (!worth.length) attention.createEl('p', { text: 'Nothing flagged.' });
      for (const item of worth) attention.createEl('p', { text: item });
    }

    const recent = this.s.showRecent && section(this.right, 'Recent');
    for (const file of !recent ? [] : files.filter((f) => !this.skip(f.path)).sort((a, b) => b.stat.mtime - a.stat.mtime).slice(0, 8)) {
      this.button(recent, file.basename, 'Open ' + file.basename, () => this.openFile(file)).addClass('vd-link');
    }
  }

  // ----- graph -----

  loadGraph() {
    const files = this.app.vault.getMarkdownFiles().filter((f) => !this.skip(f.path)).sort((a, b) => a.path.localeCompare(b.path));
    const index = new Map(files.map((f, i) => [f.path, i]));
    const seen = new Set(), edges = [];
    const links = this.app.metadataCache.resolvedLinks;
    for (const from of index.keys()) {
      for (const to of Object.keys(links[from] || {}).sort()) {
        const a = index.get(from), b = index.get(to);
        if (b === undefined || a === b) continue;
        const key = a < b ? `${a},${b}` : `${b},${a}`;
        if (!seen.has(key)) { seen.add(key); edges.push([a, b]); }
      }
    }
    const key = JSON.stringify([...index.keys()]) + JSON.stringify(edges);
    if (this.plugin.graph?.key !== key) {
      const pos = layout(files.length, edges);
      const adj = files.map(() => []);
      edges.forEach(([a, b], n) => { adj[a].push(n); adj[b].push(n); });
      this.plugin.graph = { key, pos, edges, adj, paths: [...index.keys()], names: files.map((f) => f.basename),
        len: edges.map(([a, b]) => Math.hypot(...pos[a].map((v, k) => v - pos[b][k]))) };
    }
    const g = this.plugin.graph;
    if (g !== this.graph) {
      this.graph = g;
      this.fire = new Float32Array(g.pos.length);
      this.signals = g.edges.length && this.s.signals > 0 ? Array.from({ length: this.s.signals }, (_, i) => ({ e: (i * 37) % g.edges.length, t: i / this.s.signals, r: i % 2 })) : [];
      this.dirty = true;
    }
  }

  readColours() {
    const css = getComputedStyle(this.contentEl);
    if (!css.getPropertyValue('--vd-ac').trim()) return; // styles.css can load after the view opens; the loop retries
    // Theme variables can hold calc() and var(), so let the browser resolve them to a plain colour.
    const probe = this.contentEl.createDiv();
    const get = (n) => { probe.style.color = `var(${n})`; return getComputedStyle(probe).color; };
    const c = { ac: get('--vd-ac'), ac2: get('--vd-ac2'), fg: get('--vd-fg'), planet: get('--vd-planet'), star: get('--vd-star'), light: document.body.classList.contains('theme-light') };
    const sprite = (colour) => {
      const el = document.createElement('canvas');
      el.width = el.height = 48;
      const x = el.getContext('2d'), g = x.createRadialGradient(24, 24, 0, 24, 24, 24);
      g.addColorStop(0, colour);
      g.addColorStop(1, 'transparent');
      x.fillStyle = g;
      x.fillRect(0, 0, 48, 48);
      return el;
    };
    probe.remove();
    c.glow = sprite(c.ac);
    c.glow2 = sprite(c.ac2);
    this.colours = c;
    this.still = null; // redraw the static background
    this.dirty = true;
  }

  initGraph() {
    this.rot = 0;
    this.tilt = 0.25;
    this.pointer = null;
    this.points = [];
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const cv = this.cv;
    let drag = null;
    const hit = () => {
      if (!this.pointer) return null;
      const [mx, my] = this.pointer, slack = Platform.isMobile ? 12 : 4;
      let best = null, bestD = Infinity;
      this.points.forEach(([X, Y, , r], i) => {
        const d = Math.hypot(mx - X, my - Y);
        if (d < r + slack && d < bestD) { best = i; bestD = d; }
      });
      return best;
    };
    this.hit = hit;
    const move = (e) => {
      this.pointer = [e.offsetX, e.offsetY];
      if (drag) {
        this.rot += (e.clientX - drag.x) * 0.006;
        this.tilt += (e.clientY - drag.y) * 0.006; // unclamped: it can be turned right over
        drag.moved += Math.abs(e.clientX - drag.x) + Math.abs(e.clientY - drag.y);
        drag.x = e.clientX;
        drag.y = e.clientY;
      }
      this.dirty = true;
    };
    cv.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, moved: 0 }; cv.setPointerCapture(e.pointerId); this.dragging = true; move(e); });
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerup', (e) => {
      const tap = drag && drag.moved < 6;
      drag = null;
      this.dragging = false;
      this.pointer = [e.offsetX, e.offsetY];
      const i = tap ? hit() : null;
      if (e.pointerType !== 'mouse') this.pointer = null;
      if (i !== null) {
        const file = this.app.vault.getAbstractFileByPath(this.graph.paths[i]);
        if (file) this.openFile(file);
      }
    });
    cv.addEventListener('pointercancel', () => { drag = null; this.dragging = false; this.pointer = null; });
    cv.addEventListener('pointerleave', () => { this.pointer = null; this.dirty = true; });
    // Stop Obsidian mobile treating a rotate-drag as a sidebar swipe.
    // A finger starting on the sphere turns it; starting outside it still scrolls the page.
    let onSphere = false;
    cv.addEventListener('touchstart', (e) => {
      const box = cv.getBoundingClientRect(), t = e.touches[0];
      onSphere = Math.hypot(t.clientX - box.left - box.width / 2, t.clientY - box.top - box.height / 2) < Math.min(box.width * 0.36, box.height * 0.4) * 1.1;
      e.stopPropagation();
    }, { passive: true });
    cv.addEventListener('touchmove', (e) => { if (onSphere) e.preventDefault(); e.stopPropagation(); }, { passive: false });

    let last = 0;
    const loop = (t) => {
      if (this.closed) return;
      this.frame = requestAnimationFrame(loop);
      if (!this.contentEl.isShown() || (Platform.isMobile && t - last < 32)) return;
      const dt = Math.min(t - last, 100) / 16.7;
      last = t;
      if (!this.colours) this.readColours();
      if (!this.colours) return;
      const still = this.reduced.matches;
      const size = `${this.contentEl.clientWidth}x${this.contentEl.clientHeight}x${this.mid.offsetTop}`;
      if (size !== this.size) { this.size = size; this.still = null; this.dirty = true; }
      if (still && !this.dirty) return;
      this.dirty = false;
      if (this.s.background) this.drawBackground(still ? 0 : t);
      this.drawGraph(still ? 0 : dt);
    };
    this.frame = requestAnimationFrame(loop);
    this.registerDomEvent(this.contentEl.querySelector('.vd-scroll'), 'scroll', () => { this.dirty = true; });
  }

  fit(canvas) {
    const w = canvas.clientWidth, h = canvas.clientHeight, k = Math.min(window.devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(w * k) || canvas.height !== Math.round(h * k)) {
      canvas.width = Math.round(w * k);
      canvas.height = Math.round(h * k);
    }
    const x = canvas.getContext('2d');
    x.setTransform(k, 0, 0, k, 0, 0);
    x.clearRect(0, 0, w, h);
    return { x, w, h };
  }

  // Glows, hex grid, planet horizon and city lights: drawn once per size or theme.
  drawStill(w, h, cx, cy) {
    const c = this.colours, L = c.light;
    const el = document.createElement('canvas');
    el.width = this.bg.width;
    el.height = this.bg.height;
    const b = el.getContext('2d');
    b.scale(el.width / w, el.height / h);
    const glow = (x0, y0, r, sprite, alpha) => { b.globalAlpha = alpha; b.drawImage(sprite, x0 - r, y0 - r, r * 2, r * 2); };
    glow(w * 0.1, h * 0.2, w * 0.4, c.glow, L ? 0.2 : 0.25);
    glow(w * 0.92, h * 0.55, w * 0.35, c.glow, L ? 0.14 : 0.18);
    glow(cx, cy, w * 0.32, c.glow, L ? 0.2 : 0.22);

    const s = 26, dx = s * 1.732, dy = s * 1.5;
    const hex = (X, Y) => {
      b.beginPath();
      for (let i = 0; i < 6; i++) { const a = i * 1.0472 + 0.5236; b.lineTo(X + s * Math.cos(a), Y + s * Math.sin(a)); }
      b.closePath();
    };
    this.lit = [];
    b.strokeStyle = c.ac;
    b.lineWidth = 1;
    for (let r = 0; r * dy < h + s; r++) {
      for (let q = 0; q * dx < w + dx; q++) {
        const X = q * dx + ((r % 2) * dx) / 2, Y = r * dy, e = Math.min(1, Math.hypot((X - cx) / w, (Y - cy) / h) * 1.8);
        hex(X, Y);
        b.globalAlpha = (L ? 0.1 : 0.075) * e * e;
        b.stroke();
        if (rnd(r * 97 + q) > 0.975) this.lit.push({ X, Y, e, phase: q + r });
      }
    }
    this.hex = { s };

    const PR = w * 1.25, py = h - 70 + PR, px = w / 2;
    b.fillStyle = c.planet;
    b.globalAlpha = 0.92;
    b.beginPath(); b.arc(px, py, PR, 0, 6.2832); b.fill();
    b.strokeStyle = c.ac;
    for (const [width, alpha] of [[14, 0.07], [7, 0.14], [2, 0.85]]) {
      b.lineWidth = width;
      b.globalAlpha = alpha;
      b.beginPath(); b.arc(px, py, PR, 3.14, 6.29); b.stroke();
    }
    b.fillStyle = c.ac;
    for (let i = 0; i < 700; i++) {
      const X = rnd(i + 5) * w, top = py - Math.sqrt(PR * PR - (X - px) ** 2), Y = top + 3 + rnd(i + 77) ** 2 * (h - top);
      b.globalAlpha = 0.15 + 0.55 * rnd(i + 31);
      b.fillRect(X, Y, rnd(i) > 0.9 ? 2.5 : 1.2, 1.2);
    }
    return el;
  }

  drawBackground(t) {
    const { x: b, w, h } = this.fit(this.bg);
    if (!w || !h) return;
    const c = this.colours, L = c.light;
    const view = this.contentEl.getBoundingClientRect(), mid = this.mid.getBoundingClientRect();
    const cx = mid.left - view.left + mid.width / 2, cy = mid.top - view.top + mid.height / 2;
    if (!this.still) {
      const scroll = this.contentEl.querySelector('.vd-scroll').scrollTop;
      this.still = this.drawStill(w, h, cx, cy + scroll);
    }
    b.drawImage(this.still, 0, 0, w, h);

    const s = this.hex.s;
    b.fillStyle = c.ac;
    for (const l of this.lit) {
      b.globalAlpha = 0.12 * (0.5 + 0.5 * Math.sin(t / 900 + l.phase)) * l.e;
      b.beginPath();
      for (let i = 0; i < 6; i++) { const a = i * 1.0472 + 0.5236; b.lineTo(l.X + s * Math.cos(a), l.Y + s * Math.sin(a)); }
      b.fill();
    }
    b.fillStyle = c.star;
    const stars = Platform.isMobile ? 120 : 260;
    for (let i = 0; i < stars; i++) {
      const X = (rnd(i) * w + t * 0.004 * (1 + (i % 3))) % w, Y = rnd(i + 999) * h, z = i % 23 ? 1.2 : 2.4;
      b.globalAlpha = (L ? 0.3 : 0.6) * (0.4 + 0.6 * Math.abs(Math.sin(t / 1400 + i)));
      b.fillRect(X, Y, z, z);
    }
    const R = Math.min(mid.width, mid.height) * 0.5;
    for (const [m, dash, speed, colour] of [[1.02, [2, 10], 1, c.ac], [1.16, [90, 40, 10, 40], -1, c.ac], [1.34, [1, 22], 0.5, c.ac], [1.5, [220, 500], -0.6, c.ac2]]) {
      b.setLineDash(dash);
      b.lineDashOffset = t * 0.012 * speed;
      b.strokeStyle = colour;
      b.globalAlpha = L ? 0.3 : 0.28;
      b.beginPath(); b.arc(cx, cy, R * m, 0, 6.2832); b.stroke();
    }
    b.setLineDash([]);
    b.globalAlpha = 1;
  }

  // dt is in 60fps frames; 0 means reduced motion.
  drawGraph(dt) {
    const g = this.graph;
    const { x, w, h } = this.fit(this.cv);
    if (!g || !w || !h) return;
    const c = this.colours;
    if (!this.dragging) this.rot += 0.0018 * this.s.spin * dt;
    const R = Math.min(w * 0.36, h * 0.4), cx = w / 2, cy = h / 2;
    const cos = Math.cos(this.rot), sin = Math.sin(this.rot), ct = Math.cos(this.tilt), st = Math.sin(this.tilt);
    const project = ([px, py, pz], radius) => {
      const X = px * cos - pz * sin, Z = px * sin + pz * cos, Y = py * ct - Z * st, Z2 = py * st + Z * ct, s = 1 / (1 - Z2 * 0.22);
      return [cx + X * radius * s, cy + Y * radius * s, (Z2 + 1.2) / 2.4];
    };
    const glow = (X, Y, r, sprite, alpha) => { x.globalAlpha = alpha; x.drawImage(sprite, X - r, Y - r, r * 2, r * 2); };
    glow(cx, cy, R * 1.3, c.glow, 0.2);

    // wireframe guide
    const G = R * 1.07;
    x.strokeStyle = c.ac;
    x.lineWidth = 1;
    const ring = (f) => {
      x.beginPath();
      for (let k = 0; k <= 64; k++) { const [X, Y] = project(f((k / 64) * 6.2832), G); x.lineTo(X, Y); }
      x.stroke();
    };
    x.globalAlpha = c.light ? 0.2 : 0.16;
    for (let m = 0; m < 6; m++) { const a = m * 0.5236; ring((t) => [Math.cos(t) * Math.cos(a), Math.sin(t), Math.cos(t) * Math.sin(a)]); }
    for (const y of [-0.66, -0.33, 0, 0.33, 0.66]) { const r = Math.sqrt(1 - y * y); ring((t) => [r * Math.cos(t), y, r * Math.sin(t)]); }
    x.globalAlpha = 0.55;
    x.beginPath(); x.arc(cx, cy, G * 1.025, 0, 6.2832); x.stroke();

    const Q = g.pos.map((p) => project(p, R));
    const curve = (n) => {
      const [a, b] = g.edges[n], A = Q[a], B = Q[b], bend = ((n % 5) - 2) * 0.07;
      return [A, [(A[0] + B[0]) / 2 - (B[1] - A[1]) * bend, (A[1] + B[1]) / 2 + (B[0] - A[0]) * bend], B];
    };
    for (const [lo, hi, alpha] of [[0, 0.45, 0.3], [0.45, 0.8, 0.11], [0.8, 9, 0.025]]) {
      x.globalAlpha = alpha;
      x.beginPath();
      for (let n = 0; n < g.edges.length; n++) {
        if (g.len[n] < lo || g.len[n] >= hi) continue;
        const [A, C, B] = curve(n);
        x.moveTo(A[0], A[1]);
        x.quadraticCurveTo(C[0], C[1], B[0], B[1]);
      }
      x.stroke();
    }

    if (!this.reduced.matches) {
      for (const sig of this.signals) {
        sig.t += (0.008 + (sig.e % 7) * 0.0015) * dt;
        if (sig.t >= 1) {
          const end = g.edges[sig.e][sig.r ? 0 : 1];
          this.fire[end] = 1;
          const next = g.adj[end].filter((n) => n !== sig.e && g.len[n] < 0.8);
          sig.e = next.length && Math.random() < 0.8 ? next[(Math.random() * next.length) | 0] : (Math.random() * g.edges.length) | 0;
          sig.r = g.edges[sig.e][1] === end;
          sig.t = 0;
        }
        const [A, C, B] = curve(sig.e);
        for (let k = 0; k < 4; k++) {
          let u = Math.max(0, sig.t - k * 0.03);
          if (sig.r) u = 1 - u;
          const v = 1 - u;
          x.globalAlpha = (1 - k / 4) * 0.7;
          x.fillStyle = c.ac2;
          x.beginPath();
          x.arc(v * v * A[0] + 2 * v * u * C[0] + u * u * B[0], v * v * A[1] + 2 * v * u * C[1] + u * u * B[1], 1.4 - k * 0.25, 0, 6.3);
          x.fill();
        }
      }
    }

    this.points = Q.map(([X, Y, z], i) => {
      const r = 1 + Math.sqrt(g.adj[i].length) * 0.45 * (0.5 + z), a = 0.3 + 0.7 * Math.min(1, z);
      if (!c.light) glow(X, Y, r * 3, c.glow, a * 0.45);
      x.globalAlpha = a;
      x.fillStyle = c.ac;
      x.beginPath(); x.arc(X, Y, r, 0, 6.3); x.fill();
      if (this.fire[i] > 0.02) {
        // A brief warm tint on the note itself, no halo.
        x.globalAlpha = this.fire[i] * 0.75;
        x.fillStyle = c.ac2;
        x.beginPath(); x.arc(X, Y, r + 0.5 * this.fire[i], 0, 6.3); x.fill();
        this.fire[i] *= Math.pow(0.93, dt);
      }
      return [X, Y, z, r];
    });

    const over = this.hit();
    this.cv.style.cursor = over === null ? 'grab' : 'pointer';
    x.globalAlpha = 1;
    if (over !== null) {
      x.fillStyle = c.fg;
      x.font = '600 13px sans-serif';
      const width = x.measureText(g.names[over]).width;
      x.fillText(g.names[over], Math.min(this.points[over][0] + 10, w - width - 4), this.points[over][1] - 8);
    }
  }
}

// ---------- plugin ----------

class SettingsTab extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }

  display() {
    const { containerEl: el } = this, p = this.plugin, s = p.settings;
    el.empty();
    const text = (parent, name, desc, key, placeholder, area) => new Setting(parent).setName(name).setDesc(desc).then((row) => {
      const add = (t) => t.setPlaceholder(placeholder || '').setValue(s[key]).onChange((v) => p.update({ [key]: v }));
      if (area) row.addTextArea((t) => { add(t); t.inputEl.rows = 4; }); else row.addText(add);
    });
    const toggle = (parent, name, desc, key, after) => new Setting(parent).setName(name).setDesc(desc).addToggle((t) => t.setValue(s[key]).onChange(async (v) => { await p.update({ [key]: v }); if (after) this.display(); }));

    new Setting(el).setName('Profile').setHeading();
    text(el, 'Your name', 'Used in the greeting. Leave empty for just "Good morning."', 'name');

    new Setting(el).setName('Today').setHeading();
    text(el, 'Where today\'s actions come from', 'A note path with {{date}} (for example Daily/{{date}}.md), or a folder ending in / to use its newest note with a date in its name.', 'tasksSource', 'Daily/{{date}}.md');
    text(el, 'Actions heading', 'The list under this heading in that note becomes the tick list.', 'todoHeading', 'Today');
    text(el, 'Second list heading (optional)', 'Shows a second panel from the same note, for example "Worth knowing". Empty hides it.', 'attentionHeading');
    text(el, 'Where ticks are logged', 'Ticking an action adds "Done: ..." here. {{date}} is today. The note is created if missing.', 'logPath', 'Dashboard log/{{date}}.md');
    text(el, 'Log heading', 'The heading in that note the lines go under.', 'logHeading', 'What happened');
    text(el, 'Log template (optional)', 'Path of a note to copy when creating a new log. {{date}} and {{title}} are filled in.', 'logTemplate');

    new Setting(el).setName('Shortcuts').setHeading();
    text(el, 'Folder buttons', 'One per line as folder|icon-name, shown down the left edge (up to 8). The icon is optional: use any name from lucide.dev/icons, such as inbox, briefcase or graduation-cap. Empty uses your first top-level folders.', 'rail', 'Inbox|inbox\nWork|briefcase', true);
    text(el, 'Buttons around the sphere', 'One per line as Label|note or folder (up to 6). Empty uses your top-level folders.', 'hubs', 'Home|Home\nWork|Work/Index', true);
    text(el, 'New notes go in', 'Folder for the + Note button. Empty means the vault root.', 'newNoteFolder', 'Inbox');
    text(el, 'Hide folders', 'One per line. Hidden from the sphere and the recent list.', 'hideFolders', 'Templates\nArchive', true);
    toggle(el, 'Show recent notes', 'A list of the notes you changed last.', 'showRecent');

    new Setting(el).setName('Look').setHeading();
    new Setting(el).setName('Accent colour').setDesc('Follows your Obsidian theme unless you pick one here.').addColorPicker((c) => c.setValue(/^#[0-9a-f]{6}$/i.test(s.accent) ? s.accent : '#7c5cff').onChange((v) => p.update({ accent: v })))
      .addButton((b) => b.setButtonText('Use theme').onClick(async () => { await p.update({ accent: '' }); this.display(); }));
    new Setting(el).setName('Sphere spin speed').setDesc('0 keeps it still until you drag it.').addSlider((x) => x.setLimits(0, 3, 0.25).setValue(s.spin).setDynamicTooltip().onChange((v) => p.update({ spin: v })));
    new Setting(el).setName('Signals on the sphere').setDesc('The little pulses travelling along links. 0 turns them off.').addSlider((x) => x.setLimits(0, 70, 5).setValue(s.signals).setDynamicTooltip().onChange((v) => p.update({ signals: v })));
    toggle(el, 'Textured background', 'Hexagons, stars and orbit lines behind everything.', 'background');
    toggle(el, 'Open on startup', 'Opens the dashboard when Obsidian starts.', 'openOnStart');

    new Setting(el).setName('Weather').setHeading();
    toggle(el, 'Show weather', 'Sends rounded coordinates (about 1 km) to open-meteo.com, which needs no account. Nothing else is sent.', 'weather', true);
    if (s.weather) {
      toggle(el, 'Type my coordinates', 'Off asks your device for its location instead.', 'weatherManual', true);
      if (s.weatherManual) {
        text(el, 'Latitude', 'For example 48.86', 'lat');
        text(el, 'Longitude', 'For example 2.35', 'lon');
      }
      toggle(el, 'Use Fahrenheit', '', 'fahrenheit');
    }

    if (Platform.isDesktopApp) {
      new Setting(el).setName('Claude Code (desktop only)').setHeading();
      el.createEl('p', { cls: 'setting-item-description', text: 'These need the Claude Code program installed and signed in on this computer. They run it from your vault folder and use your own login, with no API key. Neither works on mobile.' });
      toggle(el, 'Ask Claude chat', 'Adds an Ask Claude button. Claude can read and edit files in this vault only, not the .obsidian folder, and cannot run commands. Needs an up to date Claude Code.', 'chat');
      toggle(el, 'Claude usage card', 'Shows plan usage bars and a week graph. They update after each chat, or when you press Check now (which uses a few percent of your allowance).', 'usage');
      text(el, 'Path to claude (optional)', 'Only needed if it is not in ~/.local/bin (Windows too), /opt/homebrew/bin or /usr/local/bin.', 'claudePath');
    }
  }
}

class DashboardPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    this.registerView(VIEW, (leaf) => new DashboardView(leaf, this));
    this.addSettingTab(new SettingsTab(this.app, this));
    this.addRibbonIcon('layout-dashboard', 'Open dashboard', () => this.show());
    this.addCommand({ id: 'open', name: 'Open dashboard', callback: () => this.show() });
    this.app.workspace.onLayoutReady(() => { if (this.settings.openOnStart) this.show(); });
  }

  // Save, then rebuild any open dashboard so the change shows straight away.
  async update(change) {
    Object.assign(this.settings, change);
    await this.saveData(this.settings);
    this.rebuild();
  }

  rebuild = debounce(() => this.redraw(), 600, true);

  // Redraw in the tab it is already in: Settings is a separate window, where a new tab cannot be opened.
  async redraw() {
    for (const leaf of this.app.workspace.getLeavesOfType(VIEW)) {
      await leaf.setViewState({ type: 'empty' });
      await leaf.setViewState({ type: VIEW });
    }
  }

  // One dashboard only: reuse a restored tab, close any extras.
  async show() {
    const { workspace } = this.app;
    let [leaf, ...extra] = workspace.getLeavesOfType(VIEW);
    for (const other of extra) other.detach();
    if (!leaf) {
      leaf = workspace.getLeaf('tab');
      await leaf.setViewState({ type: VIEW, active: true });
    }
    await workspace.revealLeaf(leaf);
  }
}

module.exports = DashboardPlugin;
// WMO weather codes, grouped. Anything else reads as unsettled.
function weatherDesc(code) {
  const groups = [[[0], 'Clear'], [[1, 2], 'Mostly clear'], [[3], 'Cloudy'], [[45, 48], 'Fog'], [[51, 53, 55, 56, 57], 'Drizzle'], [[61, 63, 65, 66, 67, 80, 81, 82], 'Rain'], [[71, 73, 75, 77, 85, 86], 'Snow'], [[95, 96, 99], 'Thunder']];
  const g = groups.find(([codes]) => codes.includes(code));
  return g ? g[1] : 'Unsettled';
}

function parseWeather(r) {
  const c = r && r.current, d = r && r.daily;
  if (!c || typeof c.temperature_2m !== 'number' || !d || !d.temperature_2m_max || !d.temperature_2m_min) return null;
  return { temp: Math.round(c.temperature_2m), hi: Math.round(d.temperature_2m_max[0]), lo: Math.round(d.temperature_2m_min[0]), desc: weatherDesc(c.weather_code) };
}

function claudeBin(custom) {
  const home = require('os').homedir();
  return [custom, home + '/.local/bin/claude', home + '/.local/bin/claude.exe', '/opt/homebrew/bin/claude', '/usr/local/bin/claude'].find((f) => f && require('fs').existsSync(f));
}

// --restricted: no command tools, no settings files, file tools stay in the vault. It also skips CLAUDE.md, hence the prompt.
// The config folder (usually .obsidian) holds plugin code, so it is not editable. The message goes last, after "--", so it can start with "-".
function chatArgs(q, session, configDir = '.obsidian') {
  return ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--restricted', '--strict-mcp-config',
    '--allowedTools', 'Read,Glob,Grep,Edit,Write', '--disallowedTools', `Edit(${configDir}/**)`,
    '--append-system-prompt', 'If CLAUDE.md exists in this folder, read it and the files it points to before your first answer, and follow it.',
    ...(session ? ['--resume', session] : []), '--', q];
}

// One line of `claude -p --output-format stream-json`: a text chunk, the end of a turn, or nothing.
function parseStream(line) {
  let j;
  try { j = JSON.parse(line); } catch (e) { return null; }
  const d = j && j.type === 'stream_event' && j.event && j.event.delta;
  if (d && d.type === 'text_delta' && typeof d.text === 'string') return { text: d.text };
  if (j && j.type === 'rate_limit_event') {
    const w = j.rate_limit_info && j.rate_limit_info.unifiedWindows, usage = {};
    for (const k of ['five_hour', 'seven_day']) if (w && w[k] && typeof w[k].utilization === 'number') usage[k] = { u: w[k].utilization, resetsAt: w[k].resetsAt };
    return Object.keys(usage).length ? { usage } : null;
  }
  if (j && j.type === 'result') return { done: true, session: j.session_id || null, error: j.is_error ? (j.result || 'Claude failed') : false };
  return null;
}

// A window whose reset time has passed has started again, so it reads 0%.
function usageBars(usage, nowSec) {
  if (!usage) return [];
  return [['five_hour', '5 hours'], ['seven_day', '7 days']].filter(([k]) => usage[k]).map(([k, label]) => {
    const w = usage[k], live = w.resetsAt > nowSec;
    return { label, pct: live ? Math.round(w.u * 100) : 0, resetsAt: live ? w.resetsAt : null };
  });
}

const WEEK = 7 * 86400000;

// Keeps a week of readings; a reading under a minute after the last one replaces it.
function addReading(hist, usage, now) {
  const pct = (w) => (w && typeof w.u === 'number' ? Math.round(w.u * 100) : null);
  const pt = { t: now, f: pct(usage.five_hour), s: pct(usage.seven_day) };
  const keep = (hist || []).filter((r) => r.t >= now - WEEK);
  if (keep.length && now - keep[keep.length - 1].t < 60000) keep.pop();
  return [...keep, pt];
}

// SVG path for one series over the last 7 days, y from 0 to 100 percent.
function linePath(hist, key, now, w, h) {
  const pts = (hist || []).filter((r) => typeof r[key] === 'number');
  const n = (v) => +v.toFixed(1);
  return pts.map((r, i) => `${i ? 'L' : 'M'}${n(Math.max(0, (r.t - (now - WEEK)) / WEEK * w))} ${n(h - r[key] / 100 * h)}`).join('');
}

module.exports.View = DashboardView;
module.exports.logic = { chatArgs, claudeBin, addReading, linePath, usageBars, parseStream, weatherDesc, parseWeather, parseSection, newestDated, fillPath, parseTargets, parseRail, clean, ticked, fillTemplate, addLine, removeLine, layout };
