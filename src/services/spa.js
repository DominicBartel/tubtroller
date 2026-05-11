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
      mode:                 'off',
      devMode:              mock,
      pumpOn:               false,
      heaterOn:             false,
      blowerOn:             false,
      flowDetected:         false,
      currentTemp:          null,
      rawTemp:              null,
      currentResistance:    null,
      setpoint:             config.thermostat.defaultSetpoint,
      lastUpdated:          null,
      safetyTripped:        false,
      tempAvailable:        hardware.temperature.available !== false,
      overheatEnabled:      hardware.overheat.enabled !== false,
      overheatTripped:      false,
      unit:                 config.display?.unit ?? 'fahrenheit',
      minSetpoint:          config.thermostat.minSetpoint,
      maxSetpoint:          config.thermostat.maxSetpoint,
      heaterOffAt:          null,   // timestamp of last control-loop off
      heaterLastToggleTemp: null,   // temp at last control-loop on/off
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
    this.hardware.temperature.onReading(({ temperature, resistance }) => {
      this.state.rawTemp          = temperature
      this.state.currentTemp      = temperature
      this.state.currentResistance= resistance ?? null
      this.state.lastUpdated      = Date.now()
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

    // Entering auto fresh — clear the off-cooldown so heater can respond immediately
    if (mode === 'auto') this.state.heaterOffAt = null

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
    this.history.setSetting('setpoint', temp)
    this._controlLoop()
    this.emit('state', this.getState())
  }

  setUnit(unit) {
    if (unit !== 'celsius' && unit !== 'fahrenheit') throw new Error(`Invalid unit: ${unit}`)
    this.state.unit = unit
    this.history.setSetting('unit', unit)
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
    return { ...this.state, calibration: this.cfg.calibration }
  }

  // ─── thermostat ─────────────────────────────────────────────────────────────

  _controlLoop() {
    if (this.state.mode !== 'auto') return
    if (!this.state.tempAvailable) return
    if (this.state.currentTemp === null) return
    this._safetyCheck()
    if (this.state.safetyTripped) return

    const { hysteresisCelsius, maxSetpoint } = this.cfg.thermostat
    const { currentTemp, setpoint, heaterOn } = this.state

    // Max temp: always cut immediately regardless of other guards
    if (heaterOn && currentTemp >= maxSetpoint) {
      this._turnHeaterOff(currentTemp, setpoint)
      return
    }

    const shouldHeat = this.state.flowDetected && (
      (!heaterOn && currentTemp < setpoint - hysteresisCelsius) ||
      (heaterOn  && currentTemp < setpoint)
    )

    if (shouldHeat && !heaterOn) {
      const now = Date.now()
      // Must have been off for at least 1 minute
      if (this.state.heaterOffAt !== null && now - this.state.heaterOffAt < 60_000) return
      // Temp must have dropped ≥1°C from the temp when heater last turned off
      if (this.state.heaterLastToggleTemp !== null && currentTemp > this.state.heaterLastToggleTemp - 1) return
      this._turnHeaterOn(currentTemp, setpoint)
    } else if (!shouldHeat && heaterOn) {
      // Temp must have risen ≥1°C from the temp when heater last turned on
      if (this.state.heaterLastToggleTemp !== null && currentTemp < this.state.heaterLastToggleTemp + 1) return
      this._turnHeaterOff(currentTemp, setpoint)
    }
  }

  _turnHeaterOn(currentTemp, setpoint) {
    this._relayOn('heater')
    this.state.heaterOn           = true
    this.state.heaterLastToggleTemp = currentTemp
    this.history.recordEvent('heater_on', { temp: currentTemp, setpoint })
    this.emit('state', this.getState())
  }

  _turnHeaterOff(currentTemp, setpoint) {
    this._relayOff('heater')
    this.state.heaterOn           = false
    this.state.heaterOffAt        = Date.now()
    this.state.heaterLastToggleTemp = currentTemp
    this.history.recordEvent('heater_off', { temp: currentTemp, setpoint })
    this.emit('state', this.getState())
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

  addCalibrationPoint(actualTempC) {
    if (this.state.rawTemp === null)           throw new Error('No temperature reading available')
    if (this.state.currentResistance === null) throw new Error('No resistance reading available')

    const newPoint = {
      resistance:       parseFloat(this.state.currentResistance.toFixed(2)),
      uncalibratedTemp: this.state.rawTemp,
      actualTemp:       parseFloat(actualTempC.toFixed(4)),
      timestamp:        Date.now(),
    }

    const points = [...(this.cfg.calibration?.points ?? []), newPoint]
      .sort((a, b) => b.resistance - a.resistance)
      .slice(-10)

    this._saveCalibration(points)
    console.log(`[spa] Calibration: added R=${newPoint.resistance}Ω → ${actualTempC.toFixed(2)}°C (${points.length} point(s))`)
    this.emit('state', this.getState())
    return { points }
  }

  removeCalibrationPoint(index) {
    const points = [...(this.cfg.calibration?.points ?? [])]
    if (index < 0 || index >= points.length) throw new Error('Invalid calibration point index')
    points.splice(index, 1)
    this._saveCalibration(points)
    this.emit('state', this.getState())
    return { points }
  }

  clearCalibration() {
    this._saveCalibration([])
    this.emit('state', this.getState())
  }

  _saveCalibration(points) {
    this.cfg.calibration = { points }
    this.history.setSetting('calibration', points)
  }

  _applyCalibration() {
    const points = this.cfg.calibration?.points ?? []
    if (!points.length || this.state.currentResistance === null) return

    const R   = this.state.currentResistance
    // Already sorted descending by R (cold = high R first), but re-sort defensively
    const pts = [...points].sort((a, b) => b.resistance - a.resistance)

    let corrected
    if (pts.length === 1) {
      // Single point: flat offset
      corrected = this.state.currentTemp + (pts[0].actualTemp - pts[0].uncalibratedTemp)
    } else {
      let p1, p2

      if (R >= pts[0].resistance) {
        // Colder than all points — extrapolate from coldest pair
        p1 = pts[0]; p2 = pts[1]
      } else if (R <= pts[pts.length - 1].resistance) {
        // Hotter than all points — extrapolate from hottest pair
        p1 = pts[pts.length - 2]; p2 = pts[pts.length - 1]
      } else {
        // Find bracketing pair (p1 is colder/higher-R side)
        for (let i = 0; i < pts.length - 1; i++) {
          if (R <= pts[i].resistance && R >= pts[i + 1].resistance) {
            p1 = pts[i]; p2 = pts[i + 1]; break
          }
        }
      }

      // Interpolate: t=0 at p1 (high R, cold), t=1 at p2 (low R, hot)
      const t = (p1.resistance - R) / (p1.resistance - p2.resistance)
      corrected = p1.actualTemp + t * (p2.actualTemp - p1.actualTemp)
    }

    this.state.currentTemp = parseFloat(corrected.toFixed(2))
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
