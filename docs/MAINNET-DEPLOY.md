# Mainnet deployment

RealmLens is live on Onyx testnet and on Gno.land mainnet.

## Deployed

| Item | Value |
| --- | --- |
| Deployer address | `g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn` |
| Testnet realm | `gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens` |
| Testnet URL | https://onyx.testnets.gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens |
| Testnet status | live, `Count()` returns 1, GPAS `pass` |
| Mainnet realm | `gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens` |
| Mainnet URL | https://gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens |
| Mainnet tx hash | `mxmNJnd4ePbP6Pc0RjECMEyGi7xUsoZAIpx3lCQ3OSs=` |
| Mainnet height | 2326570 |
| Mainnet GPAS | `pass`, enabled at 2026-12-16T14:23:10Z |
| Mainnet status | live, `Count()` returns 1 |
| Mainnet report tx | `1YSxmUamSYf+n4XD5pg7R7pXYP7KWbnrrMtsiWKjFdU=`, height 2329913 |

The mainnet path is permanent. Do not redeploy.

## Original steps (for reference)

1. Check that the deployer key holds mainnet GNOT:

   ```bash
   gnokey list
   gnokey query auth/accounts/<your-g1-address> -remote https://rpc.gno.land:443
   ```

2. Run the deploy script with the same key that deployed on testnet, so the
   mainnet path matches the address the GNOT was sent to:

   ```bash
   cd gno
   ./deploy.sh <your-g1-address> mainnet <key-name>
   ```

   The script rewrites `realmlens/gnomod.toml` to the deployer path, runs
   `gno test`, stages only production files, and prints the transaction hash.
   It does not send anything until you confirm the prompt.

3. Wait for the realm to become live. Mainnet uses the inert code-submission
   policy, so a new package is parked for about one hour until it is enabled.
   Check the status with GPAS:

   ```bash
   curl 'https://gpas.gno.land/api/packages?path=gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens'
   ```

   A `pass` status means the package is approved. The realm page loads after
   `enable_at`.

4. Restore the repository module path after deployment, because `gnomod.toml`
   is tracked:

   ```bash
   git checkout -- realmlens/gnomod.toml
   ```

5. Add these two lines at the top of the build's Details on DoraHacks:

   ```
   Mainnet deployment link: https://gno.land/r/<your-g1-address>/realmlens
   Mainnet realm or package path: gno.land/r/<your-g1-address>/realmlens
   ```

6. Publish one report from the app, then check `Count()` on gnoweb. A live
   realm with one report is the same evidence used on testnet.

## Cost

Deployment pays gas plus a storage deposit. The exact amount is set by the
chain. The mainnet deploy used 14,223,174 gas of the 20,000,000 limit.
