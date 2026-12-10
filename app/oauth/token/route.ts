import { corsPreflight, handleToken } from "@/lib/oauth/handlers";

export const dynamic = "force-dynamic";
export const POST = handleToken;
export const OPTIONS = corsPreflight;
