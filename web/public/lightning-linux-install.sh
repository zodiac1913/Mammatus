#!/bin/bash
# ============================================================
# Lightning - Linux Installer
# ============================================================
# This script downloads and installs Lightning on your system.
# It handles extracting, placing files, creating a desktop entry,
# and making the app launchable from your application menu.
#
# Usage:
#   chmod +x install-linux.sh
#   ./install-linux.sh
#
# Or directly:
#   bash install-linux.sh
# ============================================================

set -e

APP_NAME="lightning"
DISPLAY_NAME="Lightning"
INSTALL_DIR="$HOME/.local/share/lightning"
BIN_DIR="$HOME/.local/bin"
DESKTOP_DIR="$HOME/.local/share/applications"
ICON_DIR="$HOME/.local/share/icons"

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
RED='\033[0;31m'
NC='\033[0m' # No Color

echo -e "${CYAN}⚡ Lightning Installer${NC}"
echo "=================================="
echo ""

# Check if running as root (don't want that)
if [ "$EUID" -eq 0 ]; then
    echo -e "${YELLOW}Note: Running as root. Lightning will be installed system-wide.${NC}"
    INSTALL_DIR="/opt/lightning"
    BIN_DIR="/usr/local/bin"
    DESKTOP_DIR="/usr/share/applications"
    ICON_DIR="/usr/share/icons"
fi

# Determine source: either the tar.gz is next to this script, or we need the server URL
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TAR_FILE=""

# Check if tar.gz exists next to the installer
if [ -f "$SCRIPT_DIR/lightning-linux.tar.gz" ]; then
    TAR_FILE="$SCRIPT_DIR/lightning-linux.tar.gz"
    echo -e "Found package: ${GREEN}$TAR_FILE${NC}"
elif [ -f "$SCRIPT_DIR/../lightning-linux.tar.gz" ]; then
    TAR_FILE="$SCRIPT_DIR/../lightning-linux.tar.gz"
    echo -e "Found package: ${GREEN}$TAR_FILE${NC}"
else
    # Ask for server URL to download
    echo -e "${YELLOW}No lightning-linux.tar.gz found nearby.${NC}"
    echo ""
    read -p "Enter your Mammatus server URL (e.g. https://cloud.example.com): " SERVER_URL

    if [ -z "$SERVER_URL" ]; then
        echo -e "${RED}No URL provided. Exiting.${NC}"
        exit 1
    fi

    # Strip trailing slash
    SERVER_URL="${SERVER_URL%/}"

    echo ""
    echo -e "Downloading from ${CYAN}$SERVER_URL${NC}..."
    TAR_FILE="/tmp/lightning-linux.tar.gz"
    curl -fSL "$SERVER_URL/lightning-linux.tar.gz" -o "$TAR_FILE" || {
        echo -e "${RED}Download failed. Check the URL and try again.${NC}"
        exit 1
    }
    echo -e "${GREEN}Download complete.${NC}"
fi

echo ""

# Remove old installation if present
if [ -d "$INSTALL_DIR" ]; then
    echo -e "Removing previous installation at ${YELLOW}$INSTALL_DIR${NC}..."
    rm -rf "$INSTALL_DIR"
fi

# Create directories
echo "Installing to $INSTALL_DIR..."
mkdir -p "$INSTALL_DIR"
mkdir -p "$BIN_DIR"
mkdir -p "$DESKTOP_DIR"
mkdir -p "$ICON_DIR"

# Extract
echo "Extracting..."
tar -xzf "$TAR_FILE" -C "$INSTALL_DIR"

# The Flutter build output has a 'bundle' directory or files at root
# Detect structure
if [ -d "$INSTALL_DIR/bundle" ]; then
    # Move bundle contents up
    mv "$INSTALL_DIR/bundle"/* "$INSTALL_DIR/"
    rmdir "$INSTALL_DIR/bundle"
fi

# Find the executable
EXECUTABLE=""
if [ -f "$INSTALL_DIR/lightning" ]; then
    EXECUTABLE="$INSTALL_DIR/lightning"
elif [ -f "$INSTALL_DIR/$APP_NAME" ]; then
    EXECUTABLE="$INSTALL_DIR/$APP_NAME"
else
    # Find any executable
    EXECUTABLE=$(find "$INSTALL_DIR" -maxdepth 1 -type f -executable | head -1)
fi

if [ -z "$EXECUTABLE" ] || [ ! -f "$EXECUTABLE" ]; then
    echo -e "${RED}Error: Could not find Lightning executable in $INSTALL_DIR${NC}"
    echo "Contents:"
    ls -la "$INSTALL_DIR"
    exit 1
fi

# Make executable
chmod +x "$EXECUTABLE"

# Create symlink in bin directory
ln -sf "$EXECUTABLE" "$BIN_DIR/lightning"
echo -e "Symlinked to ${GREEN}$BIN_DIR/lightning${NC}"

# Find icon
ICON_FILE=""
if [ -f "$INSTALL_DIR/data/flutter_assets/assets/icon/lightning.png" ]; then
    ICON_FILE="$INSTALL_DIR/data/flutter_assets/assets/icon/lightning.png"
elif [ -f "$INSTALL_DIR/data/flutter_assets/assets/lightning.png" ]; then
    ICON_FILE="$INSTALL_DIR/data/flutter_assets/assets/lightning.png"
fi

# Copy icon
if [ -n "$ICON_FILE" ]; then
    cp "$ICON_FILE" "$ICON_DIR/lightning.png"
fi

# Create .desktop file
cat > "$DESKTOP_DIR/lightning.desktop" << EOF
[Desktop Entry]
Type=Application
Name=$DISPLAY_NAME
Comment=Mammatus Cloud Sync Client
Exec=$BIN_DIR/lightning
Icon=${ICON_DIR}/lightning.png
Terminal=false
Categories=Network;FileTransfer;Utility;
StartupWMClass=lightning
Keywords=sync;cloud;mammatus;files;
EOF

chmod +x "$DESKTOP_DIR/lightning.desktop"

# Update desktop database if available
if command -v update-desktop-database &> /dev/null; then
    update-desktop-database "$DESKTOP_DIR" 2>/dev/null || true
fi

echo ""
echo -e "${GREEN}============================================${NC}"
echo -e "${GREEN}⚡ Lightning installed successfully!${NC}"
echo -e "${GREEN}============================================${NC}"
echo ""
echo "  Launch from your application menu, or run:"
echo -e "    ${CYAN}lightning${NC}"
echo ""

# Check if BIN_DIR is in PATH
if [[ ":$PATH:" != *":$BIN_DIR:"* ]]; then
    echo -e "${YELLOW}Note: $BIN_DIR is not in your PATH.${NC}"
    echo "  Add this to your ~/.bashrc or ~/.profile:"
    echo -e "    ${CYAN}export PATH=\"\$HOME/.local/bin:\$PATH\"${NC}"
    echo ""
fi

echo "To uninstall later:"
echo -e "  ${CYAN}rm -rf $INSTALL_DIR $BIN_DIR/lightning $DESKTOP_DIR/lightning.desktop $ICON_DIR/lightning.png${NC}"
echo ""
