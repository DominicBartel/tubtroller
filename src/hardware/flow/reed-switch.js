// Flow provider: reed switch (2-wire) on GPIO
//
// Two detection modes (set in config.mode):
//
//   "pulse"  — counts GPIO transitions per interval; flow = any pulses
//              in the last noFlowTimeoutMs. Suits impeller-type flow meters.
//
//   "switch" — treats pin as a simple open/closed switch; HIGH (or LOW
//              when activeLow) means flow present. Suits inline flow switches.
//
// Wiring:
//   One reed switch lead → GPIO pin
//   Other lead → GND
//   Internal pull-up enabled (activeLow: true, the common case)

const { getGpioBase } = require('../gpio-base')

let Gpio
try {
  Gpio = require('onoff').Gpio
} catch (_) {
  Gpio = null
}

class ReedSwitchFlow {
  constructor(config, mock = false) {
    this.cfg = {
      pin:              config.pin              ?? 18,
      activeLow:        config.activeLow        ?? true,
      debounceMs:       config.debounceMs       ?? 50,
      mode:             config.mode             ?? 'pulse',
      noFlowTimeoutMs:  config.noFlowTimeoutMs  ?? 4000,
    }
    this.mock = mock
    this._gpio = null
    this._flowDetected = false
    this._lastPulseAt = 0
    this._watchdog = null
    this._callbacks = []
  }

  async init() {
    if (this.mock) {
      console.log('[flow:reed] Mock mode — simulating no flow')
      return
    }

    if (!Gpio) throw new Error('[flow:reed] onoff not available')

    const edge = this.cfg.mode === 'pulse' ? 'both' : 'both'
    this._gpio = new Gpio(this.cfg.pin + getGpioBase(), 'in', edge, {
      debounceTimeout: this.cfg.debounceMs,
      activeLow: this.cfg.activeLow,
    })

    if (this.cfg.mode === 'switch') {
      // Read initial state
      this._setFlow(this._gpio.readSync() === 1)
      this._gpio.watch((err, value) => {
        if (err) return
        this._setFlow(value === 1)
      })
    } else {
      // Pulse mode — watch for transitions, set watchdog
      this._gpio.watch((err) => {
        if (err) return
        this._lastPulseAt = Date.now()
        if (!this._flowDetected) this._setFlow(true)
      })
      this._watchdog = setInterval(() => {
        if (this._flowDetected && Date.now() - this._lastPulseAt > this.cfg.noFlowTimeoutMs) {
          this._setFlow(false)
        }
      }, 500)
    }

    console.log(`[flow:reed] Watching pin BCM ${this.cfg.pin} in ${this.cfg.mode} mode`)
  }

  // Call this in mock mode to simulate flow changes for testing
  simulateFlow(on) {
    if (this.mock) this._setFlow(on)
  }

  isFlowing() {
    return this._flowDetected
  }

  onChange(cb) {
    this._callbacks.push(cb)
  }

  destroy() {
    if (this._watchdog) clearInterval(this._watchdog)
    if (this._gpio) this._gpio.unexport()
  }

  _setFlow(detected) {
    if (detected === this._flowDetected) return
    this._flowDetected = detected
    console.log(`[flow:reed] Flow ${detected ? 'DETECTED' : 'LOST'}`)
    for (const cb of this._callbacks) cb(detected)
  }
}

module.exports = { ReedSwitchFlow }
