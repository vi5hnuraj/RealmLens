#!/usr/bin/env bash
# Publish one debug report into the deployed RealmLens registry.
#
# Usage:
#   ./publish-report.sh <key-name> <network> <realm-path-of-registry> \
#       <debugged-realm> <function> <gas-used> <storage-bytes> <error-sig> <note>
#
# Example:
#   ./publish-report.sh mykey mainnet gno.land/r/g1abc/realmlens \
#       gno.land/r/demo/counter Increment 42000 128 "" "happy path"
#
# Get the values from the RealmLens UI: gas used, and the error type shown on a
# failed transaction. This script does not read the chain itself.

set -euo pipefail

KEY_NAME="${1:?key name}"
NETWORK="${2:?network}"
REGISTRY="${3:?registry realm path}"
REALM="${4:?debugged realm path}"
FUNC="${5:-}"
GAS="${6:-0}"
BYTES="${7:-0}"
SIG="${8:-}"
NOTE="${9:-}"

case "$NETWORK" in
  testnet)
    REMOTE="${GNO_TESTNET_RPC:-https://rpc.onyx.testnets.gno.land:443}"
    CHAIN_ID="${GNO_TESTNET_CHAIN_ID:-onyx-1}"
    ;;
  mainnet)
    REMOTE="${GNO_MAINNET_RPC:-https://rpc.gno.land:443}"
    CHAIN_ID="${GNO_MAINNET_CHAIN_ID:-gnoland-1}"
    ;;
  *)
    echo "network must be testnet or mainnet" >&2
    exit 1
    ;;
esac

gnokey maketx call \
  --pkgpath "$REGISTRY" \
  --func Publish \
  --args "$REALM" \
  --args "$FUNC" \
  --args "$GAS" \
  --args "$BYTES" \
  --args "$SIG" \
  --args "$NOTE" \
  --gas-fee 1000000ugnot \
  --gas-wanted 3000000 \
  --broadcast \
  --chainid "$CHAIN_ID" \
  --remote "$REMOTE" \
  "$KEY_NAME"
