'use strict';
const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({
  testDir: __dirname,
  testMatch: 'app.spec.js',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  timeout: 30000,
  reporter: 'list',
  use: { browserName: 'chromium', viewport: { width: 1300, height: 900 }, trace: 'off' }
});
