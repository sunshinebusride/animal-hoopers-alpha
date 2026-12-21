// Animal Hoopers alpha: the game server for coins, packs, coach cards and card mints.
// Every change runs through Postgres functions (econ_tx / econ_mint / econ_reset) as one transaction.
import { createClient } from "npm:@supabase/supabase-js@2";

const URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
export const db = createClient(URL, SERVICE, { auth: { persistSession: false } });

export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
export const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// deno-lint-ignore no-explicit-any
type Any = any;
let CAT: Any = null, CAT_AT = 0;
async function catalog() {
  if (CAT && Date.now() - CAT_AT < 60_000) return CAT;
  const { data, error } = await db.from("econ_catalog").select("data").eq("id", 1).single();
  if (error) throw new Error("catalog missing");
  CAT = data.data; CAT_AT = Date.now();
  return CAT;
}

const rnd = () => crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296;
const pickOne = <T>(a: T[]) => a[Math.floor(rnd() * a.length)];
const wpick = (arr: [string, number][]) => {
  let r = rnd() * arr.reduce((t, x) => t + x[1], 0);
  for (const [v, w] of arr) { r -= w; if (r < 0) return v; }
  return arr[arr.length - 1][0];
};

function roller(C: Any) {
  const byId: Record<string, Any> = {};
  C.cards.forEach((c: Any) => (byId[c.id] = c));
  const tierPool = (t: string) => C.cards.filter((c: Any) => c.tier === t);
  const rollStars = () => { const r = rnd(); return r < C.odds.star3 ? 3 : r < C.odds.star2 ? 2 : 1; };
  const boostOdds = (key: string) => { const P = C.packs[key]; return C.boostKey[key] || (P && C.boostTier[P.tier]) || C.odds.boost; };
  const baseDraw = () => {
    const L = C.baseLad.filter((id: string) => byId[id]);
    const w = L.map((_: string, i: number) => Math.pow(C.baseW, i));
    let r = rnd() * w.reduce((a: number, b: number) => a + b, 0);
    for (let i = 0; i < L.length; i++) { r -= w[i]; if (r < 0) return byId[L[i]]; }
    return byId[L[L.length - 1]];
  };
  const baseHand = () => {
    const ok = (h: Any[]) => {
      if (new Set(h.map((c) => c.id)).size < 3) return false;
      const P = [[0, 1], [0, 2], [1, 0], [1, 2], [2, 0], [2, 1]];
      return P.some(([b, g]) => h[b].pos !== "G" && h[g].pos !== "B");
    };
    let h: Any[] = [];
    for (let i = 0; i < 500; i++) { h = [baseDraw(), baseDraw(), baseDraw()]; if (ok(h)) return h; }
    return h;
  };
  const make = (card: Any, key: string, force: Any) => {
    const boosted = force && force.boosted != null ? !!force.boosted : rnd() < boostOdds(key);
    return { card: card.id, stars: (force && force.stars) || rollStars(), boosted, frame: boosted ? (C.boost[card.id] || "diamond") : null };
  };
  function open(key: string) {
    const P = C.packs[key], n = P.count || 1, pool = tierPool(P.tier), rp = tierPool("Rare"), ep = tierPool("Epic");
    const starSlot = Math.floor(rnd() * n), hand = P.ladder && n === 3 ? baseHand() : null, out: Any[] = [];
    for (let i = 0; i < n; i++) {
      const card = P.util ? pickOne(tierPool(wpick(C.utw)))
        : hand ? hand[i]
        : P.ladder ? baseDraw()
        : P.star && i === starSlot ? (rnd() < P.star.epic ? pickOne(ep) : pickOne(rp))
        : P.rare && rnd() < P.rare ? pickOne(rp)
        : pickOne(pool);
      out.push(make(card, key, P.force));
    }
    const coach: string[] = [];
    if (P.util) for (let j = 0; j < 2; j++) coach.push(wpick(Object.entries(P.util.cw) as [string, number][]));
    return { cards: out, coach };
  }
  function offer(key: string, owned: Set<string>) {
    const P = C.packs[key], pool = tierPool(P.tier);
    const sh = (a: Any[]) => a.map((x) => [rnd(), x]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
    return [...sh(pool.filter((c: Any) => !owned.has(c.id))), ...sh(pool.filter((c: Any) => owned.has(c.id)))]
      .slice(0, P.pick.of).map((c: Any) => c.id);
  }
  return { byId, open, offer, make };
}

async function tx(uid: string, prof: string, ref: string | null, kind: string, amount: number, note: string, inv: Any[] = [], sell: string[] | null = null) {
  const { data, error } = await db.rpc("econ_tx", { p_uid: uid, p_prof: prof, p_ref: ref, p_kind: kind, p_amount: amount, p_note: note, p_inv: inv, p_sell: sell });
  if (error) throw new Error(error.message);
  return data;
}
async function mint(uid: string, prof: string, cards: Any[], source: string) {
  const { data, error } = await db.rpc("econ_mint", { p_uid: uid, p_prof: prof, p_cards: cards, p_source: source });
  if (error) throw new Error(error.message);
  return data as Any[];
}

async function ensureGenesis(uid: string, prof: string, C: Any) {
  const { data } = await db.from("econ_wallets").select("balance").eq("user_id", uid).eq("prof", prof).maybeSingle();
  if (data) return;
  try {
    if (prof === "god") await tx(uid, prof, "genesis", "grant", 13000, "God opening balance", C.coach.map((k: string) => ({ kind: "coach", key: k, delta: 5 })));
    else await tx(uid, prof, "genesis", "grant", C.start, "Welcome coins", [{ kind: "pack", key: "bronze_starter", delta: 1 }]);
  } catch (e) { if (!String((e as Error).message).includes("already_claimed")) throw e; }
}

async function state(uid: string, prof: string) {
  const [w, inv, cards, offers] = await Promise.all([
    db.from("econ_wallets").select("balance").eq("user_id", uid).eq("prof", prof).maybeSingle(),
    db.from("econ_inventory").select("kind,key,qty").eq("user_id", uid).eq("prof", prof),
    db.from("econ_mints").select("id,card,stars,boosted,frame,at").eq("owner", uid).eq("prof", prof).eq("status", "owned").order("at"),
    db.from("econ_offers").select("pack,ids").eq("user_id", uid).eq("prof", prof),
  ]);
  const packs: Record<string, number> = {}, coach: Record<string, number> = {}, offer: Record<string, string[]> = {};
  (inv.data || []).forEach((r: Any) => { if (r.qty > 0) (r.kind === "pack" ? packs : coach)[r.key] = r.qty; });
  (offers.data || []).forEach((r: Any) => (offer[r.pack] = r.ids));
  return { balance: w.data ? Number(w.data.balance) : 0, packs, coach, offer, cards: cards.data || [] };
}

const MSG: Record<string, string> = {
  already_claimed: "Already claimed.",
  not_enough_coins: "Not enough coins.",
  missing_item: "You don't have that item.",
  card_not_owned: "One of those cards isn't yours to sell.",
};


export async function handle(uid: string, body: Any): Promise<Response> {
  const action = String(body.action || "");
  const prof = body.prof === "god" ? "god" : "main";
  try {
    if (prof === "god") {
      const { data: p } = await db.from("profiles").select("is_admin").eq("id", uid).maybeSingle();
      if (!p?.is_admin) return json({ error: "Not allowed." }, 403);
    }
    const C = await catalog(), R = roller(C);
    await ensureGenesis(uid, prof, C);
    const out: Any = {};

    if (action === "state") {
      // nothing to change
    } else if (action === "buy") {
      const key = String(body.pack), P = C.packs[key];
      if (!P || !P.price || !C.store.includes(key)) throw new Error("That pack isn't for sale.");
      await tx(uid, prof, null, "purchase", -P.price, "Bought " + key, [{ kind: "pack", key, delta: 1 }]);
    } else if (action === "open") {
      const key = String(body.pack), P = C.packs[key];
      if (!P || P.pick) throw new Error("That pack can't be opened this way.");
      const ref = "open:" + crypto.randomUUID();
      const roll = R.open(key);
      await tx(uid, prof, ref, "open", 0, "Opened " + key, [{ kind: "pack", key, delta: -1 }, ...roll.coach.map((k) => ({ kind: "coach", key: k, delta: 1 }))]);
      try { out.cards = await mint(uid, prof, roll.cards, ref); }
      catch (e) { await tx(uid, prof, null, "refund", 0, "Refund " + key, [{ kind: "pack", key, delta: 1 }]); throw e; }
      out.coach = roll.coach;
    } else if (action === "offer") {
      const key = String(body.pack), P = C.packs[key];
      if (!P || !P.pick) throw new Error("That pack has no offer.");
      const s0 = await state(uid, prof);
      if (!(s0.packs[key] > 0)) throw new Error("You don't have that pack.");
      if (!s0.offer[key]) {
        const ids = R.offer(key, new Set(s0.cards.map((c: Any) => c.card)));
        await db.from("econ_offers").upsert({ user_id: uid, prof, pack: key, ids }, { onConflict: "user_id,prof,pack", ignoreDuplicates: true });
      }
    } else if (action === "take") {
      const key = String(body.pack), P = C.packs[key];
      if (!P || !P.pick) throw new Error("That pack has no offer.");
      const { data: o } = await db.from("econ_offers").select("ids").eq("user_id", uid).eq("prof", prof).eq("pack", key).maybeSingle();
      const want = [...new Set((body.ids || []).map(String))] as string[];
      if (!o || want.length !== P.pick.take || want.some((id) => !o.ids.includes(id))) throw new Error("Pick from the cards on offer.");
      const ref = "take:" + crypto.randomUUID();
      await tx(uid, prof, ref, "open", 0, "Opened " + key, [{ kind: "pack", key, delta: -1 }]);
      await db.from("econ_offers").delete().eq("user_id", uid).eq("prof", prof).eq("pack", key);
      try { out.cards = await mint(uid, prof, want.map((id) => R.make(R.byId[id], key, null)), ref); }
      catch (e) {
        await tx(uid, prof, null, "refund", 0, "Refund " + key, [{ kind: "pack", key, delta: 1 }]);
        await db.from("econ_offers").upsert({ user_id: uid, prof, pack: key, ids: o.ids });
        throw e;
      }
    } else if (action === "sell") {
      const ids = [...new Set((body.ids || []).map(String))] as string[];
      if (!ids.length || ids.length > 500) throw new Error("Nothing to sell.");
      const s0 = await state(uid, prof), mine: Record<string, Any> = {};
      s0.cards.forEach((c: Any) => (mine[c.id] = c));
      const left: Record<string, number> = {};
      s0.cards.forEach((c: Any) => { if (!ids.includes(c.id)) left[c.card] = (left[c.card] || 0) + 1; });
      for (const id of ids) {
        const c = mine[id];
        if (!c) throw new Error(MSG.card_not_owned);
        if (c.boosted || (c.stars || 1) > 1) throw new Error("Starred and boosted cards can't be sold.");
        if (!left[c.card]) throw new Error("You have to keep one copy of each hooper.");
      }
      out.coins = ids.length * C.sell;
      await tx(uid, prof, null, "sale", out.coins, "Sold " + ids.length + " duplicate(s)", [], ids);
    } else if (action === "claim_pickup") {
      const id = Number(body.id), q = C.pickups[id];
      if (!Number.isInteger(id) || !q) throw new Error("Unknown pickup.");
      if (q.t === "coins") await tx(uid, prof, "pk:" + id, "reward", q.v, "Hoop Mountain pickup");
      else await tx(uid, prof, "pk:" + id, "reward", 0, "Hoop Mountain pickup", [{ kind: q.t === "coach" ? "coach" : "pack", key: q.v, delta: 1 }]);
    } else if (action === "claim_ach") {
      const id = String(body.id), r = C.ach[id];
      if (!r) throw new Error("Unknown achievement.");
      if (r.coins) await tx(uid, prof, "ach:" + id, "grant", r.coins, "Achievement " + id);
      else await tx(uid, prof, "ach:" + id, "grant", 0, "Achievement " + id, [{ kind: "pack", key: r.pack, delta: 1 }]);
    } else if (action === "use_coach") {
      const key = String(body.key);
      if (!C.coach.includes(key)) throw new Error("Unknown coach card.");
      await tx(uid, prof, null, "use", 0, "Used " + key, [{ kind: "coach", key, delta: -1 }]);
    } else if (action === "reset") {
      const { error } = await db.rpc("econ_reset", { p_uid: uid, p_prof: prof });
      if (error) throw new Error(error.message);
      await ensureGenesis(uid, prof, C);
    } else {
      return json({ error: "Unknown action." }, 400);
    }
    out.state = await state(uid, prof);
    return json(out);
  } catch (e) {
    const m = String((e as Error).message || e);
    const k = Object.keys(MSG).find((x) => m.includes(x));
    return json({ error: k ? MSG[k] : m }, 400);
  }
}
