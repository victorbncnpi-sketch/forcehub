// api/_cron.js — Varredura periódica (acionada pela cron da Vercel via
// /api/posicoes?cron=1). Prefixo "_": não vira rota própria (economiza função).
//
// Percorre, sem depender de ninguém com a tela aberta:
//   1) as recomendações compartilhadas  -> gatilho/expiração/encerramento;
//   2) as posições aceitas de cada usuário -> idem;
//   3) a carteira própria de cada usuário  -> marcação EOD das opções +
//      encerramento automático por alvo/stop (ações e opções);
//   4) os Estudos (amplitude e compradores x vendedores do IBOV);
//   5) o Fechamento do dia do Panorama     -> gerado uma vez por pregão.
//
// A detecção reaproveita as MESMAS funções usadas no GET das telas, cada uma com
// sua trava por escopo — então cron e navegação cooperam (nada roda em dobro).
import { runGatilho } from "./_gatilho";
import { runOptionMarks, runOwnAutoClose } from "./_options";
import { coletarAmplitude } from "./_estudos";
import { coletarFluxo } from "./_fluxo";
import { getUsers } from "./_auth";
import { obterFechamento } from "./_fechamento";

const CART_KEY = "forcehub:carteira";
const keyRec = (u) => "forcehub:positions:" + u;
const keyOwn = (u) => "forcehub:portfolio:" + u;
const asArr = (d) => Array.isArray(d) ? d : (Array.isArray(d && d.posicoes) ? d.posicoes : []);

export async function cronSweep(redis) {
  const out = { recs: false, users: 0, pos: 0, own: 0, errors: [] };
  if (!redis) return out;

  // 1) Recomendações compartilhadas (carteira do analista).
  try {
    const cart = (await redis.get(CART_KEY)) || {};
    const recs = Array.isArray(cart.recomendacoes) ? cart.recomendacoes : [];
    if (recs.length && await runGatilho({ redis, items: recs, scope: "carteira", kind: "rec" })) {
      await redis.set(CART_KEY, { ...cart, recomendacoes: recs });
      out.recs = true;
    }
  } catch (e) { out.errors.push("recs:" + (e && e.message || e)); }

  // 2/3) Por usuário: posições aceitas + carteira própria.
  let users = {};
  try { users = await getUsers(); } catch (e) { out.errors.push("users:" + (e && e.message || e)); }
  for (const u of Object.keys(users)) {
    out.users++;
    // Posições aceitas das recomendações.
    try {
      const pos = asArr(await redis.get(keyRec(u)));
      if (pos.length && await runGatilho({ redis, items: pos, scope: "pos:" + u, kind: "pos" })) {
        await redis.set(keyRec(u), pos);
        out.pos++;
      }
    } catch (e) { out.errors.push("pos:" + u); }
    // Carteira própria (ações + opções).
    try {
      const own = asArr(await redis.get(keyOwn(u)));
      if (own.length) {
        let ch = false;
        if (await runOptionMarks({ redis, items: own, scope: "own:" + u })) ch = true;
        if (await runOwnAutoClose({ redis, items: own, scope: "own:" + u })) ch = true;
        if (ch) { await redis.set(keyOwn(u), own); out.own++; }
      }
    } catch (e) { out.errors.push("own:" + u); }
  }

  // 4) Estudos: depois das varreduras de posições (dependem de fonte externa),
  // mas ANTES do Fechamento — a geração com IA é o passo mais lento e não pode
  // impedir que o pregão do dia seja guardado (cada coleta tem seu próprio
  // limite de tempo).
  //   • Amplitude (WIN x IBOV): acrescenta o pregão do dia à série histórica —
  //     é o que a faz atravessar as rolagens de contrato (ver _estudos.js).
  //   • Força compradora x vendedora do IBOV (barras de 5 min): a fonte só
  //     guarda ~7 dias de intradiário, então o resumo de cada pregão é gravado
  //     aqui. A cron das 13h30 deixa o dia como parcial; a das 19h30 grava o
  //     dia fechado (e recupera qualquer dia perdido da última semana).
  try { out.estudos = await coletarAmplitude(redis, { force: true }); }
  catch (e) { out.errors.push("estudos:" + (e && e.message || e)); }
  try {
    const f = await coletarFluxo(redis, { force: true });
    delete f.estado;
    out.fluxo = f;
    if (f.ok === false) out.errors.push("fluxo:" + f.error);
  } catch (e) { out.errors.push("fluxo:" + (e && e.message || e)); }

  // 5) Fechamento do dia. Por último: é o passo mais lento (IA com busca) e não
  // pode atrasar as varreduras acima. Na cron do meio do dia não faz nada — com
  // o pregão aberto, obterFechamento só devolve o fechamento anterior.
  try {
    const f = await obterFechamento(redis);
    out.fechamento = f.fechamento ? { data: f.fechamento.data, completo: !!f.fechamento.completo } : null;
    if (f.erro) out.errors.push("fechamento:" + f.erro);
  } catch (e) { out.errors.push("fechamento:" + (e && e.message || e)); }

  return out;
}
