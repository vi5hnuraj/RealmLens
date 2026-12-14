# Mainnet deployment

RealmLens is live on Onyx testnet. The hackathon rules also require a mainnet
deployment before the deadline. This page gives the exact steps. The author
must run them: the key and the GNOT belong to the deployer.

## What is already done

| Item | Value |
| --- | --- |
| Testnet realm | `gno.land/r/g18es7vkw75yg7ykyfvfk7junjl8d7rzs9wp49wn/realmlens` |
| Testnet status | live, `Count()` returns 1 |
| Mainnet realm | not deployed yet |

## Steps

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
   policy, so a new package can stay parked until an approver enables it. The
   script polls the status and prints `live` or `parked`.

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
chain. Do not deploy with a key that cannot cover both.
