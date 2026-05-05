// Relay abstraction — wraps onoff Gpio for active-high or active-low relay modules.
// In mock mode, state is tracked in memory with no hardware access.

const { getGpioBase } = require('./gpio-base')

let Gpio
try {
  Gpio = require('onoff').Gpio
} catch (_) {
  Gpio = null
}

class Relay {
  constructor(name, pin, activeHigh = true, mock = false) {
    this.name = name
    this.pin = pin
    this.activeHigh = activeHigh
    this.mock = mock
    this._on = false

    if (!mock && Gpio) {
      this._gpio = new Gpio(pin + getGpioBase(), 'out')
      this._write(false)
    }
  }

  get isOn() {
    return this._on
  }

  set(on) {
    this._on = on
    if (!this.mock && this._gpio) {
      this._write(on)
    }
    console.log(`[relay:${this.name}] ${on ? 'ON' : 'OFF'}`)
  }

  on() { this.set(true) }
  off() { this.set(false) }
  toggle() { this.set(!this._on) }

  destroy() {
    if (this._gpio) {
      this._write(false)
      this._gpio.unexport()
    }
  }

  _write(on) {
    const value = this.activeHigh ? (on ? 1 : 0) : (on ? 0 : 1)
    this._gpio.writeSync(value)
  }
}

// PairedRelay — two physical relays that always switch together.
// Used for the heater to break both legs of the AC circuit simultaneously.
class PairedRelay {
  constructor(name, relayA, relayB) {
    this.name   = name
    this._a     = relayA
    this._b     = relayB
    this._on    = false
  }

  get isOn() { return this._on }

  set(on) {
    this._on = on
    this._a.set(on)
    this._b.set(on)
  }

  on()     { this.set(true) }
  off()    { this.set(false) }
  toggle() { this.set(!this._on) }

  destroy() {
    this._a.destroy()
    this._b.destroy()
  }
}

module.exports = { Relay, PairedRelay }
