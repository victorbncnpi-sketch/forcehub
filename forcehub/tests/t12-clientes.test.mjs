import { secao, t, ta, eq, ehVerdade, ehFalso, resumo, chamar } from "./runner.mjs";
import { readFileSync } from "node:fs";
import usersHandler from "../api/users";

// Extrai a busca/filtros da tela de Clientes (src/App.jsx) e roda no Node.
const src = readFileSync("src/App.jsx", "utf8");
const ini = src.indexOf("// ─── Clientes: busca, filtros e paginação");
const fim = src.indexOf("function ClientesScreen(");
ehVerdade(ini > 0 && fim > ini, "trecho da busca encontrado no App.jsx");
const CAP_SHORT = { panorama: "Pan", carteira: "Cart", personal: "PT", estudos: "Est" };
const CAP_LABELS = { panorama: "Panorama", carteira: "Carteira", personal: "Personal Trader", estudos: "Estudos" };
const { filtrarClientes, situacaoAcesso, CLI_FILTROS_VAZIOS } = new Function("CAP_SHORT", "CAP_LABELS",
  src.slice(ini, fim) + "\nreturn { filtrarClientes, situacaoAcesso, CLI_FILTROS_VAZIOS };")(CAP_SHORT, CAP_LABELS);

const dia = (n) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const LISTA = [
  { user: "joao.antonio", name: "João Antônio Silva", email: "joao@gmail.com", role: "client", perms: ["panorama", "personal"], expiry: null, createdAt: 3 },
  { user: "maria.souza", name: "Maria Souza", email: "maria@hotmail.com", phone: "11 98888-7777", role: "client", perms: ["panorama"], expiry: dia(-2), createdAt: 9 },
  { user: "ana.lima", name: "Ana Lima", email: "ana@gmail.com", role: "client", perms: ["panorama", "estudos"], expiry: dia(10), createdAt: 5 },
  { user: "pedro", name: "Pedro Alves", role: "moderator", expiry: null, createdAt: 1 },
  { user: "victor", name: "Victor", role: "superadmin", expiry: null, createdAt: 0 },
  { user: "carla", name: "Carla Dias", role: "client", perms: [], expiry: dia(200), createdAt: 7 },
];
const F = (o) => ({ ...CLI_FILTROS_VAZIOS, ...o });
const users = (l) => l.map(u => u.user);

secao("clientes — busca");
t("sem filtros: todos, em ordem de nome (A–Z, sem acento)", () => {
  eq(users(filtrarClientes(LISTA, F({}))), ["ana.lima", "carla", "joao.antonio", "maria.souza", "pedro", "victor"]);
});
t("ignora acentos e maiúsculas: 'joao antonio' acha 'João Antônio'", () => {
  eq(users(filtrarClientes(LISTA, F({ busca: "JOAO antonio" }))), ["joao.antonio"]);
});
t("vários termos: todos precisam bater (nome + domínio do e-mail)", () => {
  eq(users(filtrarClientes(LISTA, F({ busca: "lima gmail" }))), ["ana.lima"]);
  eq(users(filtrarClientes(LISTA, F({ busca: "lima hotmail" }))), []);
});
t("busca por login, telefone, papel e permissão", () => {
  eq(users(filtrarClientes(LISTA, F({ busca: "maria.souza" }))), ["maria.souza"]);
  eq(users(filtrarClientes(LISTA, F({ busca: "98888" }))), ["maria.souza"]);
  eq(users(filtrarClientes(LISTA, F({ busca: "moderador" }))), ["pedro"]);
  eq(users(filtrarClientes(LISTA, F({ busca: "personal trader" }))), ["joao.antonio"]);
});
t("busca pela data de acesso como aparece na tela, e por 'sem prazo'", () => {
  const br = new Date(dia(10) + "T12:00:00").toLocaleDateString("pt-BR");
  eq(users(filtrarClientes(LISTA, F({ busca: br }))), ["ana.lima"]);
  eq(users(filtrarClientes(LISTA, F({ busca: "sem prazo", papel: "client" }))), ["joao.antonio"]);
});

secao("clientes — filtros e ordem");
t("situação do acesso: vencido, vence em 30 dias, em dia, sem prazo", () => {
  eq(LISTA.map(situacaoAcesso), ["semprazo", "vencido", "vence30", "semprazo", "semprazo", "ativo"]);
});
t("filtro de papel e de acesso", () => {
  eq(users(filtrarClientes(LISTA, F({ papel: "moderator" }))), ["pedro"]);
  eq(users(filtrarClientes(LISTA, F({ acesso: "vencido" }))), ["maria.souza"]);
  eq(users(filtrarClientes(LISTA, F({ acesso: "vence30" }))), ["ana.lima"]);
});
t("permissão: 'com' inclui staff (acesso total); 'sem' só quem não tem", () => {
  eq(users(filtrarClientes(LISTA, F({ perm: "personal" }))), ["joao.antonio", "pedro", "victor"]);
  eq(users(filtrarClientes(LISTA, F({ perm: "!personal" }))), ["ana.lima", "carla", "maria.souza"]);
});
t("filtros combinados com a busca", () => {
  eq(users(filtrarClientes(LISTA, F({ busca: "gmail", perm: "estudos" }))), ["ana.lima"]);
});
t("ordenar por mais recentes e por vencimento (sem prazo por último)", () => {
  eq(users(filtrarClientes(LISTA, F({ ordem: "recentes" }))), ["maria.souza", "carla", "ana.lima", "joao.antonio", "pedro", "victor"]);
  eq(users(filtrarClientes(LISTA, F({ ordem: "vencimento" }))).slice(0, 3), ["maria.souza", "ana.lima", "carla"]);
});
t("não altera a lista original", () => {
  const copia = JSON.stringify(LISTA);
  filtrarClientes(LISTA, F({ ordem: "recentes" }));
  eq(JSON.stringify(LISTA), copia);
});

secao("clientes — API");
await ta("GET /api/users devolve a data de criação (para ordenar) e nunca o hash da senha", async () => {
  const STAFF = { user: "victor", role: "superadmin", perms: [] };
  const r = await chamar(usersHandler, { method: "GET", session: STAFF, users: {
    victor: { user: "victor", role: "superadmin", createdAt: 1 },
    ana: { user: "ana", role: "client", perms: ["panorama"], createdAt: 1700000000000, passHash: "x", salt: "y" },
  }, redis: { get: async () => null, set: async () => "OK" } });
  eq(r.status, 200);
  const ana = r.body.users.find(u => u.user === "ana");
  eq(ana.createdAt, 1700000000000);
  ehFalso("passHash" in ana || "salt" in ana);
});

resumo();
