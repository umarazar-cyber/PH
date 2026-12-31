/* Screens for the payroll app. Rules live in engine.js; this file only shows and edits data. */
(function () {
  'use strict';
  const E = window.PayrollEngine, DB = window.PayrollDB || null, SEED = window.PAYROLL_SEED || { staff: [], punches: [] };
  const $ = id => document.getElementById(id);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const money = n => { n = Math.round(n || 0); return n === 0 ? '–' : n.toLocaleString('en-US'); };
  const qty = n => !n ? '–' : (Math.round(n * 100) / 100).toLocaleString('en-US');
  const mlabel = ym => MONTHS[+ym.slice(5) - 1] + ' ' + ym.slice(0, 4);
  const dlabel = d => d ? d.slice(8) + ' ' + MONTHS[+d.slice(5, 7) - 1].slice(0, 3) + ' ' + d.slice(0, 4) : '';

  /* ---------- data: one object, kept through `store`. Swap `store` for the database later. ---------- */
  const KEY = 'usa-plastic-payroll-v1';
  const store = {
    ok: true,
    load() { try { return JSON.parse(localStorage.getItem(KEY)); } catch (e) { return null; } },
    save(s) { try { localStorage.setItem(KEY, JSON.stringify(s)); this.ok = true; } catch (e) { this.ok = false; } }
  };
  function freshState() {
    return {
      v: 1, month: DB ? new Date().getFullYear() + '-' + E.pad(new Date().getMonth() + 1) : '2026-09',
      settings: { otRate: 150, leaveBonus: 3000, rateDays: 30, otBlock: 30, lateGrace: 15, lateBlock: 30, shortMax: 120, freeShort: 2, freeHalf: 1, sunHours: 5, alOffice: 8, alCompany: 24, underHalfDays: 1 },
      locations: ['Factory', 'Shop 1', 'Shop 2', 'Warehouse'],
      shifts: [
        { code: 'S1', name: '9.00am – 7.00pm', start: '09:00', end: '19:00', allowance: '', sunRule: '5hr' },
        { code: 'S2', name: '9.00am – 7.30pm', start: '09:00', end: '19:30', allowance: '', sunRule: '5hr' },
        { code: 'S3', name: '7.30am – 4.30pm', start: '07:30', end: '16:30', allowance: '', sunRule: 'off' },
        { code: 'S4', name: '7.30am – 6.00pm', start: '07:30', end: '18:00', allowance: '', sunRule: '5hr' },
        { code: 'S5', name: '9.00am – 6.00pm', start: '09:00', end: '18:00', allowance: '', sunRule: 'off' }],
      staff: SEED.staff.map(s => ({ id: String(s[0]), name: s[1], location: '', category: '', shift: '', basic: '', allowance: '', joined: '', bank: '', branch: '', account: '', active: true })),
      punches: SEED.punches.map(p => [String(p[0]), p[1]]),
      daysOff: [], poya: [], earlyDays: [], lateApprovals: [], leave: [], advances: [], loans: [], adjustments: [], salaryChanges: []
    };
  }
  let S, view = 'overview', sel = null, showAll = {}, importMsg = '', armed = '';
  let pIndex = null, cache = {};
  const index = () => pIndex || (pIndex = E.indexPunches(S.punches));
  const result = ym => cache[ym] || (cache[ym] = E.computeMonth(S, ym, index()));
  /* database mode: punches are loaded a month at a time */
  const loaded = new Set(); let dbStatus = 'saved', dbError = '', loadError = '', dbCounts = null, userEmail = '', nameHints = {};
  const rememberMonth = () => { try { localStorage.setItem(KEY + '-month', S.month); } catch (e) { } };
  function refreshCounts() { if (!DB) return; DB.countPunches(S.month.slice(0, 4)).then(c => { dbCounts = c; if (view === 'punches') render(); }, () => { }); }
  async function ensureMonths(list) {
    const need = list.filter(m => !loaded.has(m)); if (!need.length) return;
    const got = await Promise.all(need.map(m => DB.loadPunches(m)));
    mergePunches([].concat(...got)); need.forEach(m => loaded.add(m));
  }
  /* punches moved by a staff ID change: old key -> new key, for rows that were read before the change was saved */
  const moved = new Map(), pkey = p => p[0] + '|' + p[1];
  const movePunch = (from, to) => { moved.delete(to); moved.set(from, to); };
  function mergePunches(rows) {
    const have = new Set(S.punches.map(pkey));
    rows.forEach(p => { let k = pkey(p); while (moved.has(k)) k = moved.get(k); if (!have.has(k)) { have.add(k); const i = k.lastIndexOf('|'); S.punches.push([k.slice(0, i), k.slice(i + 1)]); } });
    DB.notePunches(rows); pIndex = null; cache = {};
  }
  const yearMonths = () => Array.from({ length: 12 }, (_, i) => S.month.slice(0, 4) + '-' + E.pad(i + 1));
  function persist(punchesChanged) {
    if (!DB) { store.save(S); return; }
    rememberMonth(); DB.save(S, punchesChanged).then(() => { if (punchesChanged) refreshCounts(); });
  }
  /* Undo for a deleted month: put its punches back without dropping any added since */
  function restorePunches(rows) { const have = new Set(S.punches.map(p => p[0] + '|' + p[1])); S.punches = S.punches.concat(rows.filter(p => !have.has(p[0] + '|' + p[1]))); commit(true); }
  /* a new ID for the same person: everything recorded under the old one goes with it */
  async function changeStaffId(s, to) {
    const state = S, from = String(s.id);
    if (from === to) return;
    if (DB) { const rows = await DB.loadPunchesOf(from); if (S !== state) return; mergePunches(rows); }
    if (String(s.id) !== from || S.staff.some(x => x !== s && String(x.id) === to)) { render(); return; }
    const refs = [];
    for (const name of ['lateApprovals', 'leave', 'advances', 'adjustments', 'loans', 'salaryChanges']) S[name].forEach(r => { if (String(r.id) === from) refs.push([r, 'id']); });
    S.daysOff.forEach(r => { if (String(r.applies).trim() === from) refs.push([r, 'applies']); });
    const had = new Set(S.punches.filter(p => p[0] === to).map(p => p[1])), both = S.punches.filter(p => p[0] === from && had.has(p[1]));
    s.id = to; delete s.demo; refs.forEach(([r, k]) => r[k] = to);
    S.punches.forEach(p => { if (p[0] === from) movePunch(pkey(p), to + '|' + p[1]); });
    S.punches = S.punches.filter(p => !both.includes(p)).map(p => p[0] === from ? [to, p[1]] : p);
    if (String(sel) === from) sel = to;
    commit(true);
    toast('ID changed from ' + from + ' to ' + to + '. Their punches, leave, advances and loans moved too.', () => {
      if (S !== state) return;
      s.id = from; refs.forEach(([r, k]) => { if (r[k] === to) r[k] = from; });
      S.punches = S.punches.map(p => { if (p[0] !== to || had.has(p[1])) return p; movePunch(pkey(p), from + '|' + p[1]); return [from, p[1]]; }).concat(both);
      both.forEach(p => moved.delete(pkey(p)));
      if (String(sel) === to) sel = from;
      commit(true);
    });
  }
  /* a name replaced by a new one in the same place in the list is a rename: its staff and days go with it */
  function changeLocations(list) {
    const old = S.locations, same = v => String(v).trim().toLowerCase(), refs = [];
    const renames = list.length !== old.length ? [] : old.map((o, i) => [o, list[i]]).filter(([o, n]) => !list.includes(o) && !old.includes(n));
    for (const [o, n] of renames) {
      S.staff.forEach(s => { if (s.location === o) refs.push([s, 'location', o, n]); });
      S.daysOff.concat(S.earlyDays).forEach(r => { if (same(r.applies) === same(o)) refs.push([r, 'applies', r.applies, n]); });
    }
    refs.forEach(([r, k, , n]) => r[k] = n);
    S.locations = list; commit();
    if (renames.length) toast(renames.map(([o, n]) => o + ' is now ' + n).join(', ') + '. Its staff and days off moved with it.', () => { refs.forEach(([r, k, o, n]) => { if (r[k] === n) r[k] = o; }); S.locations = old; commit(); });
  }
  function commit(punchesChanged) { cache = {}; if (punchesChanged) pIndex = null; persist(punchesChanged); render(); }

  /* ---------- small UI helpers ---------- */
  let toastTimer, undoFn = null;
  function toast(text, undo) {
    $('toast-text').textContent = text; undoFn = undo || null;
    $('toast-undo').style.display = undo ? '' : 'none'; $('toast').style.display = 'flex';
    clearTimeout(toastTimer); toastTimer = setTimeout(() => $('toast').style.display = 'none', undo ? 8000 : 4000);
  }
  $('toast-undo').onclick = () => { if (undoFn) { undoFn(); undoFn = null; $('toast').style.display = 'none'; } };
  const staffName = id => { const e = S.staff.find(s => String(s.id) === String(id)); return e ? e.name : ''; };
  const staffOpts = v => '<option value="">Choose staff…</option>' + S.staff.map(s => `<option value="${esc(s.id)}"${String(v) === String(s.id) ? ' selected' : ''}>${esc(s.id)} · ${esc(s.name)}</option>`).join('');
  const opts = (list, v, emptyLabel) => (emptyLabel != null ? `<option value="">${emptyLabel}</option>` : '') + list.map(o => { const val = Array.isArray(o) ? o[0] : o, lab = Array.isArray(o) ? o[1] : o; return `<option value="${esc(val)}"${String(v) === String(val) ? ' selected' : ''}>${esc(lab)}</option>`; }).join('');
  const head = (title, text, right) => `<div class="head"><h1>${title}</h1><p>${text || ''}</p>${right ? `<div class="sp">${right}</div>` : ''}</div>`;
  const pill = (t, k) => `<span class="pill ${k || ''}">${esc(t)}</span>`;

  /* ---------- editable lists (days off, advances, loans …) ---------- */
  const LISTS = {
    daysOff: { title: 'Days off', help: 'Paid days off, such as the 2 Sundays. Applies to: All, a location, Office, Company, or one staff ID.', when: r => (r.date || '').slice(0, 7),
      cols: [{ k: 'date', l: 'Date', t: 'date', req: 1 }, { k: 'applies', l: 'Applies to', t: 'applies', req: 1, def: 'All' }, { k: 'reason', l: 'Reason', t: 'text' }] },
    poya: { title: 'Poya days', help: 'Office staff get these days off. Anyone who works gets the Sunday and Poya overtime rule.',
      cols: [{ k: 'date', l: 'Date', t: 'date', req: 1 }, { k: 'name', l: 'Name', t: 'text' }] },
    earlyDays: { title: 'Called in early', help: 'Arriving before the shift starts counts as overtime only on these days.', when: r => (r.date || '').slice(0, 7),
      cols: [{ k: 'date', l: 'Date', t: 'date', req: 1 }, { k: 'applies', l: 'Location', t: 'loc', req: 1, def: 'All' }] },
    lateApprovals: { title: 'Informed late arrivals', help: 'Staff who told you in advance. Their lateness counts as a short leave, with no pay cut.', when: r => (r.date || '').slice(0, 7),
      cols: [{ k: 'id', l: 'Staff', t: 'staff', req: 1 }, { k: 'date', l: 'Date', t: 'date', req: 1 }, { k: 'note', l: 'Note', t: 'text' }] },
    leave: { title: 'Annual leave taken', help: 'One row each time leave is taken, counting only the days the person would have worked. Leave that runs into the next month is split between the two months. Office staff get 8 days a year, company staff 24. Leave inside the balance is paid and keeps the leave bonus.', when: r => (r.date || '').slice(0, 7),
      cols: [{ k: 'id', l: 'Staff', t: 'staff', req: 1 }, { k: 'date', l: 'First day', t: 'date', req: 1 }, { k: 'days', l: 'Days', t: 'num', def: 1 }, { k: 'note', l: 'Note', t: 'text' }] },
    advances: { title: 'Salary advances', help: 'Add each advance when you pay it. It comes off that month\'s salary.', when: r => (r.date || '').slice(0, 7),
      cols: [{ k: 'date', l: 'Date paid', t: 'date', req: 1 }, { k: 'id', l: 'Staff', t: 'staff', req: 1 }, { k: 'amount', l: 'Amount (LKR)', t: 'num', req: 1 }, { k: 'paidBy', l: 'Paid by', t: 'sel', o: ['Cash', 'Bank'] }, { k: 'note', l: 'Note', t: 'text' }] },
    adjustments: { title: 'Adjustments', help: 'One-off corrections for a month: an absent-days override, overtime correction, incentive, or another deduction.', when: r => r.month || '',
      cols: [{ k: 'month', l: 'Month', t: 'month', req: 1 }, { k: 'id', l: 'Staff', t: 'staff', req: 1 }, { k: 'absentOverride', l: 'Absent days override', t: 'num' }, { k: 'otAdj', l: 'OT hours +/−', t: 'num' }, { k: 'incentive', l: 'Incentive (LKR)', t: 'num' }, { k: 'otherDed', l: 'Other deduction (LKR)', t: 'num' }, { k: 'remarks', l: 'Remarks', t: 'text' }] },
    loans: { title: 'Loans', help: 'One row per loan. The instalment comes off every month from the first deduction month until the loan is cleared.',
      cols: [{ k: 'no', l: 'Loan no', t: 'text' }, { k: 'id', l: 'Staff', t: 'staff', req: 1 }, { k: 'date', l: 'Loan date', t: 'date' }, { k: 'amount', l: 'Amount (LKR)', t: 'num', req: 1 }, { k: 'instalment', l: 'Monthly instalment', t: 'num', req: 1 }, { k: 'first', l: 'First deduction month', t: 'month', req: 1 }, { k: 'extra', l: 'Repaid outside payroll', t: 'num' }],
      extra: [['Balance before', (r, i, R) => money(R.loans[i].before)], ['Deducted this month', (r, i, R) => money(R.loans[i].deduct)], ['Balance after', (r, i, R) => money(R.loans[i].after)], ['Status', (r, i, R) => pill(R.loans[i].status, R.loans[i].status === 'Active' ? 'acc' : 'good')]] },
    salaryChanges: { title: 'Pay changes', help: 'When someone\'s pay changes, add a row here. Earlier months keep the old salary. Leave the allowance blank if it stays the same, or enter 0 to remove it.',
      cols: [{ k: 'id', l: 'Staff', t: 'staff', req: 1 }, { k: 'from', l: 'From month', t: 'month', req: 1 }, { k: 'basic', l: 'New basic (LKR)', t: 'num', req: 1 }, { k: 'allowance', l: 'New allowance (LKR)', t: 'num' }, { k: 'note', l: 'Note', t: 'text' }] }
  };
  function field(c, v, attr) {
    switch (c.t) {
      case 'staff': return `<select ${attr}>${staffOpts(v)}</select>`;
      case 'sel': return `<select ${attr}>${opts(c.o, v, '')}</select>`;
      case 'loc': return `<select ${attr}>${opts(['All'].concat(S.locations), v)}</select>`;
      case 'applies': return `<input ${attr} list="dl-applies" value="${esc(v)}" placeholder="All">`;
      case 'date': return `<input type="date" ${attr} value="${esc(v)}">`;
      case 'month': return `<input type="month" ${attr} value="${esc(v)}" placeholder="2026-10" pattern="\\d{4}-\\d{2}">`;
      case 'num': return `<input type="number" step="any" ${attr} value="${esc(v)}">`;
      default: return `<input type="text" ${attr} value="${esc(v)}">`;
    }
  }
  function listCard(name, R) {
    const L = LISTS[name], ym = S.month, all = !L.when || showAll[name];
    let rows = S[name].map((r, i) => ({ r, i })); const total = rows.length;
    if (!all) rows = rows.filter(x => L.when(x.r) === ym);
    rows.reverse();
    const toggle = L.when ? `<button class="btn sm" data-act="toggle-all" data-list="${name}">${all ? 'Show ' + mlabel(ym) + ' only' : 'Show all months (' + total + ')'}</button>` : '';
    const th = L.cols.map(c => `<th${c.t === 'num' ? ' class="n"' : ''}>${c.l}</th>`).join('') + (L.extra || []).map(x => `<th class="n">${x[0]}</th>`).join('') + '<th></th>';
    const addRow = `<tr class="add">${L.cols.map(c => `<td>${field(c, c.t === 'month' ? ym : (c.def != null ? c.def : ''), `form="add-${name}" name="${c.k}" id="add-${name}-${c.k}" aria-label="${c.l}"${c.req ? ' required' : ''}`)}</td>`).join('')}${(L.extra || []).map(() => '<td></td>').join('')}<td><button class="btn pri sm" form="add-${name}">Add</button></td></tr>`;
    const body = rows.map(({ r, i }) => `<tr>${L.cols.map(c => `<td>${field(c, r[c.k], `data-list="${name}" data-i="${i}" data-k="${c.k}" id="${name}-${i}-${c.k}" aria-label="${c.l}"`)}</td>`).join('')}${(L.extra || []).map(x => `<td class="n">${x[1](r, i, R)}</td>`).join('')}<td><button class="btn x" data-act="del" data-list="${name}" data-i="${i}" aria-label="Delete row">✕</button></td></tr>`).join('');
    const empty = rows.length ? '' : `<tr><td colspan="${L.cols.length + (L.extra || []).length + 1}" class="muted">Nothing ${all ? 'yet' : 'for ' + mlabel(ym)}.</td></tr>`;
    return `<section class="card"><h2>${L.title}<small>${all ? total + ' in all' : mlabel(ym)}</small></h2><p class="muted" style="margin:-4px 0 10px;max-width:75ch">${L.help}</p>
      <form id="add-${name}" data-add="${name}"></form><div class="row" style="margin-bottom:8px">${toggle}</div>
      <div class="tw"><table><thead><tr>${th}</tr></thead><tbody>${addRow}${body}${empty}</tbody></table></div></section>`;
  }

  /* "Applies to" must match something, or the entry would quietly apply to nobody */
  const appliesTo = () => ['All', 'Office', 'Company'].concat(S.locations);
  const isOneOf = (names, v) => names.some(n => String(n).trim().toLowerCase() === String(v == null ? '' : v).trim().toLowerCase());
  const appliesKnown = v => isOneOf(appliesTo().concat(S.staff.map(s => s.id)), v);
  const appliesError = v => '"' + v + '" is not known. Use ' + appliesTo().join(', ') + ' or a staff ID.';

  /* ---------- screens ---------- */
  const V = {};
  function problems(R) {
    const noSetup = S.staff.filter(s => s.active !== false && (E.blank(s.basic) || !s.shift || !s.location || !s.category));
    const demo = S.staff.filter(s => s.demo).length;
    const known = new Set(S.staff.map(s => String(s.id))), unknown = new Set();
    for (const p of S.punches) if (!known.has(p[0])) unknown.add(p[0]);
    const unmatched = S.daysOff.filter(r => !appliesKnown(r.applies)).concat(S.earlyDays.filter(r => !isOneOf(['All'].concat(S.locations), r.applies)));
    return { unmatched, noSetup, demo, unknown: [...unknown], neg: R.rows.filter(r => r.net < 0), missing: R.totals.missing };
  }
  V.overview = R => {
    const T = R.totals, P = problems(R); let a = '';
    if (!R.monthPunches) a += `<div class="alert bad"><p><b>No fingerprint punches for ${mlabel(R.ym)} yet.</b> Until you import them, everyone counts as absent all month.</p><a class="btn" href="#punches">Import punches</a></div>`;
    else if (+R.lastPunch.slice(8) < R.days) a += `<div class="alert info"><p>Punches for this month run up to <b>${dlabel(R.lastPunch)}</b>. Working days after that with no punches count as absent, so the figures are not final.</p></div>`;
    if (P.noSetup.length) a += `<div class="alert"><p><b>${P.noSetup.length} staff</b> still need a salary, shift, location or category. Their pay shows as zero until you fill these in.</p><a class="btn" href="#staff">Fill in staff</a>${DB ? '' : '<button class="btn" data-act="demo">Fill with demo values to try it</button>'}</div>`;
    if (P.unmatched.length) a += `<div class="alert bad"><p><b>${P.unmatched.length} days off or early days apply to something not known</b>, so they count for nobody: ${esc(P.unmatched.slice(0, 5).map(r => dlabel(r.date) + ': ' + (r.applies || 'blank')).join(', '))}${P.unmatched.length > 5 ? '…' : ''}. Correct "Applies to" or "Location" in that month.</p><a class="btn" href="#calendar">Correct them</a></div>`;
    if (P.demo) a += `<div class="alert bad"><p><b>${P.demo} staff have demo values</b> (42,000 salary, 9am–7pm shift, Factory). These are made up. Replace them before paying anyone.</p><a class="btn" href="#staff">Edit staff</a><button class="btn" data-act="undemo">Remove demo values</button></div>`;
    if (P.missing) a += `<div class="alert"><p><b>${P.missing} missing punches.</b> Someone punched only once that day, so no overtime or leave could be worked out.</p><a class="btn" href="#attendance">Check them</a></div>`;
    if (P.neg.length) a += `<div class="alert bad"><p><b>${P.neg.length} staff have negative net pay</b>, usually an advance or loan bigger than the month's pay.</p><a class="btn" href="#payroll">See payroll</a></div>`;
    if (P.unknown.length) a += `<div class="alert"><p>Punches use staff IDs that are not in your staff list: <b>${esc(P.unknown.join(', '))}</b>.</p><a class="btn" href="#punches">Review</a></div>`;
    return head('Overview', `Payroll for ${mlabel(R.ym)}, worked out from everything entered so far.`) + a +
      `<div class="tiles"><div class="tile"><span>Staff paid</span><b>${T.staff}</b></div><div class="tile"><span>Gross pay</span><b>${money(T.gross)}</b></div><div class="tile"><span>Overtime · ${qty(T.otHours)} hrs</span><b>${money(T.otPay)}</b></div><div class="tile"><span>No-pay and late cuts</span><b>${money(T.cuts)}</b></div><div class="tile"><span>Loans and advances</span><b>${money(T.loan + T.advance)}</b></div><div class="tile net"><span>Net pay (LKR)</span><b>${money(T.net)}</b></div></div>
      <div class="tw"><table><thead><tr><th>Location</th><th class="n">Staff</th><th class="n">Basic</th><th class="n">OT pay</th><th class="n">Leave bonus</th><th class="n">No-pay and late</th><th class="n">Gross</th><th class="n">Loans</th><th class="n">Advances</th><th class="n">Net pay</th></tr></thead><tbody>
      ${R.byLocation.map(l => `<tr><td>${esc(l.location) || '<span class="muted">No location set</span>'}</td><td class="n">${l.staff}</td><td class="n">${money(l.basic)}</td><td class="n">${money(l.otPay)}</td><td class="n">${money(l.bonus)}</td><td class="n">${money(l.cuts)}</td><td class="n">${money(l.gross)}</td><td class="n">${money(l.loan)}</td><td class="n">${money(l.advance)}</td><td class="n net">${money(l.net)}</td></tr>`).join('')}
      <tr class="tot"><td>Total</td><td class="n">${T.staff}</td><td class="n">${money(T.basic)}</td><td class="n">${money(T.otPay)}</td><td class="n">${money(T.bonus)}</td><td class="n">${money(T.cuts)}</td><td class="n">${money(T.gross)}</td><td class="n">${money(T.loan)}</td><td class="n">${money(T.advance)}</td><td class="n">${money(T.net)}</td></tr></tbody></table></div>`;
  };
  V.payroll = R => {
    const T = R.totals;
    return head('Payroll', 'Everyone\'s pay for the month. Click a row for the payslip and daily record.') +
      `<div class="tw"><table><thead><tr><th>ID</th><th>Name</th><th>Location</th><th class="n">Basic</th><th class="n">Allowance</th><th class="n">OT hrs</th><th class="n">OT pay</th><th class="n">Incentive</th><th class="n">No-pay days</th><th class="n">No-pay cut</th><th class="n">Late cut</th><th class="n">Leave bonus</th><th class="n">Gross</th><th class="n">Loan</th><th class="n">Advance</th><th class="n">Other</th><th class="n">Net pay</th></tr></thead><tbody>
      ${R.rows.map(r => `<tr class="click" data-act="slip" data-id="${esc(r.id)}"><td>${esc(r.id)}</td><td>${esc(r.name)} ${r.demo ? pill('demo', 'bad') : ''}</td><td>${esc(r.location)}</td><td class="n">${money(r.basic)}</td><td class="n">${money(r.allowance + r.shiftAllow)}</td><td class="n">${qty(r.otHours)}</td><td class="n">${money(r.otPay)}</td><td class="n">${money(r.incentive)}</td><td class="n">${qty(r.noPayDays)}${r.overridden ? ' ' + pill('override', 'acc') : ''}</td><td class="n">${money(r.noPay)}</td><td class="n">${money(r.lateDed)}</td><td class="n">${money(r.bonus)}</td><td class="n">${money(r.gross)}</td><td class="n">${money(r.loan)}</td><td class="n">${money(r.advance)}</td><td class="n">${money(r.otherDed)}</td><td class="n net${r.net < 0 ? ' neg' : ''}">${money(r.net)}</td></tr>`).join('')}
      <tr class="tot"><td colspan="3">Total · ${T.staff} staff</td><td class="n">${money(T.basic)}</td><td></td><td class="n">${qty(T.otHours)}</td><td class="n">${money(T.otPay)}</td><td class="n">${money(T.incentive)}</td><td></td><td class="n" colspan="2">${money(T.cuts)}</td><td class="n">${money(T.bonus)}</td><td class="n">${money(T.gross)}</td><td class="n">${money(T.loan)}</td><td class="n">${money(T.advance)}</td><td class="n">${money(T.otherDed)}</td><td class="n">${money(T.net)}</td></tr></tbody></table></div>`;
  };
  V.bank = R => {
    const rows = R.rows.filter(r => r.net > 0), info = id => S.staff.find(s => String(s.id) === id) || {};
    return head('Bank list', 'Net salaries to transfer for ' + mlabel(R.ym) + '.', '<button class="btn pri" data-act="copy-bank">Copy list</button>') +
      `<div class="tw"><table><thead><tr><th>ID</th><th>Name</th><th>Bank</th><th>Branch</th><th>Account no</th><th class="n">Net pay (LKR)</th></tr></thead><tbody>${rows.map(r => { const s = info(r.id); return `<tr><td>${esc(r.id)}</td><td>${esc(r.name)}</td><td>${esc(s.bank)}</td><td>${esc(s.branch)}</td><td>${esc(s.account)}</td><td class="n net">${money(r.net)}</td></tr>`; }).join('') || '<tr><td colspan="6" class="muted">No one has net pay to transfer yet.</td></tr>'}
      <tr class="tot"><td colspan="5">Total · ${rows.length} transfers</td><td class="n">${money(rows.reduce((a, r) => a + r.net, 0))}</td></tr></tbody></table></div>`;
  };
  const dayPills = d => {
    let h = '';
    if (d.sunPoya) h += pill(d.sunPoya, 'acc') + ' ';
    if (d.check === 'Missing punch') h += pill('Missing punch', 'bad') + ' ';
    else if (d.check === 'No punch') { if (!(d.leave >= 1)) h += pill('Absent', 'bad') + ' '; }
    else if (d.check) h += pill(d.check) + ' ';
    if (d.leave > 0) {
      const part = d.leave < 1 ? ' · ' + qty(d.leave) + ' day' : '';
      h += (!d.leaveNoPay ? pill('Annual leave' + part, 'good') : d.leaveNoPay >= d.leave ? pill('Leave beyond balance' + part + ' · no pay', 'bad') : pill('Annual leave' + part + ' · ' + qty(d.leaveNoPay) + ' day no pay', 'warn')) + ' ';
    }
    if (d.type) h += pill(d.type, d.type === 'Under half day' ? 'bad' : 'warn') + ' ';
    if (d.extra) h += pill('over free allowance · ' + d.extra + ' min cut', 'bad') + ' ';
    if (d.charged) h += pill('late ' + d.late + ' min · ' + d.charged + ' cut', 'bad') + ' ';
    else if (d.late > 0 && d.informed) h += pill('late ' + d.late + ' min · informed', 'warn') + ' ';
    return h;
  };
  V.payslip = R => {
    if (!R.rows.length) return head('Payslips', 'Add staff first.');
    let r = R.rows.find(x => x.id === String(sel)) || R.rows[0]; sel = r.id;
    const li = (l, v, cls) => `<div class="li ${cls || ''}"><span>${l}</span><span>${v}</span></div>`;
    const i = R.rows.indexOf(r);
    return head('Payslip', '', `<button class="btn" data-act="slip" data-id="${esc(R.rows[(i + R.rows.length - 1) % R.rows.length].id)}">&larr; Previous</button><select id="slip-staff" aria-label="Staff">${R.rows.map(x => `<option value="${esc(x.id)}"${x.id === r.id ? ' selected' : ''}>${esc(x.id)} · ${esc(x.name)}</option>`).join('')}</select><button class="btn" data-act="slip" data-id="${esc(R.rows[(i + 1) % R.rows.length].id)}">Next &rarr;</button>`) +
      `<section class="card slip"><header><b>USA PLASTIC</b><em>Payslip · ${mlabel(R.ym)}</em></header>
      <dl><div><dt>Name</dt><dd>${esc(r.name)} ${r.demo ? pill('demo values', 'bad') : ''}</dd></div><div><dt>Staff ID</dt><dd>${esc(r.id)}</dd></div><div><dt>Location</dt><dd>${esc(r.location) || '–'}</dd></div><div><dt>Category</dt><dd>${esc(r.category) || '–'}</dd></div><div><dt>Shift</dt><dd>${esc(r.shiftName) || '–'}</dd></div><div><dt>Working days required</dt><dd>${r.required}</dd></div></dl>
      <div class="cols"><div><h3>Earnings</h3>${li('Basic salary', money(r.basic))}${li('Fixed allowance', money(r.allowance))}${r.shiftAllow ? li('Shift allowance', money(r.shiftAllow)) : ''}${li('Overtime (' + (Math.round(r.otHours * 100) / 100) + ' hrs)', money(r.otPay))}${li('Incentive', money(r.incentive))}${li('Leave bonus', money(r.bonus))}${li('No-pay (' + (Math.round(r.noPayDays * 100) / 100) + ' days)', money(-r.noPay))}${li('Late and extra leave (' + r.lateMin + ' min)', money(-r.lateDed))}${li('Gross pay', money(r.gross), 't')}</div>
      <div><h3>Deductions</h3>${li('Loan instalment', money(r.loan))}${li('Salary advance', money(r.advance))}${li('Other deductions', money(r.otherDed))}${li('Total deductions', money(r.deductions), 't')}
      <h3 style="margin-top:14px">Balances after this month</h3>${li('Annual leave left', qty(r.leaveLeft) + ' of ' + r.ent + ' days')}${li('Loan balance', money(r.loanBalance))}</div></div>
      <div class="netbox"><span>Net pay</span><b>LKR ${money(r.net)}</b></div>${r.remarks ? `<p class="muted" style="margin:10px 0 0">${esc(r.remarks)}</p>` : ''}</section>
      <section class="card"><h2>Daily record<small>${r.att.present} days present · ${qty(r.absent)} absent · ${r.att.short} short leaves · ${r.att.half} half days</small></h2>
      <div class="tw"><table><thead><tr><th>Date</th><th>In</th><th>Out</th><th class="n">Hours</th><th class="n">OT hrs</th><th>Notes</th></tr></thead><tbody>${r.days.map(d => `<tr class="${d.n ? '' : 'dim'}"><td>${E.pad(d.d)} ${d.dow}</td><td>${E.hhmm(d.tin)}</td><td>${E.hhmm(d.tout)}</td><td class="n">${d.hours == null ? '' : d.hours.toFixed(1)}</td><td class="n">${qty(d.ot)}</td><td>${dayPills(d)}</td></tr>`).join('')}</tbody></table></div></section>`;
  };
  V.attendance = R => {
    const miss = []; R.rows.forEach(r => r.days.forEach(d => { if (d.check === 'Missing punch') miss.push({ r, d }); }));
    return head('Attendance', 'Worked out from the fingerprint punches. Click a row for the day-by-day record.') +
      (miss.length ? `<section class="card"><h2>Missing punches<small>${miss.length} to check</small></h2><p class="muted" style="margin:-4px 0 10px">Only one punch that day. Add the missing time (a time before 5:00 am is taken as leaving after midnight), or leave it and the day counts as present with no overtime. A single punch in the first half of the shift is taken as the arrival, and is charged if late.</p><div class="tw"><table><thead><tr><th>Staff</th><th>Date</th><th>Only punch</th><th>Add the other punch</th></tr></thead><tbody>${miss.map(({ r, d }, k) => `<tr><td>${esc(r.id)} · ${esc(r.name)}</td><td>${E.pad(d.d)} ${d.dow}</td><td>${E.hhmm(d.tin)}</td><td><div class="row"><input type="time" id="fix-${k}" aria-label="Missing punch time" style="width:auto"><button class="btn sm" data-act="fix" data-id="${esc(r.id)}" data-date="${d.date}" data-k="${k}">Add</button></div></td></tr>`).join('')}</tbody></table></div></section>` : '') +
      `<div class="tw"><table><thead><tr><th>ID</th><th>Name</th><th>Shift</th><th class="n">Required days</th><th class="n">Present</th><th class="n">Leave</th><th class="n">Absent</th><th class="n">Short leaves</th><th class="n">Half days</th><th class="n">Under half</th><th class="n">Late days</th><th class="n">Minutes cut</th><th class="n">OT hrs</th><th class="n">Missing</th></tr></thead><tbody>${R.rows.map(r => `<tr class="click" data-act="slip" data-id="${esc(r.id)}"><td>${esc(r.id)}</td><td>${esc(r.name)}</td><td>${esc(r.shift) || pill('none', 'warn')}</td><td class="n">${r.required}</td><td class="n">${r.att.present}</td><td class="n">${qty(r.taken)}</td><td class="n">${qty(r.absent)}</td><td class="n">${r.att.short || '–'}</td><td class="n">${r.att.half || '–'}</td><td class="n">${r.att.under || '–'}</td><td class="n">${r.att.lateDays || '–'}</td><td class="n">${r.lateMin || '–'}</td><td class="n">${qty(r.otHours)}</td><td class="n">${r.att.missing ? pill(r.att.missing, 'bad') : '–'}</td></tr>`).join('')}</tbody></table></div>`;
  };
  V.year = R => {
    if (DB && yearMonths().some(m => !loaded.has(m))) { ensureMonths(yearMonths()).then(render, e => { loadError = e.message; render(); }); return head('Year ' + S.month.slice(0, 4), 'Loading the year\'s punches…'); }
    const year = S.month.slice(0, 4), months = E.computeYear(S, year, index()), has = months.map(m => m.monthPunches > 0);
    const line = (label, f, cls) => `<tr class="${cls || ''}"><td>${label}</td>${months.map((m, i) => `<td class="n">${has[i] ? f(m.totals) : '<span class="muted">·</span>'}</td>`).join('')}<td class="n"><b>${money(months.reduce((a, m, i) => a + (has[i] ? +f(m.totals, 1) : 0), 0))}</b></td></tr>`;
    const mh = months.map((m, i) => `<th class="n">${MONTHS[i].slice(0, 3)}</th>`).join('');
    const g = k => (t, raw) => raw ? t[k] : money(t[k]);
    const ids = S.staff.filter(s => s.active !== false || months.some(m => m.rows.some(r => r.id === String(s.id)))).map(s => String(s.id));
    return head('Year ' + year, 'Every month side by side. Months with no punches imported show a dot.') +
      `<div class="tw"><table><thead><tr><th>Company totals</th>${mh}<th class="n">Year</th></tr></thead><tbody>${line('Basic salary', g('basic'))}${line('Overtime pay', g('otPay'))}${line('Leave bonus', g('bonus'))}${line('No-pay and late cuts', g('cuts'))}${line('Gross pay', g('gross'), 'tot')}${line('Loan instalments', g('loan'))}${line('Salary advances', g('advance'))}${line('Net pay', g('net'), 'tot')}</tbody></table></div>
      <div class="tw"><table><thead><tr><th>Net pay by staff</th>${mh}<th class="n">Year</th></tr></thead><tbody>${ids.map(id => { let t = 0; return `<tr><td>${esc(id)} · ${esc(staffName(id))}</td>${months.map((m, i) => { const r = m.rows.find(x => x.id === id); if (!has[i] || !r) return '<td class="n"><span class="muted">·</span></td>'; t += r.net; return `<td class="n">${money(r.net)}</td>`; }).join('')}<td class="n"><b>${money(t)}</b></td></tr>`; }).join('')}</tbody></table></div>`;
  };
  V.punches = R => {
    let per = {}; if (DB) per = dbCounts || {}; else for (const p of S.punches) { const k = p[1].slice(0, 7); per[k] = (per[k] || 0) + 1; }
    const stored = DB ? Object.values(per).reduce((a, b) => a + b, 0).toLocaleString() + ' in ' + S.month.slice(0, 4) : S.punches.length.toLocaleString() + ' in all';
    const P = problems(R), who = sel && S.staff.some(s => String(s.id) === String(sel)) ? String(sel) : (S.staff[0] ? String(S.staff[0].id) : '');
    const mine = S.punches.map((p, i) => ({ p, i })).filter(x => x.p[0] === who && x.p[1].slice(0, 7) === S.month).sort((a, b) => a.p[1] < b.p[1] ? -1 : 1);
    return head('Fingerprint punches', 'Import each month\'s export from the fingerprint machines. Punches already stored are skipped, so importing the same file twice is safe.') +
      (importMsg ? `<div class="alert info"><p>${importMsg}</p></div>` : '') +
      (P.unknown.length ? `<div class="alert"><p>These IDs have punches but are not in your staff list: <b>${esc(P.unknown.join(', '))}</b></p><button class="btn" data-act="add-unknown">Add them as staff</button></div>` : '') +
      `<div class="grid"><section class="card"><h2>Import an export file</h2><p class="muted" style="margin:-4px 0 10px">Choose the InOutData file (.xls, .xlsx or .csv). It needs the staff number and the date and time of each punch.</p><input type="file" id="punch-file" accept=".xls,.xlsx,.csv,.txt"></section>
      <section class="card"><h2>Or paste rows</h2><textarea id="punch-paste" rows="3" style="width:100%" placeholder="Copy the rows in Excel and paste them here"></textarea><div class="row" style="margin-top:8px"><button class="btn pri" data-act="paste-import">Import pasted rows</button></div></section></div>
      <div class="grid"><section class="card"><h2>Stored punches<small>${stored}</small></h2><div class="tw"><table><thead><tr><th>Month</th><th class="n">Punches</th><th></th></tr></thead><tbody>${Object.keys(per).sort().reverse().map(k => `<tr><td>${mlabel(k)}</td><td class="n">${per[k].toLocaleString()}</td><td><button class="btn sm" data-act="del-month" data-ym="${k}">${armed === 'm' + k ? 'Click again to delete' : 'Delete month'}</button></td></tr>`).join('') || '<tr><td colspan="3" class="muted">No punches stored.</td></tr>'}</tbody></table></div></section>
      <section class="card"><h2>One person's punches<small>${mlabel(S.month)}</small></h2><div class="row" style="margin-bottom:8px"><select id="punch-who" aria-label="Staff">${staffOpts(who)}</select></div>
      <form id="add-punch" class="row" style="margin-bottom:8px"><input type="date" id="add-punch-date" required aria-label="Date" value="${S.month}-01"><input type="time" id="add-punch-time" required aria-label="Time"><button class="btn pri sm">Add punch</button></form>
      <div class="tw" style="max-height:320px;overflow:auto"><table><thead><tr><th>Date</th><th>Time</th><th></th></tr></thead><tbody>${mine.map(x => `<tr><td>${dlabel(x.p[1].slice(0, 10))}</td><td>${x.p[1].slice(11, 16)}</td><td><button class="btn x" data-act="del-punch" data-i="${x.i}" aria-label="Delete punch">✕</button></td></tr>`).join('') || '<tr><td colspan="3" class="muted">No punches this month.</td></tr>'}</tbody></table></div></section></div>`;
  };
  V.calendar = R => head('Days off and Poya', 'The calendar facts the payroll needs for ' + mlabel(R.ym) + '.') + `<div class="grid">${listCard('daysOff', R)}${listCard('poya', R)}</div><div class="grid">${listCard('earlyDays', R)}${listCard('lateApprovals', R)}</div>`;
  V.leave = R => head('Annual leave', '') + listCard('leave', R) +
    `<div class="tw"><table><thead><tr><th>Staff</th><th>Category</th><th class="n">Entitlement</th><th class="n">Taken in ${mlabel(R.ym)}</th><th class="n">Beyond balance (no-pay)</th><th class="n">Days left</th></tr></thead><tbody>${R.rows.map(r => `<tr><td>${esc(r.id)} · ${esc(r.name)}</td><td>${esc(r.category) || pill('not set', 'warn')}</td><td class="n">${r.ent}</td><td class="n">${qty(r.taken)}</td><td class="n">${qty(r.overLeave)}</td><td class="n">${qty(r.leaveLeft) === '–' ? '0' : qty(r.leaveLeft)}</td></tr>`).join('')}</tbody></table></div>`;
  V.advances = R => head('Salary advances', '', `<span class="pill acc">${mlabel(R.ym)} total: LKR ${money(R.totals.advance)}</span>`) + listCard('advances', R);
  V.adjustments = R => head('Adjustments', '') + listCard('adjustments', R);
  V.loans = R => head('Loans', 'Balances are shown as at ' + mlabel(R.ym) + '.') + listCard('loans', R);
  V['pay-changes'] = R => head('Pay changes', '') + listCard('salaryChanges', R);
  V.staff = R => {
    const c = (s, i, k, html) => `<td>${html || `<input type="${k === 'basic' || k === 'allowance' ? 'number' : k === 'joined' ? 'date' : 'text'}" data-staff="${i}" data-k="${k}" id="staff-${i}-${k}" value="${esc(s[k])}" aria-label="${k}">`}</td>`;
    const selc = (s, i, k, list) => c(s, i, k, `<select data-staff="${i}" data-k="${k}" id="staff-${i}-${k}" aria-label="${k}">${opts(list, s[k], '–')}</select>`);
    return head('Staff', 'Staff ID must be the same number as on the fingerprint machine. If you change it, the person\'s punches, leave, advances and loans move to the new number. Untick Active when someone leaves; they still show in the months where they have punches. For a pay rise, use Pay changes so earlier months keep the old salary.') +
      `<form id="add-staff" class="card row"><b>Add staff</b><input id="add-staff-id" required placeholder="ID" style="width:80px" aria-label="Staff ID"><input id="add-staff-name" required placeholder="Name" aria-label="Name"><button class="btn pri">Add</button></form>
      <div class="tw"><table><thead><tr><th>ID</th><th>Name</th><th>Location</th><th>Category</th><th>Shift</th><th class="n">Basic salary</th><th class="n">Fixed allowance</th><th>Joined</th><th>Bank</th><th>Branch</th><th>Account no</th><th>Active</th></tr></thead><tbody>${S.staff.map((s, i) => `<tr class="${s.active === false ? 'dim' : ''}"><td style="width:70px">${`<input data-staff="${i}" data-k="id" id="staff-${i}-id" value="${esc(s.id)}" aria-label="ID">`}</td><td style="min-width:150px"><div class="row" style="flex-wrap:nowrap"><input data-staff="${i}" data-k="name" id="staff-${i}-name" value="${esc(s.name)}" aria-label="Name">${s.demo ? pill('demo', 'bad') : ''}</div></td>${selc(s, i, 'location', [...new Set(S.locations.concat(s.location || []))])}${selc(s, i, 'category', ['Office', 'Company'])}${selc(s, i, 'shift', S.shifts.map(x => [x.code, x.code + ' · ' + x.name]))}${c(s, i, 'basic')}${c(s, i, 'allowance')}${c(s, i, 'joined')}${c(s, i, 'bank')}${c(s, i, 'branch')}${c(s, i, 'account')}<td><input type="checkbox" data-staff="${i}" data-k="active" id="staff-${i}-active" ${s.active === false ? '' : 'checked'} aria-label="Active" style="width:auto"></td></tr>`).join('')}</tbody></table></div>`;
  };
  V.setup = R => {
    const st = S.settings, f = (k, l, hint) => `<label>${l}<input type="number" step="any" data-set="${k}" id="set-${k}" value="${esc(st[k])}">${hint ? `<span>${hint}</span>` : ''}</label>`;
    return head('Rates and shifts', 'The rules the payroll uses. Change a value and every month is worked out again with it.') +
      `<section class="card"><h2>Pay rates</h2><div class="fields">${f('otRate', 'Overtime rate per hour (LKR)')}${f('leaveBonus', 'Leave bonus (LKR)', 'Paid when there are no no-pay days')}${f('rateDays', 'Days used for the daily rate', 'Daily rate = basic ÷ this')}${f('alOffice', 'Annual leave, office staff (days)')}${f('alCompany', 'Annual leave, company staff (days)')}</div></section>
      <section class="card"><h2>Overtime, lateness and short leave</h2><div class="fields">${f('otBlock', 'Overtime counted in blocks of (min)')}${f('lateGrace', 'Late grace (min)', 'Lateness up to this is ignored')}${f('lateBlock', 'Late cut in blocks of (min)', '16–45 min late = 30, 46–75 = 60')}${f('shortMax', 'Short leave is up to (min short)', 'More than this is a half day')}${f('freeShort', 'Free short leaves a month')}${f('freeHalf', 'Free half days a month')}${f('underHalfDays', 'Under half a shift = no-pay days')}${f('sunHours', 'Sunday and Poya working day (hours)')}</div></section>
      <section class="card"><h2>Shifts</h2><div class="tw"><table><thead><tr><th>Code</th><th>Name</th><th>Start</th><th>End</th><th class="n">Monthly allowance</th><th>On Sundays and Poya days</th></tr></thead><tbody>${S.shifts.map((s, i) => `<tr><td>${esc(s.code)}</td><td><input data-shift="${i}" data-k="name" id="shift-${i}-name" value="${esc(s.name)}" aria-label="Name"></td><td><input type="time" data-shift="${i}" data-k="start" id="shift-${i}-start" value="${esc(s.start)}" aria-label="Start"></td><td><input type="time" data-shift="${i}" data-k="end" id="shift-${i}-end" value="${esc(s.end)}" aria-label="End"></td><td><input type="number" data-shift="${i}" data-k="allowance" id="shift-${i}-allowance" value="${esc(s.allowance)}" aria-label="Allowance"></td><td><select data-shift="${i}" data-k="sunRule" id="shift-${i}-sunRule" aria-label="Sunday rule">${opts([['5hr', 'Works ' + st.sunHours + ' hours, then overtime'], ['off', 'Day off: all hours are overtime']], s.sunRule)}</select></td></tr>`).join('')}</tbody></table></div></section>
      <section class="card"><h2>Locations</h2><div class="fields"><label>Names, separated by commas. To rename one, change it where it stands<input type="text" id="set-locations" value="${esc(S.locations.join(', '))}"></label></div></section>
      <section class="card"><h2>Data</h2>${DB ? `<p class="muted" style="margin:-4px 0 10px;max-width:75ch">Everything is saved in your Supabase database. Signed in as <b>${esc(userEmail)}</b>.</p><div class="row"><button class="btn" data-act="sign-out">Sign out</button></div>` : `<p class="muted" style="margin:-4px 0 10px;max-width:75ch">Everything you enter is kept in this browser on this device only.</p><div class="row"><button class="btn" data-act="reset">${armed === 'reset' ? 'Click again to erase everything' : 'Erase everything and start again'}</button></div>`}</section>`;
  };

  const NAV = [['Results'], ['overview', 'Overview'], ['payroll', 'Payroll'], ['payslip', 'Payslips'], ['bank', 'Bank list'], ['attendance', 'Attendance'], ['year', 'Year'],
    ['Each month'], ['punches', 'Punches'], ['calendar', 'Days off and Poya'], ['leave', 'Annual leave'], ['advances', 'Advances'], ['adjustments', 'Adjustments'],
    ['Set up'], ['staff', 'Staff'], ['loans', 'Loans'], ['pay-changes', 'Pay changes'], ['setup', 'Rates and shifts']];

  function paintNote() {
    const n = $('save-note');
    if (!DB) { n.textContent = store.ok ? 'Saved in this browser' : 'Not saved: this browser blocks storage'; return; }
    if (dbStatus === 'error') n.innerHTML = '<span class="neg">Not saved: ' + esc(dbError) + '</span> <button class="btn sm" id="retry-save">Try again</button>';
    else n.textContent = dbStatus === 'saving' ? 'Saving…' : 'Saved to database';
  }
  /* Leaving a box saves it and redraws the screen. If a mouse press caused that, wait until its click has landed:
     redrawing in between would remove the very button being clicked. */
  let pressing = false, redraw = false, drawn = '';
  const released = () => setTimeout(() => { pressing = false; if (redraw) render(); }, 0);
  document.addEventListener('mousedown', ev => { pressing = ev.button === 0 && !ev.target.closest('select'); }, true);
  document.addEventListener('click', () => { pressing = false; }, true);
  for (const e of ['mouseup', 'dragend', 'blur']) window.addEventListener(e, ev => { if (e !== 'blur' || ev.target === window) released(); }, true);
  /* boxes for something not added yet: what is typed in them is kept when the screen is redrawn */
  function drafts() {
    return [...$('main').querySelectorAll('[id^="add-"], [id^="fix-"], #punch-paste')].filter(el => el.matches('input, select, textarea'))
      .map(el => { const b = el.id.startsWith('fix-') && el.parentNode.querySelector('[data-act="fix"]'); return { el, key: b ? 'fix|' + b.dataset.id + '|' + b.dataset.date : el.id }; });
  }
  const untouched = el => el.tagName === 'SELECT' ? el.selectedIndex === Math.max(0, [...el.options].findIndex(o => o.defaultSelected)) : el.value === el.defaultValue;
  function render() {
    if (!S) return;
    if (pressing) { redraw = true; return; }
    redraw = false;
    if (DB && (loadError || !loaded.has(S.month))) {
      $('bar-month').textContent = mlabel(S.month); paintNote();
      if (loadError) { $('main').innerHTML = `<div class="alert bad"><p><b>Could not load from the database.</b> ${esc(loadError)}</p><button class="btn" id="retry-load">Try again</button></div>`; return; }
      $('main').innerHTML = head(mlabel(S.month), 'Loading punches…'); drawn = '';
      ensureMonths([S.month]).then(render, e => { loadError = e.message || String(e); render(); });
      return;
    }
    const R = result(S.month), ae = document.activeElement, fid = ae && ae.id && $('main').contains(ae) ? ae.id : null;
    const miss = R.totals.missing;
    $('nav').innerHTML = NAV.map(n => n.length === 1 ? `<h3>${n[0]}</h3>` : `<a href="#${n[0]}"${n[0] === view ? ' aria-current="page"' : ''}>${n[1]}${n[0] === 'attendance' && miss ? `<i>${miss}</i>` : ''}</a>`).join('');
    $('bar-month').innerHTML = `${mlabel(S.month)}<small>${R.totals.staff} staff · net LKR ${money(R.totals.net)}</small>`;
    paintNote();
    const y = +S.month.slice(0, 4), years = []; for (let k = y - 3; k <= y + 3; k++) years.push(k);
    $('m-month').innerHTML = opts(MONTHS.map((m, i) => [E.pad(i + 1), m]), S.month.slice(5)); $('m-year').innerHTML = opts(years, y);
    const top = $('main').scrollTop, here = view + '|' + S.month;
    const typed = new Map(drawn === here ? drafts().filter(x => !untouched(x.el)).map(x => [x.key, x.el.value]) : []);
    $('main').innerHTML = (V[view] || V.overview)(R) + `<datalist id="dl-applies">${appliesTo().map(o => `<option value="${esc(o)}">`).join('')}</datalist>`;
    drawn = here;
    if (typed.size) drafts().forEach(x => { if (typed.has(x.key)) x.el.value = typed.get(x.key); });
    $('main').scrollTop = top;
    if (fid && $(fid)) { try { $(fid).focus(); } catch (e) { } }
  }
  function go(v) { if (!S) return; view = V[v] ? v : 'overview'; armed = ''; if (view === 'punches') refreshCounts(); render(); $('main').scrollTop = 0; }
  function setMonth(ym) { if (!S) return; const y = S.month.slice(0, 4); S.month = ym; armed = ''; if (DB) { rememberMonth(); if (view === 'punches' && ym.slice(0, 4) !== y) { dbCounts = null; refreshCounts(); } } else store.save(S); render(); }
  function shiftMonth(d) { if (!S) return; let y = +S.month.slice(0, 4), m = +S.month.slice(5) + d; if (m < 1) { m = 12; y--; } if (m > 12) { m = 1; y++; } setMonth(y + '-' + E.pad(m)); }

  /* ---------- importing punches ---------- */
  function addPunches(rows, source) {
    const got = E.readPunchRows(rows), have = new Set(S.punches.map(p => p[0] + '|' + p[1]));
    Object.assign(nameHints, got.names || {});
    let added = 0, dup = 0, lo = '', hi = '';
    for (const p of got.punches) {
      const k = p[0] + '|' + p[1]; if (have.has(k)) { dup++; continue; }
      have.add(k); S.punches.push(p); added++; const d = p[1].slice(0, 10); if (!lo || d < lo) lo = d; if (d > hi) hi = d;
    }
    importMsg = added ? `<b>Added ${added.toLocaleString()} punches</b> from ${esc(source)}, dated ${dlabel(lo)}${hi !== lo ? ' to ' + dlabel(hi) : ''}.` : `<b>No new punches</b> in ${esc(source)}.`;
    if (dup) importMsg += ` Skipped ${dup.toLocaleString()} already stored.`;
    if (got.bad.length) importMsg += ` ${got.bad.length} rows had no staff number or no readable date and were left out (rows ${got.bad.slice(0, 8).join(', ')}${got.bad.length > 8 ? '…' : ''}).`;
    if (added && hi.slice(0, 7) !== S.month) importMsg += ` <button class="btn sm" data-act="goto-month" data-ym="${hi.slice(0, 7)}">Switch to ${mlabel(hi.slice(0, 7))}</button>`;
    commit(true);
  }

  /* ---------- events ---------- */
  const coerce = (t, v) => t === 'num' ? (v === '' ? '' : +v) : v.trim();
  $('main').addEventListener('change', ev => {
    if (!S) return;
    const t = ev.target, d = t.dataset;
    if (d.list) { const c = LISTS[d.list].cols.find(x => x.k === d.k), v = coerce(c.t, t.value); if (c.req && v === '') { toast(c.l + ' cannot be empty.'); render(); return; } if (c.t === 'applies' && !appliesKnown(v)) { toast(appliesError(v)); render(); return; } S[d.list][+d.i][d.k] = v; commit(); }
    else if (d.staff) {
      const s = S.staff[+d.staff], k = d.k;
      if (k === 'active') s.active = t.checked;
      else if (k === 'id') { const v = t.value.trim(); if (!v || S.staff.some((x, j) => j !== +d.staff && String(x.id) === v)) { toast(v ? 'ID ' + v + ' is already used.' : 'ID cannot be empty.'); render(); return; } changeStaffId(s, v).catch(e => { toast('Could not change the ID: ' + (e.message || e)); render(); }); return; }
      else s[k] = (k === 'basic' || k === 'allowance') ? (t.value === '' ? '' : +t.value) : t.value.trim();
      if (k !== 'active' && k !== 'name') delete s.demo;
      commit();
    }
    else if (d.set) { const v = +t.value; if (t.value === '' || isNaN(v) || v < 0 || ((d.set === 'otBlock' || d.set === 'lateBlock' || d.set === 'rateDays') && v <= 0)) { toast('Enter a number above zero.'); render(); return; } S.settings[d.set] = v; commit(); }
    else if (d.shift) { const s = S.shifts[+d.shift]; s[d.k] = d.k === 'allowance' ? (t.value === '' ? '' : +t.value) : t.value; commit(); }
    else if (t.id === 'set-locations') { const l = t.value.split(',').map(x => x.trim()).filter(Boolean); if (l.length) changeLocations(l); }
    else if (t.id === 'slip-staff') { sel = t.value; render(); }
    else if (t.id === 'punch-who') { sel = t.value; render(); }
    else if (t.id === 'punch-file' && t.files[0]) {
      const file = t.files[0];
      if (!window.XLSX) { importMsg = 'The file reader did not load. Paste the rows instead.'; render(); return; }
      file.arrayBuffer().then(buf => { const wb = XLSX.read(buf, { type: 'array', raw: true });   /* raw: leave dates in text files as written; otherwise 01/09 becomes 9 January */ addPunches(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' }), file.name); })
        .catch(() => { importMsg = '<b>Could not read ' + esc(file.name) + '.</b> Open it in Excel, copy the rows and paste them instead.'; render(); });
    }
  });
  $('main').addEventListener('submit', ev => {
    ev.preventDefault(); const f = ev.target;
    if (f.id === 'login') {
      const btn = $('login-go'); btn.disabled = true; btn.textContent = 'Signing in…';
      DB.signIn($('login-email').value.trim(), $('login-password').value).then(enter).catch(e => showLogin(/invalid/i.test(e.message) ? 'Wrong email or password.' : e.message));
      return;
    }
    if (!S) return;
    if (f.dataset.add) {
      const name = f.dataset.add, L = LISTS[name], r = {};
      for (const c of L.cols) { const el = $('add-' + name + '-' + c.k); r[c.k] = coerce(c.t, el.value); if (c.t === 'month' && r[c.k] && !/^\d{4}-\d{2}$/.test(r[c.k])) { toast('Write the month like 2026-10.'); return; } if (c.t === 'applies' && !appliesKnown(r[c.k])) { toast(appliesError(r[c.k])); el.focus(); return; } }
      S[name].push(r); f.reset(); commit(); const first = $('add-' + name + '-' + L.cols[0].k); if (first) first.focus();
    } else if (f.id === 'add-staff') {
      const id = $('add-staff-id').value.trim(), name = $('add-staff-name').value.trim();
      if (S.staff.some(s => String(s.id) === id)) { toast('ID ' + id + ' is already used.'); return; }
      f.reset();
      S.staff.push({ id, name, location: '', category: '', shift: '', basic: '', allowance: '', joined: '', bank: '', branch: '', account: '', active: true }); commit();
    } else if (f.id === 'add-punch') {
      const who = $('punch-who').value; if (!who) { toast('Choose staff first.'); return; }
      S.punches.push([who, $('add-punch-date').value + 'T' + $('add-punch-time').value + ':00']); f.reset(); commit(true);
    }
  });
  $('main').addEventListener('click', ev => {
    if (ev.target.id === 'retry-load') { loadError = ''; if (S) render(); else startDB(); return; }
    const b = ev.target.closest('[data-act]'); if (!b || !S) return; const d = b.dataset, act = d.act;
    if (act === 'slip') { sel = d.id; go('payslip'); location.hash = 'payslip'; }
    else if (act === 'toggle-all') { showAll[d.list] = !showAll[d.list]; render(); }
    else if (act === 'del') { const i = +d.i, list = d.list, r = S[list].splice(i, 1)[0]; commit(); toast('Row deleted.', () => { S[list].splice(i, 0, r); commit(); }); }
    else if (act === 'del-punch') { const i = +d.i, p = S.punches.splice(i, 1)[0]; commit(true); toast('Punch deleted.', () => { S.punches.splice(i, 0, p); commit(true); }); }
    else if (act === 'sign-out') { DB.signOut().then(() => { S = null; loaded.clear(); showLogin(); }); }
    else if (act === 'del-month' && DB) {
      if (armed !== 'm' + d.ym) { armed = 'm' + d.ym; render(); return; } armed = ''; const ym = d.ym;
      ensureMonths([ym]).then(() => DB.deletePunchMonth(ym)).then(() => { const gone = S.punches.filter(p => p[1].slice(0, 7) === ym); S.punches = S.punches.filter(p => p[1].slice(0, 7) !== ym); commit(true); toast('Deleted the punches for ' + mlabel(ym) + '.', () => restorePunches(gone)); })
        .catch(e => toast('Could not delete: ' + (e.message || e)));
    }
    else if (act === 'del-month') { if (armed !== 'm' + d.ym) { armed = 'm' + d.ym; render(); return; } armed = ''; const gone = S.punches.filter(p => p[1].slice(0, 7) === d.ym); S.punches = S.punches.filter(p => p[1].slice(0, 7) !== d.ym); commit(true); toast('Deleted the punches for ' + mlabel(d.ym) + '.', () => restorePunches(gone)); }
    else if (act === 'fix') { const v = $('fix-' + d.k).value; if (!v) { toast('Enter the time first.'); return; } S.punches.push([d.id, (v < E.DAY_STARTS ? E.nextDay(d.date) : d.date) + 'T' + v + ':00']); commit(true); }
    else if (act === 'paste-import') { const txt = $('punch-paste').value; if (!txt.trim()) { toast('Paste the rows first.'); return; } $('punch-paste').value = ''; addPunches(txt.split(/\r?\n/).map(l => l.includes('\t') ? l.split('\t') : l.split(',')), 'the pasted rows'); }
    else if (act === 'goto-month') { importMsg = ''; setMonth(d.ym); }
    else if (act === 'add-unknown') { problems(result(S.month)).unknown.forEach(id => S.staff.push({ id, name: nameHints[id] || 'Staff ' + id, location: '', category: '', shift: '', basic: '', allowance: '', joined: '', bank: '', branch: '', account: '', active: true })); commit(); go('staff'); location.hash = 'staff'; }
    else if (act === 'demo') { let n = 0; S.staff.forEach(s => { if (s.active !== false && E.blank(s.basic) && !s.shift) { s.basic = 42000; s.shift = 'S1'; s.location = s.location || 'Factory'; s.category = s.category || 'Company'; s.demo = true; n++; } }); commit(); toast(n + ' staff filled with demo values.'); }
    else if (act === 'undemo') { S.staff.forEach(s => { if (s.demo) { s.basic = ''; s.shift = ''; s.location = ''; s.category = ''; delete s.demo; } }); commit(); }
    else if (act === 'copy-bank') {
      const R = result(S.month), text = ['ID\tName\tBank\tBranch\tAccount no\tNet pay'].concat(R.rows.filter(r => r.net > 0).map(r => { const s = S.staff.find(x => String(x.id) === r.id) || {}; return [r.id, r.name, s.bank, s.branch, s.account, Math.round(r.net)].join('\t'); })).join('\n');
      navigator.clipboard.writeText(text).then(() => toast('Bank list copied. Paste it into Excel or an email.'), () => toast('Copying is blocked here. Select the table and copy it by hand.'));
    }
    else if (act === 'reset') { if (armed !== 'reset') { armed = 'reset'; render(); return; } const old = S; S = freshState(); armed = ''; commit(true); toast('Everything erased.', () => { S = old; commit(true); }); }
  });
  $('m-prev').onclick = () => shiftMonth(-1); $('m-next').onclick = () => shiftMonth(1);
  $('m-month').onchange = $('m-year').onchange = () => setMonth($('m-year').value + '-' + $('m-month').value);
  addEventListener('hashchange', () => go(location.hash.slice(1)));
  document.addEventListener('click', ev => { if (ev.target.id === 'retry-save' && S) DB.save(S, false); });

  /* ---------- database mode: sign in, then load ---------- */
  function showLogin(msg) {
    $('nav').innerHTML = ''; $('bar-month').textContent = 'Payroll'; $('save-note').textContent = '';
    $('main').innerHTML = `<form id="login" class="card" style="max-width:380px"><h2>Sign in</h2>${msg ? `<div class="alert bad"><p>${esc(msg)}</p></div>` : ''}<div class="fields" style="grid-template-columns:1fr"><label>Email<input type="email" id="login-email" required autocomplete="username"></label><label>Password<input type="password" id="login-password" required autocomplete="current-password"></label></div><div class="row" style="margin-top:12px"><button class="btn pri" id="login-go">Sign in</button></div></form>`;
  }
  async function enter(user) {
    $('main').innerHTML = head('Payroll', 'Loading…');
    if (!(await DB.allowed())) { await DB.signOut(); showLogin('This login is not on the payroll\'s allowed list. Add it to app_users in Supabase.'); return; }
    moved.clear();
    const base = freshState(), d = await DB.load();
    S = Object.assign(base, d, { settings: Object.assign(base.settings, d.settings || {}) });
    try { const m = localStorage.getItem(KEY + '-month'); if (/^\d{4}-\d{2}$/.test(m)) S.month = m; } catch (e) { }
    userEmail = user.email || ''; loadError = '';
    view = V[location.hash.slice(1)] ? location.hash.slice(1) : 'overview';
    if (view === 'punches') refreshCounts();
    render();
  }
  function startDB() {
    DB.onStatus((st, msg) => { dbStatus = st; dbError = msg || ''; paintNote(); });
    DB.user().then(u => u ? enter(u) : showLogin()).catch(e => { loadError = e.message || String(e); $('main').innerHTML = `<div class="alert bad"><p><b>Could not reach the database.</b> ${esc(loadError)}</p><button class="btn" id="retry-load">Try again</button></div>`; });
  }

  /* ---------- start ---------- */
  function start(saved) {
    const base = freshState(), kept = (saved && saved.S) || store.load();
    S = kept && kept.v === 1 ? Object.assign(base, kept, { settings: Object.assign(base.settings, kept.settings) }) : base;
    if (saved && saved.sel != null) sel = saved.sel;
    view = V[location.hash.slice(1)] ? location.hash.slice(1) : 'overview';
    store.save(S); render();
  }
  if (DB) { startDB(); return; }
  const hot = window.claude && window.claude.hot;
  if (hot && hot.snapshot) hot.snapshot(() => ({ S, sel }));
  if (hot && hot.ready) hot.ready(start); else start((hot && hot.data) || {});
})();
