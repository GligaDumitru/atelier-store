"use client";

import { useEffect, useState } from "react";

export function ClientThrows() {
  const [broken, setBroken] = useState(false);
  if (broken) throw new Error("verify: client render throw");
  return (
    <div className="container flex gap-3 py-16">
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => {
          throw new Error("verify: client click handler throw");
        }}
      >
        Throw in browser
      </button>
      <button
        type="button"
        className="btn btn-secondary"
        onClick={() => setBroken(true)}
      >
        Throw while rendering
      </button>
    </div>
  );
}

export function AlwaysThrows(): never {
  throw new Error("verify: client component throws on both sides");
}

export function GlobalErrorTrigger() {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- temporary verify throw
    if (window.location.search.includes("verify-global-error")) setArmed(true);
  }, []);
  if (armed) throw new Error("verify: root layout browser throw");
  return null;
}
