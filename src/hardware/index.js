// Hardware factory — loads the configured providers and wires up relays.
// Adding a new temperature or flow provider only requires:
//   1. Adding the file under hardware/temperature/ or hardware/flow/
//   2. Registering it in the maps below
//
// Overheat is optional — if disabled or init fails, a no-op stub is used.

const { Relay, PairedRelay } = require('./relay')

const TEMP_PROVIDERS = {
  'ads1115-ntc': () => require('./temperature/ads1115-ntc').ADS1115NTC,
  'mcp3008-ntc': () => require('./temperature/mcp3008-ntc').MCP3008NTC,
  'max31865':    () => require('./temperature/max31865').MAX31865,
}

const FLOW_PROVIDERS = {
  'reed-switch': () => require('./flow/reed-switch').ReedSwitchFlow,
}

const OVERHEAT_PROVIDERS = {
  'nc-switch': () => require('./safety/nc-switch').NCSwitch,
}

const OVERHEAT_STUB = {
  enabled:      false,
  isTripped:    () => false,
  onChange:     () => {},
  simulateTrip: () => {},
  destroy:      () => {},
}

async function createHardware(hwConfig, mock = false) {
  // Temperature — optional, app runs without it but heating is disabled
  const tempProviderName = hwConfig.temperature.provider
  let temperature
  try {
    const TempClass = TEMP_PROVIDERS[tempProviderName]
    if (!TempClass) throw new Error(`Unknown temperature provider: "${tempProviderName}"`)
    temperature = new (TempClass())(hwConfig.temperature.config, mock)
    await temperature.init()
    temperature.available = true
  } catch (err) {
    console.warn(`[hardware] Temperature sensor unavailable: ${err.message}`)
    temperature = {
      available:      false,
      onReading:      () => {},
      getLastReading: () => null,
      destroy:        () => {},
    }
  }

  // Flow
  const flowProviderName = hwConfig.flow.provider
  const FlowClass = FLOW_PROVIDERS[flowProviderName]
  if (!FlowClass) throw new Error(`Unknown flow provider: "${flowProviderName}"`)
  const flow = new (FlowClass())(hwConfig.flow.config, mock)
  await flow.init()

  // Overheat switch — optional, gracefully falls back to stub
  let overheat = OVERHEAT_STUB
  const overheatCfg = hwConfig.overheat
  if (overheatCfg?.enabled) {
    try {
      const OHClass = OVERHEAT_PROVIDERS[overheatCfg.provider]
      if (!OHClass) throw new Error(`Unknown overheat provider: "${overheatCfg.provider}"`)
      overheat = new (OHClass())(overheatCfg.config, mock)
      await overheat.init()
      overheat.enabled = true
      console.log(`[hardware] Overheat monitor: ${overheatCfg.provider} on BCM ${overheatCfg.config.pin}`)
    } catch (err) {
      console.warn(`[hardware] Overheat monitor unavailable: ${err.message}`)
      overheat = { ...OVERHEAT_STUB, enabled: false }
    }
  } else {
    console.log('[hardware] Overheat monitor: disabled in config')
  }

  // Relays — build individual relays first, then pair heaterL1+L2 into a single logical heater
  const _physical = {}
  for (const [name, cfg] of Object.entries(hwConfig.relays)) {
    _physical[name] = new Relay(name, cfg.pin, cfg.activeHigh ?? true, mock)
  }

  const relays = { ..._physical }
  if (_physical.heaterL1 && _physical.heaterL2) {
    relays.heater = new PairedRelay('heater', _physical.heaterL1, _physical.heaterL2)
    delete relays.heaterL1
    delete relays.heaterL2
  }

  console.log(`[hardware] Initialized — temp: ${tempProviderName}${temperature.available ? '' : ' (unavailable)'}, flow: ${flowProviderName}, relays: ${Object.keys(relays).join(', ')}`)

  return {
    temperature,
    flow,
    overheat,
    relays,
    destroy() {
      temperature.destroy()
      flow.destroy()
      overheat.destroy()
      for (const r of Object.values(relays)) r.destroy()
    },
  }
}

module.exports = { createHardware }
