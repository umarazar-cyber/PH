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
  let punchKeys = new Set(), chain = Promise.resolve(), dirtyPunches = false, statusCb = () => { };
  const remember = (table, pk, rows) => snap[table] = new Map(rows.map(r => [String(r[pk]), JSON.stringify(r)]));

  const staffRow = s => { const o = {}; STAFF.forEach(k => o[k] = nul(s[k])); o.id = String(s.id); o.name = s.name || ''; o.active = s.active !== false; return o; };
  const shiftRow = s => ({ code: s.code, name: nul(s.name), start_time: s.start, end_time: s.end, allowance: nul(s.allowance), sun_rule: s.sunRule === 'off' ? 'off' : '5hr' });
  const listRow = (map, r) => { const o = { id: r._id }; for (const k in map) o[map[k]] = nul(r[k]); if ('days' in map && o.days == null) o.days = 1; return o; };
  const settingsRow = S => ({ id: 1, data: Object.assign({}, S.settings, { locations: S.locations }) });

  async function syncTable(table, pk, rows) {
    const prev = snap[table] || new Map(), now = new Map(rows.map(r => [String(r[pk]), JSON.stringify(r)]));
    const ups = [], dels = [];
    for (const [k, j] of now) if (prev.get(k) !== j) ups.push(JSON.parse(j));
    for (const k of prev.keys()) if (!now.has(k)) dels.push(k);
    for (let i = 0; i < dels.length; i += 200) await ok(sb.from(table).delete().in(pk, dels.slice(i, i + 200)));
    for (let i = 0; i < ups.length; i += 500) await ok(sb.from(table).upsert(ups.slice(i, i + 500)));
    snap[table] = now;
  }
  async function push(S) {
    await syncTable('settings', 'id', [settingsRow(S)]);
    await syncTable('shifts', 'code', S.shifts.map(shiftRow));
    await syncTable('staff', 'id', S.staff.filter(s => s.id !== '' && s.id != null).map(staffRow));
    for (const name in LISTS) {
      const [table, map] = LISTS[name];
      S[name].forEach(r => { if (!r._id) r._id = uuid(); });
      await syncTable(table, 'id', S[name].map(r => listRow(map, r)));
    }
    if (dirtyPunches) {
      const now = new Set(S.punches.map(p => p[0] + '|' + p[1])), adds = [], dels = {};
      for (const k of now) if (!punchKeys.has(k)) { const i = k.lastIndexOf('|'); adds.push({ staff_id: k.slice(0, i), punched_at: k.slice(i + 1) }); }
      for (const k of punchKeys) if (!now.has(k)) { const i = k.lastIndexOf('|'); (dels[k.slice(0, i)] = dels[k.slice(0, i)] || []).push(k.slice(i + 1)); }
      for (const id in dels) for (let i = 0; i < dels[id].length; i += 100) await ok(sb.from('punches').delete().eq('staff_id', id).in('punched_at', dels[id].slice(i, i + 100)));
      for (let i = 0; i < adds.length; i += 1000) await ok(sb.from('punches').upsert(adds.slice(i, i + 1000), { onConflict: 'staff_id,punched_at', ignoreDuplicates: true }));
      punchKeys = now; dirtyPunches = false;
    }
  }

  window.PayrollDB = {
    onStatus(cb) { statusCb = cb; },
    async user() { const { data } = await sb.auth.getSession(); return data && data.session ? data.session.user : null; },
    async signIn(email, password) { const { data, error } = await sb.auth.signInWithPassword({ email, password }); if (error) throw new Error(error.message); return data.user; },
    async signOut() { await sb.auth.signOut(); },
    async allowed() { const d = await ok(sb.from('app_users').select('user_id')); return d.length > 0; },

    /* everything except punches */
    async load() {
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
    async loadPunches(ym) {
      const rows = await all(() => sb.from('punches').select('staff_id,punched_at').gte('punched_at', ym + '-01T00:00:00').lt('punched_at', nextMonth(ym) + '-01T00:00:00').order('punched_at').order('staff_id'));
      const out = rows.map(r => [String(r.staff_id), String(r.punched_at).slice(0, 19).replace(' ', 'T')]);
      out.forEach(p => punchKeys.add(p[0] + '|' + p[1]));
      return out;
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
      chain = chain.then(() => push(S)).then(() => statusCb('saved'), e => statusCb('error', e.message || String(e)));
      return chain;
    }
  };
})();
