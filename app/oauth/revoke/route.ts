import { corsPreflight, handleRevoke } from "@/lib/oauth/handlers";

export const dynamic = "force-dynamic";
export const POST = handleRevoke;
export const OPTIONS = corsPreflight;
