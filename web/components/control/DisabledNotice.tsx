import { CodeBlock } from "../CodeBlock.tsx";
import type { ServerAction } from "./ActionForm.tsx";
import { UnlockForm } from "./UnlockForm.tsx";

// What /control says when it may not be used: how to turn it on, and nothing else.
export function DisabledNotice({ reason, unlockAction, message }: { reason: "DISABLED" | "NOT_LOCAL" | "LOCKED" | string; unlockAction?: ServerAction; message?: string }) {
  // A public host whose access code is missing or too short: say that, not how to start the local demo.
  if (reason === "DISABLED" && message?.includes("PCBX_CONTROL_CODE")) {
    return (
      <div className="empty empty--down" role="alert">
        <h2 className="subheading">Controls are off</h2>
        <p>{message}</p>
      </div>
    );
  }
  if (reason === "LOCKED") {
    return (
      <div className="empty" role="status">
        <h2 className="subheading">Enter the access code</h2>
        <p className="prose">
          This is the live control panel: it posts a real job to the Hedera testnet contract from the team&apos;s demo wallet. It is locked so only people the team trusts can spend from it.
        </p>
        {unlockAction ? <UnlockForm action={unlockAction} /> : null}
        <p className="small muted">The agents that take the job (designers, verifier) run on the team&apos;s machine: a job posted while they are off waits until its deadline and can then be refunded.</p>
      </div>
    );
  }
  if (reason === "NOT_LOCAL") {
    return (
      <div className="empty empty--down" role="alert">
        <h2 className="subheading">The control panel only answers on this machine</h2>
        <p>
          This request did not come from localhost, so it was refused. Open the site from the machine that runs it, at <span className="mono">http://localhost:3000/control</span>.
        </p>
      </div>
    );
  }
  return (
    <div className="empty" role="status">
      <h2 className="subheading">Controls are off</h2>
      <p className="prose">
        The control panel posts jobs and pays manufacturers with the demo client&apos;s key, so it only exists when you ask for it, and only for requests from this machine.
        Start the site with the flag, with the demo stack running:
      </p>
      <CodeBlock
        title="turn the controls on"
        copyLabel="Copy the commands"
        code={`DEMO_NO_WEB=1 make demo\nPCBX_WEB_CONTROLS=1 pnpm -F web dev:local`}
      />
      <p className="small">
        Run each in its own terminal, then open <span className="mono">http://localhost:3000/control</span>. The first starts the API, the verifier, both manufacturers and the three designers
        without a website; the second starts the website with the controls on, bound to this machine only.
      </p>
      <p className="small muted">
        The client key is read on the server from <code>PCBX_ENV_FILE</code> (default <code>.env.local</code> in the repo root) and never sent to the browser.
      </p>
    </div>
  );
}
