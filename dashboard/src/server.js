import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DASHBOARD_ROOT, loadConfig } from './config.js';
import { CabtainDb } from './db.js';
import { CabtainMqttService } from './mqttClient.js';

const PUBLIC_DIR = path.join(DASHBOARD_ROOT, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const config = loadConfig();
const db = new CabtainDb(config.dbPath, config.defaultCabinetId, config.allowedUids);
const sseClients = new Set();

function broadcastSse(message) {
  const chunk = `event: ${message.type}\ndata: ${JSON.stringify(message.data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(chunk);
    } catch {
      sseClients.delete(res);
    }
  }
}

const mqttService = new CabtainMqttService(config.mqtt, db, broadcastSse);

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;

    req.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > 64 * 1024) {
        reject(new Error('Body terlalu besar.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error('Format JSON tidak valid.'));
      }
    });

    req.on('error', reject);
  });
}

function escapeCsvCell(value) {
  const str = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@]/.test(str) ? `'${str}` : str;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replaceAll('"', '""')}"`;
  }
  return safe;
}

function serveStaticFile(reqPath, res) {
  const normalizedPath = reqPath === '/' ? '/index.html' : reqPath;
  const resolved = path.resolve(PUBLIC_DIR, `.${normalizedPath}`);

  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== path.join(PUBLIC_DIR, 'index.html')) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    sendJson(res, 404, { error: 'Not found' });
    return;
  }

  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
  });
  fs.createReadStream(resolved).pipe(res);
}

function getFullState() {
  return {
    mqtt: mqttService.getStatus(),
    cabinets: db.listCabinets(),
    stats: db.getStats(),
    cards: db.listCardUsers(),
    recentLogs: db.listLogs({ limit: 80 }).rows,
  };
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = reqUrl.pathname;

  try {
    if (req.method === 'GET' && pathname === '/api/state') {
      sendJson(res, 200, getFullState());
      return;
    }

    if (req.method === 'GET' && pathname === '/api/logs') {
      const data = db.listLogs({
        cabinetId: reqUrl.searchParams.get('cabinet_id') || '',
        event: reqUrl.searchParams.get('event') || '',
        search: reqUrl.searchParams.get('search') || '',
        limit: reqUrl.searchParams.get('limit') || 100,
        offset: reqUrl.searchParams.get('offset') || 0,
      });
      sendJson(res, 200, data);
      return;
    }

    if (req.method === 'GET' && pathname === '/api/logs/export.csv') {
      const { rows } = db.listLogs({
        cabinetId: reqUrl.searchParams.get('cabinet_id') || '',
        event: reqUrl.searchParams.get('event') || '',
        search: reqUrl.searchParams.get('search') || '',
        limit: 500,
      });
      const header = [
        'id',
        'received_at',
        'cabinet_id',
        'event',
        'door_status',
        'uid',
        'owner_name',
        'role',
        'source',
        'device_timestamp',
      ];
      const lines = [header.join(',')];
      for (const row of rows) {
        lines.push(
          [
            row.id,
            row.received_at,
            row.cabinet_id,
            row.event,
            row.door_status,
            row.uid || '',
            row.owner_name || '',
            row.role || '',
            row.source,
            row.device_timestamp,
          ]
            .map(escapeCsvCell)
            .join(',')
        );
      }

      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="cabtain-access-logs.csv"',
      });
      res.end(lines.join('\r\n'));
      return;
    }

    if (req.method === 'GET' && pathname === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      res.write(`event: state\ndata: ${JSON.stringify(getFullState())}\n\n`);
      sseClients.add(res);

      const keepAliveTimer = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {
          clearInterval(keepAliveTimer);
          sseClients.delete(res);
        }
      }, 20000);

      req.on('close', () => {
        clearInterval(keepAliveTimer);
        sseClients.delete(res);
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/cards') {
      const body = await readJsonBody(req);
      const card = db.upsertCardUser(body.uid, body.owner_name, body.role || '');
      const state = getFullState();
      broadcastSse({ type: 'state', data: state });
      sendJson(res, 200, { card, state });
      return;
    }

    if (req.method === 'DELETE' && pathname.startsWith('/api/cards/')) {
      const uid = decodeURIComponent(pathname.slice('/api/cards/'.length));
      const deleted = db.deleteCardUser(uid);
      if (!deleted) {
        sendJson(res, 404, { error: 'UID tidak ditemukan.' });
        return;
      }
      const state = getFullState();
      broadcastSse({ type: 'state', data: state });
      sendJson(res, 200, { deleted: true, state });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/simulate') {
      const body = await readJsonBody(req);
      const cabinetId = String(body.cabinet_id || config.defaultCabinetId).trim();
      const event = String(body.event || '').trim().toUpperCase();
      const existingCabinet = db.getCabinet(cabinetId);
      const fallbackDoor =
        event === 'DOOR_OPEN' || event === 'FORCED_OPEN'
          ? 'OPEN'
          : event === 'DOOR_CLOSED_WAITING_FOR_TAP_OUT' ||
              event === 'FORCED_OPEN_CLOSED' ||
              event === 'USER_TAP_OUT_LOCKED' ||
              event === 'AUTO_LOCK'
            ? 'CLOSED'
            : existingCabinet?.door_status || 'CLOSED';

      const payload = {
        cabinet_id: cabinetId,
        uid: body.uid ?? null,
        event,
        door_status: body.door_status || fallbackDoor,
        timestamp: Math.floor(Date.now() / 1000),
      };

      const result = db.ingestEvent(payload, 'simulator');
      const eventBundle = {
        ...result,
        stats: db.getStats(),
        mqtt: mqttService.getStatus(),
      };
      broadcastSse({ type: 'event', data: eventBundle });
      sendJson(res, 200, eventBundle);
      return;
    }

    if (req.method === 'POST' && pathname === '/api/logs/clear') {
      db.clearLogs();
      const state = getFullState();
      broadcastSse({ type: 'state', data: state });
      sendJson(res, 200, { cleared: true, state });
      return;
    }

    if (req.method === 'GET') {
      serveStaticFile(pathname, res);
      return;
    }

    sendJson(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    sendJson(res, 400, { error: err.message || 'Bad request' });
  }
});

mqttService.start();

server.listen(config.port, () => {
  console.log(`[CABTAIN Dashboard] Berjalan di http://localhost:${config.port}`);
  console.log(`[SQLite] Database: ${config.dbPath}`);
});

function shutdown() {
  mqttService.stop();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
