/*
 * Roster sheet parser (CSV export of the Google Sheet).
 *
 * Layout it understands (one block per month, stacked vertically):
 *   ,,November,,,            <- a cell with a month name starts a block
 *   Days,Sunday,Monday,...   <- row whose first cell is "Days"
 *   CX team,1,2,3,...        <- next row: day-of-month numbers per column
 *   Alex,A,M (Huddle),...    <- one row per person, shift code per column
 * Legend cells like "Morning,7-5pm" are picked up as shift timings.
 */
(function (global) {
  'use strict';

  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december'];

  const SHIFTS = {
    M:   { title: 'Morning',          kind: 'work',  color: '#FFC857', emoji: '☀️' },
    A:   { title: 'Afternoon',        kind: 'work',  color: '#FF8A5B', emoji: '🌤️' },
    E:   { title: 'Evening',          kind: 'work',  color: '#C084FC', emoji: '🌆' },
    N:   { title: 'Night',            kind: 'work',  color: '#7AA2FF', emoji: '🌙' },
    WO:  { title: 'Week Off',         kind: 'off',   color: '#6EE7A0', emoji: '🌴' },
    CL:  { title: 'Casual Leave',     kind: 'leave', color: '#F472B6', emoji: '🏖️' },
    SL:  { title: 'Sick Leave',       kind: 'leave', color: '#F472B6', emoji: '🤒' },
    PL:  { title: 'Paid Leave',       kind: 'leave', color: '#F472B6', emoji: '🏖️' },
    ML:  { title: 'Leave (ML)',       kind: 'leave', color: '#F472B6', emoji: '🏖️' },
    LWP: { title: 'Leave Without Pay', kind: 'leave', color: '#F472B6', emoji: '🏖️' },
  };

  const norm = s => (s || '').trim().replace(/\s+/g, ' ').toLowerCase();

  function shiftKey(c) {
    switch (c.trim().toLowerCase()) {
      case 'morning': return 'M';
      case 'afternoon': return 'A';
      case 'evening': return 'E';
      case 'night': return 'N';
      default: return null;
    }
  }

  const pad = n => String(n).padStart(2, '0');
  const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  const daysIn = (y, m) => new Date(y, m, 0).getDate();

  /** Picks the year that puts this month closest to today. */
  function resolve(month, today) {
    const now = today.getFullYear() * 12 + today.getMonth();
    let best = null, gap = Infinity;
    for (let y = today.getFullYear() - 1; y <= today.getFullYear() + 1; y++) {
      const g = Math.abs(y * 12 + (month - 1) - now);
      if (g < gap) { gap = g; best = { y, m: month }; }
    }
    return best;
  }

  function addMonths(ym, k) {
    const t = ym.y * 12 + (ym.m - 1) + k;
    return { y: Math.floor(t / 12), m: (t % 12) + 1 };
  }

  function parseCsv(text) {
    const rows = [];
    let row = [], sb = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (q) {
        if (ch === '"') {
          if (text[i + 1] === '"') { sb += '"'; i++; } else q = false;
        } else sb += ch;
      } else if (ch === '"') q = true;
      else if (ch === ',') { row.push(sb); sb = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(sb); sb = ''; rows.push(row); row = [];
      } else sb += ch;
    }
    if (sb.length || row.length) { row.push(sb); rows.push(row); }
    return rows;
  }

  /**
   * Returns { people: [{key, name, days: {iso: raw}}], timings: {M: '7–5pm'} }.
   */
  function parse(csv, today, hidden) {
    const HIDDEN = (hidden || []).map(norm);
    const out = { people: [], timings: {} };
    const byKey = new Map();
    let month = -1, colDates = null, prevFirst = '';

    for (const row of parseCsv(csv || '')) {
      const cell = i => (i < row.length ? row[i] : '');
      const first = cell(0).trim();

      for (let i = 0; i < row.length; i++) {
        const c = row[i].trim();
        const m = MONTHS.indexOf(c.toLowerCase());
        if (m >= 0) { month = m + 1; colDates = null; }
        const key = shiftKey(c);
        const next = cell(i + 1).trim();
        if (key && next.includes('-') && /\d/.test(next)) out.timings[key] = next.replace(/-/g, '–');
      }

      if (month > 0 && (prevFirst.toLowerCase() === 'days' || first.toLowerCase() === 'cx team')) {
        colDates = new Map();
        const base = resolve(month, today);
        let offset = 0, prevDay = -1;
        for (let i = 1; i < row.length; i++) {
          const mt = /^(\d{1,2})(?!\d)/.exec(row[i].trim());
          if (!mt) continue;
          const day = +mt[1];
          if (prevDay !== -1 && day < prevDay) offset++; // rolled into the next month
          prevDay = day;
          const ym = addMonths(base, offset);
          if (day >= 1 && day <= daysIn(ym.y, ym.m)) colDates.set(i, iso(ym.y, ym.m, day));
        }
      } else if (colDates && first && !shiftKey(first)) {
        const key = norm(first);
        if (!HIDDEN.includes(key)) {
          let p = byKey.get(key);
          const fresh = !p;
          if (!p) p = { key, name: first.replace(/\s+/g, ' '), days: {} };
          let any = false;
          for (const [col, date] of colDates) {
            const v = cell(col).trim();
            if (!v) continue;
            any = true;
            p.days[date] = v;
          }
          if (fresh && any) { byKey.set(key, p); out.people.push(p); }
        }
      }
      prevFirst = first;
    }
    return out;
  }

  /** "M=07:00-17:00, A=11:00-21:00" -> {M: ['07:00','17:00'], ...} */
  function parseHours(s) {
    const out = {};
    const re = /([A-Za-z]+)\s*=\s*(\d{1,2})[:.](\d{2})\s*(?:-|–|to)\s*(\d{1,2})[:.](\d{2})/g;
    let m;
    while ((m = re.exec(s || ''))) {
      const t = (h, mm) => (+h === 24 ? '00' : pad(+h)) + ':' + mm;
      if (+m[2] > 24 || +m[4] > 24) continue;
      out[m[1].toUpperCase()] = [t(m[2], m[3]), t(m[4], m[5])];
    }
    return out;
  }

  /**
   * Describes a raw cell like "M (Huddle)" for a date.
   * Returns {raw, base, title, kind, color, emoji, note, start, end} - start/end are Dates or null.
   */
  function describe(raw, dateIso, hours) {
    if (!raw || !raw.trim()) {
      return { raw: '', base: '', title: 'Not on roster', kind: 'none', color: '#6B7280', emoji: '·', note: '', start: null, end: null };
    }
    const notes = [];
    raw.replace(/\(([^)]*)\)/g, (_, n) => { if (n.trim()) notes.push(n.trim()); return ''; });
    const base = raw.replace(/\([^)]*\)/g, ' ').trim().toUpperCase();
    const info = SHIFTS[base] || { title: raw.trim(), kind: 'other', color: '#CBD5E1', emoji: '📌' };
    let start = null, end = null;
    const h = hours[base];
    if (h && info.kind === 'work') {
      start = new Date(dateIso + 'T' + h[0] + ':00');
      end = new Date(dateIso + 'T' + h[1] + ':00');
      if (end <= start) end = new Date(end.getTime() + 86400000);
    }
    return { raw, base, title: info.title, kind: info.kind, color: info.color, emoji: info.emoji, note: notes.join(' · '), start, end };
  }

  global.Roster = { parse, parseCsv, parseHours, describe, SHIFTS, norm, iso, pad };
})(window);
