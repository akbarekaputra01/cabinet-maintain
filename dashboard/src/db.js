import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DASHBOARD_ROOT } from './config.js';

const VALID_DOOR_STATUS = new Set(['OPEN', 'CLOSED']);

/**
 * Mengelola database SQLite untuk status kabinet, direktori kartu RFID, dan log audit.
 */
export class CabtainDb {
  constructor(dbPath, defaultCabinetId = 'KP_G1_1_101', seedUids = []) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');

    const schemaSql = fs.readFileSync(path.join(DASHBOARD_ROOT, 'schema.sql'), 'utf8');
    this.db.exec(schemaSql);

    this.defaultCabinetId = defaultCabinetId;
    this.ensureDefaultCabinet(defaultCabinetId);
    this.seedCardUsers(seedUids);
  }

  ensureDefaultCabinet(cabinetId) {
    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO cabinets
          (cabinet_id, name, location, lock_status, door_status, forced_open_alarm, online, updated_at)
         VALUES (?, ?, ?, 'LOCKED', 'CLOSED', 0, 0, ?)`
      )
      .run(cabinetId, `Cabinet ${cabinetId}`, 'Ruang Operasional / Server', nowIso);
  }

  seedCardUsers(uids) {
    const nowIso = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT OR IGNORE INTO card_users (uid, owner_name, role, created_at)
       VALUES (?, ?, ?, ?)`
    );
    uids.forEach((uid, index) => {
      const normalized = String(uid).trim().toUpperCase();
      if (!normalized) return;
      stmt.run(normalized, `Petugas #${index + 1}`, 'Authorized Staff', nowIso);
    });
  }

  /**
   * Memvalidasi, mencatat event ke access_logs, dan memperbarui state kabinet.
   */
  ingestEvent(payload, source = 'mqtt') {
    if (!payload || typeof payload !== 'object') {
      throw new Error('Payload harus berupa objek JSON.');
    }

    const cabinetId = String(payload.cabinet_id || '').trim();
    const event = String(payload.event || '').trim().toUpperCase();
    const doorStatus = String(payload.door_status || '').trim().toUpperCase();
    const uid =
      payload.uid === null || payload.uid === undefined || payload.uid === ''
        ? null
        : String(payload.uid).trim().toUpperCase();
    const deviceTimestamp = Number.isFinite(Number(payload.timestamp))
      ? Math.max(0, Math.trunc(Number(payload.timestamp)))
      : 0;

    if (!cabinetId || !event) {
      throw new Error('Field cabinet_id dan event wajib diisi.');
    }
    if (!VALID_DOOR_STATUS.has(doorStatus)) {
      throw new Error('Field door_status harus OPEN atau CLOSED.');
    }

    const nowIso = new Date().toISOString();
    const eventAtIso =
      deviceTimestamp > 1700000000
        ? new Date(deviceTimestamp * 1000).toISOString()
        : nowIso;

    this.ensureDefaultCabinet(cabinetId);

    const existing = this.db
      .prepare('SELECT * FROM cabinets WHERE cabinet_id = ?')
      .get(cabinetId);

    let lockStatus = existing.lock_status;
    let forcedOpenAlarm = existing.forced_open_alarm;
    let waitingTapOutSince = existing.waiting_tap_out_since;
    const online = 1;

    switch (event) {
      case 'ACCESS_GRANTED':
        lockStatus = 'UNLOCKED';
        waitingTapOutSince = null;
        break;
      case 'DOOR_OPEN':
        if (lockStatus === 'WAITING_TAP_OUT') {
          lockStatus = 'UNLOCKED';
        }
        waitingTapOutSince = null;
        break;
      case 'DOOR_CLOSED_WAITING_FOR_TAP_OUT':
        lockStatus = 'WAITING_TAP_OUT';
        waitingTapOutSince = eventAtIso;
        break;
      case 'USER_TAP_OUT_LOCKED':
      case 'AUTO_LOCK':
        lockStatus = 'LOCKED';
        waitingTapOutSince = null;
        break;
      case 'FORCED_OPEN':
        forcedOpenAlarm = 1;
        break;
      case 'FORCED_OPEN_CLOSED':
        forcedOpenAlarm = 0;
        break;
      default:
        break;
    }

    const rawJson = JSON.stringify({
      cabinet_id: cabinetId,
      uid,
      event,
      door_status: doorStatus,
      timestamp: deviceTimestamp,
    });

    this.db.exec('BEGIN');
    try {
      const insertResult = this.db
        .prepare(
          `INSERT INTO access_logs
            (cabinet_id, uid, event, door_status, device_timestamp, received_at, source, raw_payload)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(cabinetId, uid, event, doorStatus, deviceTimestamp, nowIso, source, rawJson);

      this.db
        .prepare(
          `UPDATE cabinets
           SET lock_status = ?,
               door_status = ?,
               forced_open_alarm = ?,
               online = ?,
               last_uid = COALESCE(?, last_uid),
               last_event = ?,
               last_event_at = ?,
               waiting_tap_out_since = ?,
               updated_at = ?
           WHERE cabinet_id = ?`
        )
        .run(
          lockStatus,
          doorStatus,
          forcedOpenAlarm,
          online,
          uid,
          event,
          eventAtIso,
          waitingTapOutSince,
          nowIso,
          cabinetId
        );

      this.db.exec('COMMIT');

      const logEntry = this.getLogById(Number(insertResult.lastInsertRowid));
      const cabinet = this.getCabinet(cabinetId);
      return { logEntry, cabinet };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  getCabinet(cabinetId) {
    return this.db
      .prepare(
        `SELECT c.*, cu.owner_name AS last_owner_name, cu.role AS last_owner_role
         FROM cabinets c
         LEFT JOIN card_users cu ON cu.uid = c.last_uid
         WHERE c.cabinet_id = ?`
      )
      .get(cabinetId);
  }

  listCabinets() {
    return this.db
      .prepare(
        `SELECT c.*, cu.owner_name AS last_owner_name, cu.role AS last_owner_role
         FROM cabinets c
         LEFT JOIN card_users cu ON cu.uid = c.last_uid
         ORDER BY c.cabinet_id ASC`
      )
      .all();
  }

  getLogById(id) {
    return this.db
      .prepare(
        `SELECT l.*, cu.owner_name, cu.role
         FROM access_logs l
         LEFT JOIN card_users cu ON cu.uid = l.uid
         WHERE l.id = ?`
      )
      .get(id);
  }

  listLogs({ cabinetId = '', event = '', search = '', limit = 100, offset = 0 } = {}) {
    const conditions = [];
    const params = [];

    if (cabinetId) {
      conditions.push('l.cabinet_id = ?');
      params.push(cabinetId);
    }
    if (event) {
      conditions.push('l.event = ?');
      params.push(event);
    }
    if (search) {
      const like = `%${search.trim()}%`;
      conditions.push('(COALESCE(l.uid, \'\') LIKE ? OR COALESCE(cu.owner_name, \'\') LIKE ? OR l.event LIKE ?)');
      params.push(like, like, like);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const safeLimit = Math.min(Math.max(1, Number(limit) || 100), 500);
    const safeOffset = Math.max(0, Number(offset) || 0);

    const rows = this.db
      .prepare(
        `SELECT l.*, cu.owner_name, cu.role
         FROM access_logs l
         LEFT JOIN card_users cu ON cu.uid = l.uid
         ${whereClause}
         ORDER BY l.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...params, safeLimit, safeOffset);

    const totalRow = this.db
      .prepare(
        `SELECT COUNT(*) AS total
         FROM access_logs l
         LEFT JOIN card_users cu ON cu.uid = l.uid
         ${whereClause}`
      )
      .get(...params);

    return { rows, total: totalRow.total };
  }

  getStats() {
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const summary = this.db
      .prepare(
        `SELECT
           COUNT(*) AS total_events,
           SUM(CASE WHEN received_at LIKE ? THEN 1 ELSE 0 END) AS today_events,
           SUM(CASE WHEN event = 'ACCESS_GRANTED' THEN 1 ELSE 0 END) AS total_granted,
           SUM(CASE WHEN event = 'ACCESS_DENIED' THEN 1 ELSE 0 END) AS total_denied,
           SUM(CASE WHEN event = 'FORCED_OPEN' THEN 1 ELSE 0 END) AS total_forced_open,
           SUM(CASE WHEN event = 'AUTO_LOCK' THEN 1 ELSE 0 END) AS total_auto_lock
         FROM access_logs`
      )
      .get(`${todayPrefix}%`);

    return {
      total_events: summary.total_events || 0,
      today_events: summary.today_events || 0,
      total_granted: summary.total_granted || 0,
      total_denied: summary.total_denied || 0,
      total_forced_open: summary.total_forced_open || 0,
      total_auto_lock: summary.total_auto_lock || 0,
    };
  }

  listCardUsers() {
    return this.db
      .prepare('SELECT * FROM card_users ORDER BY created_at ASC, uid ASC')
      .all();
  }

  upsertCardUser(uid, ownerName, role = '') {
    const normalizedUid = String(uid || '').trim().toUpperCase();
    const cleanName = String(ownerName || '').trim();
    const cleanRole = String(role || '').trim();

    if (!normalizedUid || !cleanName) {
      throw new Error('UID dan nama petugas wajib diisi.');
    }

    const nowIso = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO card_users (uid, owner_name, role, created_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(uid) DO UPDATE SET
           owner_name = excluded.owner_name,
           role = excluded.role`
      )
      .run(normalizedUid, cleanName, cleanRole, nowIso);

    return this.db.prepare('SELECT * FROM card_users WHERE uid = ?').get(normalizedUid);
  }

  deleteCardUser(uid) {
    const normalizedUid = String(uid || '').trim().toUpperCase();
    const result = this.db.prepare('DELETE FROM card_users WHERE uid = ?').run(normalizedUid);
    return result.changes > 0;
  }

  updateCabinetMeta(cabinetId, name, location) {
    const cleanName = String(name || '').trim();
    const cleanLocation = String(location || '').trim();
    if (!cleanName) {
      throw new Error('Nama kabinet wajib diisi.');
    }
    this.db
      .prepare('UPDATE cabinets SET name = ?, location = ?, updated_at = ? WHERE cabinet_id = ?')
      .run(cleanName, cleanLocation, new Date().toISOString(), cabinetId);
    return this.getCabinet(cabinetId);
  }

  clearLogs() {
    this.db.exec('DELETE FROM access_logs;');
  }
}
