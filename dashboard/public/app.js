const AUTO_LOCK_MS = 30000;

const state = {
  mqtt: null,
  cabinets: [],
  stats: null,
  cards: [],
  logs: [],
};

const el = {
  mqttBadge: document.getElementById('mqttBadge'),
  mqttText: document.getElementById('mqttText'),
  sseBadge: document.getElementById('sseBadge'),
  sseText: document.getElementById('sseText'),
  alarmBanner: document.getElementById('alarmBanner'),
  alarmText: document.getElementById('alarmText'),
  cabinetTitle: document.getElementById('cabinetTitle'),
  cabinetLocation: document.getElementById('cabinetLocation'),
  deviceOnlinePill: document.getElementById('deviceOnlinePill'),
  lockStatusValue: document.getElementById('lockStatusValue'),
  doorStatusValue: document.getElementById('doorStatusValue'),
  securityValue: document.getElementById('securityValue'),
  autoLockBox: document.getElementById('autoLockBox'),
  autoLockCountdown: document.getElementById('autoLockCountdown'),
  autoLockProgress: document.getElementById('autoLockProgress'),
  lastActorText: document.getElementById('lastActorText'),
  lastEventText: document.getElementById('lastEventText'),
  kpiToday: document.getElementById('kpiToday'),
  kpiTotal: document.getElementById('kpiTotal'),
  kpiGranted: document.getElementById('kpiGranted'),
  kpiDenied: document.getElementById('kpiDenied'),
  kpiForced: document.getElementById('kpiForced'),
  kpiAutoLock: document.getElementById('kpiAutoLock'),
  searchInput: document.getElementById('searchInput'),
  eventFilter: document.getElementById('eventFilter'),
  exportCsvBtn: document.getElementById('exportCsvBtn'),
  clearLogsBtn: document.getElementById('clearLogsBtn'),
  logsTableBody: document.getElementById('logsTableBody'),
  simUidInput: document.getElementById('simUidInput'),
  cardForm: document.getElementById('cardForm'),
  cardUidInput: document.getElementById('cardUidInput'),
  cardNameInput: document.getElementById('cardNameInput'),
  cardRoleInput: document.getElementById('cardRoleInput'),
  cardsList: document.getElementById('cardsList'),
};

function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatDateTime(isoString) {
  if (!isoString) return '-';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function getEventBadgeClass(event) {
  switch (event) {
    case 'ACCESS_GRANTED':
    case 'USER_TAP_OUT_LOCKED':
    case 'FORCED_OPEN_CLOSED':
      return 'badge-green';
    case 'FORCED_OPEN':
    case 'ACCESS_DENIED':
      return 'badge-red';
    case 'DOOR_CLOSED_WAITING_FOR_TAP_OUT':
    case 'AUTO_LOCK':
      return 'badge-amber';
    case 'DOOR_OPEN':
    case 'DEVICE_ONLINE':
      return 'badge-blue';
    default:
      return 'badge-neutral';
  }
}

function renderMqttStatus() {
  const mqtt = state.mqtt;
  if (!mqtt) return;

  el.mqttBadge.className = 'status-pill';
  if (mqtt.state === 'connected') {
    el.mqttBadge.classList.add('status-ok');
    el.mqttText.textContent = `MQTT: Connected (${mqtt.topic})`;
  } else if (mqtt.state === 'connecting' || mqtt.state === 'reconnecting') {
    el.mqttBadge.classList.add('status-warn');
    el.mqttText.textContent = 'MQTT: Menghubungkan...';
  } else if (mqtt.state === 'unconfigured') {
    el.mqttBadge.classList.add('status-warn');
    el.mqttText.textContent = 'MQTT: Kredensial belum diisi (Mode Lokal)';
  } else {
    el.mqttBadge.classList.add('status-err');
    el.mqttText.textContent = `MQTT: ${mqtt.state}${mqtt.lastError ? ` (${mqtt.lastError})` : ''}`;
  }
}

function renderCabinet() {
  const cabinet = state.cabinets[0];
  if (!cabinet) return;

  el.cabinetTitle.textContent = cabinet.cabinet_id;
  el.cabinetLocation.textContent = cabinet.location || 'Ruang Operasional';

  if (cabinet.online) {
    el.deviceOnlinePill.className = 'badge badge-green';
    el.deviceOnlinePill.textContent = 'ONLINE';
  } else {
    el.deviceOnlinePill.className = 'badge badge-neutral';
    el.deviceOnlinePill.textContent = 'MENUNGGU DATA';
  }

  el.lockStatusValue.textContent = cabinet.lock_status;
  el.lockStatusValue.className = 'state-value';
  if (cabinet.lock_status === 'UNLOCKED') {
    el.lockStatusValue.classList.add('state-unlocked');
  } else if (cabinet.lock_status === 'WAITING_TAP_OUT') {
    el.lockStatusValue.classList.add('state-waiting');
  } else {
    el.lockStatusValue.classList.add('state-locked');
  }

  el.doorStatusValue.textContent = cabinet.door_status;
  el.doorStatusValue.className = `state-value ${cabinet.door_status === 'OPEN' ? 'text-amber' : ''}`;

  if (cabinet.forced_open_alarm) {
    el.securityValue.textContent = 'FORCED OPEN!';
    el.securityValue.className = 'state-value state-alarm';
    el.alarmBanner.classList.remove('hidden');
    el.alarmText.textContent = `Kabinet ${cabinet.cabinet_id} terbuka paksa saat terkunci (${formatDateTime(cabinet.last_event_at)}).`;
  } else {
    el.securityValue.textContent = 'AMAN';
    el.securityValue.className = 'state-value state-ok';
    el.alarmBanner.classList.add('hidden');
  }

  if (cabinet.last_uid) {
    el.lastActorText.textContent = cabinet.last_owner_name
      ? `${cabinet.last_owner_name} (${cabinet.last_uid})`
      : cabinet.last_uid;
  } else {
    el.lastActorText.textContent = '-';
  }

  el.lastEventText.textContent = cabinet.last_event
    ? `${cabinet.last_event} · ${formatDateTime(cabinet.last_event_at)}`
    : '-';

  updateAutoLockTimer();
}

function updateAutoLockTimer() {
  const cabinet = state.cabinets[0];
  if (!cabinet || cabinet.lock_status !== 'WAITING_TAP_OUT' || !cabinet.waiting_tap_out_since) {
    el.autoLockBox.classList.add('hidden');
    return;
  }

  const startedAt = new Date(cabinet.waiting_tap_out_since).getTime();
  const elapsed = Math.max(0, Date.now() - startedAt);
  const remainingMs = Math.max(0, AUTO_LOCK_MS - elapsed);
  const remainingSec = Math.ceil(remainingMs / 1000);
  const pct = Math.max(0, Math.min(100, (remainingMs / AUTO_LOCK_MS) * 100));

  el.autoLockBox.classList.remove('hidden');
  el.autoLockCountdown.textContent = `${remainingSec}s`;
  el.autoLockProgress.style.width = `${pct}%`;
}

function renderStats() {
  const s = state.stats;
  if (!s) return;
  el.kpiToday.textContent = s.today_events;
  el.kpiTotal.textContent = s.total_events;
  el.kpiGranted.textContent = s.total_granted;
  el.kpiDenied.textContent = s.total_denied;
  el.kpiForced.textContent = s.total_forced_open;
  el.kpiAutoLock.textContent = s.total_auto_lock;
}

function renderLogs() {
  const search = el.searchInput.value.trim().toLowerCase();
  const eventFilter = el.eventFilter.value;

  const filtered = state.logs.filter((row) => {
    if (eventFilter && row.event !== eventFilter) return false;
    if (!search) return true;
    const haystack = `${row.uid || ''} ${row.owner_name || ''} ${row.event}`.toLowerCase();
    return haystack.includes(search);
  });

  const exportUrl = new URL('/api/logs/export.csv', window.location.origin);
  if (eventFilter) exportUrl.searchParams.set('event', eventFilter);
  if (search) exportUrl.searchParams.set('search', search);
  el.exportCsvBtn.href = exportUrl.pathname + exportUrl.search;

  if (filtered.length === 0) {
    el.logsTableBody.innerHTML =
      '<tr><td colspan="5" class="empty-cell">Belum ada log yang sesuai filter.</td></tr>';
    return;
  }

  el.logsTableBody.innerHTML = filtered
    .map((row) => {
      const actor = row.uid
        ? row.owner_name
          ? `<strong>${escapeHtml(row.owner_name)}</strong> <span class="muted mono small">(${escapeHtml(row.uid)})</span>`
          : `<span class="mono">${escapeHtml(row.uid)}</span>`
        : '<span class="muted">-</span>';

      const doorClass = row.door_status === 'OPEN' ? 'badge-amber' : 'badge-neutral';
      const srcClass = row.source === 'mqtt' ? 'badge-blue' : 'badge-neutral';

      return `
        <tr>
          <td class="muted">${escapeHtml(formatDateTime(row.received_at))}</td>
          <td><span class="badge ${getEventBadgeClass(row.event)}">${escapeHtml(row.event)}</span></td>
          <td><span class="badge ${doorClass}">${escapeHtml(row.door_status)}</span></td>
          <td>${actor}</td>
          <td><span class="badge ${srcClass}">${escapeHtml(row.source.toUpperCase())}</span></td>
        </tr>
      `;
    })
    .join('');
}

function renderCards() {
  if (state.cards.length === 0) {
    el.cardsList.innerHTML = '<li class="muted small">Belum ada kartu terdaftar di direktori.</li>';
    return;
  }

  el.cardsList.innerHTML = state.cards
    .map(
      (card) => `
      <li class="card-item">
        <div class="card-item-meta">
          <strong>${escapeHtml(card.owner_name)}</strong>
          <span class="muted small mono">${escapeHtml(card.uid)}${card.role ? ` · ${escapeHtml(card.role)}` : ''}</span>
        </div>
        <button class="btn btn-danger-ghost btn-xs" data-delete-uid="${escapeHtml(card.uid)}" type="button">Hapus</button>
      </li>
    `
    )
    .join('');
}

function renderAll() {
  renderMqttStatus();
  renderCabinet();
  renderStats();
  renderLogs();
  renderCards();
}

function connectStream() {
  const evtSource = new EventSource('/api/stream');

  evtSource.onopen = () => {
    el.sseBadge.className = 'status-pill status-ok';
    el.sseText.textContent = 'Stream: Live';
  };

  evtSource.onerror = () => {
    el.sseBadge.className = 'status-pill status-warn';
    el.sseText.textContent = 'Stream: Reconnecting...';
  };

  evtSource.addEventListener('state', (e) => {
    const payload = JSON.parse(e.data);
    state.mqtt = payload.mqtt;
    state.cabinets = payload.cabinets || [];
    state.stats = payload.stats;
    state.cards = payload.cards || [];
    state.logs = payload.recentLogs || [];
    renderAll();
  });

  evtSource.addEventListener('mqtt_status', (e) => {
    const payload = JSON.parse(e.data);
    state.mqtt = payload.mqtt;
    renderMqttStatus();
  });

  evtSource.addEventListener('event', (e) => {
    const payload = JSON.parse(e.data);
    if (payload.mqtt) state.mqtt = payload.mqtt;
    if (payload.stats) state.stats = payload.stats;
    if (payload.cabinet) {
      const idx = state.cabinets.findIndex((c) => c.cabinet_id === payload.cabinet.cabinet_id);
      if (idx >= 0) state.cabinets[idx] = payload.cabinet;
      else state.cabinets.unshift(payload.cabinet);
    }
    if (payload.logEntry) {
      state.logs.unshift(payload.logEntry);
      if (state.logs.length > 150) state.logs.length = 150;
    }
    renderAll();
  });
}

el.searchInput.addEventListener('input', renderLogs);
el.eventFilter.addEventListener('change', renderLogs);

document.querySelectorAll('[data-sim]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const event = btn.dataset.sim;
    const useUid = btn.dataset.useUid === '1';
    const uid = useUid ? el.simUidInput.value.trim().toUpperCase() || 'F1:C5:BC:0A' : null;
    await fetch('/api/simulate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ event, uid }),
    });
  });
});

el.cardForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const res = await fetch('/api/cards', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      uid: el.cardUidInput.value,
      owner_name: el.cardNameInput.value,
      role: el.cardRoleInput.value,
    }),
  });
  if (res.ok) {
    el.cardForm.reset();
  }
});

el.cardsList.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-delete-uid]');
  if (!btn) return;
  const uid = btn.dataset.deleteUid;
  await fetch(`/api/cards/${encodeURIComponent(uid)}`, { method: 'DELETE' });
});

el.clearLogsBtn.addEventListener('click', async () => {
  if (!window.confirm('Hapus semua riwayat access log di SQLite?')) return;
  await fetch('/api/logs/clear', { method: 'POST' });
});

setInterval(updateAutoLockTimer, 500);
connectStream();
