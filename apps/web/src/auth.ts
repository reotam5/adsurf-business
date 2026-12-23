import { logoutConnectInstances } from "./connect-session-lifecycle";
import { createAuthClient } from "better-auth/react";
import { emailOTPClient } from "better-auth/client/plugins";
export const authClient = createAuthClient({
  baseURL: import.meta.env.VITE_API_URL || window.location.origin,
  fetchOptions: { headers: { "x-adsurf-signup-timezone": Intl.DateTimeFormat().resolvedOptions().timeZone } },
  plugins: [emailOTPClient()],
});

export async function signOutWithConnect() {
  await logoutConnectInstances();
  return authClient.signOut();
}
