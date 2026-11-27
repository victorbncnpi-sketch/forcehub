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
import { T, Button, Banner, EmptyState, Stat, Loading, MesSelect } from "./ui";

const JANELAS = [{ k: 30, r: "30 dias" }, { k: 60, r: "60 dias" }, { k: 120, r: "6 meses" }, { k: 0, r: "Tudo" }];
const MAPA_MAX_LINHAS = 20;

const fmtPts = (v) => v == null ? "—" : Math.round(v).toLocaleString("pt-BR");
const fmtSaldo = (v) => v == null ? "—" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(Math.round(v)).toLocaleString("pt-BR");
const fmtPct = (p) => p == null ? "—" : Math.round(p * 100) + "%";
const ddmm = (iso) => { const p = String(iso).split("-"); return p.length === 3 ? `${p[2]}/${p[1]}` : iso; };
const dataLonga = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit", year: "numeric" });
// Fração da amplitude que foi das barras compradoras (0 a 1).
export const forcaCompra = (aa, ab) => (aa + ab) > 0 ? aa / (aa + ab) : null;
const ladoDe = (p) => p == null || p === 0.5 ? "neutro" : p > 0.5 ? "compra" : "venda";
const variacaoDia = (d) => d.o ? ((d.c - d.o) / d.o) * 100 : null;
const fmtVar = (v) => v == null ? "—" : (v > 0 ? "+" : "") + v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + "%";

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

function ForcaChart({ pontos }) {
  const [hover, setHover] = useState(null);
  const boxRef = useRef(null);
  const n = pontos.length;
  const W = Math.max(300, useLargura(boxRef)), estreito = W < 640;
  const H = estreito ? 260 : 320, padL = estreito ? 46 : 64, padR = 8, padT = 16, padB = 32;
  const plotW = W - padL - padR, plotH = H - padT - padB;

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
  const h = hover != null ? pontos[hover] : null;
  const hp = h ? forcaCompra(h.aa, h.ab) : null;

  return (
    <div ref={boxRef} style={{ position: "relative" }} onMouseMove={onMove} onMouseLeave={() => setHover(null)}
      onTouchStart={(e) => e.touches[0] && onMove(e.touches[0])}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", display: "block", overflow: "visible" }} role="img"
        aria-label="Amplitude das barras compradoras (para cima) e vendedoras (para baixo) do Ibovespa por pregão, em pontos">
        {ticks.map((v, i) => (
          <g key={i}>
            <line x1={padL} y1={y(v)} x2={padL + plotW} y2={y(v)} stroke={T.line} strokeWidth="1" opacity={v === 0 ? 1 : 0.45} />
            <text x={padL - 10} y={y(v) + 4} textAnchor="end" fontSize="12" fill={T.dim} fontFamily={T.mono}>{fmtPts(Math.abs(v))}</text>
          </g>
        ))}
        <text x={padL + 6} y={padT + 12} fontSize="11.5" fill={T.mut} fontFamily={T.sans}>▲ compradoras</text>
        <text x={padL + 6} y={padT + plotH - 6} fontSize="11.5" fill={T.mut} fontFamily={T.sans}>▼ vendedoras</text>

        {hover != null && <rect x={cx(hover) - slot / 2} y={padT} width={slot} height={plotH} fill={T.text} opacity="0.05" />}

        {pontos.map((p, i) => {
          const x = cx(i) - bw / 2, op = p.parcial ? 0.45 : 1;
          const saldo = p.aa - p.ab;
          return (
            <g key={p.date} opacity={op}>
              <path d={barra(x, bw, y(0) - GAP, y(p.aa))} fill={T.green} />
              <path d={barra(x, bw, y(0) + GAP, y(-p.ab))} fill={T.red} />
              {bw >= 4 && <line x1={x - 2} x2={x + bw + 2} y1={y(saldo)} y2={y(saldo)} stroke={T.text} strokeWidth="2" strokeLinecap="round" />}
            </g>
          );
        })}

        {pontos.map((p, i) => (i % stepX === 0 || i === n - 1) && (i === n - 1 || n - 1 - i >= stepX / 2) ? (
          <text key={p.date} x={cx(i)} y={H - 8} textAnchor="middle" fontSize="12" fill={T.dim} fontFamily={T.mono}>{ddmm(p.date)}</text>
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
            {dataLonga(h.date)}{h.parcial ? " · em andamento" : ""}
          </div>
          {[
            [T.green, "Compradoras", fmtPts(h.aa) + " pts", h.na + " barras"],
            [T.red, "Vendedoras", fmtPts(h.ab) + " pts", h.nb + " barras"],
          ].map(([c, l, v, s]) => (
            <div key={l} style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, marginTop: 3 }}>
              <span style={{ width: 9, height: 9, borderRadius: 2, background: c, flexShrink: 0 }} />
              <span style={{ color: T.mut, flex: 1 }}>{l}</span>
              <span style={{ color: T.text, fontFamily: T.mono, fontWeight: 600 }}>{v}</span>
              <span style={{ color: T.dim, fontFamily: T.mono, fontSize: 11, minWidth: 64, textAlign: "right" }}>{s}</span>
            </div>
          ))}
          <div style={{ display: "flex", gap: 7, fontSize: 12.5, marginTop: 6, paddingTop: 6, borderTop: "1px solid " + T.line }}>
            <span style={{ color: T.mut, flex: 1 }}>Saldo</span>
            <span style={{ color: T.text, fontFamily: T.mono, fontWeight: 700 }}>{fmtSaldo(h.aa - h.ab)} pts</span>
          </div>
          <div style={{ display: "flex", gap: 7, fontSize: 12.5, marginTop: 3 }}>
            <span style={{ color: T.mut, flex: 1 }}>Força compradora</span>
            <span style={{ color: T.text, fontFamily: T.mono, fontWeight: 700 }}>{fmtPct(hp)}</span>
          </div>
          <div style={{ display: "flex", gap: 7, fontSize: 11.5, marginTop: 3, color: T.dim }}>
            <span style={{ flex: 1 }}>IBOV abertura → fechamento</span>
            <span style={{ fontFamily: T.mono }}>{fmtVar(variacaoDia(h))}</span>
          </div>
        </div>
      )}
    </div>
  );
}

// Mapa por horário. `dias` em ordem crescente; a linha "Média" soma todos eles,
// as linhas de baixo mostram os últimos MAPA_MAX_LINHAS (o mais recente no topo).
function MapaHorario({ dias, parcial }) {
  const [sel, setSel] = useState(null);
  const base = dias.filter(d => d.jan);
  const todos = parcial ? [...base, parcial] : base;

  // Janelas que aparecem em pelo menos 20% dos pregões (corta barras perdidas
  // de leilão/after que só aparecem de vez em quando).
  const janelas = useMemo(() => {
    const freq = {};
    for (const d of todos) for (const k of Object.keys(d.jan || {})) freq[k] = (freq[k] || 0) + 1;
    const min = Math.max(1, Math.ceil(todos.length * 0.2));
    return Object.keys(freq).filter(k => freq[k] >= min).sort();
  }, [todos]);
  const media = useMemo(() => {
    const m = {};
    for (const k of janelas) {
      let aa = 0, ab = 0;
      for (const d of base) { const j = d.jan && d.jan[k]; if (j) { aa += j[0]; ab += j[1]; } }
      m[k] = [aa, ab];
    }
    return m;
  }, [base, janelas]);
  if (!janelas.length) return null;

  const linhas = base.slice(-MAPA_MAX_LINHAS).reverse();
  if (parcial) linhas.unshift(parcial);
  const cols = `52px repeat(${janelas.length}, minmax(0, 1fr))`;
  const fimJanela = (k) => { const [h, m] = k.split(":").map(Number); const t = h * 60 + m + 30; return String(Math.floor(t / 60)).padStart(2, "0") + ":" + String(t % 60).padStart(2, "0"); };
  const info = (rotulo, k, v) => setSel({ rotulo, k, aa: v ? v[0] : 0, ab: v ? v[1] : 0 });
  const selP = sel ? forcaCompra(sel.aa, sel.ab) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <div style={{ fontSize: 14, fontWeight: 700, color: T.text }}>Quem domina em cada horário</div>
        <div style={{ fontSize: 12, color: T.dim }}>janelas de 30 min · Média = todos os {base.length} pregões do filtro</div>
      </div>

      <div role="grid" aria-label="Domínio comprador ou vendedor por janela de 30 minutos" style={{ display: "grid", gridTemplateColumns: cols, gap: 2 }}>
        <div />
        {janelas.map(k => (
          <div key={k} style={{ fontSize: 10.5, color: T.dim, fontFamily: T.mono, textAlign: "left", paddingBottom: 3, whiteSpace: "nowrap", overflow: "visible" }}>
            {k.endsWith(":00") ? k.slice(0, 2) + "h" : ""}
          </div>
        ))}

        <div style={{ fontSize: 11.5, color: T.gold, fontWeight: 700, display: "flex", alignItems: "center" }}>Média</div>
        {janelas.map(k => {
          const v = media[k], p = forcaCompra(v[0], v[1]);
          const ativo = sel && sel.rotulo === "Média" && sel.k === k;
          return (
            <button key={k} className="fh-btn" onMouseEnter={() => info("Média", k, v)} onFocus={() => info("Média", k, v)} onClick={() => info("Média", k, v)}
              aria-label={`Média ${k}: ${fmtPct(p)} compradora`}
              style={{ height: 30, padding: 0, borderRadius: 4, border: ativo ? "1px solid " + T.text : "1px solid " + T.lineGold, background: corDominio(v[0], v[1]), color: T.text, fontSize: 10.5, fontFamily: T.mono, fontWeight: 700, minWidth: 0, overflow: "hidden" }}>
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
            <b style={{ color: T.text, fontFamily: T.mono }}>{sel.rotulo === "Média" ? "Média do período" : sel.rotulo} · {sel.k}–{fimJanela(sel.k)}</b>
            <span><span style={{ color: T.green }}>■</span> compradoras {fmtPts(sel.aa)} pts</span>
            <span><span style={{ color: T.red }}>■</span> vendedoras {fmtPts(sel.ab)} pts</span>
            <span>força compradora <b style={{ color: T.text }}>{fmtPct(selP)}</b></span>
          </>
        ) : <span style={{ color: T.dim }}>Passe o mouse ou toque num quadrado para ver os números. O número na linha Média é a % da amplitude que foi compradora.</span>}
      </div>

      {/* Legenda da escala divergente */}
      <div style={{ display: "flex", alignItems: "center", gap: 10, fontSize: 11.5, color: T.dim, flexWrap: "wrap" }}>
        <span>Vendedora</span>
        <span style={{ display: "flex", gap: 2 }}>
          {[[0, 1], [0.25, 1], [0.6, 1], [1, 1], [1, 0.6], [1, 0.25], [1, 0]].map(([a, b], i) => (
            <span key={i} style={{ width: 16, height: 10, borderRadius: 2, background: corDominio(a, b) }} />
          ))}
        </span>
        <span>Compradora</span>
        <span style={{ marginLeft: 6 }}>· cinza = equilíbrio</span>
      </div>
    </div>
  );
}

function Linha({ d, janelas, sel, info }) {
  const rotulo = ddmm(d.date) + (d.parcial ? "*" : "");
  return (
    <>
      <div style={{ fontSize: 11, color: d.parcial ? T.gold : T.mut, fontFamily: T.mono, display: "flex", alignItems: "center" }} title={d.parcial ? "Pregão em andamento" : dataLonga(d.date)}>{rotulo}</div>
      {janelas.map(k => {
        const v = d.jan && d.jan[k];
        const ativo = sel && sel.rotulo === rotulo && sel.k === k;
        return (
          <div key={k} onMouseEnter={() => info(rotulo, k, v)} onClick={() => info(rotulo, k, v)}
            style={{ height: 18, borderRadius: 3, background: v ? corDominio(v[0], v[1]) : "transparent", border: ativo ? "1px solid " + T.text : v ? "none" : "1px dashed " + T.line, opacity: d.parcial ? 0.6 : 1, cursor: "pointer" }} />
        );
      })}
    </>
  );
}

export default function EstudoFluxo() {
  const [dados, setDados] = useState(null);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [janela, setJanela] = useState(30);
  const [tabela, setTabela] = useState(false);
  const [aviso, setAviso] = useState("");

  const carregar = async (refresh) => {
    setCarregando(true); setErro(""); setAviso("");
    try {
      const j = await api.get("/api/market?kind=fluxo" + (refresh ? "&refresh=1" : ""));
      setDados({ dias: Array.isArray(j.dias) ? j.dias : [], parcial: j.parcial || null, updatedAt: j.updatedAt });
      if (j.coleta && j.coleta.ok === false) setAviso("A fonte não respondeu agora (" + (j.coleta.error || "erro") + "). Mostrando o que já está guardado.");
    } catch (e) { setErro(e.message); }
    finally { setCarregando(false); }
  };
  useEffect(() => { carregar(false); }, []);

  const dias = useMemo(() => {
    const todos = (dados && dados.dias) || [];
    if (ehMes(janela)) return todos.filter(d => String(d.date).startsWith(janela));
    return janela ? todos.slice(-janela) : todos;
  }, [dados, janela]);
  // O pregão em andamento só aparece na visão "recente" (não num mês fechado).
  const parcial = dados && dados.parcial && !ehMes(janela) ? { ...dados.parcial, parcial: true } : null;
  const pontos = useMemo(() => parcial ? [...dias, parcial] : dias, [dias, parcial]);
  const meses = useMemo(() => mesesDe(((dados && dados.dias) || []).map(d => String(d.date).slice(0, 7))), [dados]);

  const stats = useMemo(() => {
    if (!dias.length) return null;
    const ps = dias.map(d => forcaCompra(d.aa, d.ab)).filter(p => p != null);
    const compra = ps.filter(p => p > 0.5).length, venda = ps.filter(p => p < 0.5).length;
    let bate = 0, conta = 0;
    for (const d of dias) {
      const p = forcaCompra(d.aa, d.ab), v = variacaoDia(d);
      if (p == null || p === 0.5 || v == null || v === 0) continue;
      conta++; if ((p > 0.5) === (v > 0)) bate++;
    }
    // Sequência: quantos pregões seguidos, do mais recente para trás, do mesmo lado.
    let seq = 0, ladoSeq = null;
    for (let i = dias.length - 1; i >= 0; i--) {
      const l = ladoDe(forcaCompra(dias[i].aa, dias[i].ab));
      if (l === "neutro") break;
      if (ladoSeq == null) ladoSeq = l;
      if (l !== ladoSeq) break;
      seq++;
    }
    return {
      n: ps.length, compra, venda,
      media: ps.length ? ps.reduce((s, p) => s + p, 0) / ps.length : null,
      concord: conta ? bate / conta : null, seq, ladoSeq,
    };
  }, [dias]);

  const Toggle = ({ opcoes, valor, set }) => (
    <div style={{ display: "flex", background: T.inset, border: "1px solid " + T.line, borderRadius: 8, padding: 2, gap: 2 }}>
      {opcoes.map(o => (
        <button key={String(o.k)} className="fh-btn" onClick={() => set(o.k)}
          style={{ background: valor === o.k ? T.goldSoft : "transparent", color: valor === o.k ? T.gold : T.mut, border: "1px solid " + (valor === o.k ? T.lineGold : "transparent"), padding: "5px 11px", fontSize: 12.5 }}>
          {o.r}
        </button>
      ))}
    </div>
  );

  if (carregando && !dados) return <Loading label="Carregando a força compradora x vendedora..." />;
  if (erro) return <Banner tone="red">{erro} <button className="fh-btn" onClick={() => carregar(false)} style={{ background: "transparent", border: "none", color: T.gold, textDecoration: "underline", padding: 0, marginLeft: 6 }}>tentar de novo</button></Banner>;

  if (!((dados && dados.dias) || []).length && !(dados && dados.parcial)) {
    return (
      <EmptyState icon="🕯️" title="A série começa a ser formada a partir de hoje"
        desc="Todo dia, depois do fechamento, o pregão do Ibovespa é resumido a partir das barras de 5 minutos e guardado aqui. A fonte guarda só a última semana, então o histórico cresce um pregão por dia.">
        <Button variant="gold" size="sm" onClick={() => carregar(true)} disabled={carregando}>{carregando ? "Coletando..." : "Coletar agora"}</Button>
        {aviso && <div style={{ fontSize: 12, color: T.dim, maxWidth: 440 }}>{aviso}</div>}
      </EmptyState>
    );
  }

  const ultimo = pontos[pontos.length - 1];
  const pu = ultimo ? forcaCompra(ultimo.aa, ultimo.ab) : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <Toggle opcoes={JANELAS} valor={janela} set={setJanela} />
        <MesSelect meses={meses} value={janela} onChange={setJanela} />
        <div style={{ flex: 1 }} />
        <Button variant="ghost" size="sm" onClick={() => setTabela(t => !t)}>{tabela ? "Ver gráfico" : "Ver tabela"}</Button>
        <Button variant="ghost" size="sm" onClick={() => carregar(true)} disabled={carregando}>{carregando ? "Atualizando..." : "Atualizar"}</Button>
      </div>
      {aviso && <Banner tone="gold">{aviso}</Banner>}

      {/* Leitura rápida do último pregão */}
      {ultimo && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "10px 14px", borderRadius: 10, background: T.inset, border: "1px solid " + T.line }}>
          <span style={{ fontSize: 12.5, color: T.mut }}>{ultimo.parcial ? "Pregão de hoje (em andamento)" : "Último pregão"} · <span style={{ fontFamily: T.mono }}>{ddmm(ultimo.date)}</span></span>
          <span style={{ flex: "1 1 160px", display: "flex", height: 10, borderRadius: 5, overflow: "hidden", gap: 2, minWidth: 120 }} aria-hidden="true">
            <span style={{ width: (pu == null ? 50 : pu * 100) + "%", background: T.green }} />
            <span style={{ flex: 1, background: T.red }} />
          </span>
          <span style={{ fontSize: 13, color: T.text, fontWeight: 700 }}>
            {pu == null ? "—" : pu >= 0.5 ? `${fmtPct(pu)} compradora` : `${fmtPct(1 - pu)} vendedora`}
          </span>
          <span style={{ fontSize: 12.5, color: T.dim, fontFamily: T.mono }}>saldo {fmtSaldo(ultimo.aa - ultimo.ab)} pts</span>
        </div>
      )}

      {/* Legenda */}
      <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
        {[[T.green, "Barras compradoras (fecharam acima da abertura)"], [T.red, "Barras vendedoras (fecharam abaixo)"]].map(([c, l]) => (
          <span key={l} style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, color: T.mut }}>
            <span style={{ width: 11, height: 11, borderRadius: 3, background: c }} />{l}
          </span>
        ))}
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, color: T.mut }}>
          <span style={{ width: 16, height: 2, borderRadius: 1, background: T.text }} />Saldo (compra − venda)
        </span>
      </div>

      {!pontos.length ? (
        <Banner tone="gold">Nenhum pregão guardado nesse filtro.</Banner>
      ) : tabela ? (
        <div className="fh-scroll-x">
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr>{["DIA", "COMPRADORAS", "VENDEDORAS", "SALDO", "FORÇA COMPRA", "BARRAS ↑ / ↓", "IBOV NO DIA"].map((th, i) => (
                <th key={i} style={{ textAlign: i ? "right" : "left", padding: "8px 10px", fontSize: 10.5, letterSpacing: 0.4, color: T.dim, borderBottom: "1px solid " + T.line, fontWeight: 600, whiteSpace: "nowrap" }}>{th}</th>
              ))}</tr>
            </thead>
            <tbody>
              {pontos.slice().reverse().map(d => {
                const p = forcaCompra(d.aa, d.ab), td = { padding: "7px 10px", textAlign: "right", fontFamily: T.mono, borderBottom: "1px solid " + T.line, whiteSpace: "nowrap" };
                return (
                  <tr key={d.date}>
                    <td style={{ ...td, textAlign: "left", color: d.parcial ? T.gold : T.mut }}>{ddmm(d.date)}/{String(d.date).slice(0, 4)}{d.parcial ? " *" : ""}</td>
                    <td style={{ ...td, color: T.text }}>{fmtPts(d.aa)}</td>
                    <td style={{ ...td, color: T.text }}>{fmtPts(d.ab)}</td>
                    <td style={{ ...td, color: T.text, fontWeight: 700 }}>{fmtSaldo(d.aa - d.ab)}</td>
                    <td style={{ ...td, color: p > 0.5 ? T.green : p < 0.5 ? T.red : T.mut, fontWeight: 700 }}>{fmtPct(p)}</td>
                    <td style={{ ...td, color: T.dim }}>{d.na} / {d.nb}</td>
                    <td style={{ ...td, color: T.dim }}>{fmtVar(variacaoDia(d))}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {parcial && <div style={{ fontSize: 11.5, color: T.dim, marginTop: 6 }}>* pregão em andamento — não entra nas estatísticas.</div>}
        </div>
      ) : (
        <ForcaChart pontos={pontos} />
      )}

      {stats && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
          <Stat label="Dias compradores" value={`${stats.compra} de ${stats.n}`} tone="green" />
          <Stat label="Dias vendedores" value={`${stats.venda} de ${stats.n}`} tone="red" />
          <Stat label="Força compradora média" value={fmtPct(stats.media)} tone={stats.media > 0.5 ? "green" : stats.media < 0.5 ? "red" : "text"} />
          <Stat label="Lado forte = direção do dia" value={fmtPct(stats.concord)} tone="gold" />
          <Stat label="Sequência atual" value={stats.seq ? `${stats.seq} ${stats.ladoSeq === "compra" ? (stats.seq > 1 ? "compradores" : "comprador") : (stats.seq > 1 ? "vendedores" : "vendedor")}` : "—"} tone={stats.ladoSeq === "compra" ? "green" : stats.ladoSeq === "venda" ? "red" : "text"} />
        </div>
      )}

      <MapaHorario dias={dias} parcial={parcial} />

      <div style={{ fontSize: 12, color: T.dim, lineHeight: 1.65 }}>
        Cada pregão do Ibovespa é dividido em barras de 5 minutos. A amplitude (máxima − mínima) das barras que fecharam acima
        da abertura soma para o lado <b style={{ color: T.mut }}>comprador</b>; a das que fecharam abaixo, para o <b style={{ color: T.mut }}>vendedor</b>.
        Barras sem corpo ficam de fora. "Lado forte = direção do dia" mede em quantos pregões o lado com mais amplitude
        coincidiu com a direção do índice da abertura ao fechamento. {dias.length} pregões no filtro.
        Fonte: brapi (barras de 5 min, com atraso); o histórico é acumulado aqui um pregão por dia.
      </div>
    </div>
  );
}
