/* Payroll rules for USA PLASTIC. Pure functions: no DOM, no storage.
   Every rule here was agreed in chat and mirrors the Excel workbook. */
(function (root) {
  'use strict';
  const pad = n => String(n).padStart(2, '0');
  const num = v => (v === '' || v == null || isNaN(+v)) ? 0 : +v;
  const blank = v => v === '' || v == null;
  const secs = t => { if (!t) return null; const p = String(t).split(':'); return (+p[0]) * 3600 + (+p[1] || 0) * 60 + (+p[2] || 0); };
  const hhmm = s => s == null ? '' : pad(Math.floor(s % 86400 / 3600)) + ':' + pad(Math.floor(s % 3600 / 60)) + (s >= 86400 ? ' (next day)' : '');
  const daysIn = ym => { const [y, m] = ym.split('-').map(Number); return new Date(y, m, 0).getDate(); };
  const monthsBetween = (a, b) => { const [ay, am] = a.split('-').map(Number), [by, bm] = b.split('-').map(Number); return (by - ay) * 12 + bm - am; };
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dow = date => { const [y, m, d] = date.split('-').map(Number); return new Date(y, m - 1, d).getDay(); };
  const addDays = (date, k) => { const [y, m, d] = date.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + k)).toISOString().slice(0, 10); };
  const nextDay = date => addDays(date, 1);
  const DAY_STARTS = '05:00';            // a punch before this belongs to the day before: someone who worked past midnight
  /* whole 30-minute (or other) blocks, returned in hours */
  const blockHours = (sec, blk) => Math.floor(Math.max(0, Math.round(sec / 60)) / blk) * blk / 60;

  function indexPunches(punches) {
    const m = new Map();
    for (const p of punches) {
      const ts = p[1], past = ts.slice(11, 16) < DAY_STARTS;
      const key = p[0] + '|' + (past ? addDays(ts.slice(0, 10), -1) : ts.slice(0, 10)), s = secs(ts.slice(11)) + (past ? 86400 : 0);
      const e = m.get(key);
      if (!e) m.set(key, { n: 1, min: s, max: s });
      else { e.n++; if (s < e.min) e.min = s; if (s > e.max) e.max = s; }
    }
    return m;
  }

  /* ---- reading a fingerprint export ---- */
  function serialToStamp(v) {            // Excel date serial -> 'YYYY-MM-DDTHH:MM:SS'
    let day = Math.floor(v), s = Math.round((v - day) * 86400);
    if (s >= 86400) { day++; s -= 86400; }
    const d = new Date(Date.UTC(1899, 11, 30) + day * 86400000);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + 'T' + pad(Math.floor(s / 3600)) + ':' + pad(Math.floor(s % 3600 / 60)) + ':' + pad(s % 60);
  }
  const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const named = (all, d, name, y) => { const i = MON.indexOf(name.slice(0, 3).toLowerCase()); return i < 0 ? all : (y.length === 2 ? '20' + y : y) + '-' + (i + 1) + '-' + d; };
  /* 01/09/2026 is read as day/month unless monthFirst is set */
  function parseStamp(v, monthFirst) {
    if (typeof v === 'number' && isFinite(v)) return v > 20000 ? serialToStamp(v) : null;
    const t = String(v == null ? '' : v).trim()
      .replace(/^(\d{1,2})[-\/ ]([a-z]{3,9})[-\/ ,]+(\d{4}|\d{2})(?!\d)/i, named)                                  // 22-Sep-2026
      .replace(/^([a-z]{3,9})[- ]+(\d{1,2})[- ,]+(\d{4})(?!\d)/i, (all, name, d, y) => named(all, d, name, y));   // Sep 22, 2026
    if (/^\d{5}(\.\d+)?$/.test(t)) return serialToStamp(+t);
    let m = t.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?/i), y, mo, d, h, mi, s, ap;
    if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; h = +m[4]; mi = +m[5]; s = +(m[6] || 0); ap = m[7]; }
    else {
      m = t.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?/i);
      if (!m) return null;
      d = +m[monthFirst ? 2 : 1]; mo = +m[monthFirst ? 1 : 2]; y = +m[3]; h = +m[4]; mi = +m[5]; s = +(m[6] || 0); ap = m[7];
      if (y < 100) y += 2000;
      if (mo > 12 && d <= 12) { const x = d; d = mo; mo = x; }   // month/day order
    }
    if (ap) { ap = ap.toUpperCase(); if (ap === 'PM' && h < 12) h += 12; if (ap === 'AM' && h === 12) h = 0; }
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
    return y + '-' + pad(mo) + '-' + pad(d) + 'T' + pad(h) + ':' + pad(mi) + ':' + pad(s);
  }
  /* a time held in its own cell, as Excel's part of a day or as text; '' if the cell is not a time */
  function timeText(v) {
    if (blank(v)) return '';
    if (!isNaN(+v)) return +v >= 0 && +v < 1 ? serialToStamp(40000 + +v).slice(11) : '';
    return /^\d{1,2}:\d{2}/.test(String(v).trim()) ? String(v).trim() : '';
  }
  /* rows: array of arrays (from a spreadsheet or pasted text). Returns {punches:[[id,stamp]], bad} */
  function readPunchRows(rows) {
    let ci = 2, cd = 3, ct = -1, cn = -1, start = 0;
    for (let r = 0; r < Math.min(rows.length, 5); r++) {
      const cells = rows[r].map(c => String(c == null ? '' : c).trim().toLowerCase());
      const a = cells.findIndex(c => /^(no\.?|emp ?id|id|user ?id|ac-?no\.?)$/.test(c)), b = cells.findIndex(c => /date/.test(c));
      if (a >= 0 && b >= 0) { ci = a; cd = b; ct = cells.findIndex(c => /^((punch|clock) )?time$/.test(c)); cn = cells.findIndex(c => /^(name|employee|staff)( ?name)?$/.test(c)); start = r + 1; break; }
    }
    /* one machine writes every date the same way, so a date like 9/13/2026 shows that the whole file is month first */
    let dayFirst = false, monthFirst = false;
    for (let r = start; r < rows.length; r++) {
      const row = rows[r], m = row && String(row[row.length < 4 ? 1 : cd]).trim().match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.]\d{2,4}/);
      if (m) { if (+m[1] > 12) dayFirst = true; else if (+m[2] > 12) monthFirst = true; }
    }
    if (dayFirst) monthFirst = false;
    const out = [], badRows = [], names = {};
    for (let r = start; r < rows.length; r++) {
      const row = rows[r]; if (!row || !row.some(c => !blank(c))) continue;
      let idc = ci, dc = cd, tc = ct >= 0 ? ct : cd + 1;
      if (row.length < 4) { idc = 0; dc = 1; tc = 2; }
      const idRaw = String(row[idc] == null ? '' : row[idc]).trim();
      let stamp = parseStamp(row[dc], monthFirst);
      const time = !stamp || stamp.endsWith('T00:00:00') ? timeText(row[tc]) : '';           // a date with no time of its own
      if (time) stamp = (stamp ? parseStamp(stamp.slice(0, 10) + ' ' + time) : parseStamp(row[dc] + ' ' + time, monthFirst)) || stamp;
      if (!idRaw || !stamp) { badRows.push(r + 1); continue; }
      const id = /^\d+(\.0+)?$/.test(idRaw) ? String(parseInt(idRaw, 10)) : idRaw;
      if (cn >= 0 && row.length >= 4 && row[cn] && !names[id]) names[id] = String(row[cn]).trim();
      out.push([id, stamp]);
    }
    return { punches: out, bad: badRows, names };
  }

  /* ---- loans ---- */
  function computeLoans(S, ym) {
    return S.loans.map((l, i) => {
      const amount = num(l.amount), inst = num(l.instalment), has = !blank(l.id) && !!l.first;
      const n = has ? Math.max(0, monthsBetween(l.first, ym)) : 0;
      const before = Math.max(0, amount - n * inst - num(l.extra));
      const deduct = (!has || monthsBetween(l.first, ym) < 0) ? 0 : Math.min(inst, before);
      return { i, id: String(l.id), before, deduct, after: before - deduct, status: before - deduct <= 0 ? 'Cleared' : 'Active' };
    });
  }

  /* ---- one month's payroll ---- */
  const SAME_TAP = 5 * 60;               // seconds: if all of a day's punches fall within this, they count as one punch
  function computeMonth(S, ym, idx) {
    idx = idx || indexPunches(S.punches);
    const st = S.settings, n = daysIn(ym), year = ym.slice(0, 4), mon = +ym.slice(5);
    const shiftBy = {}; S.shifts.forEach(s => shiftBy[s.code] = s);
    const poya = new Set(S.poya.map(p => p.date));
    const lateOK = new Set(S.lateApprovals.map(a => a.id + '|' + a.date));
    const group = (list) => { const o = {}; list.forEach(x => { if (x.date) (o[x.date] = o[x.date] || []).push(String(x.applies == null ? '' : x.applies).trim().toLowerCase()); }); return o; };
    const offBy = group(S.daysOff), earlyBy = group(S.earlyDays);
    const loans = computeLoans(S, ym);
    let monthPunches = 0, lastPunch = '';
    const rows = [];

    for (const e of S.staff) {
      if (blank(e.id)) continue;
      /* someone who has left still shows in the months they worked */
      if (e.active === false && !Array.from({ length: n }, (_, i) => e.id + '|' + ym + '-' + pad(i + 1)).some(k => idx.has(k))) continue;
      const id = String(e.id), sh = shiftBy[e.shift] || null;
      const loc = String(e.location || '').toLowerCase(), cat = String(e.category || '').toLowerCase();
      const sStart = sh ? secs(sh.start) : null, sEndN = sh ? secs(sh.end) : null;
      const shiftHours = sh ? (((sEndN - sStart) % 86400) + 86400) % 86400 / 3600 : 0;
      const offRule = sh && sh.sunRule === 'off';
      const sunPoyaOn = date => poya.has(date) ? 'Poya' : (dow(date) === 0 ? 'Sunday' : '');
      const isOff = date => {
        const offs = offBy[date] || [], sunPoya = sunPoyaOn(date);
        return offs.includes('all') || (loc && offs.includes(loc)) || (cat && offs.includes(cat)) || offs.includes(id.toLowerCase())
          || (cat === 'office' && sunPoya === 'Poya') || (!!sunPoya && offRule);
      };
      const days = [];
      let nShort = 0, nHalf = 0;
      const t = { present: 0, presentWork: 0, missing: 0, off: 0, short: 0, half: 0, under: 0, ot: 0, lateMin: 0, extraMin: 0, lateDays: 0 };

      for (let d = 1; d <= n; d++) {
        const date = ym + '-' + pad(d), wd = dow(date), sunPoya = sunPoyaOn(date), dayOff = isOff(date), p = idx.get(id + '|' + date);
        const cnt = !p ? 0 : p.max - p.min <= SAME_TAP ? 1 : p.n, tin = p ? p.min : null, tout = cnt >= 2 ? p.max : null;
        if (p) { monthPunches += p.n; if (date > lastPunch) lastPunch = date; }
        const start = sStart, end = sh ? (sunPoya ? sStart + st.sunHours * 3600 : sEndN) : null;
        const late = (tin != null && start != null) ? Math.max(0, Math.round((tin - start) / 60)) : null;
        const otAfter = (tout != null && end != null) ? blockHours(tout - end, st.otBlock) : 0;
        const earlies = earlyBy[date] || [];
        const earlyDay = earlies.includes('all') || (loc && earlies.includes(loc));
        const otEarly = (earlyDay && tout != null && start != null) ? blockHours(start - tin, st.otBlock) : 0;
        const otAll = (sunPoya && offRule && tin != null && tout != null) ? blockHours(tout - tin, st.otBlock) : 0;
        const ot = (sunPoya && offRule) ? otAll : otAfter + otEarly;
        const informed = lateOK.has(id + '|' + date);
        const leftEarly = (tout != null && end != null) ? Math.max(0, Math.round((end - tout) / 60)) : null;
        const short = leftEarly == null ? null : leftEarly + ((informed && late > st.lateGrace) ? late : 0);
        let type = '';
        if (short && !dayOff) type = short <= st.shortMax ? 'Short leave' : ((tout - tin) >= (end - start) / 2 ? 'Half day' : 'Under half day');
        /* a day's only punch is an arrival if it comes before the middle of the day's shift, otherwise a leaving punch */
        const arrived = cnt >= 2 || (cnt === 1 && start != null && tin < start + (sunPoya ? st.sunHours : shiftHours) * 3600 / 2);
        const charged = (arrived && !informed && !dayOff && late != null && late > st.lateGrace) ? Math.ceil((late - st.lateGrace) / st.lateBlock) * st.lateBlock : 0;
        let extra = 0;
        if (type === 'Short leave') { nShort++; if (nShort > st.freeShort) extra = short; }
        if (type === 'Half day') { nHalf++; if (nHalf > st.freeHalf) extra = short; }
        let check = '';
        if (cnt === 0) check = dayOff ? 'Day off' : 'No punch';
        else if (dayOff && cnt >= 2) check = 'Worked on day off';
        else if (cnt === 1) check = 'Missing punch';
        else if (!sh) check = 'No shift set';
        if (cnt > 0) { t.present++; if (!dayOff) t.presentWork++; }
        if (cnt === 1) t.missing++;
        if (dayOff) t.off++;
        if (type === 'Short leave') t.short++; if (type === 'Half day') t.half++; if (type === 'Under half day') t.under++;
        if (charged) t.lateDays++;
        t.ot += ot; t.lateMin += charged; t.extraMin += extra;
        days.push({ leave: 0, leaveNoPay: 0, d, date, dow: DOW[wd], n: cnt, tin, tout, start, end, late, ot, type, short, charged, extra, dayOff, sunPoya, informed, check, hours: (tin != null && tout != null) ? (tout - tin) / 3600 : null });
      }

      /* annual leave: calendar year. An entry's days run on from its first day, skipping this person's days off,
         and each one counts in the month and year it falls in */
      const ent = cat === 'office' ? st.alOffice : st.alCompany;
      let usedBefore = 0, taken = 0;
      for (const l of S.leave) {
        if (String(l.id) !== id || !l.date) continue;
        const count = (date, dd) => { if (date.slice(0, 4) !== year) return; const lm = +date.slice(5, 7); if (lm < mon) usedBefore += dd; else if (lm === mon) { taken += dd; const day = days[+date.slice(8) - 1]; if (day) day.leave += dd; } };
        let left = blank(l.days) ? 1 : num(l.days);
        if (left <= 1) { count(l.date, left); continue; }
        for (let date = l.date, tries = 0; left > 0 && date.slice(0, 7) <= ym && tries < 1000; date = nextDay(date), tries++) {
          if (isOff(date)) continue;
          count(date, Math.min(1, left)); left -= 1;
        }
      }
      const paidLeave = Math.min(taken, Math.max(0, ent - usedBefore)), overLeave = taken - paidLeave;
      const leaveLeft = Math.max(0, ent - usedBefore - paidLeave);
      let paidLeft = paidLeave;                          // for the payslip: which leave days are inside the balance
      for (const d of days) if (d.leave > 0) { const paid = Math.min(d.leave, paidLeft); paidLeft -= paid; d.leaveNoPay = d.leave - paid; }

      /* adjustments, advances, salary in force */
      let otAdj = 0, incentive = 0, otherDed = 0, override = null; const remarks = [];
      for (const a of S.adjustments) {
        if (String(a.id) !== id || a.month !== ym) continue;
        otAdj += num(a.otAdj); incentive += num(a.incentive); otherDed += num(a.otherDed);
        if (!blank(a.absentOverride)) override = (override || 0) + num(a.absentOverride);
        if (a.remarks) remarks.push(a.remarks);
      }
      let advance = 0;
      for (const a of S.advances) if (String(a.id) === id && a.date && a.date.slice(0, 7) === ym) advance += num(a.amount);
      let basic = num(e.basic), allowance = num(e.allowance), rateFrom = '';
      const changes = S.salaryChanges.filter(c => String(c.id) === id && c.from && c.from <= ym).sort((a, b) => a.from < b.from ? -1 : a.from > b.from ? 1 : 0);
      for (const c of changes) { rateFrom = c.from; basic = num(c.basic); if (!blank(c.allowance)) allowance = num(c.allowance); }   // blank = no change

      const required = n - t.off;
      const absentAuto = Math.max(0, required - t.presentWork - taken) + t.under * st.underHalfDays;
      const absent = override != null ? override : absentAuto;
      const noPayDays = absent + overLeave;
      const dailyRate = st.rateDays > 0 ? basic / st.rateDays : 0;
      const noPay = Math.min(Math.round(noPayDays * dailyRate), basic);   // never more than the basic salary
      const otHours = t.ot + otAdj, otPay = otHours * st.otRate;
      const bonus = noPayDays === 0 ? st.leaveBonus : 0;
      const lateMin = t.lateMin + t.extraMin;
      const lateDed = shiftHours > 0 ? Math.round(lateMin / 60 * dailyRate / shiftHours) : 0;
      const shiftAllow = sh ? num(sh.allowance) : 0;
      const gross = basic + allowance + shiftAllow + otPay + incentive + bonus - noPay - lateDed;
      let loan = 0, loanBalance = 0;
      for (const l of loans) if (l.id === id) { loan += l.deduct; loanBalance += l.after; }
      const deductions = loan + advance + otherDed;
      rows.push({
        id, name: e.name || '', location: e.location || '', category: e.category || '', shift: e.shift || '', shiftName: sh ? sh.name : '', demo: !!e.demo,
        basic, allowance, shiftAllow, rateFrom, otHours, otPay, incentive, absent, absentAuto, overridden: override != null, overLeave, noPayDays, dailyRate, noPay,
        bonus, lateMin, lateDed, gross, loan, advance, otherDed, deductions, net: gross - deductions, loanBalance,
        required, taken, paidLeave, leaveLeft, ent, remarks: remarks.join('; '), att: t, days
      });
    }

    const sum = list => {
      const o = { staff: list.length, basic: 0, otPay: 0, otHours: 0, bonus: 0, cuts: 0, incentive: 0, gross: 0, loan: 0, advance: 0, otherDed: 0, deductions: 0, net: 0, missing: 0 };
      for (const r of list) { o.basic += r.basic; o.otPay += r.otPay; o.otHours += r.otHours; o.bonus += r.bonus; o.cuts += r.noPay + r.lateDed; o.incentive += r.incentive; o.gross += r.gross; o.loan += r.loan; o.advance += r.advance; o.otherDed += r.otherDed; o.deductions += r.deductions; o.net += r.net; o.missing += r.att.missing; }
      return o;
    };
    const places = [...new Set(S.locations.concat(rows.map(r => r.location).filter(Boolean)))];   // also places no longer in the list
    const byLocation = places.concat(['']).map(l => ({ location: l, ...sum(rows.filter(r => r.location === l)) })).filter(x => x.location || x.staff);
    return { ym, days: n, rows, totals: sum(rows), byLocation, loans, monthPunches, lastPunch };
  }

  function computeYear(S, year, idx) {
    idx = idx || indexPunches(S.punches);
    const months = [];
    for (let m = 1; m <= 12; m++) months.push(computeMonth(S, year + '-' + pad(m), idx));
    return months;
  }

  const api = { computeMonth, computeYear, computeLoans, indexPunches, readPunchRows, parseStamp, serialToStamp, nextDay, DAY_STARTS, daysIn, hhmm, secs, num, blank, pad, monthsBetween };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.PayrollEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
