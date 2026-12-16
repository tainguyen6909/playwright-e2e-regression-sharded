import { test, expect, ROLE_STATES, uniqueTag } from './fixtures.js';

test.describe('Vendors and Audit Trail', () => {
  test.use({ storageState: ROLE_STATES.admin });

  test('creates a new vendor and exposes it in the Create PR vendor dropdown', async ({
    page,
  }, testInfo) => {
    const tag = uniqueTag(testInfo);
    const code = `V-${tag}`;
    const name = `Vendor ${tag}`;
    await page.goto('/');

    await page.getByLabel('Vendor Code').fill(code);
    await page.getByLabel('Vendor Name').fill(name);
    await page.getByRole('button', { name: 'Add Vendor' }).click();

    const vendorRow = page.locator('#vendors-tbody tr', { hasText: code });
    await expect(vendorRow).toContainText(name);
    await expect(vendorRow).toContainText('active');

    await expect(page.locator('#pr-vendor option', { hasText: code })).toHaveCount(1);
  });

  test('archives vendor, blocks new PRs with 409, and preserves existing PR vendor link', async ({
    page,
  }, testInfo) => {
    const tag = uniqueTag(testInfo);
    const code = `VA-${tag}`;
    const name = `Archive Co ${tag}`;
    await page.goto('/');

    await page.getByLabel('Vendor Code').fill(code);
    await page.getByLabel('Vendor Name').fill(name);
    await page.getByRole('button', { name: 'Add Vendor' }).click();

    const vendorRow = page.locator('#vendors-tbody tr', { hasText: code });
    await expect(vendorRow).toBeVisible();

    const vendorOption = page.locator('#pr-vendor option', { hasText: code });
    await expect(vendorOption).toHaveCount(1);
    const vendorId = await vendorOption.getAttribute('value');

    const createSection = page.getByRole('region', { name: 'New Purchase Request' });
    await createSection.getByLabel('Title').fill(`${tag} Locked Vendor PR`);
    await createSection.getByLabel('Vendor').selectOption(vendorId);
    await createSection.getByLabel('Amount (USD)').fill('600.00');
    await createSection.getByLabel('Justification').fill('Pre-archive contract');
    await createSection.getByRole('button', { name: 'Create PR' }).click();

    await page.getByLabel('Search').fill(tag);
    const prRow = page.locator('#pr-tbody tr', { hasText: `${tag} Locked Vendor PR` });
    await expect(prRow).toContainText(code);

    await vendorRow.getByRole('button', { name: 'Archive' }).click();
    await expect(vendorRow).toContainText('archived');
    await expect(page.locator('#pr-vendor option', { hasText: code })).toHaveCount(0);

    const blockedRes = await page.request.post('/api/purchase-requests', {
      data: {
        title: `${tag} Should Fail`,
        vendor_id: Number(vendorId),
        amount_cents: 5000,
        justification: 'archived check',
      },
    });
    expect(blockedRes.status()).toBe(409);

    await expect(prRow).toContainText(`${name} (${code})`);
  });

  test('records full ordered audit chain CREATE -> EDIT -> SUBMIT -> APPROVE', async ({
    page,
  }, testInfo) => {
    const tag = uniqueTag(testInfo);
    await page.goto('/');

    const createSection = page.getByRole('region', { name: 'New Purchase Request' });
    await createSection.getByLabel('Title').fill(`${tag} Chain Draft`);
    await createSection.getByLabel('Amount (USD)').fill('950.00');
    await createSection.getByLabel('Justification').fill('Audit sequence check');
    await createSection.getByRole('button', { name: 'Create PR' }).click();

    await page.getByLabel('Search').fill(tag);
    const row = page.locator('#pr-tbody tr', { hasText: tag });
    await expect(row).toBeVisible();

    await row.getByRole('button', { name: 'Edit' }).click();
    const editDialog = page.getByRole('dialog', { name: 'Edit Purchase Request' });
    await editDialog.getByLabel('Title').fill(`${tag} Chain Edited`);
    await editDialog.getByRole('button', { name: 'Save Changes' }).click();
    await expect(editDialog).toBeHidden();

    await row.getByRole('button', { name: 'Submit' }).click();
    await expect(row).toContainText('pending_approval');

    await row.getByRole('button', { name: 'Approve' }).click();
    await expect(row).toContainText('approved');

    await row.getByRole('button', { name: 'Audit' }).click();
    const auditDialog = page.getByRole('dialog', { name: /Audit Trail/ });
    const entries = auditDialog.locator('#audit-list li');
    await expect(entries).toHaveCount(4);
    await expect(entries.nth(0)).toContainText('CREATE');
    await expect(entries.nth(1)).toContainText('EDIT');
    await expect(entries.nth(2)).toContainText('SUBMIT');
    await expect(entries.nth(3)).toContainText('APPROVE');
  });
});
