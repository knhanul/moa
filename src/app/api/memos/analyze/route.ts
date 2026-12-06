import { NextRequest, NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { analyzeMemo } from "@/lib/analyze";

export async function POST(request: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await request.json();
  if (!id) return NextResponse.json({ error: "id required" }, { status: 400 });
  const result = await analyzeMemo(user.id, id, true);
  if (!result.ok && result.error === "not_found") return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(result);
}
