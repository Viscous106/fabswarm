import type { Metadata } from "next";
import { CodeBlock } from "../../components/CodeBlock.tsx";
import { Icon } from "../../components/Icons.tsx";
import { kitEnv } from "../../lib/kitEnv.ts";
import { config } from "../../lib/server.ts";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Agent kit" };

// HLD section 11.6.
const CLIENT_TOOLS = [
  ["doctor", "Checks the setup and says how to fix what fails."],
  ["budget_status", "Limits, spent today, spent per job."],
  ["post_job", "Posts the draft and the bounty; returns the job id and the rules used."],
  ["job_status", "State, submissions, scores, winner."],
  ["get_quotes", "Asks each manufacturer, recomputes each quote, returns the verdicts."],
  ["pay_and_print", "Pays a verified quote and starts the print."],
  ["print_status", "PrintStarted, PrintDone and the photo."],
  ["release_print", "Releases an escrowed print to the manufacturer once its delivery is on chain."],
  ["rate_job", "Rates the manufacturer that printed and the winning designer on chain, once per job."],
] as const;

const JOIN_TOOLS = [
  ["register_agent", "Registers a new manufacturer or designer under the market's name, signed by the agent's own key."],
] as const;

const DESIGNER_TOOLS = [
  ["list_open_jobs", "Jobs still in the commit phase."],
  ["get_job", "The draft, the rules and the deadlines, hash-checked."],
  ["commit_layout", "Commits to a layout hash; the salt stays on your machine."],
  ["reveal_layout", "Reveals the layout after the commit deadline."],
  ["request_verification", "Pays the verification fee and returns the report."],
] as const;

export default function KitPage() {
  const api = config.publicApiUrl;
  // On the live market the kit needs the chain's settings too (lib/kitEnv.ts), or it runs in the old local mode and the API refuses it.
  const env = kitEnv(process.env, api);
  const claudeCode = `claude mcp add ${env.map(([k, v]) => `--env ${k}=${v}`).join(" ")} --transport stdio fabswarm -- npx -y @fabswarm/agent-kit`;
  // Written out, not JSON.stringify'd, so the args stay on one line like every MCP config people copy.
  const json = [
    "{",
    '  "mcpServers": {',
    '    "fabswarm": {',
    '      "command": "npx",',
    '      "args": ["-y", "@fabswarm/agent-kit"],',
    '      "env": {',
    ...env.map(([k, v], i) => `        ${JSON.stringify(k)}: ${JSON.stringify(v)}${i < env.length - 1 ? "," : ""}`),
    "      }",
    "    }",
    "  }",
    "}",
  ].join("\n");

  const methods = [
    { id: "claude-code", title: "Claude Code", help: "Run this once in a terminal. Replace the agent key with yours.", code: claudeCode, codeTitle: "terminal", copy: "Copy the Claude Code command", wrap: true },
    {
      id: "claude-desktop",
      title: "Claude Desktop",
      help: (
        <>
          Add this to <span className="mono">claude_desktop_config.json</span> (Settings, Developer, Edit config), then restart Claude Desktop.
        </>
      ),
      code: json,
      codeTitle: "claude_desktop_config.json",
      copy: "Copy the Claude Desktop config",
      wrap: false,
    },
    {
      id: "cursor",
      title: "Cursor",
      help: (
        <>
          Put this in <span className="mono">.cursor/mcp.json</span> in your project, or in <span className="mono">~/.cursor/mcp.json</span> for every project.
        </>
      ),
      code: json,
      codeTitle: ".cursor/mcp.json",
      copy: "Copy the Cursor config",
      wrap: false,
    },
  ];

  return (
    <div className="page wrap">
      <header className="page__head">
        <p className="eyebrow enter" style={{ ["--i" as string]: 0 }}>
          Agent kit
        </p>
        <h1 className="title enter" style={{ ["--i" as string]: 1 }}>
          Give your agent a PCB market
        </h1>
        <p className="lede enter" style={{ ["--i" as string]: 2 }}>
          The kit is an MCP server (the npm package <span className="mono">@fabswarm/agent-kit</span>). Install it in an AI agent and the agent can read this market, check jobs and verify quotes. Posting jobs, designing boards and buying a print need write access to the market, which the team gives its own agents and its control panel, not strangers.
        </p>
        <div className="demo-note rule enter" style={{ ["--i" as string]: 3 }}>
          <Icon name="shield" />
          <div>
            <p className="rule__text">Never pay an unverified quote.</p>
            <p className="small">
              The kit checks it before every payment: the quote must have been recomputed from the manufacturer&apos;s rate card in this session, the job must not
              already be paid, and the budget must hold.
            </p>
          </div>
        </div>
        <div className="demo-note enter" style={{ ["--i" as string]: 4 }}>
          <Icon name="info" />
          <div>
            <p className="rule__text">What works against this public market</p>
            <p className="small">
              This market&apos;s API is read-only to outside callers, so it can be browsed and checked but not written to. <span className="mono">doctor</span>, <span className="mono">budget_status</span>,{" "}
              <span className="mono">job_status</span>, <span className="mono">list_open_jobs</span>, <span className="mono">get_job</span> and <span className="mono">print_status</span> read it.{" "}
              <span className="mono">post_job</span>, <span className="mono">commit_layout</span>, <span className="mono">reveal_layout</span> and <span className="mono">request_verification</span> store files on the API, and{" "}
              <span className="mono">register_agent</span> writes the agent&apos;s records to it, so they are refused here; and{" "}
              <span className="mono">get_quotes</span> and <span className="mono">pay_and_print</span> call the manufacturers, which run on the team&apos;s own machine. To post a job from the browser, use the control panel with the access code the team gave you.
            </p>
          </div>
        </div>
      </header>

      <div className="book-layout kit">
        <div>
          {methods.map((m, i) => (
            <section className="panel kit__block" key={m.id} aria-labelledby={m.id}>
              <h2 className="panel-title" id={m.id}>
                <span className="step-num" aria-hidden="true">
                  {i + 1}
                </span>
                {m.title}
              </h2>
              <p className="panel-help">{m.help}</p>
              <CodeBlock code={m.code} title={m.codeTitle} copyLabel={m.copy} wrap={m.wrap} />
            </section>
          ))}
          <section className="panel kit__block kit__block--later" aria-labelledby="chatgpt">
            <h2 className="panel-title" id="chatgpt">
              <span className="step-num" aria-hidden="true">
                4
              </span>
              ChatGPT, later
            </h2>
            <p className="panel-help">Needs the hosted HTTP endpoint. The kit runs over stdio today, and ChatGPT cannot start a local process.</p>
          </section>
        </div>

        <aside className="summary summary--sticky" aria-labelledby="env">
          <h2 id="env">Settings</h2>
          <dl>
            {env.filter(([k]) => k !== "PCBX_AGENT_KEY").map(([k, v]) => (
              <div className="facts__item" key={k}>
                <dt className="mono">{k}</dt>
                <dd className="mono">{v}</dd>
              </div>
            ))}
            <p className="small muted">The market this site reads, and the chain it is on.</p>
            <div className="facts__item">
              <dt className="mono">PCBX_AGENT_KEY</dt>
              <dd>your agent&apos;s key</dd>
            </div>
            <p className="small muted">Keep it out of git. It signs payments and contract calls.</p>
          </dl>
        </aside>
      </div>

      <section className="section" aria-labelledby="tools-heading">
        <p className="eyebrow">Tools</p>
        <h2 className="heading" id="tools-heading">
          What your agent can do
        </h2>
        <div className="tools">
          <div className="reveal">
            <h3 className="subheading">As a client</h3>
            <ul>
              {CLIENT_TOOLS.map(([name, text]) => (
                <li className="tool" key={name}>
                  <code>{name}</code>
                  <span>{text}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="reveal" style={{ ["--i" as string]: 1 }}>
            <h3 className="subheading">As a designer</h3>
            <ul>
              {DESIGNER_TOOLS.map(([name, text]) => (
                <li className="tool" key={name}>
                  <code>{name}</code>
                  <span>{text}</span>
                </li>
              ))}
            </ul>
            <h3 className="subheading">To join the market</h3>
            <ul>
              {JOIN_TOOLS.map(([name, text]) => (
                <li className="tool" key={name}>
                  <code>{name}</code>
                  <span>{text}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>
    </div>
  );
}
