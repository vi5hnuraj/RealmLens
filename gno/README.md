# RealmLens companion realm

A small registry realm on Gno.land. The off-chain tool reads a transaction with
the RPC, then publishes a short summary here so the result is public, permanent
and readable on gnoweb.

## What it stores

`Publish(cur realm, realmPath, function, gasUsed, storageBytes, errorSig, note)`

- `realmPath` must start with `gno.land/r/` or `gno.land/p/`.
- `gasUsed` and `storageBytes` are bounded (10 G gas, 100 MB).
- Strings are length-capped so one report cannot flood `Render`.
- The reporter address comes from `cur.Previous().Address()`, not from an
  argument, so it cannot be forged.
- The list keeps the newest 200 entries.

Read-only helpers: `Count()`, `GetReport(i)`, `All()`, `Latest(path)`,
`HasSignature(path, sig)`. Other realms can import `HasSignature` to warn users
before calling a function with a known failure signature.

`Render(path string) string` prints the newest 15 reports as Markdown.

## Test it

```bash
gno test .
gno lint .
```

The tests cover publish, validation rules, lookup helpers, the copy semantics of
`All()`, and `Render` output. They do not need a network.

Verified here with the gno CLI v1.8.1 (`gno test` prints `ok`).

## Deploy

```bash
# 1. Create or unlock a key. Keep the same key for testnet and mainnet.
gnokey add <key-name>

# 2. Testnet first. Fund it from https://faucet.gno.land.
./deploy.sh <your-g1-address> testnet <key-name>

# 3. After GPAS passes and the realm renders, deploy mainnet.
./deploy.sh <your-g1-address> mainnet <key-name>
```

`deploy.sh` rewrites `gnomod.toml` to `gno.land/r/<your-address>/realmlens`,
runs `gno test`, stages only production files, broadcasts `addpkg` with
`-max-deposit`, then polls the package status.

### The chain parks new packages

Onyx and mainnet run `code_submission_policy = "inert"`. `addpkg` succeeds, but
the package is stored **parked** until an approver sends `MsgEnablePackage`.
Check it with:

```bash
gnokey query vm/qpkgmeta_json -data gno.land/r/<address>/realmlens \
  -remote https://rpc.onyx.testnets.gno.land:443
```

`"status":"live"` means callable. `"status":"inert"` means waiting. While it is
parked, `vm/qrender` answers "package not found". Measured on Onyx: about one
day of waiting, then live with no action from us. Do not redeploy over the path;
a redeploy replaces the parked submission and restarts the wait.

### Mainnet checklist

- Use the **same key** on testnet and mainnet. The second GNOT batch is sent to
  the testnet deployer address.
- Check the storage deposit before you deploy: it is locked on top of the gas
  fee and mainnet paths are permanent.
- Save the tx hash printed by `gnokey` and check the realm renders at
  `https://gno.land/r/<your-address>/realmlens`.
- Add both links to the top of the DoraHacks build Details:
  `Mainnet deployment link:` and `Mainnet realm or package path:`.

The project has **not** deployed this realm: that needs a key and GNOT, and
those are not in this repository.

## Publish a report

```bash
./publish-report.sh <key-name> mainnet <registry-path> \
    gno.land/r/demo/counter Increment 42000 128 "" "happy path"
```

The values come from the RealmLens UI for the transaction you inspected. The
script does not read the chain; it only sends the call.

## Notes

- `gnomod.toml` ships with a placeholder module path. `gno test` needs a valid
  address, so the docs example address is used locally; `deploy.sh` replaces it.
- The realm is intentionally open: anyone can publish.  Credit is the
  reporter field, and the cap on size and count is the spam control.
