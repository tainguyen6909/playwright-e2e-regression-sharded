import fs from 'node:fs';
import { test as setup, expect } from '@playwright/test';
import { CREDENTIALS, ROLE_STATES } from './fixtures.js';

for (const [role, creds] of Object.entries(CREDENTIALS)) {
  setup(`authenticate ${role} role`, async ({ browser }, testInfo) => {
    fs.mkdirSync('playwright/.auth', { recursive: true });
    const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
    try {
      const page = await context.newPage();
      await page.goto('/');
      await page.getByLabel('Email').fill(creds.email);
      await page.getByLabel('Password').fill(creds.password);
      await page.getByRole('button', { name: 'Sign in' }).click();

      await expect(page.getByTestId('role-badge')).toHaveText(role);
      await context.storageState({ path: ROLE_STATES[role] });
    } finally {
      await context.close();
    }
  });
}
