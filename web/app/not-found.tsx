import Link from "next/link";
import { Empty } from "../components/Empty.tsx";

export default function NotFound() {
  return (
    <div className="page wrap">
      <Empty level={1} title="Nothing here">
        <p>There is no job or name at this address.</p>
        <p>
          <Link className="btn btn-primary" href="/">
            Back to the job board
          </Link>
        </p>
      </Empty>
    </div>
  );
}
