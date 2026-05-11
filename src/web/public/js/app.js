/* global Chart, io */
'use strict'

// ── Socket connection ────────────────────────────────────────────────────────
const socket = io()
const $connBadge = document.getElementById('connection-badge')

socket.on('connect', () => {
  $connBadge.textContent = 'Online'
  $connBadge.className = 'badge badge--online'
  refreshState()
})
socket.on('disconnect', () => { $connBadge.textContent = 'Offline'; $connBadge.className = 'badge badge--offline' })

// ── Thermostat bounds (Celsius, updated from state) ───────────────────────────
let _minSetpoint = 20
let _maxSetpoint = 40

// ── Unit conversion ───────────────────────────────────────────────────────────
let currentUnit = 'fahrenheit'

function toDisplay(c) {
  if (c === null || c === undefined) return null
  return currentUnit === 'fahrenheit' ? parseFloat((c * 9 / 5 + 32).toFixed(1)) : c
}

function fromDisplay(val) {
  return currentUnit === 'fahrenheit' ? (val - 32) * 5 / 9 : val
}

function unitLabel() { return currentUnit === 'fahrenheit' ? '°F' : '°C' }

function applyUnit(unit) {
  currentUnit = unit
  document.getElementById('unit-f').classList.toggle('active', unit === 'fahrenheit')
  document.getElementById('unit-c').classList.toggle('active', unit === 'celsius')
  document.querySelectorAll('.temp-unit').forEach(el => { el.textContent = unitLabel() })
  document.querySelectorAll('.stat-unit-label').forEach(el => {
    el.textContent = el.textContent.replace(/°[FC]/, unitLabel())
  })
  document.getElementById('dev-temp-input').placeholder = unitLabel()
  document.getElementById('cal-input').placeholder = `Actual ${unitLabel()}`
}

socket.on('state',  state => applyState(state))
socket.on('safety', ev    => showSafetyWarning(ev))

// ── State fetch ───────────────────────────────────────────────────────────────
async function refreshState() {
  try {
    const state = await fetch('/api/state').then(r => r.json())
    applyState(state)
  } catch (err) {
    console.error('Failed to fetch state:', err)
  }
}

// ── Tab navigation ───────────────────────────────────────────────────────────
document.querySelectorAll('.tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('tab--active'))
    document.querySelectorAll('.tab-content').forEach(s => s.classList.remove('tab-content--active'))
    btn.classList.add('tab--active')
    document.getElementById(`tab-${btn.dataset.tab}`).classList.add('tab-content--active')
    refreshState()
    if (btn.dataset.tab === 'history') loadHistory(activePeriod)
  })
})

// ── State rendering ──────────────────────────────────────────────────────────
function applyState(state) {
  maybeShowDevPanel(state)
  if (state.unit) applyUnit(state.unit)
  if (state.minSetpoint != null) _minSetpoint = state.minSetpoint
  if (state.maxSetpoint != null) _maxSetpoint = state.maxSetpoint
  // Temp sensor availability
  const noTempWarning = document.getElementById('no-temp-warning')
  const autoBtn = document.querySelector('.btn--mode[data-mode="auto"]')
  if (state.tempAvailable === false) {
    noTempWarning.classList.remove('hidden')
    autoBtn.disabled = true
    autoBtn.title = 'Unavailable — no temperature sensor'
  } else {
    noTempWarning.classList.add('hidden')
    autoBtn.disabled = false
    autoBtn.title = ''
  }

  // Temperature
  const dispTemp = toDisplay(state.currentTemp)
  document.getElementById('current-temp').textContent =
    dispTemp !== null ? dispTemp.toFixed(1) : '--.-'

  // Setpoint
  const dispSp = toDisplay(state.setpoint)
  document.getElementById('setpoint-val').textContent =
    dispSp !== undefined && dispSp !== null ? dispSp.toFixed(1) : '--'

  // Mode buttons
  document.querySelectorAll('.btn--mode').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.mode === state.mode)
  })

  // Indicators
  setIndicator('status-pump',   state.pumpOn)
  setIndicator('status-heater', state.heaterOn)
  setIndicator('status-flow',   state.flowDetected)
  setIndicator('status-blower', state.blowerOn)

  // Relay state dots in settings
  setRelayDot('pump',   state.pumpOn)
  setRelayDot('heater', state.heaterOn)
  setRelayDot('blower', state.blowerOn)

  // Blower button — enabled only when mode is not 'off'
  const blowerBtn = document.getElementById('blower-toggle')
  blowerBtn.disabled = state.mode === 'off'
  blowerBtn.textContent = state.blowerOn ? 'Blower On' : 'Blower Off'
  blowerBtn.classList.toggle('active', !!state.blowerOn)

  // Safety (flow loss)
  const warning = document.getElementById('safety-warning')
  warning.classList.toggle('hidden', !state.safetyTripped)

  // Calibration points (included in state)
  if (state.calibration?.points != null) {
    renderCalibrationPoints(state.calibration.points)
  }
}

function setIndicator(id, on) {
  document.getElementById(id).classList.toggle('on', !!on)
}

function setRelayDot(name, on) {
  const el = document.getElementById(`relay-state-${name}`)
  if (el) el.classList.toggle('on', !!on)
}

function showSafetyWarning(ev) {
  const w = document.getElementById('safety-warning')
  w.textContent = `⚠ Heater cut — ${ev.reason === 'flow_lost' ? 'flow lost' : ev.reason}`
  w.classList.remove('hidden')
}

// ── Controls ─────────────────────────────────────────────────────────────────

// Mode
document.querySelectorAll('.btn--mode').forEach(btn => {
  btn.addEventListener('click', () => {
    fetch('/api/mode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: btn.dataset.mode }),
    }).catch(console.error)
  })
})

// Setpoint
let _setpointPending = null
let _hintTimer = null

function showSetpointHint(msg) {
  const el = document.getElementById('setpoint-hint')
  el.textContent = msg
  el.classList.remove('hidden')
  clearTimeout(_hintTimer)
  _hintTimer = setTimeout(() => el.classList.add('hidden'), 3000)
}

function hideSetpointHint() {
  clearTimeout(_hintTimer)
  document.getElementById('setpoint-hint').classList.add('hidden')
}

function adjustSetpoint(delta) {
  const step    = currentUnit === 'fahrenheit' ? 1 : 0.5
  const minDisp = toDisplay(_minSetpoint)
  const maxDisp = toDisplay(_maxSetpoint)
  const cur     = parseFloat($spVal.textContent) || minDisp

  if (delta > 0 && cur >= maxDisp) {
    showSetpointHint(`Max temp is ${maxDisp.toFixed(0)}${unitLabel()}`)
    return
  }
  if (delta < 0 && cur <= minDisp) {
    showSetpointHint(`Min temp is ${minDisp.toFixed(0)}${unitLabel()}`)
    return
  }

  const next = Math.min(maxDisp, Math.max(minDisp, Math.round((cur + delta) / step) * step))
  document.getElementById('setpoint-val').textContent = next.toFixed(1)
  hideSetpointHint()

  clearTimeout(_setpointPending)
  _setpointPending = setTimeout(() => {
    fetch('/api/setpoint', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ temp: fromDisplay(next) }),
    }).catch(console.error)
  }, 400)
}

document.getElementById('sp-down').addEventListener('click', () => adjustSetpoint(-1))
document.getElementById('sp-up').addEventListener('click',   () => adjustSetpoint(1))

// Tap-to-edit setpoint
const $spVal   = document.getElementById('setpoint-val')
const $spInput = document.getElementById('setpoint-input')

function commitSetpointInput() {
  const val = parseFloat($spInput.value)
  $spInput.classList.add('hidden')
  $spVal.classList.remove('hidden')
  if (isNaN(val)) return

  const minDisp = toDisplay(_minSetpoint)
  const maxDisp = toDisplay(_maxSetpoint)

  if (val > maxDisp) {
    showSetpointHint(`Max temp is ${maxDisp.toFixed(0)}${unitLabel()} — setting to max`)
  } else if (val < minDisp) {
    showSetpointHint(`Min temp is ${minDisp.toFixed(0)}${unitLabel()} — setting to min`)
  } else {
    hideSetpointHint()
  }

  const celsius = fromDisplay(Math.min(maxDisp, Math.max(minDisp, val)))
  fetch('/api/setpoint', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ temp: celsius }),
  }).catch(console.error)
}

$spVal.addEventListener('click', () => {
  $spInput.value = parseFloat($spVal.textContent) || ''
  $spVal.classList.add('hidden')
  $spInput.classList.remove('hidden')
  $spInput.focus()
  $spInput.select()
})

$spInput.addEventListener('blur', commitSetpointInput)
$spInput.addEventListener('keydown', e => {
  if (e.key === 'Enter') $spInput.blur()
  if (e.key === 'Escape') {
    $spInput.value = ''
    $spInput.blur()
  }
})

// Blower
document.getElementById('blower-toggle').addEventListener('click', () => {
  const currentlyOn = document.getElementById('blower-toggle').classList.contains('active')
  fetch('/api/blower', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ on: !currentlyOn }),
  }).catch(console.error)
})

// ── History ───────────────────────────────────────────────────────────────────
let activePeriod = '1h'
let tempChart = null

function initChart() {
  const ctx = document.getElementById('temp-chart').getContext('2d')
  tempChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        {
          label: 'Temperature',
          data: [],
          borderColor: '#00c9a7',
          backgroundColor: 'rgba(0,201,167,0.08)',
          borderWidth: 2,
          pointRadius: 0,
          tension: 0.3,
          fill: true,
        },
        {
          label: 'Setpoint',
          data: [],
          borderColor: '#8ba5bf',
          borderWidth: 1.5,
          borderDash: [5, 5],
          pointRadius: 0,
          tension: 0,
          fill: false,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: '#8ba5bf', boxWidth: 12 } },
        tooltip: {
          backgroundColor: '#1a2d42',
          titleColor: '#e8f0f7',
          bodyColor: '#8ba5bf',
          callbacks: {
            label: ctx => ` ${ctx.dataset.label}: ${ctx.parsed.y?.toFixed(1)}${unitLabel()}`,
          },
        },
      },
      scales: {
        x: {
          ticks: { color: '#8ba5bf', maxTicksLimit: 8, maxRotation: 0 },
          grid:  { color: 'rgba(255,255,255,0.05)' },
        },
        y: {
          ticks: { color: '#8ba5bf', callback: v => `${v}${unitLabel()}` },
          grid:  { color: 'rgba(255,255,255,0.05)' },
        },
      },
    },
  })
}

async function loadHistory(period) {
  activePeriod = period

  document.querySelectorAll('.btn--period').forEach(b => {
    b.classList.toggle('btn--period-active', b.dataset.period === period)
  })

  const [readings, events, stats] = await Promise.all([
    fetch(`/api/history/readings?period=${period}`).then(r => r.json()),
    fetch(`/api/history/events?period=${period}`).then(r => r.json()),
    fetch(`/api/history/stats?period=${period}`).then(r => r.json()),
  ])

  updateChart(readings, period)
  updateStats(stats)
  updateEventList(events)
}

function updateChart(readings, period) {
  if (!tempChart) initChart()
  const labels = readings.map(r => formatTime(r.ts, period))
  tempChart.data.labels = labels
  tempChart.data.datasets[0].data = readings.map(r => toDisplay(r.temp))
  tempChart.data.datasets[1].data = readings.map(r => toDisplay(r.setpoint))
  tempChart.update('none')
}

function formatTime(ts, period) {
  const d = new Date(ts)
  if (period === '1h')  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (period === '24h') return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function updateStats(stats) {
  document.getElementById('stat-min').textContent  = stats?.min_temp  != null ? toDisplay(stats.min_temp).toFixed(1)  : '--'
  document.getElementById('stat-avg').textContent  = stats?.avg_temp  != null ? toDisplay(stats.avg_temp).toFixed(1)  : '--'
  document.getElementById('stat-max').textContent  = stats?.max_temp  != null ? toDisplay(stats.max_temp).toFixed(1)  : '--'
  document.getElementById('stat-heat').textContent = stats?.heater_minutes?.toFixed(0) ?? '--'
}

function updateEventList(events) {
  const list = document.getElementById('event-list')
  list.innerHTML = ''
  if (!events.length) {
    list.innerHTML = '<li style="color:var(--text-dim);font-size:0.8rem">No events in this period</li>'
    return
  }
  events.slice(0, 50).forEach(ev => {
    const li = document.createElement('li')
    li.innerHTML = `
      <span class="ev-time">${new Date(ev.ts).toLocaleTimeString()}</span>
      <span class="ev-type">${formatEventType(ev.type)}</span>
      <span>${formatEventData(ev.type, ev.data)}</span>
    `
    list.appendChild(li)
  })
}

function formatEventType(type) {
  const map = {
    mode_change:          'Mode',
    heater_on:            'Heater on',
    heater_off:           'Heater off',
    blower_on:            'Blower on',
    blower_off:           'Blower off',
    flow_change:          'Flow',
    safety_heater_cutoff: '⚠ Safety cutoff',
    safety_cleared:       'Safety cleared',
    safety_overheat:      '🌡 Overheat trip',
    overheat_reset:       'Overheat reset',
  }
  return map[type] ?? type
}

function formatEventData(type, data) {
  if (type === 'mode_change')   return `${data.from} → ${data.to}`
  if (type === 'flow_change')   return data.detected ? 'detected' : 'lost'
  if (type === 'heater_on' || type === 'heater_off') return `${toDisplay(data.temp)?.toFixed(1)}${unitLabel()} / target ${toDisplay(data.setpoint)?.toFixed(1)}${unitLabel()}`
  if (data.reason)              return data.reason
  return ''
}

// Period buttons
document.querySelectorAll('.btn--period').forEach(btn => {
  btn.addEventListener('click', () => loadHistory(btn.dataset.period))
})

// Unit toggle
document.getElementById('unit-f').addEventListener('click', () => {
  fetch('/api/settings/unit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ unit: 'fahrenheit' }),
  }).catch(console.error)
})
document.getElementById('unit-c').addEventListener('click', () => {
  fetch('/api/settings/unit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ unit: 'celsius' }),
  }).catch(console.error)
})

// ── Calibration ───────────────────────────────────────────────────────────────

document.getElementById('cal-submit').addEventListener('click', async () => {
  const val = parseFloat(document.getElementById('cal-input').value)
  if (isNaN(val)) {
    document.getElementById('cal-status').textContent = 'Enter a valid temperature.'
    return
  }

  const res = await fetch('/api/calibrate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ actualTemp: fromDisplay(val) }),
  }).then(r => r.json())

  if (res.ok) {
    document.getElementById('cal-status').textContent =
      `Calibration point added (${(res.points ?? []).length} total)`
    document.getElementById('cal-input').value = ''
    renderCalibrationPoints(res.points ?? [])
  } else {
    document.getElementById('cal-status').textContent = `Error: ${res.error}`
  }
})

document.getElementById('cal-clear').addEventListener('click', async () => {
  await fetch('/api/calibrate', { method: 'DELETE' })
  document.getElementById('cal-status').textContent = 'Calibration cleared.'
  renderCalibrationPoints([])
})

function renderCalibrationPoints(points) {
  const el = document.getElementById('cal-points')
  if (!points.length) { el.innerHTML = '<em>No calibration points stored.</em>'; return }
  el.innerHTML = points.map((p, i) => `
    <div class="cal-point">
      <div class="cal-point-info">
        <span class="cal-point-temps">Raw ${toDisplay(p.uncalibratedTemp)?.toFixed(1)}${unitLabel()} → Actual ${toDisplay(p.actualTemp)?.toFixed(1)}${unitLabel()}</span>
        <span class="cal-point-time">${p.timestamp ? new Date(p.timestamp).toLocaleString() : ''}</span>
      </div>
      <button class="btn btn--sm btn--danger" onclick="deleteCalPoint(${i})">Remove</button>
    </div>
  `).join('')
}

async function deleteCalPoint(index) {
  const res = await fetch(`/api/calibrate/${index}`, { method: 'DELETE' }).then(r => r.json())
  if (res.ok) {
    document.getElementById('cal-status').textContent =
      res.points.length ? `Point removed (${res.points.length} remaining).` : 'All calibration points removed.'
    renderCalibrationPoints(res.points ?? [])
  } else {
    document.getElementById('cal-status').textContent = `Error: ${res.error}`
  }
}

// ── Dev panel ─────────────────────────────────────────────────────────────────
let _devPanelShown = false

function maybeShowDevPanel(state) {
  if (_devPanelShown || !state.devMode) return
  _devPanelShown = true
  document.getElementById('dev-panel').classList.remove('hidden')
}

document.querySelectorAll('.dev-relay-on, .dev-relay-off').forEach(btn => {
  btn.addEventListener('click', () => {
    const on = btn.classList.contains('dev-relay-on')
    fetch(`/api/relay/${btn.dataset.relay}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ on }),
    }).catch(console.error)
  })
})

document.getElementById('dev-flow-on').addEventListener('click', () => {
  fetch('/api/dev/flow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ on: true }),
  }).catch(console.error)
})

document.getElementById('dev-flow-off').addEventListener('click', () => {
  fetch('/api/dev/flow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ on: false }),
  }).catch(console.error)
})

document.getElementById('dev-temp-set').addEventListener('click', () => {
  const temp = parseFloat(document.getElementById('dev-temp-input').value)
  if (isNaN(temp)) return
  fetch('/api/dev/temp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ temp }),
  }).catch(console.error)
})

// ── Init ─────────────────────────────────────────────────────────────────────
