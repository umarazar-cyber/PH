# Tests for the payroll app

These tests check that the app still works and still pays people by the agreed rules. They use invented staff and a pretend database. They never touch the real one, and they can't change anyone's pay.

There are two sets:

- **Pay rule tests** (`engine.test.js`) check the sums: lateness, overtime, leave, loans and so on. They take about a second.
- **Screen tests** (`app.spec.js`) open the real pages in a hidden browser and click through them like a person would. They take under a minute.

## The easy way: let GitHub run them

Both sets run by themselves each time the code changes.

1. Open the repository on GitHub and click **Actions** at the top.
2. Click **Tests** in the list on the left.
3. The newest run is first. A green tick means everything passed. A red cross means something failed: click it, then click the job with the red cross to see which test.

A red cross does not take the website down or stop it updating. It is a warning to look before relying on that version.

## Running them on your own computer

You need [Node.js](https://nodejs.org) version 22 or newer. Open a terminal in the main folder of the app (the one with `index.html` in it).

Pay rule tests need nothing else:

```bash
node --test tests/engine.test.js
```

The screen tests need a one-time set-up, which downloads a test browser:

```bash
cd tests
npm ci
npx playwright install chromium
```

After that, from the `tests` folder:

```bash
npm run test:screens
```

Or both sets together:

```bash
npm test
```

## If a test fails

The message names the test and shows the value it expected and the value it got. Either the app has a mistake, or a pay rule was changed on purpose. Only change an expected value when the owner has agreed to the new rule, and update `CLAUDE.md` at the same time.

## What each file is for

| File | Purpose |
|---|---|
| `engine.test.js` | Pay rule tests |
| `app.spec.js` | Screen tests |
| `fake-db.js` | The pretend database used by the screen tests |
| `playwright.config.js` | Settings for the screen tests |
| `package.json`, `package-lock.json` | The tools the screen tests need. The website does not use them. |

Never put real staff names, salaries, punches, passwords or keys in this folder: the repository is public.
