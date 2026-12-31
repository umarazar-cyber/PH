/* Screen tests: the real pages in a real browser, with a pretend database (fake-db.js).
   Nothing here can reach the internet. All staff, salaries, punches and logins are invented. */
'use strict';
const { test: base, expect } = require('@playwright/test');
const fs = require('fs'), path = require('path');
const XLSX = require('xlsx');
const E = require('../engine.js');
const { FakeDb, installClient } = require('./fake-db.js');

const ROOT = path.join(__dirname, '..'), SITE = 'http://localhost/';
const APP_FILES = { 'index.html': 'text/html', 'engine.js': 'text/javascript', 'db.js': 'text/javascript', 'app.js': 'text/javascript' };
const EMAIL = 'tester@example.com', PASSWORD = 'made-up-password';
const SCREENS = ['overview', 'payroll', 'payslip', 'bank', 'attendance', 'year', 'punches', 'calendar', 'leave', 'advances', 'adjustments', 'staff', 'loans', 'pay-changes', 'setup'];

/* ---------- made-up starting data ---------- */
function startingRows() {
  const staff = (id, name, o) => ({ id, name, location: 'Factory', category: 'Company', shift: 'S1', basic: 42000, allowance: null, joined: null, bank: 'Test Bank', branch: 'Main', account: '000' + id, active: true, ...o });
  const punches = [], days = (id, ym, n, tin, tout) => { for (let d = 1; d <= n; d++) for (const t of [tin, tout]) punches.push({ staff_id: id, punched_at: `${ym}-${E.pad(d)}T${t}:00` }); };
  days('901', '2026-09', 30, '09:00', '19:40'); days('902', '2026-09', 28, '09:22', '19:00'); days('901', '2026-08', 3, '09:00', '19:00');
  punches.push({ staff_id: '902', punched_at: '2026-09-29T09:00:00' });       // a missing punch
  return {
    app_users: [{ user_id: 'user-1' }],
    staff: [staff('901', 'Test Person One', { allowance: 2000 }), staff('902', 'Test Person Two', { category: 'Office', location: 'Shop 1', basic: 36000 })],
    punches,
    advances: [{ id: 'adv-1', date: '2026-09-10', staff_id: '901', amount: 5000, paid_by: 'Cash', note: null }],
    loans: [{ id: 'loan-1', loan_no: 'T1', staff_id: '901', loan_date: '2026-08-01', amount: 30000, instalment: 5000, first_month: '2026-08', extra_repaid: null }]
  };
}

/* ---------- set-up shared by every test ---------- */
const test = base.extend({
  db: async ({}, use) => {
    const db = new FakeDb(startingRows());
    db.logins[EMAIL] = { password: PASSWORD, id: 'user-1' };
    db.logins['stranger@example.com'] = { password: PASSWORD, id: 'user-2' };  // can sign in, but is not in app_users
    await use(db);
  },
  page: async ({ page, db }, use) => {
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.clock.setFixedTime(new Date('2026-09-30T10:00:00'));             // so the app opens on September 2026
    await page.exposeFunction('__fakeDb', (kind, ...args) => kind === 'query' ? db.slowQuery(...args) : db.auth(...args));
    await page.addInitScript(installClient);
    /* the app's own files come from disk, SheetJS from the tests folder; every other address is blocked */
    await page.route('**/*', route => {
      const url = route.request().url(), file = url.startsWith(SITE) ? url.slice(SITE.length).split(/[?#]/)[0] || 'index.html' : '';
      if (file === 'config.js') return route.fulfill({ contentType: 'text/javascript', body: 'window.PAYROLL_CONFIG = {};' });
      if (APP_FILES[file]) return route.fulfill({ contentType: APP_FILES[file], body: fs.readFileSync(path.join(ROOT, file)) });
      if (/\/xlsx\.full\.min\.js$/.test(url)) return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(require.resolve('xlsx/dist/xlsx.full.min.js')) });
      return route.abort();
    });
    await use(page);
    expect(errors, 'uncaught page errors').toEqual([]);
  }
});

const main = page => page.locator('#main');
const title = page => main(page).locator('h1');
const saved = page => expect(page.locator('#save-note')).toHaveText('Saved to database');
const show = async (page, screen) => { await page.locator(`#nav a[href="#${screen}"]`).click(); await expect(page.locator(`#nav a[href="#${screen}"]`)).toHaveAttribute('aria-current', 'page'); };
async function signIn(page, email = EMAIL, password = PASSWORD) {
  await page.locator('#login-email').fill(email);
  await page.locator('#login-password').fill(password);
  await page.locator('#login-go').click();
}
async function open(page, screen) {
  await page.goto(SITE);
  await signIn(page);
  await expect(title(page)).toHaveText('Overview');
  if (screen) await show(page, screen);
}
/* type into a box, or pick from a list, then leave it: that is when the app saves */
async function enter(page, id, value) {
  const el = page.locator('#' + id);
  if (await el.evaluate(e => e.tagName) === 'SELECT') await el.selectOption(String(value));
  else { await el.fill(String(value)); await el.blur(); }
}
const punchCount = (db, ym) => db.tables.punches.filter(p => p.punched_at.startsWith(ym)).length;

/* ---------- signing in ---------- */
test('wrong password shows an error; the right one opens the Overview', async ({ page }) => {
  await page.goto(SITE);
  await signIn(page, EMAIL, 'wrong');
  await expect(main(page)).toContainText('Wrong email or password.');
  await expect(page.locator('#login')).toBeVisible();
  await signIn(page);
  await expect(title(page)).toHaveText('Overview');
  await expect(page.locator('#bar-month')).toContainText('September 2026');
});

test('a login that is not in app_users is refused', async ({ page, db }) => {
  await page.goto(SITE);
  await signIn(page, 'stranger@example.com');
  await expect(main(page)).toContainText('not on the payroll\'s allowed list');
  await expect(page.locator('#login')).toBeVisible();
  await expect(page.locator('#nav a')).toHaveCount(0);
  expect(db.session).toBeNull();
});

test('sign out returns to the sign-in box, and stays signed out', async ({ page, db }) => {
  await open(page, 'setup');
  await page.locator('[data-act="sign-out"]').click();
  await expect(page.locator('#login')).toBeVisible();
  await expect(page.locator('#nav a')).toHaveCount(0);
  expect(db.session).toBeNull();
  await page.reload();
  await expect(page.locator('#login')).toBeVisible();
});

/* ---------- importing punches ---------- */
test('pasted punches are imported once, and new IDs become staff with their names', async ({ page, db }) => {
  await open(page, 'punches');
  const before = db.tables.punches.length;
  const rows = ['Dept\tName\tNo.\tDate/Time', 'X\tNew Person Three\t903\t22/09/2026 08:55:10', 'X\tNew Person Three\t903\t22/09/2026 19:05:00', 'X\tNew Person Four\t904\t22/09/2026 08:58:00'].join('\n');
  const paste = async () => { await page.locator('#punch-paste').fill(rows); await page.locator('[data-act="paste-import"]').click(); };

  await paste();
  await expect(main(page)).toContainText('Added 3 punches');
  await expect(main(page)).toContainText('903, 904');
  await saved(page);
  expect(db.tables.punches).toHaveLength(before + 3);
  expect(db.tables.punches).toContainEqual({ staff_id: '903', punched_at: '2026-09-22T08:55:10' });

  await page.locator('[data-act="add-unknown"]').click();
  await expect(title(page)).toHaveText('Staff');
  await expect(page.locator('#staff-2-name')).toHaveValue('New Person Three');
  await saved(page);
  expect(db.tables.staff.slice(2).map(s => [s.id, s.name])).toEqual([['903', 'New Person Three'], ['904', 'New Person Four']]);

  await show(page, 'punches');
  await paste();
  await expect(main(page)).toContainText('No new punches');
  await expect(main(page)).toContainText('Skipped 3 already stored');
  await saved(page);
  expect(db.tables.punches).toHaveLength(before + 3);
  expect(db.tables.staff).toHaveLength(4);
});

test('an Excel file can be imported, and unreadable rows are reported', async ({ page, db }) => {
  await open(page, 'punches');
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Dept', 'Name', 'No.', 'Date/Time'], ['X', 'Test Person Two', 902, 46294.75], ['X', 'Test Person Two', 902, 'unreadable']]), 'Sheet1');
  await page.locator('#punch-file').setInputFiles({ name: 'made-up.xlsx', mimeType: 'application/octet-stream', buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) });
  await expect(main(page)).toContainText('Added 1 punches from made-up.xlsx');
  await expect(main(page)).toContainText('1 rows had no staff number or no readable date and were left out (rows 3)');
  await saved(page);
  expect(db.tables.punches).toContainEqual({ staff_id: '902', punched_at: '2026-09-29T18:00:00' });
});

const csv = (dates, sep = ',') => ['Dept', 'Name', 'No.', 'Date/Time'].join(sep) + '\n' + dates.map(d => ['X', 'Test Person Two', '0902', d].join(sep)).join('\n') + '\n';
for (const [what, name, body] of [
  ['CSV with the day first', 'a.csv', csv(['01/07/2026 08:55', '12/07/2026 19:05:10', '13/07/2026 08:58'])],
  ['CSV with the month first', 'b.csv', csv(['7/1/2026 8:55', '7/12/2026 7:05:10 PM', '7/13/2026 8:58'])],
  ['CSV with the year first', 'c.csv', csv(['2026-07-01 08:55', '2026-07-12 19:05:10', '2026-07-13 08:58'])],
  ['CSV with month names', 'd.csv', csv(['01-Jul-2026 08:55', '12-Jul-2026 19:05:10', '13-Jul-2026 08:58'])],
  ['CSV with semicolons', 'e.csv', csv(['01/07/2026 08:55', '12/07/2026 19:05:10', '13/07/2026 08:58'], ';')],
  ['.xls file that is really a text table', 'f.xls', csv(['01/07/2026 08:55', '12/07/2026 19:05:10', '13/07/2026 08:58'], '\t')],
  ['.xls file that is really a web page', 'g.xls', '<html><body><table>' + csv(['01/07/2026 08:55', '12/07/2026 19:05:10', '13/07/2026 08:58']).trim().split('\n').map(r => '<tr>' + r.split(',').map(c => `<td>${c}</td>`).join('') + '</tr>').join('') + '</table></body></html>']
]) test(`import: ${what} lands on the right dates`, async ({ page, db }) => {
  await open(page, 'punches');
  const before = db.tables.punches.length;
  await page.locator('#punch-file').setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(body) });
  await expect(main(page)).toContainText('Added 3 punches from ' + name + ', dated 01 Jul 2026 to 13 Jul 2026.');
  await saved(page);
  expect(db.tables.punches.slice(before)).toEqual(['2026-07-01T08:55:00', '2026-07-12T19:05:10', '2026-07-13T08:58:00'].map(punched_at => ({ staff_id: '902', punched_at })));
});

test('a double tap is listed as a missing punch, and adding the other time clears it', async ({ page, db }) => {
  db.tables.punches.push({ staff_id: '902', punched_at: '2026-09-29T09:00:05' });
  await open(page, 'attendance');
  await expect(main(page)).toContainText('1 to check');
  await page.locator('#fix-0').fill('19:00');
  await main(page).locator('[data-act="fix"]').click();
  await expect(main(page)).not.toContainText('to check');
  await saved(page);
  expect(db.tables.punches).toContainEqual({ staff_id: '902', punched_at: '2026-09-29T19:00:00' });
});

test('leaving after midnight on the last day of a month counts in that month', async ({ page, db }) => {
  db.tables.punches = db.tables.punches.filter(p => !(p.staff_id === '901' && p.punched_at === '2026-09-30T19:40:00'));
  db.tables.punches.push({ staff_id: '901', punched_at: '2026-10-01T00:30:00' }, { staff_id: '901', punched_at: '2026-10-01T09:00:00' });
  const all = db.tables.punches.length;
  await open(page, 'payslip');
  const last = main(page).locator('tbody tr').last();
  await expect(last).toContainText('00:30 (next day)');
  await expect(last.locator('td').nth(4)).toHaveText('5.5');
  await page.locator('#m-next').click();
  await expect(main(page).locator('tbody tr').first().locator('td').nth(1)).toHaveText('09:00');
  await show(page, 'punches');
  await page.locator('#punch-who').selectOption('901');
  await expect(main(page).locator('[data-act="del-punch"]')).toHaveCount(2);   // the list shows punches on the date they were made
  await main(page).locator('[data-act="del-punch"]').first().click();
  await saved(page);
  expect(db.tables.punches).toHaveLength(all - 1);
  expect(punchCount(db, '2026-09')).toBe(116);
});

test('a missing punch filled in as 00:30 is saved on the next date', async ({ page, db }) => {
  await open(page, 'attendance');
  await page.locator('#fix-0').fill('00:30');
  await main(page).locator('[data-act="fix"]').click();
  await expect(main(page)).not.toContainText('to check');
  await saved(page);
  expect(db.tables.punches).toContainEqual({ staff_id: '902', punched_at: '2026-09-30T00:30:00' });
});

/* ---------- staff ---------- */
test('staff salary, shift, location and category are saved and survive a reload', async ({ page, db }) => {
  await open(page, 'staff');
  const values = { basic: 45500, shift: 'S4', location: 'Warehouse', category: 'Office' };
  for (const k in values) { await enter(page, 'staff-0-' + k, values[k]); await saved(page); }
  await expect.poll(() => db.tables.staff.find(s => s.id === '901')).toMatchObject(values);
  expect(db.tables.staff.find(s => s.id === '902')).toMatchObject({ basic: 36000, shift: 'S1', location: 'Shop 1' });
  await page.reload();
  for (const k in values) await expect(page.locator('#staff-0-' + k)).toHaveValue(String(values[k]));
});

test('someone who has left still shows in the months they worked, and only those', async ({ page, db }) => {
  await open(page, 'payroll');
  const row = main(page).locator('tr[data-id="902"]');
  const before = await row.locator('td.net').textContent();
  await show(page, 'staff');
  await page.locator('#staff-1-active').uncheck();
  await saved(page);
  expect(db.tables.staff[1].active).toBe(false);
  await show(page, 'payroll');
  await expect(row.locator('td.net')).toHaveText(before);
  await show(page, 'year');
  const line = main(page).locator('table').nth(1).locator('tbody tr', { hasText: 'Test Person Two' });
  await expect(line.locator('td').nth(9)).toHaveText(before);                  // September
  await expect(line.locator('td').nth(8)).toHaveText('·');                     // August: no punches of theirs
  await show(page, 'payroll');
  await page.locator('#m-prev').click();
  await expect(main(page).locator('tr[data-id="901"]')).toBeVisible();
  await expect(row).toHaveCount(0);
});

test('someone who has left and did not work this year is not on the Year screen', async ({ page, db }) => {
  db.tables.staff.push({ ...db.tables.staff[0], id: '909', name: 'Test Person Gone', active: false });
  await open(page, 'year');
  await expect(main(page).locator('table')).toHaveCount(2);
  await expect(main(page)).not.toContainText('Test Person Gone');
});

/* ---------- changing a staff ID ---------- */
const snapshot = db => { const t = JSON.parse(JSON.stringify(db.tables)); for (const k in t) t[k].sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1); delete t.settings; delete t.shifts; return t; };
const swapId = (rows, from, to) => { const t = JSON.parse(JSON.stringify(rows).replaceAll(`"${from}"`, `"${to}"`)); for (const k in t) t[k].sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1); return t; };
function moreRows(db) {
  db.tables.leave_taken.push({ id: 'l1', staff_id: '901', date: '2026-08-04', days: 1, note: null });
  db.tables.adjustments.push({ id: 'a1', month: '2026-09', staff_id: '901', absent_override: null, ot_adj: null, incentive: 100, other_deduction: null, remarks: null });
  db.tables.late_approvals.push({ id: 'p1', staff_id: '901', date: '2026-09-03', note: null });
  db.tables.salary_changes.push({ id: 's1', staff_id: '901', from_month: '2026-09', basic: 43000, allowance: null, note: null });
  db.tables.days_off.push({ id: 'd1', date: '2026-09-07', applies_to: '901', reason: null }, { id: 'd2', date: '2026-09-14', applies_to: 'All', reason: null });
}

test('changing a staff ID takes everything with it, in every month, and Undo puts it back', async ({ page, db }) => {
  moreRows(db);
  const before = snapshot(db);
  await open(page, 'payroll');                                                 // only September is loaded
  const net = id => main(page).locator(`tr[data-id="${id}"] td.net`);
  const september = await net('901').textContent();
  await show(page, 'staff');
  await enter(page, 'staff-0-id', '77');
  await expect(page.locator('#toast')).toContainText('ID changed from 901 to 77');
  await saved(page);
  expect(snapshot(db)).toEqual(swapId(before, '901', '77'));
  await show(page, 'payroll');
  await expect(net('77')).toHaveText(september);
  await page.locator('#m-prev').click();
  await expect(page.locator('#bar-month')).toContainText('August 2026');
  await show(page, 'attendance');
  await expect(main(page).locator('tr[data-id="77"] td').nth(4)).toHaveText('3');   // days present in August
  await show(page, 'overview');
  await expect(main(page)).not.toContainText('not in your staff list');

  await page.locator('#toast-undo').click();
  await saved(page);
  expect(snapshot(db)).toEqual(before);
});

test('a new ID that already has punches keeps them, and Undo separates them again', async ({ page, db }) => {
  db.tables.punches.push({ staff_id: '77', punched_at: '2026-09-01T09:00:00' }, { staff_id: '77', punched_at: '2026-07-01T09:00:00' });   // the first is also a 901 punch
  const before = snapshot(db), all = before.punches.length;
  await open(page, 'staff');
  await enter(page, 'staff-0-id', '77');
  await expect(page.locator('#toast')).toContainText('ID changed');
  await saved(page);
  expect(db.tables.punches).toHaveLength(all - 1);
  expect(db.tables.punches.filter(p => p.staff_id === '901')).toEqual([]);
  await page.locator('#toast-undo').click();
  await saved(page);
  expect(snapshot(db)).toEqual(before);
});

test('an ID change that fails to save loses nothing, and Try again finishes it', async ({ page, db }) => {
  moreRows(db);
  const before = snapshot(db);
  await open(page, 'staff');
  db.failWrites = 'made-up connection problem';
  await enter(page, 'staff-0-id', '77');
  await expect(page.locator('#save-note')).toContainText('Not saved');
  expect(snapshot(db)).toEqual(before);
  await page.locator('#m-prev').click();                                       // August still has the old ID in the database
  await expect(page.locator('#bar-month')).toContainText('August 2026');
  await expect(title(page)).toHaveText('Staff');
  db.failWrites = '';
  await page.locator('#retry-save').click();
  await saved(page);
  expect(snapshot(db)).toEqual(swapId(before, '901', '77'));
});

test('a month that is loading during an ID change ends up under the new ID', async ({ page, db }) => {
  const before = snapshot(db);
  await open(page, 'staff');
  await page.evaluate(() => { const real = window.__fakeDb; window.__late = []; window.__fakeDb = async (kind, q) => { const r = await real(kind, q); if (kind === 'query' && q.op === 'select' && q.filters.some(f => f[0] === 'gte' && String(f[2]).startsWith('2026-08'))) await new Promise(go => window.__late.push(go)); return r; }; });
  await page.evaluate(() => { location.hash = 'year'; });                      // asks for August: answered with the old ID, but arriving late
  await expect.poll(() => page.evaluate(() => window.__late.length)).toBeGreaterThan(0);
  await page.evaluate(() => { location.hash = 'staff'; });
  await enter(page, 'staff-0-id', '77');
  await expect(page.locator('#toast')).toContainText('ID changed');
  await saved(page);
  await page.evaluate(() => { const l = window.__late; window.__late = { push: go => go() }; l.forEach(go => go()); });
  await page.locator('#m-prev').click();
  await expect(page.locator('#bar-month')).toContainText('August 2026');
  await show(page, 'overview');
  await expect(main(page)).not.toContainText('not in your staff list');
  await show(page, 'attendance');
  await expect(main(page).locator('tr[data-id="77"] td').nth(4)).toHaveText('3');
  expect(snapshot(db)).toEqual(swapId(before, '901', '77'));
});

test('an ID that someone else has is refused', async ({ page, db }) => {
  const before = snapshot(db);
  await open(page, 'staff');
  await enter(page, 'staff-0-id', '902');
  await expect(page.locator('#toast')).toContainText('ID 902 is already used.');
  await expect(page.locator('#staff-0-id')).toHaveValue('901');
  expect(snapshot(db)).toEqual(before);
});

/* ---------- the editable lists ---------- */
const LISTS = [
  { name: 'daysOff', screen: 'calendar', table: 'days_off', add: { date: '2026-09-06', applies: 'Factory', reason: 'Test' }, row: { date: '2026-09-06', applies_to: 'Factory', reason: 'Test' }, edit: ['applies', 'Office', 'applies_to', 'Office'] },
  { name: 'poya', screen: 'calendar', table: 'poya_days', add: { date: '2026-09-26', name: 'Test Poya' }, row: { date: '2026-09-26', name: 'Test Poya' }, edit: ['name', 'Changed', 'name', 'Changed'] },
  { name: 'earlyDays', screen: 'calendar', table: 'early_days', add: { date: '2026-09-08', applies: 'Factory' }, row: { date: '2026-09-08', applies_to: 'Factory' }, edit: ['applies', 'All', 'applies_to', 'All'] },
  { name: 'lateApprovals', screen: 'calendar', table: 'late_approvals', add: { id: '902', date: '2026-09-08', note: 'Test' }, row: { staff_id: '902', date: '2026-09-08', note: 'Test' }, edit: ['date', '2026-09-09', 'date', '2026-09-09'] },
  { name: 'leave', screen: 'leave', table: 'leave_taken', add: { id: '902', date: '2026-09-30', days: 1, note: 'Test' }, row: { staff_id: '902', date: '2026-09-30', days: 1, note: 'Test' }, edit: ['days', 2, 'days', 2] },
  { name: 'advances', screen: 'advances', table: 'advances', add: { date: '2026-09-12', id: '902', amount: 1500, paidBy: 'Bank', note: 'Test' }, row: { date: '2026-09-12', staff_id: '902', amount: 1500, paid_by: 'Bank', note: 'Test' }, edit: ['amount', 1750, 'amount', 1750] },
  { name: 'adjustments', screen: 'adjustments', table: 'adjustments', add: { month: '2026-09', id: '902', absentOverride: 0, otAdj: -1.5, incentive: 500, otherDed: 250, remarks: 'Test' }, row: { month: '2026-09', staff_id: '902', absent_override: 0, ot_adj: -1.5, incentive: 500, other_deduction: 250, remarks: 'Test' }, edit: ['incentive', 750, 'incentive', 750] },
  { name: 'loans', screen: 'loans', table: 'loans', add: { no: 'T2', id: '902', date: '2026-09-01', amount: 12000, instalment: 4000, first: '2026-09', extra: 1000 }, row: { loan_no: 'T2', staff_id: '902', loan_date: '2026-09-01', amount: 12000, instalment: 4000, first_month: '2026-09', extra_repaid: 1000 }, edit: ['instalment', 3000, 'instalment', 3000] },
  { name: 'salaryChanges', screen: 'pay-changes', table: 'salary_changes', add: { id: '902', from: '2026-10', basic: 39000, allowance: 1000, note: 'Test' }, row: { staff_id: '902', from_month: '2026-10', basic: 39000, allowance: 1000, note: 'Test' }, edit: ['basic', 39500, 'basic', 39500] }
];
for (const L of LISTS) test(`${L.name}: add, edit, delete and undo`, async ({ page, db }) => {
  await open(page, L.screen);
  const others = db.tables[L.table].map(r => r.id), i = others.length;
  const mine = () => db.tables[L.table].filter(r => !others.includes(r.id));
  const [field, value, column, stored] = L.edit, box = page.locator(`#${L.name}-${i}-${field}`);

  for (const k in L.add) await enter(page, `add-${L.name}-${k}`, L.add[k]);
  await page.locator(`button[form="add-${L.name}"]`).click();
  for (const k in L.add) await expect(page.locator(`#${L.name}-${i}-${k}`)).toHaveValue(String(L.add[k]));
  await saved(page);
  expect(mine()).toEqual([{ id: expect.any(String), ...L.row }]);

  await enter(page, `${L.name}-${i}-${field}`, value);
  await saved(page);
  const edited = { ...L.row, id: mine()[0].id, [column]: stored };
  expect(mine()).toEqual([edited]);

  await page.locator(`[data-act="del"][data-list="${L.name}"][data-i="${i}"]`).click();
  await expect(box).toHaveCount(0);
  await saved(page);
  expect(mine()).toEqual([]);

  await page.locator('#toast-undo').click();
  await expect(box).toHaveValue(String(value));
  await saved(page);
  expect(mine()).toEqual([edited]);
  expect(db.tables[L.table]).toHaveLength(i + 1);
});

test('a day off for something unknown is refused, and nothing typed is lost', async ({ page, db }) => {
  await open(page, 'calendar');
  await enter(page, 'add-daysOff-date', '2026-09-08');
  await enter(page, 'add-daysOff-reason', 'Test');
  const add = page.locator('button[form="add-daysOff"]'), box = page.locator('#add-daysOff-applies');
  for (const wrong of ['Factry', '999', 'Shop']) {
    await box.fill(wrong);
    await add.click();
    await expect(page.locator('#toast')).toContainText(`"${wrong}" is not known. Use All, Office, Company, Factory, Shop 1, Shop 2, Warehouse or a staff ID.`);
    await expect(box).toHaveValue(wrong);
    await expect(page.locator('#add-daysOff-reason')).toHaveValue('Test');
  }
  expect(db.tables.days_off).toEqual([]);

  for (const [i, right] of ['All', 'factory', 'OFFICE', 'Company', 'Shop 1', '901'].entries()) {
    await enter(page, 'add-daysOff-date', '2026-09-08');
    await box.fill(right);
    await add.click();
    await expect(page.locator(`#daysOff-${i}-applies`)).toHaveValue(right);
  }
  await saved(page);
  expect(db.tables.days_off).toHaveLength(6);

  await enter(page, 'daysOff-0-applies', 'Factry');                            // changing a saved row to a mistake
  await expect(page.locator('#toast')).toContainText('"Factry" is not known');
  await expect(page.locator('#daysOff-0-applies')).toHaveValue('All');
  expect(db.tables.days_off.map(r => r.applies_to)).not.toContain('Factry');
});

test('the Overview warns about saved days off that match nobody', async ({ page, db }) => {
  db.tables.days_off.push({ id: 'd1', date: '2026-09-08', applies_to: 'Factry', reason: null }, { id: 'd2', date: '2026-09-09', applies_to: 'All', reason: null });
  db.tables.early_days.push({ id: 'e1', date: '2026-09-10', applies_to: 'Shop 1' });
  await open(page);
  const warning = main(page).locator('.alert', { hasText: 'not known' });
  await expect(warning).toContainText('08 Sep 2026: Factry');
  await expect(warning).not.toContainText('09 Sep');
  await expect(warning).not.toContainText('10 Sep');
  await show(page, 'setup');
  await enter(page, 'set-locations', 'Factory, Shop 2, Warehouse');            // removing Shop 1
  await show(page, 'overview');
  await expect(warning).toContainText('10 Sep 2026: Shop 1');
  await warning.locator('a').click();
  await expect(title(page)).toHaveText('Days off and Poya');
  await enter(page, 'daysOff-0-applies', 'Factory');
  await enter(page, 'earlyDays-0-applies', 'Shop 2');
  await show(page, 'overview');
  await expect(warning).toHaveCount(0);
});

test('renaming a location takes its staff and days with it, and Undo puts it back', async ({ page, db }) => {
  db.tables.days_off.push({ id: 'd1', date: '2026-09-08', applies_to: 'shop 1', reason: null });
  db.tables.early_days.push({ id: 'e1', date: '2026-09-10', applies_to: 'Shop 1' });
  await open(page, 'setup');
  const now = () => [db.tables.staff[1].location, db.tables.days_off[0].applies_to, db.tables.early_days[0].applies_to, db.tables.settings[0].data.locations[1]];
  await enter(page, 'set-locations', 'Factory, Main Shop, Shop 2, Warehouse');
  await expect(page.locator('#toast')).toContainText('Shop 1 is now Main Shop');
  await saved(page);
  expect(now()).toEqual(['Main Shop', 'Main Shop', 'Main Shop', 'Main Shop']);
  expect(db.tables.staff[0].location).toBe('Factory');
  await show(page, 'overview');
  await expect(main(page).locator('tbody tr', { hasText: 'Main Shop' }).locator('td').nth(1)).toHaveText('1');
  await page.locator('#toast-undo').click();
  await saved(page);
  expect(now()).toEqual(['Shop 1', 'shop 1', 'Shop 1', 'Shop 1']);
});

test('reordering, adding or removing locations moves nobody', async ({ page, db }) => {
  await open(page, 'setup');
  for (const list of ['Shop 1, Factory, Shop 2, Warehouse', 'Shop 1, Factory, Shop 2, Warehouse, New Place', 'Factory, Shop 2, Warehouse']) {
    await enter(page, 'set-locations', list);
    await saved(page);
    expect(db.tables.staff.map(s => s.location)).toEqual(['Factory', 'Shop 1']);
  }
  await show(page, 'overview');                                                // Shop 1 was removed, but its staff are still shown
  await expect(main(page).locator('tbody tr', { hasText: 'Shop 1' }).locator('td').nth(1)).toHaveText('1');
  await show(page, 'staff');
  await expect(page.locator('#staff-1-location')).toHaveValue('Shop 1');
});

/* ---------- typing and clicking ---------- */
const pressOn = async (page, el) => { const b = await el.boundingBox(); await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await page.mouse.down(); await page.waitForTimeout(60); await page.mouse.up(); };

test('one click on Add works straight after editing a box, and saves both', async ({ page, db }) => {
  await open(page, 'staff');
  await page.locator('#add-staff-id').fill('903');
  await page.locator('#add-staff-name').fill('New Person Three');
  await page.locator('#staff-0-bank').fill('Changed Bank');                    // still in the box
  await pressOn(page, page.locator('#add-staff button'));
  await expect(page.locator('#staff-2-name')).toHaveValue('New Person Three');
  await expect(page.locator('#add-staff-name')).toHaveValue('');
  await saved(page);
  expect(db.tables.staff.map(s => [s.id, s.bank])).toEqual([['901', 'Changed Bank'], ['902', 'Test Bank'], ['903', null]]);
});

test('one click on delete works straight after editing another row', async ({ page, db }) => {
  db.tables.advances.push({ id: 'adv-2', date: '2026-09-11', staff_id: '902', amount: 700, paid_by: 'Cash', note: null });
  await open(page, 'advances');
  await page.locator('#advances-0-amount').fill('5500');
  await pressOn(page, page.locator('[data-act="del"][data-i="1"]'));
  await expect(page.locator('#toast')).toContainText('Row deleted.');
  await saved(page);
  expect(db.tables.advances.map(a => [a.id, a.amount])).toEqual([['adv-1', 5500]]);
});

test('a half-filled new row survives editing another row, and is empty after Add', async ({ page, db }) => {
  await open(page, 'advances');
  await enter(page, 'add-advances-date', '2026-09-12');
  await enter(page, 'add-advances-id', '902');
  await enter(page, 'add-advances-amount', '1500');
  await enter(page, 'advances-0-amount', '5500');
  await saved(page);
  await expect(page.locator('#add-advances-date')).toHaveValue('2026-09-12');
  await expect(page.locator('#add-advances-id')).toHaveValue('902');
  await expect(page.locator('#add-advances-amount')).toHaveValue('1500');
  await page.locator('button[form="add-advances"]').click();
  await expect(page.locator('#advances-1-amount')).toHaveValue('1500');
  for (const k of ['date', 'id', 'amount']) await expect(page.locator('#add-advances-' + k)).toHaveValue('');
  await saved(page);
  expect(db.tables.advances.map(a => a.amount)).toEqual([5500, 1500]);
});

test('missing punch times typed for several people stay with the right person', async ({ page, db }) => {
  db.tables.punches.push({ staff_id: '902', punched_at: '2026-09-30T09:00:00' });
  await open(page, 'attendance');
  await page.locator('#fix-0').fill('19:00');
  await page.locator('#fix-1').fill('19:30');
  await main(page).locator('[data-act="fix"]').first().click();
  await expect(main(page)).toContainText('1 to check');
  await expect(page.locator('#fix-0')).toHaveValue('19:30');                   // the second one, now first in the list
  await main(page).locator('[data-act="fix"]').first().click();
  await saved(page);
  expect(db.tables.punches.slice(-2).map(p => p.punched_at)).toEqual(['2026-09-29T19:00:00', '2026-09-30T19:30:00']);
});

test('the screen still updates after a press that ends somewhere else', async ({ page }) => {
  await open(page, 'staff');
  await page.locator('#staff-0-id').fill('902');                               // already used, so it is put back
  await page.mouse.move(700, 20);
  await page.mouse.down();
  await page.mouse.move(900, 400);
  await page.mouse.up();
  await expect(page.locator('#staff-0-id')).toHaveValue('901');
});

test('the payslip shows leave as leave, not as absent', async ({ page, db }) => {
  db.tables.staff[1].category = 'Office';
  db.tables.punches = db.tables.punches.filter(p => !(p.staff_id === '902' && /2026-09-(08|09|10)/.test(p.punched_at)));
  db.tables.leave_taken.push({ id: 'l0', staff_id: '902', date: '2026-02-02', days: 7, note: null }, { id: 'l1', staff_id: '902', date: '2026-09-08', days: 2, note: null });
  await open(page, 'payslip');
  await page.locator('#slip-staff').selectOption('902');
  const notes = d => main(page).locator('tbody tr').nth(d - 1).locator('td').last();
  await expect(notes(8)).toHaveText('Annual leave');
  await expect(notes(9)).toHaveText('Leave beyond balance · no pay');
  await expect(notes(10)).toHaveText('Absent');
});

/* ---------- results screens ---------- */
/* the same data, handed straight to the pay rules */
function sameDataForEngine(db) {
  const t = db.tables;
  return {
    settings: { otRate: 150, leaveBonus: 3000, rateDays: 30, otBlock: 30, lateGrace: 15, lateBlock: 30, shortMax: 120, freeShort: 2, freeHalf: 1, sunHours: 5, alOffice: 8, alCompany: 24, underHalfDays: 1 },
    locations: ['Factory', 'Shop 1', 'Shop 2', 'Warehouse'],
    shifts: [{ code: 'S1', name: 'x', start: '09:00', end: '19:00', allowance: '', sunRule: '5hr' }],
    staff: t.staff, punches: t.punches.map(p => [p.staff_id, p.punched_at]),
    advances: t.advances.map(a => ({ id: a.staff_id, date: a.date, amount: a.amount })),
    loans: t.loans.map(l => ({ id: l.staff_id, amount: l.amount, instalment: l.instalment, first: l.first_month, extra: l.extra_repaid })),
    daysOff: [], poya: [], earlyDays: [], lateApprovals: [], leave: [], adjustments: [], salaryChanges: []
  };
}
const lkr = n => Math.round(n).toLocaleString('en-US');

test('results screens show the same pay as the pay rules', async ({ page, db }) => {
  const R = E.computeMonth(sameDataForEngine(db), '2026-09'), one = R.rows[0], two = R.rows[1];
  expect(one.net).toBeGreaterThan(0);
  expect(one.net).not.toBe(two.net);
  await open(page, 'payroll');
  await expect(title(page)).toHaveText('Payroll');
  await expect(main(page).locator('tr[data-id="901"] td.net')).toHaveText(lkr(one.net));
  await expect(main(page).locator('tr.tot td').last()).toHaveText(lkr(R.totals.net));

  await main(page).locator('tr[data-id="902"]').click();
  await expect(title(page)).toHaveText('Payslip');
  await expect(main(page).locator('.netbox b')).toHaveText('LKR ' + lkr(two.net));
  await page.locator('#slip-staff').selectOption('901');
  await expect(main(page).locator('.netbox b')).toHaveText('LKR ' + lkr(one.net));
  await expect(main(page).locator('.slip')).toContainText('Test Person One');

  await show(page, 'bank');
  await expect(title(page)).toHaveText('Bank list');
  await expect(main(page).locator('tbody tr').first()).toContainText('000901');
  await expect(main(page).locator('tbody tr').first().locator('td.net')).toHaveText(lkr(one.net));

  await show(page, 'attendance');
  await expect(title(page)).toHaveText('Attendance');
  await expect(main(page)).toContainText('1 to check');
  await expect(main(page).locator('tr[data-id="901"]')).toContainText('Test Person One');

  await show(page, 'year');
  await expect(main(page).locator('table')).toHaveCount(2);
  await expect(title(page)).toHaveText('Year 2026');
  const cells = main(page).locator('table').nth(1).locator('tbody tr').first().locator('td');
  await expect(cells.nth(9)).toHaveText(lkr(one.net));                         // name, then January to December
  await expect(cells.nth(1)).toHaveText('·');
});

test('the default rates and shifts are the agreed ones', async ({ page }) => {
  await open(page, 'setup');
  const agreed = { otRate: 150, leaveBonus: 3000, rateDays: 30, alOffice: 8, alCompany: 24, otBlock: 30, lateGrace: 15, lateBlock: 30, shortMax: 120, freeShort: 2, freeHalf: 1, underHalfDays: 1, sunHours: 5 };
  for (const k in agreed) await expect(page.locator('#set-' + k)).toHaveValue(String(agreed[k]));
  const shifts = [['09:00', '19:00', '5hr'], ['09:00', '19:30', '5hr'], ['07:30', '16:30', 'off'], ['07:30', '18:00', '5hr'], ['09:00', '18:00', 'off']];
  for (const [i, s] of shifts.entries()) for (const [j, k] of ['start', 'end', 'sunRule'].entries()) await expect(page.locator(`#shift-${i}-${k}`)).toHaveValue(s[j]);
});

/* ---------- months ---------- */
test('changing month loads that month\'s punches', async ({ page, db }) => {
  await open(page, 'punches');
  await page.locator('#punch-who').selectOption('901');
  const list = main(page).locator('[data-act="del-punch"]');
  await expect(list).toHaveCount(60);
  const askedFor = ym => db.log.some(q => q.table === 'punches' && !q.head && q.filters.some(f => f[0] === 'gte' && f[2].startsWith(ym)));
  expect(askedFor('2026-08')).toBe(false);
  await page.locator('#m-prev').click();
  await expect(page.locator('#bar-month')).toContainText('August 2026');
  await expect(list).toHaveCount(6);
  expect(askedFor('2026-08')).toBe(true);
  await page.locator('#m-month').selectOption('09');
  await expect(list).toHaveCount(60);
  expect(db.tables.punches).toHaveLength(123);                                 // looking changes nothing: 60 + 57 + 6
});

test('a month with more than 1000 punches is loaded in full', async ({ page, db }) => {
  for (let d = 1; d <= 30; d++) for (let m = 0; m < 40; m++) db.tables.punches.push({ staff_id: '902', punched_at: `2026-07-${E.pad(d)}T10:${E.pad(m)}:00` });
  await open(page, 'punches');
  await page.locator('#punch-who').selectOption('902');
  await page.locator('#m-month').selectOption('07');
  await expect(main(page).locator('[data-act="del-punch"]')).toHaveCount(1200);
});

test('deleting a month\'s punches removes them, and Undo restores them', async ({ page, db }) => {
  await open(page, 'punches');
  const before = db.tables.punches.map(p => p.staff_id + p.punched_at).sort();
  const button = main(page).locator('[data-act="del-month"][data-ym="2026-09"]');
  await button.click();
  await expect(button).toHaveText('Click again to delete');
  expect(punchCount(db, '2026-09')).toBe(117);                                 // one click alone deletes nothing
  await button.click();
  await expect(page.locator('#toast')).toContainText('Deleted the punches for September 2026.');
  await saved(page);
  expect(punchCount(db, '2026-09')).toBe(0);
  expect(punchCount(db, '2026-08')).toBe(6);
  await expect(button).toHaveCount(0);
  await expect(main(page)).toContainText('No punches this month.');

  await page.locator('#toast-undo').click();
  await expect(button).toBeVisible();
  await saved(page);
  expect(db.tables.punches.map(p => p.staff_id + p.punched_at).sort()).toEqual(before);
});

/* ---------- punches must never be lost ---------- */
async function addPunch(page, who, day, time) {
  await page.locator('#punch-who').selectOption(who);
  await page.locator('#add-punch-date').fill(day);
  await page.locator('#add-punch-time').fill(time);
  await page.locator('#add-punch button').click();
}
const isUpsert = table => q => q.table === table && q.op === 'upsert';

test('signing out and in again, then adding a punch, keeps the other months', async ({ page, db }) => {
  await open(page, 'year');
  await expect(main(page).locator('table')).toHaveCount(2);                    // every month has been loaded
  await show(page, 'setup');
  await page.locator('[data-act="sign-out"]').click();
  await signIn(page);
  await show(page, 'punches');
  await addPunch(page, '902', '2026-09-30', '09:00');
  await saved(page);
  expect(punchCount(db, '2026-08')).toBe(6);
  expect(punchCount(db, '2026-09')).toBe(118);
});

test('opening Year while a punch is still saving keeps every month', async ({ page, db }) => {
  await open(page, 'punches');
  const save = db.hold(isUpsert('settings'));                                  // the save has started but not reached the punches
  const december = db.hold(q => q.table === 'punches' && !q.head && q.filters.some(f => f[0] === 'gte' && f[2].startsWith('2026-12')));
  await addPunch(page, '902', '2026-09-30', '09:00');
  await expect.poll(save.waiting).toBe(1);
  await show(page, 'year');
  await expect.poll(december.waiting).toBe(1);
  await expect.poll(() => db.log.filter(q => q.table === 'punches' && q.range).length).toBeGreaterThanOrEqual(11);
  save.release();
  await saved(page);
  expect(punchCount(db, '2026-08')).toBe(6);
  december.release();
  await expect(main(page).locator('table')).toHaveCount(2);
  expect(db.tables.punches).toHaveLength(124);
});

test('a second punch added while the first is saving is saved too', async ({ page, db }) => {
  await open(page, 'punches');
  const save = db.hold(isUpsert('punches'));
  await addPunch(page, '902', '2026-09-30', '09:00');
  await expect.poll(save.waiting).toBe(1);
  await addPunch(page, '902', '2026-09-30', '19:00');
  await expect(page.locator('#save-note')).toHaveText('Saving…');
  save.release();
  await saved(page);
  expect(db.tables.punches.filter(p => p.punched_at.startsWith('2026-09-30') && p.staff_id === '902').map(p => p.punched_at.slice(11))).toEqual(['09:00:00', '19:00:00']);
});

test('"Saved to database" waits for the last save in the queue', async ({ page, db }) => {
  await open(page, 'punches');
  const first = db.hold(q => isUpsert('punches')(q) && q.rows[0].punched_at.endsWith('09:00:00'));
  const second = db.hold(q => isUpsert('punches')(q) && q.rows[0].punched_at.endsWith('19:00:00'));
  await addPunch(page, '902', '2026-09-30', '09:00');
  await expect.poll(first.waiting).toBe(1);
  await addPunch(page, '902', '2026-09-30', '19:00');
  first.release();
  await expect.poll(second.waiting).toBe(1);
  await expect(page.locator('#save-note')).toHaveText('Saving…');
  second.release();
  await saved(page);
});

test('a month opened while a punch is saving can still have punches deleted', async ({ page, db }) => {
  await open(page, 'punches');
  const save = db.hold(isUpsert('punches'));
  await addPunch(page, '901', '2026-09-30', '20:00');
  await expect.poll(save.waiting).toBe(1);
  await page.locator('#m-prev').click();
  await expect(main(page).locator('[data-act="del-punch"]')).toHaveCount(6);
  save.release();
  await saved(page);
  await main(page).locator('[data-act="del-punch"]').first().click();
  await saved(page);
  expect(punchCount(db, '2026-08')).toBe(5);
  expect(punchCount(db, '2026-09')).toBe(118);
});

test('undoing a deleted month keeps a punch added since', async ({ page, db }) => {
  await open(page, 'punches');
  const button = main(page).locator('[data-act="del-month"][data-ym="2026-08"]');
  await button.click();
  await button.click();
  await expect(page.locator('#toast')).toContainText('Deleted the punches for August 2026.');
  await saved(page);
  await addPunch(page, '902', '2026-09-30', '09:00');
  await saved(page);
  await page.locator('#toast-undo').click();
  await saved(page);
  expect(punchCount(db, '2026-08')).toBe(6);
  expect(punchCount(db, '2026-09')).toBe(118);
});

test('signing out waits for a save that is still running', async ({ page, db }) => {
  await open(page, 'punches');
  const save = db.hold(isUpsert('punches'));
  await addPunch(page, '902', '2026-09-30', '09:00');
  await expect.poll(save.waiting).toBe(1);
  await show(page, 'setup');
  await page.locator('[data-act="sign-out"]').click();
  await expect(page.locator('#save-note')).toHaveText('Saving…');
  expect(db.session).not.toBeNull();
  save.release();
  await expect(page.locator('#login')).toBeVisible();
  expect(punchCount(db, '2026-09')).toBe(118);
});

/* ---------- when saving fails ---------- */
test('a failed save says so, and Try again saves it', async ({ page, db }) => {
  await open(page, 'staff');
  db.failWrites = 'made-up connection problem';
  await enter(page, 'staff-0-basic', 47000);
  await expect(page.locator('#save-note')).toContainText('Not saved: made-up connection problem');
  expect(db.tables.staff[0].basic).toBe(42000);
  await page.locator('#retry-save').click();                                   // still broken
  await expect(page.locator('#save-note')).toContainText('Not saved');
  db.failWrites = '';
  await page.locator('#retry-save').click();
  await saved(page);
  expect(db.tables.staff[0].basic).toBe(47000);
});

test('a punch that failed to save is saved by Try again', async ({ page, db }) => {
  await open(page, 'attendance');
  db.failWrites = 'made-up connection problem';
  await page.locator('#fix-0').fill('19:00');
  await main(page).locator('[data-act="fix"]').first().click();
  await expect(page.locator('#save-note')).toContainText('Not saved');
  db.failWrites = '';
  await page.locator('#retry-save').click();
  await saved(page);
  expect(db.tables.punches).toContainEqual({ staff_id: '902', punched_at: '2026-09-29T19:00:00' });
});

/* ---------- phone ---------- */
test('no sideways page scroll at 400 px wide', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 800 });
  const tooWide = () => page.evaluate(() => [document.documentElement, document.body, document.getElementById('main')].filter(e => e.scrollWidth > e.clientWidth).map(e => `${e.id || e.tagName} ${e.scrollWidth} > ${e.clientWidth}`));
  await page.goto(SITE);
  await expect(page.locator('#login')).toBeVisible();
  expect(await tooWide(), 'sign-in').toEqual([]);
  await signIn(page);
  for (const s of SCREENS) {
    await show(page, s);
    if (s === 'year') await expect(main(page).locator('table')).toHaveCount(2);
    expect.soft(await tooWide(), s).toEqual([]);
  }
});
