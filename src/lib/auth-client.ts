import { inferAdditionalFields } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import type { auth } from "@/lib/auth";

export const authClient = createAuthClient({
  baseURL: process.env.NEXT_PUBLIC_APP_URL,
  // Types only: teaches the client about `user.role` without importing the
  // server instance into the browser bundle.
  plugins: [inferAdditionalFields<typeof auth>()],
});
