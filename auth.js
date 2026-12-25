/* Animal Hoopers alpha: sign-in gate, Supabase-backed save, and the window.claude "db" stand-in.
   The game's own scripts arrive as <script type="text/hold"> and run only after sign-in. */
(() => {
"use strict";
const CFG = window.HOOP_CFG || {};
const MOCK = CFG.url === "mock";
const $ = (s, r = document) => r.querySelector(s);
const SYNC_RE = /^(hm_cleared_v4|hm_pick_v16|hdx-fold|hdx-rec-fold)/; /* 25 Dec: v4/v16 after the full reset; old keys are ignored */
const ls = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} },
  del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  keys() { try { return Object.keys(localStorage); } catch (e) { return []; } },
};

/* ---------- backends ---------- */
function supaBackend() {
  const sb = window.supabase.createClient(CFG.url, CFG.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  const one = async (q) => { const { data, error } = await q; if (error) throw error; return data; };
  return {
    async user() { const { data } = await sb.auth.getSession(); return data.session ? data.session.user : null; },
    async sendCode(email) { const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true, emailRedirectTo: location.origin + location.pathname } }); if (error) throw error; },
    async verify(email, token) { const { data, error } = await sb.auth.verifyOtp({ email, token, type: "email" }); if (error) throw error; return data.user; },
    async signOut() { await sb.auth.signOut(); },
    async profile(uid) { return one(sb.from("profiles").select("display_name,is_admin").eq("id", uid).maybeSingle()); },
    async setName(uid, name) { await one(sb.from("profiles").update({ display_name: name }).eq("id", uid)); },
    async pdGet(uid, path) { const r = await one(sb.from("player_docs").select("data").eq("user_id", uid).eq("path", path).maybeSingle()); return r ? r.data : null; },
    async pdSet(uid, path, data) { await one(sb.from("player_docs").upsert({ user_id: uid, path, data, updated_at: new Date().toISOString() })); },
    async sdGet(path) { const r = await one(sb.from("shared_docs").select("data").eq("path", path).maybeSingle()); return r ? r.data : null; },
    async sdSet(uid, path, data) {
      const ex = await one(sb.from("shared_docs").select("path").eq("path", path).maybeSingle());
      if (ex) await one(sb.from("shared_docs").update({ data, updated_at: new Date().toISOString() }).eq("path", path).select("path").single());
      else await one(sb.from("shared_docs").insert({ path, data, owner: uid }));
    },
    async sdDel(path) { await one(sb.from("shared_docs").delete().eq("path", path)); },
    async sdList(prefix) { return one(sb.from("shared_docs").select("path,data").like("path", prefix + "%").order("updated_at", { ascending: false }).limit(2000)); },
    async econ(body) {
      const { data } = await sb.auth.getSession();
      const tok = data.session && data.session.access_token;
      if (!tok) throw new Error("Please sign in again.");
      const r = await fetch(CFG.url + "/functions/v1/econ", { method: "POST", headers: { Authorization: "Bearer " + tok, apikey: CFG.key, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      let j = null; try { j = await r.json(); } catch (e) {}
      if (!r.ok || !j) throw new Error((j && j.error) || "The game server didn't answer (" + r.status + ").");
      return j;
    },
  };
}
function mockBackend() {
  /* Local stand-in for headless tests: any email, code 000000. Nothing leaves the browser. */
  const K = "mock_sb", load = () => JSON.parse(ls.get(K) || '{"users":{},"pd":{},"sd":{},"session":null}'), save = (d) => ls.set(K, JSON.stringify(d));
  return {
    async user() { const d = load(); return d.session ? d.users[d.session] : null; },
    async sendCode(email) { if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("That email doesn't look right."); },
    async verify(email, token) {
      if (token !== "000000") throw new Error("Wrong code.");
      const d = load(); let u = Object.values(d.users).find((x) => x.email === email);
      if (!u) { u = { id: "u" + Math.random().toString(36).slice(2, 10), email, name: null, admin: !!CFG.mockAdmin }; d.users[u.id] = u; }
      d.session = u.id; save(d); return u;
    },
    async signOut() { const d = load(); d.session = null; save(d); },
    async profile(uid) { const u = load().users[uid]; return u ? { display_name: u.name, is_admin: u.admin } : null; },
    async setName(uid, name) { const d = load(); d.users[uid].name = name; save(d); },
    async pdGet(uid, path) { return load().pd[uid + "|" + path] || null; },
    async pdSet(uid, path, data) { const d = load(); d.pd[uid + "|" + path] = data; save(d); },
    async sdGet(path) { const r = load().sd[path]; return r ? r.data : null; },
    async sdSet(uid, path, data) { const d = load(); const r = d.sd[path]; if (r && r.owner !== uid && !d.users[uid].admin) throw new Error("not owner"); d.sd[path] = { data, owner: r ? r.owner : uid }; save(d); },
    async sdDel(path) { const d = load(); delete d.sd[path]; save(d); },
    async sdList(prefix) { const d = load(); return Object.entries(d.sd).filter(([p]) => p.startsWith(prefix)).map(([path, r]) => ({ path, data: r.data })); },
    async econ(body) {
      const d = load(); const r = await fetch("/__mock_econ", { method: "POST", headers: { "Content-Type": "application/json", "x-uid": d.session || "" }, body: JSON.stringify(body) });
      const j = await r.json(); if (!r.ok) throw new Error(j.error || "mock econ failed"); return j;
    },
  };
}

/* ---------- gate UI ---------- */
const css = document.createElement("style");
css.textContent = `#hgate{position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;background:#0a1456;padding:max(16px,env(safe-area-inset-top)) max(16px,env(safe-area-inset-right)) max(16px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left));font-family:system-ui,sans-serif}
#hgate .box{width:min(380px,100%);background:#16103a;border:4px solid #000;box-shadow:0 0 0 4px #ffd428,0 0 0 8px #000;padding:20px 18px;color:#fff;text-align:center}
#hgate h1{margin:0 0 6px;font:400 18px/1.4 'Press Start 2P',monospace;color:#ffd428;text-shadow:3px 3px 0 #000;letter-spacing:.04em}
#hgate .sub{margin:0 0 16px;font:400 8px/1.8 'Press Start 2P',monospace;color:#3fdcd0;letter-spacing:.1em}
#hgate p{margin:0 0 12px;font-size:14px;line-height:1.45;color:#dfe4ff}
#hgate input{box-sizing:border-box;width:100%;font:600 17px/1.2 system-ui,sans-serif;padding:12px;border:3px solid #000;border-radius:0;background:#fff;color:#111;margin:0 0 10px;text-align:center}
#hgate input.code{letter-spacing:.4em;font:400 18px/1.2 'Press Start 2P',monospace}
#hgate button{width:100%;font:400 11px/1 'Press Start 2P',monospace;padding:14px 8px;border:3px solid #000;background:#ffd428;color:#16103a;cursor:pointer;box-shadow:0 4px 0 #000}
#hgate button:disabled{opacity:.5;cursor:default}
#hgate .link{background:none;border:0;box-shadow:none;color:#9fb0ff;font:600 13px system-ui,sans-serif;padding:10px 0 0;text-decoration:underline}
#hgate .err{min-height:1.2em;color:#ff8a8f;font-size:13px;margin:8px 0 0}
#hout{font:italic 800 10px/1 var(--body,sans-serif)!important;letter-spacing:.04em;color:#fff;background:#3a2f7a;border:2px solid #000;border-radius:4px;padding:5px 6px;cursor:pointer;margin-top:6px}
.hoop-player #acct .who .aswb{display:none!important}`;
document.head.appendChild(css);

let gate = null;
function screen(html, wire) {
  if (!gate) { gate = document.createElement("div"); gate.id = "hgate"; gate.setAttribute("role", "dialog"); gate.setAttribute("aria-label", "Sign in"); document.body.appendChild(gate); }
  gate.innerHTML = `<div class="box"><h1>ANIMAL HOOPERS</h1><div class="sub">ALPHA</div>${html}<div class="err" aria-live="polite"></div></div>`;
  const err = (m) => { $(".err", gate).textContent = m || ""; };
  wire(err);
  const f = $("input", gate); if (f) f.focus();
}
const busy = async (btn, fn, err) => { btn.disabled = true; err(""); try { await fn(); } catch (e) { err((e && e.message) || String(e)); } btn.disabled = false; };

function askEmail(B) {
  return new Promise((done) => screen(
    `<p>Sign in or make an account. We'll email you a 6-digit code.</p><form><input type="email" autocomplete="email" inputmode="email" placeholder="you@example.com" required><button type="submit">SEND CODE</button></form>`,
    (err) => { const f = $("form", gate), i = $("input", gate), b = $("button", gate);
      f.onsubmit = (e) => { e.preventDefault(); const email = i.value.trim().toLowerCase(); busy(b, async () => { await B.sendCode(email); done(await askCode(B, email)); }, err); }; }));
}
function askCode(B, email) {
  return new Promise((done) => screen(
    `<p>Code sent to <b></b>. Check your inbox (and spam).</p><form><input class="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="000000" required><button type="submit">SIGN IN</button></form><button class="link" type="button">Use a different email</button>`,
    (err) => { $("p b", gate).textContent = email; const f = $("form", gate), i = $("input", gate), b = $("button", gate);
      f.onsubmit = (e) => { e.preventDefault(); busy(b, async () => done(await B.verify(email, i.value.trim())), err); };
      $(".link", gate).onclick = () => askEmail(B).then(done); }));
}
function askName(B, uid) {
  return new Promise((done) => screen(
    `<p>Pick your coach name. Other players will see it.</p><form><input maxlength="20" autocomplete="nickname" placeholder="Coach name" required><button type="submit">LET'S HOOP</button></form>`,
    (err) => { const f = $("form", gate), i = $("input", gate), b = $("button", gate);
      f.onsubmit = (e) => { e.preventDefault(); const n = i.value.trim().replace(/\s+/g, " ");
        if (n.length < 2) return err("At least 2 letters.");
        busy(b, async () => { await B.setName(uid, n); done(n); }, err); }; }));
}

/* ---------- window.claude "db" stand-in ---------- */
function makeDb(B, uid, admin) {
  const route = (path) => {
    const m = /^accounts\/(.+)$/.exec(path);
    return m ? { own: true, p: admin && m[1] === "god_heaven_tv" ? "account_god" : "account" } : { own: false, p: path };
  };
  const snap = (id, d) => ({ id, exists: d != null, data: () => (d == null ? undefined : JSON.parse(JSON.stringify(d))) });
  const ref = (path) => {
    const r = route(path), id = path.split("/").pop();
    return {
      id,
      async get() { return snap(id, r.own ? await B.pdGet(uid, r.p) : await B.sdGet(r.p)); },
      async set(v) { const d = JSON.parse(JSON.stringify(v)); return r.own ? B.pdSet(uid, r.p, d) : B.sdSet(uid, r.p, d); },
      async delete() { if (r.own) return B.pdSet(uid, r.p, {}); return B.sdDel(r.p); },
    };
  };
  const coll = (name) => ({
    doc: (id) => ref(name + "/" + id),
    async get() { const rows = await B.sdList(name + "/"); return rows.map((x) => snap(x.path.slice(name.length + 1), x.data)); },
  });
  return Object.freeze({ collection: coll, doc: ref });
}

/* ---------- local progress sync ---------- */
function startSync(B, uid) {
  const snapLocal = () => { const o = {}; ls.keys().filter((k) => SYNC_RE.test(k)).sort().forEach((k) => { o[k] = ls.get(k); }); return o; };
  let last = JSON.stringify(snapLocal()), pushing = false;
  const push = async () => {
    const o = snapLocal(), s = JSON.stringify(o);
    if (s === last || pushing) return; pushing = true;
    try { await B.pdSet(uid, "local", o); last = s; } catch (e) {} pushing = false;
  };
  setInterval(push, 15000);
  addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") push(); });
  addEventListener("pagehide", push);
  window.HOOP_SYNC = push;
}

function release() {
  for (const old of [...document.querySelectorAll('script[type="text/hold"]')]) {
    const s = document.createElement("script"); s.textContent = old.textContent; old.replaceWith(s);
  }
}

async function main() {
  if (!MOCK && !(CFG.url && CFG.key && window.supabase)) {
    screen("<p>This build isn't connected to its server yet (config.js is missing its Supabase URL and key).</p>", () => {});
    return;
  }
  const B = MOCK ? mockBackend() : supaBackend();
  let u = null;
  try { u = await B.user(); } catch (e) {}
  if (!u) u = await askEmail(B);
  const uid = u.id;
  screen("<p>Loading your locker…</p>", () => {});
  let prof = null; try { prof = await B.profile(uid); } catch (e) {}
  const admin = !!(prof && prof.is_admin);
  let name = prof && prof.display_name;
  if (!name) name = await askName(B, uid);

  // Device belongs to whoever signed in: clear other players' progress, then load this player's.
  ls.keys().filter((k) => SYNC_RE.test(k)).forEach(ls.del);
  let local = null; try { local = await B.pdGet(uid, "local"); } catch (e) {}
  if (local) for (const [k, v] of Object.entries(local)) if (SYNC_RE.test(k) && typeof v === "string") ls.set(k, v);
  ls.set("hdx-who", "rookie"); /* 25 Dec (Sam): god powers live only on the Claude side; everyone here plays as a player */
  if (ls.get("hoop_uid") !== uid) ls.set("hoop_uid", uid);

  window.HDX_USER = { id: uid, email: u.email, name, admin };
  const db = makeDb(B, uid, admin);
  window.claude = Object.freeze({ use: async (n) => (n === "db" ? db : null) });
  // Coins, packs, coach cards and card mints are decided by the game server (Edge Function 'econ').
  window.HOOP_ECON = Object.freeze({ call: (action, params) => B.econ(Object.assign({}, params || {}, { action })) });
  document.documentElement.classList.toggle("hoop-player", true);
  startSync(B, uid);

  gate.remove(); gate = null;
  release();

  // Sign-out button in the account panel.
  const addOut = () => {
    const w = document.querySelector("#acct .who"); if (!w || document.getElementById("hout")) return;
    const b = document.createElement("button"); b.id = "hout"; b.type = "button"; b.textContent = "SIGN OUT";
    b.onclick = async () => { b.disabled = true; try { await window.HOOP_SYNC(); } catch (e) {} await B.signOut(); ls.keys().filter((k) => SYNC_RE.test(k) || k.startsWith("hdx-acct2")).forEach(ls.del); location.reload(); };
    w.appendChild(b);
  };
  addOut(); setTimeout(addOut, 1500);
}

const go = () => main().catch((e) => screen(`<p>Something went wrong starting the game.</p><p style="font-size:12px;opacity:.8"></p><button type="button">TRY AGAIN</button>`, () => { $("p+p", gate).textContent = (e && e.message) || String(e); $("button", gate).onclick = () => location.reload(); }));
if (document.readyState === "loading") addEventListener("DOMContentLoaded", go); else go();
})();
