// Lê as agendas do Google (Romário e Bully), grava os horários recentes e
// recalcula a base de clientes e os indicadores do Portal Santino.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const AGENDAS: Record<string, string> = { R: "barbersantino1@gmail.com", B: "barbersantino2@gmail.com" };
const TZ = "America/Sao_Paulo";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// ---------- Google ----------
const b64url = (b: ArrayBuffer | string) => {
  const s = typeof b === "string" ? btoa(b) : btoa(String.fromCharCode(...new Uint8Array(b)));
  return s.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
async function googleToken(): Promise<string> {
  const sa = JSON.parse(Deno.env.get("GOOGLE_SA_KEY") ?? "{}");
  if (!sa.client_email || !sa.private_key) throw new Error("O segredo GOOGLE_SA_KEY está vazio ou não é o JSON da conta de serviço.");
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/calendar.readonly", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 }));
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${head}.${claim}`));
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${head}.${claim}.${b64url(sig)}` });
  const j = await r.json();
  if (!j.access_token) throw new Error("O Google recusou a conta de serviço: " + (j.error_description || j.error || r.status));
  return j.access_token;
}
async function listar(token: string, cal: string) {
  const out: any[] = [];
  let page = "";
  for (;;) {
    const u = new URL(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal)}/events`);
    u.searchParams.set("maxResults", "2500");
    u.searchParams.set("timeMin", "2022-12-01T00:00:00Z");
    // singleEvents abre cada repetição (cliente de horário fixo) como um horário normal.
    u.searchParams.set("singleEvents", "true");
    u.searchParams.set("timeMax", new Date(Date.now() + 120 * 864e5).toISOString());
    u.searchParams.set("fields", "nextPageToken,items(status,summary,description,start)");
    if (page) u.searchParams.set("pageToken", page);
    const r = await fetch(u, { headers: { Authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(r.status === 404 || r.status === 403 ? "agenda não compartilhada com a conta de serviço" : `Google respondeu ${r.status}`);
    const j = await r.json();
    out.push(...(j.items ?? []));
    if (!j.nextPageToken) break;
    page = j.nextPageToken;
  }
  return out;
}

// ---------- regras (as mesmas da análise inicial) ----------
const norm = (s: string) => (s ?? "").toLowerCase().trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const PRICE: [string, number][] = [["completo", 120], ["combo", 110], ["kids", 60], ["express", 40], ["barboterapia", 55], ["barba", 55], ["sobrancelha", 30], ["corte", 60]];
const price = (s: string) => { const n = norm(s); for (const [k, v] of PRICE) if (n.includes(k)) return v; return 60; };
const LABEL: [string, string][] = [["completo", "Completo"], ["combo", "Combo corte & barba"], ["kids", "Corte kids"], ["express", "Barba"], ["barboterapia", "Barba"], ["barba", "Barba"], ["sobrancelha", "Sobrancelha"], ["corte", "Corte"]];
const svcLabel = (s: string) => { const n = norm(s); for (const [k, l] of LABEL) if (n.includes(k)) return l; return "Outro"; };
const BL = ["almoc", "folga", "dentista", "jogo", "corrida", "posto", "pagar", "pedido", "aniversario", "formatura", "consultoria", "feriado", "medico", "---", "ferias", "viagem", "academia", "reuniao"];
const title = (s: string) => s.toLowerCase().replace(/(^|[^\p{L}])(\p{L})/gu, (_m, a, b) => a + b.toUpperCase());
const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function local(iso: string) { const p: Record<string, string> = {}; for (const x of fmt.formatToParts(new Date(iso))) p[x.type] = x.value; return { d: `${p.year}-${p.month}-${p.day}`, h: `${p.hour}:${p.minute}` }; }
const dnum = (d: string) => Math.round(Date.parse(d + "T12:00:00Z") / 864e5);
const addD = (d: string, n: number) => new Date(Date.parse(d + "T12:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

type Ev = { t: number; d: string; h: string; b: string; summ: string; phone: string; key: string | null; kind: "wix" | "manual" | "bloqueio"; svc: string; name: string };
function parse(items: any[], b: string): Ev[] {
  const out: Ev[] = [];
  for (const it of items) {
    if (it.status === "cancelled" || !it.start?.dateTime) continue;
    const { d, h } = local(it.start.dateTime);
    const summ = (it.summary ?? "").trim();
    const desc = String(it.description ?? "").replace(/<[^>]+>/g, " ");
    const m = desc.match(/phone number:\s*([+\d\s().-]+)/);
    let ph = m ? m[1].replace(/\D/g, "") : "";
    if (ph.startsWith("55") && ph.length >= 12) ph = ph.slice(2);
    ph = ph.replace(/^0+/, "");
    if (ph.length === 8 || ph.length === 9) ph = "51" + ph;
    if (!(ph.length === 10 || ph.length === 11) || new Set(ph.slice(-8)).size <= 2) ph = "";
    const wix = desc.includes("Staff Member");
    let svc = "", name = summ, kind: Ev["kind"];
    if (ph) {
      kind = "wix";
      if (summ.includes(" for ")) { const i = summ.indexOf(" for "); svc = summ.slice(0, i); name = summ.slice(i + 5).replace(/[\s+\d]+$/, "").trim(); }
      else svc = "Corte";
    } else {
      const n = norm(summ);
      kind = wix ? "manual" : (!n || BL.some((x) => n.includes(x))) ? "bloqueio" : "manual";
    }
    out.push({ t: Date.parse(it.start.dateTime), d, h, b, summ, phone: ph, key: ph ? ph.slice(-8) : null, kind, svc, name });
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  try {
    // Quem pode disparar: a rotina agendada (segredo) ou um usuário admin/dono logado.
    let ok = false;
    const cron = req.headers.get("x-cron-secret");
    if (cron) { const { data } = await sb.rpc("checa_cron", { s: cron }); ok = data === true; }
    if (!ok) {
      const tk = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
      const { data: u } = await sb.auth.getUser(tk);
      if (u?.user) { const { data: p } = await sb.from("perfis").select("papel").eq("id", u.user.id).maybeSingle(); ok = !!p && (p.papel === "admin" || p.papel === "dono"); }
    }
    if (!ok) return json({ erro: "Sem permissão." }, 401);

    const token = await googleToken();
    const now = Date.now(), HOJE = local(new Date(now).toISOString()).d;
    const porB: Record<string, Ev[]> = {}, agendas: Record<string, string> = {};
    for (const [b, cal] of Object.entries(AGENDAS)) {
      try { porB[b] = parse(await listar(token, cal), b); agendas[b] = `ok, ${porB[b].length} eventos`; }
      catch (e) { agendas[b] = (e as Error).message; }
    }
    const lidos = Object.keys(porB);
    if (!lidos.length) return json({ ok: false, agendas, erro: "Nenhuma agenda pôde ser lida." });
    const parcial = lidos.length < Object.keys(AGENDAS).length;

    // ----- horários recentes e futuros -----
    const desde = addD(HOJE, -60);
    const seen = new Set<string>(), rows: any[] = [];
    for (const b of lidos) for (const e of porB[b]) {
      if (e.kind === "bloqueio" || e.d < desde) continue;
      const n = title((e.kind === "wix" ? e.name : e.summ).trim()).slice(0, 40);
      const id = [e.d, e.h, b, n].join("|");
      if (seen.has(id)) continue; seen.add(id);
      rows.push({ id, dia: e.d, hora: e.h, barbeiro: b, nome: n, servico: e.kind === "wix" ? svcLabel(e.svc) : null, valor: e.kind === "wix" ? price(e.svc) : 60, telefone: e.phone || null, manual: e.kind !== "wix", atualizado_em: new Date(now).toISOString() });
    }
    for (let i = 0; i < rows.length; i += 500) { const { error } = await sb.from("agenda_eventos").upsert(rows.slice(i, i + 500)); if (error) throw error; }
    // Remove o que saiu da agenda (cancelado ou remarcado), só dos barbeiros lidos.
    const { data: atuais, error: e1 } = await sb.from("agenda_eventos").select("id").gte("dia", desde).in("barbeiro", lidos).limit(10000);
    if (e1) throw e1;
    const velhos = (atuais ?? []).map((r) => r.id).filter((id) => !seen.has(id));
    for (let i = 0; i < velhos.length; i += 200) { const { error } = await sb.from("agenda_eventos").delete().in("id", velhos.slice(i, i + 200)); if (error) throw error; }

    const out: any = { ok: true, agendas, horarios: rows.length, removidos: velhos.length, parcial };
    // A base de clientes e os indicadores só são recalculados com as duas agendas, para não distorcer.
    if (!parcial) {
      const D24 = addD(HOJE, -730), D12 = addD(HOJE, -365);
      type C = { phone: string; names: string[]; visits: Map<string, string[]>; fut: string[] };
      const CB: Record<string, Map<string, C>> = {};
      for (const b of lidos) {
        const m = new Map<string, C>();
        for (const e of porB[b].filter((x) => x.kind === "wix").sort((x, y) => x.t - y.t)) {
          let c = m.get(e.key!); if (!c) { c = { phone: e.phone, names: [], visits: new Map(), fut: [] }; m.set(e.key!, c); }
          c.names.push(e.name); c.phone = e.phone;
          if (e.t <= now) { if (!c.visits.has(e.d)) c.visits.set(e.d, []); c.visits.get(e.d)!.push(e.svc); } else c.fut.push(e.d);
        }
        for (const [k, c] of m) if (!c.visits.size) m.delete(k);
        CB[b] = m;
      }
      const manuais: [string, Set<string>][] = [];
      for (const b of lidos) for (const e of porB[b]) if (e.kind === "manual" && e.d <= HOJE) manuais.push([e.d, new Set(norm(e.summ).split(/\s+/))]);
      const U = new Map<string, { phone: string; names: string[]; visits: Map<string, string[]>; fut: string[]; bar: Record<string, number> }>();
      for (const b of lidos) for (const [k, c] of CB[b]) {
        let u = U.get(k); if (!u) { u = { phone: c.phone, names: [], visits: new Map(), fut: [], bar: {} }; U.set(k, u); }
        u.names.push(...c.names.slice(-5)); u.fut.push(...c.fut);
        for (const [d, s] of c.visits) { if (!u.visits.has(d)) u.visits.set(d, []); u.visits.get(d)!.push(...s); if (d >= D24) u.bar[b] = (u.bar[b] ?? 0) + 1; }
      }
      const clientes: any[] = [];
      for (const u of U.values()) {
        const ds = [...u.visits.keys()].sort(), last = ds[ds.length - 1];
        if (last < D24) continue;
        const gaps = ds.slice(1).map((d, i) => dnum(d) - dnum(ds[i]));
        const rg = ds.slice(1).map((d, i) => (ds[i] >= D24 ? dnum(d) - dnum(ds[i]) : null)).filter((x) => x !== null) as number[];
        const gm = rg.length >= 2 ? median(rg) : gaps.length >= 2 ? median(gaps.slice(-3)) : null;
        const dias = dnum(HOJE) - dnum(last), n = ds.length;
        let st: string;
        if (u.fut.length) st = "Agendado";
        else {
          let lr = 45, ls = 75;
          if (n >= 3 && gm) { lr = Math.max(gm * 1.25, 30); ls = Math.max(gm * 2, 60); }
          ls = Math.min(ls, 150); lr = Math.min(lr, ls - 1);
          st = dias > 365 ? "Perdido" : dias > ls ? "Sumido" : dias > lr ? "Em risco" : "Ativo";
        }
        const cnt: Record<string, number> = {}; let nome = u.names[0], best = 0;
        for (const x of u.names) { cnt[x] = (cnt[x] ?? 0) + 1; if (cnt[x] > best) { best = cnt[x]; nome = x; } }
        nome = title(nome);
        const fn = norm(nome).split(/\s+/)[0] ?? "";
        let va = 0; for (const d of ds) if (dnum(last) - dnum(d) < 365) for (const s of u.visits.get(d)!) va += price(s);
        clientes.push({ telefone: u.phone, nome, status: st, ultima: last, dias, frequencia: gm ? Math.round(gm) : null, visitas: n, visitas_12m: ds.filter((d) => d >= D12).length, valor_ano: va,
          barbeiros: ["R", "B"].filter((b) => u.bar[b]).join(""), conferir: !!fn && manuais.some(([d, t]) => d > last && t.has(fn)), novo: dnum(HOJE) - dnum(ds[0]) <= 30 });
      }
      const porFone = new Map<string, any>(); for (const c of clientes) porFone.set(c.telefone, c);
      const lista = [...porFone.values()];
      { const { error } = await sb.from("clientes").delete().neq("telefone", ""); if (error) throw error; }
      for (let i = 0; i < lista.length; i += 400) { const { error } = await sb.from("clientes").insert(lista.slice(i, i + 400)); if (error) throw error; }

      // ----- indicadores -----
      const past: Record<string, Ev[]> = {}; for (const b of lidos) past[b] = porB[b].filter((e) => e.kind !== "bloqueio" && e.t <= now);
      const { data: cfg } = await sb.from("config").select("valor").eq("chave", "agregados").maybeSingle();
      const antes: any = cfg?.valor ?? {}, cx: Record<string, any> = {}; for (const x of antes.mensal ?? []) cx[x.m] = x;
      const mon: Record<string, Record<string, number>> = {};
      for (const b of lidos) for (const e of past[b]) { const m = e.d.slice(0, 7); (mon[m] ??= { R: 0, B: 0 })[b]++; }
      const mensal = Object.keys(mon).filter((m) => m >= "2025-01").sort().map((m) => ({ m, R: mon[m].R, B: mon[m].B, cx: cx[m]?.cx ?? null, rec: cx[m]?.rec ?? null }));
      const wd: Record<string, number[]> = {}, semfone: Record<string, number> = {}, novos: Record<string, any> = {};
      const ano = HOJE.slice(0, 4);
      for (const b of lidos) {
        wd[b] = [0, 0, 0, 0, 0, 0];
        for (const e of past[b]) if (e.d >= D12) { const w = (new Date(e.d + "T12:00:00Z").getUTCDay() + 6) % 7; if (w < 6) wd[b][w]++; }
        const doAno = past[b].filter((e) => e.d.startsWith(ano));
        semfone[b] = Math.round(100 * doAno.filter((e) => e.kind === "manual").length / Math.max(1, doAno.length));
        const a = [...CB[b].values()].map((c) => [...c.visits.keys()].sort()).filter((ds) => ds[0] >= D24 && ds[0] <= addD(HOJE, -90));
        novos[b] = { n: a.length, v90: a.filter((ds) => ds.length > 1 && dnum(ds[1]) - dnum(ds[0]) <= 90).length };
      }
      const reach: Record<number, [number, number]> = {}; const XS = [30, 45, 60, 75, 90, 120, 180]; for (const X of XS) reach[X] = [0, 0];
      for (const c of CB.R.values()) { const ds = [...c.visits.keys()].sort(); ds.forEach((a, i) => { if (a < "2023-01-01" || a > D12) return; const nxt = i + 1 < ds.length ? dnum(ds[i + 1]) - dnum(a) : null; for (const X of XS) if (nxt === null || nxt > X) { reach[X][0]++; if (nxt !== null && nxt <= 365) reach[X][1]++; } }); }
      const retorno = XS.map((X) => ({ dias: X, chegaram: reach[X][0], voltaram: reach[X][1], pct: reach[X][0] ? Math.round(1000 * reach[X][1] / reach[X][0]) / 10 : 0 }));
      const ini = HOJE.slice(0, 8) + "01", ontem = addD(HOJE, -1), ap = `${+ano - 1}${HOJE.slice(4)}`;
      const conta = (a: string, z: string) => lidos.reduce((t, b) => t + past[b].filter((e) => e.d >= a && e.d <= z).length, 0);
      const dez = { a26: conta(ini, ontem), a25: conta(ap.slice(0, 8) + "01", addD(ap, -1)) };
      const agg = { ...antes, mensal, wd, novos, retorno, semfone, dez, hoje: ontem < ini ? HOJE : ontem, sync_em: new Date(now).toISOString() };
      { const { error } = await sb.from("config").upsert({ chave: "agregados", valor: agg }); if (error) throw error; }
      out.clientes = lista.length;
    }
    return json(out);
  } catch (e) {
    console.error(e);
    return json({ ok: false, erro: (e as Error).message ?? String(e) }, 500);
  }
});
