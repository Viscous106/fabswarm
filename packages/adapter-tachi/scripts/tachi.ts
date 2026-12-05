// FabSwarm on Tachi: keys, funding, deployment and status. Run from the repo root:
//
//   node --env-file=.env.local packages/adapter-tachi/scripts/tachi.ts <command>
//
//   keys                   create the funder mnemonic and one even-y Tachi key per agent if missing (appended to
//                          .env.local, never printed); prints addresses only
//   status                 the funder's signet BTC and Tachi sats, each agent's sats, and the deployment if any
//   deposit <sats>         lock <sats> of the funder's signet BTC in a vault and register it on Tachi (~10 min)
//   register <txid> <sats> finish a deposit whose L1 transaction confirmed but whose registration did not
//   check                  simulate every contract deploy on the live SatVM (no funds needed): gas against the cap
//   guard [--send]         the client's AgentWallet allowing one payment and refusing two (wrong payee, over the cap), on
//                          the live SatVM; --send commits them (explorer links in deploy/tachi/guard-signet.json)
//   ratings                deploy the Ratings contract next to the board (reputation the job's client writes after
//                          finalize); recorded as `ratings` in deploy/tachi/signet.json
//   deploy [--permit2]     deploy the contracts, give each agent gas and tokens, write deploy/tachi/signet.json;
//                          --permit2 also deploys the vendored Permit2 SignatureTransfer and gives the board its
//                          address, so a client can post with one signature (PCBX_TACHI_PERMIT2=1)
//
// Secrets: PCBX_TACHI_FUNDER_MNEMONIC and PCBX_TACHI_KEY_<AGENT> live only in .env.local. Nothing here prints them.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";
import { depositToTachi, funderStatus, openFunder, registerDeposit } from "../src/fund.ts";
import { generateTachiKey, tachiAccount } from "../src/keys.ts";
import { SIGNET_RPC, TachiRpc } from "../src/rpc.ts";
import { AGENTS, DEPLOYMENT_FILE, loadDeployment } from "../src/deployment.ts";

const ENV_FILE = ".env.local";
const env = process.env;
const rpc = new TachiRpc({ baseUrl: env.PCBX_TACHI_RPC_URL?.trim() || SIGNET_RPC });

const die = (m: string): never => {
  console.error(`tachi: ${m}`);
  process.exit(1);
};
const sats = (n: bigint) => `${n.toLocaleString("en-US")} sats`;

function appendSecret(name: string, value: string) {
  if (existsSync(ENV_FILE) && new RegExp(`^${name}=`, "m").test(readFileSync(ENV_FILE, "utf8"))) return false;
  appendFileSync(ENV_FILE, `${existsSync(ENV_FILE) && !readFileSync(ENV_FILE, "utf8").endsWith("\n") ? "\n" : ""}${name}=${value}\n`);
  env[name] = value;
  return true;
}

function funder() {
  const m = env.PCBX_TACHI_FUNDER_MNEMONIC?.trim();
  if (!m) die("PCBX_TACHI_FUNDER_MNEMONIC is not set: run `keys` first (with --env-file=.env.local)");
  return openFunder(m!, { rpcUrl: rpc.baseUrl });
}

function agentKey(id: string): string {
  const k = env[`PCBX_TACHI_KEY_${id.toUpperCase()}`]?.trim();
  if (!k) die(`PCBX_TACHI_KEY_${id.toUpperCase()} is not set: run \`keys\` first`);
  return k!;
}

const [cmd, ...args] = process.argv.slice(2);
switch (cmd) {
  case "keys": {
    const made: string[] = [];
    if (appendSecret("PCBX_TACHI_FUNDER_MNEMONIC", generateMnemonic(wordlist, 128))) made.push("funder mnemonic");
    for (const id of AGENTS) if (appendSecret(`PCBX_TACHI_KEY_${id.toUpperCase()}`, generateTachiKey())) made.push(id);
    console.log(made.length ? `created (in ${ENV_FILE}, not shown): ${made.join(", ")}` : "all Tachi keys already exist");
    const f = funder();
    console.log(`\nfunder: faucet address ${f.receiveAddress} | Tachi ${f.account.address}`);
    for (const id of AGENTS) console.log(`${id.padEnd(9)} ${tachiAccount(agentKey(id)).address}`);
    break;
  }
  case "status": {
    const f = funder();
    const s = await funderStatus(f, rpc);
    console.log(`funder  faucet address ${s.receiveAddress}: ${sats(s.l1ConfirmedSats)} confirmed on signet`);
    console.log(`        Tachi ${s.tachiAddress}: ${sats(s.tachiSats)} spendable`);
    for (const id of AGENTS) {
      const a = tachiAccount(agentKey(id));
      const v = (await rpc.vtxos(a.pubKeyHex)).filter((x) => !x.spent && !x.locked).reduce((t, x) => t + BigInt(x.amount), 0n);
      console.log(`${id.padEnd(9)}${a.address}: ${sats(v)}`);
    }
    const d = loadDeployment();
    console.log(d ? `\ndeployed (${DEPLOYMENT_FILE}): board ${d.board}, token ${d.token}, from height ${d.startHeight}` : `\nnot deployed yet (${DEPLOYMENT_FILE} is missing)`);
    break;
  }
  case "deposit": {
    const amount = BigInt(args[0] ?? die("usage: deposit <sats>"));
    const f = funder();
    const r = await depositToTachi(f, { amountSats: amount, tachi: rpc, onStep: (step, d) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${step}`, Object.fromEntries(Object.entries(d).map(([k, v]) => [k, String(v)]))) });
    console.log(`deposited: L1 ${r.l1Txid}, VTXO ${r.vtxoId}`);
    break;
  }
  case "register": {
    const [txid, amount] = args;
    if (!txid || !amount) die("usage: register <l1 txid> <sats>");
    const r = await registerDeposit(funder(), { amountSats: BigInt(amount!), tachi: rpc, l1Txid: txid!, onStep: (step, d) => console.log(step, d) });
    console.log(`registered: VTXO ${r.vtxoId}`);
    break;
  }
  case "deploy": {
    const { deployTachi, DEFAULT_PLAN } = await import("../src/deploy.ts");
    const f = funder();
    const keys = Object.fromEntries(AGENTS.map((id) => [id, agentKey(id)])) as Record<(typeof AGENTS)[number], string>;
    const plan = args.includes("--permit2") ? { ...DEFAULT_PLAN, permit2: "deploy" as const } : DEFAULT_PLAN;
    const d = await deployTachi({ rpc, funderKey: f.account.key, agentKeys: keys, plan, onStep: (m) => console.log(`[${new Date().toISOString().slice(11, 19)}] ${m}`) });
    console.log(`\ndeployed: board ${d.board}, token ${d.token}; written to ${DEPLOYMENT_FILE}`);
    break;
  }
  case "check": {
    const { simulateDeploys } = await import("../src/deploy.ts");
    const gas = await simulateDeploys(rpc, funder().account.address);
    for (const [name, g] of Object.entries(gas)) console.log(`${name.padEnd(20)} ${String(g).padStart(9)} gas${g > 1_000_000 ? "  OVER THE 1,000,000 CAP" : ""}`);
    break;
  }
  case "guard": {
    // the spending controls on the live chain (guard.ts); --send commits each case and records the links
    const { guardDemo } = await import("../src/guard.ts");
    const d = loadDeployment();
    if (!d?.complete) die("deploy first");
    const send = args.includes("--send");
    const cases = await guardDemo({ rpc, deployment: d!, keys: { client: agentKey("client"), mill: agentKey("mill"), sim: agentKey("sim") }, send, log: (m) => console.log(m) });
    if (send) {
      const file = DEPLOYMENT_FILE.replace(/signet\.json$/, "guard-signet.json");
      writeFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), wallet: d!.wallets.client?.address, cases: cases.map((c) => ({ ...c, amount: String(c.amount) })) }, null, 2)}
`);
      console.log(`recorded in ${file}`);
    }
    if (cases.some((c) => c.outcome !== c.expected)) process.exit(1);
    break;
  }
  case "ratings": {
    // One contract creation from the funder, simulated first by the sender (a failed Tachi tx still costs gas).
    const { ratingsDeployData } = await import("@fabswarm/adapter-evm");
    const { saveDeployment } = await import("../src/deployment.ts");
    const { TachiSender } = await import("../src/sender.ts");
    const { explorerTx } = await import("../src/agent.ts");
    const d = loadDeployment();
    if (!d?.complete) die("deploy first");
    if (d!.ratings) die(`Ratings is already deployed at ${d!.ratings}`);
    const f = funder();
    const sender = new TachiSender({ rpc, keys: [f.account.key] });
    const { hash, receipt } = await sender.send({ from: f.account.address, data: ratingsDeployData(d!.board as `0x${string}`) });
    const created = receipt.contract_address ?? die(`the receipt of ${hash} has no contract address`);
    const at = (created.startsWith("0x") ? created : `0x${created}`).toLowerCase();
    if ((await rpc.code(at)) === "0x") die(`no code at ${at} after the deploy`);
    d!.ratings = at;
    d!.txs.ratings = hash;
    saveDeployment(d!);
    console.log(`Ratings at ${at} (gas ${receipt.gas_used}): ${explorerTx(hash)}`);
    break;
  }
  default:
    die("commands: keys | check | status | guard [--send] | deposit <sats> | register <txid> <sats> | deploy | ratings");
}
