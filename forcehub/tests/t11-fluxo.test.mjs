import { secao, t, ta, eq, ehVerdade, ehFalso, contem, resumo, fakeRedis, chamar } from "./runner.mjs";

// O módulo lê o token na hora da chamada: os testes controlam a env aqui.
delete process.env.BRAPI_TOKEN;
const mod = await import("../api/_fluxo.js");
const {
  default: handler, KEY_DIAS, KEY_META, KEY_LOCK, horaBRT, janelaDe, normalizarBarras, saoDe5Min,
  resumoDoDia, incorporar, coletarFluxo, MIN_BARRAS, MAX_DIAS, VERSAO,
} = mod;
const { cronSweep } = await import("../api/_cron.js");

const seg = (data, hhmm) => Date.parse(`${data}T${hhmm}:00-03:00`) / 1000;
const brt = (data, hhmm) => new Date(`${data}T${hhmm}:00-03:00`);
const hm = (min) => String(Math.floor(min / 60)).padStart(2, "0") + ":" + String(min % 60).padStart(2, "0");
const hojeBRT = () => horaBRT(new Date()).data;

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
const N = (barras) => normalizarBarras(barras);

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
t("descarta barra incompleta, invertida, corrompida e duplicata", () => {
  const ok = { date: seg("2026-11-24", "10:00"), open: 100100, high: 100110, low: 100095, close: 100105 };
  const b = N([
    ok, { ...ok },
    { date: seg("2026-11-24", "10:05"), open: 100100, high: 100090, low: 100095, close: 100092 }, // máx < mín
    { date: seg("2026-11-24", "10:10"), open: 100100, high: null, low: 100095, close: 100092 },   // sem máxima
    { date: seg("2026-11-24", "10:15"), open: 100100, high: 140000, low: 100095, close: 100100 }, // 40%: corrompida
    { date: null, open: 100, high: 101, low: 99, close: 100 },
  ]);
  eq(b.length, 1); eq(b[0].hhmm, "10:00");
});
t("barra real de dia de pânico (−6% em 5 min) NÃO é descartada", () => {
  const b = N([{ date: seg("2026-10-26", "10:05"), open: 140000, high: 140200, low: 131500, close: 131600 }]);
  eq(b.length, 1);
});
t("soma a amplitude das compradoras e das vendedoras; neutra fica de fora", () => {
  const barras = N([
    { date: seg("2026-11-24", "09:55"), open: 100000, high: 100150, low: 100000, close: 100100 },  // abertura: à parte
    { date: seg("2026-11-24", "10:00"), open: 100100, high: 100112, low: 100098, close: 100110 },  // compra, amp 14, corpo 10
    { date: seg("2026-11-24", "10:05"), open: 100110, high: 100111, low: 100101, close: 100104 },  // venda, amp 10, corpo 6
    { date: seg("2026-11-24", "10:35"), open: 100104, high: 100106, low: 100103, close: 100104 },  // neutra, amp 3
    { date: seg("2026-11-24", "10:40"), open: 100104, high: 100109, low: 100104, close: 100108 },  // compra, amp 5, corpo 4
  ]);
  const r = resumoDoDia(barras);
  eq([r.n, r.na, r.nb, r.nn], [5, 2, 1, 1]);
  eq([r.aa, r.ab, r.an, r.ca, r.cb], [19, 10, 3, 14, 6]);
  eq([r.o, r.h, r.l, r.c, r.ini, r.fim], [100000, 100150, 100000, 100108, "09:55", "10:40"]);
  eq(r.jan, { "10:00": [14, 10], "10:30": [5, 0] });
  eq(r.abertura, { hhmm: "09:55", o: 100000, h: 100150, l: 100000, c: 100100 });
  eq(r.v, VERSAO);
});
t("o 1º candle do dia (gap de abertura) fica fora da conta e vai para 'abertura'", () => {
  // Abertura gigante (8.000 pts, como em 27/11/2026) seguida de um pregão vendedor.
  const gap = { date: seg("2026-11-27", "10:00"), open: 175700, high: 183600, low: 175700, close: 183400 };
  const resto = pregao("2026-11-27", () => "b", { de: 605 });
  const r = resumoDoDia(N([gap, ...resto]));
  eq(r.abertura.c - r.abertura.o, 7700);
  eq([r.na, r.nb], [0, resto.length]);
  ehVerdade(r.ab > 0 && r.aa === 0, "o dia é vendedor: o gap não decide");
  eq(r.n, resto.length + 1, "n conta todas as barras (completude)");
});
t("hoje com uma barra só (logo após abrir): ela é a abertura, o gap não decide o dia", () => {
  const r = resumoDoDia(N([{ date: seg("2026-11-27", "10:00"), open: 175000, high: 180100, low: 175000, close: 180000 }]));
  ehVerdade(r.abertura); eq([r.aa, r.ab, r.na, r.nb], [0, 0, 0, 0]);
});
t("dia cortado no começo: a 1ª barra que veio NÃO é tratada como abertura", () => {
  const r = resumoDoDia(N(pregao("2026-11-24", () => "a", { de: 720 })));
  eq(r.abertura, null); eq(r.na, r.n);
});
t("cedo, com só 2-3 barras de hoje, ainda reconhece que são de 5 min", () => {
  ehVerdade(saoDe5Min(N(pregao("2026-11-27", () => "a", { ate: 610 }))));
});
t("reconhece barras de 5 min e recusa diário ou 15 min", () => {
  ehVerdade(saoDe5Min(N(pregao("2026-11-24"))));
  const diario = ["2026-11-18", "2026-11-19", "2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25"].map(d => ({ date: seg(d, "00:00"), open: 130000, high: 131000, low: 129000, close: 130500 }));
  ehFalso(saoDe5Min(N(diario)), "diário");
  const de15 = pregao("2026-11-24").filter((_, i) => i % 3 === 0);
  ehFalso(saoDe5Min(N(de15)), "15 min");
});

secao("fluxo — o que gravar");
t("dias anteriores são gravados; hoje antes das 18h30 fica como parcial", () => {
  const r = incorporar({}, null, N([...pregao("2026-11-24"), ...pregao("2026-11-25", i => i % 2 ? "b" : "a", { ate: 780 })]), brt("2026-11-25", "18:20"));
  eq(r.novos, 1); eq(Object.keys(r.gravar), ["2026-11-24"]);
  eq(r.gravar["2026-11-24"].na, 83, "84 barras: 1 é a abertura");
  ehVerdade(r.gravar["2026-11-24"].abertura);
  eq(r.parcial.date, "2026-11-25");
});
t("depois das 18h30 o dia de hoje é gravado e o parcial some", () => {
  const r = incorporar({}, { date: "2026-11-25", n: 30 }, N(pregao("2026-11-25", i => (i < 50 ? "b" : "a"))), brt("2026-11-25", "19:30"));
  eq(r.parcial, null);
  eq([r.gravar["2026-11-25"].nb, r.gravar["2026-11-25"].na], [49, 34]);
  ehFalso(r.gravar["2026-11-25"].incompleto);
});
t("parcial de ontem não sobrevive à virada do dia", () => {
  const r = incorporar({}, { date: "2026-11-24", n: 30 }, N(pregao("2026-11-23")), brt("2026-11-25", "09:00"));
  eq(r.parcial, null);
});
t("um dia gravado nunca encolhe; só uma leitura com MAIS barras regrava", () => {
  const dias = { "2026-11-24": resumoDoDia(N(pregao("2026-11-24"))) };
  const menos = incorporar(dias, null, N([...pregao("2026-11-24", () => "b", { de: 720 }), ...pregao("2026-11-25")]), brt("2026-11-26", "12:00"));
  ehFalso("2026-11-24" in menos.gravar); eq(menos.regravados, 0);
  const igual = incorporar(dias, null, N(pregao("2026-11-24")), brt("2026-11-26", "12:00"));
  eq(igual.gravar, {}, "mesma leitura não reescreve");
  const incompleto = { "2026-11-24": resumoDoDia(N(pregao("2026-11-24", () => "a", { ate: 900 }))) };
  const mais = incorporar(incompleto, null, N(pregao("2026-11-24")), brt("2026-11-26", "12:00"));
  eq(mais.regravados, 1); eq(mais.gravar["2026-11-24"].n, 84);
});
t("dia gravado com a regra antiga é recalculado com o mesmo nº de barras", () => {
  const velho = { ...resumoDoDia(N(pregao("2026-11-24"))) }; delete velho.v; delete velho.abertura;
  const r = incorporar({ "2026-11-24": velho }, null, N(pregao("2026-11-24")), brt("2026-11-26", "12:00"));
  eq(r.regravados, 1); eq(r.gravar["2026-11-24"].v, VERSAO);
  const atual = incorporar({ "2026-11-24": r.gravar["2026-11-24"] }, null, N(pregao("2026-11-24")), brt("2026-11-26", "12:00"));
  eq(atual.gravar, {}, "já na versão atual: não regrava");
  const menos = incorporar({ "2026-11-24": velho }, null, N(pregao("2026-11-24", () => "a", { ate: 900 })), brt("2026-11-26", "12:00"));
  eq(menos.gravar, {}, "versão antiga mas leitura com menos barras: não regrava");
});
t("pregão que abre tarde (Cinzas, 13h) depois de outro dia na resposta: abertura reconhecida, não é 'incompleto'", () => {
  const cinzas = [{ date: seg("2027-02-10", "13:00"), open: 130000, high: 130100, low: 127000, close: 127050 },
    ...pregao("2027-02-10", () => "a", { de: 785, ate: 1075 }).map(b => ({ ...b, open: b.open - 3000, high: b.high - 3000, low: b.low - 3000, close: b.close - 3000 }))];
  const r = incorporar({}, null, N([...pregao("2027-02-05", () => "a", { ate: 1075 }), ...cinzas]), brt("2027-02-11", "12:00"));
  const d = r.gravar["2027-02-10"];
  eq(d.abertura.hhmm, "13:00"); eq(d.nb, 0, "o gap de −3.000 não entra como vendedor");
  ehFalso(d.incompleto);
  eq(d.dAnt, "2027-02-05"); ehVerdade(d.cAnt > 0);
});
t("fechamento do pregão anterior vem da mesma resposta (e é preservado ao regravar)", () => {
  const r = incorporar({}, null, N([...pregao("2026-11-24"), ...pregao("2026-11-25")]), brt("2026-11-26", "12:00"));
  eq(r.gravar["2026-11-25"].dAnt, "2026-11-24");
  eq(r.gravar["2026-11-25"].cAnt, N(pregao("2026-11-24")).at(-1).c);
  ehFalso("cAnt" in r.gravar["2026-11-24"], "o mais antigo da resposta não sabe o anterior");
  // Mais tarde o dia 25 vem como o mais antigo da resposta, com mais barras: mantém o cAnt.
  const velho = { ...r.gravar["2026-11-25"], n: 50 };
  const r2 = incorporar({ "2026-11-25": velho }, null, N(pregao("2026-11-25")), brt("2026-11-27", "12:00"));
  eq(r2.gravar["2026-11-25"].dAnt, "2026-11-24");
});
t("dia que termina bem antes dos outros da mesma resposta é marcado incompleto (fechamento às 18h)", () => {
  const ate18 = (d) => pregao(d, () => "a", { ate: 1075 });
  const r = incorporar({}, null, N([...ate18("2026-11-23"), ...pregao("2026-11-24", () => "a", { ate: 1010 }), ...ate18("2026-11-25")]), brt("2026-11-26", "12:00"));
  ehVerdade(r.gravar["2026-11-24"].incompleto, "parou às 16:50 com os outros indo até 17:55");
  ehFalso(r.gravar["2026-11-25"].incompleto);
});
t("dia mais antigo cortado pela janela da fonte não é gravado (mesmo com barra solta antes)", () => {
  const solta = { date: seg("2026-11-17", "16:55"), open: 130000, high: 130050, low: 129950, close: 130010 };
  const r = incorporar({}, null, N([solta, ...pregao("2026-11-18", () => "a", { de: 780 }), ...pregao("2026-11-19")]), brt("2026-11-20", "12:00"));
  eq(Object.keys(r.gravar), ["2026-11-19"]);
  ehVerdade(r.ignorados.some(x => x.startsWith("2026-11-18: começo cortado")));
});
t("dia com o fim faltando é gravado marcado como incompleto", () => {
  const r = incorporar({}, null, N([...pregao("2026-11-23"), ...pregao("2026-11-24", () => "a", { ate: 900 })]), brt("2026-11-25", "12:00"));
  ehVerdade(r.gravar["2026-11-24"].incompleto);
  ehFalso(r.gravar["2026-11-23"].incompleto);
});
t(`dia com menos de ${MIN_BARRAS} barras não é gravado`, () => {
  const r = incorporar({}, null, N(pregao("2026-11-24", () => "a", { ate: 600 + 5 * (MIN_BARRAS - 2) })), brt("2026-11-25", "12:00"));
  eq(r.gravar, {});
});
t("barra com data futura (fonte adiantada) é ignorada", () => {
  const r = incorporar({}, null, N([...pregao("2026-11-24"), ...pregao("2026-11-26")]), brt("2026-11-25", "12:00"));
  eq(Object.keys(r.gravar), ["2026-11-24"]); eq(r.parcial, null);
});
t("não muda o objeto de dias recebido (função pura)", () => {
  const dias = {};
  incorporar(dias, null, N(pregao("2026-11-24")), brt("2026-11-25", "12:00"));
  eq(dias, {});
});

secao("fluxo — coleta");
function brapiFake(porRange, log = []) {
  globalThis.fetch = async (url, opts) => {
    const u = String(url); log.push(u);
    const range = /range=([^&]+)/.exec(u)[1];
    const r = porRange[range];
    if (r === "trava") return new Promise((_, rej) => opts.signal.addEventListener("abort", () => { const e = new Error("aborted"); e.name = "AbortError"; rej(e); }));
    if (typeof r === "number") return { ok: false, status: r, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ results: [{ symbol: "^BVSP", historicalDataPrice: r || [] }] }) };
  };
  return log;
}
const lerDiasFake = async (redis) => (await redis.hgetall(KEY_DIAS)) || {};

await ta("sem token: não chama a fonte e devolve erro", async () => {
  const redis = fakeRedis(); const log = brapiFake({});
  const r = await coletarFluxo(redis, { force: true });
  ehFalso(r.ok); contem(r.error, "BRAPI_TOKEN"); eq(log.length, 0);
});
process.env.BRAPI_TOKEN = "tok";
await ta("pede 5 min do ^BVSP e cai para um range menor se o maior for recusado", async () => {
  const redis = fakeRedis();
  const log = brapiFake({ "7d": 400, "5d": [...pregao("2026-11-23"), ...pregao("2026-11-24")] });
  const r = await coletarFluxo(redis, { force: true, agora: brt("2026-11-25", "12:00") });
  ehVerdade(r.ok); eq(r.range, "5d"); eq(r.novos, 2);
  contem(log[0], "/api/quote/%5EBVSP?range=7d&interval=5m&token=tok");
  eq(Object.keys(await lerDiasFake(redis)).sort(), ["2026-11-23", "2026-11-24"]);
  eq(await redis.get(KEY_LOCK), null, "trava liberada");
});
await ta("resposta 200 com barras diárias não vale: tenta os outros ranges e avisa", async () => {
  const redis = fakeRedis();
  const diario = ["2026-11-18", "2026-11-19", "2026-11-20", "2026-11-23", "2026-11-24", "2026-11-25"].map(d => ({ date: seg(d, "00:00"), open: 130000, high: 131000, low: 129000, close: 130500 }));
  const log = brapiFake({ "7d": diario, "5d": diario, "2d": diario, "1d": diario });
  const r = await coletarFluxo(redis, { force: true, agora: brt("2026-11-25", "12:00") });
  ehFalso(r.ok); contem(r.error, "não são de 5 min"); eq(log.length, 4);
  eq(await redis.hgetall(KEY_DIAS), null, "nada gravado");
  eq((await redis.get(KEY_META)).parcial, undefined, "nem parcial falso");
});
await ta("fonte travada: desiste por tempo, sem pendurar a coleta", async () => {
  const redis = fakeRedis(); brapiFake({ "7d": "trava", "5d": "trava", "2d": "trava", "1d": "trava" });
  const t0 = Date.now();
  const r = await coletarFluxo(redis, { force: true });
  ehFalso(r.ok); contem(r.error, "não respondeu");
  ehVerdade(Date.now() - t0 < 25000, "dentro do orçamento");
});
await ta("leitura do banco falhou: NÃO grava nada (o histórico não some)", async () => {
  const redis = fakeRedis();
  await redis.hset(KEY_DIAS, { "2026-11-20": { n: 84, aa: 1, ab: 1 } });
  let sets = 0;
  const quebrado = { ...redis, hgetall: async () => { throw new Error("timeout"); }, hset: async (...a) => { sets++; return redis.hset(...a); }, set: async (k, v, o) => { if (k !== KEY_LOCK) sets++; return redis.set(k, v, o); } };
  brapiFake({ "7d": pregao("2026-11-24") });
  const r = await coletarFluxo(quebrado, { force: true, agora: brt("2026-11-25", "12:00") });
  ehFalso(r.ok); contem(r.error, "leitura do banco falhou"); eq(sets, 0);
  eq(Object.keys(await lerDiasFake(redis)), ["2026-11-20"]);
  eq(await redis.get(KEY_LOCK), null, "trava liberada");
});
await ta("grava só os dias novos — não reescreve o histórico inteiro", async () => {
  const redis = fakeRedis();
  const antigos = {}; for (let i = 1; i <= 9; i++) antigos[`2026-10-0${i}`] = { n: 84, aa: 5, ab: 5 };
  await redis.hset(KEY_DIAS, antigos);
  let gravado = null; const espiao = { ...redis, hset: async (k, o) => { gravado = Object.keys(o); return redis.hset(k, o); } };
  brapiFake({ "7d": pregao("2026-11-24") });
  await coletarFluxo(espiao, { force: true, agora: brt("2026-11-25", "12:00") });
  eq(gravado, ["2026-11-24"]);
  eq(Object.keys(await lerDiasFake(redis)).length, 10);
});
await ta("não libera a trava de outra coleta (a sua expirou)", async () => {
  const redis = fakeRedis();
  brapiFake({ "7d": pregao("2026-11-24") });
  const espiao = { ...redis, hset: async (k, o) => { await redis.set(KEY_LOCK, "outra-coleta"); return redis.hset(k, o); } };
  await coletarFluxo(espiao, { force: true, agora: brt("2026-11-25", "12:00") });
  eq(await redis.get(KEY_LOCK), "outra-coleta");
});
await ta("resposta com falha da fonte não fica em cache na CDN", async () => {
  const redis = fakeRedis();
  brapiFake({ "7d": 503, "5d": 503, "2d": 503, "1d": 503 });
  const r = await chamar(handler, { query: { kind: "fluxo" }, redis });
  eq(r.headers["cache-control"], "no-store"); ehFalso(r.body.coleta.ok);
});
await ta("coleta já em andamento (trava ocupada): não chama a fonte", async () => {
  const redis = fakeRedis(); const log = brapiFake({ "7d": pregao("2026-11-24") });
  await redis.set(KEY_LOCK, 1);
  const r = await coletarFluxo(redis, { force: true });
  ehVerdade(r.emAndamento); eq(log.length, 0);
});
await ta("coleta recente não chama a fonte de novo; refresh manual respeita 1 min", async () => {
  const redis = fakeRedis();
  const log = brapiFake({ "7d": pregao("2026-11-24") });
  await coletarFluxo(redis, { force: true, agora: brt("2026-11-25", "12:00") });
  await coletarFluxo(redis, {});
  await coletarFluxo(redis, { force: "manual" });
  eq(log.length, 1);
});
await ta("fonte fora do ar: guarda só a tentativa e não martela a cada abertura", async () => {
  const redis = fakeRedis();
  await redis.hset(KEY_DIAS, { "2026-11-20": { n: 84 } });
  const log = brapiFake({ "7d": 503, "5d": 503, "2d": 503, "1d": 503 });
  const r = await coletarFluxo(redis, {});
  ehFalso(r.ok); eq(log.length, 4);
  ehVerdade((await redis.get(KEY_META)).tentativa > 0);
  eq(Object.keys(await lerDiasFake(redis)), ["2026-11-20"], "dias intactos");
  await coletarFluxo(redis, {});
  eq(log.length, 4, "segunda abertura logo depois não chama a fonte");
});
await ta(`poda: guarda no máximo ${MAX_DIAS} pregões (os mais antigos saem)`, async () => {
  const redis = fakeRedis();
  const muitos = {}; const d0 = Date.parse("2024-01-01T12:00:00Z");
  for (let i = 0; i < MAX_DIAS; i++) muitos[new Date(d0 + i * 864e5).toISOString().slice(0, 10)] = { n: 84 };
  await redis.hset(KEY_DIAS, muitos);
  brapiFake({ "7d": pregao("2026-11-24") });
  const r = await coletarFluxo(redis, { force: true, agora: brt("2026-11-25", "12:00") });
  eq(r.dias, MAX_DIAS);
  const ks = Object.keys(await lerDiasFake(redis)).sort();
  eq(ks.length, MAX_DIAS); eq(ks[0], "2024-01-02"); eq(ks[ks.length - 1], "2026-11-24");
});
await ta("migra a série do formato antigo (objeto único) para o hash", async () => {
  const redis = fakeRedis();
  await redis.set("forcehub:estudos:fluxo-ibov", { dias: { "2026-11-20": { n: 84, aa: 9, ab: 1 } }, updatedAt: 1 });
  brapiFake({ "7d": pregao("2026-11-24") });
  const r = await coletarFluxo(redis, { force: true, agora: brt("2026-11-25", "12:00") });
  eq(r.migrados, 1);
  eq(Object.keys(await lerDiasFake(redis)).sort(), ["2026-11-20", "2026-11-24"]);
  eq(await redis.get("forcehub:estudos:fluxo-ibov"), null);
});

secao("fluxo — endpoint e cron");
await ta("endpoint devolve a série em ordem e o parcial SÓ se for de hoje", async () => {
  const redis = fakeRedis();
  await redis.hset(KEY_DIAS, { "2026-11-24": { n: 84, aa: 1, ab: 2 }, "2026-11-21": { n: 84, aa: 3, ab: 1 } });
  await redis.set(KEY_META, { parcial: { date: hojeBRT(), n: 20 }, updatedAt: Date.now() });
  brapiFake({});
  const r = await chamar(handler, { query: { kind: "fluxo" }, redis });
  eq(r.status, 200);
  eq(r.body.dias.map(d => d.date), ["2026-11-21", "2026-11-24"]);
  eq(r.body.parcial.date, hojeBRT());
  ehVerdade(r.body.coleta.cached); ehFalso("estado" in r.body.coleta);
  contem(r.headers["cache-control"], "s-maxage");
});
await ta("parcial velho (coleta do fechamento falhou) não aparece como 'hoje'", async () => {
  const redis = fakeRedis();
  await redis.set(KEY_META, { parcial: { date: "2020-01-03", n: 20 }, updatedAt: Date.now() });
  const r = await chamar(handler, { query: { kind: "fluxo" }, redis });
  eq(r.body.parcial, null);
});
await ta("banco fora: endpoint responde 503 com mensagem, sem quebrar", async () => {
  const redis = fakeRedis();
  const quebrado = { ...redis, get: async () => { throw new Error("x"); }, hgetall: async () => { throw new Error("x"); } };
  const r = await chamar(handler, { query: { kind: "fluxo" }, redis: quebrado });
  eq(r.status, 503); contem(r.body.error, "Não foi possível ler");
});
await ta("o roteador de mercado atende ?kind=fluxo", async () => {
  const market = (await import("../api/market.js")).default;
  const redis = fakeRedis();
  await redis.set(KEY_META, { updatedAt: Date.now() });
  const r = await chamar(market, { query: { kind: "fluxo" }, redis });
  eq(r.status, 200); eq(r.body.dias, []);
});
await ta("a cron coleta o fluxo ANTES do fechamento (IA lenta) e registra a falha da fonte em errors", async () => {
  const redis = fakeRedis();
  globalThis.fetch = async () => ({ ok: false, status: 503, json: async () => ({}) });
  const out = await cronSweep(redis);
  ehVerdade("fluxo" in out);
  ehVerdade(out.errors.some(e => e.startsWith("fluxo:")), "falha da brapi aparece em errors");
  ehFalso("estado" in out.fluxo);
  const fonte = (await import("node:fs")).readFileSync("api/_cron.js", "utf8");
  ehVerdade(fonte.indexOf("coletarFluxo(redis") < fonte.indexOf("obterFechamento(redis"), "antes do fechamento");
  ehVerdade(fonte.indexOf("coletarFluxo(redis") > fonte.indexOf("runOwnAutoClose("), "depois das posições");
});

resumo();
