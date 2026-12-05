// The settings the /kit page tells people to give their agent, in the order they are printed. In chain mode (the live market) the kit needs the chain's
// settings as well as the API URL, or it runs in the old local mode and the API refuses it. Everything here ends up in a copyable command on a PUBLIC page, so
// each value is checked: an RPC URL is printed only when it is one of the known public endpoints (a keyed one becomes a placeholder), the start block is
// digits, the contract a plain address, the units one short word.
export const PUBLIC_RPC_URLS: readonly string[] = ["https://testnet.hashio.io/api"];

export function kitEnv(env: Record<string, string | undefined>, apiUrl: string): [string, string][] {
  const out: [string, string][] = [["PCBX_API_URL", apiUrl]];
  const rpc = env.PCBX_CHAIN_RPC_URL?.trim() ?? "";
  const contract = env.PCBX_JOBBOARD_ADDRESS?.trim() ?? "";
  if (rpc !== "" && contract !== "") {
    out.push(["PCBX_CHAIN_RPC_URL", PUBLIC_RPC_URLS.includes(rpc) ? rpc : "<your-rpc-url>"]);
    if (/^0x[0-9a-fA-F]{40}$/.test(contract)) out.push(["PCBX_JOBBOARD_ADDRESS", contract]);
    const units = env.PCBX_CHAIN_UNITS?.trim() ?? "";
    if (/^[a-z]{3,10}$/.test(units)) out.push(["PCBX_CHAIN_UNITS", units]);
    const start = env.PCBX_CHAIN_START_BLOCK?.trim() ?? "";
    if (/^\d{1,12}$/.test(start)) out.push(["PCBX_CHAIN_START_BLOCK", start]);
  }
  out.push(["PCBX_AGENT_KEY", "<your-agent-key>"]);
  return out;
}
