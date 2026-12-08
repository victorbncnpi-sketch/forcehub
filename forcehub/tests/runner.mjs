// Mini runner: sem dependências, para rodar em qualquer container.
let ok = 0, fail = 0, grupo = "";
const falhas = [];
export const secao = (t) => { grupo = t; console.log("\n── " + t + " " + "─".repeat(Math.max(0, 62 - t.length))); };
export function t(nome, fn) {
  try { fn(); ok++; console.log("  ok   " + nome); }
  catch (e) { fail++; falhas.push(grupo + " › " + nome + "\n       " + e.message); console.log("  FALHA " + nome + "\n         " + e.message); }
}
export async function ta(nome, fn) {
  try { await fn(); ok++; console.log("  ok   " + nome); }
  catch (e) { fail++; falhas.push(grupo + " › " + nome + "\n       " + e.message); console.log("  FALHA " + nome + "\n         " + e.message); }
}
export const eq = (a, b, m) => { const A = JSON.stringify(a), B = JSON.stringify(b); if (A !== B) throw new Error((m ? m + ": " : "") + `esperado ${B}, veio ${A}`); };
export const ehVerdade = (v, m) => { if (!v) throw new Error(m || "esperado verdadeiro, veio " + JSON.stringify(v)); };
export const ehFalso = (v, m) => { if (v) throw new Error(m || "esperado falso, veio " + JSON.stringify(v)); };
export const contem = (s, sub, m) => { if (!String(s).includes(sub)) throw new Error((m||"") + ` esperava conter "${sub}" em "${s}"`); };
export const resumo = () => {
  console.log("\n" + "═".repeat(66));
  console.log(`  ${ok} passaram · ${fail} falharam`);
  if (fail) { console.log("\nFALHAS:"); falhas.forEach(f => console.log("  • " + f)); }
  console.log("═".repeat(66));
  return fail;
};
// Redis em memória com contagem de operações (para checar custo de leitura).
export function fakeRedis() {
  const db = new Map(); const stats = { get: 0, set: 0, del: 0 };
  return { _db: db, _stats: stats,
    get: async k => { stats.get++; return db.has(k) ? JSON.parse(db.get(k)) : null; },
    // Como o Upstash: "OK" quando grava; com { nx: true }, null se a chave já existe.
    set: async (k, v, o) => { stats.set++; if (o && o.nx && db.has(k)) return null; db.set(k, JSON.stringify(v)); return "OK"; },
    del: async k => { stats.del++; db.delete(k); },
    // Hash, como o Upstash: hset(k, {campo: valor}), hgetall -> objeto ou null.
    hset: async (k, obj) => { stats.set++; const h = db.has(k) ? JSON.parse(db.get(k)) : {}; Object.assign(h, JSON.parse(JSON.stringify(obj))); db.set(k, JSON.stringify(h)); return Object.keys(obj).length; },
    hgetall: async k => { stats.get++; if (!db.has(k)) return null; const h = JSON.parse(db.get(k)); return Object.keys(h).length ? h : null; },
    hlen: async k => { if (!db.has(k)) return 0; return Object.keys(JSON.parse(db.get(k))).length; },
    hdel: async (k, ...campos) => { stats.del++; if (!db.has(k)) return 0; const h = JSON.parse(db.get(k)); let n = 0; for (const c of campos) if (c in h) { delete h[c]; n++; } db.set(k, JSON.stringify(h)); return n; } };
}
// req/res falsos no formato que a Vercel entrega.
export function chamar(handler, { method = "GET", query = {}, body = null, session = null, users = null, redis = null } = {}) {
  globalThis.__SESSION__ = session; globalThis.__USERS__ = users || {}; globalThis.__REDIS__ = redis;
  let saida = null;
  const headers = {};
  // json() para as rotas de dados; end() para as que devolvem arquivo (imagem).
  const res = { status(c) { this._c = c; return this; }, json(j) { saida = { status: this._c, body: j, headers }; return this; },
    end(b) { saida = { status: this._c, raw: b, headers }; return this; }, setHeader(k, v) { headers[k.toLowerCase()] = v; } };
  return Promise.resolve(handler({ method, query, body, headers: {} }, res)).then(() => saida);
}
