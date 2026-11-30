import { waitFor } from './wait';

export type CapturedMail = { readonly id: string; readonly to: readonly string[]; readonly subject: string; readonly text: string };

/**
 * Mail sent to one address, from Mailpit. Tests use a unique recipient each, so the shared mailbox is
 * never wiped and parallel tests cannot see each other's messages.
 */
export const mailTo = async (apiUrl: string, address: string): Promise<readonly CapturedMail[]> => {
  const list = (await (await fetch(`${apiUrl}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`)).json()) as { messages?: { ID: string; Subject: string; To: { Address: string }[] }[] };
  const out: CapturedMail[] = [];
  for (const m of list.messages ?? []) {
    const body = (await (await fetch(`${apiUrl}/api/v1/message/${m.ID}`)).json()) as { Text?: string };
    out.push({ id: m.ID, to: m.To.map((t) => t.Address), subject: m.Subject, text: body.Text ?? '' });
  }
  return out;
};

export const waitForMail = (apiUrl: string, address: string, count = 1, timeoutMs = 10_000): Promise<readonly CapturedMail[]> =>
  waitFor(async () => {
    const mails = await mailTo(apiUrl, address);
    return mails.length >= count ? mails : undefined;
  }, { timeoutMs, intervalMs: 50, what: `${count} mail(s) to ${address}` });
