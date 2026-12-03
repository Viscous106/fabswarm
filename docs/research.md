# Verified technical facts (research, 2026-12-01)

Collected **before kickoff** by research agents that read primary docs, package sources and live endpoints. No code
was written. **UNVERIFIED** marks anything not confirmed. Check these against the real packages during the Day-1
smoke tests.

---

## Hedera (testnet) and x402

### x402 package
- **`@x402/hedera` 2.32.0** (2026-11-20), part of `x402-foundation/x402`.
  - Pin **all** `@x402/*` packages to 2.32.0.
  - Subpaths: `@x402/hedera/exact/{client,server,facilitator}`.
  - Import `PrivateKey`, `AccountId` and similar from `@x402/hedera`. Installing `@hiero-ledger/sdk` separately breaks
    at runtime with `t.startsWith is not a function`.
- **Protocol v2 only.**
  - Headers: `PAYMENT-REQUIRED` (base64 JSON on the 402 response), `PAYMENT-SIGNATURE` (on the paid retry),
    `PAYMENT-RESPONSE` (on the reply).
  - The Hedera docs still say `X-Payment`, which is the old v1 name.
- **Network id:** `hedera:testnet`. Register with `"hedera:*"`.

### Assets and units
- **HBAR:** `asset: "0.0.0"`, amounts in **tinybars** (8 decimals).
- **Testnet USDC:** `0.0.429274` (6 decimals). Both sides must associate the token first. Faucet: faucet.circle.com.
- **Decision:** use HBAR. A `"$0.01"` price means USDC by default, so prices must be written as
  `{ amount: "<tinybars>", asset: "0.0.0" }`.

### Selling (Express shown; Hono uses `@x402/hono`, Next uses `@x402/next`)
```ts
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { HTTPFacilitatorClient } from "@x402/core/server";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
const facilitator = new HTTPFacilitatorClient({ url: "https://x402.org/facilitator" });
const server = new x402ResourceServer(facilitator).register("hedera:*", new ExactHederaScheme());
app.use(paymentMiddleware({ "POST /print": { accepts: [{ scheme: "exact", network: "hedera:testnet",
  payTo: "0.0.SELLER", price: { amount: "10000000", asset: "0.0.0" }, maxTimeoutSeconds: 60,
  extra: { /* deterministic custom data */ } }], description: "Print job" } }, server));
```
- `price` and `payTo` can be functions of the request (`DynamicPrice` / `DynamicPayTo`).
- `unpaidResponseBody` customises the 402 body.

### Buying
```ts
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
const signer = createClientHederaSigner("0.0.BUYER", PrivateKey.fromStringECDSA(KEY), { network: "hedera:testnet" });
const client = new x402Client().register("hedera:*", new ExactHederaScheme(signer))
  .setSpendControls({ allowedAssets: [{ network: "hedera:testnet", asset: "0.0.0", maxAmountPerPayment: "<tinybars>" }] });
const pay = wrapFetchWithPayment(fetch, client);
```
- **Spend controls block HBAR by default.** Only USDC is allowed, with a $1 cap. Without the `allowedAssets` entry
  above you get "All payment requirements were rejected by spendControls".
- **Other hooks:**
  - `client.registerPolicy((v, reqs) => reqs.filter(...))` filters offers before one is chosen.
  - `client.onBeforePaymentCreation(async ({ paymentRequired, selectedRequirements }) => ({ abort: true, reason }))`
    is where our running budget lives, and where we refuse an unverified quote.
  - `paymentRequirementsSelector` picks among offers.

### 402 format (v2)
- `PaymentRequired`:
  `{ x402Version: 2, error?, resource: { url, description?, mimeType? }, accepts: PaymentRequirements[], extensions? }`
- `PaymentRequirements`: `{ scheme, network, asset, amount, payTo, maxTimeoutSeconds, extra }`.
  - On Hedera, `extra.feePayer` is required. It is filled in from the facilitator's `/supported` response.
- **Custom keys in `extra` are allowed.** The spec reserves only `assetTransferMethod` and `paymentFlow`.
- **GOTCHA:** on the paid retry the server rebuilds the requirements, and the client's echoed `accepted.extra` must
  deep-match them. **Custom `extra` must be deterministic** for the same request: no timestamps, nonces or "current
  block". Otherwise you get "No matching payment requirements".
- **Settlement result:** `{ success, transactionId: "0.0.x@secs.nanos", network, payer }`.

### Facilitators (live `/supported` checked)
- **x402.org:** `https://x402.org/facilitator`. Testnet only, no key, feePayer `0.0.9185802`. **Primary.**
- **Blocky402:** `https://api.testnet.blocky402.com`, feePayer `0.0.7162784`. **Backup.**
- **Self-hosting** is possible with `examples/typescript/facilitator`. It needs a funded fee-payer account, which must
  not be the same as `payTo`.
- The facilitator's alias policy defaults to `reject`, so `payTo` must be an existing `0.0.x` account.

### Hedera EVM
- **Chain ids:** testnet **296**, mainnet 295.
- **RPC:** `https://testnet.hashio.io/api` (development use, rate-limited).
- **Units:**
  - Inside contracts, `msg.value`, `.balance` and `call{value:}` are in **tinybars**.
  - JSON-RPC and ethers/viem `value` are in **weibars** (18 decimals), so `parseEther("1")` = 1 HBAR.
  - Never scale `msg.value`. Solidity's `1 ether` means 10^10 HBAR on Hedera.
- **Paying out of a contract:** use `call{value:}`, not `transfer`/`send`. The 2300-gas stipend can't create hollow
  accounts.
- **Keys:** ECDSA, hex-encoded. ED25519 accounts can't deploy.
- **Tools:** Hardhat 3 network entry `{ type: "http", url: hashio, chainId: 296, accounts: [...] }`. Foundry also works.

### Accounts
- **Faucet:** https://portal.hedera.com/faucet gives 100 HBAR per account per 24 hours. It accepts a `0.0.x` id or
  an EVM address (it auto-creates a hollow account).
- **Hollow accounts** (HIP-583) can receive but can't send until completed, which happens on their first
  self-signed transaction.
- **Use real `0.0.x` ECDSA accounts** for every agent: the payTo, payer and fee-payer roles all need them.

### Mirror node
- **Base:** `https://testnet.mirrornode.hedera.com`.
- **Contract logs:** `GET /api/v1/contracts/{id|evm}/results/logs?topic0=..&timestamp=gte:..`.
  - Any topic filter needs a timestamp window of **7 days or less**.
  - The default order is descending.
  - Data lags consensus by a few seconds.
- **Transactions:** `GET /api/v1/transactions/{0.0.x-secs-nanos}`.
- **HashScan:** `https://hashscan.io/testnet/transaction/<id or hash>` (also `/contract/<id>`, `/account/<id>`).

### Not available to us
- **Hedera "Agent Accounts":** marketing page and early-access form only. No SDK, no testnet.
- **HIP-1341 is Pectra support**, not agent accounts. Don't cite it.
- **Native account hooks (HIP-1195)** are probably disabled. UNVERIFIED.
- **Hedera Agent Kit** `@hashgraph/hedera-agent-kit` 4.2.0 exists, but its policies run in the SDK and it has no x402
  plugin. We don't need it.

---

## ENS (Sepolia runs ENSv2)

### What runs on Sepolia
- **Sepolia runs ENSv2** (public beta since 2026-08-12). The v1 contracts are no longer in use there.
  - **Namechain was cancelled** (Feb 2026).
  - Mainnet still runs v1.
- **Apps:** https://sepolia.app.ens.domains, and https://sepolia.explorer.ens.domains (registration happens here).

### Registering a name
- **Cost:** Sepolia ETH for gas, plus a fee in **MockUSDC** `0x240b0316df57887dbbe58b586508b19e633a14aa`.
  Its `mint(to, amount)` has no access control, 6 decimals.
- **Steps with ensjs 5.4.0:**
  1. `commitName`
  2. Wait **60 s**.
  3. Approve the ETHRegistrar for `base + premium`.
  4. `registerName({ ..., resolverAddress })`.
- **GOTCHA:** ensjs defaults the resolver to `zeroAddress`. Deploy the resolver first and pass it in.

### Key addresses (Sepolia v2)
| Contract | Address |
|---|---|
| ETHRegistrar | `0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3` |
| ETHRegistry | `0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4` |
| VerifiableFactory | `0xda70306c98e97ece36f997a21368e53298572991` |
| PermissionedResolverImpl | `0x115eb53f0c60696633855f90b138178fb40b2b2c` |
| Universal Resolver (viem default) | `0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe` |

### Resolver and subnames
- **Deploying the resolver:**
  `VerifiableFactory.deployProxy(PermissionedResolverImpl, salt, initialize(grants, calls))`. Docs:
  https://docs.ens.domains/ensv2/verifiable-factory
- **Simplest subnames:** write records for `mill.<p>.eth` and similar directly on the parent's resolver. Wildcard
  resolution handles the rest, with no subregistry needed.
- **Setters take a DNS-encoded name** (`toHex(packetToBytes(normalize(n)))`), not a namehash:
  - `setText(bytes name, string key, string value)`
  - `setAddress(bytes name, uint256 coinType, bytes addr)`
  - `multicall(bytes[])`
- **Roles are per key across every name on a resolver.** One owner for all our names is fine.

### Reading
- `getEnsText({ name: normalize(n), key })` and `getEnsAddress({ name, coinType: toCoinType(296) })` with viem 2.35
  or later (latest 2.58.8).
- viem's `sepolia` chain already sets the Universal Resolver. Don't hardcode resolver addresses.

### Record names and coin types
- **Custom keys must be namespaced** (ENSIP-5), e.g. `eth.<project>.pcb.rules`. Not `pcb.rules`.
- **Hedera testnet address coinType:** `0x80000000 | 296` = **2147483944** (ENSIP-11). Set it explicitly.
- **Agent records:**
  - ENSIP-26 (draft): `agent-context`, and `agent-endpoint[mcp|a2a|web]`.
  - ENSIP-27 (draft): `class=Agent`, `schema`.
  - ENSIP-25 (draft): `agent-registration[<ERC-7930 registry>][<agentId>]="1"` links a name to ERC-8004.
- **ERC-8004 registries are deployed on both Sepolia and Hedera testnet:**
  - Identity `0x8004A818BFB912233c491871b3d84c89A494BD9e`
  - Reputation `0x8004B663056A597Dffe9eCcC1965A193B7388713`

### Audit trail
- The v2 resolver emits `TextUpdated(uint256 indexed recordId, string indexed keyHash, string key, string value)`
  with the **full value**.
- `Linked(recordId, node, name)` maps a name to its recordId.
- So the rate-card history is readable with `getLogs`. The ENS subgraph covers v1 only.

### What ENS judges asked for before
From ETHGlobal NY 2026 ENS prizes, read from a mirror (UNVERIFIED that it's official):
- "obvious how ENS improves identity or discoverability, not cosmetic"
- "Demo must be functional (no hard-coded values)"

---

## KiCad / Freerouting / pcb2gcode

### Versions
- **KiCad 10.0.8**, Docker image `kicad/kicad:10.0.8`.
  - Includes `kicad-cli` and Python `pcbnew`.
  - Runs as uid 1000, amd64, about 0.8 GB.
- **Freerouting 2.6.0.**
  - The `freerouting-cli-2.6.0-linux-x64.tar.gz` release is a native binary that needs no Java.
  - The JAR needs Java 25; this machine has 21.
- **pcb2gcode 3.3.0** upstream. It was dropped from nixpkgs unstable; use `nixos-26.05#pcb2gcode` or apt.

### Building the board
- **The SWIG `pcbnew` API is the only headless way to build a board in 10.x.** It's deprecated and goes away in 11.
- **Confirmed helpers:**
  - `NewBoard`, `LoadBoard`, `SaveBoard(path, board)`
  - `FootprintLoad(lib.pretty, name)`
  - `ExportSpecctraDSN(board, path)`, `ImportSpecctraSES(board, path)`
  - `FromMM`, `VECTOR2I_MM`
- **Rules:** set `BOARD_DESIGN_SETTINGS` (`m_TrackMinWidth`, `m_MinClearance`, `m_MinThroughDrill`,
  `m_CopperEdgeClearance`…) and drop a `<board>.kicad_dru` next to the board. Constraint names: `track_width`,
  `clearance`, `hole_size`, `edge_clearance`, `hole_clearance`, `annular_width`.
- **No kicad-cli equivalent for DSN/SES.** Use Python only.

### Routing
```
freerouting-cli -de board.dsn+board.kicad_pro+board.kicad_pcb -do board.ses --gui.enabled=false \
  --router.autorouter.max_passes=100 --router.max_threads=4 --usage_and_diagnostic_data.disable_analytics=true
```
- Single-sided boards: `--router.layers.routable=false,true`.
- Wrap the call in `timeout`.

### DRC
- **Command:** `kicad-cli pcb drc --format json -o drc.json [--units mm] board.kicad_pcb`.
- **Don't trust the exit code alone:** the default severity counts warnings too, so silkscreen issues cause exit 5.
  Gate on the JSON instead: error-severity `violations` plus `unconnected_items`.
- **`--schematic-parity` is a silent no-op** unless `<board>.kicad_sch` exists. **We check nets ourselves.**

### Measuring and exporting
- **Stats:** `kicad-cli pcb export stats --format json --units mm` (KiCad 10) gives board area, width, height and
  drill holes. Values are strings with units.
- **Python fallback:** `GetBoardPolygonOutlines(poly, False)` plus `poly.Area()/1e12`.
- **Exports:** `kicad-cli pcb export gerbers -l F.Cu,B.Cu,Edge.Cuts …` and
  `kicad-cli pcb export drill --format excellon --excellon-units mm`. Keep both on absolute origin.

### Milling
- pcb2gcode key options: `--back/--front`, `--drill`, `--outline`, `--metric --metricoutput`, `--zsafe`, `--zwork`,
  `--mill-diameters`, `--isolation-width`, feeds and speeds, `--zdrill`, `--cutter-diameter`, `--zcut`, `--bridges`.
- Board rules must be at least the bit width, e.g. clearance and track 0.4 mm or more.

### Risks
- A malformed outline only produces a warning in DSN export. Assert the outline first.
- Saving under a different basename drops `.kicad_dru`.
- Pin `kicad/kicad:10.0.8`. Don't mix in the nix KiCad build.

---

## Agent kit (MCP)

### SDK
- **Use `@modelcontextprotocol/sdk` 1.32.x (v1),** because `@x402/mcp` depends on v1. Zod 4.
- **API:**
  - `new McpServer({name, version}, { instructions })`
  - `registerTool(name, {description, inputSchema, annotations}, cb)`
  - `StdioServerTransport`; `server/streamableHttp.js` for HTTP.
  - Log to stderr only.

### Install commands
- **Claude Code:** `claude mcp add --env K=V --transport stdio <name> -- npx -y <pkg>`. Use
  `--transport http <name> <url>` for a remote server.
- **Claude Desktop:** the `mcpServers` JSON in `claude_desktop_config.json`.
- **Cursor:** `.cursor/mcp.json`.
- **ChatGPT:** **remote (Streamable HTTP) only**, through developer mode.

### Instructions files
Ship three:
- the MCP `instructions` field (reaches every client)
- `AGENTS.md`
- a `SKILL.md` in both `.claude/skills/<name>/` and `.agents/skills/<name>/`

### `@x402/mcp`
It only works if the MCP *client* speaks x402, and Claude, Cursor and ChatGPT don't. Instead, our tools pay through
`@x402/fetch`.

---

## Prior art to position against
- **AgentRouter** (ETHGlobal Lisbon 2026, Hedera track winner): a marketplace for paid inference over Hedera x402,
  with providers staking HBAR and a verifier spot-checking them.
- **Tally** (Hedera x402 bounty winner): an MCP server for budget-capped payments, with HCS audit logs.
- **StableCoinManager, agentpay-mcp, Coinbase payments-mcp:** budget-capped MCP wallets.
- **What that leaves for us:** checking quotes against an ENS rate card (with its history), a deterministic design
  contest, and PCB fabrication.
- **Earlier (see context.md):** Fabyn, Formicarium, Printly, cronLock, x4 Pay, ChainMachina, allowance.eth,
  Agent Vault, x402r, agora402.
