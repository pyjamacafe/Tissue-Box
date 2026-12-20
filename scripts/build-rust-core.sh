#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.cargo/bin:/opt/homebrew/bin:$PATH"

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
CRATE_DIR="$ROOT_DIR/rust/tissue-core"
MANIFEST="$CRATE_DIR/Cargo.toml"
INCLUDE_DIR="$CRATE_DIR/include"
XCFRAMEWORK_OUT="$ROOT_DIR/Frameworks/TissueCore.xcframework"
WASM_PKG_DIR="$ROOT_DIR/web/src/wasm/pkg"

echo "==> Running Rust core unit tests"
cargo test --manifest-path "$MANIFEST"

echo "==> Building Apple static libraries"
MACOSX_DEPLOYMENT_TARGET=15.0 cargo rustc --manifest-path "$MANIFEST" \
  --target aarch64-apple-darwin --release --lib -- --crate-type staticlib

IPHONEOS_DEPLOYMENT_TARGET=18.0 cargo rustc --manifest-path "$MANIFEST" \
  --target aarch64-apple-ios --release --lib -- --crate-type staticlib

IPHONEOS_DEPLOYMENT_TARGET=18.0 cargo rustc --manifest-path "$MANIFEST" \
  --target aarch64-apple-ios-sim --release --lib -- --crate-type staticlib

TARGET_DIR="$CRATE_DIR/target"
MAC_LIB="$TARGET_DIR/aarch64-apple-darwin/release/libtissue_core.a"
IOS_LIB="$TARGET_DIR/aarch64-apple-ios/release/libtissue_core.a"
SIM_LIB="$TARGET_DIR/aarch64-apple-ios-sim/release/libtissue_core.a"

for f in "$MAC_LIB" "$IOS_LIB" "$SIM_LIB"; do
  if [ ! -f "$f" ]; then
    echo "ERROR: Missing expected static library: $f" >&2
    exit 1
  fi
done

echo "==> Stripping debug symbols from Apple static libraries"
for f in "$MAC_LIB" "$IOS_LIB" "$SIM_LIB"; do
  xcrun strip -S -x "$f" 2>/dev/null || xcrun strip -S "$f"
done

echo "==> Packaging $XCFRAMEWORK_OUT"
mkdir -p "$ROOT_DIR/Frameworks"
rm -rf "$XCFRAMEWORK_OUT"
xcodebuild -create-xcframework \
  -library "$MAC_LIB" -headers "$INCLUDE_DIR" \
  -library "$IOS_LIB" -headers "$INCLUDE_DIR" \
  -library "$SIM_LIB" -headers "$INCLUDE_DIR" \
  -output "$XCFRAMEWORK_OUT"

echo "==> Building WebAssembly module"
cargo rustc --manifest-path "$MANIFEST" \
  --target wasm32-unknown-unknown --release --lib -- --crate-type cdylib -C opt-level=s

WASM_FILE="$TARGET_DIR/wasm32-unknown-unknown/release/tissue_core.wasm"
if [ ! -f "$WASM_FILE" ]; then
  echo "ERROR: Missing expected WASM artifact: $WASM_FILE" >&2
  exit 1
fi

rm -rf "$WASM_PKG_DIR"
mkdir -p "$WASM_PKG_DIR"
wasm-bindgen --target web --out-dir "$WASM_PKG_DIR" "$WASM_FILE"
rm -f "$WASM_PKG_DIR/.gitignore"

WASM_BG="$WASM_PKG_DIR/tissue_core_bg.wasm"
if command -v wasm-opt >/dev/null 2>&1; then
  echo "==> Optimizing WASM with wasm-opt"
  wasm-opt --enable-bulk-memory --enable-nontrapping-float-to-int --enable-sign-ext --enable-mutable-globals \
    -Os --strip-debug --strip-producers "$WASM_BG" -o "$WASM_BG" \
    || wasm-opt -Os --strip-debug --strip-producers "$WASM_BG" -o "$WASM_BG"
fi

echo "==> Done:"
echo "    XCFramework: $XCFRAMEWORK_OUT"
echo "    WASM pkg:    $WASM_PKG_DIR"
ls -lh "$WASM_PKG_DIR"
