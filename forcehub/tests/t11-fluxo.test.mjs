import { secao, t, ta, eq, ehVerdade, ehFalso, contem, resumo, fakeRedis, chamar } from "./runner.mjs";
import handler, {
  KEY, horaBRT, janelaDe, normalizarBarras, resumoDoDia, incorporar, coletarFluxo, MIN_BARRAS,
} from "../api/_fluxo";
import { cronSweep } from "../api/_cron";

process.env.BRAPI_TOKEN = process.env.BRAPI_TOKEN || "";
const seg = (data, hhmm) => Date.parse(`${data}T${hhmm}:00-03:00`) / 1000;
const brt = (data, hhmm) => new Date(`${data}T${hhmm}:00-03:00`);
const hm = (min) => String(Math.floor(min / 60)).padStart(2, "0") + ":" + String(min % 60).padStart(2, "0");

// Pregão sintético de 10:00 a 16:55 (84 barras). `lado(i)` decide cada barra:
// "a" (compradora), "b" (vendedora) ou "n" (sem corpo). Amplitude fixa de 100.
function pregao(data, lado = () => "a", { de = 600, ate = 1015 } = {}) {
  const out = []; let p = 130000;
  for (let m = de, i = 0; m <= ate; m += 5, i++) {
    const s = lado(i, m);
    const o = p, c = s === "a" ? p + 40 : s === "b" ? p - 40 : p;
    out.push({ date: seg(data, hm(m)), open: o, high: Math.max(o, c) + 30, low: Math.min(o, c) - 30, close: c, volume: 0 });
    p = c;
  }
  return out;
}

secao("fluxo — relógio e janelas");
t("horaBRT converte segundos, ms e ISO para o fuso de Brasília", () => {
  eq(horaBRT(seg("2026-11-24", "10:05")).hhmm, "10:05");
  eq(horaBRT(seg("2026-11-24", "10:05") * 1000).data, "2026-11-24");
  eq(horaBRT("2026-11-25T01:30:00Z"), { ms: Date.parse("2026-11-25T01:30:00Z"), data: "2026-11-24", hhmm: "22:30" });
  eq(horaBRT(null), null); eq(horaBRT("lixo"), null);
});
t("janelas de 30 minutos", () => {
  eq(janelaDe("10:00"), "10:00"); eq(janelaDe("10:25"), "10:00"); eq(janelaDe("10:30"), "10:30"); eq(janelaDe("16:55"), "16:30");
});

secao("fluxo — barras e resumo do dia");
t("descarta barra incompleta, invertida, salto absurdo e duplicata", () => {
  const ok = { date: seg("2026-11-24", "10:00"), open: 100100, high: 100110, low: 100095, close: 100105 };
  const b = normalizarBarras([
    ok, { ...ok },                                                   // duplicata
    { date: seg("2026-11-24", "10:05"), open: 100100, high: 100090, low: 100095, close: 100092 },   // máx < mín
    { date: seg("2026-11-24", "10:10"), open: 100100, high: null, low: 100095, close: 100092 }, // sem máxima
    { date: seg("2026-11-24", "10:15"), open: 100100, high: 140000, low: 100095, close: 100100 }, // salto > 3%
    { date: null, open: 100100, high: 100101, low: 100099, close: 100100 },
  ]);
  eq(b.length, 1); eq(b[0].hhmm, "10:00");
});
t("soma a amplitude das compradoras e das vendedoras; neutra fica de fora", () => {
  const barras = normalizarBarras([
    { date: seg("2026-11-24", "10:00"), open: 100100, high: 100112, low: 100098, close: 100110 },  // compra, amp 14, corpo 10
    { date: seg("2026-11-24", "10:05"), open: 100110, high: 100111, low: 100101, close: 100104 }, // venda, amp 10, corpo 6
    { date: seg("2026-11-24", "10:35"), open: 100104, high: 100106, low: 100103, close: 100104 }, // neutra, amp 3
    { date: seg("2026-11-24", "10:40"), open: 100104, high: 100109, low: 100104, close: 100108 }, // compra, amp 5, corpo 4
  ]);
  const r = resumoDoDia(barras);
  eq([r.n, r.na, r.nb, r.nn], [4, 2, 1, 1]);
  eq([r.aa, r.ab, r.an, r.ca, r.cb], [19, 10, 3, 14, 6]);
  eq([r.o, r.h, r.l, r.c, r.ini, r.fim], [100100, 100112, 100098, 100108, "10:00", "10:40"]);
  eq(r.jan, { "10:00": [14, 10], "10:30": [5, 0] });
});

secao("fluxo — gravação dia a dia");
t("dias anteriores são gravados; hoje antes das 18h fica como parcial", () => {
  const store = { dias: {}, parcial: null };
  const barras = normalizarBarras([...pregao("2026-11-24"), ...pregao("2026-11-25", i => i % 2 ? "b" : "a", { ate: 780 })]);
  const r = incorporar(store, barras, brt("2026-11-25", "13:30"));
  eq(r.novos, 1); eq(Object.keys(store.dias), ["2026-11-24"]);
  eq(store.dias["2026-11-24"].na, 84);
  eq(store.parcial.date, "2026-11-25");
});
t("depois das 18h o dia de hoje é gravado e o parcial some", () => {
  const store = { dias: {}, parcial: { date: "2026-11-25", n: 30 } };
  incorporar(store, normalizarBarras(pregao("2026-11-25", i => (i < 50 ? "b" : "a"))), brt("2026-11-25", "19:30"));
  eq(store.parcial, null);
  eq([store.dias["2026-11-25"].nb, store.dias["2026-11-25"].na], [50, 34]);
});
t("parcial de ontem não sobrevive à virada do dia", () => {
  const store = { dias: {}, parcial: { date: "2026-11-24", n: 30 } };
  incorporar(store, normalizarBarras(pregao("2026-11-23")), brt("2026-11-25", "09:00"));
  eq(store.parcial, null);
});
t("um dia gravado nunca encolhe (leitura com menos barras é ignorada)", () => {
  const store = { dias: {}, parcial: null };
  incorporar(store, normalizarBarras(pregao("2026-11-24")), brt("2026-11-25", "12:00"));
  const r = incorporar(store, normalizarBarras([...pregao("2026-11-24", () => "b", { de: 720 }), ...pregao("2026-11-25")]), brt("2026-11-26", "12:00"));
  eq(store.dias["2026-11-24"].n, 84); eq(store.dias["2026-11-24"].nb, 0);
  eq(r.regravados, 0);
});
t("dia mais antigo cortado pelo começo da janela da fonte não é gravado", () => {
  const store = { dias: {}, parcial: null };
  const r = incorporar(store, normalizarBarras([...pregao("2026-11-18", () => "a", { de: 780 }), ...pregao("2026-11-19")]), brt("2026-11-20", "12:00"));
  eq(Object.keys(store.dias), ["2026-11-19"]);
  contem(r.ignorados[0], "2026-11-18");
});
t(`dia com menos de ${MIN_BARRAS} barras não é gravado`, () => {
  const store = { dias: {}, parcial: null };
  incorporar(store, normalizarBarras(pregao("2026-11-24", () => "a", { ate: 600 + 5 * (MIN_BARRAS - 2) })), brt("2026-11-25", "12:00"));
  eq(Object.keys(store.dias), []);
});
t("barra com data futura (fonte adiantada) é ignorada", () => {
  const store = { dias: {}, parcial: null };
  incorporar(store, normalizarBarras([...pregao("2026-11-24"), ...pregao("2026-11-26")]), brt("2026-11-25", "12:00"));
  eq(Object.keys(store.dias), ["2026-11-24"]); eq(store.parcial, null);
});

secao("fluxo — coleta, endpoint e cron");
function brapiFake(barrasPorRange, log = []) {
  globalThis.fetch = async (url) => {
    const u = String(url); log.push(u);
    const range = /range=([^&]+)/.exec(u)[1];
    const hist = barrasPorRange[range];
    if (hist === 400) return { ok: false, status: 400, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ results: [{ symbol: "^BVSP", historicalDataPrice: hist || [] }] }) };
  };
  return log;
}
await ta("sem token: não chama a fonte e devolve erro", async () => {
  const redis = fakeRedis(); const log = brapiFake({});
  const r = await coletarFluxo(redis, { force: true });
  ehFalso(r.ok); contem(r.error, "BRAPI_TOKEN"); eq(log.length, 0);
});
// Daqui em diante, com token (o módulo lê a env na carga: reimporta).
process.env.BRAPI_TOKEN = "tok";
const mod = await import("../api/_fluxo.js?com-token");
await ta("pede 5 min do ^BVSP e cai para um range menor se o maior for recusado", async () => {
  const redis = fakeRedis();
  const log = brapiFake({ "7d": 400, "5d": [...pregao("2026-11-23"), ...pregao("2026-11-24")] });
  const r = await mod.coletarFluxo(redis, { force: true, agora: brt("2026-11-25", "12:00") });
  ehVerdade(r.ok); eq(r.range, "5d"); eq(r.novos, 2);
  contem(log[0], "/api/quote/%5EBVSP?range=7d&interval=5m&token=tok");
  eq(Object.keys((await redis.get(KEY)).dias), ["2026-11-23", "2026-11-24"]);
});
await ta("coleta recente não chama a fonte de novo; refresh manual respeita 1 min", async () => {
  const redis = fakeRedis();
  const log = brapiFake({ "7d": pregao("2026-11-24") });
  await mod.coletarFluxo(redis, { force: true, agora: brt("2026-11-25", "12:00") });
  await mod.coletarFluxo(redis, {});
  await mod.coletarFluxo(redis, { force: "manual" });
  eq(log.length, 1);
});
await ta("fonte fora do ar: guarda a tentativa e não martela a cada abertura", async () => {
  const redis = fakeRedis();
  const log = brapiFake({ "7d": 400, "5d": 400, "2d": 400, "1d": 400 });
  const r = await mod.coletarFluxo(redis, {});
  ehFalso(r.ok); eq(log.length, 4);
  await mod.coletarFluxo(redis, {});
  eq(log.length, 4, "segunda abertura logo depois não chama a fonte");
});
await ta("endpoint devolve a série em ordem e o parcial do dia", async () => {
  const redis = fakeRedis();
  await redis.set(KEY, { dias: { "2026-11-24": { n: 84, aa: 1, ab: 2 }, "2026-11-21": { n: 84, aa: 3, ab: 1 } }, parcial: { date: "2026-11-25", n: 20 }, updatedAt: Date.now() });
  brapiFake({});
  const r = await chamar(mod.default, { query: { kind: "fluxo" }, redis });
  eq(r.status, 200);
  eq(r.body.dias.map(d => d.date), ["2026-11-21", "2026-11-24"]);
  eq(r.body.parcial.date, "2026-11-25");
  ehVerdade(r.body.coleta.cached);
});
await ta("o roteador de mercado atende ?kind=fluxo", async () => {
  const market = (await import("../api/market.js")).default;
  const redis = fakeRedis();
  await redis.set(KEY, { dias: {}, parcial: null, updatedAt: Date.now() });
  const r = await chamar(market, { query: { kind: "fluxo" }, redis });
  eq(r.status, 200); eq(r.body.dias, []);
});
await ta("a cron também coleta o fluxo", async () => {
  const redis = fakeRedis();
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  const out = await cronSweep(redis);
  ehVerdade("fluxo" in out, "cron devolve o resultado da coleta do fluxo");
});

resumo();
