import { readFileSync } from "node:fs";
import { secao, t, ta, eq, ehVerdade, ehFalso, contem, resumo, fakeRedis, chamar } from "./runner.mjs";
import { camposCalculados, projecao, avisosDoPlano, quadroGerenciamento, projecaoRecalibrada, contratosPelaMargem,
  alertasDoAluno, analisarEnvio, MARGEM_POR_CONTRATO } from "../api/_pt-regras";
import { sanitizePlano } from "../api/_pt";
import handler from "../api/personal";

await (async () => {
// Exemplo do Victor: máximo de 5 contratos, 2 na parcial e 3 no alvo final.
const BASE = { versao: 1, vigenciaInicio: "2026-11-02", ativo: "WIN", valorPonto: 0.2, pontosAlvo: 200, pontosStop: 100,
  contratos: 5, prejuizoDiarioLimite: 300, metaMensal: 6000, diasPrevistosOperando: 20, operacoesDia: 12, winRateAlvo: 0.5,
  horaInicio: "09:00", horaFim: "17:00", setups: [] };
const PARC = { ...BASE, fazParcial: true, contratosParcial: 2, pontosParcial: 100, ganhoDiarioAlvo: 300 }; // meta diária = alvo do dia

secao("parcial — as duas pernas da operação");
t("2 contratos na parcial (100 pts) + 3 no alvo final (200 pts)", () => {
  const c = camposCalculados(PARC);
  eq(c.parcial.contratosFinal, 3);
  eq(c.parcial.ganhoParcial, 40);      // 2 × 100 × 0,20
  eq(c.parcial.ganhoAlvoFinal, 120);   // 3 × 200 × 0,20
  eq(c.ganhoPorOperacao, 160);
  eq(c.riscoPorOperacao, 100);         // a posição INTEIRA no stop: 5 × 100 × 0,20
  eq(c.payoff, 1.6);
  eq(c.alvoMedioPontos, 160);          // (2×100 + 3×200) ÷ 5
});
t("sem parcial: tudo no alvo (contas de sempre)", () => {
  const c = camposCalculados(BASE);
  eq(c.parcial, null); eq(c.ganhoPorOperacao, 200); eq(c.payoff, 2); eq(c.alvoMedioPontos, 200);
});
t("parcial inválida é ignorada nas contas (nunca 0 contrato no alvo final)", () => {
  for (const x of [{ contratosParcial: 5 }, { contratosParcial: 0 }, { pontosParcial: null }, { contratos: 1, contratosParcial: 1 }])
    eq(camposCalculados({ ...PARC, ...x }).parcial, null, JSON.stringify(x));
});

secao("meta diária x matemática — a gordura");
t("meta R$ 300, matemática R$ 360: gordura de R$ 60 por dia", () => {
  const c = camposCalculados(PARC);
  eq(c.expectativaPorOperacao, 30);    // 0,5 × 160 − 0,5 × 100
  eq(c.expectativaDiaria, 360);        // 12 operações
  eq(c.metaDiaria, 300); eq(c.metaDiariaOrigem, "plano");
  eq(c.gorduraDiaria, 60); eq(c.gorduraCiclo, 1200);
  eq(c.stopsFinanciados, 12);          // 1.200 ÷ 100 por stop
  eq(c.acertoParaMeta, 0.48);          // (300/12 + 100) ÷ (160 + 100) = 125 ÷ 260
});
t("sem meta diária, usa a meta mensal ÷ dias", () => {
  const c = camposCalculados({ ...PARC, ganhoDiarioAlvo: null });
  eq(c.metaDiaria, 300); eq(c.metaDiariaOrigem, "meta_mensal");
});
t("meta e alvo do dia são um campo só, e ele NÃO corta a expectativa", () => {
  const c = camposCalculados({ ...PARC, ganhoDiarioAlvo: 320 });
  eq(c.expectativaDiaria, 360); eq(c.metaDiaria, 320); eq(c.gorduraDiaria, 40);
});
t("o limite de prejuízo continua como piso da expectativa", () => {
  eq(camposCalculados({ ...PARC, winRateAlvo: 0.1 }).expectativaDiaria, -300);
});
t("plano salvo antes da unificação (metaDiaria separada) ainda funciona", () => {
  const c = camposCalculados({ ...PARC, ganhoDiarioAlvo: null, metaDiaria: 280 });
  eq(c.metaDiaria, 280); eq(c.metaDiariaOrigem, "plano");
});
t("gordura negativa: meta acima da matemática vira aviso vermelho com o acerto necessário", () => {
  const a = avisosDoPlano({ ...PARC, ganhoDiarioAlvo: 450 }, {});
  const x = a.find(z => z.tipo === "meta_acima_expectativa");
  ehVerdade(x); contem(x.texto, "faltam R$ 90,00 por dia"); contem(x.texto, "% de acerto");
});
t("meta vinda só da meta mensal não dispara o alarme", () => {
  ehFalso(avisosDoPlano({ ...PARC, ganhoDiarioAlvo: null, metaMensal: 9000 }, {}).some(z => z.tipo === "meta_acima_expectativa"));
});

secao("projeção — linha da meta e gordura no gráfico");
t("projeção traz a meta acumulada e a gordura da base", () => {
  const p = projecao(PARC);
  const base = p.cenarios.find(c => c.chave === "base");
  eq(base.resultadoDia, 360); eq(p.payoff, 1.6);
  eq(p.meta.porDia, 300); eq(p.meta.curva.length, 21); eq(p.meta.curva[20], 6000);
  eq(p.meta.gorduraDia, 60); eq(p.meta.gorduraCiclo, 1200);
});
t("sem meta nenhuma, a projeção segue sem linha de meta", () => {
  eq(projecao({ ...BASE, metaMensal: null }).meta, null);
});
t("recalibrar o próximo ciclo desliga a parcial (a média realizada já a embute)", () => {
  const r = projecaoRecalibrada(PARC, { diasOperados: 10, winRate: 0.5, mediaPontosGain: 150, mediaPontosLoss: 90, opsDia: 6 });
  eq(r.plano.fazParcial, false); eq(r.plano.pontosAlvo, 150);
});

secao("margem — máximo teórico de contratos");
t("margem ÷ R$ 1.500", () => {
  eq(MARGEM_POR_CONTRATO, 1500);
  eq(contratosPelaMargem(7500), 5); eq(contratosPelaMargem(8999), 5); eq(contratosPelaMargem(1499), 0);
  eq(contratosPelaMargem(null), null); eq(contratosPelaMargem("abc"), null);
});
t("plano com mais contratos que a margem comporta vira aviso", () => {
  const x = avisosDoPlano(PARC, { capitalOperacional: 6000 }).find(z => z.tipo === "contratos_acima_margem");
  ehVerdade(x); contem(x.texto, "no máximo 4");
  ehFalso(avisosDoPlano(PARC, { capitalOperacional: 7500 }).some(z => z.tipo === "contratos_acima_margem"));
});

secao("parcial no julgamento dos dias");
t("Quadro compara com o alvo médio (160 pts), não com o alvo final", () => {
  const q = quadroGerenciamento(PARC, { mediaPontosGain: 150 }, { acumulado: 0, diasOperados: 1 });
  const l = q.find(x => x.chave === "pontos_alvo");
  eq(l.definido, 160); eq(l.status, "ok"); contem(l.label, "parcial"); contem(l.nota, "2 ctr na parcial");
});
t("saída cedo usa a referência com parcial", () => {
  const ops = [{ hora: "10:00", pontos: 60, contratos: 5 }, { hora: "11:00", pontos: 70, contratos: 5 }];
  const env = { data: "2026-11-10", ...analisarEnvio({ data: "2026-11-10", operacoes: ops }, PARC), status: "analisado" };
  const a = alertasDoAluno({ status: "ativo", planos: [PARC] }, [env], "2026-11-11").find(x => x.tipo === "saiu_antes_do_alvo");
  ehVerdade(a); contem(a.orientacao, "contando a parcial, a referência é 160");
  const bom = [{ hora: "10:00", pontos: 150, contratos: 5 }, { hora: "11:00", pontos: 155, contratos: 5 }];
  const e2 = { data: "2026-11-10", ...analisarEnvio({ data: "2026-11-10", operacoes: bom }, PARC), status: "analisado" };
  ehFalso(alertasDoAluno({ status: "ativo", planos: [PARC] }, [e2], "2026-11-11").some(x => x.tipo === "saiu_antes_do_alvo"));
});

secao("plano gravado");
t("sanitizePlano guarda meta diária (no campo único) e parcial; versão nova herda", () => {
  const v1 = sanitizePlano({ ...PARC, contratosParcial: "2", pontosParcial: "100", ganhoDiarioAlvo: "300" }, 1);
  eq(v1.fazParcial, true); eq(v1.contratosParcial, 2); eq(v1.pontosParcial, 100); eq(v1.ganhoDiarioAlvo, 300);
  ehFalso("metaDiaria" in v1, "o campo separado deixou de existir");
  const v2 = sanitizePlano({ motivo: "ajuste", pontosStop: 80 }, 2, v1);
  eq(v2.fazParcial, true); eq(v2.contratosParcial, 2); eq(v2.ganhoDiarioAlvo, 300);
  eq(sanitizePlano({ fazParcial: false }, 3, v2).fazParcial, false);
});
t("metaDiaria de um formulário/plano antigo vira a meta do campo único", () => {
  eq(sanitizePlano({ metaDiaria: "250" }, 1).ganhoDiarioAlvo, 250);
  eq(sanitizePlano({ motivo: "x" }, 2, { versao: 1, metaDiaria: 260 }).ganhoDiarioAlvo, 260);
});

secao("API — o aluno recebe a matemática e a meta no gráfico");
await ta("Sessão Zero com parcial e meta diária → jornada do aluno", async () => {
  const redis = fakeRedis();
  const ALUNO = { user: "ana", name: "Ana", role: "client", perms: ["personal"] }, MENTOR = { user: "victor", name: "Victor", role: "superadmin", perms: [] };
  const users = { ana: { ...ALUNO }, victor: { ...MENTOR } };
  const plano = { ...PARC, winRateAlvo: 50, contratosParcial: "2", pontosParcial: "100", ganhoDiarioAlvo: "300" };
  const r = await chamar(handler, { method: "POST", session: MENTOR, users, redis, query: { user: "ana" },
    body: { action: "ciclo", nome: "Ana", inicio: "2026-11-02", diagnostico: { capitalOperacional: 6000 }, plano } });
  eq(r.status, 200);
  ehVerdade(r.body.avisos.some(a => a.tipo === "contratos_acima_margem"), "margem de 6.000 comporta 4");
  const j = (await chamar(handler, { method: "GET", session: ALUNO, users, redis })).body;
  eq(j.calculados.parcial.ganhoParcial, 40); eq(j.calculados.gorduraDiaria, 60); eq(j.calculados.stopsFinanciados, 12);
  eq(j.projecao.meta.gorduraDia, 60);
  ehFalso("diagnostico" in j.ciclo, "a margem continua só com a equipe");
});

secao("formulário: o cálculo ao vivo é igual ao do servidor");
// Extrai calcLocal de src/personal.jsx e roda contra camposCalculados.
const src = readFileSync("src/personal.jsx", "utf8");
const ini = src.indexOf("function calcLocal(p) {");
const fim = src.indexOf("\n}\n", ini) + 2;
const calcLocal = new Function(src.slice(ini, fim) + "\nreturn calcLocal;")();
const CHAVES = ["payoff", "riscoPorOperacao", "ganhoPorOperacao", "maxOperacoesPerdedorasDia", "ganhoDiarioNecessario", "alvoMedioPontos",
  "expectativaPorOperacao", "expectativaDiaria", "metaDiaria", "metaDiariaOrigem", "gorduraDiaria", "gorduraCiclo", "stopsFinanciados", "acertoParaMeta", "parcial"];
const PLANOS = [PARC, BASE, { ...PARC, ganhoDiarioAlvo: 450 }, { ...PARC, ganhoDiarioAlvo: null, metaDiaria: 280 }, { ...PARC, winRateAlvo: 0.1 }, { ...PARC, contratosParcial: 5 },
  { ...BASE, valorPonto: 10, ativo: "WDO", pontosAlvo: 8, pontosStop: 5, contratos: 3, fazParcial: true, contratosParcial: 1, pontosParcial: 4, operacoesDia: 3, winRateAlvo: 0.55 },
  { ...BASE, winRateAlvo: null }, {}];
PLANOS.forEach((pl, i) => t("plano " + (i + 1), () => {
  // o formulário guarda o acerto em % e os números como texto
  const form = Object.fromEntries(Object.entries(pl).map(([k, v]) => [k, typeof v === "number" ? String(k === "winRateAlvo" ? v * 100 : v) : v]));
  const a = calcLocal(form), b = camposCalculados(pl);
  for (const k of CHAVES) eq(a[k] ?? null, b[k] ?? null, k);
}));

console.log("");
process.exit(resumo() ? 1 : 0);
})();
