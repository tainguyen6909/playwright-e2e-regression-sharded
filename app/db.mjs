import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DEFAULT_DB_PATH = process.env.DB_PATH || '/tmp/ledgerflow.db';

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  return `${salt}:${sha256Hex(`${salt}:${password}`)}`;
}

export function verifyPassword(password, storedHash) {
  if (typeof storedHash !== 'string' || !storedHash.includes(':')) {
    const dummy = Buffer.alloc(32);
    crypto.timingSafeEqual(dummy, dummy);
    return false;
  }
  const [salt, expectedHex] = storedHash.split(':');
  if (!salt || !expectedHex || expectedHex.length !== 64) return false;
  const actualBuf = Buffer.from(sha256Hex(`${salt}:${password}`), 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors if transaction was already aborted
    }
    throw err;
  }
}

export function openDatabase(dbPath = DEFAULT_DB_PATH) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('admin', 'manager', 'viewer')),
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS vendors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS purchase_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pr_number TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      vendor_id INTEGER NOT NULL REFERENCES vendors(id) ON DELETE RESTRICT,
      amount_cents INTEGER NOT NULL CHECK(amount_cents > 0),
      justification TEXT NOT NULL,
      tag TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'pending_approval', 'approved', 'rejected')),
      rejection_reason TEXT,
      created_by INTEGER NOT NULL REFERENCES users(id),
      approved_by INTEGER REFERENCES users(id),
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL,
      entity_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      actor_id INTEGER NOT NULL REFERENCES users(id),
      actor_email TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_pr_status ON purchase_requests(status);
    CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_logs(entity_type, entity_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
  `);

  seedDatabase(db);
  return db;
}

function seedDatabase(db) {
  withTransaction(db, () => {
    const insertUser = db.prepare(
      'INSERT OR IGNORE INTO users (email, name, role, password_hash) VALUES (?, ?, ?, ?)'
    );
    const seedUsers = [
      ['admin@ledgerflow.local', 'Admin User', 'admin', 'AdminFlow-2026!'],
      ['manager@ledgerflow.local', 'Manager User', 'manager', 'ManagerFlow-2026!'],
      ['viewer@ledgerflow.local', 'Viewer User', 'viewer', 'ViewerFlow-2026!'],
    ];
    for (const [email, name, role, password] of seedUsers) {
      insertUser.run(email, name, role, hashPassword(password));
    }

    const insertVendor = db.prepare(
      "INSERT OR IGNORE INTO vendors (code, name, status) VALUES (?, ?, 'active')"
    );
    const seedVendors = [
      ['VEND-CLOUD', 'CloudScale Infrastructure'],
      ['VEND-SEC', 'Sentinel Security Ops'],
      ['VEND-DATA', 'DataCore Analytics'],
    ];
    for (const [code, name] of seedVendors) {
      insertVendor.run(code, name);
    }

    const getUser = db.prepare('SELECT id, email FROM users WHERE email = ?');
    const getVendor = db.prepare('SELECT id FROM vendors WHERE code = ?');
    const admin = getUser.get('admin@ledgerflow.local');
    const manager = getUser.get('manager@ledgerflow.local');
    const vendCloud = getVendor.get('VEND-CLOUD');
    const vendSec = getVendor.get('VEND-SEC');
    const vendData = getVendor.get('VEND-DATA');

    const insertPr = db.prepare(
      `INSERT OR IGNORE INTO purchase_requests
        (pr_number, title, vendor_id, amount_cents, justification, tag, status, created_by, approved_by)
       VALUES (?, ?, ?, ?, ?, '', ?, ?, ?)`
    );
    const insertAudit = db.prepare(
      `INSERT INTO audit_logs (entity_type, entity_id, action, actor_id, actor_email, details)
       VALUES ('purchase_request', ?, ?, ?, ?, ?)`
    );

    const seedPrs = [
      {
        prNumber: 'PR-SEED-001',
        title: 'Cloud Compute Nodes Q4',
        vendorId: vendCloud.id,
        amountCents: 450000,
        justification: 'Autoscaling cluster capacity',
        status: 'draft',
        createdBy: manager,
        approvedBy: null,
      },
      {
        prNumber: 'PR-SEED-002',
        title: 'Annual Security Audit',
        vendorId: vendSec.id,
        amountCents: 1500000,
        justification: 'External penetration testing',
        status: 'pending_approval',
        createdBy: manager,
        approvedBy: null,
      },
      {
        prNumber: 'PR-SEED-003',
        title: 'Warehouse ETL Licenses',
        vendorId: vendData.id,
        amountCents: 800000,
        justification: 'Reporting pipeline renewal',
        status: 'approved',
        createdBy: admin,
        approvedBy: admin,
      },
    ];

    for (const pr of seedPrs) {
      const info = insertPr.run(
        pr.prNumber,
        pr.title,
        pr.vendorId,
        pr.amountCents,
        pr.justification,
        pr.status,
        pr.createdBy.id,
        pr.approvedBy ? pr.approvedBy.id : null
      );
      if (Number(info.changes) > 0) {
        const prId = Number(info.lastInsertRowid);
        insertAudit.run(prId, 'CREATE', pr.createdBy.id, pr.createdBy.email, `${pr.prNumber} ${pr.title}`);
      }
    }
  });
}

export function allocateNextPrNumber(db) {
  const row = db
    .prepare(
      `SELECT
         COALESCE(MAX(CASE WHEN pr_number GLOB 'PR-[0-9]*' THEN CAST(SUBSTR(pr_number, 4) AS INTEGER) ELSE 3 END), 3) AS max_num,
         COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'purchase_requests'), 3) AS seq
       FROM purchase_requests`
    )
    .get();
  const nextNum = Math.max(Number(row.max_num), Number(row.seq), 3) + 1;
  return { id: nextNum, prNumber: `PR-${String(nextNum).padStart(4, '0')}` };
}
