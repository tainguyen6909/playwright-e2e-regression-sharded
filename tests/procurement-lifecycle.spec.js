import { test, expect, ROLE_STATES, uniqueTag } from './fixtures.js';

test.describe('Procurement Lifecycle', () => {
  test.use({ storageState: ROLE_STATES.manager });

  test('creates draft PR, logs CREATE audit, and persists across reload', async ({
    page,
  }, testInfo) => {
    const tag = uniqueTag(testInfo);
    await page.goto('/');

    const createSection = page.getByRole('region', { name: 'New Purchase Request' });
    await createSection.getByLabel('Title').fill(`${tag} Rack Upgrade`);
    await createSection.getByLabel('Amount (USD)').fill('4200.00');
    await createSection.getByLabel('Justification').fill('Core switch capacity');
    await createSection.getByRole('button', { name: 'Create PR' }).click();

    await page.getByLabel('Search').fill(tag);
    const row = page.locator('#pr-tbody tr', { hasText: `${tag} Rack Upgrade` });
    await expect(row).toContainText('draft');
    await expect(row).toContainText('$4,200.00');

    await row.getByRole('button', { name: 'Audit' }).click();
    const auditDialog = page.getByRole('dialog', { name: /Audit Trail/ });
    await expect(auditDialog).toBeVisible();
    await expect(auditDialog).toContainText('CREATE');
    await auditDialog.getByRole('button', { name: 'Close' }).click();
    await expect(auditDialog).toBeHidden();

    await page.reload();
    await page.getByLabel('Search').fill(tag);
    await expect(page.locator('#pr-tbody tr', { hasText: `${tag} Rack Upgrade` })).toContainText(
      'draft'
    );
  });

  test('shows 422 alert on invalid PR payload and recovers on valid submit', async ({
    page,
  }, testInfo) => {
    const tag = uniqueTag(testInfo);
    await page.goto('/');

    const createSection = page.getByRole('region', { name: 'New Purchase Request' });
    await createSection.getByLabel('Title').fill('');
    await createSection.getByLabel('Amount (USD)').fill('-10');
    await createSection.getByLabel('Justification').fill('');
    await createSection.getByRole('button', { name: 'Create PR' }).click();

    const alert = page.locator('#create-pr-error');
    await expect(alert).toBeVisible();

    await createSection.getByLabel('Title').fill(`${tag} Valid Recovery`);
    await createSection.getByLabel('Amount (USD)').fill('1250.50');
    await createSection.getByLabel('Justification').fill('Approved vendor allocation');
    await createSection.getByRole('button', { name: 'Create PR' }).click();

    await expect(alert).toBeHidden();
    await page.getByLabel('Search').fill(tag);
    await expect(page.locator('#pr-tbody tr', { hasText: `${tag} Valid Recovery` })).toContainText(
      '$1,250.50'
    );
  });

  test('edits draft PR, submits to pending_approval, and blocks re-edit/re-submit with 409', async ({
    page,
  }, testInfo) => {
    const tag = uniqueTag(testInfo);
    await page.goto('/');

    const createSection = page.getByRole('region', { name: 'New Purchase Request' });
    await createSection.getByLabel('Title').fill(`${tag} Initial Draft`);
    await createSection.getByLabel('Amount (USD)').fill('2100.00');
    await createSection.getByLabel('Justification').fill('Initial scope');
    await createSection.getByRole('button', { name: 'Create PR' }).click();

    await page.getByLabel('Search').fill(tag);
    const row = page.locator('#pr-tbody tr', { hasText: tag });
    await expect(row).toBeVisible();
    const prId = await row.getAttribute('data-pr-id');

    await row.getByRole('button', { name: 'Edit' }).click();
    const editDialog = page.getByRole('dialog', { name: 'Edit Purchase Request' });
    await expect(editDialog).toBeVisible();
    await editDialog.getByLabel('Title').fill(`${tag} Updated Draft`);
    await editDialog.getByLabel('Amount (USD)').fill('3300.00');
    await editDialog.getByRole('button', { name: 'Save Changes' }).click();
    await expect(editDialog).toBeHidden();

    await expect(row).toContainText(`${tag} Updated Draft`);
    await expect(row).toContainText('$3,300.00');

    await row.getByRole('button', { name: 'Submit' }).click();
    await expect(row).toContainText('pending_approval');
    await expect(row.getByRole('button', { name: 'Edit' })).toBeHidden();
    await expect(row.getByRole('button', { name: 'Submit' })).toBeHidden();

    const patchRes = await page.request.patch(`/api/purchase-requests/${prId}`, {
      data: { title: 'Should Fail' },
    });
    expect(patchRes.status()).toBe(409);

    const submitRes = await page.request.post(`/api/purchase-requests/${prId}/submit`);
    expect(submitRes.status()).toBe(409);
  });

  test('requires non-empty reject reason (422) and records REJECT audit on valid rejection', async ({
    page,
  }, testInfo) => {
    const tag = uniqueTag(testInfo);
    await page.goto('/');

    const createSection = page.getByRole('region', { name: 'New Purchase Request' });
    await createSection.getByLabel('Title').fill(`${tag} Reject Candidate`);
    await createSection.getByLabel('Amount (USD)').fill('1800.00');
    await createSection.getByLabel('Justification').fill('Needs review');
    await createSection.getByRole('button', { name: 'Create PR' }).click();

    await page.getByLabel('Search').fill(tag);
    const row = page.locator('#pr-tbody tr', { hasText: tag });
    await row.getByRole('button', { name: 'Submit' }).click();
    await expect(row).toContainText('pending_approval');

    await row.getByRole('button', { name: 'Reject' }).click();
    const rejectDialog = page.getByRole('dialog', { name: 'Reject Purchase Request' });
    await expect(rejectDialog).toBeVisible();

    await rejectDialog.getByRole('button', { name: 'Confirm Reject' }).click();
    await expect(rejectDialog.getByRole('alert')).toBeVisible();

    await rejectDialog.getByLabel('Rejection Reason').fill('Missing competitive quote');
    await rejectDialog.getByRole('button', { name: 'Confirm Reject' }).click();
    await expect(rejectDialog).toBeHidden();

    await expect(row).toContainText('rejected');
    await expect(row).toContainText('Missing competitive quote');

    await row.getByRole('button', { name: 'Audit' }).click();
    const auditDialog = page.getByRole('dialog', { name: /Audit Trail/ });
    await expect(auditDialog).toContainText('REJECT');
    await expect(auditDialog).toContainText('Missing competitive quote');
  });
});
