import { handleAccountsPost } from "@/lib/oauth/handlers";
import { errorPage } from "@/lib/oauth/html";

export const dynamic = "force-dynamic";
export const POST = handleAccountsPost;
export const GET = () =>
  errorPage("Abre este paso desde Claude", "Esta página solo funciona dentro de una conexión iniciada desde Claude.", 405);
