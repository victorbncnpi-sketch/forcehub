// api/_notificacoes.js — Notificações da equipe (super admin e moderadores).
// Prefixo "_": não vira rota própria; é servido por /api/users?fn=notif
// (rewrite /api/notificacoes).
//
// QUEM RECEBE: toda conta de equipe (isStaff), menos quem fez a ação. Cada
// pessoa tem a sua caixa — lida/não lida/apagada é individual.
//
// ARMAZENAMENTO: um hash por pessoa (KEY(user)), um campo por notificação.
// Gravar e apagar mexem só nos campos envolvidos, então uma notificação nova
// chegando enquanto alguém marca outras como lidas não apaga nada.
//
// AGRUPAMENTO: o id é determinístico por assunto (ex.: "envio:ana:2026-12-05").
// Se o aluno reenvia o mesmo dia, a notificação existente é atualizada (texto
// novo, volta a "não lida" e sobe para o topo) em vez de criar outra.
import { getSession, isStaff, getUsers } from "./_auth";
import { getRedis } from "./_redis";

export const KEY = (u) => "forcehub:notif:" + u;
export const MAX_POR_PESSOA = 300;     // as mais antigas saem
const MAX_IDS = 500;

const txt = (v, n) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, n);
const parse = (v) => { if (v && typeof v === "object") return v; try { return JSON.parse(v); } catch (_) { return null; } };

// Cria/atualiza uma notificação para toda a equipe (menos o autor). Nunca lança:
// uma falha aqui não pode impedir a ação do aluno que a gerou.
//   n: { id, tipo, aluno, nome, titulo, texto, link: { tipo, user, envioId? } }
export async function notificar(redis, n, { autor = null } = {}) {
  try {
    if (!redis || !n || !n.id) return 0;
    const users = await getUsers();
    const destinos = Object.values(users || {}).filter(u => u && u.user && isStaff(u.role) && u.user !== autor).map(u => u.user);
    const item = {
      id: txt(n.id, 120), tipo: txt(n.tipo, 30), aluno: txt(n.aluno, 40), nome: txt(n.nome, 80),
      titulo: txt(n.titulo, 140), texto: txt(n.texto, 400),
      link: n.link && typeof n.link === "object" ? { tipo: txt(n.link.tipo, 12), user: txt(n.link.user, 40), ...(n.link.envioId ? { envioId: txt(n.link.envioId, 24) } : {}) } : null,
      ts: Date.now(), lida: false,
    };
    await Promise.all(destinos.map(d => redis.hset(KEY(d), { [item.id]: item }).catch(() => null)));
    return destinos.length;
  } catch (_) { return 0; }
}

async function lerCaixa(redis, user) {
  const h = (await redis.hgetall(KEY(user))) || {};
  const itens = Object.values(h).map(parse).filter(x => x && x.id).sort((a, b) => (b.ts || 0) - (a.ts || 0));
  // Poda na leitura: guarda só as MAX_POR_PESSOA mais recentes.
  if (itens.length > MAX_POR_PESSOA) {
    const fora = itens.splice(MAX_POR_PESSOA);
    try { await redis.hdel(KEY(user), ...fora.map(x => x.id)); } catch (_) {}
  }
  return itens;
}

// GET  /api/notificacoes[?resumo=1]  -> { ok, itens, naoLidas }  (resumo: só a contagem)
// POST /api/notificacoes { action: "lida"|"naolida"|"apagar", ids: [...] } | { action, todas: true }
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
      const itens = await lerCaixa(redis, eu);
      const naoLidas = itens.filter(x => !x.lida).length;
      if (req.query && req.query.resumo === "1") return res.status(200).json({ ok: true, naoLidas, ultima: itens[0] ? itens[0].ts : null });
      return res.status(200).json({ ok: true, itens, naoLidas });
    }
    if (req.method !== "POST") return res.status(405).json({ ok: false, error: "Método não permitido" });

    let body = req.body;
    if (typeof body === "string") { try { body = JSON.parse(body); } catch (_) { body = {}; } }
    body = body && typeof body === "object" ? body : {};
    const action = txt(body.action, 12);
    if (!["lida", "naolida", "apagar"].includes(action)) return res.status(400).json({ ok: false, error: "Ação inválida." });

    const itens = await lerCaixa(redis, eu);
    let alvo;
    if (body.todas === true) alvo = itens;
    else {
      if (!Array.isArray(body.ids) || !body.ids.length) return res.status(400).json({ ok: false, error: "Nenhuma notificação selecionada." });
      const ids = new Set(body.ids.slice(0, MAX_IDS).map(x => txt(x, 120)));
      alvo = itens.filter(x => ids.has(x.id));
    }
    if (action === "apagar") {
      if (alvo.length) await redis.hdel(KEY(eu), ...alvo.map(x => x.id));
    } else {
      const lida = action === "lida";
      const mudar = alvo.filter(x => !!x.lida !== lida);
      if (mudar.length) await redis.hset(KEY(eu), Object.fromEntries(mudar.map(x => [x.id, { ...x, lida }])));
    }
    const depois = await lerCaixa(redis, eu);
    return res.status(200).json({ ok: true, alterados: alvo.length, itens: depois, naoLidas: depois.filter(x => !x.lida).length });
  } catch (e) {
    return res.status(500).json({ ok: false, error: e.message });
  }
}
