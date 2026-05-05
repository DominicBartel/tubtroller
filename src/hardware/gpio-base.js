const fs = require('fs')

// On kernels >= 6.x the GPIO chip base is no longer 0.
// Find the main BCM chip (54 lines) and return its base offset.
let _base = null
function getGpioBase() {
  if (_base !== null) return _base
  try {
    const chips = fs.readdirSync('/sys/class/gpio').filter(e => e.startsWith('gpiochip'))
    for (const chip of chips) {
      const ngpio = parseInt(fs.readFileSync(`/sys/class/gpio/${chip}/ngpio`, 'utf8'))
      if (ngpio >= 54) {
        _base = parseInt(fs.readFileSync(`/sys/class/gpio/${chip}/base`, 'utf8'))
        return _base
      }
    }
  } catch (_) {}
  _base = 0
  return _base
}

module.exports = { getGpioBase }
