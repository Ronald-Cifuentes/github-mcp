import { handleAuthorizeGet, handleAuthorizePost } from "@/lib/oauth/handlers";

export const dynamic = "force-dynamic";
export const GET = handleAuthorizeGet;
export const POST = handleAuthorizePost;
