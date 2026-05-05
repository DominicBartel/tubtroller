// Temperature provider: ADS1115 ADC + NTC thermistor
//
// Wiring (default — thermistorOnTop: true):
//   3.3V → [Thermistor] → AIN0 → [Reference resistor] → GND
//
// Wiring (thermistorOnTop: false):
//   3.3V → [Reference resistor] → AIN0 → [Thermistor] → GND
//
// ADS1115 I2C address: set by ADDR pin
//   ADDR → GND  : 0x48
//   ADDR → VDD  : 0x49
//   ADDR → SDA  : 0x4A
//   ADDR → SCL  : 0x4B

const ADS1115_REG_CONVERSION = 0x00
const ADS1115_REG_CONFIG     = 0x01

// Config register bits
const OS_SINGLE   = 0x8000  // start single-shot conversion
const MUX = [0x4000, 0x5000, 0x6000, 0x7000]  // AIN0..3 vs GND
const PGA_4096    = 0x0200  // ±4.096V FSR
const MODE_SINGLE = 0x0100  // single-shot
const DR_128SPS   = 0x0080  // 128 samples/sec
const COMP_DISABLE = 0x0003 // disable comparator

class ADS1115NTC {
  constructor(config, mock = false) {
    this.cfg = {
      i2cBus:            config.i2cBus           ?? 1,
      address:           parseInt(config.i2cAddress ?? '0x48', 16),
      channel:           config.channel           ?? 0,
      vdd:               config.vdd               ?? 3.3,
      referenceResistor: config.referenceResistor ?? 10000,
      thermistorOnTop:   config.thermistorOnTop   ?? true,
      nominalResistance: config.nominalResistance ?? 10000,
      nominalTemperature:config.nominalTemperature?? 25,
      betaCoefficient:   config.betaCoefficient   ?? 3950,
      sampleIntervalMs:  config.sampleIntervalMs  ?? 5000,
    }
    this.mock = mock
    this._bus = null
    this._lastReading = null
    this._interval = null
    this._callbacks = []
  }

  async init() {
    if (this.mock) {
      console.log('[temp:ads1115] Mock mode — simulating 25°C')
      this._startMock()
      return
    }

    const i2c = require('i2c-bus')
    this._bus = await i2c.openPromisified(this.cfg.i2cBus)
    console.log(`[temp:ads1115] Opened I2C bus ${this.cfg.i2cBus}, address 0x${this.cfg.address.toString(16)}`)
    this._startPolling()
  }

  onReading(cb) {
    this._callbacks.push(cb)
  }

  getLastReading() {
    return this._lastReading
  }

  destroy() {
    if (this._interval) clearInterval(this._interval)
    if (this._bus) this._bus.close()
  }

  // ─── private ────────────────────────────────────────────────────────────────

  _startPolling() {
    const poll = async () => {
      try {
        const { temperature, resistance } = await this._readTemperature()
        this._emit(temperature, resistance)
      } catch (err) {
        console.error('[temp:ads1115] Read error:', err.message)
      }
    }
    poll()
    this._interval = setInterval(poll, this.cfg.sampleIntervalMs)
  }

  simulateReading(tempC) {
    if (this.mock) {
      const temp = parseFloat(tempC.toFixed(2))
      this._emit(temp, this._tempToResistance(temp))
    }
  }

  _startMock() {
    let base = 25
    const poll = () => {
      base += (Math.random() - 0.5) * 0.2
      const temp = parseFloat(base.toFixed(2))
      this._emit(temp, this._tempToResistance(temp))
    }
    poll()
    this._interval = setInterval(poll, this.cfg.sampleIntervalMs)
  }

  _emit(temp, resistance) {
    this._lastReading = { temperature: temp, resistance: resistance ?? null, timestamp: Date.now() }
    for (const cb of this._callbacks) cb(this._lastReading)
  }

  async _readTemperature() {
    const voltage = await this._readVoltage(this.cfg.channel)
    const resistance = this._voltageToResistance(voltage)
    const temperature = this._resistanceToTemperature(resistance)
    return {
      temperature: parseFloat(temperature.toFixed(2)),
      resistance:  parseFloat(resistance.toFixed(2)),
    }
  }

  _tempToResistance(tempC) {
    const { nominalResistance, nominalTemperature, betaCoefficient } = this.cfg
    const t0 = nominalTemperature + 273.15
    const tK = tempC + 273.15
    return nominalResistance * Math.exp(betaCoefficient * (1 / tK - 1 / t0))
  }

  async _readVoltage(channel) {
    const config = OS_SINGLE | MUX[channel] | PGA_4096 | MODE_SINGLE | DR_128SPS | COMP_DISABLE
    const configBuf = Buffer.alloc(2)
    configBuf.writeUInt16BE(config, 0)

    await this._bus.writeI2cBlock(this.cfg.address, ADS1115_REG_CONFIG, 2, configBuf)

    // Wait for conversion — 128 SPS means ~7.8ms, wait 12ms to be safe
    await sleep(12)

    const resultBuf = Buffer.alloc(2)
    await this._bus.readI2cBlock(this.cfg.address, ADS1115_REG_CONVERSION, 2, resultBuf)

    const raw = resultBuf.readInt16BE(0)
    return (raw / 32767) * 4.096  // ±4.096V FSR, 16-bit signed
  }

  _voltageToResistance(voltage) {
    const { vdd, referenceResistor, thermistorOnTop } = this.cfg
    if (voltage <= 0 || voltage >= vdd) return null

    if (thermistorOnTop) {
      // Vcc → Thermistor → AIN0 → Rref → GND
      // Vout = Vcc * Rref / (Rtherm + Rref)  →  Rtherm = Rref * (Vcc/Vout - 1)
      return referenceResistor * (vdd / voltage - 1)
    } else {
      // Vcc → Rref → AIN0 → Thermistor → GND
      // Vout = Vcc * Rtherm / (Rtherm + Rref)  →  Rtherm = Rref * Vout / (Vcc - Vout)
      return referenceResistor * voltage / (vdd - voltage)
    }
  }

  _resistanceToTemperature(resistance) {
    if (resistance === null || resistance <= 0) return null
    const { nominalResistance, nominalTemperature, betaCoefficient } = this.cfg
    const t0 = nominalTemperature + 273.15
    const tempK = 1 / (1 / t0 + Math.log(resistance / nominalResistance) / betaCoefficient)
    return tempK - 273.15
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

module.exports = { ADS1115NTC }
