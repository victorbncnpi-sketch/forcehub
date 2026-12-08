// src/notificacoes.jsx — Sino de notificações da equipe (super admin e
// moderadores), no rodapé da barra lateral. As notificações nascem no servidor
// quando um aluno age no Personal Trader (api/_notificacoes.js) e cada uma leva
// direto à página do aluno.
//
// Seleção múltipla: a caixa do topo marca/desmarca o que está VISÍVEL na aba
// (fica "parcial" quando só parte está marcada); com mais itens escondidos em
// "Mostrar mais", aparece "Selecionar todas as N". Shift+clique marca um
// intervalo. Trocar de aba limpa a seleção; o que some da lista sai dela. As
// ações em lote só ficam habilitadas quando fazem sentido.
//
// "Até onde eu vi": toda ação manda `ate` (o ts mais novo que a tela tinha) —
// "marcar todas como lidas" ou "excluir" não atingem o que chegou depois.
import { useState, useEffect, useMemo, useRef, useCallback, memo } from "react";
import { api } from "./shared";
import { T, Icon, confirmDialog } from "./ui";

const URL = "/api/notificacoes";
const POLL_MS = 60 * 1000;
const PAGINA = 40;
const DESFAZER_MS = 5000;
const ICONE = { envio: "📈", "envio-atualizado": "✏️", replica: "💬", remocao: "🗑️" };
const SO_LEITOR = { position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" };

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
    <input ref={ref} type="checkbox" checked={!!marcada} onChange={onChange || (() => {})} onClick={onClick} aria-label={rotulo}
      style={{ width: 16, height: 16, accentColor: T.gold, cursor: "pointer", flexShrink: 0, margin: 0 }} />
  );
}

const btnTexto = (ativo = true) => ({
  background: "transparent", border: "1px solid " + T.line, borderRadius: 7, padding: "5px 9px", fontSize: 12, fontWeight: 600,
  color: ativo ? T.mut : T.dim, cursor: ativo ? "pointer" : "default", opacity: ativo ? 1 : 0.5, whiteSpace: "nowrap",
});
const FOCAVEIS = 'button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';

function Painel({ itens, carregando, erro, onFechar, onAgir, onAbrir }) {
  const [aba, setAba] = useState("todas");          // "todas" | "naolidas"
  const [sel, setSel] = useState(() => new Set());
  const [limite, setLimite] = useState(PAGINA);
  const [desfazer, setDesfazer] = useState(null);   // { ids, timer } — exclusão aguardando
  const ancora = useRef(null);                        // último item clicado (Shift+clique)
  const painelRef = useRef(null);
  const confirmando = useRef(false);                  // confirmação aberta: Esc é dela

  // Exclusão individual com "Desfazer": some da tela na hora e só vai ao
  // servidor depois de alguns segundos (ou ao fechar o painel).
  const desfazerRef = useRef(null);
  desfazerRef.current = desfazer;
  const efetivar = useCallback(() => {
    const d = desfazerRef.current;
    if (!d) return;
    clearTimeout(d.timer);
    desfazerRef.current = null;
    setDesfazer(null);
    onAgir("apagar", d.ids);
  }, [onAgir]);
  useEffect(() => () => { const d = desfazerRef.current; if (d) { clearTimeout(d.timer); onAgir("apagar", d.ids); } }, [onAgir]);
  const ocultos = useMemo(() => new Set(desfazer ? desfazer.ids : []), [desfazer]);
  const base = useMemo(() => itens.filter(x => !ocultos.has(x.id)), [itens, ocultos]);

  const naoLidas = base.filter(x => !x.lida).length;
  const lista = useMemo(() => aba === "naolidas" ? base.filter(x => !x.lida) : base, [base, aba]);
  const visiveis = lista.slice(0, limite);

  // Seleção coerente: só ids que ainda estão na aba.
  useEffect(() => {
    setSel(prev => {
      const ok = new Set(lista.map(x => x.id));
      const novo = new Set([...prev].filter(id => ok.has(id)));
      return novo.size === prev.size ? prev : novo;
    });
  }, [lista]);
  const trocarAba = (a) => { setAba(a); setSel(new Set()); setLimite(PAGINA); ancora.current = null; };

  // Esc fecha (a não ser que a confirmação esteja aberta); foco vai para o painel ao abrir.
  const fecharRef = useRef(onFechar);
  fecharRef.current = onFechar;
  useEffect(() => {
    const onKey = (e) => { if (e.key === "Escape" && !confirmando.current) fecharRef.current(); };
    window.addEventListener("keydown", onKey);
    if (painelRef.current) painelRef.current.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // Teclas digitadas no painel não chegam aos atalhos da página por trás (ex.:
  // os da análise do dia); Tab fica preso dentro do painel.
  const teclado = (e) => {
    if (e.key === "Escape") return;
    e.stopPropagation();
    if (e.key === "Tab" && painelRef.current) {
      const f = [...painelRef.current.querySelectorAll(FOCAVEIS)].filter(x => x.offsetParent !== null);
      if (!f.length) return;
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && (i === -1 || i === f.length - 1)) { e.preventDefault(); f[i === -1 ? 0 : 0].focus(); }
    }
  };

  const selecionados = lista.filter(x => sel.has(x.id));
  const visTodosMarcados = visiveis.length > 0 && visiveis.every(x => sel.has(x.id));
  const algumMarcado = selecionados.length > 0;
  const selNaoLidas = selecionados.filter(x => !x.lida).length;
  const selLidas = selecionados.length - selNaoLidas;
  const escondidos = lista.length - visiveis.length;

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
        for (const x of ids.slice(Math.min(a, b), Math.max(a, b) + 1)) marcar ? novo.add(x) : novo.delete(x);
        return novo;
      }
      marcar ? novo.add(id) : novo.delete(id);
      return novo;
    });
  };
  // Caixa do topo: só o que está à vista (o que está em "Mostrar mais" não entra).
  const alternarVisiveis = () => {
    const desmarcar = visTodosMarcados;
    setSel(prev => {
      const novo = new Set(prev);
      for (const x of visiveis) desmarcar ? novo.delete(x.id) : novo.add(x.id);
      return novo;
    });
    ancora.current = null;
  };

  const emLote = async (action) => {
    const ids = selecionados.map(x => x.id);
    if (!ids.length) return;
    if (action === "apagar") {
      confirmando.current = true;
      const ok = await confirmDialog({
        title: ids.length === 1 ? "Excluir a notificação?" : `Excluir ${ids.length} notificações?`,
        message: "Elas saem só da sua caixa — os outros da equipe continuam com as deles.", confirmLabel: "Excluir", tone: "danger",
      });
      setTimeout(() => { confirmando.current = false; }, 0);
      if (!ok) return;
    }
    await onAgir(action, ids);
    if (action === "apagar") setSel(new Set());
  };
  const excluirUma = (n) => {
    if (desfazerRef.current) efetivar();   // uma pendente vai de vez antes da próxima
    const timer = setTimeout(() => efetivar(), DESFAZER_MS);
    const d = { ids: [n.id], timer };
    desfazerRef.current = d;
    setDesfazer(d);
  };
  const cancelarExclusao = () => { const d = desfazerRef.current; if (d) clearTimeout(d.timer); desfazerRef.current = null; setDesfazer(null); };

  return (
    <>
      {/* Clique fora fecha */}
      <div onClick={onFechar} style={{ position: "fixed", inset: 0, zIndex: 89 }} aria-hidden="true" />
      <div ref={painelRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Notificações" className="fh-notif-painel fh-card" onKeyDown={teclado}
        style={{ borderColor: T.lineGold, boxShadow: "0 18px 50px rgba(0,0,0,.6)", outline: "none", overflow: "hidden" }}>
        {/* Cabeçalho: título e fechar; abas embaixo (não quebra no celular) */}
        <div style={{ padding: "12px 14px 10px", borderBottom: "1px solid " + T.line, background: T.panel2, flexShrink: 0, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <span style={{ fontSize: 15, fontWeight: 700, color: T.text, flex: 1 }}>Notificações</span>
            <button className="fh-btn" onClick={onFechar} aria-label="Fechar notificações" style={{ background: "transparent", border: "none", color: T.mut, fontSize: 20, width: 30, height: 30, padding: 0 }}>×</button>
          </div>
          <div role="tablist" aria-label="Filtrar notificações" style={{ display: "flex", background: T.inset, border: "1px solid " + T.line, borderRadius: 8, padding: 2, gap: 2, alignSelf: "flex-start" }}>
            {[["todas", `Todas (${base.length})`], ["naolidas", `Não lidas (${naoLidas})`]].map(([k, r]) => (
              <button key={k} role="tab" aria-selected={aba === k} aria-controls="fh-notif-lista" className="fh-btn" onClick={() => trocarAba(k)}
                style={{ background: aba === k ? T.goldSoft : "transparent", color: aba === k ? T.gold : T.mut, border: "1px solid " + (aba === k ? T.lineGold : "transparent"), padding: "4px 10px", fontSize: 12 }}>{r}</button>
            ))}
          </div>
        </div>

        {/* Barra de seleção / ações */}
        {lista.length > 0 && (
          <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 14px", borderBottom: "1px solid " + T.line, flexWrap: "wrap", minHeight: 44, flexShrink: 0 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 12.5, color: T.mut }}>
              <Caixa marcada={visTodosMarcados} parcial={algumMarcado} onChange={alternarVisiveis} rotulo={visTodosMarcados ? "Desmarcar as visíveis" : "Selecionar as visíveis"} />
              {algumMarcado ? <b style={{ color: T.text }}>{selecionados.length} {selecionados.length === 1 ? "selecionada" : "selecionadas"}</b> : "Selecionar"}
            </label>
            {algumMarcado && escondidos > 0 && selecionados.length < lista.length && (
              <button className="fh-btn" onClick={() => setSel(new Set(lista.map(x => x.id)))} style={{ background: "transparent", border: "none", color: T.gold, fontSize: 12, padding: 0, textDecoration: "underline" }}>
                Selecionar todas as {lista.length}
              </button>
            )}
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
        <div id="fh-notif-lista" role="tabpanel" style={{ overflowY: "auto", flex: 1, minHeight: 0 }}>
          {erro && <div role="alert" style={{ padding: 14, fontSize: 13, color: T.red }}>{erro}</div>}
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
              <div key={n.id} className="fh-notif-item" data-estado={marcado ? "marcada" : n.lida ? "lida" : "nova"}>
                <div style={{ paddingTop: 2 }}>
                  <Caixa marcada={marcado} onClick={(e) => { e.stopPropagation(); alternar(n.id, e); }} rotulo={"Selecionar: " + n.titulo} />
                </div>
                <button className="fh-btn" onClick={() => onAbrir(n)} title="Abrir a página do aluno"
                  style={{ flex: 1, minWidth: 0, textAlign: "left", background: "transparent", border: "none", padding: 0, display: "flex", gap: 9, alignItems: "flex-start", justifyContent: "flex-start", whiteSpace: "normal", cursor: "pointer" }}>
                  <span aria-hidden="true" style={{ fontSize: 16, lineHeight: "20px", flexShrink: 0 }}>{ICONE[n.tipo] || "🔔"}</span>
                  <span style={{ minWidth: 0, flex: 1 }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 7 }}>
                      {!n.lida && <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: "50%", background: T.gold, flexShrink: 0 }} />}
                      {!n.lida && <span style={SO_LEITOR}>Não lida: </span>}
                      <span style={{ fontSize: 13.5, fontWeight: n.lida ? 500 : 700, color: n.lida ? T.mut : T.text, lineHeight: 1.35 }}>{n.titulo}</span>
                    </span>
                    {n.texto && <span style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", fontSize: 12.5, color: T.dim, lineHeight: 1.45, marginTop: 3 }}>{n.texto}</span>}
                    <span style={{ display: "block", fontSize: 11.5, color: T.dim, marginTop: 4 }}>{quando(n.ts)} · abrir {n.link && n.link.tipo === "analise" ? "a análise do dia" : "a ficha do aluno"} →</span>
                  </span>
                </button>
                <div className="fh-notif-acoes">
                  {/* O ícone mostra a AÇÃO: ✓ = marcar como lida; ● = marcar como não lida */}
                  <button className="fh-btn" onClick={() => onAgir(n.lida ? "naolida" : "lida", [n.id])} title={n.lida ? "Marcar como não lida" : "Marcar como lida"} aria-label={n.lida ? "Marcar como não lida" : "Marcar como lida"}
                    style={{ color: T.mut, fontSize: n.lida ? 11 : 14 }}>{n.lida ? "●" : "✓"}</button>
                  <button className="fh-btn" onClick={() => excluirUma(n)} title="Excluir" aria-label="Excluir notificação"
                    style={{ color: T.red, fontSize: 18 }}>×</button>
                </div>
              </div>
            );
          })}
          {escondidos > 0 && (
            <button className="fh-btn" onClick={() => setLimite(l => l + PAGINA)} style={{ width: "100%", background: "transparent", border: "none", color: T.gold, padding: 12, fontSize: 12.5, fontWeight: 600 }}>
              Mostrar mais ({escondidos})
            </button>
          )}
        </div>

        {/* Exclusão individual: dá para desfazer por alguns segundos */}
        {desfazer && (
          <div role="status" style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 14px", borderTop: "1px solid " + T.line, background: T.inset, flexShrink: 0 }}>
            <span style={{ fontSize: 12.5, color: T.mut, flex: 1 }}>Notificação excluída</span>
            <button className="fh-btn" onClick={cancelarExclusao} style={{ ...btnTexto(), color: T.gold, borderColor: T.lineGold }}>Desfazer</button>
          </div>
        )}
      </div>
    </>
  );
}

// Sino + contador + painel. `onAbrir(link)` leva à página do aluno.
// memo: a barra lateral redesenha a cada segundo (relógio); o sino não precisa.
function Sino({ onAbrir }) {
  const [naoLidas, setNaoLidas] = useState(0);
  const [aberto, setAberto] = useState(false);
  const [itens, setItens] = useState([]);
  const [carregando, setCarregando] = useState(false);
  const [erro, setErro] = useState("");
  const sinoRef = useRef(null);
  // Versão das alterações: uma leitura que começou antes de uma ação é
  // descartada (senão uma busca em andamento "desfaria" a ação na tela).
  const versao = useRef(0);

  const contar = useCallback(async () => {
    const v = versao.current;
    try { const j = await api.get(URL + "?resumo=1"); if (v === versao.current) setNaoLidas(j.naoLidas || 0); } catch (_) {}
  }, []);
  const carregar = useCallback(async () => {
    const v = versao.current;
    setCarregando(true);
    try {
      const j = await api.get(URL);
      if (v === versao.current) { setItens(j.itens || []); setNaoLidas(j.naoLidas || 0); setErro(""); }
    } catch (e) { setErro(e.message); }
    finally { setCarregando(false); }
  }, []);

  // Contador: ao entrar, a cada minuto e quando a aba volta ao foco (só com o painel fechado).
  useEffect(() => {
    if (aberto) return undefined;
    contar();
    const t = setInterval(() => { if (!document.hidden) contar(); }, POLL_MS);
    const foco = () => contar();
    window.addEventListener("focus", foco);
    return () => { clearInterval(t); window.removeEventListener("focus", foco); };
  }, [contar, aberto]);
  // Painel aberto: lista completa, atualizada a cada minuto (substitui o contador).
  useEffect(() => {
    if (!aberto) return undefined;
    carregar();
    const t = setInterval(() => { if (!document.hidden) carregar(); }, POLL_MS);
    return () => clearInterval(t);
  }, [aberto, carregar]);

  const itensRef = useRef(itens);
  itensRef.current = itens;
  // Ação otimista: muda na tela na hora e confirma com o servidor. Em caso de
  // erro, relê do servidor (em vez de restaurar uma foto que pode estar velha).
  const agir = useCallback(async (action, ids) => {
    const atual = itensRef.current;
    const ate = atual.reduce((m, x) => Math.max(m, x.ts || 0), 0) || undefined;
    const alvo = ids ? new Set(ids) : null;
    const afeta = (x) => !alvo || alvo.has(x.id);
    const depois = action === "apagar" ? atual.filter(x => !afeta(x)) : atual.map(x => afeta(x) ? { ...x, lida: action === "lida" } : x);
    const v = ++versao.current;
    itensRef.current = depois;
    setItens(depois); setNaoLidas(depois.filter(x => !x.lida).length);
    try {
      const j = await api.post(URL, { action, ...(ids ? { ids } : { todas: true }), ...(ate ? { ate } : {}) });
      if (v === versao.current) { setItens(j.itens || []); setNaoLidas(j.naoLidas || 0); setErro(""); }
    } catch (e) {
      setErro("Não deu para salvar agora: " + e.message);
      versao.current++; carregar();
    }
  }, [carregar]);

  const fechar = useCallback(() => {
    setAberto(false);
    // Foco volta ao sino (teclado e leitores de tela não se perdem).
    setTimeout(() => { if (sinoRef.current) sinoRef.current.focus(); }, 0);
  }, []);
  const abrir = (n) => {
    if (!n.lida) agir("lida", [n.id]);
    setAberto(false);
    if (n.link && onAbrir) onAbrir(n.link);
  };

  const rotulo = naoLidas ? `Notificações: ${naoLidas} não ${naoLidas === 1 ? "lida" : "lidas"}` : "Notificações";
  return (
    <>
      <button ref={sinoRef} className="fh-btn fh-sino" onClick={() => setAberto(a => !a)} title={rotulo} aria-label={rotulo} aria-expanded={aberto} aria-haspopup="dialog"
        style={{ position: "relative", background: aberto ? T.goldSoft : "transparent", border: "1px solid " + (aberto ? T.lineGold : T.line), borderRadius: 9, width: 36, height: 36, padding: 0, color: naoLidas ? T.gold : T.mut, flexShrink: 0 }}>
        <Icon name="bell" size={18} />
        {naoLidas > 0 && (
          <span aria-hidden="true" style={{ position: "absolute", top: -6, right: -6, minWidth: 18, height: 18, padding: "0 4px", borderRadius: 9, background: T.red, color: "#fff", fontSize: 10, fontWeight: 800, display: "flex", alignItems: "center", justifyContent: "center", fontFamily: T.mono, border: "2px solid #101012" }}>
            {naoLidas > 99 ? "99+" : naoLidas}
          </span>
        )}
      </button>
      {aberto && <Painel itens={itens} carregando={carregando} erro={erro} onFechar={fechar} onAgir={agir} onAbrir={abrir} />}
    </>
  );
}
export default memo(Sino);
