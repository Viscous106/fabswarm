import { CodeBlock } from "../CodeBlock.tsx";

// What /control says when it may not be used: how to turn it on, and nothing else.
export function DisabledNotice({ reason }: { reason: "DISABLED" | "NOT_LOCAL" | string }) {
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
