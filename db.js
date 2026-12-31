/* Supabase link for the payroll app. Loaded only when config.js has a project URL and key.
   The app keeps one state object; this file loads it from the tables and saves what changed. */
(function () {
  'use strict';
  const cfg = window.PAYROLL_CONFIG || {};
  const sb = window.PAYROLL_CLIENT || (cfg.url && cfg.key && window.supabase ? window.supabase.createClient(cfg.url, cfg.key) : null);
  if (!sb) return;                                   // no database configured: the app stays browser-only

  /* app list -> [table, {app field: column}] */
  const LISTS = {
    daysOff: ['days_off', { date: 'date', applies: 'applies_to', reason: 'reason' }],
    poya: ['poya_days', { date: 'date', name: 'name' }],
    earlyDays: ['early_days', { date: 'date', applies: 'applies_to' }],
    lateApprovals: ['late_approvals', { id: 'staff_id', date: 'date', note: 'note' }],
    leave: ['leave_taken', { id: 'staff_id', date: 'date', days: 'days', note: 'note' }],
    advances: ['advances', { date: 'date', id: 'staff_id', amount: 'amount', paidBy: 'paid_by', note: 'note' }],
    adjustments: ['adjustments', { month: 'month', id: 'staff_id', absentOverride: 'absent_override', otAdj: 'ot_adj', incentive: 'incentive', otherDed: 'other_deduction', remarks: 'remarks' }],
    loans: ['loans', { no: 'loan_no', id: 'staff_id', date: 'loan_date', amount: 'amount', instalment: 'instalment', first: 'first_month', extra: 'extra_repaid' }],
    salaryChanges: ['salary_changes', { id: 'staff_id', from: 'from_month', basic: 'basic', allowance: 'allowance', note: 'note' }]
  };
  const STAFF = ['id', 'name', 'location', 'category', 'shift', 'basic', 'allowance', 'joined', 'bank', 'branch', 'account'];
  const nul = v => (v === '' || v === undefined) ? null : v;
  const str = v => v == null ? '' : v;
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); }));
  const ok = async q => { const { data, error } = await q; if (error) throw new Error(error.message || String(error)); return data; };
  async function all(make) {                          // read every row, 1000 at a time
    const out = [];
    for (let from = 0; ; from += 1000) { const d = await ok(make().range(from, from + 999)); out.push(...d); if (d.length < 1000) break; }
    return out;
  }
  const nextMonth = ym => { let y = +ym.slice(0, 4), m = +ym.slice(5) + 1; if (m > 12) { m = 1; y++; } return y + '-' + String(m).padStart(2, '0'); };

  const snap = {};                                    // table -> Map(key -> row as JSON), as last saved
  /* punchKeys: punches known to be in the database AND held by the app. One that is here but missing from the app's list was
     deleted by the user, so a punch may only be added here once the app has it (see notePunches). */
  let punchKeys = new Set(), chain = Promise.resolve(), saves = 0, dirtyPunches = false, statusCb = () => { };
  const remember = (table, pk, rows) => snap[table] = new Map(rows.map(r => [String(r[pk]), JSON.stringify(r)]));

  const staffRow = s => { const o = {}; STAFF.forEach(k => o[k] = nul(s[k])); o.id = String(s.id); o.name = s.name || ''; o.active = s.active !== false; return o; };
  const shiftRow = s => ({ code: s.code, name: nul(s.name), start_time: s.start, end_time: s.end, allowance: nul(s.allowance), sun_rule: s.sunRule === 'off' ? 'off' : '5hr' });
  const listRow = (map, r) => { const o = { id: r._id }; for (const k in map) o[map[k]] = nul(r[k]); if ('days' in map && o.days == null) o.days = 1; return o; };
  const settingsRow = S => ({ id: 1, data: Object.assign({}, S.settings, { locations: S.locations }) });

  /* keepOld: leave deleting removed rows to a later call */
  async function syncTable(table, pk, rows, keepOld) {
    const prev = snap[table] || new Map(), now = new Map(rows.map(r => [String(r[pk]), JSON.stringify(r)]));
    const ups = [], dels = [];
    for (const [k, j] of now) if (prev.get(k) !== j) ups.push(JSON.parse(j));
    for (const k of prev.keys()) if (!now.has(k)) { if (keepOld) now.set(k, prev.get(k)); else dels.push(k); }
    for (let i = 0; i < dels.length; i += 200) await ok(sb.from(table).delete().in(pk, dels.slice(i, i + 200)));
    for (let i = 0; i < ups.length; i += 500) await ok(sb.from(table).upsert(ups.slice(i, i + 500)));
    snap[table] = now;
  }
  async function push(S) {
    await syncTable('settings', 'id', [settingsRow(S)]);
    await syncTable('shifts', 'code', S.shifts.map(shiftRow));
    const staff = S.staff.filter(s => s.id !== '' && s.id != null).map(staffRow);
    await syncTable('staff', 'id', staff, true);     // after an ID change the old row goes last, once nothing points to it
    for (const name in LISTS) {
      const [table, map] = LISTS[name];
      S[name].forEach(r => { if (!r._id) r._id = uuid(); });
      await syncTable(table, 'id', S[name].map(r => listRow(map, r)));
    }
    if (dirtyPunches) {
      dirtyPunches = false;                           // cleared first: a change made while this save runs sets it again
      try { await pushPunches(S); } catch (e) { dirtyPunches = true; throw e; }
    }
    await syncTable('staff', 'id', staff);
  }
  async function pushPunches(S) {
    const now = new Set(S.punches.map(p => p[0] + '|' + p[1])), adds = [], dels = {};
    const row = k => { const i = k.lastIndexOf('|'); return { staff_id: k.slice(0, i), punched_at: k.slice(i + 1) }; };
    for (const k of now) if (!punchKeys.has(k)) adds.push(k);
    for (const k of punchKeys) if (!now.has(k)) { const r = row(k); (dels[r.staff_id] = dels[r.staff_id] || []).push(k); }
    for (let i = 0; i < adds.length; i += 1000) {
      const part = adds.slice(i, i + 1000);
      await ok(sb.from('punches').upsert(part.map(row), { onConflict: 'staff_id,punched_at', ignoreDuplicates: true }));
      part.forEach(k => punchKeys.add(k));
    }
    /* adding comes before deleting, so a dropped connection never leaves a moved punch in neither place */
    for (const id in dels) for (let i = 0; i < dels[id].length; i += 100) {
      const part = dels[id].slice(i, i + 100);
      await ok(sb.from('punches').delete().eq('staff_id', id).in('punched_at', part.map(k => row(k).punched_at)));
      part.forEach(k => punchKeys.delete(k));
    }
  }

  window.PayrollDB = {
    onStatus(cb) { statusCb = cb; },
    async user() { const { data } = await sb.auth.getSession(); return data && data.session ? data.session.user : null; },
    async signIn(email, password) { const { data, error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw new Error(error.message); return data.user; },
    async signOut() { await chain; await sb.auth.signOut(); },   // let a running save finish first
    /* the app calls this at the moment it adds loaded punches to its own list */
    notePunches(rows) { rows.forEach(p => punchKeys.add(p[0] + '|' + p[1])); },
    async allowed() { const d = await ok(sb.from('app_users').select('user_id')); return d.length > 0; },

    /* everything except punches */
    async load() {
      punchKeys = new Set(); dirtyPunches = false;    // a fresh start: the app holds no punches yet
      const out = {};
      const set = await ok(sb.from('settings').select('*'));
      if (set[0] && set[0].data) { const d = Object.assign({}, set[0].data); if (Array.isArray(d.locations)) out.locations = d.locations; delete d.locations; out.settings = d; remember('settings', 'id', [{ id: 1, data: set[0].data }]); }
      const shifts = await all(() => sb.from('shifts').select('*').order('code'));
      if (shifts.length) out.shifts = shifts.map(r => ({ code: r.code, name: str(r.name), start: String(r.start_time).slice(0, 5), end: String(r.end_time).slice(0, 5), allowance: str(r.allowance), sunRule: r.sun_rule }));
      const staff = await all(() => sb.from('staff').select('*').order('id'));
      out.staff = staff.map(r => { const o = {}; STAFF.forEach(k => o[k] = str(r[k])); o.id = String(r.id); o.active = r.active !== false; return o; })
        .sort((a, b) => (isNaN(a.id) || isNaN(b.id)) ? String(a.id).localeCompare(String(b.id)) : a.id - b.id);
      if (out.shifts) remember('shifts', 'code', out.shifts.map(shiftRow));
      remember('staff', 'id', out.staff.map(staffRow));
      for (const name in LISTS) {
        const [table, map] = LISTS[name];
        const rows = await all(() => sb.from(table).select('*').order('id'));
        out[name] = rows.map(r => { const o = { _id: r.id }; for (const k in map) o[k] = str(r[map[k]]); return o; });
        remember(table, 'id', out[name].map(r => listRow(map, r)));
      }
      return out;
    },
    async loadPunches(ym) {                          // up to 5:00 on the 1st of the next month, which still belongs to this month's last day
      const rows = await all(() => sb.from('punches').select('staff_id,punched_at').gte('punched_at', ym + '-01T00:00:00').lt('punched_at', nextMonth(ym) + '-01T05:00:00').order('punched_at').order('staff_id'));
      return rows.map(r => [String(r.staff_id), String(r.punched_at).slice(0, 19).replace(' ', 'T')]);
    },
    /* every stored punch of one person, whatever the month */
    async loadPunchesOf(id) {
      await chain;                                   // let running saves finish, so a punch just deleted does not come back
      const rows = await all(() => sb.from('punches').select('staff_id,punched_at').eq('staff_id', id).order('punched_at'));
      return rows.map(r => [String(r.staff_id), String(r.punched_at).slice(0, 19).replace(' ', 'T')]);
    },
    async countPunches(year) {
      const out = {};
      await Promise.all(Array.from({ length: 12 }, (_, i) => {
        const ym = year + '-' + String(i + 1).padStart(2, '0');
        return sb.from('punches').select('*', { count: 'exact', head: true }).gte('punched_at', ym + '-01T00:00:00').lt('punched_at', nextMonth(ym) + '-01T00:00:00')
          .then(({ count, error }) => { if (error) throw new Error(error.message); if (count) out[ym] = count; });
      }));
      return out;
    },
    async deletePunchMonth(ym) {
      await ok(sb.from('punches').delete().gte('punched_at', ym + '-01T00:00:00').lt('punched_at', nextMonth(ym) + '-01T00:00:00'));
      for (const k of [...punchKeys]) if (k.slice(k.lastIndexOf('|') + 1, k.lastIndexOf('|') + 8) === ym) punchKeys.delete(k);
    },
    /* save whatever changed since the last save; calls run one after another */
    save(S, punchesChanged) {
      if (punchesChanged) dirtyPunches = true;
      statusCb('saving');
      const n = ++saves, tell = (st, msg) => { if (n === saves) statusCb(st, msg); };   // only the last save in the queue reports
      chain = chain.then(() => push(S)).then(() => tell('saved'), e => tell('error', e.message || String(e)));
      return chain;
    }
  };
})();
