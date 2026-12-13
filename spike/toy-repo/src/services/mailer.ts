const MAIL_URL = process.env.MAIL_URL ?? "https://mail.example/send";

export async function sendEmail(to: string, subject: string, body: string): Promise<void> {
  await fetch(MAIL_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ to, subject, body }),
  });
}
