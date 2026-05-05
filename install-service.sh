#!/bin/bash
set -e

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
SERVICE_NAME="tubtroller"

echo "=== TubTroller — Install Service ==="
echo "App directory: $APP_DIR"

if ! command -v node &>/dev/null; then
  echo "Error: node not found. Run setup.sh first."
  exit 1
fi

echo ""
echo "Writing /etc/systemd/system/${SERVICE_NAME}.service..."
sudo tee /etc/systemd/system/${SERVICE_NAME}.service > /dev/null <<EOF
[Unit]
Description=TubTroller
After=network.target

[Service]
Type=simple
User=$(whoami)
WorkingDirectory=${APP_DIR}
ExecStart=$(which node) ${APP_DIR}/src/index.js
Restart=on-failure
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable "$SERVICE_NAME"
echo "Service enabled — will start automatically on boot."

echo ""
echo "  Start now:  sudo systemctl start $SERVICE_NAME"
echo "  View logs:  journalctl -u $SERVICE_NAME -f"
echo "  Stop:       sudo systemctl stop $SERVICE_NAME"
echo "  Restart:    sudo systemctl restart $SERVICE_NAME"
