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
// e a série cresce dia a dia (a cron roda 13h30 e 19h30 de Brasília). O
// histórico NÃO pode ser refeito a partir da fonte: perder um dia é para sempre.
// Daí as regras de gravação abaixo, mais defensivas que as do Estudo 1.
//
// ARMAZENAMENTO (Redis):
//   KEY_DIAS  hash  data -> resumo do pregão. Cada coleta grava só os campos
//             (dias) que mudaram: nunca reescreve o histórico inteiro, então
//             uma leitura que falhe ou uma coleta concorrente não apagam dias.
//   KEY_META  { parcial, updatedAt, tentativa } — pequeno.
//   KEY_LOCK  trava de coleta (SET NX): uma coleta por vez (cron x telas).
//
// O resumo de cada pregão:
//   n/na/nb/nn  nº de barras: total, compradoras, vendedoras, neutras
//   aa/ab/an    soma das amplitudes (pts) de cada grupo
//   ca/cb       soma dos corpos (|fechamento − abertura|) das compradoras/vendedoras
//   o/h/l/c     abertura, máxima, mínima e fechamento do dia (pelas barras)
//   ini/fim     horário da primeira e da última barra
//   jan         janelas de 30 min: { "10:00": [aa, ab], ... }
//   abertura    o 1º candle do dia, À PARTE: { hhmm, o, h, l, c }
//   cAnt/dAnt   fechamento e data do pregão ANTERIOR, tirados da mesma resposta
//               contínua da fonte (garante que é mesmo o pregão anterior, e não
//               só o último dia que por acaso estava guardado)
//   incompleto  true quando faltam barras no começo ou no fim do pregão
//   v           versão da regra de cálculo (ver VERSAO)
//
// O 1º CANDLE FICA FORA DA CONTA. O Ibovespa abre calculado com os preços de
// fechamento da véspera e, nos primeiros minutos, "salta" para os preços do
// dia conforme as ações abrem: o 1º candle de 5 min engole o gap inteiro
// (às vezes milhares de pontos — 10x um candle normal) e decidiria o dia
// sozinho. Ele é guardado separado e a tela o mostra como "Abertura". As
// somas de compradores x vendedores medem só a disputa DURANTE o pregão.
// Só vale quando o dia tem o começo de verdade: na resposta da fonte ele vem
// depois de dados do pregão anterior (então nada foi cortado — vale também
// para pregão que abre tarde, como a Quarta-feira de Cinzas às 13h), ou, se é
// o dia mais antigo da resposta, a 1ª barra é até ABRE_ATE.
//
// REGRAS DE GRAVAÇÃO:
//   • Hoje só é gravado depois das 18h30 (o pregão fecha às 17h/18h e a fonte
//     tem atraso). Antes disso vai para `parcial`, que a tela mostra como "em
//     andamento" e não entra nas estatísticas.
//   • Um dia já gravado só é regravado por uma leitura com MAIS barras.
//   • Se a leitura do banco falhar, a coleta para sem gravar nada.
//   • A fonte tem de devolver barras de 5 min de verdade (checa o espaçamento);
//     se devolver diário ou outro intervalo, a coleta falha com aviso.
import { getRedis } from "./_redis";

const token = () => process.env.BRAPI_TOKEN || "";
export const KEY_DIAS = "forcehub:estudos:fluxo-ibov:dias";
export const KEY_META = "forcehub:estudos:fluxo-ibov:meta";
export const KEY_LOCK = "forcehub:estudos:fluxo-ibov:lock";
const KEY_ANTIGO = "forcehub:estudos:fluxo-ibov";  // formato da 1ª versão (um objeto só)
export const MAX_DIAS = 500;            // ~2 anos de pregões
const FRESH_MS = 20 * 60 * 1000;        // recoleta no máximo a cada 20 min
const REFRESH_MIN_MS = 60 * 1000;       // "Atualizar" manual: no máximo 1x/min
const LOCK_MS = 60 * 1000;
const TIMEOUT_MS = 8000;                // por requisição à brapi
const ORCAMENTO_MS = 20000;             // somando todas as tentativas de range
export const FECHADO_APOS = "18:30";    // a partir daqui o pregão de hoje conta como fechado
export const JANELA_MIN = 30;           // largura das janelas do mapa por horário
// Barra de 5 min com amplitude acima de 10% do preço = dado corrompido. (Com o
// circuit breaker da B3 parando o mercado nos 10%, uma barra real não chega lá;
// um limite menor cortaria justamente as barras dos dias de pânico.)
export const SALTO_MAX = 0.10;
// Versão do cálculo do resumo. Dias gravados com versão menor são recalculados
// quando a fonte ainda os tiver (janela de ~7 dias), mesmo sem barras novas.
//   1: 1ª versão · 2: 1º candle do dia separado como "abertura"
//   3: fechamento do pregão anterior (cAnt) e abertura tardia reconhecida
export const VERSAO = 3;
export const MIN_BARRAS = 24;           // dia fechado com menos de 2h de barras não é gravado
export const ABRE_ATE = "10:10";        // primeira barra depois disso = começo faltando
export const FECHA_DESDE = "16:45";     // última barra antes disso = fim faltando
// ...ou 20 min antes do fim dos outros pregões da mesma resposta (o horário de
// fechamento da B3 muda com o horário de verão americano: 17h ou 18h).
const FOLGA_FIM_MIN = 20;
const minutos = (hhmm) => { const [h, m] = String(hhmm).split(":").map(Number); return h * 60 + m; };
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

// As barras são mesmo de 5 min? Mediana do espaçamento entre barras seguidas
// do mesmo dia entre 4 e 6 min. (Diário dá 1 barra por dia: sem pares.)
export function saoDe5Min(barras) {
  const gaps = [];
  for (let i = 1; i < barras.length; i++) if (barras[i].data === barras[i - 1].data) gaps.push(barras[i].ms - barras[i - 1].ms);
  if (!gaps.length) return false;    // diário: nenhum par no mesmo dia
  gaps.sort((a, b) => a - b);
  const med = gaps[Math.floor(gaps.length / 2)];
  return med >= 240000 && med <= 360000;
}

// Resumo de um pregão a partir das barras dele (já em ordem). `inicioReal`:
// a fonte entregou o começo do dia (ver "O 1º CANDLE FICA FORA DA CONTA").
export function resumoDoDia(barras, { inicioReal = false } = {}) {
  const r = { v: VERSAO, n: 0, na: 0, nb: 0, nn: 0, aa: 0, ab: 0, an: 0, ca: 0, cb: 0, o: null, h: null, l: null, c: null, ini: null, fim: null, jan: {}, abertura: null };
  // Mesmo com uma barra só (hoje, logo após a abertura) ela é a abertura: o
  // gap não pode decidir "quem domina" o dia.
  const temAbertura = barras.length >= 1 && (inicioReal || barras[0].hhmm <= ABRE_ATE);
  barras.forEach((b, i) => {
    if (r.o == null) { r.o = b.o; r.ini = b.hhmm; }
    r.n++; r.c = b.c; r.fim = b.hhmm;
    r.h = r.h == null ? b.h : Math.max(r.h, b.h);
    r.l = r.l == null ? b.l : Math.min(r.l, b.l);
    if (i === 0 && temAbertura) { r.abertura = { hhmm: b.hhmm, o: r2(b.o), h: r2(b.h), l: r2(b.l), c: r2(b.c) }; return; }
    const amp = b.h - b.l;
    const k = janelaDe(b.hhmm);
    const j = r.jan[k] || (r.jan[k] = [0, 0]);
    if (b.c > b.o) { r.na++; r.aa += amp; r.ca += b.c - b.o; j[0] += amp; }
    else if (b.c < b.o) { r.nb++; r.ab += amp; r.cb += b.o - b.c; j[1] += amp; }
    else { r.nn++; r.an += amp; }
  });
  for (const k of ["aa", "ab", "an", "ca", "cb", "o", "h", "l", "c"]) if (r[k] != null) r[k] = r2(r[k]);
  for (const k of Object.keys(r.jan)) r.jan[k] = r.jan[k].map(r2);
  return r;
}

export function agruparPorDia(barras) {
  const dias = {};
  for (const b of barras) (dias[b.data] || (dias[b.data] = [])).push(b);
  return dias;
}

// Decide o que gravar a partir das barras recém-baixadas. Função pura: não muda
// `dias` (o que já está no banco); devolve `gravar` (data -> resumo) e o parcial.
export function incorporar(dias, parcialAtual, barras, agora = new Date()) {
  const q = horaBRT(agora);
  const hoje = q.data, fechouHoje = q.hhmm >= FECHADO_APOS;
  const porDia = agruparPorDia(barras);
  const datas = Object.keys(porDia).sort();
  // Um dia que vem DEPOIS de barras de outra data na mesma resposta tem o
  // começo garantido, e a última barra da data anterior é o fechamento do
  // pregão anterior.
  const resumos = {};
  datas.forEach((d, i) => {
    const ant = i > 0 ? porDia[datas[i - 1]] : null;
    const res = resumoDoDia(porDia[d], { inicioReal: !!ant });
    if (ant) { res.cAnt = r2(ant[ant.length - 1].c); res.dAnt = datas[i - 1]; }
    resumos[d] = res;
  });
  // O dia mais antigo da resposta pode vir cortado pelo começo da janela da
  // fonte ("últimos 7 dias" contados a partir de agora). Barras soltas de um
  // dia anterior não contam como "o mais antigo".
  const maisAntigo = datas.find(d => resumos[d].n >= MIN_BARRAS);
  // Horário de fim de referência: o mais tardio entre os pregões completos da resposta.
  const fimRef = datas.filter(d => resumos[d].n >= MIN_BARRAS && (d < hoje || fechouHoje)).reduce((m, d) => Math.max(m, minutos(resumos[d].fim)), 0);
  const out = { gravar: {}, parcial: null, novos: 0, regravados: 0, ignorados: [] };
  for (const data of datas) {
    if (data > hoje) continue;                                // relógio da fonte adiantado
    const res = resumos[data];
    if (data === hoje && !fechouHoje) { out.parcial = { date: data, ...res }; continue; }
    if (res.n < MIN_BARRAS) { out.ignorados.push(data + ": só " + res.n + " barras"); continue; }
    if (data === maisAntigo && res.ini > ABRE_ATE && !dias[data]) { out.ignorados.push(data + ": começo cortado pela janela da fonte"); continue; }
    if ((!res.dAnt && res.ini > ABRE_ATE) || res.fim < FECHA_DESDE || (fimRef && minutos(res.fim) < fimRef - FOLGA_FIM_MIN)) res.incompleto = true;
    const atual = dias[data];
    // Sem o pregão anterior nesta resposta: mantém o que já se sabia dele.
    if (res.cAnt == null && atual && atual.cAnt != null) { res.cAnt = atual.cAnt; res.dAnt = atual.dAnt; }
    if (!atual) { out.gravar[data] = res; out.novos++; }
    // Regrava com MAIS barras; ou com as mesmas, se o dia foi calculado por
    // uma regra mais antiga (ver VERSAO). Nunca com menos.
    else if (res.n > (atual.n || 0) || ((atual.v || 1) < VERSAO && res.n >= (atual.n || 0))) { out.gravar[data] = res; out.regravados++; }
  }
  // O parcial guardado só vale enquanto for o de hoje e o dia não tiver fechado.
  if (!out.parcial && parcialAtual && parcialAtual.date === hoje && !fechouHoje && !dias[hoje]) out.parcial = parcialAtual;
  return out;
}

async function buscarJson(url, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { headers: { accept: "application/json" }, signal: ctl.signal });
    if (!r.ok) throw new Error("brapi " + r.status);
    return await r.json();
  } catch (e) {
    throw (e && e.name === "AbortError") ? new Error("brapi não respondeu em " + Math.round(ms / 1000) + "s") : e;
  } finally { clearTimeout(t); }
}

async function buscarBarras5m() {
  if (!token()) throw new Error("BRAPI_TOKEN ausente");
  const fim = Date.now() + ORCAMENTO_MS;
  const erros = [];
  for (const range of RANGES) {
    const resta = fim - Date.now();
    if (resta < 1000) { erros.push("tempo esgotado"); break; }
    try {
      const j = await buscarJson(`https://brapi.dev/api/quote/%5EBVSP?range=${range}&interval=5m&token=${token()}`, Math.min(TIMEOUT_MS, resta));
      const barras = normalizarBarras(j && j.results && j.results[0] && j.results[0].historicalDataPrice);
      if (!barras.length) { erros.push(range + ": sem barras"); continue; }
      if (!saoDe5Min(barras)) { erros.push(range + ": barras não são de 5 min"); continue; }
      return { barras, range };
    } catch (e) { erros.push(range + ": " + (e && e.message || e)); }
  }
  throw new Error(erros.join(" · ") || "brapi indisponível");
}

// Lê o hash de dias. ERROS PROPAGAM: quem chama não pode confundir "falhou a
// leitura" com "não há nada guardado".
async function lerDias(redis) {
  const h = await redis.hgetall(KEY_DIAS);
  const dias = {};
  for (const [k, v] of Object.entries(h || {})) {
    const o = typeof v === "string" ? (() => { try { return JSON.parse(v); } catch (_) { return null; } })() : v;
    if (o && typeof o === "object" && /^\d{4}-\d{2}-\d{2}$/.test(k)) dias[k] = o;
  }
  return dias;
}
async function lerMeta(redis) {
  const m = await redis.get(KEY_META);
  return m && typeof m === "object" ? m : {};
}

// Traz os dias do formato antigo (um objeto só) para o hash, uma vez.
async function migrar(redis, dias) {
  const antigo = await redis.get(KEY_ANTIGO);
  if (!antigo || typeof antigo !== "object" || !antigo.dias) return 0;
  const gravar = {};
  for (const [d, v] of Object.entries(antigo.dias)) if (!dias[d] && v && typeof v === "object") { gravar[d] = v; dias[d] = v; }
  if (Object.keys(gravar).length) await redis.hset(KEY_DIAS, gravar);
  await redis.del(KEY_ANTIGO);
  return Object.keys(gravar).length;
}

// Coleta e grava. Chamada pela cron e sob demanda pela tela.
//   force: true (cron) ignora o frescor; "manual" (botão Atualizar) respeita 1 min.
// Devolve também `estado` ({ dias, meta }) para o endpoint não reler o banco.
export async function coletarFluxo(redis, { force = false, agora = new Date() } = {}) {
  if (!redis) return { ok: false, error: "sem redis" };
  let meta;
  try { meta = await lerMeta(redis); } catch (e) { return { ok: false, error: "leitura do banco falhou: " + (e && e.message || e) }; }
  const desde = Date.now() - Math.max(meta.updatedAt || 0, meta.tentativa || 0);
  if (!force && (meta.updatedAt || meta.tentativa) && desde < FRESH_MS) return { ok: true, cached: true, updatedAt: meta.updatedAt || null };
  if (force === "manual" && desde < REFRESH_MIN_MS) return { ok: true, cached: true, updatedAt: meta.updatedAt || null };

  const ficha = Date.now() + ":" + Math.random().toString(36).slice(2);
  let trava = null;
  try { trava = await redis.set(KEY_LOCK, ficha, { nx: true, px: LOCK_MS }); } catch (_) { trava = null; }
  if (!trava) return { ok: true, cached: true, emAndamento: true, updatedAt: meta.updatedAt || null };
  try {
    // Outra coleta pode ter terminado entre a 1ª leitura e a trava: relê.
    try { meta = await lerMeta(redis); } catch (e) { return { ok: false, error: "leitura do banco falhou: " + (e && e.message || e) }; }
    if (!force && meta.updatedAt && Date.now() - meta.updatedAt < FRESH_MS) return { ok: true, cached: true, updatedAt: meta.updatedAt };
    let dias;
    try { dias = await lerDias(redis); }
    catch (e) { return { ok: false, error: "leitura do banco falhou: " + (e && e.message || e) }; }
    let migrados = 0;
    try { migrados = await migrar(redis, dias); } catch (_) {}

    let lote;
    try { lote = await buscarBarras5m(); }
    catch (e) {
      // Só a marca da tentativa (evita martelar a fonte a cada abertura da tela).
      meta = { ...meta, tentativa: Date.now() };
      try { await redis.set(KEY_META, meta); } catch (_) {}
      return { ok: false, error: String(e && e.message || e), estado: { dias, meta } };
    }
    const feito = incorporar(dias, meta.parcial || null, lote.barras, agora);
    if (Object.keys(feito.gravar).length) {
      await redis.hset(KEY_DIAS, feito.gravar);
      Object.assign(dias, feito.gravar);
    }
    const todas = Object.keys(dias).sort();
    if (todas.length > MAX_DIAS) {
      const fora = todas.slice(0, todas.length - MAX_DIAS);
      try { await redis.hdel(KEY_DIAS, ...fora); for (const d of fora) delete dias[d]; } catch (_) {}
    }
    meta = { ...meta, parcial: feito.parcial, updatedAt: Date.now() };
    await redis.set(KEY_META, meta);
    return {
      ok: true, range: lote.range, barras: lote.barras.length, dias: Object.keys(dias).length,
      novos: feito.novos, regravados: feito.regravados, ignorados: feito.ignorados, migrados,
      updatedAt: meta.updatedAt, estado: { dias, meta },
    };
  } catch (e) {
    return { ok: false, error: String(e && e.message || e) };
  } finally {
    // Só libera a trava se ela ainda for desta coleta (pode ter expirado).
    try { if ((await redis.get(KEY_LOCK)) === ficha) await redis.del(KEY_LOCK); } catch (_) {}
  }
}

// GET /api/market?kind=fluxo[&refresh=1]  (público como o Estudo 1: dado de mercado)
export default async function handler(req, res) {
  const redis = getRedis();
  if (!redis) return res.status(503).json({ ok: false, error: "Banco não configurado." });
  const manual = req.query && req.query.refresh === "1";
  let coleta = null;
  try { coleta = await coletarFluxo(redis, { force: manual ? "manual" : false }); }
  catch (e) { coleta = { ok: false, error: String(e && e.message || e) }; }
  let estado = coleta && coleta.estado;
  if (coleta) delete coleta.estado;
  if (!estado) {
    try { estado = { dias: await lerDias(redis), meta: await lerMeta(redis) }; }
    catch (e) { return res.status(503).json({ ok: false, error: "Não foi possível ler a série agora. Tente de novo em instantes." }); }
  }
  const hoje = horaBRT(new Date()).data;
  const p = estado.meta.parcial;
  const dias = Object.keys(estado.dias).sort().map(d => ({ date: d, ...estado.dias[d] }));
  // Cache curto na CDN; nunca para o "Atualizar" nem para uma resposta com
  // falha da fonte (senão todos veriam o aviso de falha por minutos).
  if (res.setHeader) res.setHeader("Cache-Control", manual || (coleta && coleta.ok === false) ? "no-store" : "public, s-maxage=30, stale-while-revalidate=60");
  return res.status(200).json({
    ok: true, dias,
    // Parcial de outro dia (a coleta do fechamento falhou) não é "hoje, em andamento".
    parcial: p && p.date === hoje && !estado.dias[p.date] ? p : null,
    updatedAt: estado.meta.updatedAt || null, coleta,
  });
}
