// SpaController — the main state machine.
//
// Modes:
//   'off'   — all relays off, blower also forced off
//   'pump'  — pump relay on, no heating, blower independently controllable
//   'auto'  — pump on, heater (both legs) controlled by thermostat, blower independently controllable
//
// Safety invariant (enforced continuously):
//   Heater relay (both legs simultaneously via PairedRelay) is ONLY ever on
//   when flow is detected AND mode is 'auto'.
//   Any loss of flow immediately cuts the heater, regardless of mode.

const { EventEmitter } = require('events')

const VALID_MODES = ['off', 'pump', 'auto']

class SpaController extends EventEmitter {
  constructor(hardware, history, config, mock = false) {
    super()
    this.hardware = hardware
    this.history  = history
    this.cfg      = config

    this.state = {
      mode:             'off',
      devMode:          mock,
      pumpOn:           false,
      heaterOn:         false,
      blowerOn:         false,
      flowDetected:     false,
      currentTemp:      null,
      setpoint:         config.thermostat.defaultSetpoint,
      lastUpdated:      null,
      safetyTripped:    false,
      tempAvailable:    hardware.temperature.available !== false,
      overheatEnabled:  hardware.overheat.enabled !== false,
      overheatTripped:  false,
      unit:             config.display?.unit ?? 'fahrenheit',
      minSetpoint:      config.thermostat.minSetpoint,
      maxSetpoint:      config.thermostat.maxSetpoint,
    }

    this._controlInterval = null
  }

  // ─── lifecycle ──────────────────────────────────────────────────────────────

  async start() {
    // Ensure everything is off at startup
    this._relayOff('pump')
    this._relayOff('heater')
    this._relayOff('blower')

    // Subscribe to temperature readings
    this.hardware.temperature.onReading(({ temperature }) => {
      this.state.currentTemp = temperature
      this.state.lastUpdated = Date.now()
      this._applyCalibration()
      this._controlLoop()
      this.emit('state', this.getState())
    })

    // Subscribe to overheat switch
    this.hardware.overheat.onChange((tripped) => {
      this.state.overheatTripped = tripped
      if (tripped) {
        this._relayOff('heater')
        this.state.heaterOn    = false
        this.state.safetyTripped = true
        this.history.recordEvent('safety_overheat', { reason: 'thermal_cutout_tripped' })
        this.emit('safety', { type: 'overheat', reason: 'thermal_cutout_tripped' })
        console.warn('[spa] SAFETY: heater cut — overheat switch tripped')
      } else {
        this.history.recordEvent('overheat_reset', {})
        console.log('[spa] Overheat switch reset — temperature normal')
      }
      this.emit('state', this.getState())
    })

    // Subscribe to flow changes
    this.hardware.flow.onChange((detected) => {
      this.state.flowDetected = detected
      if (!detected) this._safetyCheck()
      this._controlLoop()
      this.history.recordEvent('flow_change', { detected })
      this.emit('state', this.getState())
    })

    // Periodic control loop as a fallback even without new temp readings
    this._controlInterval = setInterval(() => this._controlLoop(), 5000)

    console.log('[spa] Controller started')
  }

  async stop() {
    if (this._controlInterval) clearInterval(this._controlInterval)
    this.setMode('off')
    console.log('[spa] Controller stopped')
  }

  // ─── commands ───────────────────────────────────────────────────────────────

  setMode(mode) {
    if (!VALID_MODES.includes(mode)) throw new Error(`Invalid mode: ${mode}`)

    const prev = this.state.mode
    this.state.mode = mode
    this.state.safetyTripped = false

    if (mode === 'off') {
      this._relayOff('pump')
      this._relayOff('heater')
      this._relayOff('blower')
      this.state.pumpOn   = false
      this.state.heaterOn = false
      this.state.blowerOn = false
    } else {
      // pump or auto — pump on
      this._relayOn('pump')
      this.state.pumpOn = true
      if (mode !== 'auto') {
        this._relayOff('heater')
        this.state.heaterOn = false
      }
    }

    this.history.recordEvent('mode_change', { from: prev, to: mode })
    this._controlLoop()
    this.emit('state', this.getState())
    console.log(`[spa] Mode: ${prev} → ${mode}`)
  }

  setSetpoint(temp) {
    const { minSetpoint, maxSetpoint } = this.cfg.thermostat
    if (temp < minSetpoint || temp > maxSetpoint) {
      throw new Error(`Setpoint ${temp}°C out of range [${minSetpoint}, ${maxSetpoint}]`)
    }
    this.state.setpoint = temp
    this._controlLoop()
    this.emit('state', this.getState())
  }

  setUnit(unit) {
    if (unit !== 'celsius' && unit !== 'fahrenheit') throw new Error(`Invalid unit: ${unit}`)
    const { saveConfig } = require('../config')
    this.cfg.display = { ...this.cfg.display, unit }
    this.state.unit = unit
    saveConfig(this.cfg)
    this.emit('state', this.getState())
  }

  setBlower(on) {
    if (this.state.mode === 'off') throw new Error('Cannot run blower while mode is off')
    this.state.blowerOn = !!on
    on ? this._relayOn('blower') : this._relayOff('blower')
    this.history.recordEvent('blower_' + (on ? 'on' : 'off'), {})
    this.emit('state', this.getState())
  }

  getState() {
    return { ...this.state }
  }

  // ─── thermostat ─────────────────────────────────────────────────────────────

  _controlLoop() {
    if (this.state.mode !== 'auto') return
    if (!this.state.tempAvailable) return
    if (this.state.currentTemp === null) return
    this._safetyCheck()
    if (this.state.safetyTripped) return

    const { hysteresisCelsius } = this.cfg.thermostat
    const { currentTemp, setpoint, heaterOn } = this.state

    const shouldHeat = this.state.flowDetected && (
      (!heaterOn && currentTemp < setpoint - hysteresisCelsius) ||
      (heaterOn  && currentTemp < setpoint)
    )

    if (shouldHeat && !heaterOn) {
      this._relayOn('heater')
      this.state.heaterOn = true
      this.history.recordEvent('heater_on', { temp: currentTemp, setpoint })
      this.emit('state', this.getState())
    } else if (!shouldHeat && heaterOn) {
      this._relayOff('heater')
      this.state.heaterOn = false
      this.history.recordEvent('heater_off', { temp: currentTemp, setpoint })
      this.emit('state', this.getState())
    }
  }

  // ─── safety ─────────────────────────────────────────────────────────────────

  _safetyCheck() {
    if (this.state.heaterOn && !this.state.flowDetected) {
      this._relayOff('heater')
      this.state.heaterOn    = false
      this.state.safetyTripped = true
      this.history.recordEvent('safety_heater_cutoff', { reason: 'flow_lost' })
      this.emit('safety', { type: 'heater_cutoff', reason: 'flow_lost' })
      this.emit('state', this.getState())
      console.warn('[spa] SAFETY: heater cut — flow lost')
    }

    // Resume heater only when both flow is present AND overheat is not tripped
    if (this.state.safetyTripped && this.state.flowDetected && !this.state.overheatTripped && this.state.mode === 'auto') {
      this.state.safetyTripped = false
      this.history.recordEvent('safety_cleared', { reason: 'flow_restored' })
      this.emit('state', this.getState())
      console.log('[spa] Safety cleared — flow restored, resuming thermostat')
    }
  }

  // ─── calibration ────────────────────────────────────────────────────────────

  addCalibrationPoint(actualTemp) {
    if (this.state.currentTemp === null) throw new Error('No temperature reading available')

    const { updateCalibration } = require('../config')
    const points = [...(this.cfg.calibration.points || []), {
      measuredTemp: this.state.currentTemp,
      actualTemp,
      resistance: null,
      timestamp: Date.now(),
    }]

    // Recompute calibration from stored points
    let offset = 0
    let beta   = this.cfg.hardware?.temperature?.config?.betaCoefficient ?? null

    if (points.length === 1) {
      offset = actualTemp - points[0].measuredTemp
    } else if (points.length >= 2) {
      // Two-point: derive actual offset from most recent pair
      const p1 = points[points.length - 2]
      const p2 = points[points.length - 1]
      offset = ((p2.actualTemp - p2.measuredTemp) + (p1.actualTemp - p1.measuredTemp)) / 2
    }

    this.cfg.calibration = { offset, points: points.slice(-10) }
    updateCalibration(this.cfg, this.cfg.calibration)

    console.log(`[spa] Calibration: offset=${offset.toFixed(2)}°C (${points.length} point(s))`)
    this.emit('state', this.getState())
    return { offset, points: this.cfg.calibration.points }
  }

  removeCalibrationPoint(index) {
    const { updateCalibration } = require('../config')
    const points = [...(this.cfg.calibration.points || [])]
    if (index < 0 || index >= points.length) throw new Error('Invalid calibration point index')
    points.splice(index, 1)

    let offset = 0
    if (points.length === 1) {
      offset = points[0].actualTemp - points[0].measuredTemp
    } else if (points.length >= 2) {
      const p1 = points[points.length - 2]
      const p2 = points[points.length - 1]
      offset = ((p2.actualTemp - p2.measuredTemp) + (p1.actualTemp - p1.measuredTemp)) / 2
    }

    this.cfg.calibration = { offset, points }
    updateCalibration(this.cfg, this.cfg.calibration)
    this.emit('state', this.getState())
    return { offset, points }
  }

  clearCalibration() {
    const { updateCalibration } = require('../config')
    this.cfg.calibration = { offset: 0, points: [] }
    updateCalibration(this.cfg, this.cfg.calibration)
    this.emit('state', this.getState())
  }

  _applyCalibration() {
    const offset = this.cfg.calibration?.offset ?? 0
    if (offset !== 0 && this.state.currentTemp !== null) {
      this.state.currentTemp = parseFloat((this.state.currentTemp + offset).toFixed(2))
    }
  }

  // ─── relay helpers ───────────────────────────────────────────────────────────

  _relayOn(name) {
    if (this.hardware.relays[name]) this.hardware.relays[name].on()
  }

  _relayOff(name) {
    if (this.hardware.relays[name]) this.hardware.relays[name].off()
  }
}

module.exports = { SpaController }
