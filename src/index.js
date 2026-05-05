const { loadConfig } = require('./config')
const { createHardware } = require('./hardware')
const { SpaController } = require('./services/spa')
const { HistoryService } = require('./services/history')
const { createServer } = require('./web/server')

async function main() {
  const config = loadConfig()
  const mock = process.env.MOCK_HARDWARE === 'true'

  if (mock) {
    console.log('[boot] Mock hardware mode enabled')
  }

  const history = new HistoryService(config.history.dbPath)

  const hardware = await createHardware(config.hardware, mock)

  const spa = new SpaController(hardware, history, config, mock)
  await spa.start()

  const server = createServer(spa, history, config, hardware, mock)
  const port = config.web.port
  server.listen(port, '0.0.0.0', () => {
    console.log(`[web] Listening on http://0.0.0.0:${port}`)
  })

  async function shutdown() {
    console.log('[boot] Shutting down...')
    await spa.stop()
    hardware.destroy()
    process.exit(0)
  }

  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
}

main().catch(err => {
  console.error('[boot] Fatal error:', err)
  process.exit(1)
})
