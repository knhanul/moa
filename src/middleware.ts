import { NextResponse, type NextRequest } from "next/server";

const SESSION_COOKIE = "moa_session";

async function verifySession(token: string | undefined): Promise<boolean> {
  if (!token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [userId, expStr, sig] = parts;
  const payload = `${userId}.${expStr}`;
  const secret = process.env.SESSION_SECRET;
  if (!secret) return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  const expected = Array.from(new Uint8Array(signature)).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (expected.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  if (diff !== 0) return false;
  return Date.now() < parseInt(expStr, 10);
}

export async function middleware(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const valid = await verifySession(token);
  const path = request.nextUrl.pathname;
  const guarded = path === "/" || path.startsWith("/memos") || path.startsWith("/settings") || path.startsWith("/organize") || path.startsWith("/share");
  if (!valid && guarded) {
    return NextResponse.redirect(new URL("/login", request.url));
  }
  if (valid && path === "/login") {
    return NextResponse.redirect(new URL("/", request.url));
  }
  return NextResponse.next();
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|api|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"] };
