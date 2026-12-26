import { NextResponse } from "next/server";
import { getAuthenticatedPrincipal } from "@/auth";
import { StudioEntityError, getWorkspaceInstructions } from "@/lib/projectsWorkspaces";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ workspaceId: string }> }) {
  const principal = await getAuthenticatedPrincipal(request);
  if (!principal) {
    const isOrg = new URL(request.url).pathname.startsWith("/api/o/");
    return NextResponse.json({ error: isOrg ? "Not found" : "Unauthorized" }, { status: isOrg ? 404 : 401 });
  }
  const { workspaceId } = await context.params;
  try {
    return NextResponse.json(await getWorkspaceInstructions(workspaceId, principal));
  } catch (error) {
    if (error instanceof StudioEntityError) return NextResponse.json({ error: error.message }, { status: error.statusCode });
    return NextResponse.json({ error: error instanceof Error ? error.message : "Unexpected error" }, { status: 500 });
  }
}
