/* Pay rule tests for engine.js. Run from the site root with: node --test tests/engine.test.js
   All staff, salaries and punches here are invented. */
'use strict';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const E = require('../engine.js');

const SEP = '2026-09', OCT = '2026-10';          // Sundays in September 2026: 6, 13, 20, 27
const BASIC = 42000;                             // daily rate 1,400

/* ---------- small builders for made-up data ---------- */
const SETTINGS = {
  otRate: 150, leaveBonus: 3000, rateDays: 30, otBlock: 30, lateGrace: 15, lateBlock: 30, shortMax: 120,
  freeShort: 2, freeHalf: 1, sunHours: 5, alOffice: 8, alCompany: 24, underHalfDays: 1
};
const SHIFTS = [
  { code: 'S1', name: '9.00am – 7.00pm', start: '09:00', end: '19:00', allowance: '', sunRule: '5hr' },
  { code: 'S2', name: '9.00am – 7.30pm', start: '09:00', end: '19:30', allowance: '', sunRule: '5hr' },
  { code: 'S3', name: '7.30am – 4.30pm', start: '07:30', end: '16:30', allowance: '', sunRule: 'off' },
  { code: 'S4', name: '7.30am – 6.00pm', start: '07:30', end: '18:00', allowance: '', sunRule: '5hr' },
  { code: 'S5', name: '9.00am – 6.00pm', start: '09:00', end: '18:00', allowance: '', sunRule: 'off' }
];
const person = o => ({ id: '901', name: 'Test Person', location: 'Factory', category: 'Company', shift: 'S1', basic: BASIC, allowance: '', active: true, ...o });
const state = o => ({
  settings: { ...SETTINGS }, locations: ['Factory', 'Shop 1', 'Shop 2', 'Warehouse'], shifts: SHIFTS.map(s => ({ ...s })), staff: [person()],
  punches: [], daysOff: [], poya: [], earlyDays: [], lateApprovals: [], leave: [], advances: [], loans: [], adjustments: [], salaryChanges: [], ...o
});
const two = n => String(n).padStart(2, '0');
const date = (d, ym = SEP) => ym + '-' + two(d);
const punch = (d, times, { id = '901', ym = SEP } = {}) => times.map(t => [id, date(d, ym) + 'T' + t + ':00']);
const isSunday = (d, ym) => new Date(date(d, ym) + 'T00:00:00Z').getUTCDay() === 0;

/* Punches for someone who works every day exactly to a 9:00-19:00 shift (9:00-14:00 on Sundays).
   `other` replaces single days: { 8: ['09:22', '19:00'], 9: [] }. An empty list means no punches. */
function fullMonth(other = {}, { id = '901', ym = SEP } = {}) {
  const out = [];
  for (let d = 1; d <= E.daysIn(ym); d++) out.push(...punch(d, other[d] || ['09:00', isSunday(d, ym) ? '14:00' : '19:00'], { id, ym }));
  return out;
}
const pay = (S, ym = SEP, id = '901') => E.computeMonth(S, ym).rows.find(r => r.id === id);
/* one worked day looked at by itself */
const oneDay = (d, times, extra = {}, who = {}) => pay(state({ staff: [person(who)], punches: punch(d, times), ...extra })).days[d - 1];

/* ---------- the rules ---------- */
describe('A month with nothing unusual', () => {
  test('pays basic and the leave bonus, with no cuts', () => {
    const r = pay(state({ punches: fullMonth() }));
    assert.equal(r.required, 30);
    assert.equal(r.dailyRate, 1400);
    assert.equal(r.absent, 0);
    assert.equal(r.bonus, 3000);
    assert.equal(r.otPay, 0);
    assert.equal(r.net, 45000);
  });

  test('net pay adds every earning and takes off every deduction', () => {
    const S = state({
      staff: [person({ allowance: 2000 })],
      punches: fullMonth({ 8: ['09:22', '19:00'], 9: ['09:00', '21:00'], 10: [] }),
      adjustments: [{ id: '901', month: SEP, absentOverride: '', otAdj: 1, incentive: 500, otherDed: 250, remarks: '' }],
      advances: [{ id: '901', date: date(5), amount: 4000 }],
      loans: [{ id: '901', amount: 10000, instalment: 1000, first: SEP, extra: '' }]
    });
    S.shifts[0].allowance = 600;
    const r = pay(S);
    assert.equal(r.otPay, 450);                    // 2 hours worked + 1 hour corrected
    assert.equal(r.noPay, 1400);
    assert.equal(r.lateDed, 70);
    assert.equal(r.bonus, 0);
    assert.equal(r.gross, 42000 + 2000 + 600 + 450 + 500 - 1400 - 70);
    assert.equal(r.deductions, 1000 + 4000 + 250);
    assert.equal(r.net, 44080 - 5250);
  });

  describe('someone marked not active', () => {
    const left = o => state({ staff: [person(), person({ id: '902', active: false })], ...o });
    test('is left out of months where they have no punches', () => {
      const S = left({ punches: fullMonth({}, { id: '902' }).concat(fullMonth({}, { ym: OCT })) });
      assert.deepEqual(E.computeMonth(S, OCT).rows.map(r => r.id), ['901']);
      assert.deepEqual(E.computeMonth(S, '2026-08').rows.map(r => r.id), ['901']);
    });
    test('still shows in a month they worked, with the same pay as before', () => {
      const S = left({ punches: fullMonth({}, { id: '902' }) }), now = E.computeMonth(S, SEP);
      S.staff[1].active = true;
      assert.deepEqual(now, E.computeMonth(S, SEP));
      assert.equal(now.rows[1].net, 45000);
    });
    test('one punch in the month is enough, on its first or last day', () => {
      for (const d of [1, 30]) assert.equal(pay(left({ punches: punch(d, ['09:00'], { id: '902' }) }), SEP, '902').att.present, 1);
    });
    test('in their last month, working days after they left are no-pay', () => {
      const gone = {}; for (let d = 11; d <= 30; d++) gone[d] = [];
      const r = pay(left({ punches: fullMonth(gone, { id: '902' }) }), SEP, '902');
      assert.equal(r.noPayDays, 20);
      assert.equal(r.net, 14000);
    });
  });
});

describe('Lateness', () => {
  test('example 1: arrives 9:22, not informed: 30 minutes, 70 off', () => {
    const r = pay(state({ punches: fullMonth({ 8: ['09:22', '19:00'] }) }));
    assert.equal(r.lateMin, 30);
    assert.equal(r.lateDed, 70);
    assert.equal(r.bonus, 3000);                   // lateness alone does not lose the bonus
  });

  for (const [arrive, late, charged] of [
    ['09:00', 0, 0], ['09:15', 15, 0], ['09:16', 16, 30], ['09:45', 45, 30], ['09:46', 46, 60], ['10:15', 75, 60], ['10:16', 76, 90], ['10:45', 105, 90], ['10:46', 106, 120]
  ]) test(`example 2: ${late} minutes late is charged ${charged}`, () => {
    const d = oneDay(8, [arrive, '19:00']);
    assert.equal(d.late, late);
    assert.equal(d.charged, charged);
  });

  describe('a day with only one punch', () => {
    const single = (time, extra = {}, who = {}, d = 8) => oneDay(d, [time], extra, who);
    for (const [time, late, charged] of [['10:00', 60, 60], ['09:10', 10, 0], ['09:15', 15, 0], ['09:16', 16, 30], ['13:59', 299, 300]])
      test(`${time} is before the midpoint, so it is an arrival: ${charged} charged`, () => {
        const day = single(time);
        assert.equal(day.late, late);
        assert.equal(day.charged, charged);
      });
    for (const time of ['14:00', '14:01', '19:05']) test(`${time} is at or after the midpoint, so it is a leaving punch: nothing charged`, () => assert.equal(single(time).charged, 0));
    test('nothing if the lateness was informed', () => assert.equal(single('10:00', { lateApprovals: [{ id: '901', date: date(8) }] }).charged, 0));
    test('nothing on a day off', () => {
      assert.equal(single('10:00', { daysOff: [{ date: date(8), applies: 'All' }] }).charged, 0);
      assert.equal(single('09:00', {}, { shift: 'S3' }, 6).charged, 0);          // S3 has Sundays off
    });
    test('the midpoint follows the hours of the shift', () => {
      const at = (shift, time) => single(time, {}, { shift }).charged > 0;
      for (const [shift, before, mid] of [['S1', '13:59', '14:00'], ['S2', '14:14', '14:15'], ['S3', '11:59', '12:00'], ['S4', '12:44', '12:45'], ['S5', '13:29', '13:30']])
        assert.deepEqual([at(shift, before), at(shift, mid)], [true, false], shift);
    });
    test('on Sundays and Poya days the midpoint is that of the 5 hour day', () => {
      const poya = [{ date: date(8) }];
      assert.deepEqual([single('11:29', {}, {}, 6).charged, single('11:30', {}, {}, 6).charged], [150, 0]);
      assert.deepEqual([single('11:29', { poya }).charged, single('11:30', { poya }).charged], [150, 0]);
    });
    test('taps within 5 minutes are one punch, judged by the first', () => {
      assert.equal(oneDay(8, ['10:00', '10:03']).charged, 60);
      assert.equal(oneDay(8, ['19:00', '19:03']).charged, 0);
    });
    test('leaving after midnight is a leaving punch', () => {
      const r = pay(state({ punches: punch(9, ['00:30']) }));
      assert.equal(r.days[7].check, 'Missing punch');
      assert.equal(r.days[7].charged, 0);
    });
    test('worked example: 10:00 costs 140; the day is still flagged, present, and has no overtime or short leave', () => {
      const r = pay(state({ punches: fullMonth({ 8: ['10:00'] }) })), day = r.days[7];
      assert.equal(r.lateMin, 60);
      assert.equal(r.lateDed, 140);
      assert.equal(r.net, 44860);
      assert.equal(r.bonus, 3000);
      assert.equal(r.absent, 0);
      assert.deepEqual([day.check, day.ot, day.type, day.short], ['Missing punch', 0, '', null]);
      assert.equal(pay(state({ punches: fullMonth({ 8: ['10:00', '19:00'] }) })).net, 44860);   // adding the leaving time changes nothing
    });
  });
  test('a double tap on leaving, with no other punch, has no late charge', () => {
    const r = pay(state({ punches: fullMonth({ 8: ['19:00', '19:02'] }) }));
    assert.equal(r.days[7].check, 'Missing punch');
    assert.equal(r.lateMin, 0);
  });

  test('late minutes from different days add up', () => {
    const r = pay(state({ punches: fullMonth({ 8: ['09:16', '19:00'], 9: ['09:46', '19:00'] }) }));
    assert.equal(r.lateMin, 90);
    assert.equal(r.lateDed, 210);
  });

  for (const [shift, start, end, hours, cut] of [['S1', '09:00', '19:00', 10, 70], ['S2', '09:00', '19:30', 10.5, 67], ['S3', '07:30', '16:30', 9, 78], ['S4', '07:30', '18:00', 10.5, 67], ['S5', '09:00', '18:00', 9, 78]])
    test(`the cut uses the normal hours of the shift: ${shift} is ${hours} hours, so 30 minutes is ${cut}`, () => {
      const lateIn = start.slice(0, 2) + ':' + two(+start.slice(3) + 20);
      const r = pay(state({ staff: [person({ shift })], punches: punch(8, [lateIn, end]) }));
      assert.equal(r.lateMin, 30);
      assert.equal(r.lateDed, cut);
    });

  test('no late charge on a day off', () => {
    assert.equal(oneDay(8, ['10:30', '19:00'], { daysOff: [{ date: date(8), applies: 'All' }] }).charged, 0);
  });

  test('example 12: informed, 90 minutes late: no late charge, counts as a short leave', () => {
    const lateApprovals = [{ id: '901', date: date(8) }];
    const d = oneDay(8, ['10:30', '19:00'], { lateApprovals });
    assert.equal(d.charged, 0);
    assert.equal(d.short, 90);
    assert.equal(d.type, 'Short leave');
    const r = pay(state({ punches: fullMonth({ 8: ['10:30', '19:00'] }), lateApprovals }));
    assert.equal(r.lateDed, 0);
  });

  test('example 12: informed lateness is added to leaving early, and can make a half day', () => {
    const lateApprovals = [{ id: '901', date: date(8) }];
    const at = out => { const d = oneDay(8, ['10:30', out], { lateApprovals }); return [d.short, d.type, d.charged]; };
    assert.deepEqual(at('18:30'), [120, 'Short leave', 0]);
    assert.deepEqual(at('18:29'), [121, 'Half day', 0]);
  });

  test('informed lateness inside the 15 minute grace counts for nothing', () => {
    const lateApprovals = [{ id: '901', date: date(8) }];
    assert.equal(oneDay(8, ['09:15', '19:00'], { lateApprovals }).type, '');
    assert.equal(oneDay(8, ['09:16', '19:00'], { lateApprovals }).type, 'Short leave');
  });

  test('being informed covers only that person on that date', () => {
    assert.equal(oneDay(8, ['09:22', '19:00'], { lateApprovals: [{ id: '901', date: date(9) }] }).charged, 30);
    assert.equal(oneDay(8, ['09:22', '19:00'], { lateApprovals: [{ id: '902', date: date(8) }] }).charged, 30);
  });
});

describe('Overtime', () => {
  for (const [leave, hours] of [['19:00', 0], ['19:10', 0], ['19:29', 0], ['19:30', 0.5], ['19:40', 0.5], ['19:59', 0.5], ['20:00', 1], ['20:20', 1], ['20:45', 1.5]])
    test(`example 3: shift ends 19:00, leaves ${leave}: ${hours} hours`, () => assert.equal(oneDay(8, ['09:00', leave]).ot, hours));

  test('is paid at the hourly rate', () => {
    const r = pay(state({ punches: fullMonth({ 8: ['09:00', '20:45'] }) }));
    assert.equal(r.otHours, 1.5);
    assert.equal(r.otPay, 225);
  });

  test('example 4: arrives 7:30 on a called-in-early day for their location: 1.5 hours', () => {
    const early = applies => oneDay(8, ['07:30', '19:00'], { earlyDays: [{ date: date(8), applies }] }).ot;
    assert.equal(early('Factory'), 1.5);
    assert.equal(early('All'), 1.5);
    assert.equal(early('Warehouse'), 0);           // another location was called in
  });
  test('example 4: arrives 6:50 on a normal day: 0', () => assert.equal(oneDay(8, ['06:50', '19:00']).ot, 0));

  test('called-in-early overtime also counts whole 30 minute blocks', () => {
    const early = arrive => oneDay(8, [arrive, '19:00'], { earlyDays: [{ date: date(8), applies: 'Factory' }] }).ot;
    assert.equal(early('08:31'), 0);
    assert.equal(early('08:30'), 0.5);
  });

  test('early and late overtime on the same day are added together', () => {
    assert.equal(oneDay(8, ['07:30', '20:00'], { earlyDays: [{ date: date(8), applies: 'All' }] }).ot, 2.5);
  });
});

describe('Work past midnight: a punch before 5:00 belongs to the day before', () => {
  const month = extra => pay(state({ punches: fullMonth({ 8: ['09:00'], 9: ['09:50', '19:00'] }).concat(extra) }));
  test('9:00 to 00:30 is 5.5 hours of overtime, and the next day keeps its own lateness', () => {
    const r = month(punch(9, ['00:30']));
    assert.equal(r.days[7].ot, 5.5);
    assert.equal(r.days[7].check, '');
    assert.equal(r.days[8].late, 50);
    assert.equal(r.lateMin, 60);
    assert.equal(r.otPay, 825);
    assert.equal(E.hhmm(r.days[7].tout), '00:30 (next day)');
    assert.equal(E.hhmm(r.days[8].tin), '09:50');
  });
  test('04:59 is the day before; 05:00 is the day itself', () => {
    const before = month(punch(9, ['04:59'])), after = month(punch(9, ['05:00']));
    assert.equal(before.days[7].ot, 9.5);
    assert.equal(before.days[8].late, 50);
    assert.equal(after.days[7].check, 'Missing punch');
    assert.equal(after.days[8].late, 0);
  });
  test('it carries over the end of a month and of a year', () => {
    const S = state({ punches: [...punch(30, ['09:00']), ...punch(1, ['00:30'], { ym: OCT }), ...punch(31, ['09:00'], { ym: '2026-12' }), ...punch(1, ['01:00'], { ym: '2027-01' })] });
    assert.equal(pay(S, SEP).days[29].ot, 5.5);
    assert.equal(pay(S, OCT).days[0].n, 0);
    assert.equal(pay(S, '2026-12').days[30].ot, 6);
    assert.equal(pay(S, '2027-01').days[0].n, 0);
  });
  test('Saturday night into Sunday is Saturday overtime, not Sunday work', () => {
    const r = pay(state({ staff: [person({ shift: 'S3' })], punches: punch(5, ['07:30']).concat(punch(6, ['00:30'])) }));
    assert.equal(r.days[4].ot, 8);
    assert.equal(r.days[5].n, 0);
  });
  test('taps on each side of midnight, 3 minutes apart, are one punch', () => {
    const r = pay(state({ punches: punch(8, ['23:58']).concat(punch(9, ['00:01'])) }));
    assert.equal(r.days[7].check, 'Missing punch');
    assert.equal(r.days[8].n, 0);
  });
});

describe('Sundays and Poya days', () => {
  const poya = [{ date: date(8), name: 'Test Poya' }];     // a Tuesday

  test('example 5: Sunday, 9:00-19:00 shift, works 8:55-17:00: 3 hours', () => assert.equal(oneDay(6, ['08:55', '17:00']).ot, 3));
  test('Sunday overtime starts after 5 hours', () => {
    assert.equal(oneDay(6, ['09:00', '14:29']).ot, 0);
    assert.equal(oneDay(6, ['09:00', '14:30']).ot, 0.5);
  });
  test('example 6: Sunday, 7:30-16:30 shift, works 7:25-16:35: 9 hours, day off worked, no short leave', () => {
    const d = oneDay(6, ['07:25', '16:35'], {}, { shift: 'S3' });
    assert.equal(d.ot, 9);
    assert.equal(d.dayOff, true);
    assert.equal(d.check, 'Worked on day off');
    assert.equal(d.type, '');
  });
  test('example 7: Sunday, 7:30-18:00 shift, works 7:30-14:00: 1.5 hours', () => assert.equal(oneDay(6, ['07:30', '14:00'], {}, { shift: 'S4' }).ot, 1.5));
  test('example 8: Poya, 9:00-18:00 shift, works 9:00-13:40: 4.5 hours', () => {
    const d = oneDay(8, ['09:00', '13:40'], { poya }, { shift: 'S5' });
    assert.equal(d.ot, 4.5);
    assert.equal(d.type, '');
  });
  test('example 8: Poya, 9:00-19:00 shift, works 9:00-19:10: 5 hours', () => assert.equal(oneDay(8, ['09:00', '19:10'], { poya }).ot, 5));

  for (const [shift, sunday, poyaDay] of [['S1', false, false], ['S2', false, false], ['S3', true, true], ['S4', false, false], ['S5', true, true]])
    test(`company staff on ${shift}: Sunday and Poya are ${sunday ? 'days off' : 'working days'}`, () => {
      const r = pay(state({ staff: [person({ shift })], poya }));
      assert.equal(r.days[5].dayOff, sunday);
      assert.equal(r.days[7].dayOff, poyaDay);
    });
  test('S2 also works 5 hours on a Sunday', () => assert.equal(oneDay(6, ['09:00', '15:00'], {}, { shift: 'S2' }).ot, 1));
  test('a shift that has Sundays off does not need them worked', () => {
    assert.equal(pay(state({ staff: [person({ shift: 'S3' })] })).required, 26);
    assert.equal(pay(state()).required, 30);
  });
  test('short leave and half day on a Sunday are measured against the 5 hour day', () => {
    assert.equal(oneDay(6, ['09:00', '12:00']).type, 'Short leave');       // 120 short
    assert.equal(oneDay(6, ['09:00', '11:59']).type, 'Half day');          // 121 short
    assert.equal(oneDay(6, ['09:00', '11:30']).type, 'Half day');          // exactly half of 5 hours
    assert.equal(oneDay(6, ['09:00', '11:29']).type, 'Under half day');
  });
});

describe('Short leave, half day and under half day', () => {
  for (const [leave, type] of [['19:00', ''], ['18:59', 'Short leave'], ['17:00', 'Short leave'], ['16:59', 'Half day'], ['14:00', 'Half day'], ['13:59', 'Under half day']])
    test(`9:00-19:00 shift, leaves ${leave}: ${type || 'full day'}`, () => assert.equal(oneDay(8, ['09:00', leave]).type, type));

  test('two short leaves are free', () => {
    const r = pay(state({ punches: fullMonth({ 1: ['09:00', '17:00'], 2: ['09:00', '17:00'] }) }));
    assert.equal(r.att.short, 2);
    assert.equal(r.lateMin, 0);
    assert.equal(r.net, 45000);
  });
  test('example 9: four short leaves of 30, 30, 30 and 60: 90 minutes charged, 210 off', () => {
    const r = pay(state({ punches: fullMonth({ 1: ['09:00', '18:30'], 2: ['09:00', '18:30'], 3: ['09:00', '18:30'], 4: ['09:00', '18:00'] }) }));
    assert.equal(r.att.short, 4);
    assert.equal(r.lateMin, 90);
    assert.equal(r.lateDed, 210);
  });
  test('example 10: one half day is free; a second, 300 minutes short, takes off 700', () => {
    const one = pay(state({ punches: fullMonth({ 1: ['09:00', '14:00'] }) }));
    assert.equal(one.att.half, 1);
    assert.equal(one.lateDed, 0);
    const both = pay(state({ punches: fullMonth({ 1: ['09:00', '14:00'], 2: ['09:00', '14:00'] }) }));
    assert.equal(both.att.half, 2);
    assert.equal(both.lateMin, 300);
    assert.equal(both.lateDed, 700);
    assert.equal(both.bonus, 3000);
  });
  test('the free short leaves and half day start again each month', () => {
    const early = { 1: ['09:00', '18:00'], 2: ['09:00', '18:00'], 5: ['09:00', '14:00'] };
    const S = state({ punches: fullMonth(early).concat(fullMonth(early, { ym: OCT })) });
    assert.equal(pay(S, SEP).lateDed, 0);
    assert.equal(pay(S, OCT).lateDed, 0);
  });
  test('free ones are used in date order: only the later, bigger ones are charged', () => {
    const r = pay(state({ punches: fullMonth({ 1: ['09:00', '18:50'], 2: ['09:00', '18:40'], 3: ['09:00', '17:00'], 7: ['09:00', '15:00'], 8: ['09:00', '14:30'] }) }));
    assert.deepEqual([1, 2, 3, 7, 8].map(d => r.days[d - 1].extra), [0, 0, 120, 0, 270]);
  });
  test('example 11: works 8:55-12:30: under half day, one no-pay day, no bonus', () => {
    const r = pay(state({ punches: fullMonth({ 8: ['08:55', '12:30'] }) }));
    assert.equal(r.days[7].type, 'Under half day');
    assert.equal(r.noPayDays, 1);
    assert.equal(r.noPay, 1400);
    assert.equal(r.bonus, 0);
  });
});

describe('Absence, no-pay and the leave bonus', () => {
  test('one absent day takes off a day and the bonus', () => {
    const r = pay(state({ punches: fullMonth({ 8: [] }) }));
    assert.equal(r.noPayDays, 1);
    assert.equal(r.noPay, 1400);
    assert.equal(r.bonus, 0);
    assert.equal(r.net, 40600);
  });
  for (const [ym, days] of [['2026-02', 28], [SEP, 30], [OCT, 31]])
    test(`the daily rate is basic / 30 in a ${days}-day month`, () => {
      const r = pay(state({ punches: fullMonth({ 3: [] }, { ym }) }), ym);
      assert.equal(r.required, days);
      assert.equal(r.dailyRate, 1400);
      assert.equal(r.noPay, 1400);
    });
  test('the no-pay deduction is rounded to whole rupees', () => {
    const cut = basic => pay(state({ staff: [person({ basic })], punches: fullMonth({ 8: [] }) })).noPay;
    assert.equal(cut(40000), 1333);                // 1,333.33
    assert.equal(cut(41000), 1367);                // 1,366.67
  });
  describe('the no-pay cut is never more than the basic salary', () => {
    const missed = (days, o = {}) => { const gone = {}; for (let d = 1; d <= days; d++) gone[d] = []; return pay(state({ punches: fullMonth(gone, { ym: OCT }), ...o }), OCT); };
    for (const [days, cut] of [[29, 40600], [30, 42000], [31, 42000]]) test(`${days} days missed in a 31-day month: ${cut} off`, () => {
      const r = missed(days);
      assert.equal(r.noPayDays, days);
      assert.equal(r.dailyRate, 1400);
      assert.equal(r.noPay, cut);
      assert.equal(r.net, 42000 - cut);
    });
    test('the allowance is left alone', () => assert.equal(missed(31, { staff: [person({ allowance: 2000 })] }).net, 2000));
    test('an absent-days override and leave beyond the balance are limited too', () => {
      assert.equal(missed(0, { adjustments: [{ id: '901', month: OCT, absentOverride: 40 }] }).noPay, 42000);
      const r = missed(31, { leave: [{ id: '901', date: '2026-03-02', days: 24 }, { id: '901', date: '2026-10-01', days: 31 }] });
      assert.equal(r.overLeave, 31);
      assert.equal(r.noPay, 42000);
    });
  });
  test('working on a day off does not make up for an absent day', () => {
    const r = pay(state({ punches: fullMonth({ 9: [] }), daysOff: [{ date: date(8), applies: 'All' }] }));
    assert.equal(r.required, 29);
    assert.equal(r.absent, 1);
  });
  test('first punch is in, last is out, whatever order and however many', () => {
    const d = oneDay(8, ['13:00', '19:40', '09:00', '14:00']);
    assert.equal(E.hhmm(d.tin), '09:00');
    assert.equal(E.hhmm(d.tout), '19:40');
    assert.equal(d.ot, 0.5);
  });
  test('one punch counts as present, with no overtime, and is flagged', () => {
    const r = pay(state({ punches: fullMonth({ 8: ['09:00'] }) }));
    assert.equal(r.days[7].check, 'Missing punch');
    assert.equal(r.att.missing, 1);
    assert.equal(r.absent, 0);
    assert.equal(r.days[7].ot, 0);
  });
  describe('taps within 5 minutes count as one punch', () => {
    const day = times => pay(state({ punches: fullMonth({ 8: [] }).concat(times.map(t => ['901', date(8) + 'T' + t])) }));
    for (const times of [['09:00:01', '09:00:05'], ['09:00:00', '09:05:00'], ['09:00:00', '09:02:00', '09:04:00']])
      test(`${times.join(', ')}: a missing punch, not a lost day`, () => {
        const r = day(times);
        assert.equal(r.days[7].check, 'Missing punch');
        assert.equal(r.days[7].type, '');
        assert.equal(r.att.missing, 1);
        assert.equal(r.noPayDays, 0);
        assert.equal(r.net, 45000);
      });
    test('one second more than 5 minutes is an in and an out', () => {
      const r = day(['09:00:00', '09:05:01']);
      assert.equal(r.att.missing, 0);
      assert.equal(r.days[7].type, 'Under half day');
      assert.equal(r.noPayDays, 1);
    });
    test('double taps on arriving and leaving change nothing', () => {
      const r = day(['09:00:00', '09:00:04', '19:40:00', '19:40:03']);
      assert.equal(r.att.missing, 0);
      assert.equal(r.days[7].ot, 0.5);
      assert.equal(r.noPayDays, 0);
    });
    test('on a day off it is a missing punch with no overtime', () => {
      const d = pay(state({ staff: [person({ shift: 'S3' })], punches: [['901', date(6) + 'T07:30:00'], ['901', date(6) + 'T07:30:04']] })).days[5];
      assert.equal(d.check, 'Missing punch');
      assert.equal(d.ot, 0);
    });
  });
  test('example 18: an absent-days override of 0 gives the bonus and full basic', () => {
    const r = pay(state({ adjustments: [{ id: '901', month: SEP, absentOverride: 0 }] }));
    assert.equal(r.absentAuto, 30);
    assert.equal(r.absent, 0);
    assert.equal(r.noPay, 0);
    assert.equal(r.bonus, 3000);
    assert.equal(r.net, 45000);
  });
  test('an override of 2 replaces the counted days; a blank one changes nothing', () => {
    const at = absentOverride => pay(state({ punches: fullMonth({ 8: [] }), adjustments: [{ id: '901', month: SEP, absentOverride }] })).noPayDays;
    assert.equal(at(2), 2);
    assert.equal(at(''), 1);
  });
  test('an adjustment applies only to its own month and person', () => {
    const r = pay(state({ punches: fullMonth(), adjustments: [{ id: '901', month: OCT, incentive: 500 }, { id: '902', month: SEP, incentive: 500 }] }));
    assert.equal(r.incentive, 0);
  });
});

describe('Days off', () => {
  test('example 16: one entry for All and one for a single staff ID', () => {
    const S = state({ staff: [person(), person({ id: '902' })], daysOff: [{ date: date(6), applies: 'All' }, { date: date(8), applies: '901' }] });
    assert.equal(pay(S, SEP, '901').required, 28);
    assert.equal(pay(S, SEP, '902').required, 29);
  });
  test('an entry can name a location or a category', () => {
    const at = applies => pay(state({ daysOff: [{ date: date(8), applies }] })).required;
    assert.equal(at('Factory'), 29);
    assert.equal(at('Shop 1'), 30);
    assert.equal(at('Company'), 29);
    assert.equal(at('Office'), 30);
  });
  test('two entries for the same day take off one day', () => {
    assert.equal(pay(state({ daysOff: [{ date: date(8), applies: 'All' }, { date: date(8), applies: '901' }] })).required, 29);
  });
  test('a day off is paid and keeps the bonus', () => {
    assert.equal(pay(state({ punches: fullMonth({ 8: [] }), daysOff: [{ date: date(8), applies: 'All' }] })).net, 45000);
  });
  test('example 16: office staff get Poya days off; company staff do not', () => {
    const S = state({ staff: [person({ category: 'Office' }), person({ id: '902', category: 'Company' })], poya: [{ date: date(8) }] });
    assert.equal(pay(S, SEP, '901').required, 29);
    assert.equal(pay(S, SEP, '902').required, 30);
  });
});

describe('Annual leave', () => {
  /* `before` days used earlier in the year, `now` days taken in September */
  function leave(category, before, now) {
    const gone = {}; for (let d = 1; d <= now; d++) gone[d] = [];
    return pay(state({
      staff: [person({ category })], punches: fullMonth(gone),
      leave: [{ id: '901', date: '2026-03-02', days: before }, { id: '901', date: date(1), days: now }].filter(l => l.days)
    }));
  }
  for (const [category, limit] of [['Office', 8], ['Company', 24]]) {
    test(`example 17: ${category} has ${limit} days; using the last one keeps the bonus`, () => {
      const r = leave(category, limit - 1, 1);
      assert.equal(r.ent, limit);
      assert.equal(r.overLeave, 0);
      assert.equal(r.leaveLeft, 0);
      assert.equal(r.noPayDays, 0);
      assert.equal(r.bonus, 3000);
      assert.equal(r.net, 45000);
    });
    test(`example 17: ${category}, one day beyond ${limit} is no-pay`, () => {
      const r = leave(category, limit - 1, 2);
      assert.equal(r.paidLeave, 1);
      assert.equal(r.overLeave, 1);
      assert.equal(r.noPayDays, 1);
      assert.equal(r.noPay, 1400);
      assert.equal(r.bonus, 0);
    });
  }
  describe('leave that runs into the next month', () => {
    const S = (first, days, o = {}) => state({ leave: [{ id: '901', date: first, days }], ...o });
    const taken = (s, ...months) => months.map(ym => pay(s, ym).taken);

    test('4 days from 29 September: 2 in September, 2 in October, with full pay and bonus in both', () => {
      const s = S('2026-09-29', 4, { punches: fullMonth({ 29: [], 30: [] }).concat(fullMonth({ 1: [], 2: [] }, { ym: OCT })) });
      assert.deepEqual(taken(s, SEP, OCT, '2026-11'), [2, 2, 0]);
      for (const ym of [SEP, OCT]) { const r = pay(s, ym); assert.equal(r.noPayDays, 0); assert.equal(r.net, 45000); }
      assert.equal(pay(s, SEP).leaveLeft, 22);
      assert.equal(pay(s, OCT).leaveLeft, 20);
    });
    test('ending on the last day of the month spills nothing; one more day does', () => {
      assert.deepEqual(taken(S('2026-09-29', 2), SEP, OCT), [2, 0]);
      assert.deepEqual(taken(S('2026-09-29', 3), SEP, OCT), [2, 1]);
    });
    test('days the person already has off do not use up leave', () => {
      // 25 Sep is a Friday. S3 has Sundays off (27 Sep, 4 Oct); 28 Sep is a day off for everyone
      const off = { daysOff: [{ date: '2026-09-28', applies: 'All' }] };
      assert.deepEqual(taken(S('2026-09-25', 6, { staff: [person({ shift: 'S3' })], ...off }), SEP, OCT), [4, 2]);
      assert.deepEqual(taken(S('2026-09-25', 6, off), SEP, OCT), [5, 1]);
    });
    test('Poya days are skipped for office staff only', () => {
      const poya = [{ date: '2026-09-30' }];
      assert.deepEqual(taken(S('2026-09-29', 2, { poya, staff: [person({ category: 'Office' })] }), SEP, OCT), [1, 1]);
      assert.deepEqual(taken(S('2026-09-29', 2, { poya }), SEP, OCT), [2, 0]);
    });
    test('half days are kept', () => assert.deepEqual(taken(S('2026-09-30', 1.5), SEP, OCT), [1, 0.5]));
    test('only the days beyond the balance are no-pay, in the month they fall', () => {
      const s = S('2026-09-29', 4, { staff: [person({ category: 'Office' })], punches: fullMonth({ 29: [], 30: [] }).concat(fullMonth({ 1: [], 2: [] }, { ym: OCT })) });
      s.leave.push({ id: '901', date: '2026-03-02', days: 5 });                // 5 + 2 in September + 1 in October = 8
      assert.equal(pay(s, SEP).overLeave, 0);
      assert.equal(pay(s, SEP).bonus, 3000);
      assert.equal(pay(s, OCT).overLeave, 1);
      assert.equal(pay(s, OCT).noPay, 1400);
    });
    test('over New Year, each day comes off the balance of its own year', () => {
      const s = S('2026-12-30', 5);
      assert.deepEqual(taken(s, '2026-12', '2027-01'), [2, 3]);
      assert.equal(pay(s, '2026-12').leaveLeft, 22);
      assert.equal(pay(s, '2027-01').leaveLeft, 21);
    });
    test('leave longer than a month covers three months', () => assert.deepEqual(taken(S('2026-09-30', 33), SEP, OCT, '2026-11'), [1, 31, 1]));
  });
  test('each leave day is marked, and those beyond the balance are marked as no-pay', () => {
    const r = pay(state({ staff: [person({ category: 'Office' })], leave: [{ id: '901', date: date(29), days: 1 }, { id: '901', date: date(1), days: 1.5 }, { id: '901', date: '2026-02-02', days: 6 }, { id: '901', date: date(28), days: 1 }] }));
    const marks = r.days.filter(d => d.leave).map(d => [d.d, d.leave, d.leaveNoPay]);
    assert.deepEqual(marks, [[1, 1, 0], [2, 0.5, 0], [28, 1, 0.5], [29, 1, 1]]);
    assert.equal(r.overLeave, 1.5);
    assert.ok(!r.days[4].leave);
  });
  test('the balance is for one calendar year', () => {
    const r = pay(state({ punches: fullMonth(), leave: [{ id: '901', date: '2025-12-01', days: 24 }] }));
    assert.equal(r.leaveLeft, 24);
  });
});

describe('Loans, advances and pay changes', () => {
  const loan = o => ({ id: '901', amount: 30000, instalment: 5000, first: '2026-08', extra: '', ...o });
  const at = (l, ym) => { const x = E.computeLoans(state({ loans: [l] }), ym)[0]; return [x.deduct, x.after, x.status]; };

  test('example 13: 30,000 at 5,000 from August: September takes 5,000 and leaves 20,000', () => {
    const r = pay(state({ punches: fullMonth(), loans: [loan()] }));
    assert.equal(r.loan, 5000);
    assert.equal(r.loanBalance, 20000);
    assert.equal(r.net, 40000);
  });
  test('nothing is taken before the first month or after the loan is cleared', () => {
    assert.deepEqual(at(loan(), '2026-07'), [0, 30000, 'Active']);
    assert.deepEqual(at(loan(), '2026-08'), [5000, 25000, 'Active']);
    assert.deepEqual(at(loan(), '2027-01'), [5000, 0, 'Cleared']);
    assert.deepEqual(at(loan(), '2027-02'), [0, 0, 'Cleared']);
  });
  test('example 13: the last instalment is only what is left', () => {
    const l = loan({ amount: 12000 });
    assert.deepEqual(at(l, '2026-09'), [5000, 2000, 'Active']);
    assert.deepEqual(at(l, '2026-10'), [2000, 0, 'Cleared']);
    assert.deepEqual(at(l, '2026-11'), [0, 0, 'Cleared']);
  });
  test('money repaid outside payroll lowers the balance', () => {
    assert.deepEqual(at(loan({ extra: 10000 }), SEP), [5000, 10000, 'Active']);
  });

  test('example 14: September advances of 15,000 and 5,000, and one in August: 20,000', () => {
    const S = state({ punches: fullMonth(), advances: [{ id: '901', date: date(1), amount: 15000 }, { id: '901', date: date(30), amount: 5000 }, { id: '901', date: '2026-08-31', amount: 7000 }] });
    assert.equal(pay(S).advance, 20000);
    assert.equal(pay(S).net, 25000);
  });

  test('example 15: a change from October leaves September on the old basic', () => {
    const S = state({ salaryChanges: [{ id: '901', from: OCT, basic: 48000, allowance: '' }] });
    assert.equal(pay(S, SEP).basic, 42000);
    assert.equal(pay(S, SEP).dailyRate, 1400);
    assert.equal(pay(S, OCT).basic, 48000);
    assert.equal(pay(S, OCT).dailyRate, 1600);
    assert.equal(pay(S, '2027-01').basic, 48000);
  });
  describe('a blank allowance on a pay change means no change', () => {
    const at = (changes, ...months) => { const S = state({ staff: [person({ allowance: 1000 })], salaryChanges: changes.map(([from, basic, allowance]) => ({ id: '901', from, basic, allowance })) }); return months.map(ym => { const r = pay(S, ym); return [r.basic, r.allowance]; }); };
    const first = ['2026-07', 45000, 5000], second = ['2026-09', 50000, ''];
    test('it keeps the allowance from the pay change before', () => {
      const want = [[42000, 1000], [45000, 5000], [50000, 5000], [50000, 5000]];
      assert.deepEqual(at([first, second], '2026-06', '2026-08', SEP, OCT), want);
      assert.deepEqual(at([second, first], '2026-06', '2026-08', SEP, OCT), want);     // entered in the other order
    });
    test('with no earlier change it keeps the allowance on the Staff screen', () => assert.deepEqual(at([second], SEP), [[50000, 1000]]));
    test('0 removes the allowance, and a later blank keeps it removed', () => assert.deepEqual(at([first, ['2026-08', 46000, 0], second], '2026-07', '2026-08', SEP), [[45000, 5000], [46000, 0], [50000, 0]]));
    test('several blanks in a row keep the last amount', () => assert.deepEqual(at([first, second, [OCT, 52000, '']], OCT), [[52000, 5000]]));
    test('for two changes in the same month, the one entered last counts', () => assert.deepEqual(at([[SEP, 47000, 2000], [SEP, 48000, 3000]], SEP), [[48000, 3000]]));
  });
  test('the latest pay change in force wins, whatever order they were entered in', () => {
    const S = state({ salaryChanges: [{ id: '901', from: '2026-09', basic: 50000, allowance: 1500 }, { id: '901', from: '2026-07', basic: 45000, allowance: 1000 }] });
    assert.deepEqual([pay(S, '2026-08').basic, pay(S, '2026-08').allowance], [45000, 1000]);
    assert.deepEqual([pay(S, SEP).basic, pay(S, SEP).allowance], [50000, 1500]);
  });
});

describe('Totals', () => {
  test('locations add up to the company total', () => {
    const S = state({ staff: [person(), person({ id: '902', location: 'Shop 1', basic: 30000 })], punches: fullMonth().concat(fullMonth({}, { id: '902' })) });
    const R = E.computeMonth(S, SEP);
    assert.equal(R.totals.staff, 2);
    assert.equal(R.totals.net, 78000);
    assert.equal(R.byLocation.find(l => l.location === 'Factory').net, 45000);
    assert.equal(R.byLocation.find(l => l.location === 'Shop 1').net, 33000);
  });
  test('staff at a location that is no longer in the list still have a line of their own', () => {
    const S = state({ locations: ['Shop 1'], staff: [person(), person({ id: '902', location: 'Shop 1' }), person({ id: '903', location: '' })], punches: ['901', '902', '903'].flatMap(id => fullMonth({}, { id })) });
    const R = E.computeMonth(S, SEP);
    assert.deepEqual(R.byLocation.map(l => [l.location, l.staff]), [['Shop 1', 1], ['Factory', 1], ['', 1]]);
    assert.equal(R.byLocation.reduce((a, l) => a + l.net, 0), R.totals.net);
  });
  test('the year is twelve months, each the same as that month alone', () => {
    const S = state({ punches: fullMonth() }), Y = E.computeYear(S, '2026');
    assert.equal(Y.length, 12);
    assert.deepEqual(Y[8].totals, E.computeMonth(S, SEP).totals);
  });
});

/* ---------- reading fingerprint exports ---------- */
describe('parseStamp', () => {
  const day = 46287;                               // Excel's number for 22 September 2026
  for (const [name, input, want] of [
    ['Excel date serial', day + 29134 / 86400, '2026-09-22T08:05:34'],
    ['Excel date serial at midnight', day, '2026-09-22T00:00:00'],
    ['Excel date serial held as text', '46287.5', '2026-09-22T12:00:00'],
    ['day/month/year', '22/09/2026 08:05:34', '2026-09-22T08:05:34'],
    ['year-month-day, one-digit hour', '2026-09-22 8:05', '2026-09-22T08:05:00'],
    ['month name', '22-Sep-2026 08:05', '2026-09-22T08:05:00'],
    ['month name first', 'September 1, 2026 8:05 AM', '2026-09-01T08:05:00'],
    ['PM', '22/09/2026 7:10:05 PM', '2026-09-22T19:10:05'],
    ['12 PM is noon', '22/09/2026 12:15 PM', '2026-09-22T12:15:00'],
    ['12 AM is midnight', '22/09/2026 12:15 AM', '2026-09-22T00:15:00']
  ]) test(name, () => assert.equal(E.parseStamp(input), want));
  for (const bad of ['', null, 'hello', '22/09/2026', '22/09/2026 25:00', '40/09/2026 08:00', 12])
    test(`unreadable: ${JSON.stringify(bad)}`, () => assert.equal(E.parseStamp(bad), null));
});

describe('readPunchRows', () => {
  test('finds the columns from a header row with "No." and "Date/Time"', () => {
    const got = E.readPunchRows([['Date/Time', 'Name', 'Door', 'No.'], ['22/09/2026 08:05:34', 'Test Person', 'Main', '901'], [46287.75, 'Test Person', 'Main', 901]]);
    assert.deepEqual(got.punches, [['901', '2026-09-22T08:05:34'], ['901', '2026-09-22T18:00:00']]);
    assert.deepEqual(got.bad, []);
    assert.deepEqual({ ...got.names }, { 901: 'Test Person' });
  });
  test('reads plain ID and date rows with no header', () => {
    assert.deepEqual(E.readPunchRows([['901', '2026-09-22 8:05']]).punches, [['901', '2026-09-22T08:05:00']]);
  });
  test('reads a date and a time in separate columns', () => {
    assert.deepEqual(E.readPunchRows([['Dept', 'Name', 'No.', 'Date', 'Time'], ['X', 'Test Person', '901', '22/09/2026', '08:05']]).punches, [['901', '2026-09-22T08:05:00']]);
  });
  describe('date and time in separate Excel columns', () => {
    const head = ['Dept', 'Name', 'No.', 'Date', 'Time'], read = (...cells) => E.readPunchRows([head, ['X', 'Test Person', 901, ...cells]]).punches.map(p => p[1]);
    test('Excel date and Excel time', () => assert.deepEqual(read(46287, 29134 / 86400), ['2026-09-22T08:05:34']));
    test('Excel date and written time', () => { assert.deepEqual(read(46287, '08:05'), ['2026-09-22T08:05:00']); assert.deepEqual(read(46287, '7:05 PM'), ['2026-09-22T19:05:00']); });
    test('written date and Excel time', () => assert.deepEqual(read('22/09/2026', 0.75), ['2026-09-22T18:00:00']));
    test('a date that carries an empty 00:00:00', () => assert.deepEqual(read('2026-09-22 00:00:00', '08:05:34'), ['2026-09-22T08:05:34']));
    test('exactly midnight', () => assert.deepEqual(read(46287, 0), ['2026-09-22T00:00:00']));
    test('the Time column may be anywhere', () => assert.deepEqual(E.readPunchRows([['Time', 'Date', 'Door', 'No.'], [0.75, 46287, 'Main', 901]]).punches, [['901', '2026-09-22T18:00:00']]));
    test('three columns with no header', () => assert.deepEqual(E.readPunchRows([[901, 46287, 0.75]]).punches, [['901', '2026-09-22T18:00:00']]));
    test('one column with both is not disturbed by the next column', () => assert.deepEqual(E.readPunchRows([['Dept', 'Name', 'No.', 'Date/Time', 'Status'], ['X', 'A', 901, 46287.75, 0.5], ['X', 'A', 901, 46288.75, 'In']]).punches.map(p => p[1]), ['2026-09-22T18:00:00', '2026-09-23T18:00:00']));
  });
  test('reports rows with no ID or an unreadable date, and keeps the rest', () => {
    const got = E.readPunchRows([['Dept', 'Name', 'No.', 'Date/Time'], ['X', 'A', '', '22/09/2026 08:05'], ['X', 'B', '902', 'not a date'], ['', '', '', ''], ['X', 'C', '903', '22/09/2026 08:07']]);
    assert.deepEqual(got.bad, [2, 3]);             // row numbers as seen in the spreadsheet; the empty row is ignored
    assert.deepEqual(got.punches, [['903', '2026-09-22T08:07:00']]);
  });
  const stamps = (...dates) => E.readPunchRows(dates.map(d => ['901', d])).punches.map(p => p[1].slice(0, 10));
  test('day first is the normal reading', () => assert.deepEqual(stamps('01/09/2026 08:55', '12/09/2026 08:55', '13/09/2026 08:55'), ['2026-09-01', '2026-09-12', '2026-09-13']));
  test('day first is assumed when nothing in the file can tell', () => assert.deepEqual(stamps('01/09/2026 08:55', '02/09/2026 08:55'), ['2026-09-01', '2026-09-02']));
  test('one date that can only be month first makes the whole file month first', () => assert.deepEqual(stamps('9/1/2026 08:55', '9/12/2026 08:55', '9/13/2026 08:55'), ['2026-09-01', '2026-09-12', '2026-09-13']));
  test('a file with both kinds keeps day first for the unclear dates', () => assert.deepEqual(stamps('01/09/2026 08:55', '13/09/2026 08:55', '9/14/2026 08:55'), ['2026-09-01', '2026-09-13', '2026-09-14']));
  test('treats 0901 and 901.0 as staff 901', () => {
    assert.deepEqual(E.readPunchRows([['0901', '2026-09-22 8:05'], ['901.0', '2026-09-22 9:05']]).punches.map(p => p[0]), ['901', '901']);
  });
});
