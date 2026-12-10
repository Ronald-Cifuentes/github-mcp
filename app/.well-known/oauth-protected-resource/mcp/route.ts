import { corsPreflight, protectedResourceMetadata } from "@/lib/oauth/handlers";

export const dynamic = "force-dynamic";
export const GET = (req: Request) => protectedResourceMetadata(req);
export const OPTIONS = corsPreflight;
