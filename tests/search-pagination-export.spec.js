import fs from 'node:fs';
import { test, expect, ROLE_STATES, uniqueTag } from './fixtures.js';

test.describe('Search, Pagination, CSV Export, and Security Resilience', () => {
  test.use({ storageState: ROLE_STATES.admin });

  test('filters accurately by search query and status', async ({ page }, testInfo) => {
    const tag = uniqueTag(testInfo);
    await page.goto('/');

    const createSection = page.getByRole('region', { name: 'New Purchase Request' });
    await createSection.getByLabel('Title').fill(`${tag} Alpha Draft`);
    await createSection.getByLabel('Amount (USD)').fill('300.00');
    await createSection.getByLabel('Justification').fill('Draft item');
    await createSection.getByRole('button', { name: 'Create PR' }).click();
    await expect(page.locator('#pr-tbody tr', { hasText: `${tag} Alpha Draft` })).toBeVisible();

    await createSection.getByLabel('Title').fill(`${tag} Beta Pending`);
    await createSection.getByLabel('Amount (USD)').fill('400.00');
    await createSection.getByLabel('Justification').fill('Pending item');
    await createSection.getByRole('button', { name: 'Create PR' }).click();
    await expect(page.locator('#pr-tbody tr', { hasText: `${tag} Beta Pending` })).toBeVisible();

    await page.getByLabel('Search').fill(tag);
    await expect(page.locator('#pr-tbody tr')).toHaveCount(2);

    const betaRow = page.locator('#pr-tbody tr', { hasText: `${tag} Beta Pending` });
    await betaRow.getByRole('button', { name: 'Submit' }).click();
    await expect(betaRow).toContainText('pending_approval');

    await page.getByLabel('Status').selectOption('pending_approval');
    await expect(page.locator('#pr-tbody tr')).toHaveCount(1);
    await expect(page.locator('#pr-tbody tr').first()).toContainText(`${tag} Beta Pending`);

    await page.getByLabel('Status').selectOption('draft');
    await expect(page.locator('#pr-tbody tr')).toHaveCount(1);
    await expect(page.locator('#pr-tbody tr').first()).toContainText(`${tag} Alpha Draft`);
  });

  test('paginates tagged results cleanly with server-side pageSize=2', async ({
    page,
  }, testInfo) => {
    const tag = uniqueTag(testInfo);
    await page.goto('/');

    const createSection = page.getByRole('region', { name: 'New Purchase Request' });
    for (const label of ['One', 'Two', 'Three']) {
      await createSection.getByLabel('Title').fill(`${tag} Page ${label}`);
      await createSection.getByLabel('Amount (USD)').fill('100.00');
      await createSection.getByLabel('Justification').fill('Pagination test');
      await createSection.getByRole('button', { name: 'Create PR' }).click();
      await expect(page.locator('#pr-tbody tr', { hasText: `${tag} Page ${label}` })).toBeVisible();
    }

    await page.getByLabel('Search').fill(tag);
    await expect(page.locator('#pr-tbody tr')).toHaveCount(3);

    await page.getByLabel('Page size').selectOption('2');
    await expect(page.locator('#pr-tbody tr')).toHaveCount(2);
    await expect(page.locator('#page-indicator')).toContainText('Page 1 of 2');

    await page.getByRole('button', { name: 'Next' }).click();
    await expect(page.locator('#pr-tbody tr')).toHaveCount(1);
    await expect(page.locator('#page-indicator')).toContainText('Page 2 of 2');

    await page.getByRole('button', { name: 'Prev' }).click();
    await expect(page.locator('#pr-tbody tr')).toHaveCount(2);
  });

  test('exports filtered CSV and neutralizes formula injection prefixes', async ({
    page,
  }, testInfo) => {
    const tag = uniqueTag(testInfo);
    await page.goto('/');

    const createSection = page.getByRole('region', { name: 'New Purchase Request' });
    await createSection.getByLabel('Title').fill(`=${tag} FormulaTitle`);
    await createSection.getByLabel('Amount (USD)').fill('550.00');
    await createSection.getByLabel('Justification').fill('CSV check');
    await createSection.getByRole('button', { name: 'Create PR' }).click();

    await page.getByLabel('Search').fill(tag);
    await expect(page.locator('#pr-tbody tr')).toHaveCount(1);

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Export CSV' }).click();
    const download = await downloadPromise;
    const filePath = await download.path();
    const csvText = fs.readFileSync(filePath, 'utf8');

    expect(csvText).toContain(`"'=${tag} FormulaTitle"`);
    expect(csvText).not.toContain('PR-SEED-001');

    for (const prefix of ['+', '-', '@']) {
      const apiRes = await page.request.post('/api/purchase-requests', {
        data: {
          title: `${prefix}${tag}-CELL`,
          vendor_id: 1,
          amount_cents: 1000,
          justification: 'formula prefix test',
          tag,
        },
      });
      expect(apiRes.status()).toBe(201);
    }

    const csvApiRes = await page.request.get(`/api/purchase-requests/export.csv?q=${tag}`);
    expect(csvApiRes.status()).toBe(200);
    const fullCsv = await csvApiRes.text();
    expect(fullCsv).toContain(`"'+${tag}-CELL"`);
    expect(fullCsv).toContain(`"'-${tag}-CELL"`);
    expect(fullCsv).toContain(`"'@${tag}-CELL"`);
  });

  test('resists SQLi search, renders XSS inertly under strict CSP, and rejects >16KB bodies with 413', async ({
    page,
  }, testInfo) => {
    const tag = uniqueTag(testInfo);
    const docRes = await page.goto('/');
    const csp = docRes.headers()['content-security-policy'];
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");

    const sqliQuery = "' OR 1=1 --";
    await page.getByLabel('Search').fill(sqliQuery);
    await expect(page.getByText('No matching purchase requests.')).toBeVisible();

    const sqliApi = await page.request.get(
      `/api/purchase-requests?q=${encodeURIComponent(sqliQuery)}`
    );
    expect(sqliApi.status()).toBe(200);
    const sqliJson = await sqliApi.json();
    expect(sqliJson.items).toHaveLength(0);

    const createSection = page.getByRole('region', { name: 'New Purchase Request' });
    const xssTitle = `${tag} <img src=x onerror=window.__xss=1>`;
    await createSection.getByLabel('Title').fill(xssTitle);
    await createSection.getByLabel('Amount (USD)').fill('220.00');
    await createSection.getByLabel('Justification').fill('XSS resilience');
    await createSection.getByRole('button', { name: 'Create PR' }).click();

    await page.getByLabel('Search').fill(tag);
    const xssRow = page.locator('#pr-tbody tr', { hasText: xssTitle });
    await expect(xssRow).toBeVisible();
    const xssFlag = await page.evaluate(() => window.__xss);
    expect(xssFlag).toBeUndefined();

    const oversizedRes = await page.request.post('/api/purchase-requests', {
      data: { title: 'X'.repeat(17000) },
    });
    expect(oversizedRes.status()).toBe(413);

    const nullBodyChecks = [
      ['POST', '/api/auth/login'],
      ['POST', '/api/vendors'],
      ['POST', '/api/purchase-requests'],
      ['PATCH', '/api/purchase-requests/1'],
      ['POST', '/api/purchase-requests/1/reject'],
    ];
    for (const [method, endpoint] of nullBodyChecks) {
      const res = await page.request.fetch(endpoint, {
        method,
        headers: { 'content-type': 'application/json' },
        data: 'null',
      });
      expect(res.status()).toBe(400);
    }
  });
});
