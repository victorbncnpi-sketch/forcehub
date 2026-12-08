// src/notificacoes.jsx — Sino de notificações da equipe (super admin e
// moderadores), no rodapé da barra lateral. As notificações nascem no servidor
// quando um aluno age no Personal Trader (api/_notificacoes.js) e cada uma leva
// direto à página do aluno.
//
// Seleção múltipla: a caixa do topo seleciona/desmarca tudo o que está na aba
// visível (fica "parcial" quando só parte está marcada); Shift+clique marca um
// intervalo; trocar de aba limpa a seleção; o que some da lista sai da seleção.
// As ações em lote só aparecem habilitadas quando fazem sentido (ex.: "marcar
// como lida" só se houver alguma não lida na seleção).
import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { api } from "./shared";
import { T, Icon, confirmDialog } from "./ui";

const URL = "/api/notificacoes";
const POLL_MS = 60 * 1000;
const PAGINA = 40;
const ICONE = { envio: "📈", "envio-atualizado": "✏️", replica: "💬", remocao: "🗑️" };

function quando(ts) {
  if (!ts) return "";
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return "agora";
  if (s < 3600) return `há ${Math.floor(s / 60)} min`;
  if (s < 86400) return `há ${Math.floor(s / 3600)} h`;
  if (s < 7 * 86400) { const d = Math.floor(s / 86400); return d === 1 ? "ontem" : `há ${d} dias`; }
  return new Date(ts).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" });
}

// Caixa de seleção com estado "parcial" (indeterminate não existe como atributo no React).
function Caixa({ marcada, parcial, onChange, rotulo, onClick }) {
  const ref = useRef(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = !!parcial && !marcada; }, [parcial, marcada]);
  return (
    <input ref={ref} type="checkbox" checked={!!marcada} onChange={onChange} onClick={onClick} aria-label={rotulo}
      style={{ width: 16, height: 16, accentColor: T.gold, cursor: "pointer", flexShrink: 0, margin: 0 }} />
  );
}

const btnTexto = (ativo = true) => ({
  background: "transparent", border: "1px solid " + T.line, borderRadius: 7, padding: "5px 9px", fontSize: 12, fontWeight: 600,
  color: ativo ? T.mut : T.dim, cursor: ativo ? "pointer" : "default", opacity: ativo ? 1 : 0.5, whiteSpace: "nowrap",
});

function Painel({ itens, carregando, erro, onFechar, onAgir, onAbrir }) {
  const [aba, setAba] = useState("todas");          // "todas" | "naolidas"
  const [sel, setSel] = useState(() => new Set());
  const [limite, setLimite] = useState(PAGINA);
  const ancora = useRef(null);                        // último item clicado (Shift+clique)
  const painelRef = useRef(null);

  const naoLidas = itens.filter(x => !x.lida).length;
  const lista = useMemo(() => aba === "naolidas" ? itens.filter(x => !x.lida) : itens, [itens, aba]);
  const visiveis = lista.slice(0, limite);

  // Seleção coerente: só ids que ainda estão na aba visível.
  useEffect(() => {
    setSel(prev => {
      const ok = new Set(lista.map(x => x.id));
      const novo = new Set([...prev].filter(id => ok.has(id)));
      return novo.size === prev.size ? prev : novo;
    });
  }, [lista]);
  const trocarAba = (a) => { setAba(a); setSel(new Set()); setLimite(PAGINA); ancora.current = null; };

  // Esc fecha; o foco vai para o painel só ao abrir (não a cada atualização).
  const fecharRef = useRef(onFechar);
  fecharRef.current = onFechar;
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape") fecharRef.current(); };
    window.addEventListener("keydown", onKey);
    if (painelRef.current) painelRef.current.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const selecionados = lista.filter(x => sel.has(x.id));
  const todosMarcados = lista.length > 0 && selecionados.length === lista.length;
  const algumMarcado = selecionados.length > 0;
  const selNaoLidas = selecionados.filter(x => !x.lida).length;
  const selLidas = selecionados.length - selNaoLidas;

  const alternar = (id, e) => {
    // Lê a âncora e o Shift AGORA: o React pode rodar o atualizador depois.
    const de = ancora.current, shift = !!(e && e.shiftKey);
    const ids = visiveis.map(x => x.id);
    ancora.current = id;
    setSel(prev => {
      const novo = new Set(prev);
      const marcar = !prev.has(id);
      const a = de != null ? ids.indexOf(de) : -1, b = ids.indexOf(id);
      if (shift && a >= 0 && b >= 0) {
        // Shift+clique: aplica o mesmo estado a todo o intervalo visível.
        for (const x of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) marcar ? novo.add(x) : novo.delete(x);
        return novo;
      }
      marcar ? novo.add(id) : novo.delete(id);
      return novo;
    });
  };
  const alternarTodos = () => { setSel(todosMarcados ? new Set() : new Set(lista.map(x => x.id))); ancora.current = null; };

  const emLote = async (action) => {
    const ids = selecionados.map(x => x.id);
    if (!ids.length) return;
    if (action === "apagar" && !(await confirmDialog({
      title: ids.length === 1 ? "Excluir a notificação?" : `Excluir ${ids.length} notificações?`,
      message: "Elas saem só da sua caixa — os outros da equipe continuam com as deles.", confirmLabel: "Excluir", tone: "danger",
    }))) return;
    await onAgir(action, ids);
    if (action === "apagar") setSel(new Set());
  };

  return (
    <>
      {/* Clique fora fecha */}
      <div onClick={onFechar} style={{ position: "fixed", inset: 0, zIndex: 89 }} aria-hidden="true" />
      <div ref={painelRef} tabIndex={-1} role="dialog" aria-label="Notificações" className="fh-notif-painel fh-card"
        style={{ borderColor: T.lineGold, boxShadow: "0 18px 50px rgba(0,0,0,.6)", outline: "none", overflow: "hidden" }}>
        {/* Cabeçalho */}
        <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "12px 14px", borderBottom: "1px solid " + T.line, background: T.panel2, flexShrink: 0, flexWrap: "wrap" }}>
          <span style={{ fontSize: 15, fontWeight: 700, color: T.text, flex: 1 }}>Notificações</span>
          <div role="tablist" style={{ display: "flex", background: T.inset, border: "1px solid " + T.line, borderRadius: 8, padding: 2, gap: 2 }}>
            {[["todas", `Todas (${itens.length})`], ["naolidas", `Não lidas (${naoLidas})`]].map(([k, r]) => (
              <button key={k} role="tab" aria-selected={aba === k} className="fh-btn" onClick={() => trocarAba(k)}
                style={{ background: aba === k ? T.goldSoft : "transparent", color: aba === k ? T.gold : T.mut, border: "1px solid " + (aba === k ? T.lineGold : "transparent"), padding: "4px 9px", fontSize: 12 }}>{r}</button>
            ))}
          </div>
          <button className="fh-btn" onClick={onFechar} aria-label="Fechar" style={{ background: "transparent", border: "none", color: T.mut, fontSize: 20, width: 28, height: 28, padding: 0 }}>×</button>
        </div>

        {/* Barra de seleção / ações */}
        {lista.length > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 14px", borderBottom: "1px solid " + T.line, flexWrap: "wrap", minHeight: 44, flexShrink: 0 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 12.5, color: T.mut }}>
              <Caixa marcada={todosMarcados} parcial={algumMarcado} onChange={alternarTodos} rotulo={todosMarcados ? "Desmarcar todas" : "Selecionar todas"} />
              {algumMarcado ? <b style={{ color: T.text }}>{selecionados.length} {selecionados.length === 1 ? "selecionada" : "selecionadas"}</b> : "Selecionar"}
            </label>
            <div style={{ flex: 1 }} />
            {algumMarcado ? (
              <>
                <button className="fh-btn" disabled={!selNaoLidas} onClick={() => emLote("lida")} title="Marcar as selecionadas como lidas" style={btnTexto(!!selNaoLidas)}>Marcar lida</button>
                <button className="fh-btn" disabled={!selLidas} onClick={() => emLote("naolida")} title="Marcar as selecionadas como não lidas" style={btnTexto(!!selLidas)}>Marcar não lida</button>
                <button className="fh-btn" onClick={() => emLote("apagar")} style={{ ...btnTexto(), color: T.red, borderColor: T.red + "66" }}>Excluir</button>
              </>
            ) : (
              <button className="fh-btn" disabled={!naoLidas} onClick={() => onAgir("lida", null)} style={btnTexto(!!naoLidas)}>Marcar todas como lidas</button>
            )}
          </div>
        )}

        {/* Lista */}
        <div style={{ overflowY: "auto", flex: 1, minHeight: 0 }}>
          {erro && <div style={{ padding: 14, fontSize: 13, color: T.red }}>{erro}</div>}
          {carregando && !itens.length && <div style={{ padding: 24, fontSize: 13, color: T.dim, textAlign: "center" }}>Carregando…</div>}
          {!carregando && !lista.length && (
            <div style={{ padding: "36px 20px", textAlign: "center", color: T.dim, fontSize: 13.5, lineHeight: 1.6 }}>
              <div style={{ fontSize: 30, marginBottom: 6 }} aria-hidden="true">{aba === "naolidas" ? "✅" : "🔔"}</div>
              {aba === "naolidas" ? "Tudo lido por aqui." : "Nenhuma notificação ainda. Quando um aluno enviar ou atualizar algo no Personal Trader, aparece aqui."}
            </div>
          )}
          {visiveis.map(n => {
            const marcado = sel.has(n.id);
            return (
              <div key={n.id} className="fh-notif-item" style={{ display: "flex", gap: 10, padding: "11px 14px", borderBottom: "1px solid " + T.line, alignItems: "flex-start", background: marcado ? T.goldSoft : n.lida ? "transparent" : "rgba(251,191,36,.04)" }}>
                <div style={{ paddingTop: 2 }}>
                  <Caixa marcada={marcado} onChange={() => {}} onClick={(e) => { e.stopPropagation(); alternar(n.id, e); }} rotulo={"Selecionar: " + n.titulo} />
                </div>
                <button className="fh-btn" onClick={() => onAbrir(n)} title="Abrir a página do aluno"
                  style={{ flex: 1, minWidth: 0, textAlign: "left", background: "transparent", border: "none", padding: 0, display: "flex", gap: 9, alignItems: "flex-start", justifyContent: "flex-start", whiteSpace: "normal", cursor: "pointer" }}>
                  <span aria-hidden="true" style={{ fontSize: 16, lineHeight: "20px", flexShrink: 0 }}>{ICONE[n.tipo] || "🔔"}</span>
                  <span style={{ minWidth: 0, flex: 1 }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 7 }}>
                      {!n.lida && <span aria-label="não lida" style={{ width: 7, height: 7, borderRadius: "50%", background: T.gold, flexShrink: 0 }} />}
                      <span style={{ fontSize: 13.5, fontWeight: n.lida ? 500 : 700, color: n.lida ? T.mut : T.text, lineHeight: 1.35 }}>{n.titulo}</span>
                    </span>
                    {n.texto && <span style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", fontSize: 12.5, color: T.dim, lineHeight: 1.45, marginTop: 3 }}>{n.texto}</span>}
                    <span style={{ display: "block", fontSize: 11.5, color: T.dim, marginTop: 4 }}>{quando(n.ts)} · abrir {n.link && n.link.tipo === "analise" ? "a análise do dia" : "a ficha do aluno"} →</span>
                  </span>
                </button>
                <div className="fh-notif-acoes" style={{ display: "flex", gap: 2, opacity: 0, transition: "opacity .12s", flexShrink: 0 }}>
                  <button className="fh-btn" onClick={() => onAgir(n.lida ? "naolida" : "lida", [n.id])} title={n.lida ? "Marcar como não lida" : "Marcar como lida"} aria-label={n.lida ? "Marcar como não lida" : "Marcar como lida"}
                    style={{ background: "transparent", border: "none", color: T.mut, width: 28, height: 28, padding: 0, fontSize: 13 }}>{n.lida ? "○" : "●"}</button>
                  <button className="fh-btn" onClick={() => onAgir("apagar", [n.id])} title="Excluir" aria-label="Excluir notificação"
                    style={{ background: "transparent", border: "none", color: T.red, width: 28, height: 28, padding: 0, fontSize: 17 }}>×</button>
                </div>
              </div>
            );
          })}
          {lista.length > limite && (
            <button className="fh-btn" onClick={() => setLimite(l => l + PAGINA)} style={{ width: "100%", background: "transparent", border: "none", color: T.gold, padding: 12, fontSize: 12.5, fontWeight: 600 }}>
              Mostrar mais ({lista.length - limite})
            </button>
          )}
        </div>
      </div>
    </>
  );
}

// Sino + contador + painel. `onAbrir(link)` leva à página do aluno.
export default function SinoNotificacoes({ onAbrir }) {
  const [naoLidas, setNaoLidas] = useState(0);
  const [aberto, setAberto] = useState(false);
  const [itens, setItens] = useState([]);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState("");

  const contar = useCallback(async () => {
    try { const j = await api.get(URL + "?resumo=1"); setNaoLidas(j.naoLidas || 0); } catch (_) {}
  }, []);
  const carregar = useCallback(async () => {
    setCarregando(true); setErro("");
    try { const j = await api.get(URL); setItens(j.itens || []); setNaoLidas(j.naoLidas || 0); }
    catch (e) { setErro(e.message); }
    finally { setCarregando(false); }
  }, []);

  // Contador: ao entrar, a cada minuto e quando a aba volta ao foco.
  useEffect(() => {
    contar();
    const t = setInterval(() => { if (!document.hidden) contar(); }, POLL_MS);
    const foco = () => contar();
    window.addEventListener("focus", foco);
    return () => { clearInterval(t); window.removeEventListener("focus", foco); };
  }, [contar]);
  // Painel aberto: lista completa, atualizada a cada minuto.
  useEffect(() => {
    if (!aberto) return undefined;
    carregar();
    const t = setInterval(() => { if (!document.hidden) carregar(); }, POLL_MS);
    return () => clearInterval(t);
  }, [aberto, carregar]);

  // Ação otimista: muda na tela na hora e confirma com o servidor.
  const agir = async (action, ids) => {
    const alvo = ids ? new Set(ids) : null;
    const afeta = (x) => !alvo || alvo.has(x.id);
    const antes = itens;
    const depois = action === "apagar" ? itens.filter(x => !afeta(x)) : itens.map(x => afeta(x) ? { ...x, lida: action === "lida" } : x);
    setItens(depois); setNaoLidas(depois.filter(x => !x.lida).length);
    try {
      const j = await api.post(URL, ids ? { action, ids } : { action, todas: true });
      setItens(j.itens || []); setNaoLidas(j.naoLidas || 0);
    } catch (e) { setItens(antes); setNaoLidas(antes.filter(x => !x.lida).length); setErro(e.message); }
  };
  const abrir = (n) => {
    if (!n.lida) agir("lida", [n.id]);
    setAberto(false);
    if (n.link && onAbrir) onAbrir(n.link);
  };

  const rotulo = naoLidas ? `Notificações: ${naoLidas} não ${naoLidas === 1 ? "lida" : "lidas"}` : "Notificações";
  return (
    <>
      <button className="fh-btn" onClick={() => setAberto(a => !a)} title={rotulo} aria-label={rotulo} aria-expanded={aberto}
        style={{ position: "relative", background: aberto ? T.goldSoft : "transparent", border: "1px solid " + (aberto ? T.lineGold : T.line), borderRadius: 9, width: 38, height: 38, padding: 0, color: naoLidas ? T.gold : T.mut, flexShrink: 0 }}>
        <Icon name="bell" size={18} />
        {naoLidas > 0 && (
          <span aria-hidden="true" style={{ position: "absolute", top: -6, right: -6, minWidth: 18, height: 18, padding: "0 5px", borderRadius: 9, background: T.red, color: "#fff", fontSize: 10.5, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", fontFamily: T.mono, border: "2px solid #101012" }}>
            {naoLidas > 99 ? "99+" : naoLidas}
          </span>
        )}
      </button>
      {aberto && <Painel itens={itens} carregando={carregando} erro={erro} onFechar={() => setAberto(false)} onAgir={agir} onAbrir={abrir} />}
    </>
  );
}
