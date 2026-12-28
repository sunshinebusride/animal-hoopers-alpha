// Animal Hoopers alpha: the 'econ' game server entry point (auth + CORS); logic lives in core.ts.
import { CORS, db, handle, json } from "./core.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: u, error: ue } = await db.auth.getUser(jwt);
  if (ue || !u?.user) return json({ error: "Please sign in again." }, 401);
  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* empty */ }
  return handle(u.user.id, body);
});
