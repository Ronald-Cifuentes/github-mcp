import { corsPreflight, handleRegister } from "@/lib/oauth/handlers";

export const dynamic = "force-dynamic";
export const POST = handleRegister;
export const OPTIONS = corsPreflight;
