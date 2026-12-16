import { test, expect, CREDENTIALS } from './fixtures.js';

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('Authentication and Session Isolation', () => {
  test('blocks unauthenticated API requests with 401 and shows alert on invalid login', async ({
    page,
  }) => {
    for (const endpoint of ['/api/purchase-requests', '/api/vendors', '/api/audit-logs']) {
      const res = await page.request.get(endpoint);
      expect(res.status()).toBe(401);
    }

    await page.goto('/');
    await page.getByLabel('Email').fill(CREDENTIALS.admin.email);
    await page.getByLabel('Password').fill('WrongPassword-000');
    await page.getByRole('button', { name: 'Sign in' }).click();

    const alert = page.getByRole('alert').first();
    await expect(alert).toBeVisible();
    await expect(alert).toContainText('Invalid email or password');
  });

  test('signs in validly, shows role badge, and persists session across reload', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByLabel('Email').fill(CREDENTIALS.admin.email);
    await page.getByLabel('Password').fill(CREDENTIALS.admin.password);
    await page.getByRole('button', { name: 'Sign in' }).click();

    await expect(page.getByTestId('role-badge')).toHaveText('admin');
    await expect(page.getByRole('heading', { name: 'Procurement Portal' })).toBeVisible();

    await page.reload();
    await expect(page.getByTestId('role-badge')).toHaveText('admin');
    await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  });

  test('invalidates current session on sign out without affecting sibling sessions', async ({
    browser,
  }, testInfo) => {
    const baseURL = testInfo.project.use.baseURL;
    const contextA = await browser.newContext({ baseURL });
    const contextB = await browser.newContext({ baseURL });

    try {
      const pageA = await contextA.newPage();
      const pageB = await contextB.newPage();

      for (const page of [pageA, pageB]) {
        await page.goto('/');
        await page.getByLabel('Email').fill(CREDENTIALS.admin.email);
        await page.getByLabel('Password').fill(CREDENTIALS.admin.password);
        await page.getByRole('button', { name: 'Sign in' }).click();
        await expect(page.getByTestId('role-badge')).toHaveText('admin');
      }

      await pageA.getByRole('button', { name: 'Sign out' }).click();
      await expect(pageA.getByRole('button', { name: 'Sign in' })).toBeVisible();

      const resA = await contextA.request.get('/api/purchase-requests');
      expect(resA.status()).toBe(401);

      const resB = await contextB.request.get('/api/purchase-requests');
      expect(resB.status()).toBe(200);
      await pageB.reload();
      await expect(pageB.getByTestId('role-badge')).toHaveText('admin');
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });
});
