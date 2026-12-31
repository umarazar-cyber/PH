/* A pretend Supabase for the screen tests. Tables live here in Node, so they survive page reloads and tests can read them.
   The page gets a small client that sends each request here. It supports only the calls db.js makes; anything else throws. */
'use strict';
const KEYS = {
  settings: ['id'], shifts: ['code'], staff: ['id'], punches: ['staff_id', 'punched_at'], app_users: ['user_id'],
  days_off: ['id'], poya_days: ['id'], early_days: ['id'], late_approvals: ['id'], leave_taken: ['id'],
  advances: ['id'], adjustments: ['id'], loans: ['id'], salary_changes: ['id']
};
/* tables whose staff_id must belong to someone in staff. The real database may be looser; the app should pass either way. */
const NEED_STAFF = ['late_approvals', 'leave_taken', 'advances', 'adjustments', 'loans', 'salary_changes'];
const copy = x => JSON.parse(JSON.stringify(x));

class FakeDb {
  constructor(rows = {}) {
    this.tables = {};
    for (const t in KEYS) this.tables[t] = copy(rows[t] || []);
    this.logins = {};          // email -> { password, id }
    this.session = null;
    this.failWrites = '';      // set to a message to make every save fail
    this.holds = [];
    this.log = [];             // every request, for tests that care what was asked for
  }

  /* make requests that match wait, as on a slow connection, until the returned function is called */
  hold(matches) {
    let release; const h = { matches, waiting: 0, done: new Promise(r => release = r) };
    this.holds.push(h);
    return { waiting: () => h.waiting, release: () => { this.holds.splice(this.holds.indexOf(h), 1); release(); } };
  }
  async slowQuery(q) {
    const h = this.holds.find(x => x.matches(q));
    if (h) { h.waiting++; await h.done; }
    return this.query(q);
  }

  auth(call, arg) {
    if (call === 'getSession') return { data: { session: this.session }, error: null };
    if (call === 'signOut') { this.session = null; return { error: null }; }
    if (call === 'signInWithPassword') {
      const u = this.logins[arg.email];
      if (!u || u.password !== arg.password) return { data: { user: null, session: null }, error: { message: 'Invalid login credentials' } };
      this.session = { user: { id: u.id, email: arg.email } };
      return { data: { user: this.session.user, session: this.session }, error: null };
    }
    throw new Error('fake database: auth.' + call + ' is not supported');
  }

  query(q) {
    this.log.push(q);
    const keys = KEYS[q.table];
    if (!keys) return { data: null, error: { message: 'no such table: ' + q.table } };
    /* same access rule as the real database: signed in and listed in app_users */
    const uid = this.session && this.session.user.id, allowed = this.tables.app_users.some(r => r.user_id === uid);
    const rows = this.tables[q.table];
    const match = r => q.filters.every(([op, col, v]) => {
      const x = r[col];
      if (op === 'eq') return String(x) === String(v);
      if (op === 'in') return v.map(String).includes(String(x));
      if (op === 'gte') return x >= v;
      return x < v;            // lt
    });
    if (q.op === 'select') {
      let out = allowed ? rows.filter(match) : [];
      const count = out.length;
      if (q.head) return { data: null, count: q.count ? count : null, error: null };
      if (q.order.length) out = out.slice().sort((a, b) => { for (const c of q.order) { if (a[c] < b[c]) return -1; if (a[c] > b[c]) return 1; } return 0; });
      if (q.range) out = out.slice(q.range[0], q.range[1] + 1);
      out = out.slice(0, 1000);                    // Supabase never returns more than 1000 rows
      if (q.columns !== '*') { const cols = q.columns.split(',').map(c => c.trim()); out = out.map(r => Object.fromEntries(cols.map(c => [c, r[c]]))); }
      return { data: copy(out), error: null };
    }
    if (this.failWrites) return { data: null, error: { message: this.failWrites } };
    if (!allowed) return { data: null, error: { message: 'new row violates row-level security policy' } };
    if (q.op === 'delete') {
      if (!q.filters.length) return { data: null, error: { message: 'DELETE requires a WHERE clause' } };
      if (q.table === 'staff') {
        const going = rows.filter(match).map(r => r.id), used = NEED_STAFF.find(t => this.tables[t].some(r => going.includes(r.staff_id)));
        if (used) return { data: null, error: { message: 'staff is still referenced from ' + used } };
      }
      this.tables[q.table] = rows.filter(r => !match(r));
      return { data: null, error: null };
    }
    if (NEED_STAFF.includes(q.table) && q.rows.some(r => !this.tables.staff.some(s => s.id === r.staff_id))) return { data: null, error: { message: q.table + ' has a staff_id that is not in staff' } };
    const on = q.onConflict ? q.onConflict.split(',') : keys, id = r => JSON.stringify(on.map(k => String(r[k])));
    const at = new Map(rows.map((r, i) => [id(r), i]));
    for (const r of q.rows) {
      const i = at.get(id(r));
      if (i === undefined) { at.set(id(r), rows.length); rows.push(copy(r)); }
      else if (!q.ignoreDuplicates) Object.assign(rows[i], copy(r));
    }
    return { data: null, error: null };
  }
}

/* runs in the page, before the app's own scripts */
function installClient() {
  const from = table => {
    const q = { table, op: 'select', columns: '*', filters: [], order: [], range: null };
    const b = {
      select(columns, o) { q.columns = columns; if (o) { q.head = !!o.head; q.count = o.count; } return b; },
      order(c) { q.order.push(c); return b; },
      range(from, to) { q.range = [from, to]; return b; },
      delete() { q.op = 'delete'; return b; },
      upsert(rows, o) { q.op = 'upsert'; q.rows = [].concat(rows); Object.assign(q, o); return b; },
      then(yes, no) { return window.__fakeDb('query', q).then(yes, no); }
    };
    for (const op of ['eq', 'in', 'gte', 'lt']) b[op] = (c, v) => { q.filters.push([op, c, v]); return b; };
    return b;
  };
  const auth = {};
  for (const call of ['getSession', 'signInWithPassword', 'signOut']) auth[call] = arg => window.__fakeDb('auth', call, arg);
  window.PAYROLL_CLIENT = { from, auth };
}

module.exports = { FakeDb, installClient };
