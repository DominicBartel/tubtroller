const http    = require('http')
const path    = require('path')
const express = require('express')
const { Server: SocketIO } = require('socket.io')
const { createApiRouter } = require('./routes/api')

function createServer(spa, history, config, hardware, mock = false) {
  const app    = express()
  const server = http.createServer(app)
  const io     = new SocketIO(server)

  // ─── middleware ─────────────────────────────────────────────────────────────
  app.use(express.json())
  app.use(express.static(path.join(__dirname, 'public')))

  // Serve chart.js and socket.io-client from node_modules
  app.get('/vendor/chart.js', (req, res) => {
    res.sendFile(path.resolve(__dirname, '../../node_modules/chart.js/dist/chart.umd.js'))
  })

  // ─── REST API ───────────────────────────────────────────────────────────────
  app.use('/api', createApiRouter(spa, history, hardware, mock))

  // ─── Socket.IO ──────────────────────────────────────────────────────────────
  io.on('connection', (socket) => {
    // Send full state on connect
    socket.emit('state', spa.getState())

    // Client can also send commands over socket if preferred
    socket.on('command:mode',     ({ mode })       => { try { spa.setMode(mode) }        catch (e) { socket.emit('error', e.message) } })
    socket.on('command:setpoint', ({ temp })        => { try { spa.setSetpoint(temp) }   catch (e) { socket.emit('error', e.message) } })
    socket.on('command:calibrate',({ actualTemp })  => { try { spa.addCalibrationPoint(actualTemp) } catch (e) { socket.emit('error', e.message) } })
  })

  // Broadcast state changes to all connected clients
  spa.on('state',  (state)  => io.emit('state', state))
  spa.on('safety', (event)  => io.emit('safety', event))

  // Record readings on state change
  spa.on('state', (state) => {
    if (state.currentTemp !== null) {
      history.recordReading(state)
    }
  })

  return server
}

module.exports = { createServer }
