// Temperature provider: MCP3008 SPI ADC + NTC thermistor
// Stub — same interface as ads1115-ntc, wired up when needed.
//
// MCP3008 SPI wiring:
//   CLK  → BCM 11 (SCLK)
//   DOUT → BCM 9  (MISO)
//   DIN  → BCM 10 (MOSI)
//   CS   → BCM 8  (CE0)
//   VDD + VREF → 3.3V
//   AGND + DGND → GND
//
// config keys mirror ads1115-ntc (channel, vdd, referenceResistor,
// thermistorOnTop, nominalResistance, nominalTemperature, betaCoefficient,
// sampleIntervalMs) — plus:
//   spiBus: 0, spiDevice: 0

class MCP3008NTC {
  constructor(config, mock = false) {
    this.mock = mock
    this.cfg = config
    this._callbacks = []
    this._lastReading = null
    this._interval = null
  }

  async init() {
    if (this.mock) {
      console.log('[temp:mcp3008] Mock mode')
      this._startMock()
      return
    }
    throw new Error('[temp:mcp3008] Not yet implemented — use ads1115-ntc or contribute an implementation')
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

module.exports = { MCP3008NTC }
