import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  allocateNextPrNumber,
  openDatabase,
  sha256Hex,
  verifyPassword,
  withTransaction,
} from './db.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 4175;
const MAX_BODY_BYTES = 16384;
const MANAGER_APPROVAL_LIMIT_CENTS = 1000000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
};

const STATIC_ALLOWLIST = new Map([
  ['/', { file: 'index.html', type: 'text/html; charset=utf-8' }],
  ['/styles.css', { file: 'styles.css', type: 'text/css; charset=utf-8' }],
  ['/app.js', { file: 'app.js', type: 'application/javascript; charset=utf-8' }],
]);

const VALID_STATUSES = new Set(['draft', 'pending_approval', 'approved', 'rejected']);
const PAYLOAD_TOO_LARGE = Symbol('PAYLOAD_TOO_LARGE');
const INVALID_JSON = Symbol('INVALID_JSON');

const db = openDatabase();

function send(res, status, extraHeaders, body, onEnd) {
  if (res.writableEnded) return;
  res.writeHead(status, { ...SECURITY_HEADERS, ...extraHeaders });
  res.end(body, onEnd);
}

function sendJson(res, status, payload, extraHeaders = {}) {
  send(
    res,
    status,
    { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
    JSON.stringify(payload)
  );
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    out[key] = val;
  }
  return out;
}

function readJsonBody(req, res) {
  return new Promise((resolve) => {
    const contentLength = Number(req.headers['content-length']);
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      req.pause();
      send(
        res,
        413,
        { 'Content-Type': 'application/json; charset=utf-8', Connection: 'close' },
        JSON.stringify({ error: 'Payload too large' }),
        () => req.destroy()
      );
      resolve(PAYLOAD_TOO_LARGE);
      return;
    }

    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        req.pause();
        send(
          res,
          413,
          { 'Content-Type': 'application/json; charset=utf-8', Connection: 'close' },
          JSON.stringify({ error: 'Payload too large' }),
          () => req.destroy()
        );
        resolve(PAYLOAD_TOO_LARGE);
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          resolve(INVALID_JSON);
          return;
        }
        resolve(parsed);
      } catch {
        resolve(INVALID_JSON);
      }
    });

    req.on('error', () => {
      if (!settled) {
        settled = true;
        resolve(INVALID_JSON);
      }
    });
  });
}

function getSessionUser(req) {
  const sid = parseCookies(req.headers.cookie).ledgerflow_sid;
  if (!sid || !/^[0-9a-f]{48}$/.test(sid)) return null;
  const tokenHash = sha256Hex(sid);
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.role, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash);
  if (!row) return null;
  if (row.expires_at <= Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  return { id: row.id, email: row.email, name: row.name, role: row.role, tokenHash };
}

function requireAuth(req, res) {
  const user = getSessionUser(req);
  if (!user) {
    sendJson(res, 401, { error: 'Authentication required' });
    return null;
  }
  return user;
}

function requireAdmin(user, res) {
  if (user.role !== 'admin') {
    sendJson(res, 403, { error: 'Admin permission required' });
    return false;
  }
  return true;
}

function requireWriter(user, res) {
  if (user.role === 'viewer') {
    sendJson(res, 403, { error: 'Read-only role cannot perform mutations' });
    return false;
  }
  return true;
}

function escapeLike(value) {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function csvCell(value) {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  return `"${str.replace(/"/g, '""')}"`;
}

function buildPrWhereClause(url) {
  const q = (url.searchParams.get('q') || '').trim();
  const status = (url.searchParams.get('status') || '').trim();

  if (status && status !== 'all' && !VALID_STATUSES.has(status)) {
    return { error: 'Invalid status filter' };
  }

  const clauses = [];
  const params = [];

  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    clauses.push("(pr.title LIKE ? ESCAPE '\\' OR pr.pr_number LIKE ? ESCAPE '\\' OR pr.tag LIKE ? ESCAPE '\\')");
    params.push(pattern, pattern, pattern);
  }
  if (status && status !== 'all') {
    clauses.push('pr.status = ?');
    params.push(status);
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return { whereSql, params };
}

const PR_SELECT = `
  SELECT
    pr.id,
    pr.pr_number,
    pr.title,
    pr.vendor_id,
    v.code AS vendor_code,
    v.name AS vendor_name,
    v.status AS vendor_status,
    pr.amount_cents,
    pr.justification,
    pr.tag,
    pr.status,
    pr.rejection_reason,
    pr.created_by,
    cu.email AS created_by_email,
    pr.approved_by,
    au.email AS approved_by_email,
    pr.created_at,
    pr.updated_at
  FROM purchase_requests pr
  JOIN vendors v ON v.id = pr.vendor_id
  JOIN users cu ON cu.id = pr.created_by
  LEFT JOIN users au ON au.id = pr.approved_by
`;

function getPrById(id) {
  return db.prepare(`${PR_SELECT} WHERE pr.id = ?`).get(id);
}

function recordAudit(entityType, entityId, action, actor, details = '') {
  db.prepare(
    `INSERT INTO audit_logs (entity_type, entity_id, action, actor_id, actor_email, details)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(entityType, entityId, action, actor.id, actor.email, details);
}

function validatePrInput(body) {
  const title = typeof body.title === 'string' ? body.title.trim() : '';
  const justification = typeof body.justification === 'string' ? body.justification.trim() : '';
  const tag = typeof body.tag === 'string' ? body.tag.trim() : '';
  const vendorId = Number(body.vendor_id);
  const amountCents = Number(body.amount_cents);

  if (!title || title.length > 200) return { error: 'Title is required (1-200 chars)' };
  if (!Number.isInteger(vendorId) || vendorId <= 0) return { error: 'Valid vendor is required' };
  if (!Number.isInteger(amountCents) || amountCents <= 0) {
    return { error: 'Amount must be a positive USD value' };
  }
  if (!justification || justification.length > 1000) {
    return { error: 'Justification is required (1-1000 chars)' };
  }
  if (tag.length > 64) return { error: 'Tag must be 64 chars or less' };

  return { title, vendorId, amountCents, justification, tag };
}

function handleExportCsv(res, url) {
  const filter = buildPrWhereClause(url);
  if (filter.error) return sendJson(res, 422, { error: filter.error });

  const rows = db
    .prepare(`${PR_SELECT} ${filter.whereSql} ORDER BY pr.id DESC`)
    .all(...filter.params);

  const lines = [
    [
      'PR Number',
      'Title',
      'Vendor',
      'Amount USD',
      'Status',
      'Tag',
      'Justification',
      'Rejection Reason',
      'Created By',
      'Created At',
    ]
      .map(csvCell)
      .join(','),
  ];

  for (const row of rows) {
    lines.push(
      [
        row.pr_number,
        row.title,
        `${row.vendor_name} (${row.vendor_code})`,
        (row.amount_cents / 100).toFixed(2),
        row.status,
        row.tag,
        row.justification,
        row.rejection_reason || '',
        row.created_by_email,
        row.created_at,
      ]
        .map(csvCell)
        .join(',')
    );
  }

  send(
    res,
    200,
    {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="purchase-requests.csv"',
    },
    `${lines.join('\n')}\n`
  );
}

async function handleApi(req, res, url) {
  const pathname = url.pathname;
  const method = req.method;

  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await readJsonBody(req, res);
    if (body === PAYLOAD_TOO_LARGE) return;
    if (body === INVALID_JSON) return sendJson(res, 400, { error: 'Invalid JSON' });

    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const user = email
      ? db.prepare('SELECT id, email, name, role, password_hash FROM users WHERE email = ?').get(email)
      : null;

    const valid = verifyPassword(password, user?.password_hash);
    if (!user || !valid) {
      return sendJson(res, 401, { error: 'Invalid email or password' });
    }

    const sid = crypto.randomBytes(24).toString('hex');
    const tokenHash = sha256Hex(sid);
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(
      tokenHash,
      user.id,
      Date.now() + SESSION_TTL_MS
    );

    return sendJson(
      res,
      200,
      { user: { id: user.id, email: user.email, name: user.name, role: user.role } },
      { 'Set-Cookie': `ledgerflow_sid=${sid}; HttpOnly; SameSite=Lax; Path=/` }
    );
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    const sid = parseCookies(req.headers.cookie).ledgerflow_sid;
    if (sid && /^[0-9a-f]{48}$/.test(sid)) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256Hex(sid));
    }
    return sendJson(
      res,
      200,
      { ok: true },
      { 'Set-Cookie': 'ledgerflow_sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' }
    );
  }

  if (method === 'GET' && pathname === '/api/auth/me') {
    const user = requireAuth(req, res);
    if (!user) return;
    return sendJson(res, 200, {
      user: { id: user.id, email: user.email, name: user.name, role: user.role },
    });
  }

  const user = requireAuth(req, res);
  if (!user) return;

  if (method === 'GET' && pathname === '/api/vendors') {
    const status = (url.searchParams.get('status') || '').trim();
    const vendors =
      status === 'active' || status === 'archived'
        ? db.prepare('SELECT id, code, name, status, created_at FROM vendors WHERE status = ? ORDER BY id ASC').all(status)
        : db.prepare('SELECT id, code, name, status, created_at FROM vendors ORDER BY id ASC').all();
    return sendJson(res, 200, { vendors });
  }

  if (method === 'POST' && pathname === '/api/vendors') {
    if (!requireAdmin(user, res)) return;
    const body = await readJsonBody(req, res);
    if (body === PAYLOAD_TOO_LARGE) return;
    if (body === INVALID_JSON) return sendJson(res, 400, { error: 'Invalid JSON' });

    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    if (!code || code.length > 32) return sendJson(res, 422, { error: 'Vendor code is required (1-32 chars)' });
    if (!name || name.length > 120) return sendJson(res, 422, { error: 'Vendor name is required (1-120 chars)' });

    const result = withTransaction(db, () => {
      const existing = db.prepare('SELECT id FROM vendors WHERE code = ?').get(code);
      if (existing) return { status: 409, payload: { error: 'Vendor code already exists' } };

      const info = db
        .prepare("INSERT INTO vendors (code, name, status) VALUES (?, ?, 'active')")
        .run(code, name);
      if (Number(info.changes) !== 1) throw new Error('Vendor insert failed');

      const id = Number(info.lastInsertRowid);
      recordAudit('vendor', id, 'VENDOR_CREATE', user, `${code} ${name}`);
      const vendor = db
        .prepare('SELECT id, code, name, status, created_at FROM vendors WHERE id = ?')
        .get(id);
      return { status: 201, payload: { vendor } };
    });
    return sendJson(res, result.status, result.payload);
  }

  const archiveMatch = pathname.match(/^\/api\/vendors\/(\d+)\/archive$/);
  if ((method === 'POST' || method === 'PATCH') && archiveMatch) {
    if (!requireAdmin(user, res)) return;
    const vendorId = Number(archiveMatch[1]);

    const result = withTransaction(db, () => {
      const existing = db
        .prepare('SELECT id, code, name, status FROM vendors WHERE id = ?')
        .get(vendorId);
      if (!existing) return { status: 404, payload: { error: 'Vendor not found' } };
      if (existing.status === 'archived') {
        return { status: 409, payload: { error: 'Vendor already archived' } };
      }

      const info = db
        .prepare("UPDATE vendors SET status = 'archived' WHERE id = ? AND status = 'active'")
        .run(vendorId);
      if (Number(info.changes) !== 1) {
        return { status: 409, payload: { error: 'Vendor already archived' } };
      }

      recordAudit('vendor', vendorId, 'VENDOR_ARCHIVE', user, existing.code);
      const vendor = db
        .prepare('SELECT id, code, name, status, created_at FROM vendors WHERE id = ?')
        .get(vendorId);
      return { status: 200, payload: { vendor } };
    });
    return sendJson(res, result.status, result.payload);
  }

  if (method === 'GET' && pathname === '/api/purchase-requests/export.csv') {
    return handleExportCsv(res, url);
  }

  if (method === 'GET' && pathname === '/api/purchase-requests') {
    if (url.searchParams.get('format') === 'csv') {
      return handleExportCsv(res, url);
    }

    const filter = buildPrWhereClause(url);
    if (filter.error) return sendJson(res, 422, { error: filter.error });

    const rawPage = Number(url.searchParams.get('page') || 1);
    const rawPageSize = Number(url.searchParams.get('pageSize') || 25);
    const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
    const pageSize = Math.min(50, Math.max(1, Number.isInteger(rawPageSize) ? rawPageSize : 25));

    const totalRow = db
      .prepare(`SELECT COUNT(*) AS count FROM purchase_requests pr ${filter.whereSql}`)
      .get(...filter.params);
    const total = Number(totalRow.count);
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const offset = (page - 1) * pageSize;

    const items = db
      .prepare(`${PR_SELECT} ${filter.whereSql} ORDER BY pr.id DESC LIMIT ? OFFSET ?`)
      .all(...filter.params, pageSize, offset);

    return sendJson(res, 200, { items, total, page, pageSize, totalPages });
  }

  if (method === 'POST' && pathname === '/api/purchase-requests') {
    if (!requireWriter(user, res)) return;
    const body = await readJsonBody(req, res);
    if (body === PAYLOAD_TOO_LARGE) return;
    if (body === INVALID_JSON) return sendJson(res, 400, { error: 'Invalid JSON' });

    const parsed = validatePrInput(body);
    if (parsed.error) return sendJson(res, 422, { error: parsed.error });

    const result = withTransaction(db, () => {
      const vendor = db.prepare('SELECT id, status FROM vendors WHERE id = ?').get(parsed.vendorId);
      if (!vendor) return { status: 422, payload: { error: 'Selected vendor does not exist' } };
      if (vendor.status !== 'active') {
        return { status: 409, payload: { error: 'Cannot create PR for an archived vendor' } };
      }

      const { id: nextId, prNumber } = allocateNextPrNumber(db);
      const info = db
        .prepare(
          `INSERT INTO purchase_requests
            (id, pr_number, title, vendor_id, amount_cents, justification, tag, status, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?)`
        )
        .run(
          nextId,
          prNumber,
          parsed.title,
          parsed.vendorId,
          parsed.amountCents,
          parsed.justification,
          parsed.tag,
          user.id
        );
      if (Number(info.changes) !== 1) throw new Error('Purchase request insert failed');

      const createdId = Number(info.lastInsertRowid);
      recordAudit('purchase_request', createdId, 'CREATE', user, `${prNumber} ${parsed.title}`);
      return { status: 201, payload: { item: getPrById(createdId) } };
    });
    return sendJson(res, result.status, result.payload);
  }

  const prItemMatch = pathname.match(/^\/api\/purchase-requests\/(\d+)$/);
  if (prItemMatch && method === 'PATCH') {
    if (!requireWriter(user, res)) return;
    const prId = Number(prItemMatch[1]);
    const body = await readJsonBody(req, res);
    if (body === PAYLOAD_TOO_LARGE) return;
    if (body === INVALID_JSON) return sendJson(res, 400, { error: 'Invalid JSON' });

    const result = withTransaction(db, () => {
      const existing = db.prepare('SELECT * FROM purchase_requests WHERE id = ?').get(prId);
      if (!existing) return { status: 404, payload: { error: 'Purchase request not found' } };
      if (existing.status !== 'draft') {
        return { status: 409, payload: { error: 'Only draft purchase requests can be edited' } };
      }

      const parsed = validatePrInput({
        title: body.title ?? existing.title,
        vendor_id: body.vendor_id ?? existing.vendor_id,
        amount_cents: body.amount_cents ?? existing.amount_cents,
        justification: body.justification ?? existing.justification,
        tag: body.tag ?? existing.tag,
      });
      if (parsed.error) return { status: 422, payload: { error: parsed.error } };

      const vendor = db.prepare('SELECT id, status FROM vendors WHERE id = ?').get(parsed.vendorId);
      if (!vendor) return { status: 422, payload: { error: 'Selected vendor does not exist' } };
      if (vendor.id !== existing.vendor_id && vendor.status !== 'active') {
        return { status: 409, payload: { error: 'Cannot assign an archived vendor' } };
      }

      const info = db
        .prepare(
          `UPDATE purchase_requests
           SET title = ?, vendor_id = ?, amount_cents = ?, justification = ?, tag = ?, updated_at = datetime('now')
           WHERE id = ? AND status = 'draft'`
        )
        .run(parsed.title, parsed.vendorId, parsed.amountCents, parsed.justification, parsed.tag, prId);
      if (Number(info.changes) !== 1) {
        return { status: 409, payload: { error: 'Only draft purchase requests can be edited' } };
      }

      recordAudit('purchase_request', prId, 'EDIT', user, `${existing.pr_number} ${parsed.title}`);
      return { status: 200, payload: { item: getPrById(prId) } };
    });
    return sendJson(res, result.status, result.payload);
  }

  if (prItemMatch && method === 'DELETE') {
    if (!requireAdmin(user, res)) return;
    const prId = Number(prItemMatch[1]);

    const result = withTransaction(db, () => {
      const existing = db
        .prepare('SELECT id, pr_number, status FROM purchase_requests WHERE id = ?')
        .get(prId);
      if (!existing) return { status: 404, payload: { error: 'Purchase request not found' } };
      if (existing.status !== 'draft') {
        return { status: 409, payload: { error: 'Only draft purchase requests can be deleted' } };
      }

      const info = db
        .prepare("DELETE FROM purchase_requests WHERE id = ? AND status = 'draft'")
        .run(prId);
      if (Number(info.changes) !== 1) {
        return { status: 409, payload: { error: 'Only draft purchase requests can be deleted' } };
      }

      recordAudit('purchase_request', prId, 'DELETE', user, existing.pr_number);
      return { status: 200, payload: { ok: true } };
    });
    return sendJson(res, result.status, result.payload);
  }

  const prActionMatch = pathname.match(/^\/api\/purchase-requests\/(\d+)\/(submit|approve|reject)$/);
  if (prActionMatch && method === 'POST') {
    if (!requireWriter(user, res)) return;
    const prId = Number(prActionMatch[1]);
    const action = prActionMatch[2];
    const body = action === 'reject' ? await readJsonBody(req, res) : {};
    if (body === PAYLOAD_TOO_LARGE) return;
    if (body === INVALID_JSON) return sendJson(res, 400, { error: 'Invalid JSON' });

    const result = withTransaction(db, () => {
      const existing = db.prepare('SELECT * FROM purchase_requests WHERE id = ?').get(prId);
      if (!existing) return { status: 404, payload: { error: 'Purchase request not found' } };

      if (action === 'submit') {
        if (existing.status !== 'draft') {
          return { status: 409, payload: { error: 'Only draft purchase requests can be submitted' } };
        }
        const info = db
          .prepare(
            "UPDATE purchase_requests SET status = 'pending_approval', updated_at = datetime('now') WHERE id = ? AND status = 'draft'"
          )
          .run(prId);
        if (Number(info.changes) !== 1) {
          return { status: 409, payload: { error: 'Only draft purchase requests can be submitted' } };
        }
        recordAudit('purchase_request', prId, 'SUBMIT', user, existing.pr_number);
        return { status: 200, payload: { item: getPrById(prId) } };
      }

      if (user.role === 'manager' && existing.amount_cents > MANAGER_APPROVAL_LIMIT_CENTS) {
        return { status: 403, payload: { error: 'Managers cannot decide purchase requests above $10,000' } };
      }
      if (existing.status !== 'pending_approval') {
        return { status: 409, payload: { error: 'Only pending_approval purchase requests can be decided' } };
      }

      if (action === 'approve') {
        const info = db
          .prepare(
            `UPDATE purchase_requests
             SET status = 'approved', approved_by = ?, rejection_reason = NULL, updated_at = datetime('now')
             WHERE id = ? AND status = 'pending_approval'`
          )
          .run(user.id, prId);
        if (Number(info.changes) !== 1) {
          return { status: 409, payload: { error: 'Only pending_approval purchase requests can be decided' } };
        }
        recordAudit('purchase_request', prId, 'APPROVE', user, existing.pr_number);
        return { status: 200, payload: { item: getPrById(prId) } };
      }

      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (!reason || reason.length > 500) {
        return { status: 422, payload: { error: 'Rejection reason is required (1-500 chars)' } };
      }
      const info = db
        .prepare(
          `UPDATE purchase_requests
           SET status = 'rejected', approved_by = ?, rejection_reason = ?, updated_at = datetime('now')
           WHERE id = ? AND status = 'pending_approval'`
        )
        .run(user.id, reason, prId);
      if (Number(info.changes) !== 1) {
        return { status: 409, payload: { error: 'Only pending_approval purchase requests can be decided' } };
      }
      recordAudit('purchase_request', prId, 'REJECT', user, reason);
      return { status: 200, payload: { item: getPrById(prId) } };
    });
    return sendJson(res, result.status, result.payload);
  }

  if (method === 'GET' && pathname === '/api/audit-logs') {
    const entityType = (url.searchParams.get('entityType') || '').trim();
    const rawEntityId = url.searchParams.get('entityId');
    let logs;
    if (rawEntityId !== null && rawEntityId !== '') {
      const entityId = Number(rawEntityId);
      if (!Number.isInteger(entityId) || entityId <= 0) {
        return sendJson(res, 422, { error: 'Invalid entityId' });
      }
      if (entityType) {
        logs = db
          .prepare('SELECT * FROM audit_logs WHERE entity_type = ? AND entity_id = ? ORDER BY id ASC')
          .all(entityType, entityId);
      } else {
        logs = db
          .prepare('SELECT * FROM audit_logs WHERE entity_id = ? ORDER BY id ASC')
          .all(entityId);
      }
    } else {
      logs = db.prepare('SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100').all();
    }
    return sendJson(res, 200, { logs });
  }

  return sendJson(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);

    if (req.method === 'GET' && url.pathname === '/healthz') {
      db.prepare('SELECT 1').get();
      return sendJson(res, 200, { ok: true });
    }

    if (url.pathname.startsWith('/api/')) {
      return await handleApi(req, res, url);
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      const asset = STATIC_ALLOWLIST.get(url.pathname);
      if (asset) {
        const content = fs.readFileSync(path.join(PUBLIC_DIR, asset.file));
        return send(
          res,
          200,
          { 'Content-Type': asset.type },
          req.method === 'HEAD' ? undefined : content
        );
      }
    }

    return sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error(err);
    return sendJson(res, 500, { error: 'Internal server error' });
  }
});

function shutdown() {
  server.closeAllConnections?.();
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

server.listen(PORT, HOST, () => {
  console.log(`LedgerFlow listening on http://${HOST}:${PORT}`);
});
