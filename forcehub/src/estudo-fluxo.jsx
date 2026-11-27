// src/estudo-fluxo.jsx — Estudo 2: força compradora x vendedora do Ibovespa.
//
// Para cada pregão o servidor (api/_fluxo.js) soma a amplitude (máxima − mínima)
// das barras de 5 min que fecharam acima da abertura (compradoras) e das que
// fecharam abaixo (vendedoras), e guarda também essa soma por janela de 30 min.
// A série cresce um pregão por dia: a fonte só tem os últimos ~7 dias de
// intradiário, então o histórico é o que nós acumulamos.
//
// Duas leituras gráficas:
//   1) Barras divergentes por pregão: compra para cima, venda para baixo, no
//      MESMO eixo em pontos, com um traço no saldo (compra − venda). A posição
//      (acima/abaixo do zero) carrega o lado, então o gráfico não depende só da
//      cor verde/vermelha.
//   2) Mapa por horário: cada quadrado é uma janela de 30 min de um pregão, da
//      cor do lado que dominou; a linha "Média" soma o período inteiro e mostra
//      em que horários a compra ou a venda costuma mandar.
import { useState, useEffect, useMemo, useRef } from "react";
import { api, ehMes, mesesDe } from "./shared";
import { T, Button, Banner, EmptyState, Stat, Loading, MesSelect, pageInfo, Pager } from "./ui";

// Os filtros contam PREGÕES guardados (dias de bolsa aberta), não dias corridos.
const JANELAS = [{ k: 30, r: "30 pregões" }, { k: 60, r: "60 pregões" }, { k: 120, r: "6 meses" }, { k: 0, r: "Tudo" }];
// Versão do cálculo a partir da qual o 1º candle do dia fica fora da conta
// (espelha VERSAO de api/_fluxo.js: dias anteriores a ela incluem o gap).
const VERSAO_ABERTURA = 2;
const regraAntiga = (d) => (d.v || 1) < VERSAO_ABERTURA;
const MAPA_MAX_LINHAS = 20;
const POR_PAGINA = 20;                       // linhas por página na tabela

const fmtPts = (v) => v == null ? "—" : Math.round(v).toLocaleString("pt-BR");
const fmtSaldo = (v) => { if (v == null) return "—"; const r = Math.round(v); return (r > 0 ? "+" : r < 0 ? "−" : "") + Math.abs(r).toLocaleString("pt-BR"); };
const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`;
const fmtPct = (p) => p == null ? "—" : Math.round(p * 100) + "%";
const ddmm = (iso) => { const p = String(iso).split("-"); return p.length === 3 ? `${p[2]}/${p[1]}` : iso; };
const dataLonga = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" });
// Fração da amplitude que foi das barras compradoras (0 a 1).
export const forcaCompra = (aa, ab) => (aa + ab) > 0 ? aa / (aa + ab) : null;
const ladoDe = (p) => p == null || p === 0.5 ? "neutro" : p > 0.5 ? "compra" : "venda";
// Variação do IBOV no dia contra o fechamento do pregão anterior guardado
// (calculada no preparo da série: campo `vd`).
// Variação do dia e ABERTURA medidas contra `cAnt`: o fechamento do pregão
// ANTERIOR que o servidor tirou da mesma resposta contínua da fonte. (Usar
// "o dia guardado antes deste" erraria quando falta um dia no histórico.)
// A abertura é quanto o índice andou da véspera até o fim do 1º candle (o
// gap); sem `cAnt`, mede só o 1º candle — o índice abre com os preços da
// véspera, então a abertura dele já é praticamente o fechamento anterior.
const comVariacao = (dias) => dias.map(d => {
  const vd = d.cAnt && d.c ? ((d.c - d.cAnt) / d.cAnt) * 100 : null;
  const a = d.abertura;
  if (!a) return { ...d, vd, abMov: null, abPct: null };
  const base = d.cAnt || a.o;
  return { ...d, vd, abMov: a.c - base, abPct: base ? ((a.c - base) / base) * 100 : null };
});
const fmtAbertura = (d) => d.abMov == null ? "—" : `${fmtSaldo(d.abMov)} pts (${fmtVar(d.abPct)})`;
const porqueSemAbertura = (d) => regraAntiga(d) ? "Dia calculado pela regra antiga (com o 1º candle dentro da conta)" : `Sem o 1º candle do dia: os dados começam às ${d.ini}`;
const MESES = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const segundaDe = (iso) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
// Quando há pregões demais para a largura, o gráfico soma por semana (ou mês).
function agrupar(pontos, modo) {
  const grupos = [];
  for (const d of pontos) {
    const k = modo === "mes" ? d.date.slice(0, 7) : segundaDe(d.date);
    let g = grupos[grupos.length - 1];
    if (!g || g.k !== k) { g = { k, grupo: modo, date: d.date, ate: d.date, dias: 0, aa: 0, ab: 0, na: 0, nb: 0, fator: 1, temVar: false, parcial: false }; grupos.push(g); }
    g.dias++; g.ate = d.date; g.aa += d.aa; g.ab += d.ab; g.na += d.na; g.nb += d.nb;
    if (d.vd != null) { g.fator *= 1 + d.vd / 100; g.temVar = true; }
    if (d.parcial) g.parcial = true;
  }
  return grupos.map(g => ({ ...g, vd: g.temVar ? (g.fator - 1) * 100 : null }));
}
const rotuloGrupo = (h) => h.grupo === "mes"
  ? MESES[+h.date.slice(5, 7) - 1] + "/" + h.date.slice(0, 4) + " · " + plural(h.dias, "pregão", "pregões")
  : h.grupo === "semana" ? `Semana ${ddmm(h.date)} a ${ddmm(h.ate)} · ${h.dias} ${h.dias > 1 ? "pregões" : "pregão"}` : dataLonga(h.date);
// "Quem dominou" em linguagem simples: o lado vencedor e a fatia dele (ex.:
// "Compradores · 61%"). Para um leigo, "47% de força compradora" é menos claro
// que "Vendedores · 53%".
// Perto de 50% mostra uma casa decimal, para "50%" não aparecer ao lado de "Empate · 50%".
const pctLado = (f) => Math.round(f * 100) === 50 ? (f * 100).toLocaleString("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + "%" : fmtPct(f);
const quemDominou = (p) => p == null ? "—" : p === 0.5 ? "Empate · 50%" : p > 0.5 ? `Compradores · ${pctLado(p)}` : `Vendedores · ${pctLado(1 - p)}`;
const corPct = (p) => p == null || p === 0.5 ? T.mut : p > 0.5 ? T.green : T.red;
const fmtVar = (v) => { if (v == null) return "—"; const r = Math.round(v * 100) / 100; return (r > 0 ? "+" : r < 0 ? "−" : "") + Math.abs(r).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + "%"; };

function passoRedondo(bruto) {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(bruto, 1e-6))));
  const r = bruto / p;
  return (r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * p;
}

// Cor de um quadrado do mapa: escala divergente vermelho ← cinza → verde. Perto
// do equilíbrio fica cinza (sem matiz no meio); a intensidade cresce com o
// domínio de um dos lados e satura em 80/20.
const RGB_COMPRA = "34,197,94", RGB_VENDA = "239,68,68";
function corDominio(aa, ab) {
  const p = forcaCompra(aa, ab);
  if (p == null) return T.inset;
  const d = (p - 0.5) * 2;                       // −1 (só venda) a +1 (só compra)
  if (Math.abs(d) < 0.04) return "#2a2a30";
  const a = 0.18 + 0.82 * Math.min(1, Math.abs(d) / 0.6);
  return `rgba(${d > 0 ? RGB_COMPRA : RGB_VENDA},${a.toFixed(2)})`;
}

// Retângulo com a ponta de dados arredondada e a base reta (presa no zero).
function barra(x, w, yBase, yPonta, r = 3) {
  const h = Math.abs(yPonta - yBase);
  if (h < 0.5) return "";
  const rr = Math.min(r, w / 2, h);
  const up = yPonta < yBase, s = up ? 1 : -1;
  return `M${x} ${yBase} L${x} ${yPonta + s * rr} Q${x} ${yPonta} ${x + rr} ${yPonta} L${x + w - rr} ${yPonta} Q${x + w} ${yPonta} ${x + w} ${yPonta + s * rr} L${x + w} ${yBase} Z`;
}

// Largura real do contêiner: o viewBox acompanha a tela (1 unidade = 1 px), então
// textos e barras mantêm o tamanho legível também no celular.
function useLargura(ref, padrao = 1000) {
  const [w, setW] = useState(padrao);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const medir = () => { const x = Math.round(el.getBoundingClientRect().width); if (x > 0) setW(x); };
    medir();
    if (typeof ResizeObserver === "undefined") { window.addEventListener("resize", medir); return () => window.removeEventListener("resize", medir); }
    const ro = new ResizeObserver(medir); ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

function ForcaChart({ diarios }) {
  const [hover, setHover] = useState(null);
  const boxRef = useRef(null);
  const W = Math.max(300, useLargura(boxRef)), estreito = W < 640;
  const H = estreito ? 260 : 320, padL = estreito ? 46 : 64, padR = 8, padT = 16, padB = 32;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  // Cada barra precisa de pelo menos ~5 px para ser lida e tocada; se não
  // couber, soma por semana e, se ainda não couber, por mês.
  const pontos = useMemo(() => {
    if (plotW / diarios.length >= 5) return diarios;
    const sem = agrupar(diarios, "semana");
    return plotW / sem.length >= 5 ? sem : agrupar(diarios, "mes");
  }, [diarios, plotW]);
  const n = pontos.length;
  const agrupado = pontos[0] && pontos[0].grupo;
  useEffect(() => { setHover(null); }, [n]);
  // No toque não há "mouse saiu": a dica some sozinha 2,5 s depois de soltar.
  const fechaRef = useRef(null);
  useEffect(() => () => clearTimeout(fechaRef.current), []);

  const bruto = Math.max(...pontos.flatMap(p => [p.aa, p.ab]), 1);
  const passo = passoRedondo(bruto / 2.5);
  const maxV = Math.max(Math.ceil(bruto / passo) * passo, passo);
  const ticks = [];
  for (let v = -maxV; v <= maxV + 1e-9; v += passo) ticks.push(v);
  const y = (v) => padT + ((maxV - v) / (2 * maxV)) * plotH;
  const slot = plotW / n;
  const bw = Math.max(1.5, Math.min(26, slot * 0.64));
  const cx = (i) => padL + slot * (i + 0.5);
  const stepX = Math.max(1, Math.ceil(n / (estreito ? 4 : 7)));
  const GAP = 1;                                  // respiro entre a barra e a linha do zero

  const onMove = (e) => {
    const r = boxRef.current && boxRef.current.getBoundingClientRect();
    if (!r || !r.width) return;
    const vx = ((e.clientX - r.left) / r.width) * W;
    setHover(Math.max(0, Math.min(n - 1, Math.floor((vx - padL) / slot))));
  };
  const h = hover != null && hover < n ? pontos[hover] : null;
  const comSaldo = bw >= 4;
  const hp = h ? forcaCompra(h.aa, h.ab) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
    {/* Legenda (o traço de saldo só aparece quando as barras têm largura para ele) */}
    <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
      {[[T.green, "Compradores: pontos percorridos nos candles de alta"], [T.red, "Vendedores: pontos percorridos nos candles de baixa"]].map(([c, l]) => (
        <span key={l} style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, color: T.mut }}>
          <span style={{ width: 11, height: 11, borderRadius: 3, background: c }} />{l}
        </span>
      ))}
      {comSaldo && (
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, color: T.mut }}>
          <span style={{ width: 16, height: 2, borderRadius: 1, background: T.text }} />Diferença entre os dois lados
        </span>
      )}
      {agrupado && <span style={{ fontSize: 12.5, color: T.gold }}>São muitos dias para caber na tela: cada barra soma {agrupado === "mes" ? "um mês" : "uma semana"}. A tabela mostra dia a dia.</span>}
    </div>
    <div ref={boxRef} style={{ position: "relative", touchAction: "pan-y" }} onMouseMove={onMove} onMouseLeave={() => setHover(null)}
      onTouchStart={(e) => { clearTimeout(fechaRef.current); if (e.touches[0]) onMove(e.touches[0]); }} onTouchMove={(e) => e.touches[0] && onMove(e.touches[0])}
      onTouchEnd={() => { clearTimeout(fechaRef.current); fechaRef.current = setTimeout(() => setHover(null), 2500); }}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", display: "block", overflow: "visible" }} role="img"
        aria-label={"Pontos percorridos pelo Ibovespa nos candles de alta (compradores, para cima) e de baixa (vendedores, para baixo) " + (agrupado === "mes" ? "por mês" : agrupado ? "por semana" : "por dia")}>
        {ticks.map((v, i) => (
          <g key={i}>
            <line x1={padL} y1={y(v)} x2={padL + plotW} y2={y(v)} stroke={T.line} strokeWidth="1" opacity={v === 0 ? 1 : 0.45} />
            <text x={padL - 10} y={y(v) + 4} textAnchor="end" fontSize="12" fill={T.dim} fontFamily={T.mono}>{fmtPts(Math.abs(v))}</text>
          </g>
        ))}
        <text x={padL + 6} y={padT + 12} fontSize="11.5" fill={T.mut} fontFamily={T.sans}>▲ compradores</text>
        <text x={padL + 6} y={padT + plotH - 6} fontSize="11.5" fill={T.mut} fontFamily={T.sans}>▼ vendedores</text>

        {hover != null && <rect x={cx(hover) - slot / 2} y={padT} width={slot} height={plotH} fill={T.text} opacity="0.05" />}

        {pontos.map((p, i) => {
          const x = cx(i) - bw / 2, op = p.parcial ? 0.45 : p.incompleto ? 0.6 : 1;
          const saldo = p.aa - p.ab;
          return (
            <g key={p.k || p.date} opacity={op}>
              <path d={barra(x, bw, y(0) - GAP, y(p.aa))} fill={T.green} />
              <path d={barra(x, bw, y(0) + GAP, y(-p.ab))} fill={T.red} />
              {comSaldo && <line x1={x - 2} x2={x + bw + 2} y1={y(saldo)} y2={y(saldo)} stroke={T.text} strokeWidth="2" strokeLinecap="round" />}
            </g>
          );
        })}

        {pontos.map((p, i) => (i % stepX === 0 || i === n - 1) && (i === n - 1 || n - 1 - i >= stepX / 2) ? (
          <text key={p.k || p.date} x={cx(i)} y={H - 8} textAnchor="middle" fontSize="12" fill={T.dim} fontFamily={T.mono}>{p.grupo === "mes" ? MESES[+p.date.slice(5, 7) - 1] + "/" + p.date.slice(2, 4) : ddmm(p.date)}</text>
        ) : null)}
      </svg>

      {h && (
        <div style={{
          position: "absolute", top: 0, left: `${(cx(hover) / W) * 100}%`,
          transform: estreito ? "translateX(-50%)" : `translateX(${hover > n / 2 ? "calc(-100% - 14px)" : "14px"})`,
          ...(estreito ? { left: "50%", top: "auto", bottom: "100%", marginBottom: 6 } : {}),
          background: T.inset, border: "1px solid " + T.line, borderRadius: 9, padding: "9px 12px",
          pointerEvents: "none", minWidth: 200, boxShadow: "0 8px 22px rgba(0,0,0,.55)", zIndex: 2,
        }}>
          <div style={{ fontSize: 11.5, color: T.dim, marginBottom: 6, fontFamily: T.mono }}>
            {rotuloGrupo(h)}{h.parcial ? " · ainda não fechado" : ""}
          </div>
          {h.incompleto && <div style={{ fontSize: 11.5, color: T.gold, marginBottom: 4 }}>Dia com dados incompletos (só de {h.ini} a {h.fim})</div>}
          {!h.grupo && regraAntiga(h) && <div style={{ fontSize: 11.5, color: T.gold, marginBottom: 4 }}>Calculado pela regra antiga: inclui o 1º candle (fora das estatísticas)</div>}
          {[
            [T.green, "Compradores", fmtPts(h.aa) + " pts", plural(h.na, "candle", "candles")],
            [T.red, "Vendedores", fmtPts(h.ab) + " pts", plural(h.nb, "candle", "candles")],
          ].map(([c, l, v, s]) => (
            <div key={l} style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, marginTop: 3 }}>
              <span style={{ width: 9, height: 9, borderRadius: 2, background: c, flexShrink: 0 }} />
              <span style={{ color: T.mut, flex: 1 }}>{l}</span>
              <span style={{ color: T.text, fontFamily: T.mono, fontWeight: 600 }}>{v}</span>
              <span style={{ color: T.dim, fontFamily: T.mono, fontSize: 11, minWidth: 64, textAlign: "right" }}>{s}</span>
            </div>
          ))}
          <div style={{ display: "flex", gap: 7, fontSize: 12.5, marginTop: 6, paddingTop: 6, borderTop: "1px solid " + T.line }}>
            <span style={{ color: T.mut, flex: 1 }}>Diferença</span>
            <span style={{ color: T.text, fontFamily: T.mono, fontWeight: 700 }}>{fmtSaldo(h.aa - h.ab)} pts</span>
          </div>
          <div style={{ display: "flex", gap: 7, fontSize: 12.5, marginTop: 3 }}>
            <span style={{ color: T.mut, flex: 1 }}>Quem dominou</span>
            <span style={{ color: corPct(hp), fontWeight: 700 }}>{quemDominou(hp)}</span>
          </div>
          {!h.grupo && h.abMov != null && (
            <div style={{ display: "flex", gap: 7, fontSize: 11.5, marginTop: 6, paddingTop: 6, borderTop: "1px solid " + T.line, color: T.dim }}>
              <span style={{ flex: 1 }}>Abertura (fora da conta)</span>
              <span style={{ fontFamily: T.mono }}>{fmtAbertura(h)}</span>
            </div>
          )}
          <div style={{ display: "flex", gap: 7, fontSize: 11.5, marginTop: 3, color: T.dim }}>
            <span style={{ flex: 1 }}>{h.grupo ? "Variação do Ibovespa no período" : "Variação do Ibovespa no dia"}</span>
            <span style={{ fontFamily: T.mono }}>{fmtVar(h.vd)}</span>
          </div>
        </div>
      )}
    </div>
    </div>
  );
}

// Mapa por horário. `dias` em ordem crescente; a linha "Média" é a média por
// pregão de todos eles; as linhas de baixo mostram os últimos MAPA_MAX_LINHAS
// (o mais recente no topo).
function MapaHorario({ dias, parcial }) {
  const [sel, setSel] = useState(null);
  const base = useMemo(() => dias.filter(d => d.jan), [dias]);
  const todos = useMemo(() => parcial ? [...base, parcial] : base, [base, parcial]);

  // Janelas que aparecem em pelo menos 20% dos pregões (corta barras perdidas
  // de leilão/after que só aparecem de vez em quando).
  const janelas = useMemo(() => {
    const freq = {};
    for (const d of todos) for (const k of Object.keys(d.jan || {})) freq[k] = (freq[k] || 0) + 1;
    const min = Math.max(1, Math.ceil(todos.length * 0.2));
    return Object.keys(freq).filter(k => freq[k] >= min).sort();
  }, [todos]);
  // Média de cada horário: pontos médios por dia de cada lado e a força média
  // dos compradores (média das forças de cada dia — a mesma definição do
  // indicador "Força média dos compradores"). Dias da regra antiga ficam fora.
  const media = useMemo(() => {
    const m = {};
    for (const k of janelas) {
      let aa = 0, ab = 0, q = 0, sp = 0, qp = 0;
      for (const d of base) {
        const j = d.jan && d.jan[k];
        if (!j || regraAntiga(d)) continue;
        aa += j[0]; ab += j[1]; q++;
        const p = forcaCompra(j[0], j[1]);
        if (p != null) { sp += p; qp++; }
      }
      m[k] = q ? { aa: aa / q, ab: ab / q, p: qp ? sp / qp : null } : null;
    }
    return m;
  }, [base, janelas]);
  if (!janelas.length) return null;

  const linhas = base.slice(-MAPA_MAX_LINHAS).reverse();
  if (parcial) linhas.unshift(parcial);
  const cols = `52px repeat(${janelas.length}, minmax(0, 1fr))`;
  const fimJanela = (k) => { const [h, m] = k.split(":").map(Number); const t = h * 60 + m + 30; return String(Math.floor(t / 60)).padStart(2, "0") + ":" + String(t % 60).padStart(2, "0"); };
  const info = (rotulo, k, v) => setSel({ rotulo, k, aa: v ? v[0] : 0, ab: v ? v[1] : 0, vazio: !v, p: v ? (v.length > 2 ? v[2] : forcaCompra(v[0], v[1])) : null });
  const selP = sel ? sel.p : null;
  const nMedia = base.filter(d => !regraAntiga(d)).length;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: T.text }}>Quem domina em cada horário</div>
        <div style={{ fontSize: 12, color: T.dim }}>cada quadrado = 30 minutos de um pregão · a linha Média resume {plural(nMedia, "pregão", "pregões")} do filtro</div>
      </div>

      <div role="group" aria-label="Domínio comprador ou vendedor por janela de 30 minutos" style={{ display: "grid", gridTemplateColumns: cols, gap: 2 }}>
        <div aria-hidden="true" />
        {janelas.map(k => (
          <div key={k} aria-hidden="true" style={{ fontSize: 10.5, color: T.dim, fontFamily: T.mono, textAlign: "left", paddingBottom: 3, whiteSpace: "nowrap", overflow: "visible" }}>
            {k.endsWith(":00") ? k.slice(0, 2) + "h" : ""}
          </div>
        ))}

        <div style={{ fontSize: 11.5, color: T.gold, fontWeight: 700, display: "flex", alignItems: "center" }}>Média</div>
        {janelas.map(k => {
          const m = media[k], p = m ? m.p : null, v = m ? [m.aa, m.ab, m.p] : null;
          const ativo = sel && sel.rotulo === "Média" && sel.k === k;
          return (
            <button key={k} className="fh-btn" onMouseEnter={() => info("Média", k, v)} onFocus={() => info("Média", k, v)} onClick={() => info("Média", k, v)}
              aria-label={`Média ${k}: ${quemDominou(p)}`}
              style={{ height: 30, padding: 0, borderRadius: 4, border: ativo ? "1px solid " + T.text : "1px solid " + T.lineGold, background: p != null ? corDominio(p, 1 - p) : T.inset, color: T.text, fontSize: p != null && Math.round(p * 100) >= 100 ? 9 : 10.5, fontFamily: T.mono, fontWeight: 700, minWidth: 0, overflow: "hidden" }}>
              {p == null ? "" : Math.round(p * 100)}
            </button>
          );
        })}
        <div style={{ gridColumn: "1 / -1", height: 6 }} />

        {linhas.map(d => (
          <Linha key={d.date} d={d} janelas={janelas} sel={sel} info={info} />
        ))}
      </div>

      {/* Leitura do quadrado escolhido (mouse ou toque) */}
      <div style={{ minHeight: 22, fontSize: 12.5, color: T.mut, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
        {sel ? (
          <>
            <b style={{ color: T.text, fontFamily: T.mono }}>{sel.rotulo === "Média" ? "Média por pregão" : sel.rotulo} · {sel.k}–{fimJanela(sel.k)}</b>
            {sel.vazio ? <span>sem candles nesse horário</span> : <>
              <span><span style={{ color: T.green }}>■</span> compradores {fmtPts(sel.aa)} pts</span>
              <span><span style={{ color: T.red }}>■</span> vendedores {fmtPts(sel.ab)} pts</span>
              <span>dominou: <b style={{ color: corPct(selP) }}>{quemDominou(selP)}</b></span>
            </>}
          </>
        ) : <span style={{ color: T.dim }}>Passe o mouse ou toque num quadrado para ver os números. Na linha Média, o número é a força média dos compradores naquele horário: acima de 50, os compradores costumam dominar; abaixo, os vendedores. A janela das 10h começa no 2º candle (o 1º é a abertura).</span>}
      </div>

      {/* Legenda da escala divergente */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 11.5, color: T.dim, flexWrap: "wrap" }}>
        <span>Vendedores dominam</span>
        <span style={{ display: "flex", gap: 2 }}>
          {[[0, 1], [0.25, 1], [0.6, 1], [1, 1], [1, 0.6], [1, 0.25], [1, 0]].map(([a, b], i) => (
            <span key={i} style={{ width: 16, height: 10, borderRadius: 2, background: corDominio(a, b) }} />
          ))}
        </span>
        <span>Compradores dominam</span>
        <span style={{ marginLeft: 6 }}>· cinza = equilíbrio</span>
      </div>
    </div>
  );
}

function Linha({ d, janelas, sel, info }) {
  const rotulo = ddmm(d.date) + (d.parcial ? "*" : "");
  return (
    <>
      <div style={{ fontSize: 11, color: d.parcial ? T.gold : T.mut, fontFamily: T.mono, display: "flex", alignItems: "center" }} title={d.parcial ? "Hoje — ainda não fechado" : d.incompleto ? "Dia com dados incompletos" : regraAntiga(d) ? "Calculado pela regra antiga" : dataLonga(d.date)}>{rotulo}{d.incompleto ? "†" : regraAntiga(d) ? "‡" : ""}</div>
      {janelas.map(k => {
        const v = d.jan && d.jan[k];
        const ativo = sel && sel.rotulo === rotulo && sel.k === k;
        return (
          <button key={k} type="button" tabIndex={-1} className="fh-btn" onMouseEnter={() => info(rotulo, k, v)} onFocus={() => info(rotulo, k, v)} onClick={() => info(rotulo, k, v)}
            aria-label={`${ddmm(d.date)} ${k}: ${v ? quemDominou(forcaCompra(v[0], v[1])) : "sem candles"}`}
            style={{ height: 18, padding: 0, minWidth: 0, borderRadius: 3, background: v ? corDominio(v[0], v[1]) : "transparent", border: ativo ? "1px solid " + T.text : v ? "1px solid transparent" : "1px dashed " + T.line, opacity: d.parcial ? 0.6 : 1 }} />
        );
      })}
    </>
  );
}

// Colunas da tabela e o que cada uma significa (dica no título e no bloco
// "O que é cada coluna?", que funciona também no celular).
const COLUNAS = [
  ["DIA"],
  ["COMPRADORES (PTS)", "Soma dos pontos percorridos nos candles de 5 min de alta (sem o 1º candle do dia)."],
  ["VENDEDORES (PTS)", "Soma dos pontos percorridos nos candles de 5 min de baixa (sem o 1º candle do dia)."],
  ["DIFERENÇA", "Compradores − vendedores, em pontos."],
  ["QUEM DOMINOU", "O lado que percorreu mais pontos e a fatia dele no total."],
  ["CANDLES ALTA / BAIXA", "Quantos candles de 5 min fecharam em alta e em baixa (sem contar o 1º do dia)."],
  ["ABERTURA", "Quanto o índice andou do fechamento da véspera até o fim do 1º candle do dia (o gap). Fica fora da conta de compradores x vendedores."],
  ["VARIAÇÃO DO IBOV", "Fechamento do dia contra o fechamento do pregão anterior."],
];

// Fora do componente: declarado dentro, viraria um componente novo a cada
// render e os botões perderiam o foco do teclado a cada clique.
const Toggle = ({ opcoes, valor, set }) => (
  <div role="group" aria-label="Período" style={{ display: "flex", flexWrap: "wrap", maxWidth: "100%", background: T.inset, border: "1px solid " + T.line, borderRadius: 8, padding: 2, gap: 2 }}>
    {opcoes.map(o => (
      <button key={String(o.k)} className="fh-btn" onClick={() => set(o.k)} aria-pressed={valor === o.k}
        style={{ background: valor === o.k ? T.goldSoft : "transparent", color: valor === o.k ? T.gold : T.mut, border: "1px solid " + (valor === o.k ? T.lineGold : "transparent"), padding: "5px 11px", fontSize: 12.5 }}>
        {o.r}
      </button>
    ))}
  </div>
);

export default function EstudoFluxo() {
  const [dados, setDados] = useState(null);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [janela, setJanela] = useState(30);
  const [tabela, setTabela] = useState(false);
  const [pagina, setPagina] = useState(1);
  // Trocar o filtro volta para a 1ª página (os mais recentes).
  const mudarJanela = (j) => { setJanela(j); setPagina(1); };
  const [aviso, setAviso] = useState(null);   // { tom, texto }

  const carregar = async (refresh) => {
    setCarregando(true); setErro(""); setAviso(null);
    try {
      const j = await api.get("/api/market?kind=fluxo" + (refresh ? "&refresh=1" : ""));
      setDados({ dias: Array.isArray(j.dias) ? j.dias : [], parcial: j.parcial || null, updatedAt: j.updatedAt });
      const c = j.coleta || {};
      if (c.ok === false) setAviso({ tom: "gold", texto: "Não deu para buscar os dados novos agora. Mostrando o que já está guardado — tente de novo em alguns minutos.", detalhe: c.error });
      else if (refresh && c.cached) {
        const min = j.updatedAt ? Math.max(0, Math.round((Date.now() - j.updatedAt) / 60000)) : null;
        setAviso({ tom: "mut", texto: c.emAndamento ? "Uma coleta já está em andamento — tente de novo em instantes." : "Já está atualizado" + (min != null ? ` (última coleta há ${min < 1 ? "menos de 1 min" : min + " min"})` : "") + "." });
      }
    } catch (e) { setErro(e.message); }
    finally { setCarregando(false); }
  };
  useEffect(() => { carregar(false); }, []);

  // Série completa com a variação do IBOV contra o fechamento anterior.
  const serie = useMemo(() => comVariacao((dados && dados.dias) || []), [dados]);
  const parcialBruto = dados && dados.parcial;
  const parcialFull = useMemo(() => {
    if (!parcialBruto) return null;
    const ant = serie.length ? serie[serie.length - 1] : null;
    return { ...comVariacao([parcialBruto])[0], parcial: true };
  }, [parcialBruto, serie]);

  const dias = useMemo(() => {
    if (ehMes(janela)) return serie.filter(d => String(d.date).startsWith(janela));
    return janela ? serie.slice(-janela) : serie;
  }, [serie, janela]);
  // O pregão em andamento só aparece na visão "recente" (não num mês fechado).
  const parcial = ehMes(janela) ? null : parcialFull;
  const pontos = useMemo(() => parcial ? [...dias, parcial] : dias, [dias, parcial]);
  const meses = useMemo(() => mesesDe(serie.map(d => String(d.date).slice(0, 7))), [serie]);

  // Estatísticas do filtro (só pregões fechados).
  const stats = useMemo(() => {
    if (!dias.length) return null;
    const validos = dias.filter(d => !regraAntiga(d));
    if (!validos.length) return null;
    const ps = validos.map(d => forcaCompra(d.aa, d.ab)).filter(p => p != null);
    const compra = ps.filter(p => p > 0.5).length, venda = ps.filter(p => p < 0.5).length;
    // Dia seguinte: o lado que dominou um pregão "continuou" no pregão seguinte
    // (o IBOV fechou para o mesmo lado contra o fechamento anterior)? Medido
    // contra o PRÓXIMO dia — não é tautológico como comparar com o próprio dia.
    const idx = new Map(serie.map((d, i) => [d.date, i]));
    let segue = 0, pares = 0;
    for (const d of validos) {
      const lado = ladoDe(forcaCompra(d.aa, d.ab)), prox = serie[idx.get(d.date) + 1];
      // Só vale se o próximo guardado for MESMO o pregão seguinte (dAnt).
      if (lado === "neutro" || !prox || prox.dAnt !== d.date || prox.vd == null || prox.vd === 0) continue;
      pares++; if ((lado === "compra") === (prox.vd > 0)) segue++;
    }
    return { n: ps.length, compra, venda, media: ps.length ? ps.reduce((s, p) => s + p, 0) / ps.length : null, segue: pares >= 5 ? segue / pares : null, pares };
  }, [dias, serie]);
  // Sequência e "último pregão" olham sempre para o AGORA (série completa),
  // não para o fim do filtro — num mês antigo eles enganariam.
  const sequencia = useMemo(() => {
    let seq = 0, lado = null;
    for (let i = serie.length - 1; i >= 0; i--) {
      if (regraAntiga(serie[i])) break;
      const l = ladoDe(forcaCompra(serie[i].aa, serie[i].ab));
      if (l === "neutro") break;
      if (lado == null) lado = l;
      if (l !== lado) break;
      seq++;
    }
    return { seq, lado };
  }, [serie]);


  if (carregando && !dados) return <Loading label="Carregando compradores x vendedores..." />;
  if (erro && !dados) return <Banner tone="red">{erro} <button className="fh-btn" onClick={() => carregar(false)} style={{ background: "transparent", border: "none", color: T.gold, textDecoration: "underline", padding: 0, marginLeft: 6 }}>tentar de novo</button></Banner>;

  if (!serie.length && !parcialFull) {
    return (
      <EmptyState icon="🕯️" title="A série começa a ser formada a partir de hoje"
        desc="Todo dia, depois do fechamento, o pregão do Ibovespa é resumido a partir dos candles de 5 minutos e guardado aqui. A fonte só guarda a última semana, então o histórico cresce um dia de cada vez.">
        <Button variant="gold" size="sm" onClick={() => carregar(true)} disabled={carregando}>{carregando ? "Coletando..." : "Coletar agora"}</Button>
        {(aviso || erro) && <div style={{ fontSize: 12, color: T.dim, maxWidth: 440 }} title={aviso && aviso.detalhe ? "Detalhe técnico: " + aviso.detalhe : undefined}>{erro || aviso.texto}</div>}
      </EmptyState>
    );
  }

  const ultimo = parcialFull || serie[serie.length - 1];
  const pu = ultimo ? forcaCompra(ultimo.aa, ultimo.ab) : null;
  const sq = sequencia;
  // Tabela paginada: 20 pregões por página, do mais recente para o mais antigo.
  const pagTabela = pageInfo(pontos.slice().reverse(), pagina, POR_PAGINA);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <Toggle opcoes={JANELAS} valor={janela} set={mudarJanela} />
        <MesSelect meses={meses} value={janela} onChange={mudarJanela} />
        <div style={{ flex: 1 }} />
        <Button variant="ghost" size="sm" onClick={() => setTabela(t => !t)}>{tabela ? "Ver gráfico" : "Ver tabela"}</Button>
        <Button variant="ghost" size="sm" onClick={() => carregar(true)} disabled={carregando}>{carregando ? "Atualizando..." : "Atualizar"}</Button>
      </div>
      {erro && <Banner tone="red">{erro}</Banner>}
      {aviso && (aviso.tom === "mut"
        ? <div role="status" style={{ fontSize: 12.5, color: T.dim, marginTop: -6 }}>{aviso.texto}</div>
        : <div title={aviso.detalhe ? "Detalhe técnico: " + aviso.detalhe : undefined}><Banner tone="gold">{aviso.texto}</Banner></div>)}

      {/* Leitura rápida do pregão mais recente (independe do filtro) */}
      {ultimo && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "10px 14px", borderRadius: 10, background: T.inset, border: "1px solid " + T.line }}>
          <span style={{ fontSize: 12.5, color: T.mut }}>{ultimo.parcial ? "Hoje até agora (ainda não fechado)" : "Último pregão"} · <span style={{ fontFamily: T.mono }}>{ddmm(ultimo.date)}</span></span>
          <span style={{ flex: "1 1 160px", display: "flex", height: 10, borderRadius: 5, overflow: "hidden", gap: 2, minWidth: 120 }} aria-hidden="true">
            <span style={{ width: (pu == null ? 50 : pu * 100) + "%", background: pu == null ? T.line : T.green }} />
            <span style={{ flex: 1, background: pu == null ? T.line : T.red }} />
          </span>
          <span style={{ fontSize: 13, color: T.text, fontWeight: 700 }}>
            {pu == null ? "sem movimento" : pu === 0.5 ? "Empate" : pu > 0.5 ? `Compradores dominando · ${fmtPct(pu)}` : `Vendedores dominando · ${fmtPct(1 - pu)}`}
          </span>
          <span style={{ fontSize: 12.5, color: T.dim, fontFamily: T.mono }}>diferença {fmtSaldo(ultimo.aa - ultimo.ab)} pts</span>
          {ultimo.abMov != null && <span style={{ fontSize: 12.5, color: T.dim, fontFamily: T.mono }} title="Gap de abertura: da véspera até o fim do 1º candle. Fica fora da conta.">abertura {fmtAbertura(ultimo)}</span>}
          {ultimo.incompleto && <span style={{ fontSize: 12, color: T.gold }}>dados incompletos</span>}
        </div>
      )}

      {!pontos.length ? (
        <Banner tone="gold">Nenhum dia guardado nesse filtro.</Banner>
      ) : tabela ? (
        <div className="fh-scroll-x">
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr>{COLUNAS.map(([th, dica], i) => (
                <th key={i} title={dica} style={{ textAlign: i ? "right" : "left", padding: "8px 10px", fontSize: 10.5, letterSpacing: 0.4, color: T.dim, borderBottom: "1px solid " + T.line, fontWeight: 600, whiteSpace: "nowrap", cursor: dica ? "help" : "default" }}>{th}</th>
              ))}</tr>
            </thead>
            <tbody>
              {pagTabela.slice.map(d => {
                const p = forcaCompra(d.aa, d.ab), td = { padding: "7px 10px", textAlign: "right", fontFamily: T.mono, borderBottom: "1px solid " + T.line, whiteSpace: "nowrap" };
                return (
                  <tr key={d.date}>
                    <td style={{ ...td, textAlign: "left", color: d.parcial ? T.gold : T.mut }} title={d.incompleto ? `Dados incompletos: só de ${d.ini} a ${d.fim}` : undefined}>
                      {ddmm(d.date)}/{String(d.date).slice(0, 4)}{d.parcial ? " *" : d.incompleto ? " †" : regraAntiga(d) ? " ‡" : ""}
                    </td>
                    <td style={{ ...td, color: T.text }}>{fmtPts(d.aa)}</td>
                    <td style={{ ...td, color: T.text }}>{fmtPts(d.ab)}</td>
                    <td style={{ ...td, color: T.text, fontWeight: 700 }}>{fmtSaldo(d.aa - d.ab)}</td>
                    <td style={{ ...td, color: corPct(p), fontWeight: 700 }}>{quemDominou(p)}</td>
                    <td style={{ ...td, color: T.dim }}>{d.na} / {d.nb}</td>
                    <td style={{ ...td, color: T.dim }} title={d.abMov == null ? porqueSemAbertura(d) : undefined}>{fmtAbertura(d)}</td>
                    <td style={{ ...td, color: T.dim }}>{fmtVar(d.vd)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <Pager info={pagTabela} setPage={setPagina} label={parcial ? "pregões (contando hoje)" : "pregões"} />
          <div style={{ fontSize: 11.5, color: T.dim, marginTop: 6 }}>
            {parcial ? "* hoje, ainda não fechado (não entra nas contas abaixo). " : ""}† dia com dados incompletos (faltaram candles no começo ou no fim).
            {pontos.some(regraAntiga) ? " ‡ dia calculado pela regra antiga, com o 1º candle dentro da conta (fica fora das estatísticas)." : ""}
          </div>
          <details style={{ marginTop: 8, fontSize: 12.5, color: T.mut }}>
            <summary style={{ cursor: "pointer", color: T.gold, fontWeight: 600 }}>O que é cada coluna?</summary>
            <dl style={{ margin: "8px 0 0", display: "grid", gap: 6 }}>
              {COLUNAS.filter(c => c[1]).map(([c, dica]) => (
                <div key={c}><dt style={{ display: "inline", fontWeight: 700, color: T.text }}>{(c.charAt(0) + c.slice(1).toLowerCase()).replace("ibov", "Ibovespa")}: </dt><dd style={{ display: "inline", margin: 0 }}>{dica}</dd></div>
              ))}
            </dl>
          </details>
        </div>
      ) : (
        <ForcaChart diarios={pontos} />
      )}

      {stats && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
          <Stat label="Dias dos compradores" value={`${stats.compra} de ${stats.n}`} tone="green" />
          <Stat label="Dias dos vendedores" value={`${stats.venda} de ${stats.n}`} tone="red" />
          <Stat label="Força média dos compradores" value={fmtPct(stats.media)} tone={stats.media > 0.5 ? "green" : stats.media < 0.5 ? "red" : "text"} />
          <Stat label="No dia seguinte, foi junto?" value={stats.segue == null ? "—" : fmtPct(stats.segue)} tone="gold" />
          <Stat label="Sequência atual" value={sq.seq ? (sq.seq > 1 ? `${sq.seq} dias seguidos dos ${sq.lado === "compra" ? "compradores" : "vendedores"}` : `1 dia dos ${sq.lado === "compra" ? "compradores" : "vendedores"}`) : "—"} tone={sq.lado === "compra" ? "green" : sq.lado === "venda" ? "red" : "text"} />
        </div>
      )}

      <MapaHorario dias={dias} parcial={parcial} />

      <div style={{ fontSize: 12.5, color: T.dim, lineHeight: 1.7, display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: T.mut }}>Como ler este estudo</div>
        <div>
          O pregão é dividido em <b style={{ color: T.mut }}>candles de 5 minutos</b>. Somamos quantos pontos o Ibovespa percorreu
          (da mínima à máxima de cada candle) nos candles de <b style={{ color: T.green }}>alta</b> — o lado dos compradores — e nos
          de <b style={{ color: T.red }}>baixa</b> — o lado dos vendedores. Quem somar mais pontos domina o dia.
        </div>
        <div>
          <b style={{ color: T.mut }}>O 1º candle do dia fica de fora.</b> O Ibovespa abre calculado com os preços da véspera e, nos
          primeiros minutos, salta para os preços do dia conforme as ações abrem. Esse 1º candle pode ser enorme (às vezes
          milhares de pontos) e decidiria o dia sozinho. Ele aparece à parte como <b style={{ color: T.mut }}>Abertura</b>, e a conta
          de compradores x vendedores mede só a disputa durante o pregão.
        </div>
        <div>
          Os números ficam grandes porque somam todo o sobe e desce do dia, não só a distância da máxima à mínima: o que vale é
          comparar um lado com o outro.
        </div>
        <div>
          <b style={{ color: T.mut }}>No dia seguinte, foi junto?</b> — quando um lado dominou, em quantas vezes o Ibovespa fechou
          o dia seguinte para o mesmo lado ({plural(stats ? stats.pares : 0, "caso", "casos")} no filtro; aparece a partir de 5).
          Perto de 50% é o mesmo que tirar cara ou coroa. A sequência atual e o último pregão olham sempre o histórico completo.
        </div>
        <div>{plural(dias.length, "dia", "dias")} no filtro · Fonte: brapi (candles de 5 min, com atraso). O histórico é guardado aqui, um dia de cada vez.</div>
      </div>
    </div>
  );
}
