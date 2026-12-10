import { connection } from "next/server";
import { Suspense } from "react";
import { AlwaysThrows } from "@/components/verify/client-throws";

async function Dynamic() {
  await connection();
  return <AlwaysThrows />;
}

export default function Page() {
  return (
    <Suspense fallback={<p>Loading</p>}>
      <Dynamic />
    </Suspense>
  );
}
