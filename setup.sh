#!/bin/bash
set -e

APP_DIR="$(cd "$(dirname "$0")" && pwd)"
SERVICE_NAME="saluspa"
NODE_VERSION="18.20.4"

echo "=== SaluSpa Controller Setup ==="
echo "App directory: $APP_DIR"

# ── System packages ────────────────────────────────────────────────────────────
echo ""
echo "[1/6] Installing system dependencies..."
sudo apt-get update -qq
sudo apt-get install -y build-essential python3 raspi-gpio

# ── Node.js ───────────────────────────────────────────────────────────────────
echo ""
echo "[2/6] Checking Node.js..."
if ! command -v node &>/dev/null || [[ "$(node -v)" != *"v18"* ]]; then
  echo "Installing Node.js $NODE_VERSION (arm64)..."
  cd /tmp
  wget -q "https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-arm64.tar.xz"
  tar -xf "node-v${NODE_VERSION}-linux-arm64.tar.xz"
  sudo cp -r "node-v${NODE_VERSION}-linux-arm64/"* /usr/local/
  rm -rf "node-v${NODE_VERSION}-linux-arm64" "node-v${NODE_VERSION}-linux-arm64.tar.xz"
  cd "$APP_DIR"
  echo "Node $(node -v) installed."
else
  echo "Node $(node -v) already installed, skipping."
fi

# ── npm install ───────────────────────────────────────────────────────────────
echo ""
echo "[3/6] Installing npm packages..."
cd "$APP_DIR"
npm install

# ── I2C ───────────────────────────────────────────────────────────────────────
echo ""
echo "[4/6] Enabling I2C..."
sudo raspi-config nonint do_i2c 0

# ── Boot config ───────────────────────────────────────────────────────────────
echo ""
echo "[5/6] Configuring boot settings..."
BOOT_CONFIG="/boot/firmware/config.txt"

add_if_missing() {
  local line="$1"
  if ! grep -qF "$line" "$BOOT_CONFIG"; then
    echo "$line" | sudo tee -a "$BOOT_CONFIG" > /dev/null
    echo "  Added: $line"
  else
    echo "  Already set: $line"
  fi
}

add_if_missing "dtoverlay=gpio-legacy"
add_if_missing "gpio=18=ip,pu"

# ── Systemd service ───────────────────────────────────────────────────────────
echo ""
echo "[6/6] Installing systemd service..."
sudo tee /etc/systemd/system/${SERVICE_NAME}.service > /dev/null <<EOF
[Unit]
Description=SaluSpa Controller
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
echo "  Service enabled — will start automatically on boot."

echo ""
echo "=== Setup complete ==="
echo ""
echo "Next steps:"
echo "  Start now:    sudo systemctl start $SERVICE_NAME"
echo "  View logs:    journalctl -u $SERVICE_NAME -f"
echo "  Stop:         sudo systemctl stop $SERVICE_NAME"
echo ""
echo "A reboot is required for boot config changes to take effect."
read -p "Reboot now? [y/N] " -n 1 -r
echo
if [[ $REPLY =~ ^[Yy]$ ]]; then
  sudo reboot
fi
