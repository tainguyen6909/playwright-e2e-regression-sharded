const state = {
  user: null,
  vendors: [],
  page: 1,
  pageSize: 25,
  q: '',
  status: '',
  totalPages: 1,
  editingPrId: null,
  rejectingPrId: null,
};

let listController = null;

const el = {
  loginView: document.getElementById('login-view'),
  portalView: document.getElementById('portal-view'),
  loginForm: document.getElementById('login-form'),
  loginEmail: document.getElementById('login-email'),
  loginPassword: document.getElementById('login-password'),
  loginError: document.getElementById('login-error'),
  userEmail: document.getElementById('user-email'),
  userRole: document.getElementById('user-role'),
  logoutBtn: document.getElementById('logout-btn'),
  portalAlert: document.getElementById('portal-alert'),
  createPrSection: document.getElementById('create-pr-section'),
  createPrForm: document.getElementById('create-pr-form'),
  prTitle: document.getElementById('pr-title'),
  prVendor: document.getElementById('pr-vendor'),
  prAmount: document.getElementById('pr-amount'),
  prJustification: document.getElementById('pr-justification'),
  createPrError: document.getElementById('create-pr-error'),
  searchInput: document.getElementById('search-input'),
  statusFilter: document.getElementById('status-filter'),
  pageSizeSelect: document.getElementById('page-size-select'),
  applyFiltersBtn: document.getElementById('apply-filters-btn'),
  exportCsvLink: document.getElementById('export-csv-link'),
  prTbody: document.getElementById('pr-tbody'),
  prevPageBtn: document.getElementById('prev-page-btn'),
  nextPageBtn: document.getElementById('next-page-btn'),
  pageIndicator: document.getElementById('page-indicator'),
  vendorsSection: document.getElementById('vendors-section'),
  createVendorForm: document.getElementById('create-vendor-form'),
  vendorCode: document.getElementById('vendor-code'),
  vendorName: document.getElementById('vendor-name'),
  vendorError: document.getElementById('vendor-error'),
  vendorsTbody: document.getElementById('vendors-tbody'),
  editDialog: document.getElementById('edit-pr-dialog'),
  editForm: document.getElementById('edit-pr-form'),
  editTitle: document.getElementById('edit-pr-title'),
  editVendor: document.getElementById('edit-pr-vendor'),
  editAmount: document.getElementById('edit-pr-amount'),
  editJustification: document.getElementById('edit-pr-justification'),
  editError: document.getElementById('edit-pr-error'),
  editCancelBtn: document.getElementById('edit-pr-cancel-btn'),
  rejectDialog: document.getElementById('reject-pr-dialog'),
  rejectForm: document.getElementById('reject-pr-form'),
  rejectReason: document.getElementById('reject-reason'),
  rejectError: document.getElementById('reject-pr-error'),
  rejectCancelBtn: document.getElementById('reject-pr-cancel-btn'),
  auditDialog: document.getElementById('audit-dialog'),
  auditPrNumber: document.getElementById('audit-pr-number'),
  auditList: document.getElementById('audit-list'),
  auditCloseBtn: document.getElementById('audit-close-btn'),
};

function setAlert(node, message) {
  if (!message) {
    node.textContent = '';
    node.hidden = true;
  } else {
    node.textContent = message;
    node.hidden = false;
  }
}

function formatUsd(cents) {
  return (cents / 100).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
  });
}

function parseUsdToCents(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(trimmed)) return -1;
  const cents = Math.round(Number(trimmed) * 100);
  return Number.isSafeInteger(cents) ? cents : -1;
}

async function apiJson(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, {
    ...options,
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}

function makeButton(label, className, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = label;
  btn.addEventListener('click', onClick);
  return btn;
}

function updateExportHref() {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.status) params.set('status', state.status);
  const qs = params.toString();
  el.exportCsvLink.href = `/api/purchase-requests/export.csv${qs ? `?${qs}` : ''}`;
}

function populateVendorSelect(selectEl, selectedId = null, archivedFallback = null) {
  const activeVendors = state.vendors.filter((v) => v.status === 'active');
  const options = activeVendors.map((v) => {
    const opt = document.createElement('option');
    opt.value = String(v.id);
    opt.textContent = `${v.name} (${v.code})`;
    if (selectedId && v.id === selectedId) opt.selected = true;
    return opt;
  });

  if (selectedId && !activeVendors.some((v) => v.id === selectedId)) {
    const archivedVendor = state.vendors.find((v) => v.id === selectedId) || archivedFallback;
    if (archivedVendor) {
      const opt = document.createElement('option');
      opt.value = String(selectedId);
      opt.textContent = `${archivedVendor.name} (${archivedVendor.code}) (archived)`;
      opt.selected = true;
      options.unshift(opt);
    }
  }

  selectEl.replaceChildren(...options);
}

function renderVendors() {
  populateVendorSelect(el.prVendor);
  if (state.user?.role !== 'admin') return;

  const rows = state.vendors.map((vendor) => {
    const tr = document.createElement('tr');
    tr.dataset.vendorCode = vendor.code;

    const tdCode = document.createElement('td');
    tdCode.textContent = vendor.code;

    const tdName = document.createElement('td');
    tdName.textContent = vendor.name;

    const tdStatus = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `status-badge status-${vendor.status}`;
    badge.textContent = vendor.status;
    tdStatus.appendChild(badge);

    const tdActions = document.createElement('td');
    if (vendor.status === 'active') {
      tdActions.appendChild(
        makeButton('Archive', 'btn btn-secondary btn-sm', () => archiveVendor(vendor.id))
      );
    }

    tr.replaceChildren(tdCode, tdName, tdStatus, tdActions);
    return tr;
  });

  el.vendorsTbody.replaceChildren(...rows);
}

function renderPurchaseRequests(items, total, totalPages) {
  state.totalPages = totalPages;
  el.pageIndicator.textContent = `Page ${state.page} of ${totalPages} (${total} total)`;
  el.prevPageBtn.disabled = state.page <= 1;
  el.nextPageBtn.disabled = state.page >= totalPages;

  if (!items.length) {
    const emptyRow = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 7;
    td.className = 'muted';
    td.textContent = 'No matching purchase requests.';
    emptyRow.appendChild(td);
    el.prTbody.replaceChildren(emptyRow);
    return;
  }

  const role = state.user?.role;
  const rows = items.map((pr) => {
    const tr = document.createElement('tr');
    tr.dataset.prId = String(pr.id);
    tr.dataset.prNumber = pr.pr_number;

    const tdNum = document.createElement('td');
    tdNum.className = 'num-cell';
    tdNum.textContent = pr.pr_number;

    const tdTitle = document.createElement('td');
    tdTitle.textContent = pr.title;

    const tdVendor = document.createElement('td');
    tdVendor.textContent = `${pr.vendor_name} (${pr.vendor_code})`;

    const tdAmount = document.createElement('td');
    tdAmount.className = 'num-cell';
    tdAmount.textContent = formatUsd(pr.amount_cents);

    const tdStatus = document.createElement('td');
    const badge = document.createElement('span');
    badge.className = `status-badge status-${pr.status}`;
    badge.textContent = pr.status;
    tdStatus.appendChild(badge);
    if (pr.status === 'rejected' && pr.rejection_reason) {
      const reason = document.createElement('div');
      reason.className = 'reason-note';
      reason.textContent = `Reason: ${pr.rejection_reason}`;
      tdStatus.appendChild(reason);
    }

    const tdJust = document.createElement('td');
    tdJust.textContent = pr.justification;

    const tdActions = document.createElement('td');
    const actionsBox = document.createElement('div');
    actionsBox.className = 'actions-cell';

    if ((role === 'admin' || role === 'manager') && pr.status === 'draft') {
      actionsBox.appendChild(
        makeButton('Edit', 'btn btn-secondary btn-sm', () => openEditDialog(pr))
      );
      actionsBox.appendChild(
        makeButton('Submit', 'btn btn-primary btn-sm', () => submitPr(pr.id))
      );
    }

    const canDecide =
      pr.status === 'pending_approval' &&
      (role === 'admin' || (role === 'manager' && pr.amount_cents <= 1000000));
    if (canDecide) {
      actionsBox.appendChild(
        makeButton('Approve', 'btn btn-primary btn-sm', () => approvePr(pr.id))
      );
      actionsBox.appendChild(
        makeButton('Reject', 'btn btn-danger btn-sm', () => openRejectDialog(pr.id))
      );
    }

    if (role === 'admin' && pr.status === 'draft') {
      actionsBox.appendChild(
        makeButton('Delete', 'btn btn-danger btn-sm', () => deletePr(pr.id))
      );
    }

    actionsBox.appendChild(
      makeButton('Audit', 'btn btn-secondary btn-sm', () => openAuditDialog(pr))
    );

    tdActions.appendChild(actionsBox);
    tr.replaceChildren(tdNum, tdTitle, tdVendor, tdAmount, tdStatus, tdJust, tdActions);
    return tr;
  });

  el.prTbody.replaceChildren(...rows);
}

async function loadVendors() {
  const { ok, status, data } = await apiJson('/api/vendors');
  if (status === 401) {
    showLogin();
    return;
  }
  if (!ok) {
    setAlert(el.portalAlert, data?.error || 'Failed to load vendors');
    return;
  }
  state.vendors = data.vendors || [];
  renderVendors();
}

async function loadPurchaseRequests() {
  if (listController) listController.abort();
  listController = new AbortController();
  updateExportHref();

  const params = new URLSearchParams({
    page: String(state.page),
    pageSize: String(state.pageSize),
  });
  if (state.q) params.set('q', state.q);
  if (state.status) params.set('status', state.status);

  try {
    const res = await fetch(`/api/purchase-requests?${params.toString()}`, {
      signal: listController.signal,
    });
    if (res.status === 401) {
      showLogin();
      return;
    }
    const data = await res.json();
    if (!res.ok) {
      setAlert(el.portalAlert, data?.error || 'Failed to load purchase requests');
      return;
    }
    if (state.page > data.totalPages && data.totalPages >= 1) {
      state.page = data.totalPages;
      return loadPurchaseRequests();
    }
    renderPurchaseRequests(data.items || [], data.total || 0, data.totalPages || 1);
  } catch (err) {
    if (err.name !== 'AbortError') {
      setAlert(el.portalAlert, 'Network error loading purchase requests');
    }
  }
}

async function submitPr(id) {
  setAlert(el.portalAlert, '');
  const { ok, data } = await apiJson(`/api/purchase-requests/${id}/submit`, { method: 'POST' });
  if (!ok) {
    setAlert(el.portalAlert, data?.error || 'Unable to submit purchase request');
    return;
  }
  await loadPurchaseRequests();
}

async function approvePr(id) {
  setAlert(el.portalAlert, '');
  const { ok, data } = await apiJson(`/api/purchase-requests/${id}/approve`, { method: 'POST' });
  if (!ok) {
    setAlert(el.portalAlert, data?.error || 'Unable to approve purchase request');
    return;
  }
  await loadPurchaseRequests();
}

async function deletePr(id) {
  setAlert(el.portalAlert, '');
  const { ok, data } = await apiJson(`/api/purchase-requests/${id}`, { method: 'DELETE' });
  if (!ok) {
    setAlert(el.portalAlert, data?.error || 'Unable to delete purchase request');
    return;
  }
  await loadPurchaseRequests();
}

async function archiveVendor(id) {
  setAlert(el.vendorError, '');
  const { ok, data } = await apiJson(`/api/vendors/${id}/archive`, { method: 'POST' });
  if (!ok) {
    setAlert(el.vendorError, data?.error || 'Unable to archive vendor');
    return;
  }
  await Promise.all([loadVendors(), loadPurchaseRequests()]);
}

function openEditDialog(pr) {
  state.editingPrId = pr.id;
  setAlert(el.editError, '');
  el.editTitle.value = pr.title;
  populateVendorSelect(el.editVendor, pr.vendor_id, {
    name: pr.vendor_name,
    code: pr.vendor_code,
  });
  el.editAmount.value = (pr.amount_cents / 100).toFixed(2);
  el.editJustification.value = pr.justification;
  el.editDialog.showModal();
}

function openRejectDialog(prId) {
  state.rejectingPrId = prId;
  setAlert(el.rejectError, '');
  el.rejectReason.value = '';
  el.rejectDialog.showModal();
}

async function openAuditDialog(pr) {
  el.auditPrNumber.textContent = pr.pr_number;
  el.auditList.replaceChildren();
  const { ok, data } = await apiJson(
    `/api/audit-logs?entityType=purchase_request&entityId=${pr.id}`
  );
  if (!ok) {
    setAlert(el.portalAlert, data?.error || 'Failed to load audit logs');
    return;
  }
  const items = (data.logs || []).map((log) => {
    const li = document.createElement('li');
    li.textContent = `${log.action} by ${log.actor_email} — ${log.details} (${log.created_at})`;
    return li;
  });
  el.auditList.replaceChildren(...items);
  el.auditDialog.showModal();
}

function showLogin() {
  state.user = null;
  el.portalView.hidden = true;
  el.loginView.hidden = false;
  setAlert(el.portalAlert, '');
}

async function showPortal(user) {
  state.user = user;
  el.userEmail.textContent = user.email;
  el.userRole.textContent = user.role;
  el.createPrSection.hidden = user.role === 'viewer';
  el.vendorsSection.hidden = user.role !== 'admin';
  setAlert(el.loginError, '');
  setAlert(el.portalAlert, '');
  setAlert(el.createPrError, '');
  setAlert(el.vendorError, '');
  await Promise.all([loadVendors(), loadPurchaseRequests()]);
  if (!state.user) return;
  el.loginView.hidden = true;
  el.portalView.hidden = false;
}

el.loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setAlert(el.loginError, '');
  const { ok, data } = await apiJson('/api/auth/login', {
    method: 'POST',
    body: {
      email: el.loginEmail.value,
      password: el.loginPassword.value,
    },
  });
  if (!ok) {
    setAlert(el.loginError, data?.error || 'Sign in failed');
    return;
  }
  el.loginForm.reset();
  await showPortal(data.user);
});

el.logoutBtn.addEventListener('click', async () => {
  await apiJson('/api/auth/logout', { method: 'POST' });
  showLogin();
});

el.createPrForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setAlert(el.createPrError, '');
  const { ok, data } = await apiJson('/api/purchase-requests', {
    method: 'POST',
    body: {
      title: el.prTitle.value,
      vendor_id: Number(el.prVendor.value),
      amount_cents: parseUsdToCents(el.prAmount.value),
      justification: el.prJustification.value,
    },
  });
  if (!ok) {
    setAlert(el.createPrError, data?.error || 'Could not create purchase request');
    return;
  }
  el.createPrForm.reset();
  state.page = 1;
  await loadPurchaseRequests();
});

el.editForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setAlert(el.editError, '');
  const { ok, data } = await apiJson(`/api/purchase-requests/${state.editingPrId}`, {
    method: 'PATCH',
    body: {
      title: el.editTitle.value,
      vendor_id: Number(el.editVendor.value),
      amount_cents: parseUsdToCents(el.editAmount.value),
      justification: el.editJustification.value,
    },
  });
  if (!ok) {
    setAlert(el.editError, data?.error || 'Could not update purchase request');
    return;
  }
  el.editDialog.close();
  await loadPurchaseRequests();
});

el.editCancelBtn.addEventListener('click', () => el.editDialog.close());

el.rejectForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setAlert(el.rejectError, '');
  const { ok, data } = await apiJson(`/api/purchase-requests/${state.rejectingPrId}/reject`, {
    method: 'POST',
    body: { reason: el.rejectReason.value },
  });
  if (!ok) {
    setAlert(el.rejectError, data?.error || 'Could not reject purchase request');
    return;
  }
  el.rejectDialog.close();
  await loadPurchaseRequests();
});

el.rejectCancelBtn.addEventListener('click', () => el.rejectDialog.close());
el.auditCloseBtn.addEventListener('click', () => el.auditDialog.close());

el.createVendorForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  setAlert(el.vendorError, '');
  const { ok, data } = await apiJson('/api/vendors', {
    method: 'POST',
    body: {
      code: el.vendorCode.value,
      name: el.vendorName.value,
    },
  });
  if (!ok) {
    setAlert(el.vendorError, data?.error || 'Could not create vendor');
    return;
  }
  el.createVendorForm.reset();
  await loadVendors();
});

function applyFilters() {
  state.q = el.searchInput.value.trim();
  state.status = el.statusFilter.value;
  state.pageSize = Number(el.pageSizeSelect.value) || 25;
  state.page = 1;
  loadPurchaseRequests();
}

el.searchInput.addEventListener('input', applyFilters);
el.statusFilter.addEventListener('change', applyFilters);
el.pageSizeSelect.addEventListener('change', applyFilters);
el.applyFiltersBtn.addEventListener('click', applyFilters);

el.prevPageBtn.addEventListener('click', () => {
  if (state.page > 1) {
    state.page -= 1;
    loadPurchaseRequests();
  }
});

el.nextPageBtn.addEventListener('click', () => {
  if (state.page < state.totalPages) {
    state.page += 1;
    loadPurchaseRequests();
  }
});

async function bootstrap() {
  const { ok, data } = await apiJson('/api/auth/me');
  if (ok && data?.user) {
    await showPortal(data.user);
  } else {
    showLogin();
  }
}

bootstrap();
