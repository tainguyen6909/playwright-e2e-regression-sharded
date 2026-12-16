import { test, expect, ROLE_STATES, uniqueTag } from './fixtures.js';

test.describe('RBAC Permissions', () => {
  test.describe('Viewer role', () => {
    test.use({ storageState: ROLE_STATES.viewer });

    test('renders read-only UI and blocks mutation APIs with 403', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByTestId('role-badge')).toHaveText('viewer');
      await expect(page.getByRole('button', { name: 'Create PR' })).toBeHidden();
      await expect(page.getByRole('heading', { name: 'Vendor Management' })).toBeHidden();

      await page.getByLabel('Search').fill('PR-SEED');
      const seedRow = page.locator('#pr-tbody tr', { hasText: 'PR-SEED-001' });
      await expect(seedRow).toBeVisible();
      await expect(seedRow.getByRole('button', { name: 'Edit' })).toBeHidden();
      await expect(seedRow.getByRole('button', { name: 'Submit' })).toBeHidden();
      await expect(seedRow.getByRole('button', { name: 'Delete' })).toBeHidden();
      await expect(seedRow.getByRole('button', { name: 'Audit' })).toBeVisible();

      const createPrRes = await page.request.post('/api/purchase-requests', {
        data: { title: 'Viewer Blocked', vendor_id: 1, amount_cents: 1000, justification: 'nope' },
      });
      expect(createPrRes.status()).toBe(403);

      const createVendorRes = await page.request.post('/api/vendors', {
        data: { code: 'V-VIEWER', name: 'Blocked' },
      });
      expect(createVendorRes.status()).toBe(403);
    });
  });

  test.describe('Manager role', () => {
    test.use({ storageState: ROLE_STATES.manager });

    test('blocks vendor admin mutations and approvals over $10,000 with 403', async ({
      page,
    }, testInfo) => {
      const tag = uniqueTag(testInfo);
      await page.goto('/');
      await expect(page.getByTestId('role-badge')).toHaveText('manager');
      await expect(page.getByRole('heading', { name: 'Vendor Management' })).toBeHidden();

      const vendorRes = await page.request.post('/api/vendors', {
        data: { code: `V-${tag}`, name: 'Blocked Vendor' },
      });
      expect(vendorRes.status()).toBe(403);

      const createSection = page.getByRole('region', { name: 'New Purchase Request' });
      await createSection.getByLabel('Title').fill(`${tag} High Value Request`);
      await createSection.getByLabel('Amount (USD)').fill('15000.00');
      await createSection.getByLabel('Justification').fill('Enterprise hardware');
      await createSection.getByRole('button', { name: 'Create PR' }).click();

      await page.getByLabel('Search').fill(tag);
      const row = page.locator('#pr-tbody tr', { hasText: tag });
      await expect(row).toBeVisible();
      const prId = await row.getAttribute('data-pr-id');

      await row.getByRole('button', { name: 'Submit' }).click();
      await expect(row).toContainText('pending_approval');
      await expect(row.getByRole('button', { name: 'Approve' })).toBeHidden();
      await expect(row.getByRole('button', { name: 'Reject' })).toBeHidden();

      const approveRes = await page.request.post(`/api/purchase-requests/${prId}/approve`);
      expect(approveRes.status()).toBe(403);
    });

    test('allows manager to create, submit, and approve PRs up to $10,000', async ({
      page,
    }, testInfo) => {
      const tag = uniqueTag(testInfo);
      await page.goto('/');

      const createSection = page.getByRole('region', { name: 'New Purchase Request' });
      await createSection.getByLabel('Title').fill(`${tag} Standard Cluster`);
      await createSection.getByLabel('Amount (USD)').fill('8500.00');
      await createSection.getByLabel('Justification').fill('Quarterly compute growth');
      await createSection.getByRole('button', { name: 'Create PR' }).click();

      await page.getByLabel('Search').fill(tag);
      const row = page.locator('#pr-tbody tr', { hasText: tag });
      await expect(row).toContainText('draft');

      await row.getByRole('button', { name: 'Submit' }).click();
      await expect(row).toContainText('pending_approval');

      await row.getByRole('button', { name: 'Approve' }).click();
      await expect(row).toContainText('approved');
    });
  });

  test.describe('Admin role', () => {
    test.use({ storageState: ROLE_STATES.admin });

    test('allows admin to approve PRs over $10,000 and delete draft PRs', async ({
      page,
    }, testInfo) => {
      const tag = uniqueTag(testInfo);
      await page.goto('/');
      await expect(page.getByTestId('role-badge')).toHaveText('admin');

      const createSection = page.getByRole('region', { name: 'New Purchase Request' });
      await createSection.getByLabel('Title').fill(`${tag} Executive Spend`);
      await createSection.getByLabel('Amount (USD)').fill('15000.00');
      await createSection.getByLabel('Justification').fill('Annual platform commitment');
      await createSection.getByRole('button', { name: 'Create PR' }).click();

      await page.getByLabel('Search').fill(`${tag} Executive Spend`);
      const highRow = page.locator('#pr-tbody tr', { hasText: `${tag} Executive Spend` });
      await expect(highRow).toBeVisible();
      await highRow.getByRole('button', { name: 'Submit' }).click();
      await expect(highRow).toContainText('pending_approval');
      await highRow.getByRole('button', { name: 'Approve' }).click();
      await expect(highRow).toContainText('approved');

      await createSection.getByLabel('Title').fill(`${tag} Disposable Draft`);
      await createSection.getByLabel('Amount (USD)').fill('450.00');
      await createSection.getByLabel('Justification').fill('Temporary check');
      await createSection.getByRole('button', { name: 'Create PR' }).click();

      await page.getByLabel('Search').fill(`${tag} Disposable Draft`);
      const draftRow = page.locator('#pr-tbody tr', { hasText: `${tag} Disposable Draft` });
      await expect(draftRow).toContainText('draft');
      await draftRow.getByRole('button', { name: 'Delete' }).click();
      await expect(draftRow).toBeHidden();
    });
  });
});
