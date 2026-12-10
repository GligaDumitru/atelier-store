import { connection } from "next/server";
import { Suspense } from "react";

async function Boom(): Promise<never> {
  await connection();
  throw new Error("verify: server render throw");
}

export default function Page() {
  return (
    <Suspense fallback={<p>Loading</p>}>
      <Boom />
    </Suspense>
  );
}
