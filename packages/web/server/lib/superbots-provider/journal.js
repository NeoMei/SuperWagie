import fs from 'node:fs/promises';
import path from 'node:path';
import { loadSqliteOpener } from '../message-search/sqlite.js';
import { digest } from './contract.js';

export async function openJournal(dataDir) {
  const folder = path.join(dataDir, 'superbots-provider');
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  const open = loadSqliteOpener();
  if (!open) throw new Error('storage');
  // Only the poller holding this kernel lock may recover interrupted work.
  const lease = open(path.join(folder, 'lease.sqlite'));
  let db;
  try {
    lease.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
    db = open(path.join(folder, 'provider.sqlite'));
    db.exec(`
      PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS admissions (
        grant_id TEXT PRIMARY KEY, admission TEXT NOT NULL, challenge_hash TEXT NOT NULL,
        view_rev INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS work (
        id TEXT PRIMARY KEY, fingerprint TEXT, subject TEXT NOT NULL, state TEXT NOT NULL,
        probe TEXT UNIQUE, attempt TEXT UNIQUE, meter TEXT, receipt TEXT, updated INTEGER NOT NULL
      );
      UPDATE work SET state='unknown' WHERE state='running';
    `);
    // Grants and work expire within minutes. Keep unresolved attempts for
    // reconciliation, even when their original request can no longer run.
    db.run("DELETE FROM work WHERE state IN ('done','cancelled') AND updated < ? AND (meter IS NULL OR json_extract(meter,'$.state')='reported')", [Date.now() - 30 * 86400000]);
  } catch (error) {
    db?.close();
    lease.close();
    throw error;
  }
  return {
    close() {
      db.close();
      lease.close();
    },
    read(grantId) {
      return db.get('SELECT admission AS admissionId, challenge_hash AS challengeHash, view_rev AS viewRev FROM admissions WHERE grant_id=?', [grantId]);
    },
    connect(grantId, { admissionId, challenge }) {
      db.run('INSERT INTO admissions (grant_id,admission,challenge_hash) VALUES (?,?,?)', [grantId, admissionId, digest(challenge)]);
    },
    advance(grantId, rev) {
      db.run('UPDATE admissions SET view_rev=? WHERE grant_id=?', [rev, grantId]);
    },
    cancel(id, subject) {
      const row = db.get('SELECT subject,state FROM work WHERE id=?', [id]);
      if (row) return row.subject === subject && row.state === 'running';
      db.run("INSERT INTO work(id,subject,state,updated) VALUES (?,?,'cancelled',?)", [id, subject, Date.now()]);
      return true;
    },
    begin(id, fingerprint, subject) {
      const row = db.get('SELECT fingerprint, state FROM work WHERE id=?', [id]);
      if (row) {
        if (row.state !== 'cancelled' && row.fingerprint !== fingerprint) throw new Error('conflict');
        return false;
      }
      db.run("INSERT INTO work(id,fingerprint,subject,state,updated) VALUES (?,?,?,'running',?)", [id, fingerprint, subject, Date.now()]);
      return true;
    },
    reserveProbe(id, grantId, ctx) {
      db.run('UPDATE work SET probe=? WHERE id=?', [digest(grantId, ctx.admissionId, ctx.probe.probeRef), id]);
    },
    record(id, meter) {
      db.run('UPDATE work SET attempt=?,meter=?,updated=? WHERE id=?', [meter.attemptId, JSON.stringify(meter), Date.now(), id]);
    },
    status(id, subject) {
      const row = db.get('SELECT state,meter,receipt FROM work WHERE id=? AND subject=?', [id, subject]);
      return row && { state: row.state, meter: JSON.parse(row.meter), receipt: row.receipt };
    },
    finish(id, receipt) {
      const state = receipt ? 'done' : 'unknown';
      db.run('UPDATE work SET state=?,receipt=?,updated=? WHERE id=?', [state, receipt, Date.now(), id]);
    },
  };
}
