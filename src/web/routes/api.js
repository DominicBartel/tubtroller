const { Router } = require('express')

function createApiRouter(spa, history, hardware, mock = false) {
  const router = Router()

  // Current state
  router.get('/state', (req, res) => {
    res.json(spa.getState())
  })

  // Set mode: { mode: 'off' | 'pump' | 'auto' }
  router.post('/mode', (req, res) => {
    try {
      const { mode } = req.body
      spa.setMode(mode)
      res.json({ ok: true, state: spa.getState() })
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message })
    }
  })

  // Set target temperature: { temp: number }
  router.post('/setpoint', (req, res) => {
    try {
      const temp = parseFloat(req.body.temp)
      if (isNaN(temp)) return res.status(400).json({ ok: false, error: 'temp must be a number' })
      spa.setSetpoint(temp)
      res.json({ ok: true, state: spa.getState() })
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message })
    }
  })

  // Blower toggle: { on: boolean }
  router.post('/blower', (req, res) => {
    try {
      const on = req.body.on === true || req.body.on === 'true'
      spa.setBlower(on)
      res.json({ ok: true, state: spa.getState() })
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message })
    }
  })

  // Calibration: { actualTemp: number }
  router.post('/calibrate', (req, res) => {
    try {
      const actualTemp = parseFloat(req.body.actualTemp)
      if (isNaN(actualTemp)) return res.status(400).json({ ok: false, error: 'actualTemp must be a number' })
      const result = spa.addCalibrationPoint(actualTemp)
      res.json({ ok: true, ...result })
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message })
    }
  })

  // Direct relay control — bypasses mode logic, for manual testing
  router.post('/relay/:name', (req, res) => {
    const relay = hardware.relays[req.params.name]
    if (!relay) return res.status(404).json({ ok: false, error: `No relay: ${req.params.name}` })
    const on = req.body.on === true || req.body.on === 'true'
    relay.set(on)
    res.json({ ok: true, relay: req.params.name, on })
  })

  // Display unit
  router.post('/settings/unit', (req, res) => {
    try {
      spa.setUnit(req.body.unit)
      res.json({ ok: true, unit: req.body.unit })
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message })
    }
  })

  router.delete('/calibrate', (req, res) => {
    spa.clearCalibration()
    res.json({ ok: true })
  })

  router.delete('/calibrate/:index', (req, res) => {
    try {
      const index = parseInt(req.params.index)
      if (isNaN(index)) return res.status(400).json({ ok: false, error: 'index must be a number' })
      const result = spa.removeCalibrationPoint(index)
      res.json({ ok: true, ...result })
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message })
    }
  })

  // ── Dev/mock-only routes ────────────────────────────────────────────────────
  if (mock) {
    router.post('/dev/flow', (req, res) => {
      const on = req.body.on === true || req.body.on === 'true'
      hardware.flow.simulateFlow(on)
      res.json({ ok: true, flow: on })
    })

    router.post('/dev/overheat', (req, res) => {
      const tripped = req.body.tripped === true || req.body.tripped === 'true'
      hardware.overheat.simulateTrip?.(tripped)
      res.json({ ok: true, tripped })
    })

    router.post('/dev/temp', (req, res) => {
      const temp = parseFloat(req.body.temp)
      if (isNaN(temp)) return res.status(400).json({ ok: false, error: 'temp must be a number' })
      hardware.temperature.simulateReading?.(temp)
      res.json({ ok: true, temp })
    })

    router.post('/dev/relay/:name', (req, res) => {
      const relay = hardware.relays[req.params.name]
      if (!relay) return res.status(404).json({ ok: false, error: `No relay: ${req.params.name}` })
      const on = req.body.on === true || req.body.on === 'true'
      relay.set(on)
      res.json({ ok: true, relay: req.params.name, on })
    })
  }

  // History readings: ?period=1h|24h|7d|30d
  router.get('/history/readings', (req, res) => {
    const period = req.query.period || '24h'
    res.json(history.getReadings(period))
  })

  // History events: ?period=1h|24h|7d|30d
  router.get('/history/events', (req, res) => {
    const period = req.query.period || '24h'
    res.json(history.getEvents(period))
  })

  // Stats: ?period=1h|24h|7d|30d
  router.get('/history/stats', (req, res) => {
    const period = req.query.period || '24h'
    res.json(history.getStats(period))
  })

  return router
}

module.exports = { createApiRouter }
