// Asks before signing out when this user still has unsent work on the
// device. Signing out does NOT discard it: queued entries stay in this
// device's storage, tagged with who queued them, and send the next time the
// same person signs in here (blocked ones only once GrowLink restores
// access). The message says exactly that, so nobody signs out thinking their
// work was sent — or that it was thrown away.
import { getUnsentSummary } from "../services/offlineQueue";

export function unsentWorkMessage(summary: { pending: number; failed: number; blocked: number }): string | null {
  const total = summary.pending + summary.failed + summary.blocked;
  if (total === 0) return null;
  const entries = (n: number) => `${n} entr${n === 1 ? "y" : "ies"}`;
  const parts = [`You have ${entries(total)} on this device that ${total === 1 ? "hasn't" : "haven't"} been sent.`];
  if (summary.blocked > 0) {
    parts.push(
      `${entries(summary.blocked)} ${summary.blocked === 1 ? "is" : "are"} waiting because Food Safety isn't enabled for your organization.`
    );
  }
  parts.push(
    "Signing out won't delete them. They stay on this device and send the next time you sign in here" +
      (summary.blocked > 0 ? " (blocked entries only after GrowLink restores access)" : "") +
      ". They won't appear on any other device."
  );
  parts.push("Sign out anyway?");
  return parts.join("\n\n");
}

/** Resolves true when it's fine to sign out (nothing unsent, or the user confirmed). */
export async function confirmSignOut(): Promise<boolean> {
  const summary = await getUnsentSummary().catch(() => null);
  const message = summary ? unsentWorkMessage(summary) : null;
  if (!message) return true;
  return window.confirm(message);
}
