// Temperature provider: MAX31865 PT100 RTD via SPI
// Stub — same interface as ads1115-ntc, wired up when needed.
//
// MAX31865 SPI wiring:
//   CLK  → BCM 11 (SCLK)
//   SDO  → BCM 9  (MISO)
//   SDI  → BCM 10 (MOSI)
//   CS   → BCM 7  (CE1) — leaves CE0 free for MCP3008
//   VIN  → 3.3V
//   GND  → GND
//
// config keys:
//   spiBus: 0, spiDevice: 1
//   rtdNominal: 100        (PT100 = 100Ω at 0°C)
//   refResistor: 430       (reference resistor on MAX31865 board, typically 430Ω)
//   wireCount: 2           (2, 3, or 4 wire RTD)
//   sampleIntervalMs: 5000

class MAX31865 {
  constructor(config, mock = false) {
    this.mock = mock
    this.cfg = config
    this._callbacks = []
    this._lastReading = null
    this._interval = null
  }

  async init() {
    if (this.mock) {
      console.log('[temp:max31865] Mock mode')
      this._startMock()
      return
    }
    throw new Error('[temp:max31865] Not yet implemented — contribute an implementation or use ads1115-ntc')
  }

  onReading(cb) { this._callbacks.push(cb) }
  getLastReading() { return this._lastReading }
  destroy() { if (this._interval) clearInterval(this._interval) }

  _startMock() {
    let base = 25
    const poll = () => {
      base += (Math.random() - 0.5) * 0.2
      this._lastReading = { temperature: parseFloat(base.toFixed(2)), timestamp: Date.now() }
      for (const cb of this._callbacks) cb(this._lastReading)
    }
    poll()
    this._interval = setInterval(poll, this.cfg.sampleIntervalMs ?? 5000)
  }
}

module.exports = { MAX31865 }
