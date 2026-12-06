// Shown at once while the control panel renders on the server (it reads the API, the registry and the chain: 3-6 s on the hosted
// site), so a click on a job or "Drive this job" visibly does something instead of seeming dead (6 Dec test, ISS-007).
export default function Loading() {
  return (
    <div className="page wrap" aria-busy="true">
      <header className="page__head">
        <p className="eyebrow">Control panel</p>
        <h1 className="title">Drive the market</h1>
      </header>
      <p className="panel-help" role="status">
        Loading the panel: reading the job board, the agents&apos; last activity and the budget…
      </p>
    </div>
  );
}
