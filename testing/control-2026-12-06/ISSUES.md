# /control (hosted) test run, 2026-12-06
Env: https://fabswarm-web.onrender.com/control (Render free plan; API = Hetzner box via trycloudflare tunnel), Chrome (version below), viewports 1440/1024/768/390, signed out (access code not entered yet)
Scope tested: locked page (S-01), access-code form (S-02), unlocked panel survey + validation (S-03), claims/links/deep links (S-04), passive security (S-05), unlocked at 390/768 (S-07).
S-06 done on a local full stack (Hedera testnet); the hosted /control still needs the box write token for its agents.

## Summary (draft; final after S-06)
Counts (excl. Check/flaky): High 0, Med 3 (ISS-001, ISS-006, ISS-008), Low 6 (ISS-002, -003, -004, -005, -007, -009).
Top issues: ISS-006 the showcase jobs (7, 9, 10, 11) show "No quotes yet" on the hosted site, because their signed verdicts live in other APIs' databases; ISS-001 every page says "connecting" for 16 s, because the API's event stream writes nothing until its first 15 s ping.
Fix order (grouped by cause):
1. ISS-001: one line in services/api/src/jobRoutes.ts (write a ping as soon as /events/stream opens). Removes the "backend looks down" impression on every page.
2. ISS-006: replay the signed quote logs of jobs 7/9/10/11 into the box (needs the write token) + make the empty-state copy state-aware; long term run the hosted agents/autopilot with DEMO_REMOTE_API so verdicts land on the box.
3. ISS-004 + ISS-005 + ISS-007: small web/ polish on the panel (chain balance in Budget, wider/shorter spec selects, a loading state for job navigation).
4. ISS-002: security headers in web/next.config.ts. ISS-003: keep the active nav link in view on phones.
Coverage by SFDIPOT: Structure (routes, links, deep links) yes; Function (unlock, validation, presets) yes, live post pending; Data (invalid inputs, on-chain data vs page) yes; Interfaces (server actions, API, event stream, chain) yes; Platform (4 viewports, Chrome 152) yes, other browsers no; Operations (reload, new navigation, session persistence) yes; Time (session expiry ~2.5 h observed, not waited out; windows/deadlines in S-06) partial.
Context at start (07:55 IST): the hosted API is healthy (/health ok, indexed to head); NO market agents are running (the laptop that ran them died), so a job posted now would get no designers.

## Issues
### ISS-001 [Med] The live indicator says "connecting" for ~16 s on every page load (live updates start only then)  (status: fixed in the working tree, verified locally (not deployed): services/api/src/jobRoutes.ts writes a ping as soon as /events/stream opens; new test fails without it. Local fixed API: first byte 0.001-0.004 s (was 15.9 s); pill 'live' 2.0 s after navigation (was 16 s). Takes effect on the hosted site only after the box API image is rebuilt (docs/HOSTING.md steps 3-5))   tags: performance|ux
- **Where:** header status pill (every page, seen on /control); website route web/app/api/events/route.ts proxying the API's GET /events/stream
- **Found in session:** S-01   **Frequency:** 4/4 (browser 1/1: "connecting" at t+1/5/15 s, "live" by t+30 s; curl 3/3)   **Affects:** every visitor, every page load
- **Steps to reproduce:** 1. Open https://fabswarm-web.onrender.com/control in a fresh tab. 2. Watch the pill next to "Post a job". Or: `curl -s -N -m 40 -o /dev/null -w '%{time_starttransfer}\n' 'https://fabswarm-web.onrender.com/api/events?since=127'`
- **Expected:** "live" within a second or two of the page loading.   **Oracle:** the pill's own meaning (connected = live); product consistency (locally, with no tunnel, it reads "live" at once)
- **Actual:** "connecting" (orange) for 16 s. Time to first byte of the stream: 16.03 / 15.96 / 16.31 s via the website, 15.87 s directly through the API tunnel; the page itself answers in 0.07-1.6 s.
- **Impact / workaround:** a judge opening any page sees "connecting" and may think the backend is down (this is likely the "backend broke" impression); new events are not pushed during that window. Workaround: wait ~16 s or reload.
- **Debug detail:** browser: GET /api/events?since=127 at 02:17:22 UTC, response 200 text/event-stream at 02:17:38. Pill DOM: `<p class="live" data-status="connecting">` then `data-status="live"`.
- **Evidence:** evidence/S01-control-1440.png, evidence/S01-control-390.png (both show "connecting" after networkidle), evidence/S-01.trace.zip
- **Suspected cause (verified in source):** services/api/src/jobRoutes.ts, GET /events/stream: after replaying the backlog it waits `setTimeout(r, 15_000)` and only then writes the first `ping`. When the client is up to date (since = latest seq) NOTHING is written for 15 s, so through the Cloudflare tunnel and the website proxy (which `await fetch(...)` for the upstream headers, route.ts:20) the browser gets its first byte at ~16 s.
- **Suggested fix:** write one SSE line as soon as the stream opens (e.g. `await stream.writeSSE({ event: "ping", data: "" })` or a `retry:` line before the wait loop), and keep the 15 s ping as the heartbeat.
- **How to verify the fix:** the curl above prints < 2 s; in a browser the pill reads "live" within ~2 s. API test: open /events/stream with since = latest seq and assert a first chunk arrives within 1 s.
- **Needs user input:** no

### ISS-002 [Low] No security headers on the control panel (it spends the demo wallet once unlocked)  (status: fixed in the working tree, verified locally (not deployed): web/next.config.ts headers(); local /control sends X-Frame-Options DENY, CSP frame-ancestors 'none', nosniff, Referrer-Policy, HSTS; test web/test/next-config.test.ts)   tags: security-passive
- **Where:** https://fabswarm-web.onrender.com/control (all pages; HTML response headers)
- **Found in session:** S-01   **Frequency:** 1/1 (static config)   **Affects:** every visitor
- **Steps to reproduce:** `curl -sI https://fabswarm-web.onrender.com/control`
- **Expected:** at least `X-Frame-Options: DENY` or CSP `frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, HSTS.   **Oracle:** standard web hardening (OWASP secure headers); docs/HOSTING.md treats the unlocked panel as able to spend HBAR
- **Actual:** only `cache-control: private, no-cache, no-store, max-age=0, must-revalidate`, `server: cloudflare`, `x-render-origin-server: Render`.
- **Impact / workaround:** the panel can be framed by another site (clickjacking an unlocked judge into posting/refunding); low on a testnet demo. No workaround needed for the demo.
- **Debug detail:** headers observed 2026-12-06 ~02:16 UTC; no cookies are set while locked; localStorage empty.
- **Evidence:** S-01 log (in this file's session notes)
- **Suspected cause:** web/next.config.ts has no `headers()` (hypothesis; not opened)
- **Suggested fix:** add `async headers()` in web/next.config.ts returning `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`.
- **How to verify the fix:** `curl -sI .../control | grep -i x-frame-options` prints DENY.
- **Needs user input:** no

### ISS-003 [Low] At 390 px the nav scrolls sideways and the current page ("Control") is off-screen, with no cue  (status: fixed in the working tree, verified locally (not deployed): web/components/NavLinks.tsx keeps the current link in view (on load, on row resize, after fonts); at 390 px the current link is visible on /control, /kit, /stack, / (evidence: rough/playwright/fix-control-390.png))   tags: ux|compat
- **Where:** header nav, 390 x 844
- **Found in session:** S-01   **Frequency:** 1/1 (layout, deterministic)   **Affects:** phone visitors
- **Steps to reproduce:** open /control at 390 px wide; look at the nav row under the logo.
- **Expected:** the current page's link is visible (or the row shows it can scroll).   **Oracle:** product consistency (the active link is underlined in orange at 1440) / user expectation
- **Actual:** the row shows Jobs, Boards, Money flow, Agent kit, Stack; "Control" is at x 374-444 in a nav with clientWidth 355, scrollWidth 440, `overflow-x: auto`; no fade or arrow.
- **Impact / workaround:** the visitor cannot see where they are; swipe the row to find it.
- **Debug detail:** viewport 390 (documentElement.clientWidth 375). The access-code card itself is fine (left 16, right 359).
- **Evidence:** evidence/S01-control-390.png, evidence/S01b-header-390.png
- **Suspected cause:** hypothesis: nav has fixed gaps and no wrap at this width
- **Suggested fix:** `scrollIntoView({ inline: "center" })` on the active link at load, or wrap the nav to two rows below ~420 px.
- **How to verify the fix:** at 390 px, the `aria-current` link's bounding box is within the viewport.
- **Needs user input:** no

### ISS-004 [Low] Budget shows "Balance: on chain 296" with no amount  (status: fixed in the working tree, verified locally (not deployed): control loader reads the client balance from the chain (chainBalancesFromEnv); Budget shows '34.24916 HBAR on chain 296'; tests in web/test/chain-mode.test.ts)   tags: ux|data
- **Where:** /control (unlocked), Budget card
- **Found in session:** S-03   **Frequency:** 1/1 (deterministic: chain mode)   **Affects:** whoever unlocks the panel
- **Steps to reproduce:** unlock /control; read the Budget card.
- **Expected:** the demo wallet's HBAR balance, before anyone posts a 1-5 HBAR job from it.   **Oracle:** product consistency: /flow already reads every party's balance straight from Hedera (web/lib/chainBalances.ts)
- **Actual:** "Balance  on chain 296".
- **Impact / workaround:** a judge cannot tell whether the wallet can pay; workaround: HashScan for 0xc724022a…413a.
- **Debug detail:** web/lib/control/loaders.ts:14 `clientBalance: number | null; // null in chain mode`, :39 sets it null whenever chain.
- **Evidence:** evidence/S03-unlocked-1440.png (Budget card)
- **Suspected cause (verified in source):** the control loader only reads the local ledger's balance and gives up in chain mode.
- **Suggested fix:** in chain mode use chainBalancesFromEnv (as /flow does) for the client address.
- **How to verify the fix:** unlocked panel shows "Balance N HBAR" equal to HashScan's balance for 0.0.11711127.
- **Needs user input:** no

### ISS-005 [Low] The three Board-spec dropdowns are too narrow: "strictest of li…", "strictest"  (status: fixed in the working tree, verified locally (not deployed): own grid for the board spec + 'Strictest listed' label + finish spans the row below 900 px; no select clipped at 1440 or 390 (measured))   tags: visual
- **Where:** /control (unlocked), Board spec: Layers, Min track/spacing, Min hole
- **Found in session:** S-03, S-07   **Frequency:** 1440: 3 selects (layers/minTrack 133 px, minDrill 106 px); 390: 4 selects at 135 px each (also Surface finish "bare copper (no finish)"); 768: none   **Affects:** everyone who unlocks, worst on phones
- **Steps to reproduce:** unlock /control at 1440 x 900; look at the Board spec row.
- **Expected:** the default option text readable ("strictest of listed manufacturers").   **Oracle:** the option's own label; the Order row's selects show their full text
- **Actual:** "strictest of li", "strictest of li", "strictest" (clipped by the select width).
- **Impact / workaround:** the default meaning is unreadable; open the dropdown to read it.
- **Evidence:** evidence/S03-unlocked-1440.png (Board spec row), evidence/S07-unlocked-390.png ("bare copper (", "strictest of lis")
- **Suspected cause:** hypothesis: the 4-column grid gives each select ~100 px while Max width takes the wide 4th column
- **Suggested fix:** a shorter option label ("strictest listed") or let the three selects span two columns each.
- **How to verify the fix:** at 1440 the selects' `scrollWidth <= clientWidth`.
- **Needs user input:** no

### ISS-006 [Med] The showcase job 11 (and 7, 9, 10) shows "No quotes yet" on the hosted site although it was quoted, paid and rated  (status: partly fixed: (b) the empty state follows the job's state (web/lib/quotes.ts noQuotesMessage, tested; /jobs/11 now says 'No quote verdicts on this API'); (a) scripts/src/replay-quote-logs.ts written and tested, dry run finds 6 signed verdicts for jobs 7, 9, 10 on this machine: SENDING NEEDS THE BOX WRITE TOKEN (user); job 11's verdicts are on the machine that ran it)   tags: data|content
- **Where:** https://fabswarm-web.onrender.com/jobs/11 (Quote check); same for /jobs/7, /jobs/9, /jobs/10
- **Found in session:** S-04   **Frequency:** 1/1 (data, deterministic)   **Affects:** every visitor, on exactly the jobs the front page and docs showcase
- **Steps to reproduce:** open /jobs/11; read section 1 "Quote check".
- **Expected:** mill quoted 0.69638 OK, sim 0.56 vs 0.4 REFUSED (AMOUNT), as the front page's step 6 and docs/HEDERA-RUNBOOK.md describe.   **Oracle:** claims (home page "Quotes are recomputed, then weighed by rating", the runbook) and product consistency (the same page's trust panel shows the lock Released and the job is Done)
- **Actual:** "No quotes yet. Once the job is finalized, the client agent asks every listed manufacturer for a quote … Every verdict it signs appears here." on a job that is Done.
- **Impact / workaround:** a judge following the showcase sees the central feature (quote verification) missing, and copy that contradicts the job's state. No workaround on the site.
- **Debug detail:** box API GET /events: job 11 has JobPosted 1, Payment 5, Committed 3, Revealed 3, Scored 3, Finalized 1, PrintStarted 1, PrintDone 1, but QuoteLog rows exist only for jobs 2 and 3 (`{"2":2,"3":2}`). /files/<job 11 draftHash> is 200 (files are there).
- **Evidence:** evidence/S04c-job11-quotes.png
- **Suspected cause (verified by data):** the client signs each verdict and POSTs it to the API it uses (`POST /logs/quote`). Jobs 9-10 ran against a local API (my 6 Dec runs) and job 11 against a laptop API, so their verdicts are in those databases, not on the box. The box is read-only except with the write token. Plus the empty-state copy ignores the job's state (web/app/jobs/[id]/page.tsx, "No quotes yet").
- **Suggested fix:** (a) replay the signed QuoteLog entries of jobs 7/9/10/11 into the box with the write token (each is signed; the API re-verifies the signature and accepts each once), from the local DBs (fabswarm-r6/data/ratings.sqlite has 9 and 10; Shreyansh's has 11); (b) for a job past Finalized with no verdicts, say "No signed quote verdicts were logged to this API for this job" instead of "Once the job is finalized…"; (c) run the hosted demo's agents/autopilot with DEMO_REMOTE_API + PCBX_API_TOKEN so new verdicts land on the box.
- **How to verify the fix:** /jobs/11 Quote check lists mill OK and sim REFUSED (AMOUNT); box `/events` has QuoteLog rows for job 11.
- **Needs user input:** the box write token (for the replay), and which laptop holds job 11's database.

### ISS-007 [Low] Clicking into a job in the control panel takes 3.6-5.7 s with no sign that anything is happening  (status: fixed in the working tree, verified locally (not deployed): 'opening…' marker inside job links (useLinkStatus) shows 57-73 ms after the click (3/3); app/control/loading.tsx for cross-route navigation)   tags: performance|ux
- **Where:** /control job chips ("Job 11 DONE" -> /control?job=11) and /jobs/<id> "Drive this job"
- **Found in session:** S-04   **Frequency:** 3/3 (4768 ms, 3635 ms, 5654 ms)   **Affects:** whoever drives a job from the panel
- **Steps to reproduce:** unlocked /control, wait for load, click "Job 11"; or /jobs/11 -> "Drive this job".
- **Expected:** navigation within ~1 s, or a visible pending state.   **Oracle:** user expectation; on first try (waiting 1.5 s) the click looked like it did nothing
- **Actual:** the URL changes 3.6-5.7 s later; until then the old page stays as it was.
- **Impact / workaround:** visitors click twice or think the link is dead; workaround: wait ~5 s.
- **Debug detail:** the RSC request for /control?job=11 itself answers in ~300 ms once sent; the delay is before it (the router also prefetches every chip, /control?job=4..11, on load).
- **Evidence:** S-04c timings above; evidence/S04b-control-job11.png
- **Suspected cause:** hypothesis: client navigation waits on a slow server render (chain + API reads) with no loading.tsx for /control
- **Suggested fix:** add web/app/control/loading.tsx (or a pending style via useLinkStatus) so the click shows feedback at once.
- **How to verify the fix:** click a chip; within 300 ms a loading state is visible.
- **Needs user input:** no

### ISS-008 [Med] With escrow on, the control panel locks the print payment but never releases it (and never rates)  (status: fixed in the working tree, verified LIVE on Hedera with job 12 (not deployed): "Release payment" + "Rate 5/5 / 2/5" on a printed job, the panel's autopilot releases and rates, and lib/control/ctx.ts now hands the escrow and ratings to the kit (it locked payments but could not release them). Release tx 0x3283b9cf…, rating txs 0x2c8d140e… / 0xecdd061a…; tests web/test/control-release-rate.test.ts, web/test/control-chain.test.ts. Leftover (Low): the rate buttons stay after rating; a second click is refused with ALREADY_RATED)   tags: functional
- **Where:** local /control (web/lib/control/service.ts opPay; web/lib/control/autopilot.ts), with PCBX_ESCROW_ADDRESS set (as make demo-external now passes it)
- **Found in session:** S-06 (live run, job 12)   **Frequency:** by construction (no release/rate action exists)   **Affects:** every print paid from the panel or its "Run autopilot" in escrow mode
- **Steps to reproduce:** run the stack with PCBX_ESCROW_ADDRESS; on /control post a job, Finalize, Get quotes, "Pay this quote"; wait for PrintDone; look for a release step.
- **Expected:** after PrintDone the client releases the lock (as the CLI autopilot does: scripts/src/autopilot.ts releaseAfterPrint) and rates mill + winner (rate_job).   **Oracle:** docs/ratings.md and the runbook's "Fourth run" (lock -> delivered -> release -> rate); the kit's release_print tool exists
- **Actual:** the panel's client ctx pays through EscrowPayments (a lock); the panel offers Finalize, Get quotes, Pay this quote only; its autopilot (lib/control/autopilot.ts) posts, finalizes, quotes and pays, with no release and no rating.
- **Impact / workaround:** the mill is paid only when someone releases (the client, or anyone after the 10-min review window); no rating is written, so the next client's choice cannot use this job. Workaround: release + rate with the kit (release_print, rate_job) or the script used in S-06.
- **Debug detail:** grep of web/lib/control for release/rateJob/runCycle: none; ctx.ts builds ports with chainPortsFromEnv (escrow-wrapped).
- **Suspected cause (verified in source):** the panel was built before PrintEscrow/Ratings existed.
- **Suggested fix:** after PrintDone show "Release payment" (agent-kit releasePrint) and "Rate" (rateJob) on the job panel, and make the panel's autopilot call both, like scripts/src/autopilot.ts runCycle.
- **How to verify the fix:** panel run with escrow: PrintDone -> Release -> lock Released (mirror node), mill +amount; Rate -> scoreOf(mill).count + 1.
- **Needs user input:** no (web/ is Shreyansh's area)

### ISS-009 [Low] An x402-paid print shows "ACCEPTED / not paid yet" (job 7)  (status: fixed in the working tree, verified on the local site against the same data (not deployed): web/lib/quotes.ts applyX402, used by web/lib/loaders.ts; /jobs/7 now "paid with x402, settled before the print", stamp "PAID via x402" linked to https://hashscan.io/testnet/transaction/0.0.9185802%401796501317.877334868 (opens SUCCESS, 0.69638 HBAR to 0.0.11711136); jobs 9 and 12 unchanged (escrow); 2 tests in web/test/quotes.test.ts)   tags: data|content
- **Where:** https://fabswarm-web.onrender.com/jobs/7, Quote check (web/lib/quotes.ts findPayment / applyEscrow)
- **Found in session:** S-08   **Frequency:** 1/1 (deterministic for x402 prints)   **Affects:** every print paid with x402 (job 7 is the documented x402 run)
- **Steps to reproduce:** open /jobs/7; read the headline and the mill's card.
- **Expected:** paid (x402), linked to the settlement.   **Oracle:** docs/HEDERA-RUNBOOK.md "Third run": "x402 print payment client 0.0.11711127 -> mill 0.0.11711136, 0.69638 HBAR" https://hashscan.io/testnet/transaction/1796501326.933494104; the board's PrintStarted carries the x402 payment id
- **Actual:** "mill.fabswarm.eth matched its rate card and has not been paid yet"; stamp "ACCEPTED / not paid yet".
- **Impact / workaround:** the x402 story (a Hedera track claim) looks unpaid on the page that should prove it. No workaround on the site.
- **Debug detail:** findPayment matches only a "402-payment" Payment event to the manufacturer (a native transfer whose calldata is the quote memo); applyEscrow matches only PrintEscrow locks. An x402 settlement is a plain Hedera CryptoTransfer by the facilitator, so the indexer derives no Payment event for it.
- **Suspected cause:** hypothesis (code read, not traced): no third payment kind in lib/quotes.ts.
- **Suggested fix:** when there is no payment and no lock, but the board has a PrintStarted from this manufacturer whose ref is a Hedera transaction id (0.0.N@secs.nanos), show "PAID via x402" with a link to that settlement (HashScan accepts the consensus timestamp; the mirror node maps the id to it). Optionally confirm the amount on the mirror node, as the trust panel does for locks.
- **How to verify the fix:** /jobs/7 shows PAID (x402) with a working HashScan link; jobs 9/10/12 unchanged (escrow).
- **Needs user input:** no (web/ is Shreyansh's area)

## Sessions
### Session S-01: Explore /control as a signed-out visitor across 4 viewports with the console/network log, to discover broken structure   (02:15 UTC, 15 min, locked)
Past: loaded /control (200 in 2.8 s), title, headings, aria snapshot, links, controls, 1440/1024/768/390, headers, cookies, storage; watched the status pill 45 s; timed the event stream 4x and read its source.
Results: ISS-001 (16 s "connecting"), ISS-002 (no security headers), ISS-003 (current nav link off-screen at 390). Passed list below.
Obstacles: none. Expected noise: 3 `net::ERR_ABORTED` Next.js `?_rsc=` prefetches cancelled by the viewport changes.
Outlook: the unlocked panel (S-03) needs the access code from the user.
Feelings: the page is clear about what it does and that it spends real (testnet) money; the orange "connecting" right next to "Post a job" makes the whole site feel half-down for the first 16 s.

### Session S-02: Explore the access-code form with empty, over-long, wrong and double-submitted input, to discover validation gaps and leaks   (02:22 UTC, 10 min, locked)
Past: empty submit, 300 chars, keyboard tab order + focus, 1 wrong code via Enter, 1 wrong code via double click (2 wrong attempts in total), reload.
Results: no issues. Everything below "S-02" in Passed.
Obstacles: did not try the rate limit on purpose (8 wrong codes per 10 min per address): not a passive check.
Outlook: S-03 unlocked panel; whether a correct code survives a reload / new tab (session cookie flags).
Feelings: solid; the error is clear and announced.

### Session S-03: Explore the unlocked panel's post form with presets and invalid bounty/window input, to discover validation that lets money out   (02:30 UTC, 25 min, unlocked)
Past: unlocked with the code the user gave (never written anywhere; S-03 trace has no DOM snapshots); surveyed Services, presets, order form, board spec, Budget; ran 10 invalid inputs through "Post job".
Results: ISS-004 (no balance shown), ISS-005 (clipped spec selects). Validation passed everywhere (below); no job posted (API stayed at 11 jobs).
Obstacles: preset radios are visually hidden behind their cards (clicking the label works, as a user does).
Outlook: the live post (S-06) once the agents run.
Feelings: the panel is careful: every bad value gets a field-level message and no transaction.

### Session S-04/S-05: Explore the unlocked panel's claims, links and session, to discover dead ends and leaks   (02:45 UTC, 25 min, unlocked)
Past: every link in main, job chips, /control?job=N directly and by click, /jobs/11 "Drive this job", the session cookie, page HTML for key-like strings.
Results: ISS-006 (showcase jobs have no quote verdicts on the box), ISS-007 (3.6-5.7 s silent navigation). Passed below.
Obstacles: the first link test waited 1.5 s and looked broken; re-measured with waitForURL (3/3 navigate).
Outlook: S-06 live run.
Feelings: the panel itself is honest (off-site agents shown with their last activity), but the hosted job pages lose the most persuasive part (the refused cheater) for every recent job.

### Session S-07: Explore the unlocked panel at 390 and 768, to discover layout and labelling problems on small screens   (02:45 UTC, 5 min, unlocked)
Past: overflow, clipped selects and unlabeled controls measured at 390/768/1440; screenshots read.
Results: ISS-005 extended (worst at 390). Otherwise passed (below).
Obstacles: none.   Outlook: S-06 live run.   Feelings: the long form reads fine on a phone.

### Session S-06: Run the real workflow through the control panel (full stack on this laptop, Hedera testnet, escrow + ratings), to discover what breaks end to end   (03:42-03:59 UTC, 1 job)
Past: started the whole stack (make demo-external) on this laptop with all fixes; in the test Chrome, on http://localhost:3000/control: Post job (sensor LED, 1 HBAR, 2-min windows) -> 3 commits, 3 reveals, 3 passing scores -> Finalize -> Get quotes -> Pay this quote -> PrintDone -> Release payment -> Rate 5/5.
Results: job 12 completed on chain:
  posted (Last actions) 03:42:27; finalized 0x75c6b3836a3fd12f50d8dcb237a35f028bf0d66eeeefe924292f25324eafa27a (winner d2 0x49a5cff9…, 201 mm2);
  quotes: sim 0.56 vs its card 0.4 -> REFUSED (AMOUNT); mill 0.69638 verified;
  LOCK (Pay this quote) https://hashscan.io/testnet/transaction/0x605990c967f3c69d61547a90a65b8693a04d8b5b7d50b02794306cc30e1ff4d1
  DELIVERED (mill's PrintDone) https://hashscan.io/testnet/transaction/0xf84527bcfe3ce84d8b29d5180f06206706950b1c4711824c5326fadbf4467ac7
  RELEASED (panel, caller = client) https://hashscan.io/testnet/transaction/0x3283b9cf9d8a2c8cd3a86ef511c7b91518971322986fe3abbe609cf15c7cfd91
  RATED mill 5/5 https://hashscan.io/testnet/transaction/0x2c8d140eebec2430d7620436b3fb981245110876497c92a788b919b7a6098e6a, winner 5/5 https://hashscan.io/testnet/transaction/0xecdd061af690326691fef7aa7d97b310db3e1d6ba88fb392e2f003d333533331
  Found ISS-008 (no release/rate in the panel) and fixed it during the session.
Obstacles: the control service is a per-process singleton on globalThis, so code changes need a restart of the website (HMR keeps the old service); Next 16 allows one dev server per folder. My first release check read the chain before the release landed.
Outlook: deploy (Render) + roll the box; replay quote logs (ISS-006a).
Feelings: with the fixes, one person can drive the whole market from one page; before them, an escrowed print stayed locked.

### Session S-08: Re-test the HOSTED site after the deploy (commit 1315190), to confirm which fixes are live   (04:25 UTC)
Live on Render: ISS-002 headers (all five), ISS-003 phone nav, ISS-006b empty-state copy on jobs 7/9/10/11/12, trust panel on every job page, "Drive this job" -> panel in 1.9 s. Traces removed from the repo.
NOT live: ISS-001 (box stream first byte still 15.4-15.6 s; the box API was not rebuilt: same tunnel URL), the cold-page fix (same reason), ISS-006a (verdicts not replayed: needs the write token).
10:05 IST, after the box image was rebuilt (fabswarm-api:local created 09:57 IST) and the api container recreated: ISS-001 LIVE (box stream first byte 0.21-0.40 s, via the website 1.03 s; was 15.2-15.8 s; pill 'live' 3.3-5.0 s after navigation on /, /jobs/12, /control, was 16-30 s); cold-page fix LIVE (fresh container: /jobs/12 0.86 s, /jobs/11 and /jobs/7 0.39 s). 10:11 IST: ISS-006a replay DONE (8 signed verdicts, events E-146..E-153): /jobs/9, /jobs/10, /jobs/12 show sim REFUSED and mill PAID through the escrow; /jobs/7 shows its verdicts but see ISS-009; /jobs/11 still empty (its verdicts are on the machine that ran it: run the same replay there with --jobs 11).
SECURITY: the session cookie leaked in the pushed S-03b trace (commit f01b301) STILL unlocks the hosted /control after "rotate the code": the cookie is an HMAC over the code (web/lib/control/guard.ts:45-48), so the running deploy still has the OLD code (not saved, or its deploy not finished). The cookie expires ~10:33 UTC either way. DECISION (Yash, 6 Dec): keep the current code and accept the leaked cookie until it expires (testnet demo wallet, capped by the kit's 5 HBAR/job and 10 HBAR/day budget). Watcher stopped.

## Passed
- S-07: unlocked panel at 390 and 768: no horizontal scroll, nothing overflowing main, every input/select/button has a label or text (0 unlabeled).
- S-03: unlock works; the session is a cookie `fabswarm_control`: HttpOnly, Secure, SameSite=Lax, path /control, expires ~2.5 h later; not readable from JS; nothing in localStorage/sessionStorage; no 0x+64-hex string (key-like) anywhere in the page HTML.
- S-03: the unlocked session survives navigation and reload.
- S-03: Services strip is honest: API up (307 ms); verifier, mill, sim "off-site" with their last on-chain activity ("last scored on job 11, 5 h ago"); designers by their last scores.
- S-03: choosing each preset card checks its radio (sensor-led, dual-led, rc-filter); max width/height stay 60 x 40 for all three.
- S-03: bounty "" blocked by the browser (required); "abc", "0", "-1", "1.123456789" -> "Enter an amount above 0, with at most 8 decimals."; "0.05" -> "On the public site a job's bounty is at least 0.1 HBAR. BOUNTY_TOO_SMALL"; "6" -> "Over the kit's bounty limit of 5 HBAR."; window "0", "1.5", "1000" -> "Enter a whole number of minutes, from 1 to 60.". Each error sits on its field with aria-invalid + aria-describedby. In all 10 cases no job was posted (API /jobs stayed at 11) and Last actions stayed empty.
- S-04 claim: "Quotes, paying and printing are not offered here": the only action button is "Post job" (Copy buttons and job chips aside).
- S-04: "How the pieces fit" -> /stack 200; job chips /control?job=4..11 all 200; /control?job=11 shows a "Job 11" section; /jobs/11 "Drive this job" -> /control?job=11.
- S-01: /control answers 200 (2.8 s cold, TTFB 0.07-1.6 s), title "Control | FabSwarm", one h1 "Drive the market", h2 "Enter the access code"; skip link present.
- S-01: no horizontal page scroll at 1440/1024/768/390; the access-code card keeps 16 px margins at 390 (screenshots read).
- S-01: no console errors or page errors; no HTTP >= 400.
- S-01: locked state sets no cookie and stores nothing in localStorage/sessionStorage; the code field is type=password, autocomplete=off, required, maxLength 200.
- S-01 claim: "a job posted while they are off waits until its deadline and can then be refunded" matches the chain (jobs 4, 6, 8 posted with no agents were refunded).
- S-02: empty submit is blocked by the browser ("Please fill out this field."), no request sent.
- S-02: input capped at 200 characters (300 typed -> 200).
- S-02: keyboard: code field -> Unlock -> footer links -> skip link -> nav; every stop has a visible outline.
- S-02: wrong code -> one POST (Next server action) -> 200 `{"ok":false,"code":"BAD_CODE","message":"That is not the access code."}`; message shown in a `role="alert"` box, field cleared, focus back in the field; nothing about the real code is revealed; no cookie set.
- S-02: double click sends one request (button disabled with "Checking…" while pending, components/control/UnlockForm.tsx).
- S-02: reload clears the error; nothing kept in storage.
- S-02 note (not an issue): the raw code `BAD_CODE` shows under the message by design (ResultView shows every action error's code, components/control/ActionForm.tsx:70-76).

## Skipped / inconclusive

## Questions for the user
- S-06 needs the agents running against the box with the write token (PCBX_API_TOKEN, not on this machine). Command given at 08:05 IST; a watcher starts S-06 when ports 8788/8791 are up.
- ISS-006 replay: which machine holds job 11's API database, and may the signed quote logs of jobs 7/9/10/11 be replayed into the box (needs the write token)?
