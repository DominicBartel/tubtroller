// Overheat provider: normally-closed (NC) bimetallic cutout switch on GPIO
//
// The JW6-III (and similar NC thermal switches) are closed at normal temperature
// and open when the rated temperature is exceeded. They reset automatically
// when cooled.
//
// Wiring:
//   One terminal → GPIO pin (internal pull-up enabled)
//   Other terminal → GND
//
// Logic:
//   Normal (closed): GPIO reads LOW  → overheat = false
//   Tripped (open):  GPIO floats HIGH via pull-up → overheat = true
//
// The hardware AC cutout is primary — this GPIO monitor is additive.
// When tripped, the spa service also cuts the heater relay and logs the event.

let Gpio
try {
  Gpio = require('onoff').Gpio
} catch (_) {
  Gpio = null
}

class NCSwitch {
  constructor(config, mock = false) {
    this.cfg = {
      pin:        config.pin        ?? 23,
      debounceMs: config.debounceMs ?? 100,
    }
    this.mock       = mock
    this._gpio      = null
    this._tripped   = false
    this._callbacks = []
  }

  async init() {
    if (this.mock) {
      console.log('[overheat:nc-switch] Mock mode — simulating normal (not tripped)')
      return
    }

    if (!Gpio) throw new Error('[overheat:nc-switch] onoff not available')

    // activeLow: true — pin reads 1 (true) when switch opens (overheat)
    this._gpio = new Gpio(this.cfg.pin, 'in', 'both', {
      debounceTimeout: this.cfg.debounceMs,
      activeLow: true,
    })

    // Read initial state
    this._setTripped(this._gpio.readSync() === 1)

    this._gpio.watch((err, value) => {
      if (err) return
      this._setTripped(value === 1)
    })

    console.log(`[overheat:nc-switch] Watching pin BCM ${this.cfg.pin} — ${this._tripped ? 'TRIPPED' : 'normal'}`)
  }

  // For mock/test use
  simulateTrip(tripped) {
    if (this.mock) this._setTripped(tripped)
  }

  isTripped() {
    return this._tripped
  }

  onChange(cb) {
    this._callbacks.push(cb)
  }

  destroy() {
    if (this._gpio) this._gpio.unexport()
  }

  _setTripped(tripped) {
    if (tripped === this._tripped) return
    this._tripped = tripped
    console.log(`[overheat:nc-switch] ${tripped ? 'TRIPPED — overheat detected' : 'Reset — temperature normal'}`)
    for (const cb of this._callbacks) cb(tripped)
  }
}

module.exports = { NCSwitch }
