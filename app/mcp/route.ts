import { handleMcp } from "@/lib/mcp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Claude waits up to 240 s for a tool call (https://claude.com/docs/connectors/building); Vercel Hobby allows 300 s.
export const maxDuration = 240;

export { handleMcp as GET, handleMcp as POST, handleMcp as DELETE };
