# TubTroller

Hot tub controller for the Coleman SaluSpa, running on a Raspberry Pi Zero 2 W. Replaces the original control unit with a local web interface accessible over your home network.

## Features

- Temperature monitoring via NTC thermistor + ADS1115 ADC
- Thermostat auto mode — heater turns on/off to maintain target temperature
- Flow sensor interlock — heater cuts immediately on flow loss
- Independent pump, heater, and blower control
- Temperature history, charts, and event log
- Temperature calibration (single or multi-point)
- °F / °C toggle
- Direct relay control from the web UI
- Mock hardware mode for development without a Pi

---

## Hardware

| Component | Notes |
|-----------|-------|
| Raspberry Pi Zero 2 W | Main controller |
| ADS1115 I2C ADC | Reads NTC thermistor, address 0x48 |
| NTC Thermistor (10kΩ B=3950) | Original SaluSpa temperature sensor |
| 10kΩ 1% resistor | Voltage divider for thermistor |
| Inland 2-Ch 5V Relay (×2) | Module 1: heater, Module 2: pump + blower |
| Reed switch flow sensor | Original SaluSpa flow sensor, BCM18 |

See `wiring.html` for full wiring diagrams.

---

## Install

### 1. Flash the SD card

Use Raspberry Pi Imager with **Raspberry Pi OS Lite (64-bit)** or any Debian-based 64-bit image. Configure WiFi and SSH in the imager before writing.

### 2. Run setup

SSH into the Pi, clone or copy the project, then run:

```bash
chmod +x setup.sh
./setup.sh
```

The setup script handles:
- System build tools (`build-essential`, `python3`)
- Node.js 18 (arm64)
- `npm install` (compiles native addons)
- I2C enable
- Boot config — `gpio-legacy` overlay, pull-up on BCM18
- Systemd service (`tubtroller`) set to start on boot

Reboot when prompted.

### 3. Access the UI

Open a browser and go to:

```
http://<pi-ip>:3000
```

Or by hostname:

```
http://hottubtimemachine.local:3000
```

---

## Service management

```bash
sudo systemctl start tubtroller     # start
sudo systemctl stop tubtroller      # stop
sudo systemctl restart tubtroller   # restart
journalctl -u tubtroller -f         # live logs
```

---

## Development

```bash
npm run dev         # nodemon, real hardware
npm run dev:mock    # nodemon, simulated hardware (no Pi needed)
```

Mock mode enables a **Dev** panel in Settings with sensor simulation controls.

---

## Config reference — `config.json`

```jsonc
{
  "hardware": {
    "temperature": {
      "provider": "ads1115-ntc",   // temperature sensor driver
      "config": {
        "i2cBus": 1,               // I2C bus number
        "i2cAddress": "0x48",      // ADS1115 I2C address (set by ADDR pin)
        "channel": 0,              // AIN0
        "vdd": 3.3,                // supply voltage
        "referenceResistor": 10000,// bottom resistor in voltage divider (Ω)
        "thermistorOnTop": true,   // thermistor is between VDD and AIN0
        "nominalResistance": 10000,// thermistor resistance at nominal temp (Ω)
        "nominalTemperature": 25,  // nominal temperature (°C)
        "betaCoefficient": 3950,   // thermistor B value
        "sampleIntervalMs": 5000   // how often to read temperature
      }
    },
    "flow": {
      "provider": "reed-switch",
      "config": {
        "pin": 18,                 // BCM pin number
        "activeLow": true,         // switch pulls pin LOW when closed
        "debounceMs": 50,
        "mode": "switch",          // "switch" (open/close) or "pulse" (impeller)
        "noFlowTimeoutMs": 4000    // pulse mode only — time before flow considered lost
      }
    },
    "relays": {
      "heaterL1": { "pin": 4,  "activeHigh": false },   // BCM4  — heater leg 1
      "heaterL2": { "pin": 27, "activeHigh": false },   // BCM27 — heater leg 2
      "pump":     { "pin": 17, "activeHigh": false },   // BCM17
      "blower":   { "pin": 22, "activeHigh": false }    // BCM22
    }
  },
  "thermostat": {
    "defaultSetpoint": 38,         // °C
    "minSetpoint": 20,             // °C (68°F)
    "maxSetpoint": 40,             // °C (104°F) — edit to change the limit
    "hysteresisCelsius": 0.5       // dead band to prevent relay chatter
  },
  "history": {
    "dbPath": "data/history.db",
    "recordingIntervalMs": 10000   // how often to write a reading to the DB
  },
  "web": {
    "port": 3000
  },
  "display": {
    "unit": "fahrenheit"           // "fahrenheit" or "celsius"
  },
  "calibration": {
    "offset": 0,                   // computed automatically — do not edit manually
    "points": []                   // calibration point history
  }
}
```
