// Temporary self-test for the econ server: makes a throwaway user, runs every action, deletes the user.
import { db, handle } from "./core.ts";
const TOKEN = "aee3276c2af8e2ddfc2decaba02db56d";
Deno.serve(async (req) => {
  if (req.headers.get("x-selftest") !== TOKEN) return new Response("no", { status: 403 });
  const log: unknown[] = [];
  const email = "selftest-" + crypto.randomUUID().slice(0, 8) + "@example.invalid";
  const { data: cu, error: ce } = await db.auth.admin.createUser({ email, email_confirm: true });
  if (ce) return new Response(JSON.stringify({ err: ce.message }), { status: 500 });
  const uid = cu.user.id;
  // deno-lint-ignore no-explicit-any
  const call = async (label: string, body: any) => {
    const r = await handle(uid, body); const j = await r.json();
    const s = j.state;
    log.push({ label, status: r.status, error: j.error, bal: s?.balance, packs: s?.packs, coach: s?.coach, ncards: s?.cards?.length,
      got: j.cards?.map((c: any) => c.id + ":" + c.card + ":" + c.stars), coins: j.coins, offer: s?.offer });
    return j;
  };
  try {
    await call("state", { action: "state" });
    await call("open starter", { action: "open", pack: "bronze_starter" });
    await call("open starter again", { action: "open", pack: "bronze_starter" });
    await call("buy bronze_pack", { action: "buy", pack: "bronze_pack" });
    await call("buy mythic (too dear)", { action: "buy", pack: "p31_mythic" });
    await call("buy dev pack (not for sale)", { action: "buy", pack: "dev_boost" });
    await call("open bronze_pack", { action: "open", pack: "bronze_pack" });
    await call("pickup 9", { action: "claim_pickup", id: 9 });
    await call("pickup 9 again", { action: "claim_pickup", id: 9 });
    await call("ach w1_1", { action: "claim_ach", id: "w1_1" });
    await call("ach w1_15 (pack)", { action: "claim_ach", id: "w1_15" });
    await call("buy p31_bronze", { action: "buy", pack: "p31_bronze" });
    const o = await call("offer", { action: "offer", pack: "p31_bronze" });
    const ids = o.state.offer.p31_bronze;
    await call("offer again (same)", { action: "offer", pack: "p31_bronze" });
    await call("take wrong", { action: "take", pack: "p31_bronze", ids: ["abyss"] });
    await call("take ok", { action: "take", pack: "p31_bronze", ids: [ids[0]] });
    await call("take again", { action: "take", pack: "p31_bronze", ids: [ids[0]] });
    const st = await call("state2", { action: "state" });
    const by: Record<string, string[]> = {};
    for (const c of st.state.cards) if (c.stars === 1 && !c.boosted) (by[c.card] = by[c.card] || []).push(c.id);
    const only = Object.values(by).find((a) => a.length === 1);
    if (only) await call("sell only copy", { action: "sell", ids: only });
    const dup = Object.values(by).find((a) => a.length > 1);
    if (dup) await call("sell a duplicate", { action: "sell", ids: [dup[0]] });
    await call("sell someone else's", { action: "sell", ids: ["HD-0000-0000"] });
    await call("use coach none", { action: "use_coach", key: "energy" });
    await call("pickup 0 (energy)", { action: "claim_pickup", id: 0 });
    await call("use coach energy", { action: "use_coach", key: "energy" });
    await call("open util_camp without", { action: "open", pack: "util_camp" });
    await call("god as player", { action: "state", prof: "god" });
    await call("reset", { action: "reset" });
  } catch (e) { log.push({ crash: String(e) }); }
  await db.from("econ_mints").delete().eq("owner", uid);
  await db.auth.admin.deleteUser(uid);
  return new Response(JSON.stringify(log), { headers: { "Content-Type": "application/json" } });
});
