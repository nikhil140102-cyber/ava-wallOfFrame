// /.well-known/security.txt — tells security researchers how to report a problem (RFC 9116).
// Set SECURITY_CONTACT in Vercel to the address that should receive reports.
export const dynamic = "force-static";

export function GET() {
  const contact = process.env.SECURITY_CONTACT || "mailto:security@avadhesh.co";
  const expires = new Date(Date.now() + 365 * 86_400_000).toISOString();
  const body = [
    `Contact: ${contact}`,
    `Expires: ${expires}`,
    "Preferred-Languages: en, hi",
    "Policy: Please report privately and give us time to fix before sharing.",
    "",
  ].join("\n");
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
