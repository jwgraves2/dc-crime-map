import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir:'./test',
  testMatch:'live.spec.ts',
  timeout:75000,
  expect:{timeout:17000},
  fullyParallel:false,
  workers:1,
  reporter:'list',
  use:{
    baseURL:process.env.EXPLORER_URL??'http://127.0.0.1:8787',
    trace:'retain-on-failure',
    launchOptions:{args:['--enable-unsafe-swiftshader']},
  },
  projects:[
    {name:'desktop Chromium',use:{...devices['Desktop Chrome']}},
    {name:'iPhone-sized WebKit',use:{...devices['iPhone 13'],launchOptions:{}}},
  ],
});
