import nodemailer from 'nodemailer';

export type Mail = { readonly to: string; readonly subject: string; readonly text: string };
export type Mailer = { readonly send: (m: Mail) => Promise<void> };

export const createMailer = (opts: { host: string; port: number; from: string }): Mailer => {
  const transport = nodemailer.createTransport({ host: opts.host, port: opts.port, secure: false, tls: { rejectUnauthorized: false }, ignoreTLS: true });
  return { send: async (m) => void (await transport.sendMail({ from: opts.from, to: m.to, subject: m.subject, text: m.text })) };
};
