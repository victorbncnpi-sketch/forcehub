// api/_fluxo.js — Estudo 2: força compradora x vendedora do Ibovespa, a partir
// das barras de 5 minutos do pregão. Prefixo "_": não vira rota própria (é
// servido por /api/market?kind=fluxo).
//
// A IDEIA: num dia, somar a amplitude (máxima − mínima) das barras de 5 min que
// fecharam ACIMA da abertura (compradoras) e das que fecharam ABAIXO
// (vendedoras). O lado com mais amplitude foi quem "andou" mais o preço no dia.
// Barras sem corpo (fechamento = abertura) ficam de fora das duas somas.
//
// FONTE: brapi /api/quote/^BVSP?interval=5m (plano Pro). A brapi só serve o
// intradiário dos últimos ~7 dias — por isso guardamos o resumo de cada pregão
// no Redis e a série cresce dia a dia (a cron roda 13h30 e 19h30 de Brasília).
// Os futuros (WIN/WDO) não têm intradiário na brapi; por ora o estudo é só do
// índice à vista.
//
// O QUE FICA GUARDADO por pregão (nada de barra a barra — cabe anos numa chave):
//   n/na/nb/nn  nº de barras: total, compradoras, vendedoras, neutras
//   aa/ab/an    soma das amplitudes (pts) de cada grupo
//   ca/cb       soma dos corpos (|fechamento − abertura|) das compradoras/vendedoras
//   o/h/l/c     abertura, máxima, mínima e fechamento do dia (pelas barras)
//   ini/fim     horário da primeira e da última barra
//   jan         janelas de 30 min: { "10:00": [aa, ab], ... }
//
// REGRA DE ESCRITA: um dia só é gravado depois de fechado (dia anterior, ou hoje
// a partir das 18h). Antes disso ele vai para `parcial`, que a tela mostra como
// "em andamento" e não entra nas estatísticas. Um dia já gravado só é regravado
// por uma leitura com pelo menos o mesmo número de barras — nunca encolhe.
import { getRedis } from "./_redis";

const BRAPI_TOKEN = process.env.BRAPI_TOKEN || "";
export const KEY = "forcehub:estudos:fluxo-ibov";
const MAX_DIAS = 500;                   // ~2 anos de pregões
const FRESH_MS = 20 * 60 * 1000;        // recoleta no máximo a cada 20 min
const REFRESH_MIN_MS = 60 * 1000;       // "Atualizar" manual: no máximo 1x/min
export const FECHADO_APOS = "18:00";    // a partir daqui o pregão de hoje conta como fechado
export const JANELA_MIN = 30;           // largura das janelas do mapa por horário
export const SALTO_MAX = 0.03;          // barra de 5 min com amplitude > 3% do preço = dado ruim
export const MIN_BARRAS = 24;           // dia fechado com menos de 2h de barras não é gravado
const RANGES = ["7d", "5d", "2d", "1d"]; // do mais longo ao mais curto que a fonte aceitar

const r2 = (v) => Math.round(v * 100) / 100;

// Data e hora de Brasília de um instante (segundos, ms ou ISO).
const FMT = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
export function horaBRT(t) {
  let ms = null;
  if (typeof t === "number" && isFinite(t)) ms = t > 1e12 ? t : t * 1000;
  else if (typeof t === "string" && t) { const n = Number(t); ms = isFinite(n) ? (n > 1e12 ? n : n * 1000) : Date.parse(t); }
  else if (t instanceof Date) ms = t.getTime();
  if (ms == null || !isFinite(ms)) return null;
  const p = {};
  for (const x of FMT.formatToParts(new Date(ms))) p[x.type] = x.value;
  return { ms, data: `${p.year}-${p.month}-${p.day}`, hhmm: `${p.hour}:${p.minute}` };
}

// Início da janela de 30 min de um horário "HH:MM".
export function janelaDe(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  const ini = Math.floor((h * 60 + m) / JANELA_MIN) * JANELA_MIN;
  return String(Math.floor(ini / 60)).padStart(2, "0") + ":" + String(ini % 60).padStart(2, "0");
}

// Barras cruas da brapi -> barras válidas com data/hora de Brasília, sem
// duplicatas, em ordem. Descarta barras incompletas e saltos absurdos.
export function normalizarBarras(hist) {
  const vistos = new Map();
  for (const b of (Array.isArray(hist) ? hist : [])) {
    if (!b) continue;
    const o = Number(b.open), h = Number(b.high), l = Number(b.low), c = Number(b.close);
    if (![o, h, l, c].every(v => isFinite(v) && v > 0)) continue;
    if (h < l || (h - l) / c > SALTO_MAX) continue;
    const q = horaBRT(b.date);
    if (!q) continue;
    vistos.set(q.ms, { ms: q.ms, data: q.data, hhmm: q.hhmm, o, h, l, c });
  }
  return [...vistos.values()].sort((a, b) => a.ms - b.ms);
}

// Resumo de um pregão a partir das barras dele (já em ordem).
export function resumoDoDia(barras) {
  const r = { n: 0, na: 0, nb: 0, nn: 0, aa: 0, ab: 0, an: 0, ca: 0, cb: 0, o: null, h: null, l: null, c: null, ini: null, fim: null, jan: {} };
  for (const b of barras) {
    const amp = b.h - b.l;
    const j = r.jan[janelaDe(b.hhmm)] || (r.jan[janelaDe(b.hhmm)] = [0, 0]);
    r.n++;
    if (b.c > b.o) { r.na++; r.aa += amp; r.ca += b.c - b.o; j[0] += amp; }
    else if (b.c < b.o) { r.nb++; r.ab += amp; r.cb += b.o - b.c; j[1] += amp; }
    else { r.nn++; r.an += amp; }
    if (r.o == null) { r.o = b.o; r.ini = b.hhmm; }
    r.c = b.c; r.fim = b.hhmm;
    r.h = r.h == null ? b.h : Math.max(r.h, b.h);
    r.l = r.l == null ? b.l : Math.min(r.l, b.l);
  }
  for (const k of ["aa", "ab", "an", "ca", "cb", "o", "h", "l", "c"]) if (r[k] != null) r[k] = r2(r[k]);
  for (const k of Object.keys(r.jan)) r.jan[k] = r.jan[k].map(r2);
  return r;
}

export function agruparPorDia(barras) {
  const dias = {};
  for (const b of barras) (dias[b.data] || (dias[b.data] = [])).push(b);
  return dias;
}

async function buscarBarras5m() {
  if (!BRAPI_TOKEN) throw new Error("BRAPI_TOKEN ausente");
  let ultimoErro = null;
  for (const range of RANGES) {
    try {
      const r = await fetch(`https://brapi.dev/api/quote/%5EBVSP?range=${range}&interval=5m&token=${BRAPI_TOKEN}`, { headers: { accept: "application/json" } });
      if (!r.ok) { ultimoErro = new Error("brapi " + r.status + " (range " + range + ")"); continue; }
      const j = await r.json();
      const barras = normalizarBarras(j && j.results && j.results[0] && j.results[0].historicalDataPrice);
      if (barras.length) return { barras, range };
      ultimoErro = new Error("brapi sem barras de 5 min (range " + range + ")");
    } catch (e) { ultimoErro = e; }
  }
  throw ultimoErro || new Error("brapi indisponível");
}

async function ler(redis) {
  try { const s = await redis.get(KEY); if (s && typeof s === "object") return { dias: s.dias || {}, parcial: s.parcial || null, updatedAt: s.updatedAt || 0, tentativa: s.tentativa || 0 }; }
  catch (_) {}
  return { dias: {}, parcial: null, updatedAt: 0, tentativa: 0 };
}

// Junta as barras recém-baixadas ao acumulado. Função pura (testável): muda
// `store` e devolve o que fez.
export function incorporar(store, barras, agora = new Date()) {
  const q = horaBRT(agora);
  const hoje = q.data, fechouHoje = q.hhmm >= FECHADO_APOS;
  const porDia = agruparPorDia(barras);
  const datas = Object.keys(porDia).sort();
  const out = { novos: 0, regravados: 0, ignorados: [] };
  let parcial = null;
  datas.forEach((data, i) => {
    if (data > hoje) return;                                  // relógio da fonte adiantado
    const res = resumoDoDia(porDia[data]);
    if (data === hoje && !fechouHoje) { parcial = { date: data, ...res }; return; }
    // O dia mais antigo da resposta pode vir cortado pelo começo da janela da
    // fonte (ex.: "últimos 7 dias" contados a partir de agora).
    if (i === 0 && datas.length > 1 && res.ini > "10:15" && !store.dias[data]) { out.ignorados.push(data + ": começo cortado"); return; }
    if (res.n < MIN_BARRAS) { out.ignorados.push(data + ": só " + res.n + " barras"); return; }
    const atual = store.dias[data];
    if (!atual) { store.dias[data] = res; out.novos++; }
    else if (res.n >= (atual.n || 0)) { store.dias[data] = res; out.regravados++; }
  });
  // O parcial guardado só vale enquanto for o de hoje e o dia não tiver fechado.
  store.parcial = parcial || (store.parcial && store.parcial.date === hoje && !fechouHoje && !store.dias[hoje] ? store.parcial : null);
  const todas = Object.keys(store.dias).sort();
  if (todas.length > MAX_DIAS) for (const d of todas.slice(0, todas.length - MAX_DIAS)) delete store.dias[d];
  return out;
}

// Coleta e grava. Chamada pela cron e sob demanda pela tela.
export async function coletarFluxo(redis, { force = false, agora = new Date() } = {}) {
  if (!redis) return { ok: false, error: "sem redis" };
  const store = await ler(redis);
  const desde = Date.now() - Math.max(store.updatedAt, store.tentativa);
  if (!force && (store.updatedAt || store.tentativa) && desde < FRESH_MS) return { ok: true, cached: true, dias: Object.keys(store.dias).length };
  if (force === "manual" && desde < REFRESH_MIN_MS) return { ok: true, cached: true, dias: Object.keys(store.dias).length };
  let lote;
  try { lote = await buscarBarras5m(); }
  catch (e) {
    // Marca a tentativa para não martelar a fonte a cada abertura da tela.
    try { await redis.set(KEY, { ...store, tentativa: Date.now() }); } catch (_) {}
    return { ok: false, error: String(e && e.message || e), dias: Object.keys(store.dias).length };
  }
  const feito = incorporar(store, lote.barras, agora);
  store.updatedAt = Date.now();
  try { await redis.set(KEY, store); } catch (e) { return { ok: false, error: "redis: " + (e && e.message || e) }; }
  return { ok: true, range: lote.range, barras: lote.barras.length, dias: Object.keys(store.dias).length, ...feito };
}

// GET /api/market?kind=fluxo[&refresh=1]
export default async function handler(req, res) {
  const redis = getRedis();
  if (!redis) return res.status(503).json({ ok: false, error: "Banco não configurado." });
  let coleta = null;
  try { coleta = await coletarFluxo(redis, { force: req.query && req.query.refresh === "1" ? "manual" : false }); }
  catch (e) { coleta = { ok: false, error: String(e && e.message || e) }; }
  const store = await ler(redis);
  const dias = Object.keys(store.dias).sort().map(d => ({ date: d, ...store.dias[d] }));
  return res.status(200).json({ ok: true, dias, parcial: store.parcial, updatedAt: store.updatedAt, coleta });
}
