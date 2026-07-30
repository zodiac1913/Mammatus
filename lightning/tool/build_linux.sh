#!/bin/bash
# ============================================================
# Lightning - Linux Build Script
# ============================================================
# Run this from the lightning/ directory on a Linux machine
# with Flutter installed.
#
# Usage:  ./tool/build_linux.sh
#
# Prerequisites:
#   - Flutter SDK (with linux desktop enabled)
#   - Build deps: sudo apt install clang cmake ninja-build \
#       pkg-config libgtk-3-dev liblzma-dev libstdc++-12-dev
# ============================================================

set -e

# Colors
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
RED='\033[0;31m'
NC='\033[0m'

echo -e "${CYAN}⚡ Building Lightning for Linux...${NC}"
echo ""

# Ensure we're in the lightning project root
if [ ! -f "pubspec.yaml" ]; then
    echo -e "${RED}Error: Run this from the lightning/ directory${NC}"
    exit 1
fi

# Verify Flutter is available
if ! command -v flutter &> /dev/null; then
    echo -e "${RED}Error: Flutter not found in PATH${NC}"
    exit 1
fi

# Verify linux desktop is enabled
if ! flutter config --list 2>/dev/null | grep -q "enable-linux-desktop.*true"; then
    echo -e "${YELLOW}Enabling Linux desktop support...${NC}"
    flutter config --enable-linux-desktop
fi

# Clean previous builds
echo -e "${CYAN}Cleaning previous build...${NC}"
flutter clean

# Get dependencies
echo -e "${CYAN}Getting dependencies...${NC}"
flutter pub get

# Build release
echo -e "${CYAN}Building Linux release...${NC}"
flutter build linux --release

# Find build output
BUILD_DIR="build/linux/x64/release/bundle"
if [ ! -d "$BUILD_DIR" ]; then
    BUILD_DIR="build/linux/release/bundle"
fi

if [ ! -d "$BUILD_DIR" ]; then
    echo -e "${RED}Error: Build output not found${NC}"
    echo "Looked in: build/linux/x64/release/bundle"
    exit 1
fi

echo -e "${GREEN}Build complete at: $BUILD_DIR${NC}"
echo ""

# Create dist directory
DIST_DIR="build/dist"
mkdir -p "$DIST_DIR"

# Package as tar.gz
TAR_NAME="lightning-linux.tar.gz"
TAR_PATH="$DIST_DIR/$TAR_NAME"

echo -e "${CYAN}Packaging into $TAR_NAME...${NC}"
tar -czf "$TAR_PATH" -C "$BUILD_DIR" .

TAR_SIZE=$(du -h "$TAR_PATH" | cut -f1)
echo -e "${GREEN}✓ Created: $TAR_PATH ($TAR_SIZE)${NC}"

# Also copy the install script into dist for easy distribution
INSTALL_SCRIPT="tool/install-linux.sh"
INSTALL_DEST="$DIST_DIR/lightning-linux-install.sh"

if [ -f "$INSTALL_SCRIPT" ]; then
    cp "$INSTALL_SCRIPT" "$INSTALL_DEST"
    chmod +x "$INSTALL_DEST"
    echo -e "${GREEN}✓ Copied installer: $INSTALL_DEST${NC}"
fi

echo ""
echo -e "${GREEN}============================================${NC}"
echo -e "${GREEN}Build complete!${NC}"
echo -e "${GREEN}============================================${NC}"
echo ""
echo "Output files in $DIST_DIR/:"
ls -lh "$DIST_DIR/"
echo ""
echo -e "${YELLOW}To deploy to Mammatus:${NC}"
echo "  cp $TAR_PATH /path/to/mammatus/web/public/lightning-linux.tar.gz"
echo "  cp $INSTALL_DEST /path/to/mammatus/web/public/lightning-linux-install.sh"
echo ""
