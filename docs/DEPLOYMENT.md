# Deployment guide

Two things are deployed: the Next.js app, and the registry realm.

## 1. The app

The app is a standard Next.js 16 project. Build and run it anywhere Node.js 20+
runs:

```bash
npm ci
npm run build
npm start          # listens on 3000 by default
```

Set the optional variables from [DEVELOPMENT.md](./DEVELOPMENT.md). The app needs
outbound access to the Gno RPC endpoints.

Traces are read from `REALMLENS_TRACE_DIR`, default `<cwd>/realmlens-traces`.
To show real traces in a hosted app, run `gnolens` and copy or mount that folder.

## 2. The realm

Realm source: `gno/realmlens`. Tests: `gno/realmlens/realmlens_test.gno`.

```bash
cd gno/realmlens
gno test .
gno -C . lint

cd ..
./deploy.sh <your-g1-address> testnet <key-name>
./deploy.sh <your-g1-address> mainnet <key-name>
```

`deploy.sh`:

1. copies `gnomod.toml` and the `.gno` files (no tests) to a clean folder,
2. writes the target module path,
3. runs `gno test`,
4. broadcasts `addpkg` with `-max-deposit`,
5. polls `vm/qpkgmeta_json` until the package is `live` or the wait ends.

Keys stay in `gnokey`. The script never reads, prints or stores a password.

### The chain parks new packages

Onyx testnet and mainnet run `code_submission_policy = "inert"`. `addpkg`
succeeds, but the package is stored **parked**. An approver must send
`MsgEnablePackage`.

Check the state:

```bash
gnokey query vm/qpkgmeta_json \
  -data gno.land/r/<address>/realmlens \
  -remote https://rpc.onyx.testnets.gno.land:443
```

| Status | Meaning |
| --- | --- |
| `live` | callable, renders, accepts calls |
| `inert` | stored, waiting for an approver |
| `absent` | path does not exist |

Measured on Onyx: parked for about one day after the deploy, then `live` with no
action from us. Do **not** redeploy over a parked path: a redeploy replaces the
submission and restarts the wait.

### Publish a report into the realm

```bash
./publish-report.sh <key-name> testnet \
  gno.land/r/<address>/realmlens \
  gno.land/r/demo/counter Increment 42000 128 "" "happy path"
```

The command asks for the wallet password in the terminal. The script does not
store it.

## 3. Deployed state (2026-12-14)

| Item | Value |
| --- | --- |
| Network | Onyx testnet, chain id `onyx-1` |
| Address | `g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn` |
| Path | `gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens` |
| Deploy tx | `jyPKJeRfnsekg0dTDyzjgdO8woScKlbpCG5aGllwMrw=` (height 1837209) |
| First report | `5Plz5xskRwu9DZM7aktmIn9lbxibVTQO4dDwifgCFLY=` (height 1852675) |
| Realm status | `live`, `Count()` returns 1 |
| GPAS | passed at 2026-12-13T19:13:36Z |
| Mainnet | not deployed; no mainnet GNOT in the address |

## 4. Costs

| Item | Cost |
| --- | --- |
| `addpkg` gas fee | about 1 GNOT |
| Storage deposit on enable | about 1.02 GNOT for this realm (1,020,000 ugnot) |
| `Publish` call | about 1.12 GNOT (gas plus 1,209 bytes) |

Check the deposit before a mainnet deploy. Storage is permanent on mainnet.

## 5. Mainnet checklist

1. Fund the address with GNOT.
2. Confirm the path is free: `gnokey query vm/qpkgmeta_json -data
   gno.land/r/<address>/realmlens -remote https://rpc.gno.land:443`.
3. Run `./deploy.sh <address> mainnet <key-name>` from the same key that
   deployed the testnet build.
4. Wait for `live`. Then call `Publish` once and confirm `Count()` returns 1.
5. Add the gnoweb URL and the package path to the project Details.
