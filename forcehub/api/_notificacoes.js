// api/_notificacoes.js — Notificações da equipe (super admin e moderadores).
// Prefixo "_": não vira rota própria; é servido por /api/users?fn=notif
// (rewrite /api/notificacoes).
//
// QUEM RECEBE: toda conta de equipe (isStaff) com acesso em dia, menos quem
// fez a ação. Cada pessoa tem a sua caixa — lida/não lida/apagada é individual.
//
// ARMAZENAMENTO (por pessoa, dois hashes):
//   KEY(u)        id -> conteúdo da notificação { id, tipo, titulo, texto, link, ts, v }
//   KEY_LIDAS(u)  id -> a versão (v) que a pessoa leu ("" = não lida)
// Separar leitura de conteúdo evita corrida: marcar como lida nunca reescreve o
// conteúdo, então um reenvio do aluno chegando no mesmo instante não se perde.
// Cada gravação ganha uma versão única (v); a notificação está lida quando a
// versão lida é a versão atual — se o aluno atualizar depois, ela volta a "não
// lida" sozinha, sem depender de comparar horários.
//
// AGRUPAMENTO: o id é determinístico por assunto (ex.: "envio:ana:2026-12-05").
// Reenviar o mesmo dia atualiza a notificação existente em vez de criar outra.
//
// "ATÉ ONDE EU VI": as ações aceitam `ate` (o ts mais novo que a tela tinha).
// "Marcar todas como lidas" e "excluir" não atingem o que chegou depois disso.
import { getSession, isStaff, isExpired, getUsers } from "./_auth";
import { getRedis } from "./_redis";

export const KEY = (u) => "forcehub:notif:" + u;
export const KEY_LIDAS = (u) => "forcehub:notif-lidas:" + u;
export const MAX_POR_PESSOA = 300;     // as mais antigas saem
const FOLGA_PODA = 20;                 // poda na escrita só quando passa disso
const MAX_IDS = 500;

const txt = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
const parse = (v) => { if (v && typeof v === "object") return v; try { return JSON.parse(v); } catch (_) { return null; } };

async function podar(redis, user, itens) {
  const fora = itens.slice(MAX_POR_PESSOA).map(x => x.id);
  if (!fora.length) return;
  try { await redis.hdel(KEY(user), ...fora); await redis.hdel(KEY_LIDAS(user), ...fora); } catch (_) {}
}

// Cria/atualiza uma notificação para a equipe (menos o autor). Nunca lança:
// uma falha aqui não pode impedir a ação do aluno que a gerou.
//   n: { id, tipo, aluno, nome, titulo, texto, link: { tipo, user, envioId? } }
export async function notificar(redis, n, { autor = null } = {}) {
  try {
    if (!redis || !n || !n.id) return 0;
    const users = await getUsers();
    const destinos = Object.values(users || {})
      .filter(u => u && u.user && isStaff(u.role) && !isExpired(u) && u.user !== autor)
      .map(u => u.user);
    const item = {
      id: txt(n.id, 120), tipo: txt(n.tipo, 30), aluno: txt(n.aluno, 40), nome: txt(n.nome, 80),
      titulo: txt(n.titulo, 140), texto: txt(n.texto, 400),
      link: n.link && typeof n.link === "object" ? { tipo: txt(n.link.tipo, 12), user: txt(n.link.user, 40), ...(n.link.envioId ? { envioId: txt(n.link.envioId, 24) } : {}) } : null,
      ts: Date.now(),
      v: Date.now().toString(36) + Math.random().toString(36).slice(2, 8),
    };
    await Promise.all(destinos.map(async d => {
      try {
        await redis.hset(KEY(d), { [item.id]: item });
        // Poda também na escrita: quem nunca abre o painel não acumula sem fim.
        if ((await redis.hlen(KEY(d))) > MAX_POR_PESSOA + FOLGA_PODA) await podar(redis, d, await lerItens(redis, d));
      } catch (_) {}
    }));
    return destinos.length;
  } catch (_) { return 0; }
}

// Itens da caixa, do mais novo para o mais antigo, já com `lida`.
async function lerItens(redis, user) {
  const [h, l] = await Promise.all([redis.hgetall(KEY(user)), redis.hgetall(KEY_LIDAS(user))]);
  const lidas = l || {};
  return Object.values(h || {}).map(parse).filter(x => x && x.id).map(x => {
    const lidaV = lidas[x.id];
    const versao = x.v || String(x.ts || 0);
    // Sem registro de leitura: vale o campo antigo `lida` (1ª versão do formato).
    const lida = lidaV != null ? String(lidaV) === versao : x.lida === true;
    const { lida: _ignorar, ...resto } = x;
    return { ...resto, lida };
  }).sort((a, b) => (b.ts || 0) - (a.ts || 0));
}
async function lerCaixa(redis, user, { podarAgora = true } = {}) {
  const itens = await lerItens(redis, user);
  if (podarAgora && itens.length > MAX_POR_PESSOA) { await podar(redis, user, itens); itens.splice(MAX_POR_PESSOA); }
  return itens;
}

// Apaga a caixa inteira (conta excluída ou que deixou de ser da equipe).
export async function apagarCaixa(redis, user) {
  try { await redis.del(KEY(user)); await redis.del(KEY_LIDAS(user)); } catch (_) {}
}

// GET  /api/notificacoes[?resumo=1]  -> { ok, itens, naoLidas }  (resumo: só a contagem)
// POST /api/notificacoes { action: "lida"|"naolida"|"apagar", ids: [...] | todas: true, ate?: ts }
export default async function handler(req, res) {
  const redis = getRedis();
  if (!redis) return res.status(503).json({ ok: false, error: "Banco não configurado." });
  const sess = await getSession(req);
  if (!sess) return res.status(401).json({ ok: false, error: "Não autenticado." });
  if (!isStaff(sess.role)) return res.status(403).json({ ok: false, error: "Notificações são só da equipe." });
  const eu = sess.user;
  if (res.setHeader) res.setHeader("Cache-Control", "no-store");

  try {
    if (req.method === "GET") {
      const resumo = req.query && req.query.resumo === "1";
      const itens = await lerCaixa(redis, eu, { podarAgora: !resumo });
      const naoLidas = itens.slice(0, MAX_POR_PESSOA).filter(x => !x.lida).length;
      if (resumo) return res.status(200).json({ ok: true, naoLidas, ultima: itens[0] ? itens[0].ts : null });
      return res.status(200).json({ ok: true, itens, naoLidas });
    }
    if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Método não permitido" });

    let body = req.body;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch (_) { body = {}; } }
    body = body && typeof body === "object" ? body : {};
    const action = txt(body.action, 12);
    if (!["lida", "naolida", "apagar"].includes(action)) return res.status(400).json({ ok: false, error: "Ação inválida." });
    const ate = Number(body.ate) > 0 ? Number(body.ate) : Infinity;

    const itens = await lerCaixa(redis, eu);
    let alvo;
    if (body.todas === true) alvo = itens;
    else {
      if (!Array.isArray(body.ids) || !body.ids.length) return res.status(400).json({ ok: false, error: "Nenhuma notificação selecionada." });
      const ids = new Set(body.ids.slice(0, MAX_IDS).filter(x => typeof x === "string").map(x => txt(x, 120)));
      alvo = itens.filter(x => ids.has(x.id));
    }
    // Só o que a pessoa viu: o que chegou ou foi atualizado depois fica de fora.
    alvo = alvo.filter(x => (x.ts || 0) <= ate);

    if (action === "apagar") {
      if (alvo.length) { const ids = alvo.map(x => x.id); await redis.hdel(KEY(eu), ...ids); await redis.hdel(KEY_LIDAS(eu), ...ids); }
    } else {
      const lida = action === "lida";
      const mudar = alvo.filter(x => x.lida !== lida);
      // Lida: registra a versão lida. Não lida: "" (não bate com versão nenhuma).
      if (mudar.length) await redis.hset(KEY_LIDAS(eu), Object.fromEntries(mudar.map(x => [x.id, lida ? (x.v || String(x.ts || 0)) : ""])));
    }
    const depois = await lerCaixa(redis, eu);
    return res.status(200).json({ ok: true, alterados: alvo.length, itens: depois, naoLidas: depois.filter(x => !x.lida).length });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
}
