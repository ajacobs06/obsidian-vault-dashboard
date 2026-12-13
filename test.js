const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const load = Module._load;
const notices = [];
let fakeSpawn;
Module._load = function (id, ...rest) {
  if (id === 'child_process') return { spawn: (...a) => fakeSpawn(...a) };
  if (id === 'obsidian') return { Plugin: class {}, PluginSettingTab: class {}, Setting: class {}, ItemView: class {}, Modal: class {}, Notice: class { constructor(m) { notices.push(m); } }, Platform: { isDesktopApp: true }, setIcon(el) { el.text = ''; }, debounce: (f) => f };
  return load.call(this, id, ...rest);
};
const { logic: L } = require('./main.js');

const LOG = '---\nstatus: stub\nsummary: ""\ncreated: {{date}}\nupdated: {{date}}\n---\nUp: [[Home]]\n\n# {{title}}\n\n## What happened\n- \n\n## Related\n- [[Vault conventions]]\n';

test('parses numbered and bold-grouped lists', () => {
  const md = '## Do today\n\n**Checks**\n1. A\n\n**Homelab**\n- B\n## Worth knowing\n- C';
  assert.deepStrictEqual(L.parseSection(md, 'Do today'), ['A', 'B']);
  assert.deepStrictEqual(L.parseSection(md, 'Nope'), []);
});
test('picks the newest dated note', () => {
  const got = L.newestDated(['x/Briefing 2026-12-09.md', 'x/2026-12-11 plan.md', 'x/other.md']);
  assert.deepStrictEqual(got, { path: 'x/2026-12-11 plan.md', date: '2026-12-11' });
  assert.strictEqual(L.newestDated([]), null);
});
test('headings can be any level and end at the next heading of the same or higher level', () => {
  const md = '# Today\n- a\n### Sub\n- b\n# Next\n- c';
  assert.deepStrictEqual(L.parseSection(md, 'today'), ['a', 'b']);
  assert.deepStrictEqual(L.parseSection(md, 'Sub'), ['b']);
});
test('checkbox markers are stripped from items', () => {
  assert.deepStrictEqual(L.parseSection('## Today\n- [ ] A\n- [x] B\n* [X] C\n1. D', 'Today'), ['A', 'B', 'C', 'D']);
});
test('fillPath puts the date into a path pattern', () => {
  assert.strictEqual(L.fillPath('Daily/{{date}}.md', '2026-12-11'), 'Daily/2026-12-11.md');
});
test('parseTargets reads Label|target lines and skips blanks', () => {
  assert.deepStrictEqual(L.parseTargets('Projects|Projects hub\n\n  inbox  \nCareer|Career/Index.md', 6), [
    { label: 'Projects', target: 'Projects hub' }, { label: 'inbox', target: 'inbox' }, { label: 'Career', target: 'Career/Index.md' }]);
  assert.strictEqual(L.parseTargets('a\nb\nc', 2).length, 2);
  assert.deepStrictEqual(L.parseTargets('x/Plan.md', 6), [{ label: 'Plan', target: 'x/Plan.md' }]);
});
test('neutralises markup', () => {
  const s = L.clean('# see ![[x]] <img src=y>\nnow');
  assert.doesNotMatch(s, /[[\]<>\n]/);
  assert.doesNotMatch(s, /^#/);
});
test('fills template', () => {
  const s = L.fillTemplate(LOG, '2026-12-11');
  assert.doesNotMatch(s, /\{\{/);
  assert.match(s, /# 2026-12-11/);
});
test('add replaces the empty bullet', () => {
  const s = L.addLine(L.fillTemplate(LOG, '2026-12-10'), '- Done: A', '2026-12-11');
  assert.ok(s.split('\n').includes('- Done: A'));
  assert.ok(!s.split('\n').includes('- '));
    assert.match(s, /updated: 2026-12-11/);
  assert.strictEqual(L.addLine(s, '- Done: A', '2026-12-11'), s);
});
test('add appends after existing lines', () => {
  const s = L.addLine('## What happened\n- one\n\n## Chats\n- c\n', '- two', 'd');
  assert.strictEqual(s, '## What happened\n- one\n- two\n\n## Chats\n- c\n');
});
test('add creates a missing section at the end', () => {
  const s = L.addLine('# x\n\n## Related\n- r\n', '- Done: A', 'd');
  assert.match(s, /## Related\n- r\n\n## What happened\n- Done: A\n$/);
});
test('add uses the heading it is given', () => {
  assert.strictEqual(L.addLine('## Log\n- one\n', '- two', 'd', 'Log'), '## Log\n- one\n- two\n');
});
test('remove deletes only the exact line', () => {
  const s = L.removeLine('## What happened\n- Done: A\n- Done: AB\n', '- Done: A', 'd');
  assert.strictEqual(s, '## What happened\n- Done: AB\n');
});
test('layout fills a sphere', () => {
  const edges = Array.from({ length: 399 }, (_, i) => [i, i + 1]);
  const a = L.layout(400, edges);
  assert.deepStrictEqual(a, L.layout(400, edges));
  assert.strictEqual(a.length, 400);
  assert.ok(a.every((p) => Math.hypot(...p) <= 1.000001));
  assert.ok(a.filter((p) => Math.hypot(...p) < 0.5).length >= 40);
  assert.deepStrictEqual(L.layout(0, []), []);
  assert.strictEqual(L.layout(1, []).length, 1);
});
test('strips comments, tags and code marks', () => {
  assert.strictEqual(L.clean('a %% b #tag `wiki/x.md` [[#H]]'), 'a b tag wiki/x.md H');
});
test('knows where an item was ticked', () => {
  assert.strictEqual(L.ticked('- Done: A', '- Done: A\n', ''), 'today');
  assert.strictEqual(L.ticked('- Done: A', '', 'x\r\n- Done: A\r\n'), 'earlier');
  assert.strictEqual(L.ticked('- Done: A', '', '- Done: AB'), null);
});

test('parseWeather turns an Open-Meteo reply into a short summary', () => {
  const r = { current: { temperature_2m: 11.6, weather_code: 61 }, daily: { temperature_2m_max: [13.2], temperature_2m_min: [7.4] } };
  assert.deepStrictEqual(L.parseWeather(r), { temp: 12, hi: 13, lo: 7, desc: 'Rain' });
});
test('parseWeather survives a bad reply', () => {
  assert.strictEqual(L.parseWeather({}), null);
  assert.strictEqual(L.parseWeather(null), null);
});
test('weatherDesc covers unknown codes', () => {
  assert.strictEqual(L.weatherDesc(0), 'Clear');
  assert.strictEqual(L.weatherDesc(999), 'Unsettled');
});

test('parseStream pulls text deltas, ignores thinking, and reads the final session id', () => {
  const ev = (delta) => JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', index: 1, delta } });
  assert.deepStrictEqual(L.parseStream(ev({ type: 'text_delta', text: 'Hi' })), { text: 'Hi' });
  assert.strictEqual(L.parseStream(ev({ type: 'thinking_delta', thinking: 'x' })), null);
  assert.deepStrictEqual(L.parseStream(JSON.stringify({ type: 'result', session_id: 's1', is_error: false })), { done: true, session: 's1', error: false });
  assert.deepStrictEqual(L.parseStream(JSON.stringify({ type: 'result', session_id: 's2', is_error: true, result: 'Not logged in' })), { done: true, session: 's2', error: 'Not logged in' });
});
test('parseStream survives junk lines', () => {
  assert.strictEqual(L.parseStream('not json'), null);
  assert.strictEqual(L.parseStream(''), null);
  assert.strictEqual(L.parseStream('{"type":"system"}'), null);
});

test('parseStream reads plan usage from a rate limit event', () => {
  const line = JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: 0.07, resetsAt: 1000 }, seven_day: { utilization: 0.05, resetsAt: 9000 } } } });
  assert.deepStrictEqual(L.parseStream(line), { usage: { five_hour: { u: 0.07, resetsAt: 1000 }, seven_day: { u: 0.05, resetsAt: 9000 } } });
  assert.strictEqual(L.parseStream('{"type":"rate_limit_event","rate_limit_info":{}}'), null);
});
test('usageBars gives whole percents and treats a past reset as empty', () => {
  const u = { five_hour: { u: 0.074, resetsAt: 1000 }, seven_day: { u: 0.5, resetsAt: 50 } };
  assert.deepStrictEqual(L.usageBars(u, 100), [{ label: '5 hours', pct: 7, resetsAt: 1000 }, { label: '7 days', pct: 0, resetsAt: null }]);
  assert.deepStrictEqual(L.usageBars(null, 100), []);
});

test('addReading appends, replaces a reading under a minute old, and drops anything over 7 days', () => {
  const D = 86400000, now = 10 * D;
  const old = { t: now - 8 * D, f: 1, s: 1 }, a = { t: now - 120000, f: 5, s: 2 };
  assert.deepStrictEqual(L.addReading([old, a], { five_hour: { u: 0.07 }, seven_day: { u: 0.03 } }, now), [a, { t: now, f: 7, s: 3 }]);
  const b = { t: now - 30000, f: 5, s: 2 };
  assert.deepStrictEqual(L.addReading([b], { five_hour: { u: 0.08 }, seven_day: { u: 0.03 } }, now), [{ t: now, f: 8, s: 3 }]);
  assert.deepStrictEqual(L.addReading(undefined, { five_hour: { u: 0.5 } }, now), [{ t: now, f: 50, s: null }]);
});
test('linePath scales readings to the box and skips missing values', () => {
  const D = 86400000, now = 7 * D;
  const h = [{ t: 0, f: 0, s: null }, { t: now, f: 100, s: 50 }];
  assert.strictEqual(L.linePath(h, 'f', now, 200, 100), 'M0 100L200 0');
  assert.strictEqual(L.linePath(h, 's', now, 200, 100), 'M200 50');
  assert.strictEqual(L.linePath([], 'f', now, 200, 100), '');
});

// Settings open in their own window, where a new tab cannot be made, so a redraw must reuse the leaf.
test('redraw refreshes open dashboards in place, without closing or creating tabs', async () => {
  const calls = [];
  const leaf = { setViewState: async (s) => calls.push(s.type), detach: () => calls.push('detach') };
  const plugin = { app: { workspace: { getLeavesOfType: () => [leaf], getLeaf: () => calls.push('getLeaf') } } };
  await require('./main.js').prototype.redraw.call(plugin);
  assert.deepStrictEqual(calls, ['empty', 'vault-dashboard']);
});

test('parseRail reads folder|icon lines, with a plain folder icon by default', () => {
  assert.deepStrictEqual(L.parseRail('inbox|inbox\n\n raw/Uni | graduation-cap \nwiki/projects\nx|', 8), [
    { target: 'inbox', icon: 'inbox' }, { target: 'raw/Uni', icon: 'graduation-cap' }, { target: 'wiki/projects', icon: 'folder' }, { target: 'x', icon: 'folder' }]);
  assert.strictEqual(L.parseRail('a\nb\nc', 2).length, 2);
});

test('the chat runs restricted, cannot edit .obsidian, and passes the message last', () => {
  const a = L.chatArgs('- say ok', null, '.cfg');
  assert.deepStrictEqual(a.slice(-2), ['--', '- say ok']);
  for (const flag of ['--restricted', '--strict-mcp-config']) assert.ok(a.includes(flag), flag);
  assert.strictEqual(a[a.indexOf('--disallowedTools') + 1], 'Edit(.cfg/**)');
  assert.match(a[a.indexOf('--append-system-prompt') + 1], /CLAUDE\.md/);
  assert.ok(!a.includes('--resume'));
  assert.strictEqual(L.chatArgs('q', 's1')[L.chatArgs('q', 's1').indexOf('--resume') + 1], 's1');
});
test('lines can be added and removed in notes with Windows line endings', () => {
  assert.strictEqual(L.removeLine('## What happened\r\n- Done: A\r\n', '- Done: A', 'd'), '## What happened\r\n');
  assert.strictEqual(L.addLine('## What happened\r\n- x\r\n\r\n## R\r\n', '- y', 'd'), '## What happened\r\n- x\r\n- y\r\n\r\n## R\r\n');
  assert.strictEqual(L.addLine('# x\r\n', '- y', 'd'), '# x\r\n\r\n## What happened\r\n- y\r\n');
});
test('writing finds the log heading the same way reading does', () => {
  assert.strictEqual(L.addLine('### what happened\n- x\n', '- y', 'd'), '### what happened\n- x\n- y\n');
  assert.strictEqual(L.addLine('## What happened\n- x\n# Next\ntext\n', '- y', 'd'), '## What happened\n- x\n- y\n# Next\ntext\n');
  const fenced = '## What happened\n```sh\n# comment\n```\n## R\n';
  assert.strictEqual(L.addLine(fenced, '- y', 'd'), '## What happened\n```sh\n# comment\n```\n- y\n## R\n');
});
test('reports which items are already done in the note', () => {
  const done = new Set();
  assert.deepStrictEqual(L.parseSection('## Today\n- [x] A\n- [ ] B\n- [X] **C**\n- D', 'Today', done), ['A', 'B', 'C', 'D']);
  assert.deepStrictEqual([...done], ['A', 'C']);
});
test('the log template is found without ".md"', async () => {
  let made;
  const files = { 'Templates/Log.md': '# mine {{date}}\n## What happened\n- \n' };
  const view = { s: { logPath: 'Log.md', logTemplate: 'Templates/Log', logHeading: 'What happened' }, refresh() {}, app: {
    metadataCache: { getFirstLinkpathDest: (l) => (files[l + '.md'] ? { path: l + '.md' } : null) },
    vault: { getAbstractFileByPath: (p) => (files[p] ? p : null), cachedRead: async (p) => files[p], create: async (p, t) => { made = t; return p; }, process: async () => {} } } };
  await require('./main.js').View.prototype.editRecap.call(view, (md) => md);
  assert.match(made, /^# mine \d{4}-/);
});
test('Check now says when no reading came back, and reads output as UTF-8', () => {
  const { EventEmitter } = require('node:events');
  let proc, encoding;
  fakeSpawn = () => { proc = new EventEmitter(); proc.stdout = new EventEmitter(); proc.stdout.setEncoding = (e) => { encoding = e; }; return proc; };
  const view = { s: { claudePath: process.execPath }, app: { vault: { adapter: {} } }, setUsage() {} };
  notices.length = 0;
  require('./main.js').View.prototype.checkUsage.call(view);
  proc.stdout.emit('data', JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in' }) + '\n');
  proc.emit('close', 1);
  assert.match(notices.at(-1), /Could not read Claude usage.*Not logged in/);
  assert.strictEqual(encoding, 'utf8');
  assert.strictEqual(view.checking, false);
  require('./main.js').View.prototype.checkUsage.call(view);
  proc.emit('error', new Error('boom'));
  assert.strictEqual(view.checking, false, 'a failed launch frees the button');
});
test('finds claude.exe in the home folder on Windows', () => {
  const fs = require('node:fs'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'vd-'));
  fs.mkdirSync(dir + '/.local/bin', { recursive: true });
  fs.writeFileSync(dir + '/.local/bin/claude.exe', '');
  const old = process.env.HOME;
  process.env.HOME = dir;
  try { assert.strictEqual(L.claudeBin(''), dir + '/.local/bin/claude.exe'); }
  finally { process.env.HOME = old; fs.rmSync(dir, { recursive: true }); }
});

test('a button with an icon and text keeps its text', () => {
  const parent = { createEl: (tag, o) => ({ text: o.text, appendText(t) { this.text += t; }, addEventListener() {} }) };
  const button = require('./main.js').View.prototype.button;
  assert.strictEqual(button(parent, ' Ask Claude', 'l', () => {}, 'sparkles').text, ' Ask Claude');
  assert.strictEqual(button(parent, '', 'l', () => {}, 'folder').text, '');
});
