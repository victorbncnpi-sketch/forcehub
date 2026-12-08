import { secao, ta, eq, ehVerdade, ehFalso, contem, resumo, fakeRedis, chamar } from "./runner.mjs";
import personal from "../api/personal";
import usersHandler from "../api/users";
import notifHandler, { KEY, KEY_LIDAS, notificar, MAX_POR_PESSOA } from "../api/_notificacoes";
import { readFileSync } from "node:fs";

const ALUNO = { user: "andre.gain", name: "André Gain", role: "client", perms: ["personal"] };
const MENTOR = { user: "victor", name: "Victor", role: "superadmin", perms: [] };
const MOD = { user: "mod1", name: "Mod", role: "moderator", perms: [] };
const CLI = { user: "cliente1", name: "Cliente", role: "client", perms: ["panorama"] };
const USERS = { "andre.gain": ALUNO, victor: MENTOR, mod1: MOD, cliente1: CLI };
const PLANO = { vigenciaInicio: "2026-09-01", ativo: "WIN", valorPonto: 0.2, pontosAlvo: 150, pontosStop: 100,
  contratos: 2, ganhoDiarioAlvo: 120, prejuizoDiarioLimite: 80, metaMensal: 2000, diasPrevistosOperando: 20,
  horaInicio: "09:15", horaFim: "17:00", setups: ["Rompimento"], operacoesDia: 4, winRateAlvo: 55 };

async function ambiente() {
  const redis = fakeRedis();
  const users = JSON.parse(JSON.stringify(USERS));
  await chamar(personal, { method: "POST", session: MENTOR, users, redis, query: { user: "andre.gain" },
    body: { action: "ciclo", nome: "André Gain", inicio: "2026-09-01", diasPrevistos: 30, plano: PLANO } });
  return { redis, users };
}
const pt = (ctx, session, body, query = {}) => chamar(personal, { method: "POST", session, users: ctx.users, redis: ctx.redis, query, body });
const caixa = async (ctx, session, query = {}) => (await chamar(notifHandler, { method: "GET", session, users: ctx.users, redis: ctx.redis, query })).body;
const acao = (ctx, session, body) => chamar(notifHandler, { method: "POST", session, users: ctx.users, redis: ctx.redis, body });
const OPS = [{ hora: "10:00", resultado: 60, setup: "Rompimento" }, { hora: "11:00", resultado: -20, setup: "Rompimento" }];

secao("notificações — o que o aluno faz no Personal Trader");
await ta("aluno envia um pregão: victor e moderadores recebem; aluno e clientes não", async () => {
  const ctx = await ambiente();
  const r = await pt(ctx, ALUNO, { action: "envio", data: "2026-09-10", resumo: "Dia bom, segurei o stop.", emocional: 4, operacoes: OPS });
  eq(r.status, 200);
  const v = await caixa(ctx, MENTOR), m = await caixa(ctx, MOD);
  eq([v.itens.length, m.itens.length, v.naoLidas], [1, 1, 1]);
  const n = v.itens[0];
  eq(n.titulo, "André Gain enviou o pregão de 10/09");
  contem(n.texto, "2 operações"); contem(n.texto, "humor 🙂 bom"); contem(n.texto, "“Dia bom, segurei o stop.”");
  eq(n.link, { tipo: "analise", user: "andre.gain", envioId: r.body.envio.id });
  eq(await ctx.redis.hgetall(KEY("andre.gain")), null, "o aluno não recebe");
  eq(await ctx.redis.hgetall(KEY("cliente1")), null, "cliente comum não recebe");
});
await ta("reenviar o mesmo dia ATUALIZA a notificação (não duplica) e ela volta a 'não lida'", async () => {
  const ctx = await ambiente();
  await pt(ctx, ALUNO, { action: "envio", data: "2026-09-10", resumo: "v1", operacoes: OPS });
  const id = (await caixa(ctx, MENTOR)).itens[0].id;
  await acao(ctx, MENTOR, { action: "lida", ids: [id] });
  await pt(ctx, ALUNO, { action: "envio", data: "2026-09-10", resumo: "v2 corrigido", operacoes: OPS });
  const v = await caixa(ctx, MENTOR);
  eq(v.itens.length, 1);
  eq(v.itens[0].titulo, "André Gain atualizou o pregão de 10/09");
  ehFalso(v.itens[0].lida); contem(v.itens[0].texto, "v2 corrigido");
});
await ta("quando o mentor envia/age em nome do aluno, ninguém é notificado", async () => {
  const ctx = await ambiente();
  await pt(ctx, MENTOR, { action: "envio", data: "2026-09-10", resumo: "lançado pelo mentor", operacoes: OPS }, { user: "andre.gain" });
  eq((await caixa(ctx, MENTOR)).itens.length, 0);
  eq((await caixa(ctx, MOD)).itens.length, 0);
});
await ta("resposta (réplica) ao feedback notifica; só marcar como lido, não", async () => {
  const ctx = await ambiente();
  const e1 = (await pt(ctx, ALUNO, { action: "envio", data: "2026-09-10", resumo: "dia", operacoes: OPS })).body.envio;
  const e2 = (await pt(ctx, ALUNO, { action: "envio", data: "2026-09-11", resumo: "dia", operacoes: OPS })).body.envio;
  ehVerdade(e1.id !== e2.id, "envios distintos têm ids distintos (mesmo no mesmo milissegundo)");
  for (const e of [e1, e2]) await pt(ctx, MENTOR, { action: "feedback", envioId: e.id, feedback: { geral: "Bom controle." } }, { user: "andre.gain" });
  await acao(ctx, MENTOR, { action: "apagar", todas: true });
  await pt(ctx, ALUNO, { action: "lido", envioId: e2.id });
  eq((await caixa(ctx, MENTOR)).itens.length, 0, "só leu: sem notificação");
  await pt(ctx, ALUNO, { action: "lido", envioId: e1.id, replica: "Naquela entrada das 11h, eu deveria ter esperado o pullback?" });
  const v = await caixa(ctx, MENTOR);
  eq(v.itens.length, 1);
  eq(v.itens[0].titulo, "André Gain respondeu ao feedback de 10/09");
  contem(v.itens[0].texto, "pullback");
  eq(v.itens[0].link.tipo, "analise");
});
await ta("depois de lido, uma nova 'réplica' pela API não sobrescreve nem re-notifica", async () => {
  const ctx = await ambiente();
  const e = (await pt(ctx, ALUNO, { action: "envio", data: "2026-09-10", resumo: "dia", operacoes: OPS })).body.envio;
  await pt(ctx, MENTOR, { action: "feedback", envioId: e.id, feedback: { geral: "Ok." } }, { user: "andre.gain" });
  await pt(ctx, ALUNO, { action: "lido", envioId: e.id, replica: "primeira pergunta" });
  await acao(ctx, MENTOR, { action: "lida", todas: true });
  await pt(ctx, ALUNO, { action: "lido", envioId: e.id, replica: "spam" });
  eq((await caixa(ctx, MENTOR)).naoLidas, 0);
  const j = (await chamar(personal, { method: "GET", session: MENTOR, users: ctx.users, redis: ctx.redis, query: { user: "andre.gain" } })).body;
  eq(j.envios.find(x => x.id === e.id).feedback.replica, "primeira pergunta");
});
await ta("equipe com acesso vencido não recebe", async () => {
  const ctx = await ambiente();
  ctx.users.mod1.expiry = "2020-01-01";
  await pt(ctx, ALUNO, { action: "envio", data: "2026-09-10", resumo: "dia", operacoes: OPS });
  eq(await ctx.redis.hgetall(KEY("mod1")), null);
  eq((await caixa(ctx, MENTOR)).itens.length, 1);
});
await ta("remover o envio: a mesma notificação do dia passa a dizer que ele saiu e leva à ficha", async () => {
  const ctx = await ambiente();
  const e = (await pt(ctx, ALUNO, { action: "envio", data: "2026-09-10", resumo: "dia", operacoes: OPS })).body.envio;
  await pt(ctx, ALUNO, { action: "remover-envio", envioId: e.id });
  const v = await caixa(ctx, MENTOR);
  eq(v.itens.length, 1);
  eq([v.itens[0].tipo, v.itens[0].titulo, v.itens[0].link], ["remocao", "André Gain removeu o envio de 10/09", { tipo: "ficha", user: "andre.gain" }]);
});
await ta("falha ao notificar NÃO impede o envio do aluno", async () => {
  const ctx = await ambiente();
  const quebrado = { ...ctx.redis, hset: async () => { throw new Error("redis fora"); } };
  const r = await chamar(personal, { method: "POST", session: ALUNO, users: ctx.users, redis: quebrado, body: { action: "envio", data: "2026-09-10", resumo: "dia", operacoes: OPS } });
  eq(r.status, 200);
});

secao("notificações — caixa de cada pessoa");
async function comCinco() {
  const ctx = await ambiente();
  for (let i = 1; i <= 5; i++) await notificar(ctx.redis, { id: "n" + i, tipo: "envio", aluno: "andre.gain", nome: "André", titulo: "T" + i, link: { tipo: "ficha", user: "andre.gain" } });
  return ctx;
}
await ta("só a equipe acessa; cliente recebe 403 e sem sessão 401", async () => {
  const ctx = await comCinco();
  eq((await chamar(notifHandler, { method: "GET", session: CLI, users: ctx.users, redis: ctx.redis })).status, 403);
  eq((await chamar(notifHandler, { method: "GET", session: null, users: ctx.users, redis: ctx.redis })).status, 401);
});
await ta("lista da mais nova para a mais antiga; resumo devolve só a contagem", async () => {
  const ctx = await comCinco();
  const v = await caixa(ctx, MENTOR);
  eq(v.itens.map(x => x.id).length, 5); ehVerdade(v.itens[0].ts >= v.itens[4].ts);
  const r = await caixa(ctx, MENTOR, { resumo: "1" });
  eq(r.naoLidas, 5); ehFalso("itens" in r);
});
await ta("marcar como lida / não lida a seleção, e todas como lidas", async () => {
  const ctx = await comCinco();
  let r = (await acao(ctx, MENTOR, { action: "lida", ids: ["n1", "n2", "inexistente"] })).body;
  eq([r.alterados, r.naoLidas], [2, 3]);
  r = (await acao(ctx, MENTOR, { action: "naolida", ids: ["n2"] })).body;
  eq(r.naoLidas, 4);
  r = (await acao(ctx, MENTOR, { action: "lida", todas: true })).body;
  eq(r.naoLidas, 0);
});
await ta("cada pessoa tem a sua caixa: o que o victor lê/apaga não muda a do moderador", async () => {
  const ctx = await comCinco();
  await acao(ctx, MENTOR, { action: "lida", todas: true });
  await acao(ctx, MENTOR, { action: "apagar", ids: ["n1", "n2"] });
  eq((await caixa(ctx, MENTOR)).itens.length, 3);
  const m = await caixa(ctx, MOD);
  eq([m.itens.length, m.naoLidas], [5, 5]);
});
await ta("apagar uma, várias e todas", async () => {
  const ctx = await comCinco();
  eq((await acao(ctx, MENTOR, { action: "apagar", ids: ["n3"] })).body.itens.length, 4);
  eq((await acao(ctx, MENTOR, { action: "apagar", ids: ["n1", "n5"] })).body.itens.length, 2);
  eq((await acao(ctx, MENTOR, { action: "apagar", todas: true })).body.itens.length, 0);
});
await ta("marcar como lida não apaga um reenvio que chega no mesmo instante (leitura separada do conteúdo)", async () => {
  const ctx = await comCinco();
  const v0 = (await caixa(ctx, MENTOR)).itens.find(x => x.id === "n1");
  await new Promise(r => setTimeout(r, 5));
  await notificar(ctx.redis, { id: "n1", tipo: "envio-atualizado", aluno: "andre.gain", nome: "André", titulo: "ATUALIZADA", link: { tipo: "ficha", user: "andre.gain" } });
  // A tela ainda mostrava a versão antiga e pede "lida" com `ate` = o que ela viu.
  await acao(ctx, MENTOR, { action: "lida", ids: ["n1"], ate: v0.ts });
  const n1 = (await caixa(ctx, MENTOR)).itens.find(x => x.id === "n1");
  eq([n1.titulo, n1.lida], ["ATUALIZADA", false]);
});
await ta("lida e depois atualizada pelo aluno: volta a 'não lida' sozinha", async () => {
  const ctx = await comCinco();
  await acao(ctx, MENTOR, { action: "lida", ids: ["n2"] });
  await new Promise(r => setTimeout(r, 5));
  await notificar(ctx.redis, { id: "n2", tipo: "envio-atualizado", titulo: "nova versão", link: { tipo: "ficha", user: "andre.gain" } });
  const n2 = (await caixa(ctx, MENTOR)).itens.find(x => x.id === "n2");
  eq([n2.titulo, n2.lida], ["nova versão", false]);
});
await ta("'marcar todas' e 'excluir' com `ate` não atingem o que chegou depois", async () => {
  const ctx = await comCinco();
  const ate = (await caixa(ctx, MENTOR)).itens[0].ts;
  await new Promise(r => setTimeout(r, 5));
  await notificar(ctx.redis, { id: "nova", tipo: "envio", titulo: "chegou depois", link: { tipo: "ficha", user: "andre.gain" } });
  let r = (await acao(ctx, MENTOR, { action: "lida", todas: true, ate })).body;
  eq(r.naoLidas, 1, "a que chegou depois continua não lida");
  r = (await acao(ctx, MENTOR, { action: "apagar", todas: true, ate })).body;
  eq(r.itens.map(x => x.id), ["nova"]);
});
await ta("formato antigo (campo lida no conteúdo) continua sendo lido", async () => {
  const ctx = await ambiente();
  await ctx.redis.hset(KEY("victor"), { velha: { id: "velha", ts: 1000, lida: true, titulo: "antiga" } });
  const v = await caixa(ctx, MENTOR);
  eq([v.itens[0].lida, v.naoLidas], [true, 0]);
  eq((await acao(ctx, MENTOR, { action: "naolida", ids: ["velha"] })).body.naoLidas, 1);
});
await ta("conta excluída ou que deixa de ser da equipe perde a caixa (login reaproveitado não herda)", async () => {
  const ctx = await comCinco();
  const U = (body) => chamar(usersHandler, { method: "POST", session: MENTOR, users: ctx.users, redis: ctx.redis, body });
  await acao(ctx, MOD, { action: "lida", ids: ["n1"] });
  eq((await U({ action: "update", user: "mod1", role: "client" })).status, 200);
  eq([await ctx.redis.hgetall(KEY("mod1")), await ctx.redis.hgetall(KEY_LIDAS("mod1"))], [null, null]);
  ctx.users = globalThis.__USERS__;
  ctx.users.mod2 = { user: "mod2", name: "Mod 2", role: "moderator" };
  await notificar(ctx.redis, { id: "z", tipo: "envio", titulo: "t", link: { tipo: "ficha", user: "andre.gain" } });
  ehVerdade(await ctx.redis.hgetall(KEY("mod2")));
  eq((await U({ action: "delete", user: "mod2" })).status, 200);
  eq(await ctx.redis.hgetall(KEY("mod2")), null);
});
await ta("poda também na escrita: quem nunca abre o painel não acumula sem fim", async () => {
  const ctx = await ambiente();
  const muitas = {};
  for (let i = 0; i < MAX_POR_PESSOA + 25; i++) muitas["x" + i] = { id: "x" + i, ts: 1000 + i, titulo: "t" };
  await ctx.redis.hset(KEY("mod1"), muitas);
  await notificar(ctx.redis, { id: "nova", tipo: "envio", titulo: "t", link: { tipo: "ficha", user: "andre.gain" } });
  eq(await ctx.redis.hlen(KEY("mod1")), MAX_POR_PESSOA);
});
await ta("ação inválida ou sem seleção = 400", async () => {
  const ctx = await comCinco();
  eq((await acao(ctx, MENTOR, { action: "explodir", ids: ["n1"] })).status, 400);
  eq((await acao(ctx, MENTOR, { action: "lida", ids: [] })).status, 400);
});
await ta(`guarda no máximo ${MAX_POR_PESSOA} por pessoa (as mais antigas saem)`, async () => {
  const ctx = await ambiente();
  const muitas = {};
  for (let i = 0; i < MAX_POR_PESSOA + 20; i++) muitas["x" + i] = { id: "x" + i, ts: 1000 + i, lida: false, titulo: "t" };
  await ctx.redis.hset(KEY("victor"), muitas);
  const v = await caixa(ctx, MENTOR);
  eq(v.itens.length, MAX_POR_PESSOA); eq(v.itens[v.itens.length - 1].id, "x20");
  eq(Object.keys(await ctx.redis.hgetall(KEY("victor"))).length, MAX_POR_PESSOA, "podadas no banco também");
});
await ta("rota: /api/users?fn=notif e rewrite /api/notificacoes", async () => {
  const ctx = await comCinco();
  const r = await chamar(usersHandler, { method: "GET", session: MOD, users: ctx.users, redis: ctx.redis, query: { fn: "notif" } });
  eq([r.status, r.body.itens.length], [200, 5]);
  contem(readFileSync("vercel.json", "utf8"), '"/api/notificacoes", "destination": "/api/users?fn=notif"');
});

resumo();
