import { test, expect } from '@playwright/test';

export const ROLE_STATES = {
  admin: 'playwright/.auth/admin.json',
  manager: 'playwright/.auth/manager.json',
  viewer: 'playwright/.auth/viewer.json',
};

export const CREDENTIALS = {
  admin: { email: 'admin@ledgerflow.local', password: 'AdminFlow-2026!' },
  manager: { email: 'manager@ledgerflow.local', password: 'ManagerFlow-2026!' },
  viewer: { email: 'viewer@ledgerflow.local', password: 'ViewerFlow-2026!' },
};

export function uniqueTag(testInfo) {
  const rand = Math.random().toString(36).slice(2, 7).toUpperCase();
  const stamp = Date.now().toString(36).slice(-4).toUpperCase();
  return `T${testInfo.workerIndex}${testInfo.parallelIndex}-${stamp}${rand}`;
}

export { test, expect };
