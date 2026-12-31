# USA PLASTIC payroll

A payroll web app for USA PLASTIC, a plastic household-goods manufacturer in Sri Lanka with about 100 staff across a factory, two shops and a warehouse. The owner is not a programmer: explain changes in plain language and give click-by-click steps for anything they must do themselves (GitHub, Supabase).

## How it is built

Plain HTML, CSS and JavaScript. No build step, no framework, no package.json. Do not add one.

| File | Purpose |
|---|---|
| `index.html` | Page shell and all CSS. Loads SheetJS (cdnjs) and supabase-js (jsDelivr), then the scripts below in this order. |
| `config.js` | Supabase project URL and publishable key. The key is meant to be public; never put a secret or service_role key in this repository. |
| `engine.js` | All pay rules as pure functions (`computeMonth`, `computeYear`, `computeLoans`, punch-file parsing). No DOM, no storage. Runs in Node for testing. |
| `db.js` | Supabase link: sign-in, load, and saving only the rows that changed. Defines `window.PayrollDB`. |
| `app.js` | Screens and events. Holds one state object `S` and re-renders the current screen after every change. |

Hosting: GitHub Pages serves the `main` branch root at `https://umarazar-cyber.github.io/PH/`. Merging to `main` updates the live site within a couple of minutes. The repository is public, so never commit staff names, salaries, punches or any other real data.

## Data

Everything is stored in Supabase (Postgres). The schema was created by hand in the Supabase SQL Editor; this repository cannot change the database. If a change needs a new table or column, write the SQL and tell the owner to paste it into the SQL Editor.

Access rules: every table has row level security. A signed-in user can read and write only if their user id is in `public.app_users` (checked by `public.is_payroll_user()`). New users are created in Supabase under Authentication, then inserted into `app_users`.

App state field to table mapping (see `LISTS` in `db.js` for column names):

| State | Table | Key |
|---|---|---|
| `settings` + `locations` | `settings` (one row, `data` jsonb) | `id = 1` |
| `shifts` | `shifts` | `code` |
| `staff` | `staff` | `id` (text, same as the fingerprint machine's number) |
| `punches` (`[staffId, 'YYYY-MM-DDTHH:MM:SS']`) | `punches` | `staff_id, punched_at` |
| `daysOff` | `days_off` | uuid `id` |
| `poya` | `poya_days` | uuid |
| `earlyDays` | `early_days` | uuid |
| `lateApprovals` | `late_approvals` | uuid |
| `leave` | `leave_taken` | uuid |
| `advances` | `advances` | uuid |
| `adjustments` | `adjustments` | uuid |
| `loans` | `loans` | uuid |
| `salaryChanges` | `salary_changes` | uuid |

Notes:
- `punched_at` is a timestamp without time zone: local time exactly as the machine recorded it. Never convert time zones.
- Punches are loaded one month at a time (`ensureMonths` in `app.js`); the Year screen loads all twelve. Supabase returns at most 1000 rows per request, so reads page with `.range()`.
- List rows carry `_id` in the app, which is the table's uuid `id`.
- If `window.PayrollDB` is missing (no config), the app falls back to browser-only storage. Keep that path working; it is used for previews.

## Pay rules

These were agreed with the owner one by one. Do not change any of them unless the owner asks. All amounts are LKR. Rates live in `settings` and are editable on the "Rates and shifts" screen.

Month and rates
- Daily rate = basic salary ÷ 30, for every calculation, whatever the month's length.
- EPF and ETF are not calculated. Do not add them back.
- APIT (income tax) is not calculated; it is entered as an "other deduction" adjustment.

Shifts
- S1 9:00–19:00, S2 9:00–19:30, S3 7:30–16:30, S4 7:30–18:00, S5 9:00–18:00.

Attendance (from fingerprint punches)
- First punch of the day is "in", last is "out". Any punch makes the day "present". Exactly one punch is flagged "Missing punch" and earns no overtime.
- Required working days = days in the month − that person's paid days off.
- Absent days = required days − days present on working days − annual leave taken, plus one day for each "under half day".
- An adjustment can override absent days for a month.

Days off
- The "Days off" list gives paid days off. "Applies to" is All, a location, Office, Company, or one staff ID. The owner marks 2 Sundays off each month.
- Poya days are a day off for Office staff only.
- Shifts with the Sunday/Poya rule "off" (S3 and S5) have every Sunday and Poya day off.

Overtime
- 150 per hour.
- Counted in whole 30-minute blocks after the shift ends (10 min = 0, 45 min = 0.5 h, 80 min = 1 h).
- Arriving before the shift starts counts as overtime only on dates listed under "Called in early" for that location or All.
- Sundays and Poya days: S1, S2 and S4 work 5 hours from their normal start time, and time after that is overtime. S3 and S5 are off, and if they come in, all hours worked are overtime.

Lateness
- Up to 15 minutes late is ignored.
- Beyond that, if not informed in advance: charged in 30-minute blocks after the grace (16–45 min = 30, 46–75 = 60, 76–105 = 90).
- If informed in advance (listed under "Informed late arrivals"): no charge; the lateness counts toward short leave instead.
- Deduction = minutes charged ÷ 60 × daily rate ÷ the shift's normal hours.

Short leave and half day
- Time short = minutes left before the shift end, plus informed lateness.
- Up to 120 minutes short = short leave.
- More than that but at least half the shift's hours worked = half day.
- Less than half the shift's hours worked = "under half day" = no pay for the whole day.
- Each month 2 short leaves and 1 half day are free (no pay or bonus effect), counted in date order. Extra ones are deducted like lateness, for the exact minutes short.

Annual leave
- Office staff 8 days, company staff 24 days, per calendar year.
- Leave within the balance is paid and does not affect the leave bonus. Leave beyond the balance is no-pay.

Leave bonus
- 3,000 for everyone with zero no-pay days in the month (no-pay days = absent days + leave beyond the balance). Late deductions alone do not remove it.

Advances and loans
- A salary advance is deducted in full from the month it was paid in.
- A loan instalment is deducted every month from its first deduction month until the balance is zero; the last instalment is only what is left.

Pay
- Gross = basic + fixed allowance + shift allowance + overtime pay + incentive + leave bonus − no-pay deduction − late deduction.
- No-pay deduction = no-pay days × daily rate, rounded.
- Net = gross − loan instalment − salary advance − other deductions.
- A pay change applies from its "from month"; earlier months keep the old salary.

## Rules added later

The owner has accepted these.

- All of a day's punches within 5 minutes count as one punch.
- Late charge on a day with only one punch:
  - If the punch is before the midpoint of that day's shift (start + half the shift's hours, using the 5-hour day on Sundays and Poya days), it is the arrival. If it is later than the grace period, lateness is charged exactly as on a normal day (30-minute blocks after the 15-minute grace), unless the lateness was informed or it is the person's day off.
  - If the punch is at or after the midpoint, it is a leaving punch: no late charge.
  - The day is still flagged "Missing punch", still counts as present, and still earns no overtime and no short leave or half day.
  - Punches that all fall within 5 minutes count as one punch, and this rule then applies to that one punch.
- Annual leave of more than one day runs on from its first day, skipping the person's days off, and each day counts in the month and year it falls in.
- A pay change with the allowance left blank keeps the current allowance; 0 removes it.
- A punch before 5:00 am belongs to the day before.
- Staff marked inactive still appear in months where they have punches.
- The no-pay cut is never more than the basic salary.

## Working on this code

- Put rule changes in `engine.js` and keep it free of DOM and storage code so it stays testable with `node`.
- After changing a rule, check it with a small Node script that calls `computeMonth` on a hand-worked example, and tell the owner the example and the result.
- Screens are functions in the `V` object in `app.js`; the simple editable lists are described by `LISTS`. To add a field to a list, update `LISTS` in both `app.js` and `db.js`, and give the owner the SQL for the new column.
- The page must stay usable on a phone (no sideways page scroll) and in light and dark themes; all colours come from the CSS variables at the top of `index.html`.
- `alert`, `confirm` and `prompt` are not used. Destructive actions use a "click again to confirm" button or an Undo toast.
- Not built yet: printing payslips, downloading reports as files.
