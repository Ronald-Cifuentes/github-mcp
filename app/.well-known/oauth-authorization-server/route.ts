import { authorizationServerMetadata, corsPreflight } from "@/lib/oauth/handlers";

export const dynamic = "force-dynamic";
export const GET = (req: Request) => authorizationServerMetadata(req);
export const OPTIONS = corsPreflight;
