// PWA share target endpoint
export async function POST() {
  return new Response(JSON.stringify({ ok: true, message: "share received" }));
}
