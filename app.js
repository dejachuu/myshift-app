/* Shift Tracker - the app's screens. Loaded fresh from GitHub each time the app opens. */
(function () {
  'use strict';

  const UI_VERSION = '2.0.4';
  const R = window.Roster;
  const N = window.MyShiftNative || null;
  const HEADLESS = /[?&]headless=1/.test(location.search);

  const DEFAULTS = {
    name: '',
    url: '',  // the APK supplies the default sheet link (see Store.java)
    remind: true,
    lead: 60,
    hidden: [],
    hours: 'M=07:00-17:00, A=11:00-21:00, N=16:00-02:00, E=14:00-00:00',
  };

  // ---------------------------------------------------------------- state
  const S = {
    settings: loadSettings(),
    roster: { people: [], timings: {} },
    screen: 'home',
    cal: null,          // {y, m} month shown in the calendar
    teamDate: null,     // Date shown in the team view
    syncing: false,
    error: '',
    synced: +localStorage.getItem('ms.synced') || 0,
  };

  function loadSettings() {
    try {
      const saved = JSON.parse(localStorage.getItem('ms.settings') || 'null');
      if (saved) return Object.assign({}, DEFAULTS, saved);
    } catch (e) { /* fall through */ }
    // First run after updating from the old native app: take its settings.
    let legacy = {};
    try { legacy = N ? JSON.parse(N.legacySettings() || '{}') : {}; } catch (e) { legacy = {}; }
    const s = Object.assign({}, DEFAULTS, legacy);
    localStorage.setItem('ms.settings', JSON.stringify(s));
    return s;
  }

  const saveSettings = () => localStorage.setItem('ms.settings', JSON.stringify(S.settings));
  const hours = () => R.parseHours(S.settings.hours);

  // ---------------------------------------------------------------- dates
  const DOW = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const isoOf = d => R.iso(d.getFullYear(), d.getMonth() + 1, d.getDate());
  const dayOnly = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const addDays = (d, k) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + k);
  const today = () => dayOnly(new Date());
  const sameDay = (a, b) => isoOf(a) === isoOf(b);
  const longDate = d => `${DOW[d.getDay()]}, ${d.getDate()} ${MON[d.getMonth()].slice(0, 3)}`;

  function fmtTime(d) {
    const h = d.getHours() % 12 || 12, m = d.getMinutes();
    return (m ? `${h}:${R.pad(m)}` : `${h}`) + (d.getHours() < 12 ? ' AM' : ' PM');
  }
  const range = s => (s.start ? `${fmtTime(s.start)} – ${fmtTime(s.end)}` : '');

  function dur(ms) {
    const m = Math.max(0, Math.round(ms / 60000));
    const h = Math.floor(m / 60), r = m % 60;
    if (h >= 24) return `${Math.floor(h / 24)}d ${h % 24}h`;
    return h ? `${h}h ${R.pad(r)}m` : `${r}m`;
  }

  function status(s, now) {
    if (!s.start) return '';
    if (now < s.start) return 'upcoming';
    if (now < s.end) return 'ongoing';
    return 'done';
  }

  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------------------------------------------------------------- data
  const me = () => S.roster.people.find(p => p.key === R.norm(S.settings.name));
  function shiftOf(person, date) {
    const iso = isoOf(date);
    return R.describe(person ? person.days[iso] : '', iso, hours());
  }
  const myShift = date => shiftOf(me(), date);

  function csvUrl(url) {
    const id = /\/d\/([A-Za-z0-9_-]+)/.exec(url || '');
    if (!id) return url;
    const gid = /gid=(\d+)/.exec(url);
    return `https://docs.google.com/spreadsheets/d/${id[1]}/export?format=csv${gid ? '&gid=' + gid[1] : ''}`;
  }

  // Native download (no browser CORS limits); plain fetch when opened in a normal browser.
  let cbSeq = 0;
  const cbs = {};
  window.__nativeCb = (id, ok, text) => { const cb = cbs[id]; delete cbs[id]; if (cb) cb(ok, text); };
  function getText(url) {
    if (N && N.fetchText) {
      return new Promise((resolve, reject) => {
        const id = 'c' + (++cbSeq);
        cbs[id] = (ok, text) => (ok ? resolve(text) : reject(new Error(text)));
        N.fetchText(url, id);
      });
    }
    return fetch(url, { cache: 'no-store' }).then(r => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    });
  }

  // Names to leave out of the app. Older APKs supply them; keep them saved on the phone from then on.
  try {
    const fromApk = N && N.hiddenNames ? JSON.parse(N.hiddenNames()) : [];
    if (fromApk.length) { S.settings.hidden = fromApk; saveSettings(); }
  } catch (e) { /* ignore */ }
  const hidden = S.settings.hidden || [];

  function loadCached() {
    S.roster = R.parse(localStorage.getItem('ms.csv') || '', new Date(), hidden);
  }

  async function sync(manual) {
    if (S.syncing) return;
    if (!S.settings.url) { S.error = 'Add your Google Sheet link in Settings.'; return; }
    S.syncing = true; S.error = '';
    if (!HEADLESS) { refreshChrome(); }
    try {
      const text = await getText(csvUrl(S.settings.url));
      if (text.trim().startsWith('<')) throw new Error('Got a web page instead of the sheet. Is it shared as "Anyone with the link"?');
      const before = localStorage.getItem('ms.csv');
      localStorage.setItem('ms.csv', text);
      S.synced = Date.now();
      localStorage.setItem('ms.synced', String(S.synced));
      loadCached();
      pushToNative();
      if (manual) toast(before === text ? 'Already up to date ✓' : 'Roster updated ✨');
      if (!HEADLESS && before !== text) render(false);
    } catch (e) {
      S.error = (e && e.message) || 'Sync failed';
      if (manual) toast('Could not sync. Showing saved roster');
    } finally {
      S.syncing = false;
      if (!HEADLESS) refreshChrome();
    }
  }

  /** Hands the next weeks to the widget and schedules reminders. */
  function pushToNative() {
    if (!N) return;
    const t = today();
    const days = [];
    for (let k = -2; k <= 60; k++) {
      const d = addDays(t, k);
      const s = myShift(d);
      if (!s.raw) continue;
      days.push({
        date: isoOf(d), code: s.base, label: s.title, color: s.color, note: s.note,
        start: s.start ? `${R.pad(s.start.getHours())}:${R.pad(s.start.getMinutes())}` : '',
        end: s.end ? `${R.pad(s.end.getHours())}:${R.pad(s.end.getMinutes())}` : '',
      });
    }
    N.saveSchedule(JSON.stringify({ name: S.settings.name, days }));

    const rem = [];
    if (S.settings.remind) {
      const now = Date.now();
      for (let k = -1; k <= 21; k++) {
        const s = myShift(addDays(t, k));
        if (!s.start) continue;
        const at = s.start.getTime() - S.settings.lead * 60000;
        if (at <= now) continue;
        rem.push({
          at,
          title: `${s.emoji} ${s.title} shift in ${S.settings.lead >= 60 ? (S.settings.lead / 60) + ' hour' + (S.settings.lead > 60 ? 's' : '') : S.settings.lead + ' min'}`,
          body: `${range(s)} · ${longDate(s.start)}${s.note ? ' · ' + s.note : ''}`,
        });
      }
    }
    N.setReminders(JSON.stringify(rem));
  }

  function nextReminder() {
    if (!S.settings.remind) return null;
    const now = Date.now();
    for (let k = -1; k <= 21; k++) {
      const s = myShift(addDays(today(), k));
      if (s.start && s.start.getTime() - S.settings.lead * 60000 > now) return s;
    }
    return null;
  }

  // ---------------------------------------------------------------- bits of UI
  const haptic = (ms = 8) => { try { N && N.haptic(ms); } catch (e) { /* ignore */ } };

  const ICON = {
    refresh: '<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
    gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  };

  const PLANT = `<svg class="plant" viewBox="0 0 40 44" aria-hidden="true">
    <path class="leaf" d="M20 30 C14 22 12 12 13 2 C17 10 20 20 21 30Z" fill="#3FAF5A"/>
    <path class="leaf" d="M20 30 C21 20 24 10 30 4 C28 14 25 22 22 30Z" fill="#5FCB6E"/>
    <path class="leaf" d="M19 30 C14 26 9 22 6 14 C12 18 16 22 21 29Z" fill="#2F8F45"/>
    <path d="M9 29h22l-3 14H12z" fill="#E07B4A"/><path d="M8 27h24v4H8z" fill="#C8653A"/>
  </svg>`;

  function greeting() {
    const h = new Date().getHours();
    if (h < 5) return 'Up late';
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
  }

  function chip(st) {
    if (!st) return '';
    return `<span class="chip ${st}"><i class="dot"></i>${st.toUpperCase()}</span>`;
  }

  function shiftCard(label, date, s, big) {
    const now = new Date();
    const st = status(s, now);
    let extra = '';
    if (big && st === 'ongoing') {
      const pct = Math.min(100, (now - s.start) / (s.end - s.start) * 100);
      extra = `<div class="progress"><div data-pct="${pct.toFixed(1)}"></div></div>
        <div class="cd"><span>Started ${fmtTime(s.start)}</span><span><b data-left>${dur(s.end - now)}</b> left</span></div>`;
    } else if (big && st === 'upcoming') {
      extra = `<div class="cd"><span>Starts in <b data-until>${dur(s.start - now)}</b></span><span></span></div>`;
    } else if (big && st === 'done') {
      extra = `<div class="cd"><span>Shift done. Nice work 🎉</span><span></span></div>`;
    }
    if (big) {
      // Last night's shift still running past midnight?
      const y = myShift(addDays(date, -1));
      if (y.start && now < y.end && now >= y.start) {
        extra += `<div class="carry">🌙 Yesterday's ${esc(y.title)} shift is on until ${fmtTime(y.end)} (<span data-ycarry>${dur(y.end - now)}</span> left)</div>`;
      }
    }
    const time = s.start ? range(s) : s.kind === 'off' ? 'Enjoy your day off' : s.kind === 'leave' ? 'On leave' : s.kind === 'none' ? 'Nothing on the roster' : '';
    return `<div class="card hero press ${big ? '' : 'small'}" style="--c:${s.color}" data-go="${big ? 'cheer' : 'cal'}">
      <div class="glow"></div>
      <div class="row"><span class="eyebrow">${label} · <b>${longDate(date)}</b></span>${big ? chip(st) : st === 'upcoming' ? chip('upcoming') : ''}</div>
      <div class="shift-title"><span class="emoji">${s.emoji}</span><span class="name">${esc(s.title)}</span></div>
      <div class="time">${time}</div>
      ${s.note ? `<div class="note">📝 ${esc(s.note)}</div>` : ''}
      ${extra}
    </div>`;
  }

  // ---------------------------------------------------------------- screens
  function homeScreen() {
    const t = today();
    if (!S.roster.people.length) {
      return `${topbar(true)}
        ${S.syncing ? '<div class="skel"></div><div class="skel" style="height:120px"></div>' : `
        <div class="card"><div class="eyebrow">Let's get you set up</div>
        <p style="color:var(--muted);line-height:1.6">${S.error ? esc(S.error) : 'Pull your roster from the Google Sheet to begin.'}</p>
        <button class="primary" data-go="settings">Open settings</button></div>`}
        ${footer()}`;
    }
    if (!me()) {
      return `${topbar(true)}
        <div class="card"><div class="eyebrow">Who are you?</div>
        <p style="color:var(--muted);line-height:1.6">Couldn't find “${esc(S.settings.name)}” in the sheet. Pick your name:</p>
        <div class="name-chips">${S.roster.people.map(p => `<button data-pick="${esc(p.name)}">${esc(p.name)}</button>`).join('')}</div></div>
        ${footer()}`;
    }
    const rows = [];
    for (let k = 2; k <= 8; k++) {
      const d = addDays(t, k), s = myShift(d);
      rows.push(`<div class="up-row press" data-day="${isoOf(d)}" style="--c:${s.color}">
        <div class="up-day"><div class="dw">${DOW[d.getDay()].slice(0, 3)}</div><div class="dn">${d.getDate()}</div></div>
        <span class="pill">${s.emoji} ${esc(s.title)}</span>
        <span class="up-time">${s.start ? range(s) : ''}</span>
      </div>`);
    }
    return `<div class="stagger">
      ${topbar(true)}
      <div class="greeting">${greeting()}, <b>${esc(S.settings.name)}</b> <span class="wave">👋</span></div>
      ${shiftCard('Today', t, myShift(t), true)}
      ${shiftCard('Tomorrow', addDays(t, 1), myShift(addDays(t, 1)), false)}
      <div class="duo">
        <button class="nav-btn press" data-go="calendar"><span class="ico">📅</span>Calendar</button>
        <button class="nav-btn press" data-go="team"><span class="ico">👥</span>Team</button>
      </div>
      <div class="card"><div class="eyebrow list-title">Coming up</div>${rows.join('')}</div>
      ${footer()}
    </div>`;
  }

  function topbar(home, title) {
    if (home) {
      return `<div class="topbar">${PLANT}<h1>Shift Tracker</h1>
        <button class="icon-btn ${S.syncing ? 'spin' : ''}" data-go="refresh" aria-label="Refresh">${ICON.refresh}</button>
        <button class="icon-btn" data-go="settings" aria-label="Settings">${ICON.gear}</button></div>`;
    }
    return `<div class="topbar"><button class="back" data-go="home">‹ BACK</button><h1>${title}</h1></div>`;
  }

  function footer() {
    const n = nextReminder();
    const ago = S.synced ? timeAgo(S.synced) : 'never';
    return `<div class="foot" id="foot">
      ${esc(S.settings.name)} · ${S.syncing ? 'syncing…' : 'synced ' + ago}
      ${S.error ? `<br><span class="err">⚠ ${esc(S.error)}</span>` : ''}
      ${n ? `<br>Next: ${esc(n.title)} shift · reminder ${DOW[n.start.getDay()].slice(0, 3)} ${n.start.getDate()}, ${fmtTime(new Date(n.start.getTime() - S.settings.lead * 60000))}` : ''}
      <br>Version ${esc(appVersion())} · UI ${UI_VERSION}
    </div>`;
  }

  function appVersion() { try { return N ? N.appVersion() : 'web'; } catch (e) { return '?'; } }

  function timeAgo(t) {
    const m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} h ago`;
    return `${Math.round(h / 24)} d ago`;
  }

  function calendarScreen() {
    const t = today();
    const { y, m } = S.cal;
    const first = new Date(y, m - 1, 1);
    const lead = (first.getDay() + 6) % 7; // Monday first
    const days = new Date(y, m, 0).getDate();
    const cells = [];
    const counts = {};
    let i = 0;
    for (let k = -lead; k < Math.ceil((lead + days) / 7) * 7 - lead; k++) {
      const d = new Date(y, m - 1, 1 + k);
      const other = d.getMonth() !== m - 1;
      const s = myShift(d);
      if (!other && s.raw) counts[s.title] = counts[s.title] || { n: 0, c: s.color, e: s.emoji, o: Object.keys(counts).length };
      if (!other && s.raw) counts[s.title].n++;
      const code = s.raw ? (s.base.length <= 3 ? s.base : s.base.slice(0, 2)) : '';
      cells.push(`<button class="tile ${other ? 'other' : ''} ${sameDay(d, t) ? 'today' : ''} ${s.raw ? '' : 'blank'}"
        style="--c:${s.raw ? s.color : '#3A3F48'};--i:${i++}" data-day="${isoOf(d)}">
        <span class="d">${d.getDate()}</span><span class="c">${esc(code)}</span></button>`);
    }
    const order = ['Week Off', 'Morning', 'Afternoon', 'Evening', 'Night'];
    const legend = Object.entries(counts)
      .sort((a, b) => ((order.indexOf(a[0]) + 1) || 99) - ((order.indexOf(b[0]) + 1) || 99))
      .map(([k, v]) => `<span class="pill" style="--c:${v.c}">${v.e} ${esc(k)} <b>${v.n}</b></span>`).join('');
    return `${topbar(false, 'Calendar')}
      <div class="card month-bar" id="swipe">
        <button class="arrow" data-go="prev-month" aria-label="Previous month">‹</button>
        <button class="m" data-go="this-month">${MON[m - 1]} ${y}</button>
        <button class="arrow" data-go="next-month" aria-label="Next month">›</button>
      </div>
      <div class="card cal" id="swipe2">
        <div class="wk">${['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'].map(w => `<div>${w}</div>`).join('')}</div>
        <div class="grid">${cells.join('')}</div>
      </div>
      <div class="legend">${legend}</div>
      <div class="hint">Tap a day to see everyone's shifts · swipe to change month · tap the month to jump to today.</div>`;
  }

  function sortPeople(date) {
    const kindOrder = { work: 0, other: 1, leave: 2, off: 3, none: 4 };
    return S.roster.people
      .map(p => ({ p, s: shiftOf(p, date) }))
      .filter(x => x.s.raw)
      .sort((a, b) => (kindOrder[a.s.kind] - kindOrder[b.s.kind])
        || ((a.s.start ? a.s.start.getTime() : 0) - (b.s.start ? b.s.start.getTime() : 0))
        || a.p.name.localeCompare(b.p.name));
  }

  function teamScreen(dir) {
    const d = S.teamDate, t = today();
    const label = sameDay(d, t) ? 'Today' : sameDay(d, addDays(t, 1)) ? 'Tomorrow' : sameDay(d, addDays(t, -1)) ? 'Yesterday' : DOW[d.getDay()];
    const now = new Date();
    const list = sortPeople(d).map(({ p, s }, i) => {
      const isMe = p.key === R.norm(S.settings.name);
      const st = status(s, now);
      return `<div class="card person ${isMe ? 'me' : ''}" style="--c:${s.color};--i:${i}">
        <div class="avatar">${esc(p.name.slice(0, 1).toUpperCase())}</div>
        <div class="who">${esc(p.name)}${isMe ? ' (you)' : ''}${s.note ? `<small>📝 ${esc(s.note)}</small>` : ''}</div>
        <div class="what"><div class="t">${s.emoji} ${esc(s.title)}</div>
          ${s.start ? `<div class="h">${range(s)}</div>` : ''}${sameDay(d, t) || st === 'ongoing' ? chip(st) : ''}</div>
      </div>`;
    });
    return `${topbar(false, 'Team')}
      <div class="card month-bar day-bar" id="swipe">
        <button class="arrow" data-go="prev-day" aria-label="Previous day">‹</button>
        <button data-go="team-today"><div class="eyebrow">${label}</div><div class="m">${longDate(d)}</div></button>
        <button class="arrow" data-go="next-day" aria-label="Next day">›</button>
      </div>
      <div class="stagger team-list ${dir ? 'slide-' + dir : ''}" id="swipe2">${list.join('') || '<div class="card" style="color:var(--muted)">Nobody on the roster for this day.</div>'}</div>
      <div class="hint">Swipe or use the arrows to change day · tap the date to jump back to today.</div>`;
  }

  function settingsScreen() {
    const s = S.settings;
    const names = S.roster.people.map(p => `<button class="${p.key === R.norm(s.name) ? 'on' : ''}" data-pick="${esc(p.name)}">${esc(p.name)}</button>`).join('');
    const leads = [30, 60, 90, 120].map(v => `<button class="${s.lead === v ? 'on' : ''}" data-lead="${v}">${v < 60 ? v + ' min' : v / 60 + ' h'}</button>`).join('');
    const upd = N && N.updateStatus ? N.updateStatus() : '';
    let problem = '';
    try { problem = N && N.lastProblem ? N.lastProblem() : ''; } catch (e) { problem = ''; }
    return `${topbar(false, 'Settings')}
      <div class="stagger">
      <div class="card">
        <div class="field"><label>Your name (as in the sheet)</label>
          <input type="text" id="f-name" value="${esc(s.name)}" autocomplete="off">
          ${names ? `<div class="name-chips">${names}</div>` : ''}</div>
        <div class="field"><label>Google Sheet link</label>
          <input type="url" id="f-url" value="${esc(s.url)}" autocomplete="off"></div>
      </div>
      <div class="card">
        <div class="toggle-row"><span>🔔 Remind me before my shift</span><button class="switch ${s.remind ? 'on' : ''}" id="f-remind" aria-label="Reminders"></button></div>
        <div class="field"><label>How early</label><div class="seg" id="f-lead">${leads}</div></div>
        <div class="field" style="margin-bottom:0"><label>Shift hours (24h, start-end)</label>
          <input type="text" id="f-hours" value="${esc(s.hours)}" autocomplete="off"></div>
      </div>
      <button class="primary" data-go="save">Save</button>
      <div class="card about" style="margin-top:14px">
        App ${esc(appVersion())} · UI ${UI_VERSION}<br>
        Screens update automatically whenever a new version is pushed, with no reinstall needed.
        ${upd ? `<br><span style="color:var(--accent)">${esc(upd)}</span>` : ''}
        ${N && N.checkForUpdate ? '<button class="ghost" data-go="check-update">Check for app update</button>' : ''}
      </div>
      ${problem ? `<div class="card about"><div class="eyebrow" style="color:#FF8A8A">Last problem</div>
        <pre class="problem">${esc(problem)}</pre>
        <button class="ghost" data-go="clear-problem">Clear</button></div>` : ''}
      </div>`;
  }

  // ---------------------------------------------------------------- day sheet
  function openDay(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    const mine = myShift(date);
    const now = new Date();
    const groups = new Map();
    for (const { p, s } of sortPeople(date)) {
      const k = s.title + '|' + (s.start ? range(s) : '');
      if (!groups.has(k)) groups.set(k, { s, people: [] });
      groups.get(k).people.push({ p, s });
    }
    const myKey = R.norm(S.settings.name);
    const html = `<div class="handle"></div>
      <div class="row"><span class="eyebrow">${DOW[date.getDay()]}, ${date.getDate()} ${MON[date.getMonth()].slice(0, 3)} ${y}</span>${chip(status(mine, now))}</div>
      <div class="shift-title" style="--c:${mine.color}"><span class="emoji">${mine.emoji}</span><span class="name">${esc(mine.title)}</span></div>
      <div class="time">${mine.start ? range(mine) : mine.kind === 'off' ? 'Day off 🎉' : ''}</div>
      ${mine.note ? `<div class="note">📝 ${esc(mine.note)}</div>` : ''}
      <h3>Everyone that day</h3>
      <div class="stagger">${[...groups.values()].map(({ s, people }, i) => `
        <div class="group" style="--c:${s.color};--i:${i}">
          <div class="gh"><span>${s.emoji} ${esc(s.title)}</span><span>${s.start ? range(s) : ''}</span></div>
          <div class="names">${people.map(({ p, s: ps }) => `<span class="${p.key === myKey ? 'me' : ''}">${esc(p.name)}${ps.note ? `<em>${esc(ps.note)}</em>` : ''}</span>`).join('')}</div>
        </div>`).join('') || '<div style="color:var(--muted)">Nobody on the roster for this day.</div>'}</div>`;
    const wrap = document.getElementById('sheet');
    wrap.querySelector('.sheet').innerHTML = html;
    wrap.querySelector('.sheet').scrollTop = 0;
    wrap.classList.add('open');
    wrap.setAttribute('aria-hidden', 'false');
    haptic(12);
    if (mine.kind === 'off' && sameDay(date, today())) confetti();
  }

  function closeSheet() {
    const wrap = document.getElementById('sheet');
    if (!wrap.classList.contains('open')) return false;
    wrap.classList.remove('open');
    wrap.setAttribute('aria-hidden', 'true');
    wrap.querySelector('.sheet').style.transform = '';
    return true;
  }

  // ---------------------------------------------------------------- render + nav
  const app = document.getElementById('app');

  function render(animate, dir) {
    let html;
    switch (S.screen) {
      case 'calendar': html = calendarScreen(); break;
      case 'team': html = teamScreen(dir); break;
      case 'settings': html = settingsScreen(); break;
      default: html = homeScreen();
    }
    const y = window.scrollY;
    app.innerHTML = `<div class="screen ${animate ? (dir === 'back' ? 'in-back' : 'in-fwd') : ''}">${html}</div>`;
    if (!animate) {
      app.querySelectorAll('.stagger > *, .tile').forEach(el => { el.style.animation = 'none'; });
      window.scrollTo(0, y);
    }
    requestAnimationFrame(() => requestAnimationFrame(() => {
      app.querySelectorAll('[data-pct]').forEach(el => { el.style.width = el.dataset.pct + '%'; });
    }));
    app.querySelectorAll('.stagger').forEach(g => [...g.children].forEach((c, i) => c.style.setProperty('--i', i)));
    const theme = myShift(today()).color;
    document.documentElement.style.setProperty('--theme', theme);
    bindSwipes();
  }

  /** Light refresh for spinner / footer without re-animating the whole screen. */
  function refreshChrome() {
    const btn = app.querySelector('[data-go="refresh"]');
    if (btn) btn.classList.toggle('spin', S.syncing);
    const foot = document.getElementById('foot');
    if (foot) foot.outerHTML = footer();
    if (S.screen === 'home' && !S.roster.people.length) render(false);
  }

  function go(screen, back) {
    if (screen === 'calendar' && !S.cal) { const t = today(); S.cal = { y: t.getFullYear(), m: t.getMonth() + 1 }; }
    if (screen === 'team' && !S.teamDate) S.teamDate = today();
    S.screen = screen;
    window.scrollTo(0, 0);
    render(true, back ? 'back' : 'fwd');
  }

  function shiftMonth(k) {
    const t = S.cal.y * 12 + (S.cal.m - 1) + k;
    S.cal = { y: Math.floor(t / 12), m: (t % 12) + 1 };
    render(true, k < 0 ? 'back' : 'fwd');
    haptic(6);
  }

  function shiftDay(k) {
    S.teamDate = addDays(S.teamDate, k);
    render(true, k < 0 ? 'back' : 'fwd');
    haptic(6);
  }

  window.onUpdateResult = msg => { if (msg) toast(msg); if (S.screen === 'settings') render(false); };

  window.handleBack = () => {
    if (closeSheet()) return true;
    if (S.screen !== 'home') { go('home', true); return true; }
    return false;
  };

  app.addEventListener('click', e => {
    const pick = e.target.closest('[data-pick]');
    if (pick) {
      haptic();
      S.settings.name = pick.dataset.pick;
      if (S.screen === 'settings') {
        document.getElementById('f-name').value = pick.dataset.pick;
        app.querySelectorAll('[data-pick]').forEach(b => b.classList.toggle('on', b === pick));
      } else {
        saveSettings(); pushToNative(); render(true);
      }
      return;
    }
    const lead = e.target.closest('[data-lead]');
    if (lead) {
      haptic();
      app.querySelectorAll('[data-lead]').forEach(b => b.classList.toggle('on', b === lead));
      return;
    }
    if (e.target.closest('#f-remind')) { haptic(); e.target.closest('#f-remind').classList.toggle('on'); return; }
    const day = e.target.closest('[data-day]');
    if (day) { openDay(day.dataset.day); return; }
    const el = e.target.closest('[data-go]');
    if (!el) return;
    haptic();
    const t = today();
    switch (el.dataset.go) {
      case 'home': go('home', true); break;
      case 'calendar': go('calendar'); break;
      case 'team': go('team'); break;
      case 'settings': go('settings'); break;
      case 'refresh': sync(true); break;
      case 'cal': openDay(isoOf(addDays(t, 1))); break;
      case 'cheer': openDay(isoOf(t)); break;
      case 'prev-month': shiftMonth(-1); break;
      case 'next-month': shiftMonth(1); break;
      case 'this-month': S.cal = { y: t.getFullYear(), m: t.getMonth() + 1 }; render(true); break;
      case 'prev-day': shiftDay(-1); break;
      case 'next-day': shiftDay(1); break;
      case 'team-today': S.teamDate = t; render(true); break;
      case 'save': saveFromForm(); break;
      case 'check-update': N.checkForUpdate(); toast('Checking for an app update…'); break;
      case 'clear-problem': if (N && N.clearProblem) N.clearProblem(); render(false); break;
    }
  });

  function saveFromForm() {
    const name = document.getElementById('f-name').value.trim();
    const url = document.getElementById('f-url').value.trim();
    const leadBtn = app.querySelector('[data-lead].on');
    const changedSheet = url !== S.settings.url;
    S.settings = Object.assign({}, S.settings, {
      name, url,
      remind: document.getElementById('f-remind').classList.contains('on'),
      lead: leadBtn ? +leadBtn.dataset.lead : 60,
      hours: document.getElementById('f-hours').value.trim(),
    });
    saveSettings();
    if (S.settings.remind && N) N.requestNotifications();
    pushToNative();
    toast('Saved ✓');
    confetti(40);
    go('home', true);
    if (changedSheet || !S.roster.people.length) sync(false);
  }

  // sheet: tap backdrop or drag down to close
  (function () {
    const wrap = document.getElementById('sheet');
    const sheet = wrap.querySelector('.sheet');
    wrap.querySelector('.sheet-backdrop').addEventListener('click', closeSheet);
    let y0 = null, dy = 0;
    sheet.addEventListener('touchstart', e => { if (sheet.scrollTop <= 0) { y0 = e.touches[0].clientY; dy = 0; sheet.style.transition = 'none'; } }, { passive: true });
    sheet.addEventListener('touchmove', e => {
      if (y0 === null) return;
      dy = Math.max(0, e.touches[0].clientY - y0);
      sheet.style.transform = `translateY(${dy}px)`;
    }, { passive: true });
    sheet.addEventListener('touchend', () => {
      if (y0 === null) return;
      sheet.style.transition = '';
      if (dy > 110) closeSheet(); else sheet.style.transform = '';
      y0 = null;
    });
  })();

  function bindSwipes() {
    ['swipe', 'swipe2'].forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      let x0 = null, y0 = 0;
      el.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
      el.addEventListener('touchend', e => {
        if (x0 === null) return;
        const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
        x0 = null;
        if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        if (S.screen === 'calendar') shiftMonth(dx < 0 ? 1 : -1);
        else if (S.screen === 'team') shiftDay(dx < 0 ? 1 : -1);
      });
    });
  }

  // ---------------------------------------------------------------- toast + confetti
  let toastTimer;
  function toast(msg) {
    const el = document.getElementById('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
  }

  function confetti(n = 90) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const c = document.getElementById('confetti');
    const ctx = c.getContext('2d');
    const W = c.width = innerWidth * devicePixelRatio, H = c.height = innerHeight * devicePixelRatio;
    const colors = ['#FFC857', '#FF8A5B', '#C084FC', '#7AA2FF', '#6EE7A0', '#F472B6'];
    const parts = Array.from({ length: n }, () => ({
      x: W / 2, y: H * 0.35, vx: (Math.random() - 0.5) * 26 * devicePixelRatio, vy: (-Math.random() * 22 - 8) * devicePixelRatio,
      r: (4 + Math.random() * 5) * devicePixelRatio, c: colors[(Math.random() * colors.length) | 0],
      a: Math.random() * 6, va: (Math.random() - 0.5) * 0.4,
    }));
    let frames = 0;
    (function tick() {
      ctx.clearRect(0, 0, W, H);
      for (const p of parts) {
        p.vy += 0.7 * devicePixelRatio; p.vx *= 0.985; p.x += p.vx; p.y += p.vy; p.a += p.va;
        ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a); ctx.fillStyle = p.c;
        ctx.fillRect(-p.r, -p.r / 2, p.r * 2, p.r); ctx.restore();
      }
      if (++frames < 150) requestAnimationFrame(tick); else ctx.clearRect(0, 0, W, H);
    })();
  }

  // ---------------------------------------------------------------- live clock
  setInterval(() => {
    if (S.screen !== 'home' || document.hidden) return;
    const t = myShift(today());
    const now = new Date();
    const st = status(t, now);
    const chipEl = app.querySelector('.hero .chip');
    const shown = chipEl ? chipEl.className.replace('chip', '').trim() : '';
    if (st !== shown) { render(false); return; }
    const left = app.querySelector('[data-left]');
    if (left) left.textContent = dur(t.end - now);
    const until = app.querySelector('[data-until]');
    if (until) until.textContent = dur(t.start - now);
    const bar = app.querySelector('[data-pct]');
    if (bar && t.start) bar.style.width = Math.min(100, (now - t.start) / (t.end - t.start) * 100) + '%';
  }, 20000);

  let lastDay = isoOf(today());
  window.onAppResume = () => {
    if (isoOf(today()) !== lastDay) { lastDay = isoOf(today()); S.teamDate = null; S.cal = null; if (S.screen !== 'settings') go(S.screen === 'home' ? 'home' : S.screen); }
    else if (S.screen === 'home') render(false);
    if (Date.now() - S.synced > 5 * 60000) sync(false);
  };

  // ---------------------------------------------------------------- start
  loadCached();
  if (HEADLESS) {
    sync(false).finally(() => { try { N && N.syncDone(); } catch (e) { /* ignore */ } });
    return;
  }
  render(true);
  if (myShift(today()).kind === 'off') setTimeout(() => confetti(), 700);
  sync(false);
  if (S.roster.people.length) pushToNative();
})();
