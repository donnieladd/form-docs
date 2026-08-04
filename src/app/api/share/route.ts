import { NextRequest, NextResponse } from "next/server";
import { cookies } from "next/headers";
import { SESSION_COOKIE, verifySession } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Per-user rate limit (per warm instance) with LRU-like eviction.
const shareHits = new Map<string, { n: number; t: number }>();
const MAX_SHARE_ENTRIES = 1000;

function shareLimited(user: string): boolean {
  const now = Date.now();
  const rec = shareHits.get(user);
  if (!rec || now - rec.t > 60_000) {
    if (shareHits.size >= MAX_SHARE_ENTRIES) {
      const firstKey = shareHits.keys().next().value;
      if (firstKey) shareHits.delete(firstKey);
    }
    shareHits.set(user, { n: 1, t: now });
    return false;
  }
  rec.n++;
  return rec.n > 6; // 6 shares per minute per user
}

type Msg = { role: "user" | "assistant"; content: string };

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export async function POST(req: NextRequest) {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const who = await verifySession(token);
  if (!who) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  if (shareLimited(who)) {
    return NextResponse.json({ error: "Too many shares. Wait a minute." }, { status: 429 });
  }

  let body: { messages?: Msg[]; title?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad request" }, { status: 400 });
  }

  const messages = (body.messages || []).filter(
    (m) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string"
  );
  if (messages.length === 0) return NextResponse.json({ error: "Nothing to share yet." }, { status: 400 });

  const apiKey = process.env.RESEND_API_KEY;
  const to = process.env.SHARE_TO_EMAIL;
  const from = process.env.SHARE_FROM_EMAIL;
  if (!apiKey || !to || !from) {
    return NextResponse.json(
      { error: "Sharing isn't configured. Add RESEND_API_KEY, SHARE_TO_EMAIL, and SHARE_FROM_EMAIL." },
      { status: 501 }
    );
  }

  const title = (body.title || messages.find((m) => m.role === "user")?.content || "form. ai thread").slice(0, 120);

  const rows = messages
    .map((m) => {
      const label = m.role === "user" ? who : "form. ai";
      const color = m.role === "user" ? "#3D6BFF" : "#E8A33D";
      return `<div style="margin:0 0 18px">
        <div style="font-family:'IBM Plex Mono',monospace;font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:${color};margin-bottom:6px">${esc(label)}</div>
        <div style="font-size:15px;line-height:1.7;color:#F4F5F7;white-space:pre-wrap">${esc(m.content)}</div>
      </div>`;
    })
    .join("");

  const html = `<div style="background:#0A0D12;padding:32px 28px;font-family:-apple-system,Segoe UI,sans-serif">
    <div style="max-width:640px;margin:0 auto">
      <div style="font-family:'Satoshi',sans-serif;font-weight:700;font-size:22px;color:#F4F5F7;letter-spacing:-.02em;margin-bottom:4px">form<span style="color:#3D6BFF">.</span> <span style="font-size:12px;color:#6F7682;letter-spacing:.2em;text-transform:uppercase">idea share</span></div>
      <div style="font-family:'IBM Plex Mono',monospace;font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#6F7682;margin-bottom:22px">shared by ${esc(who)} · ${esc(title)}</div>
      <div style="border-top:1px solid rgba(244,245,247,.12);padding-top:22px">${rows}</div>
      <div style="margin-top:26px;padding-top:16px;border-top:1px solid rgba(244,245,247,.12);font-family:'IBM Plex Mono',monospace;font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:#6F7682">vision needs structure. the future needs form.</div>
    </div>
  </div>`;

  const text =
    `form. ai — idea share\nShared by ${who} · ${title}\n\n` +
    messages.map((m) => `${m.role === "user" ? who : "form. ai"}:\n${m.content}`).join("\n\n");

  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        from,
        to: to.split(",").map((s) => s.trim()).filter(Boolean),
        subject: `form. idea from ${who} — ${title}`,
        html,
        text,
      }),
    });
    if (!r.ok) {
      const data = await r.json().catch(() => ({}));
      const msg = (data as { message?: string })?.message || `Email provider error (${r.status}).`;
      return NextResponse.json({ error: msg }, { status: 502 });
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Could not reach the email provider." }, { status: 502 });
  }
}
