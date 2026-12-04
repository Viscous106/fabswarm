"use client";

import { Empty } from "../components/Empty.tsx";

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="page wrap">
      <Empty level={1} title="This page could not be built">
        <p>The API answered with something this site did not expect. Reload to try again; if it persists, check the API&apos;s log.</p>
        <p>
          <button type="button" className="btn btn-primary" onClick={reset}>
            Try again
          </button>
        </p>
      </Empty>
    </div>
  );
}
