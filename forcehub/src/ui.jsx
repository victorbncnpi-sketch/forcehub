// src/ui.jsx — Design system do FORCE HUB AI
// Tokens de tema + componentes reutilizáveis. Mantém a identidade preto/dourado,
// mas com layout mais limpo: sans-serif para textos, monospace só para números.
import { useEffect, useState } from "react";
import { ehMes, rotuloMes } from "./shared";

export const T = {
  bg: "#0a0a0b",
  panel: "#121214",
  panel2: "#17171a",
  inset: "#0e0e10",
  line: "#26262c",
  lineGold: "#3b2f05",
  text: "#ffffff",
  mut: "#c2c2cc",
  dim: "#8f8f9b",
  gold: "#fbbf24",
  goldSoft: "#1c1605",
  green: "#22c55e",
  red: "#ef4444",
  blue: "#818cf8",
  purple: "#c4b5fd",
  sans: "'Inter', system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif",
  mono: "'JetBrains Mono', 'SF Mono', ui-monospace, Menlo, monospace",
  // Séries de gráfico (ordem fixa: série 1, série 2, ...). Tons próprios, mais
  // fechados que o ouro/azul da interface: sobre o fundo escuro dos painéis eles
  // ficam dentro da faixa de luminosidade legível e mantêm separação alta para
  // daltonismo (ΔE ~29 em protanopia). Não reaproveitar T.gold/T.blue aqui: são
  // claros demais para traço fino e "vibram" no preto.
  s1: "#bd880c",
  s2: "#7078ea",
};

const TONES = { gold: T.gold, green: T.green, red: T.red, blue: T.blue, mut: T.mut, purple: T.purple, text: T.text };
const tone = (t) => TONES[t] || t;

export const GLOBAL_CSS = `
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body, #root { height: 100%; }
body { background: ${T.bg}; color: ${T.text}; font-family: ${T.sans}; -webkit-font-smoothing: antialiased; }
button { font-family: inherit; }
input, textarea { font-family: inherit; }
::-webkit-scrollbar { width: 8px; height: 8px; }
::-webkit-scrollbar-track { background: transparent; }
::-webkit-scrollbar-thumb { background: #2a2a30; border-radius: 8px; }
::-webkit-scrollbar-thumb:hover { background: #3a3a42; }
::placeholder { color: ${T.dim}; }
@keyframes fh-pulse { 0%,100% { opacity: .3; transform: scale(.8); } 50% { opacity: 1; transform: scale(1); } }
@keyframes fh-spin { to { transform: rotate(360deg); } }
@keyframes fh-fade { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }

.fh-side-mini { display: none !important; }
.fh-shell { display: grid; grid-template-columns: 232px 1fr; grid-template-rows: 100vh; height: 100vh; overflow: hidden; }
.fh-side { display: flex; flex-direction: column; background: #101012; border-right: 1px solid ${T.line}; min-height: 0; }
.fh-main { display: flex; flex-direction: column; min-width: 0; min-height: 0; height: 100%; overflow: hidden; }
.fh-body { flex: 1; display: flex; flex-direction: column; min-height: 0; }
.fh-page { flex: 1; min-height: 0; overflow-y: auto; padding: 24px; animation: fh-fade .22s ease; }
/* Quando a página é um flex column, os filhos não devem encolher para caber:
   precisam manter a altura natural para a página ROLAR (senão SVGs colapsam e
   Cards com overflow:hidden cortam o conteúdo em vez de rolar). */
.fh-page > * { flex-shrink: 0; }
.fh-scroll-x { overflow-x: auto; }
.fh-card-hover { transition: border-color .15s, transform .15s; }
.fh-card-hover:hover { border-color: ${T.lineGold}; transform: translateY(-2px); }
.fh-btn:focus-visible, .fh-input:focus-visible, .fh-navitem:focus-visible { outline: 2px solid ${T.gold}; outline-offset: 2px; }
.fh-navitem { display: flex; align-items: center; gap: 12px; padding: 11px 13px; border-radius: 10px; cursor: pointer; color: ${T.mut}; border: 1px solid transparent; transition: all .15s; }
.fh-navitem:hover { background: ${T.panel2}; color: ${T.text}; }
.fh-navitem.active { background: ${T.goldSoft}; color: ${T.gold}; border-color: ${T.lineGold}; }
.fh-btn { cursor: pointer; border-radius: 9px; font-weight: 600; display: inline-flex; align-items: center; justify-content: center; gap: 8px; transition: all .15s; white-space: nowrap; }
.fh-btn:hover:not(:disabled) { filter: brightness(1.12); }
.fh-btn:disabled { opacity: .45; cursor: not-allowed; }
.fh-input { width: 100%; background: ${T.inset}; border: 1px solid ${T.line}; border-radius: 8px; padding: 11px 13px; color: ${T.text}; font-size: 14px; outline: none; transition: border-color .15s; }
.fh-input:focus { border-color: ${T.gold}; }
.fh-card { background: ${T.panel}; border: 1px solid ${T.line}; border-radius: 14px; }
.fh-news-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; align-items: start; }
/* Tela de análise do Personal Trader: conteúdo + lateral com o Quadro. Abaixo
   de 1100px a lateral desce, senão o Quadro espreme os três painéis. */
@media (max-width: 1100px) { .fh-analise { grid-template-columns: 1fr !important; } }
@media (max-width: 960px) { .fh-news-grid { grid-template-columns: 1fr; } }

@media (max-width: 860px) {
  .fh-shell { grid-template-columns: 64px 1fr; }
  /* !important: o perfil tem display inline (flex) que venceria a classe. */
  .fh-nav-label, .fh-brand-text, .fh-side-detail { display: none !important; }
  .fh-side-mini { display: flex !important; }
  .fh-side-rodape { flex-direction: column; gap: 10px !important; }
  /* Fora da barra lateral (ex.: página pública de oferta) o nome continua. */
  .fh-logo-full .fh-brand-text { display: inline; }
  .fh-page { padding: 16px; }
}
@media (max-width: 720px) {
  .fh-diary { position: fixed !important; inset: 0; width: auto !important; z-index: 80; }
}
/* Painel de notificações: sai do rodapé da barra lateral, perto do sino. */
.fh-notif-painel { position: fixed; left: 240px; bottom: 14px; width: 460px; max-height: min(680px, calc(100vh - 28px)); z-index: 90; display: flex; flex-direction: column; animation: fh-fade .15s ease; }
@media (max-width: 860px) { .fh-notif-painel { left: 72px; right: 8px; width: auto; } }
@media (max-width: 520px) { .fh-notif-painel { left: 8px; right: 8px; top: 8px; bottom: 8px; max-height: none; } }
.fh-notif-item { display: flex; gap: 10px; padding: 11px 14px; border-bottom: 1px solid ${T.line}; align-items: flex-start; background: transparent; transition: background .12s; }
.fh-notif-item[data-estado="nova"] { background: rgba(251,191,36,.04); }
.fh-notif-item[data-estado="marcada"] { background: ${T.goldSoft}; }
.fh-notif-item:hover { background: ${T.panel2}; }
.fh-notif-acoes { display: flex; gap: 2px; opacity: 0; transition: opacity .12s; flex-shrink: 0; }
.fh-notif-acoes button { background: transparent; border: none; width: 30px; height: 30px; padding: 0; border-radius: 7px; }
.fh-notif-acoes button:hover { background: ${T.line}; }
.fh-notif-item:hover .fh-notif-acoes, .fh-notif-item:focus-within .fh-notif-acoes { opacity: 1; }
/* Toque: sem "passar o mouse", as ações ficam sempre à vista e maiores. */
@media (hover: none) { .fh-notif-acoes { opacity: 1 !important; gap: 6px; } .fh-notif-acoes button { width: 36px; height: 36px; } }
`;

export function GlobalStyle() {
  return <style>{GLOBAL_CSS}</style>;
}

export function Logo({ size = 20 }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
      <span style={{ width: Math.round(size * 0.45), height: Math.round(size * 0.45), borderRadius: "50%", background: T.gold, boxShadow: `0 0 ${size * 0.55}px ${T.gold}`, flexShrink: 0 }} />
      <span className="fh-brand-text" style={{ fontWeight: 800, letterSpacing: 1, fontSize: size }}>
        <span style={{ color: T.gold }}>FORCE</span><span style={{ color: T.text }}>HUB</span>
      </span>
      <span className="fh-brand-text" style={{ background: T.gold, color: "#000", fontSize: Math.round(size * 0.52), fontWeight: 800, padding: "1px 6px", borderRadius: 5 }}>AI</span>
    </div>
  );
}

const BTN_VARIANTS = {
  primary: { background: T.gold, color: "#0a0a0b", border: "1px solid " + T.gold },
  gold:    { background: T.goldSoft, color: T.gold, border: "1px solid " + T.lineGold },
  ghost:   { background: "transparent", color: T.mut, border: "1px solid " + T.line },
  success: { background: "#0c1f0c", color: T.green, border: "1px solid " + T.green },
  danger:  { background: "#1f0c0c", color: T.red, border: "1px solid " + T.red },
};
const BTN_SIZES = { sm: { padding: "7px 12px", fontSize: 13 }, md: { padding: "10px 16px", fontSize: 14 }, lg: { padding: "13px 20px", fontSize: 15 } };

export function Button({ variant = "primary", size = "md", style, children, ...rest }) {
  return (
    <button className="fh-btn" style={{ ...BTN_VARIANTS[variant] || BTN_VARIANTS.primary, ...BTN_SIZES[size], ...style }} {...rest}>
      {children}
    </button>
  );
}

export function Badge({ tone: t = "gold", children, style }) {
  const c = tone(t);
  return (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 5, fontSize: 11, fontWeight: 700, letterSpacing: 0.4, color: c, background: c + "1a", border: "1px solid " + c + "40", padding: "3px 8px", borderRadius: 6, fontFamily: T.mono, ...style }}>
      {children}
    </span>
  );
}

export function Card({ children, style, className, ...rest }) {
  return <div className={"fh-card" + (className ? " " + className : "")} style={style} {...rest}>{children}</div>;
}

export function Field({ label, hint, children, style }) {
  return (
    <label style={{ display: "block", ...style }}>
      {label && <div style={{ fontSize: 11, color: T.mut, marginBottom: 6, letterSpacing: 0.4, textTransform: "uppercase" }}>{label}</div>}
      {children}
      {hint && <div style={{ fontSize: 11, color: T.dim, marginTop: 5 }}>{hint}</div>}
    </label>
  );
}

export function Input({ style, mono, ...rest }) {
  return <input className="fh-input" style={{ fontFamily: mono ? T.mono : T.sans, ...style }} {...rest} />;
}

export function EmptyState({ icon, title, desc, children }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", padding: "56px 20px", gap: 12 }}>
      <div style={{ fontSize: 44, opacity: 0.9 }}>{icon}</div>
      <div style={{ fontSize: 16, color: T.text, fontWeight: 600 }}>{title}</div>
      {desc && <div style={{ fontSize: 14, color: T.mut, maxWidth: 440, lineHeight: 1.6 }}>{desc}</div>}
      {children && <div style={{ display: "flex", gap: 10, marginTop: 8, flexWrap: "wrap", justifyContent: "center" }}>{children}</div>}
    </div>
  );
}

export function Stat({ label, value, tone: t = "text", mono = true }) {
  return (
    <Card style={{ padding: "14px 16px" }}>
      <div style={{ fontSize: 11, color: T.mut, letterSpacing: 0.5, textTransform: "uppercase", marginBottom: 7 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: tone(t), fontFamily: mono ? T.mono : T.sans }}>{value}</div>
    </Card>
  );
}

export function Banner({ tone: t = "gold", children }) {
  const c = tone(t);
  return (
    <div style={{ background: c + "14", border: "1px solid " + c + "55", borderRadius: 10, padding: "11px 16px", color: c, fontSize: 14, display: "flex", alignItems: "center", gap: 8 }}>
      <span>⚠</span><span>{children}</span>
    </div>
  );
}

// Aviso evidente (educacional/legal): borda dourada, título em destaque e texto
// branco legível. Para deixar claro que sugestões/análises são informativas e
// avisos de delay das cotações.
export function Disclaimer({ title = "Aviso importante", icon = "⚠️", children, style }) {
  return (
    <div style={{ display: "flex", gap: 11, alignItems: "flex-start", background: T.goldSoft, border: "1px solid " + T.gold + "66", borderLeft: "3px solid " + T.gold, borderRadius: 10, padding: "12px 15px", ...style }}>
      <span style={{ fontSize: 17, lineHeight: 1.25, flexShrink: 0 }}>{icon}</span>
      <div style={{ minWidth: 0 }}>
        {title && <div style={{ fontSize: 12.5, fontWeight: 800, color: T.gold, letterSpacing: 0.3, marginBottom: 3, textTransform: "uppercase" }}>{title}</div>}
        <div style={{ fontSize: 13, color: T.text, lineHeight: 1.6 }}>{children}</div>
      </div>
    </div>
  );
}

export function Tabs({ items, value, onChange }) {
  return (
    <div style={{ display: "flex", gap: 4, borderBottom: "1px solid " + T.line }}>
      {items.map(it => {
        const active = it.key === value;
        return (
          <button key={it.key} className="fh-btn" onClick={() => onChange(it.key)}
            style={{ background: "transparent", border: "none", borderRadius: 0, borderBottom: "2px solid " + (active ? T.gold : "transparent"), color: active ? T.gold : T.mut, padding: "11px 16px", fontSize: 14, fontWeight: 600 }}>
            {it.label}
          </button>
        );
      })}
    </div>
  );
}

// Seletor de mês que fica ao lado dos chips de período. `meses` são as chaves
// "AAAA-MM" com dados (mais recente primeiro); `value` é o período atual, que
// pode ser um chip ("30d", "tudo"...) ou um mês. Com mês escolhido ele acende
// como chip ativo. Se o mês escolhido some da lista (troca de conta, p. ex.),
// ele continua na lista para o seletor não mostrar um mês que não é o filtrado.
export function MesSelect({ meses, value, onChange, style }) {
  const on = ehMes(value);
  const lista = on && !meses.includes(value) ? [value, ...meses].sort().reverse() : meses;
  if (!lista.length) return null;
  return (
    <select className="fh-btn" aria-label="Filtrar por mês" value={on ? value : ""} onChange={e => onChange(e.target.value)}
      style={{ padding: "6px 10px", borderRadius: 8, fontSize: 12, fontWeight: 600, colorScheme: "dark", border: "1px solid " + (on ? T.lineGold : T.line), background: on ? T.goldSoft : "transparent", color: on ? T.gold : T.mut, ...style }}>
      <option value="" disabled style={{ background: T.panel, color: T.dim }}>Mês…</option>
      {lista.map(m => <option key={m} value={m} style={{ background: T.panel, color: T.text }}>{rotuloMes(m)}</option>)}
    </select>
  );
}

export function Modal({ title, onClose, children, width = 560 }) {
  useEffect(() => {
    const onKey = e => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div onClick={onClose} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.78)", backdropFilter: "blur(3px)", zIndex: 100, display: "flex", alignItems: "center", justifyContent: "center", padding: 16, animation: "fh-fade .15s ease" }}>
      <div onClick={e => e.stopPropagation()} className="fh-card" style={{ width, maxWidth: "100%", maxHeight: "90vh", overflowY: "auto", borderColor: T.lineGold }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "15px 20px", borderBottom: "1px solid " + T.line, position: "sticky", top: 0, background: T.panel }}>
          <span style={{ fontSize: 15, fontWeight: 700, color: T.gold, letterSpacing: 0.3 }}>{title}</span>
          <button className="fh-btn" onClick={onClose} style={{ background: "transparent", color: T.mut, border: "none", fontSize: 22, width: 32, height: 32 }}>×</button>
        </div>
        <div style={{ padding: 20 }}>{children}</div>
      </div>
    </div>
  );
}

// Seção expansível (acordeão). Base das páginas que crescem por blocos, como
// Estudos: o cabeçalho fica sempre visível e o conteúdo só monta quando aberto
// (evita buscar dados de estudos que ninguém abriu).
export function Section({ title, desc, icon, defaultOpen = false, right, children }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <Card style={{ overflow: "hidden" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 12, background: T.panel2, borderBottom: open ? "1px solid " + T.line : "none" }}>
        <button
          className="fh-btn" onClick={() => setOpen(o => !o)} aria-expanded={open}
          style={{ flex: 1, minWidth: 0, background: "transparent", border: "none", borderRadius: 0, padding: "15px 18px", display: "flex", alignItems: "center", gap: 12, textAlign: "left", justifyContent: "flex-start", whiteSpace: "normal" }}>
          <span style={{ color: open ? T.gold : T.dim, transform: open ? "none" : "rotate(-90deg)", transition: "transform .18s, color .18s", display: "flex" }}>
            <Icon name="chevron" size={17} />
          </span>
          {icon && <span style={{ fontSize: 17, lineHeight: 1, flexShrink: 0 }}>{icon}</span>}
          <span style={{ minWidth: 0 }}>
            <span style={{ display: "block", fontSize: 15, fontWeight: 700, color: T.text }}>{title}</span>
            {desc && <span style={{ display: "block", fontSize: 12.5, color: T.dim, marginTop: 3, fontWeight: 400 }}>{desc}</span>}
          </span>
        </button>
        {right && <div style={{ padding: "0 18px 0 0", flexShrink: 0 }}>{right}</div>}
      </div>
      {open && <div style={{ padding: 18, animation: "fh-fade .18s ease" }}>{children}</div>}
    </Card>
  );
}

// ─── Confirmação (substitui window.confirm por um modal do próprio tema) ──────
// Popups nativos do navegador (confirm/alert/prompt) travam a thread, não dão
// para estilizar, podem ser bloqueados e quebram em alguns webviews/mobile.
// Aqui um diálogo do design system com API imperativa baseada em Promise:
//
//   if (!(await confirmDialog({ title, message, confirmLabel, tone: "danger" }))) return;
//
// Um único <ConfirmHost /> montado na árvore escuta os pedidos e renderiza. Se
// por algum motivo não houver host montado, cai no window.confirm nativo (rede
// de segurança — nunca deixa uma ação destrutiva passar sem confirmação).
let _confirmListener = null;
export function confirmDialog(opts = {}) {
  const o = typeof opts === "string" ? { message: opts } : (opts || {});
  return new Promise((resolve) => {
    if (typeof _confirmListener !== "function") {
      const txt = [o.title, o.message].filter(Boolean).join("\n\n");
      resolve(window.confirm(txt || "Confirmar?"));
      return;
    }
    _confirmListener({ ...o, resolve });
  });
}

export function ConfirmHost() {
  const [dlg, setDlg] = useState(null);
  useEffect(() => {
    _confirmListener = (d) => setDlg(d);
    return () => { _confirmListener = null; };
  }, []);
  const finish = (val) => { setDlg(cur => { if (cur) cur.resolve(val); return null; }); };
  useEffect(() => {
    if (!dlg) return;
    const onKey = (e) => { if (e.key === "Escape") finish(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [dlg]);
  if (!dlg) return null;
  const danger = dlg.tone === "danger" || dlg.danger;
  const accent = danger ? T.red : T.gold;
  const confirmLabel = dlg.confirmLabel || (danger ? "Excluir" : "Confirmar");
  const cancelLabel = dlg.cancelLabel || "Cancelar";
  return (
    <div onClick={() => finish(false)} style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.8)", backdropFilter: "blur(3px)", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center", padding: 16, animation: "fh-fade .13s ease" }}>
      <div onClick={e => e.stopPropagation()} className="fh-card" role="alertdialog" aria-modal="true" style={{ width: 440, maxWidth: "100%", borderColor: accent + "66", overflow: "hidden" }}>
        <div style={{ padding: "18px 22px 4px", display: "flex", gap: 12, alignItems: "flex-start" }}>
          <span style={{ fontSize: 20, lineHeight: 1.2, flexShrink: 0 }}>{dlg.icon || (danger ? "⚠️" : "❔")}</span>
          <div style={{ minWidth: 0 }}>
            {dlg.title && <div style={{ fontSize: 16, fontWeight: 800, color: accent, letterSpacing: 0.2 }}>{dlg.title}</div>}
            {dlg.message && <div style={{ fontSize: 13.5, color: T.mut, lineHeight: 1.6, marginTop: dlg.title ? 8 : 0, whiteSpace: "pre-line" }}>{dlg.message}</div>}
          </div>
        </div>
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, padding: "16px 22px 18px" }}>
          <Button variant="ghost" size="sm" onClick={() => finish(false)}>{cancelLabel}</Button>
          <Button variant={danger ? "danger" : "primary"} size="sm" autoFocus onClick={() => finish(true)}>{confirmLabel}</Button>
        </div>
      </div>
    </div>
  );
}

export function Dots() {
  return (
    <div style={{ display: "flex", gap: 6 }}>
      {[0, 1, 2].map(i => <span key={i} style={{ width: 7, height: 7, borderRadius: "50%", background: T.gold, animation: `fh-pulse .9s ${i * 0.2}s infinite` }} />)}
    </div>
  );
}

// ─── Ícones SVG (estilo linha, herdam a cor via currentColor) ─────────────────
const ICON_PATHS = {
  bell: <><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></>,
  panorama: <><line x1="4" y1="20" x2="4" y2="4" /><line x1="4" y1="20" x2="20" y2="20" /><rect x="8" y="11" width="3.4" height="6" /><rect x="14" y="7" width="3.4" height="10" /></>,
  carteira: <><polyline points="3 16 9 10 13 14 21 6" /><polyline points="15 6 21 6 21 12" /></>,
  conselheiro: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="3.4" /></>,
  news: <><rect x="3" y="5" width="14" height="15" rx="2" /><path d="M17 8h4v10a2 2 0 0 1-2 2H6" /><line x1="6" y1="9" x2="13" y2="9" /><line x1="6" y1="13" x2="13" y2="13" /><line x1="6" y1="16" x2="10" y2="16" /></>,
  search: <><circle cx="11" cy="11" r="7" /><line x1="16.5" y1="16.5" x2="21" y2="21" /></>,
  attach: <path d="M20.5 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3 3 0 0 1 4.3 4.3l-8.7 8.7a1.4 1.4 0 0 1-2-2l7.9-7.9" />,
  journal: <><path d="M6 4h10a2 2 0 0 1 2 2v14H8a2 2 0 0 1-2-2z" /><line x1="10" y1="4" x2="10" y2="20" /></>,
  send: <><line x1="12" y1="20" x2="12" y2="5" /><polyline points="6 11 12 5 18 11" /></>,
  list: <><line x1="9" y1="7" x2="20" y2="7" /><line x1="9" y1="12" x2="20" y2="12" /><line x1="9" y1="17" x2="20" y2="17" /><circle cx="5" cy="7" r="1.1" /><circle cx="5" cy="12" r="1.1" /><circle cx="5" cy="17" r="1.1" /></>,
  positions: <><line x1="4" y1="20" x2="4" y2="4" /><line x1="4" y1="20" x2="20" y2="20" /><polyline points="7 15 11 11 14 13 19 7" /></>,
  users: <><circle cx="9" cy="8" r="3.2" /><path d="M3.5 19a5.5 5.5 0 0 1 11 0" /><path d="M16 5.2a3.2 3.2 0 0 1 0 5.6" /><path d="M17.5 13.5a5.5 5.5 0 0 1 3 5" /></>,
  dashboard: <><path d="M3.5 14.5a8.5 8.5 0 0 1 17 0" /><line x1="12" y1="14.5" x2="16.2" y2="9.8" /><circle cx="12" cy="14.5" r="1.3" /></>,
  cohort: <><circle cx="7" cy="8" r="2.3" /><circle cx="16" cy="7" r="2.1" /><path d="M2.5 19a4.5 4.5 0 0 1 9 0" /><path d="M12.6 19a4.6 4.6 0 0 1 8.9-1.6" /></>,
  upload: <><path d="M12 16V4" /><polyline points="7 9 12 4 17 9" /><path d="M4 16v3a1.8 1.8 0 0 0 1.8 1.8h12.4A1.8 1.8 0 0 0 20 19v-3" /></>,
  trash: <><polyline points="3 6 5 6 21 6" /><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" /><path d="M10 11v6" /><path d="M14 11v6" /><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" /></>,
  check: <polyline points="20 6 9 17 4 12" />,
  edit: <><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></>,
  userplus: <><circle cx="9" cy="8" r="3.2" /><path d="M3.5 19a5.5 5.5 0 0 1 11 0" /><line x1="18.5" y1="8" x2="18.5" y2="14" /><line x1="15.5" y1="11" x2="21.5" y2="11" /></>,
  copy: <><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></>,
  estudos: <><path d="M3 17.5l4.5-6 3.5 3 4-6.5 6 4.5" /><path d="M3 10l4.5 3 3.5-6 4 5 6-8" opacity=".55" /></>,
  chevron: <polyline points="6 9 12 15 18 9" />,
  personal: <><circle cx="8.5" cy="7" r="3" /><path d="M3 19a5.5 5.5 0 0 1 11 0" /><polyline points="14 12 17 9 19 11 22 6.5" /></>,
  alert: <><path d="M12 4l9 16H3z" /><line x1="12" y1="10" x2="12" y2="14" /><circle cx="12" cy="17" r=".6" /></>,
  produtos: <><path d="M5 8h14l-1.2 12H6.2z" /><path d="M9 8V6.5a3 3 0 0 1 6 0V8" /></>,
};

export function Icon({ name, size = 18, color, style }) {
  const children = ICON_PATHS[name];
  if (!children) return null;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color || "currentColor"} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" style={{ display: "block", flexShrink: 0, ...style }}>
      {children}
    </svg>
  );
}

export function Spinner({ size = 18 }) {
  return <span style={{ display: "inline-block", width: size, height: size, border: "2px solid " + T.line, borderTopColor: T.gold, borderRadius: "50%", animation: "fh-spin .7s linear infinite", flexShrink: 0 }} />;
}

export function Loading({ label = "Carregando..." }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 12, padding: "56px 20px", color: T.mut }}>
      <Spinner /><span style={{ fontSize: 14 }}>{label}</span>
    </div>
  );
}

// ─── Paginação (evita scroll gigante em listas longas) ────────────────────────
export function pageInfo(items, page, per = 10) {
  const pages = Math.max(1, Math.ceil(items.length / per));
  const cur = Math.min(Math.max(1, page), pages);
  return { slice: items.slice((cur - 1) * per, cur * per), pages, cur, total: items.length, per, from: (cur - 1) * per };
}
export function Pager({ info, setPage, label = "itens" }) {
  if (info.pages <= 1) return null;
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "10px 16px", borderTop: "1px solid " + T.line, flexWrap: "wrap", gap: 8 }}>
      <span style={{ fontSize: 12, color: T.dim }}>Página {info.cur} de {info.pages} · {info.total} {label}</span>
      <div style={{ display: "flex", gap: 6 }}>
        <Button variant="ghost" size="sm" disabled={info.cur <= 1} onClick={() => setPage(info.cur - 1)}>← Anterior</Button>
        <Button variant="ghost" size="sm" disabled={info.cur >= info.pages} onClick={() => setPage(info.cur + 1)}>Próxima →</Button>
      </div>
    </div>
  );
}
