import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { api, resizeImage, parseProfitCsv, ehMes, rotuloMes, mesesDe } from "./shared";
import PersonalScreen from "./personal";
import ProdutosScreen, { OfertaPublica } from "./produtos";
import EstudoFluxo from "./estudo-fluxo";
import SinoNotificacoes from "./notificacoes";
import { T, GlobalStyle, Logo, Button, Badge, Card, Field, Input, EmptyState, Stat, Banner, Disclaimer, Tabs, Modal, Section, Dots, Spinner, Loading, Icon, confirmDialog, ConfirmHost, MesSelect, pageInfo, Pager } from "./ui";

// ─── Permissões (espelham api/_auth.js) ──────────────────────────────────────
// Papéis: superadmin (irrestrito e imutável) · moderator (tudo, exceto alterar o super admin) · client.
// Capacidades de página: panorama · carteira (ler) · carteira_write · conselheiro.
// Capacidades administrativas derivam do papel. O backend é a fonte de verdade;
// aqui só escondemos o que o usuário não pode acessar.
const CAP_LABELS = {
  panorama: "Panorama de Mercado",
  carteira: "Carteira — ler recomendações",
  carteira_write: "Carteira — criar/editar recomendações",
  conselheiro: "O Conselheiro (IA)",
  trades: "Diário de Trades + Dashboard",
  portfolio: "Minha Carteira (ações e opções)",
  estudos: "Estudos de Mercado",
  personal: "Personal Trader (mentoria de 30 dias)",
  produtos: "Produtos (vitrine)",
};
const PAGE_CAPS = ["panorama", "carteira", "carteira_write", "conselheiro", "trades", "portfolio", "estudos", "personal", "produtos"];
const DEFAULT_CLIENT_PERMS = ["panorama", "carteira", "conselheiro", "trades", "portfolio", "estudos", "produtos"];
const ROLE_LABEL = { superadmin: "Super admin", moderator: "Moderador", client: "Cliente" };

function can(session, cap) {
  if (!session) return false;
  if (session.role === "superadmin") return true;
  // Moderadores: mesmos poderes do super admin (exceto alterar o próprio super
  // admin, regra aplicada no backend e na tela de usuários).
  if (cap === "manage_clients" || cap === "manage_staff" || cap === "cohort") return session.role === "moderator";
  // Moderador tem todas as páginas implicitamente (espelha effectivePerms no
  // backend). Sem isto, uma sessão em cache de antes de uma página nova ficaria
  // sem ela até o próximo login.
  if (session.role === "moderator" && PAGE_CAPS.includes(cap)) return true;
  return Array.isArray(session.perms) && session.perms.includes(cap);
}

// ─── IA via proxy serverless (/api/ai) — a chave fica só no backend ───────────
async function callAI(body) {
  const res = await fetch("/api/ai", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || ("Falha na IA (HTTP " + res.status + ")"));
  return data;
}

async function claudeSearch(prompt) {
  const data = await callAI({
    messages: [{ role: "user", content: prompt }],
    max_tokens: 2000,
    tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 5 }],
  });
  const texts = (data.content || []).filter(b => b.type === "text");
  return texts.map(b => b.text).join("");
}

// Extrai um objeto/array JSON de um texto da IA de forma robusta:
// remove cercas de markdown, ancora numa chave conhecida, faz matching de chaves
// rastreando strings (ignora chaves dentro de aspas) e limpa vírgulas finais.
function extractJSON(text, anchors = []) {
  if (!text) return null;
  const t = text.replace(/```(?:json)?/gi, "");
  let start = -1;
  for (const a of anchors) { const i = t.indexOf(a); if (i >= 0) { start = i; break; } }
  if (start >= 0) { while (start > 0 && t[start] !== "{" && t[start] !== "[") start--; }
  else {
    const cands = [t.indexOf("{"), t.indexOf("[")].filter(x => x >= 0).sort((a, b) => a - b);
    start = cands.length ? cands[0] : -1;
  }
  if (start < 0) return null;
  const open = t[start], close = open === "{" ? "}" : "]";
  let depth = 0, end = -1, inStr = false, esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) { end = i + 1; break; } }
  }
  if (end < 0) return null;
  const raw = Array.from(t.slice(start, end))
    .map(c => (c.charCodeAt(0) < 32 ? " " : c))
    .join("")
    .replace(/,\s*([}\]])/g, "$1");
  try { return { value: JSON.parse(raw), raw }; } catch (e) { return null; }
}

// Faz a busca com IA e tenta extrair JSON, com 1 nova tentativa se vier inválido.
async function aiSearchJSON(prompt, anchors, attempts = 2) {
  let lastErr = new Error("A IA não retornou um resultado válido. Tente novamente.");
  for (let i = 0; i < attempts; i++) {
    const text = await claudeSearch(prompt);
    const res = extractJSON(text, anchors);
    if (res) return res.value;
  }
  throw lastErr;
}

// ─── Helpers de notícias ──────────────────────────────────────────────────────
const fmtTime = (ts) => ts ? new Date(ts).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }) : "";

// ─── Login ────────────────────────────────────────────────────────────────────
function LoginScreen({ onLogin }) {
  const [user, setUser] = useState(""); const [pass, setPass] = useState("");
  const [error, setError] = useState(""); const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState("login"); // "login" | "interesse" | "enviado"
  const handle = async () => {
    if (loading) return;
    setLoading(true); setError("");
    try {
      const j = await api.post("/api/auth", { action: "login", user: user.trim().toLowerCase(), pass });
      onLogin(j.user);
    } catch (e) {
      setError(e.message || "Não foi possível entrar. Tente novamente.");
      setLoading(false);
    }
  };
  return (
    <div style={{ minHeight: "100vh", background: T.bg, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div style={{ width: 400, maxWidth: "100%", display: "flex", flexDirection: "column", alignItems: "center", gap: 28 }}>
        <div style={{ textAlign: "center", display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}>
          <Logo size={34} />
          <div style={{ fontSize: 13, color: T.gold, letterSpacing: 3, fontWeight: 700 }}>PARA CLIENTES XP</div>
          <div style={{ fontSize: 12, color: T.dim, letterSpacing: 2 }}>DE TRADER PARA TRADER</div>
        </div>
        {mode === "login" ? (
          <Card style={{ width: "100%", padding: 28, display: "flex", flexDirection: "column", gap: 18 }}>
            <div style={{ fontSize: 13, color: T.mut, letterSpacing: 1, textAlign: "center", textTransform: "uppercase" }}>Acesso à plataforma</div>
            <Field label="Usuário">
              <Input value={user} onChange={e => setUser(e.target.value)} onKeyDown={e => e.key === "Enter" && handle()} placeholder="seu usuário" />
            </Field>
            <Field label="Senha">
              <Input type="password" value={pass} onChange={e => setPass(e.target.value)} onKeyDown={e => e.key === "Enter" && handle()} placeholder="••••••••" />
            </Field>
            {error && <div style={{ fontSize: 13, color: T.red, textAlign: "center" }}>⚠ {error}</div>}
            <Button size="lg" disabled={loading} onClick={handle} style={{ width: "100%", letterSpacing: 1 }}>
              {loading ? "VERIFICANDO..." : "ENTRAR →"}
            </Button>
            <div style={{ display: "flex", alignItems: "center", gap: 10, color: T.dim, fontSize: 11 }}>
              <div style={{ flex: 1, height: 1, background: T.line }} /> ainda não é cliente? <div style={{ flex: 1, height: 1, background: T.line }} />
            </div>
            <Button variant="ghost" onClick={() => { setError(""); setMode("interesse"); }} style={{ width: "100%" }}>
              <Icon name="userplus" size={15} /> Mostrar interesse
            </Button>
          </Card>
        ) : (
          <InteresseForm onBack={() => setMode("login")} done={mode === "enviado"} onDone={() => setMode("enviado")} />
        )}
      </div>
    </div>
  );
}

// Formulário público de pré-cadastro (nome, e-mail, telefone) na tela de login.
function InteresseForm({ onBack, done, onDone }) {
  const [f, setF] = useState({ nome: "", email: "", telefone: "" });
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF(s => ({ ...s, [k]: e.target.value }));
  const enviar = async () => {
    if (busy) return;
    setBusy(true); setErr("");
    try {
      await api.post("/api/leads", { action: "submit", nome: f.nome, email: f.email, telefone: f.telefone });
      onDone();
    } catch (e) { setErr(e.message || "Não foi possível enviar. Tente novamente."); setBusy(false); }
  };
  if (done) {
    return (
      <Card style={{ width: "100%", padding: 28, display: "flex", flexDirection: "column", gap: 16, alignItems: "center", textAlign: "center" }}>
        <div style={{ width: 52, height: 52, borderRadius: "50%", background: T.green + "1a", display: "flex", alignItems: "center", justifyContent: "center", color: T.green }}><Icon name="check" size={26} /></div>
        <div style={{ fontSize: 16, fontWeight: 700, color: T.text }}>Interesse registrado!</div>
        <div style={{ fontSize: 13.5, color: T.mut }}>Recebemos seus dados. Em breve a equipe entra em contato para liberar seu acesso ao ForceHub.</div>
        <Button variant="ghost" onClick={onBack} style={{ width: "100%" }}>← Voltar ao login</Button>
      </Card>
    );
  }
  return (
    <Card style={{ width: "100%", padding: 28, display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ fontSize: 13, color: T.mut, letterSpacing: 1, textAlign: "center", textTransform: "uppercase" }}>Mostrar interesse</div>
      <div style={{ fontSize: 13, color: T.dim, textAlign: "center", marginTop: -6 }}>Deixe seus dados e a equipe entra em contato para liberar seu acesso.</div>
      <Field label="Nome completo"><Input value={f.nome} onChange={set("nome")} placeholder="Seu nome" /></Field>
      <Field label="E-mail"><Input type="email" value={f.email} onChange={set("email")} placeholder="seu@email.com" /></Field>
      <Field label="Telefone (com DDD)"><Input value={f.telefone} onChange={set("telefone")} onKeyDown={e => e.key === "Enter" && enviar()} placeholder="(11) 99999-9999" /></Field>
      {err && <div style={{ fontSize: 13, color: T.red, textAlign: "center" }}>⚠ {err}</div>}
      <Button size="lg" disabled={busy} onClick={enviar} style={{ width: "100%", letterSpacing: 1 }}>{busy ? "ENVIANDO..." : "ENVIAR INTERESSE →"}</Button>
      <Button variant="ghost" onClick={onBack} style={{ width: "100%" }}>← Voltar ao login</Button>
    </Card>
  );
}

// ─── Shell com navegação lateral ──────────────────────────────────────────────
const NAV = [
  { key: "panorama",    icon: "panorama",    label: "Panorama",    title: "Panorama de Mercado",   cap: "panorama" },
  { key: "carteira",    icon: "carteira",    label: "Carteira",    title: "Carteira Recomendada",  cap: "carteira" },
  { key: "conselheiro", icon: "conselheiro", label: "Conselheiro", title: "O Conselheiro",         cap: "conselheiro" },
  { key: "estudos",     icon: "estudos",     label: "Estudos",     title: "Estudos de Mercado",    cap: "estudos" },
  { key: "personal",    icon: "personal",    label: "Personal Trader", title: "Personal Trader",   cap: "personal" },
  { key: "produtos",    icon: "produtos",    label: "Produtos",    title: "Produtos",              cap: "produtos" },
  { key: "trades",      icon: "journal",     label: "Meus Trades", title: "Diário de Trades",      cap: "trades" },
  { key: "dashboard",   icon: "dashboard",   label: "Dashboard",   title: "Dashboard de Performance", cap: "trades" },
  { key: "turma",       icon: "cohort",      label: "Turma",       title: "Painel da Turma",       cap: "cohort" },
  { key: "clientes",    icon: "users",       label: "Clientes",    title: "Gestão de Clientes",    cap: "manage_clients" },
  { key: "interessados", icon: "userplus",   label: "Interessados", title: "Interessados (pré-cadastros)", cap: "manage_clients" },
];

// Primeira página acessível ao usuário (para o destino padrão pós-login).
function firstAllowed(session) {
  const n = NAV.find(n => can(session, n.cap));
  return n ? n.key : "panorama";
}

const isStaffRole = (r) => r === "superadmin" || r === "moderator";

function Shell({ session, active, onNavigate, onLogout, onUpdateSession, onAbrirAviso, children }) {
  const [time, setTime] = useState(new Date());
  const [profileOpen, setProfileOpen] = useState(false);
  useEffect(() => { const t = setInterval(() => setTime(new Date()), 1000); return () => clearInterval(t); }, []);
  const roleLabel = ROLE_LABEL[session?.role] || "Cliente";
  const roleTone = session?.role === "superadmin" ? "gold" : session?.role === "moderator" ? "blue" : null;
  const nav = NAV.filter(n => can(session, n.cap));
  const cur = NAV.find(n => n.key === active);
  return (
    <div className="fh-shell">
      <aside className="fh-side">
        <div style={{ padding: "18px 16px", borderBottom: "1px solid " + T.line }}><Logo size={17} /></div>
        {/* O menu rola sozinho em janelas baixas; perfil e "Sair" ficam fixos embaixo. */}
        <nav style={{ padding: 12, display: "flex", flexDirection: "column", gap: 4, flex: 1, minHeight: 0, overflowY: "auto" }}>
          {nav.map(n => (
            <div key={n.key} className={"fh-navitem" + (active === n.key ? " active" : "")} onClick={() => onNavigate(n.key)}
              role="button" tabIndex={0} aria-current={active === n.key} title={n.label}
              onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onNavigate(n.key); } }}>
              <Icon name={n.icon} size={19} />
              <span className="fh-nav-label" style={{ fontSize: 14, fontWeight: 600 }}>{n.label}</span>
            </div>
          ))}
        </nav>
        <div style={{ padding: 14, borderTop: "1px solid " + T.line }}>
          {/* Perfil + sino de notificações (só a equipe). No celular o perfil some e fica o sino. */}
          <div className="fh-side-rodape" style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: 8, marginBottom: 10 }}>
          {/* Celular (barra estreita): o perfil vira só um ícone. */}
          <button className="fh-btn fh-side-mini" onClick={() => setProfileOpen(true)} title="Editar meu perfil" aria-label="Editar meu perfil"
            style={{ background: "transparent", border: "1px solid " + T.line, borderRadius: 9, width: 36, height: 36, padding: 0, color: T.mut }}>
            <Icon name="edit" size={16} />
          </button>
          <div className="fh-side-detail" role="button" tabIndex={0} title="Editar meu perfil"
            onClick={() => setProfileOpen(true)}
            onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setProfileOpen(true); } }}
            style={{ flex: 1, minWidth: 0, cursor: "pointer", borderRadius: 8, padding: "8px 10px", margin: "-8px 0 -8px -10px", transition: "background .12s", display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}
            onMouseEnter={e => { e.currentTarget.style.background = T.line; }}
            onMouseLeave={e => { e.currentTarget.style.background = "transparent"; }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, color: T.text, fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{session?.name}</div>
              {roleTone
                ? <Badge tone={roleTone} style={{ marginTop: 6 }}>● {roleLabel.toUpperCase()}</Badge>
                : session?.expiry && <div style={{ fontSize: 11, color: T.dim, marginTop: 4 }}>acesso até {new Date(session.expiry).toLocaleDateString("pt-BR")}</div>}
            </div>
            <Icon name="edit" size={15} color={T.dim} />
          </div>
          {isStaffRole(session?.role) && <SinoNotificacoes onAbrir={onAbrirAviso} />}
          </div>
          <Button variant="ghost" size="sm" onClick={onLogout} style={{ width: "100%" }}>Sair</Button>
        </div>
      </aside>
      {profileOpen && (
        <ProfileModal session={session} onClose={() => setProfileOpen(false)}
          onSaved={(u) => { if (onUpdateSession) onUpdateSession(u); }} />
      )}
      <div className="fh-main">
        <header style={{ height: 57, flexShrink: 0, borderBottom: "1px solid " + T.line, display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 24px" }}>
          <div style={{ fontSize: 16, fontWeight: 700, color: T.text, letterSpacing: 0.2 }}>{cur?.title}</div>
          <span style={{ fontSize: 13, color: T.dim, fontFamily: T.mono }}>{time.toLocaleTimeString("pt-BR")}</span>
        </header>
        <div className="fh-body">{children}</div>
      </div>
    </div>
  );
}

// ─── Modal de perfil (o próprio usuário edita seus dados e senha) ─────────────
function ProfileModal({ session, onClose, onSaved }) {
  const isSuper = session?.role === "superadmin";
  const [form, setForm] = useState({
    name: session?.name || "", login: session?.user || "",
    email: session?.email || "", phone: session?.phone || "",
    currentPass: "", newPass: "", newPass2: "",
  });
  const set = (k) => (e) => setForm(f => ({ ...f, [k]: e.target.value }));
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [ok, setOk] = useState(false);

  const save = async () => {
    setError("");
    if ((form.name || "").trim().length < 2) return setError("Informe um nome válido.");
    const wantsPass = form.newPass || form.newPass2 || form.currentPass;
    if (form.newPass || form.newPass2) {
      if (form.newPass.length < 6) return setError("A nova senha precisa ter ao menos 6 caracteres.");
      if (form.newPass !== form.newPass2) return setError("A confirmação da nova senha não confere.");
      if (!form.currentPass) return setError("Informe a senha atual para alterá-la.");
    }
    const payload = { action: "profile", name: form.name.trim(), email: form.email.trim(), phone: form.phone.trim() };
    if (!isSuper) payload.login = form.login.trim().toLowerCase();
    if (wantsPass) { payload.currentPass = form.currentPass; payload.newPass = form.newPass; }
    setSaving(true);
    try {
      const j = await api.post("/api/auth", payload);
      if (!j.ok) { setError(j.error || "Não foi possível salvar."); return; }
      setOk(true);
      onSaved(j.user);
      setTimeout(onClose, 700);
    } catch (e) {
      setError(e.message || "Falha de conexão.");
    } finally { setSaving(false); }
  };

  return (
    <Modal title="Meu perfil" onClose={onClose} width={460}>
      <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <Field label="Nome">
          <Input value={form.name} onChange={set("name")} placeholder="Seu nome" />
        </Field>
        <Field label="Login" hint={isSuper ? "O login do super admin não pode ser alterado." : "Letras minúsculas, números, ponto, hífen ou underscore."}>
          <Input value={form.login} disabled={isSuper} onChange={set("login")} placeholder="ex: joao.silva" mono />
        </Field>
        <div style={{ display: "flex", gap: 12 }}>
          <Field label="E-mail (opcional)" style={{ flex: 1 }}>
            <Input type="email" value={form.email} onChange={set("email")} placeholder="voce@email.com" />
          </Field>
          <Field label="Telefone (opcional)" style={{ flex: 1 }}>
            <Input value={form.phone} onChange={set("phone")} placeholder="(11) 99999-9999" />
          </Field>
        </div>

        <div style={{ borderTop: "1px solid " + T.line, paddingTop: 12, marginTop: 2 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: T.text, marginBottom: 10 }}>Trocar senha <span style={{ fontWeight: 400, color: T.dim }}>(opcional)</span></div>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <Field label="Senha atual">
              <Input type="password" value={form.currentPass} onChange={set("currentPass")} placeholder="••••••••" />
            </Field>
            <div style={{ display: "flex", gap: 12 }}>
              <Field label="Nova senha" style={{ flex: 1 }}>
                <Input type="password" value={form.newPass} onChange={set("newPass")} placeholder="mín. 6 caracteres" />
              </Field>
              <Field label="Confirmar nova" style={{ flex: 1 }}>
                <Input type="password" value={form.newPass2} onChange={set("newPass2")} placeholder="repita a senha" />
              </Field>
            </div>
          </div>
        </div>

        {error && <div style={{ fontSize: 13, color: T.red }}>⚠ {error}</div>}
        {ok && <div style={{ fontSize: 13, color: T.green }}>✓ Perfil atualizado.</div>}
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 4 }}>
          <Button variant="ghost" onClick={onClose}>Cancelar</Button>
          <Button onClick={save} disabled={saving || ok}>{saving ? "Salvando..." : "Salvar"}</Button>
        </div>
      </div>
    </Modal>
  );
}

// ─── Panorama IA — direcional do dia (substitui a antiga Agenda) ──────────────
// Alimenta a IA com as cotações do ativo escolhido + as principais cotações que
// já temos (índices, futuros, DI de 1 dia, moedas, commodities, cripto) + as
// notícias do card ao lado, e pede um panorama/opinião de direcional.
const PANO_ASSETS = [["WIN", "Índice"], ["IBOV", "IBOV"], ["WDO", "Dólar"]];
const PANO_AI_LABEL = {
  WIN: "Mini Índice (WIN) — futuro do Ibovespa",
  IBOV: "Ibovespa (índice à vista)",
  WDO: "Mini Dólar (WDO) — futuro do dólar",
};
const PANO_DISCLAIMER = "Análise gerada por IA — conteúdo meramente informativo e educacional. Não é recomendação de compra ou venda.";
const PANO_SYS =
  "Você é um estrategista de mercado da B3 (CNPI), especialista em day trade e swing trade. " +
  "Com base APENAS nas cotações e notícias fornecidas, monte um panorama do dia e dê sua opinião sobre o direcional (viés) do ativo em foco para HOJE e os PRÓXIMOS DIAS. " +
  "Estruture a resposta EXATAMENTE nestas seções, cada uma começando com o título em MAIÚSCULAS seguido de ':' e itens com '- ':\n" +
  "PANORAMA: (contexto macro/global e do ativo)\n" +
  "DIRECIONAL HOJE: (viés de alta, baixa ou lateral, com justificativa e possíveis gatilhos)\n" +
  "PRÓXIMOS DIAS: (viés e o que observar)\n" +
  "RISCOS: (notícias/eventos que podem mudar o cenário)\n" +
  "Regras: use somente os dados fornecidos, não invente números, seja objetivo e técnico, em português, texto puro (sem markdown além dos itens '- '). " +
  "Encerre com a linha exatamente: 'Análise gerada por IA — conteúdo meramente informativo e educacional, não é recomendação de investimento.'";

// Monta o texto (contexto) enviado à IA a partir do estado já carregado no
// Panorama — sem chamadas extras ao backend.
function buildPanoramaText({ assetKey, rows, mkt, news, analises }) {
  const fmtChg = (it) => it.changePct == null ? "" : " (" + (it.changePct >= 0 ? "+" : "") + it.changePct.toFixed(2) + "%)";
  const fmtVal = (it, group) => {
    if (it.price == null) return "—";
    if (group === "juros") return it.price.toFixed(2) + "%";
    return it.price >= 1000 ? it.price.toLocaleString("pt-BR", { maximumFractionDigits: 2 }) : it.price.toFixed(it.price >= 1 ? 2 : 4);
  };
  const line = (items, group) => (items || []).filter(it => it && it.price != null).map(it => it.label + ": " + fmtVal(it, group) + fmtChg(it)).join("; ");
  const L = [];
  L.push("ATIVO EM FOCO: " + (PANO_AI_LABEL[assetKey] || assetKey));
  const rws = ((rows && rows[assetKey]) || []).filter(r => r && (r.high !== "" || r.low !== ""));
  if (rws.length) {
    L.push("Máxima/mínima recentes (" + assetKey + "):");
    for (const r of rws) L.push("- " + r.label + ": máx " + (r.high || "—") + " · mín " + (r.low || "—"));
  }
  const an = analises && analises[assetKey] && analises[assetKey].analise;
  if (an) L.push("", "Análise técnica do analista (referência):", String(an).trim());

  const G = (mkt && mkt.groups) || {};
  L.push("", "COTAÇÕES DE MERCADO (referência):");
  if (G.indices && G.indices.length) L.push("Índices: " + line(G.indices, "indices"));
  if (G.futuros && G.futuros.length) L.push("Futuros: " + line(G.futuros, "futuros"));
  if (G.juros && G.juros.length) L.push("Juros — DI 1 dia (% a.a.): " + line(G.juros, "juros"));
  if (G.moedas && G.moedas.length) L.push("Moedas: " + line(G.moedas, "moedas"));
  if (G.commodities && G.commodities.length) L.push("Commodities: " + line(G.commodities, "commodities"));
  if (G.cripto && G.cripto.length) L.push("Cripto: " + line(G.cripto, "cripto"));

  if (news) {
    L.push("", "NOTÍCIAS DE HOJE:");
    if (news.summary) L.push("Resumo: " + news.summary);
    const hs = (news.headlines || []).slice(0, 8);
    if (hs.length) { L.push("Manchetes:"); for (const h of hs) L.push("- " + h.title + (h.source ? " (" + h.source + ")" : "")); }
    const evs = (news.events || []).filter(e => e && e.impact >= 3).slice(0, 8);
    if (evs.length) { L.push("Eventos de alto impacto hoje:"); for (const e of evs) L.push("- " + (e.time || "") + " " + (e.country || "") + " " + e.title + (e.forecast ? " (prev. " + e.forecast + ")" : "")); }
  }
  return L.join("\n");
}

function PanoramaIACard({ mkt, news, rows, analises }) {
  const [asset, setAsset] = useState("IBOV");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [stored, setStored] = useState({}); // compartilhado: { WIN, IBOV, WDO } -> { text, generatedAt, by }

  // Carrega o panorama compartilhado (cacheado para todos, como as notícias).
  useEffect(() => {
    let on = true;
    (async () => {
      try { const j = await api.get("/api/analise?panorama=1"); if (on && j.panoramas) setStored(j.panoramas); }
      catch (e) { /* segue sem cache */ }
    })();
    return () => { on = false; };
  }, []);

  const gerar = async () => {
    setLoading(true); setError(null);
    const alvo = asset;
    try {
      const userMsg = buildPanoramaText({ assetKey: alvo, rows, mkt, news, analises });
      const data = await callAI({ system: PANO_SYS, max_tokens: 1600, messages: [{ role: "user", content: userMsg }] });
      const text = (data.content || []).filter(b => b.type === "text").map(b => b.text).join("").trim();
      if (!text) throw new Error("A IA não retornou o panorama agora. Tente novamente em instantes.");
      let entry = { ativo: alvo, text, generatedAt: Date.now() };
      // Persiste para todos (não quebra a exibição se a gravação falhar).
      try { const j = await api.post("/api/analise?panorama=1", { ativo: alvo, text }); if (j.panorama) entry = j.panorama; }
      catch (e) { /* mostra local mesmo sem persistir */ }
      setStored(s => ({ ...s, [alvo]: entry }));
    } catch (e) { setError(e.message); }
    setLoading(false);
  };

  const cur = stored[asset] || null;

  return (
    <Card style={{ overflow: "hidden", display: "flex", flexDirection: "column" }}>
      <div style={{ padding: "14px 18px", borderBottom: "1px solid " + T.line, background: T.panel2 }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: T.text, display: "flex", alignItems: "center", gap: 8 }}>🧭 Panorama IA — direcional do dia</div>
        <div style={{ fontSize: 12, color: T.dim, marginTop: 3 }}>Escolha o ativo e a IA monta um panorama e opinião de direcional (hoje e próximos dias). O resultado fica salvo e compartilhado para todos.</div>
      </div>

      <div style={{ padding: "12px 14px", borderBottom: "1px solid " + T.line, display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", justifyContent: "space-between" }}>
        <div style={{ display: "flex", border: "1px solid " + T.line, borderRadius: 8, overflow: "hidden" }}>
          {PANO_ASSETS.map(([k, l]) => (
            <button key={k} onClick={() => { setAsset(k); setError(null); }} style={{ padding: "6px 14px", fontSize: 12, fontWeight: 700, border: "none", cursor: "pointer", background: asset === k ? T.goldSoft : "transparent", color: asset === k ? T.gold : T.mut }}>{l}</button>
          ))}
        </div>
        <Button variant="gold" size="sm" onClick={gerar} disabled={loading}>{loading ? "⟳ Analisando..." : (cur ? "↻ Atualizar panorama" : "✨ Gerar panorama")}</Button>
      </div>

      <div style={{ padding: "12px 14px", borderBottom: "1px solid " + T.line, background: T.inset }}>
        <Disclaimer title="Apenas uma sugestão">
          {PANO_DISCLAIMER} É a leitura de um modelo de IA sobre os dados do dia — <b>não configura recomendação de investimento</b> nem garante qualquer resultado. Use como apoio à sua própria análise.
        </Disclaimer>
      </div>

      <div style={{ flex: 1, minHeight: 0 }}>
        {loading && <div style={{ padding: 28, display: "flex", flexDirection: "column", alignItems: "center", gap: 10 }}><Spinner /><span style={{ fontSize: 12, color: T.dim }}>Montando o panorama de {PANO_ASSETS.find(a => a[0] === asset)?.[1]}...</span></div>}
        {error && !loading && <div style={{ padding: "14px 18px" }}><Banner tone="red">{error}</Banner></div>}
        {!loading && !error && cur && (
          <div style={{ padding: "14px 18px" }}>
            <div style={{ fontSize: 11, color: T.dim, marginBottom: 8 }}>{PANO_AI_LABEL[asset] || asset} · atualizado {fmtTime(cur.generatedAt)} · compartilhado</div>
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>{renderAnalise(cur.text)}</div>
          </div>
        )}
        {!loading && !error && !cur && (
          <div style={{ padding: 26, textAlign: "center", fontSize: 13, color: T.dim, lineHeight: 1.6 }}>
            Selecione <b style={{ color: T.mut }}>Índice</b>, <b style={{ color: T.mut }}>IBOV</b> ou <b style={{ color: T.mut }}>Dólar</b> e toque em <b style={{ color: T.gold }}>Gerar panorama</b>.
          </div>
        )}
      </div>

    </Card>
  );
}

// ─── Painel de Notícias (resumo + manchetes) ──────────────────────────────────
function NewsPanel({ news, loading, error, refreshing, onRefresh }) {
  return (
    <Card style={{ overflow: "hidden", display: "flex", flexDirection: "column" }}>
      <div style={{ padding: "14px 18px", display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, borderBottom: "1px solid " + T.line, background: T.panel2, flexWrap: "wrap" }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 700, color: T.text, display: "flex", alignItems: "center", gap: 8 }}><Icon name="news" size={16} /> Mercado hoje</div>
          <div style={{ fontSize: 12, color: T.dim, marginTop: 3 }}>Resumo &amp; manchetes{news?.generatedAt ? " · " + fmtTime(news.generatedAt) : ""}</div>
        </div>
        <Button variant="gold" size="sm" onClick={onRefresh} disabled={refreshing}>{refreshing ? "⟳ Atualizando..." : "↻ Atualizar"}</Button>
      </div>

      {loading && <div style={{ padding: 24, display: "flex", justifyContent: "center" }}><Spinner /></div>}
      {error && <div style={{ padding: "14px 18px" }}><Banner tone="red">{error}</Banner></div>}

      {news?.summary && (
        <div style={{ padding: "14px 18px", borderBottom: news?.headlines?.length ? "1px solid " + T.line : "none", fontSize: 14, color: T.text, lineHeight: 1.6 }}>{news.summary}</div>
      )}
      {news?.headlines?.length > 0 && (
        <div style={{ padding: "12px 18px", display: "flex", flexDirection: "column", gap: 4 }}>
          {news.headlines.map((h, i) => {
            const inner = (<><span style={{ color: T.gold, marginRight: 8 }}>›</span><span style={{ color: T.text }}>{h.title}</span>{h.source && <span style={{ color: T.dim, marginLeft: 8, fontSize: 12 }}>· {h.source}</span>}</>);
            return h.url
              ? <a key={i} href={h.url} target="_blank" rel="noopener noreferrer" style={{ fontSize: 14, lineHeight: 1.7, textDecoration: "none", display: "block" }}>{inner}</a>
              : <div key={i} style={{ fontSize: 14, lineHeight: 1.7 }}>{inner}</div>;
          })}
        </div>
      )}
      {news && !news.summary && (!news.headlines || news.headlines.length === 0) && !loading && !error && (
        <div style={{ padding: 20, textAlign: "center", fontSize: 14, color: T.dim }}>Sem manchetes no momento.</div>
      )}
    </Card>
  );
}

// ─── Mercado global: painéis de cotação + relógio de sessões ─────────────────
const fmtPrice = (p, group) => {
  if (p == null) return "—";
  if (group === "moedas") return p >= 20 ? p.toFixed(2) : p.toFixed(4);
  if (group === "juros") return p.toFixed(2) + "%"; // DI: o "preço" é a taxa a.a.
  if (group === "cripto") return p >= 1000 ? p.toLocaleString("pt-BR", { maximumFractionDigits: 0 }) : p.toFixed(2);
  if (p >= 1000) return p.toLocaleString("pt-BR", { maximumFractionDigits: 2 });
  if (p >= 1) return p.toFixed(2);
  return p.toFixed(4);
};
function Sparkline({ data, color, width = 48, height = 22 }) {
  if (!data || data.length < 2) return <svg width={width} height={height} aria-hidden style={{ display: "block" }} />;
  const min = Math.min(...data), max = Math.max(...data), range = (max - min) || 1, pad = 2;
  const pts = data.map((v, i) => {
    const x = (i / (data.length - 1)) * width;
    const y = pad + (height - 2 * pad) * (1 - (v - min) / range);
    return x.toFixed(1) + "," + y.toFixed(1);
  }).join(" ");
  return (
    <svg width={width} height={height} aria-hidden style={{ display: "block" }}>
      <polyline points={pts} fill="none" stroke={color} strokeWidth={1.3} strokeLinejoin="round" strokeLinecap="round" opacity={0.85} />
    </svg>
  );
}
function MarketBoard({ title, items, group, favs, onToggleFav, reorderable, onReorder, headerExtra }) {
  const dragSym = useRef(null);
  return (
    <Card style={{ overflow: "hidden" }}>
      <div style={{ padding: "10px 14px", borderBottom: "1px solid " + T.line, background: T.panel2, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 700, color: T.text, whiteSpace: "nowrap" }}>{title}</span>
        {headerExtra || <span style={{ fontSize: 11, color: T.dim }}>{items ? items.length : ""}</span>}
      </div>
      {!items
        ? <div style={{ padding: 18, textAlign: "center" }}><Spinner size={16} /></div>
        : !items.length
          ? <div style={{ padding: 18, textAlign: "center", fontSize: 12, color: T.dim }}>{reorderable ? "Toque na ☆ de qualquer ativo para favoritar." : "indisponível"}</div>
          : items.map((it, i) => {
            const up = (it.changePct ?? 0) >= 0;
            const g = it._group || group;
            const fav = favs ? favs.has(it.symbol) : false;
            const dragProps = reorderable ? {
              draggable: true,
              onDragStart: () => { dragSym.current = it.symbol; },
              onDragOver: (e) => e.preventDefault(),
              onDrop: () => { if (dragSym.current && dragSym.current !== it.symbol) onReorder(dragSym.current, it.symbol); dragSym.current = null; },
            } : {};
            return (
              <div key={it.symbol} {...dragProps} style={{ display: "grid", gridTemplateColumns: "18px minmax(0,1fr) 46px auto 56px", gap: 7, alignItems: "center", padding: "7px 12px", borderBottom: i < items.length - 1 ? "1px solid " + T.line : "none", cursor: reorderable ? "grab" : "default" }}>
                <span onClick={() => onToggleFav && onToggleFav(it.symbol)} title={fav ? "Remover dos favoritos" : "Favoritar"} style={{ cursor: "pointer", fontSize: 13, lineHeight: 1, color: fav ? T.gold : T.dim, userSelect: "none", textAlign: "center" }}>{fav ? "★" : "☆"}</span>
                <span style={{ fontSize: 13, color: T.mut, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{it.label}</span>
                <Sparkline data={it.spark} color={it.changePct == null ? T.dim : up ? T.green : T.red} width={46} />
                <span style={{ fontSize: 13, fontWeight: 700, color: T.text, fontFamily: T.mono, textAlign: "right" }}>{fmtPrice(it.price, g)}</span>
                <span style={{ fontSize: 12, fontWeight: 700, fontFamily: T.mono, color: it.changePct == null ? T.dim : up ? T.green : T.red, textAlign: "right" }}>
                  {it.changePct == null ? "—" : (up ? "▲" : "▼") + " " + (up ? "+" : "") + it.changePct.toFixed(2) + "%"}
                </span>
              </div>
            );
          })}
    </Card>
  );
}

// A B3 acompanha o horário de verão dos EUA: com DST em NY o pregão regular vai
// de 10h às 16h55 (call até 17h); sem DST, até 17h55 (call até 18h).
function nyIsDst(now) {
  const tzn = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", timeZoneName: "shortOffset" })
    .formatToParts(now).find(p => p.type === "timeZoneName");
  return /-4/.test(tzn ? tzn.value : "");
}
const SESSIONS = [
  { city: "São Paulo", flag: "🇧🇷", tz: "America/Sao_Paulo", o: [10, 0], c: (now) => nyIsDst(now) ? [17, 0] : [18, 0] },
  { city: "Nova York", flag: "🇺🇸", tz: "America/New_York", o: [9, 30], c: [16, 0] },
  { city: "Londres", flag: "🇬🇧", tz: "Europe/London", o: [8, 0], c: [16, 30] },
  // Tóquio: fecha 15h30 desde nov/2024 (arrowhead 4.0); almoço 11h30–12h30.
  { city: "Tóquio", flag: "🇯🇵", tz: "Asia/Tokyo", o: [9, 0], c: [15, 30], brk: [[11, 30], [12, 30]] },
];
function sessionInfo(s, now) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: s.tz, weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(now);
  const get = (t) => { const f = parts.find(x => x.type === t); return f ? f.value : ""; };
  let hh = parseInt(get("hour"), 10); if (hh === 24) hh = 0;
  const mm = parseInt(get("minute"), 10);
  const weekend = get("weekday") === "Sat" || get("weekday") === "Sun";
  const mins = hh * 60 + mm;
  const c = typeof s.c === "function" ? s.c(now) : s.c;
  let isOpen = !weekend && mins >= s.o[0] * 60 + s.o[1] && mins < c[0] * 60 + c[1];
  let lunch = false;
  if (isOpen && s.brk && mins >= s.brk[0][0] * 60 + s.brk[0][1] && mins < s.brk[1][0] * 60 + s.brk[1][1]) { isOpen = false; lunch = true; }
  return { isOpen, lunch, time: String(hh).padStart(2, "0") + ":" + String(mm).padStart(2, "0") };
}
function MarketClock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 30000); return () => clearInterval(t); }, []);
  return (
    <Card style={{ padding: "10px 14px", display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
      <span style={{ fontSize: 12, color: T.dim, marginRight: 2 }}>🕐 Sessões</span>
      {SESSIONS.map(s => {
        const i = sessionInfo(s, now);
        return (
          <div key={s.city} style={{ display: "flex", alignItems: "center", gap: 7, padding: "5px 10px", borderRadius: 8, border: "1px solid " + T.line, background: T.inset }}>
            <span style={{ width: 8, height: 8, borderRadius: "50%", background: i.isOpen ? T.green : i.lunch ? T.gold : T.dim, boxShadow: i.isOpen ? "0 0 6px " + T.green : "none", flexShrink: 0 }} />
            <span style={{ fontSize: 13 }}>{s.flag}</span>
            <span style={{ fontSize: 12, color: T.text }}>{s.city}</span>
            <span style={{ fontSize: 12, color: T.mut, fontFamily: T.mono }}>{i.time}</span>
            <span style={{ fontSize: 10, color: i.isOpen ? T.green : i.lunch ? T.gold : T.dim, fontWeight: 700, letterSpacing: 0.3 }}>{i.isOpen ? "ABERTO" : i.lunch ? "almoço" : "fechado"}</span>
          </div>
        );
      })}
    </Card>
  );
}

// ─── Panorama de Mercado ────────────────────────────────────────────────────────
// Renderiza a análise técnica (seções em maiúsculas + bullets) de forma legível.
function renderAnalise(text) {
  const lines = String(text || "").split("\n").map(l => l.trim()).filter(Boolean);
  return lines.map((l, i) => {
    const head = /^([A-ZÁÉÍÓÚÂÊÔÃÕÇ][A-ZÁÉÍÓÚÂÊÔÃÕÇ\s]{2,}):\s*(.*)$/.exec(l);
    if (head && head[1] === head[1].toUpperCase()) {
      return <div key={i} style={{ fontSize: 12, fontWeight: 800, color: T.gold, letterSpacing: 0.5, marginTop: i ? 13 : 0, marginBottom: 3 }}>{head[1]}{head[2] ? <span style={{ color: T.text, fontWeight: 600, letterSpacing: 0 }}>: {head[2]}</span> : ""}</div>;
    }
    if (/^[-•]\s+/.test(l)) return <div key={i} style={{ fontSize: 13, color: T.text, lineHeight: 1.55, paddingLeft: 15, position: "relative" }}><span style={{ position: "absolute", left: 0, color: T.gold }}>›</span>{l.replace(/^[-•]\s+/, "")}</div>;
    if (/não é recomenda/i.test(l)) return <div key={i} style={{ fontSize: 11, color: T.dim, fontStyle: "italic", marginTop: 11, borderTop: "1px solid " + T.line, paddingTop: 9 }}>{l}</div>;
    return <div key={i} style={{ fontSize: 13, color: T.mut, lineHeight: 1.55 }}>{l}</div>;
  });
}

// Modal de análise técnica por IA de um ativo do Panorama (WIN/WDO/IBOV).
// Visualização para todos; geração (print + observações -> IA) só para staff.
function AnaliseModal({ ativo, label, data, canWrite, onClose, onSaved }) {
  const [mode, setMode] = useState(data ? "view" : (canWrite ? "form" : "view"));
  const [img, setImg] = useState(null);
  const [imgLoading, setImgLoading] = useState(false);
  const [texto, setTexto] = useState("");
  const [formImg, setFormImg] = useState("");
  const [busy, setBusy] = useState(false);
  const [imgBusy, setImgBusy] = useState(false);
  const [error, setError] = useState(null);
  const fileRef = useRef(null);

  useEffect(() => {
    let on = true;
    if (data && data.hasImage) {
      setImgLoading(true);
      (async () => { try { const j = await api.get("/api/analise?img=" + ativo); if (on) setImg(j.image || null); } catch (e) {} finally { if (on) setImgLoading(false); } })();
    } else setImg(null);
    return () => { on = false; };
  }, [ativo, data]);

  const pickImg = async (file) => {
    if (!file) return;
    setImgBusy(true);
    try { const d = await resizeImage(file); setFormImg(d); } catch (e) {}
    finally { setImgBusy(false); if (fileRef.current) fileRef.current.value = ""; }
  };
  const gerar = async () => {
    setBusy(true); setError(null);
    try {
      const j = await api.post("/api/analise", { ativo, texto, imagem: formImg || null });
      if (j.ok === false) throw new Error(j.error || "Falha ao gerar análise.");
      onSaved(j.analise);
      setImg(formImg || null);
      setTexto(""); setFormImg(""); setMode("view");
    } catch (e) { setError(e.message); }
    setBusy(false);
  };

  return (
    <Modal title={"Análise técnica — " + label} onClose={onClose} width={680}>
      {mode === "view" ? (
        data ? (
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            {data.hasImage && (imgLoading ? <div style={{ padding: 16, textAlign: "center" }}><Spinner /></div> : img && (
              <img src={img} alt="Gráfico analisado" style={{ width: "100%", maxHeight: 320, objectFit: "contain", borderRadius: 8, border: "1px solid " + T.line, background: "#000" }} />
            ))}
            {data.texto && <div style={{ fontSize: 12, color: T.mut, fontStyle: "italic", borderLeft: "2px solid " + T.line, paddingLeft: 10 }}>“{data.texto}”</div>}
            <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>{renderAnalise(data.analise)}</div>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, borderTop: "1px solid " + T.line, paddingTop: 11 }}>
              <span style={{ fontSize: 11, color: T.dim }}>Gerado por {data.autor || "—"}{data.generatedAt ? " · " + new Date(data.generatedAt).toLocaleString("pt-BR") : ""}</span>
              {canWrite && <Button size="sm" onClick={() => setMode("form")}>✏️ Gerar nova</Button>}
            </div>
          </div>
        ) : (
          <EmptyState icon={<Icon name="panorama" size={38} color={T.dim} />} title="Sem análise publicada" desc={canWrite ? "Envie um print do gráfico e observações para a IA gerar a análise técnica." : "O analista ainda não publicou a análise técnica deste ativo."}>
            {canWrite && <Button onClick={() => setMode("form")}>Gerar análise</Button>}
          </EmptyState>
        )
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          {error && <Banner tone="red">{error}</Banner>}
          <Field label="Print do gráfico" hint="Anexe a screenshot do gráfico (a IA lê os níveis a partir dela).">
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" style={{ display: "none" }} onChange={e => pickImg(e.target.files && e.target.files[0])} />
            {formImg ? (
              <div style={{ display: "flex", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                <img src={formImg} alt="Prévia" style={{ maxWidth: 260, maxHeight: 160, borderRadius: 8, border: "1px solid " + T.line }} />
                <Button variant="ghost" size="sm" onClick={() => setFormImg("")}>Remover</Button>
              </div>
            ) : (
              <Button variant="ghost" onClick={() => fileRef.current && fileRef.current.click()} disabled={imgBusy}><Icon name="attach" size={16} /> {imgBusy ? "Processando..." : "Anexar print"}</Button>
            )}
          </Field>
          <Field label="Observações para a IA" hint="Ex.: contexto, viés, região de interesse, notícias relevantes.">
            <textarea value={texto} onChange={e => setTexto(e.target.value)} rows={4} placeholder="Ex.: Índice testando a LTB dos 170k; observar rompimento com volume..."
              style={{ width: "100%", resize: "vertical", background: T.inset, border: "1px solid " + T.line, borderRadius: 8, color: T.text, padding: "10px 12px", fontSize: 13, fontFamily: T.sans, lineHeight: 1.5, boxSizing: "border-box" }} />
          </Field>
          <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
            <Button variant="ghost" onClick={() => data ? setMode("view") : onClose()}>Cancelar</Button>
            <Button onClick={gerar} disabled={busy || imgBusy || (!texto.trim() && !formImg)}>{busy ? "⟳ Gerando..." : "✨ Gerar com IA"}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ─── Fechamento do dia (botão no topo do Panorama + modal) ───────────────────
// Cotação/máx/mín de IBOV, WIN e WDO, o resumo das notícias com a leitura delas
// contra o movimento dos 3 ativos e as 3 maiores altas/baixas. É gerado UMA vez
// por pregão no backend (api/_fechamento.js) e compartilhado: a tela só lê. O
// botão usa a leitura leve (não dispara geração); o modal pede o completo, que
// gera o do dia se ele ainda faltar depois das 18h30.
const FECH_MAX_TENT = 8; // = MAX_TENT de api/_fechamento.js: depois disso não há nova tentativa
const FECH_ATIVOS = [["IBOV", "Ibovespa"], ["WIN", "Mini Índice"], ["WDO", "Mini Dólar"]];
const fechNum = (k, v) => v == null ? "—" : Number(v).toLocaleString("pt-BR", { minimumFractionDigits: k === "WDO" ? 1 : 0, maximumFractionDigits: k === "WDO" ? 1 : 0 });
const fechVar = (v) => v == null ? "—" : (v > 0 ? "+" : "") + Number(v).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + "%";
const fechCor = (v) => v == null || v === 0 ? T.mut : v > 0 ? T.green : T.red;
const fechDDMM = (iso) => iso ? iso.slice(8, 10) + "/" + iso.slice(5, 7) : "";
const fechDataLonga = (iso) => { const s = new Date(iso + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" }); return s.charAt(0).toUpperCase() + s.slice(1); };

function FechamentoBotao({ info, onOpen }) {
  const f = info && info.fechamento;
  const fase = info && info.fase;
  const sub = f
    ? "Pregão de " + fechDDMM(f.data) + (fase && fase.emPregao ? " · o de hoje sai após as 18h30" : " · cotações, notícias e destaques")
    : "Cotações, notícias e destaques do pregão · disponível após as 18h30";
  return (
    <button className="fh-btn" onClick={onOpen} aria-haspopup="dialog"
      style={{ width: "100%", justifyContent: "space-between", flexWrap: "wrap", gap: 12, whiteSpace: "normal", textAlign: "left", background: T.goldSoft, border: "1px solid " + T.lineGold, borderRadius: 14, padding: "12px 16px", color: T.text }}>
      <span style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
        <span aria-hidden="true" style={{ fontSize: 22, lineHeight: 1 }}>🔔</span>
        <span style={{ minWidth: 0 }}>
          <span style={{ display: "block", fontSize: 15, fontWeight: 700, color: T.gold }}>Fechamento do dia</span>
          <span style={{ display: "block", fontSize: 12, color: T.mut, marginTop: 2 }}>{sub}</span>
        </span>
      </span>
      <span style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        {f && FECH_ATIVOS.map(([k]) => {
          const a = f.ativos && f.ativos[k];
          return (
            <span key={k} style={{ fontSize: 12, fontFamily: T.mono, padding: "4px 8px", borderRadius: 7, border: "1px solid " + T.line, background: T.inset }}>
              <span style={{ color: T.mut }}>{k}</span> <span style={{ color: fechCor(a && a.varPct), fontWeight: 700 }}>{fechVar(a && a.varPct)}</span>
            </span>
          );
        })}
        <span style={{ fontSize: 13, fontWeight: 700, color: T.gold }}>Abrir →</span>
      </span>
    </button>
  );
}

const FechTitulo = ({ children }) => <div style={{ fontSize: 12, fontWeight: 800, color: T.gold, letterSpacing: 0.5, textTransform: "uppercase", marginBottom: 8 }}>{children}</div>;

function FechAtivoCard({ k, label, a, pregao }) {
  return (
    <div style={{ border: "1px solid " + T.line, borderRadius: 12, background: T.inset, padding: "12px 14px" }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
        <span style={{ fontSize: 15, fontWeight: 800, color: T.gold, fontFamily: T.mono }}>{k}</span>
        <span style={{ fontSize: 12, color: T.mut }}>{label}</span>
        {a && a.contrato && <span style={{ fontSize: 11, color: T.dim, fontFamily: T.mono, marginLeft: "auto" }}>{a.contrato}</span>}
      </div>
      {a && a.fech != null ? (
        <>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10, marginTop: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: 22, fontWeight: 800, fontFamily: T.mono, color: T.text }}>{fechNum(k, a.fech)}</span>
            <span style={{ fontSize: 14, fontWeight: 700, fontFamily: T.mono, color: fechCor(a.varPct) }}>{fechVar(a.varPct)}</span>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 6, marginTop: 10 }}>
            {[["MÁX", a.max, T.blue], ["MÍN", a.min, T.purple], ["AMPL", a.max != null && a.min != null ? a.max - a.min : null, T.gold]].map(([l, v, c]) => (
              <div key={l}>
                <div style={{ fontSize: 10, color: T.dim, letterSpacing: 0.4 }}>{l}</div>
                <div style={{ fontSize: 13, fontWeight: 700, fontFamily: T.mono, color: c }}>{fechNum(k, v)}</div>
              </div>
            ))}
          </div>
          {a.data && a.data !== pregao && <div style={{ fontSize: 11, color: T.gold, marginTop: 8 }}>Dado de {fechDDMM(a.data)} — o do pregão ainda não foi publicado.</div>}
        </>
      ) : <div style={{ fontSize: 13, color: T.dim, marginTop: 10 }}>Cotação indisponível.</div>}
    </div>
  );
}

function FechDestaques({ titulo, itens, cor }) {
  return (
    <div style={{ border: "1px solid " + T.line, borderRadius: 12, overflow: "hidden" }}>
      <div style={{ padding: "8px 12px", fontSize: 12, fontWeight: 700, color: cor, background: T.panel2, borderBottom: "1px solid " + T.line }}>{titulo}</div>
      {itens.map((x, i) => (
        <div key={x.ticker} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) auto auto", alignItems: "center", gap: 10, padding: "8px 12px", borderTop: i ? "1px solid " + T.line : "none" }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 700, fontFamily: T.mono, color: T.text }}>{x.ticker}</div>
            {x.nome && <div style={{ fontSize: 11, color: T.dim, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{x.nome}</div>}
          </div>
          <span style={{ fontSize: 12, fontFamily: T.mono, color: T.mut }}>R$ {Number(x.preco).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
          <span style={{ fontSize: 13, fontWeight: 700, fontFamily: T.mono, color: fechCor(x.varPct), minWidth: 62, textAlign: "right" }}>{fechVar(x.varPct)}</span>
        </div>
      ))}
      {!itens.length && <div style={{ padding: 12, fontSize: 12, color: T.dim }}>Sem dados.</div>}
    </div>
  );
}

function FechamentoModal({ session, onClose, onLoaded }) {
  const staff = !!session && (session.role === "superadmin" || session.role === "moderator");
  const [info, setInfo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refazendo, setRefazendo] = useState(false);
  const [erro, setErro] = useState(null);
  const [esperas, setEsperas] = useState(0);

  const aplicar = (j) => { setInfo(j); if (onLoaded) onLoaded(j); setErro(j.erro || null); };
  const carregar = async () => {
    try { aplicar(await api.get("/api/fechamento")); }
    catch (e) { setErro(e.message); }
    setLoading(false);
  };
  useEffect(() => { carregar(); }, []);
  // Outro acesso já está gerando o do dia: espera e relê (no máx. ~1 min).
  useEffect(() => {
    if (!info || !info.gerando || esperas >= 8) return;
    const t = setTimeout(() => { setEsperas(n => n + 1); carregar(); }, 8000);
    return () => clearTimeout(t);
  }, [info, esperas]);
  const refazer = async () => {
    setRefazendo(true); setErro(null);
    try { aplicar(await api.post("/api/fechamento", {})); }
    catch (e) { setErro(e.message); }
    setRefazendo(false);
  };

  const f = info && info.fechamento;
  const fase = info && info.fase;
  const an = f && f.analise;
  const d = f && f.destaques;

  return (
    <Modal title="🔔 Fechamento do dia" onClose={onClose} width={860}>
      {loading ? (
        <div style={{ padding: 30, display: "flex", flexDirection: "column", alignItems: "center", gap: 10, textAlign: "center" }}>
          <Spinner />
          <span style={{ fontSize: 13, color: T.mut }}>Buscando o fechamento…</span>
          <span style={{ fontSize: 12, color: T.dim, maxWidth: 380, lineHeight: 1.5 }}>Se for o primeiro acesso depois do pregão, a IA leva cerca de 20 segundos para montar o resumo.</span>
        </div>
      ) : !f ? (
        <EmptyState icon="🔔" title="Ainda não há fechamento"
          desc={erro ? erro : fase && fase.emPregao ? "O fechamento de hoje sai depois das 18h30, quando o pregão encerra." : "O fechamento ainda não foi gerado. Tente de novo em alguns minutos."}>
          {staff && !(fase && fase.emPregao) && <Button size="sm" onClick={refazer} disabled={refazendo}>{refazendo ? "⟳ Gerando..." : "Gerar agora"}</Button>}
        </EmptyState>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <div>
              <div style={{ fontSize: 16, fontWeight: 700, color: T.text }}>Pregão de {fechDataLonga(f.data)}</div>
              <div style={{ fontSize: 12, color: T.dim, marginTop: 3 }}>Gerado às {fmtTime(f.generatedAt)}{f.completo ? "" : " · parcial"}</div>
            </div>
            {/* Durante o pregão o servidor recusa: um retrato intradiário não é fechamento. */}
            {staff && !(fase && fase.emPregao) && <Button variant="ghost" size="sm" onClick={refazer} disabled={refazendo}>{refazendo ? "⟳ Refazendo..." : "↻ Refazer agora"}</Button>}
          </div>

          {fase && fase.emPregao && <Banner tone="blue">Pregão em andamento: o fechamento de hoje sai depois das 18h30. Abaixo, o do último pregão.</Banner>}
          {info.gerando && <Banner tone="blue">O fechamento mais recente está sendo gerado agora — esta janela atualiza sozinha.</Banner>}
          {!f.completo && !info.gerando && <Banner tone="gold">{(f.tentativas || 0) < FECH_MAX_TENT
            ? "Parte dos dados ainda não foi publicada pela fonte (os futuros saem à noite). O fechamento é completado automaticamente."
            : "Parte dos dados não foi publicada pela fonte neste pregão — o que faltou fica indicado abaixo."}</Banner>}
          {erro && <Banner tone="red">{erro}</Banner>}

          <div>
            <FechTitulo>Cotações do pregão</FechTitulo>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: 10 }}>
              {FECH_ATIVOS.map(([k, l]) => <FechAtivoCard key={k} k={k} label={l} a={f.ativos && f.ativos[k]} pregao={f.data} />)}
            </div>
          </div>

          {an ? (
            <>
              {an.resumo && (
                <div>
                  <FechTitulo>Resumo do dia</FechTitulo>
                  <div style={{ fontSize: 14, color: T.text, lineHeight: 1.65 }}>{an.resumo}</div>
                </div>
              )}
              {an.noticias && an.noticias.length > 0 && (
                <div>
                  <FechTitulo>Notícias e o efeito no mercado</FechTitulo>
                  <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                    {an.noticias.map((n, i) => (
                      <div key={i} style={{ borderLeft: "2px solid " + T.lineGold, paddingLeft: 12 }}>
                        <div style={{ fontSize: 14, fontWeight: 700, color: T.text, lineHeight: 1.45 }}>{n.titulo}</div>
                        {n.texto && <div style={{ fontSize: 13, color: T.mut, lineHeight: 1.55, marginTop: 3 }}>{n.texto}</div>}
                        {n.efeito && <div style={{ fontSize: 13, color: T.text, lineHeight: 1.55, marginTop: 4 }}><span style={{ color: T.gold, fontWeight: 700 }}>Efeito: </span>{n.efeito}</div>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {an.ativos && Object.keys(an.ativos).length > 0 && (
                <div>
                  <FechTitulo>Leitura por ativo</FechTitulo>
                  <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                    {FECH_ATIVOS.filter(([k]) => an.ativos[k]).map(([k, l]) => (
                      <div key={k} style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
                        <Badge tone="gold" style={{ flexShrink: 0, minWidth: 48, justifyContent: "center" }}>{k}</Badge>
                        <div style={{ fontSize: 13, color: T.text, lineHeight: 1.55 }} title={l}>{an.ativos[k]}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : <Banner tone="gold">O resumo das notícias pela IA não ficou pronto nesta geração. As cotações e os destaques são do pregão.</Banner>}

          {d && (
            <div>
              <FechTitulo>Destaques do dia</FechTitulo>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(250px, 1fr))", gap: 10 }}>
                <FechDestaques titulo="▲ Maiores altas" itens={d.altas || []} cor={T.green} />
                <FechDestaques titulo="▼ Maiores baixas" itens={d.baixas || []} cor={T.red} />
              </div>
              <div style={{ fontSize: 11, color: T.dim, marginTop: 6 }}>{d.criterio === "volume" ? "Entre as 100 ações com maior volume na B3." : "Entre as 100 maiores empresas da B3 por valor de mercado."}</div>
            </div>
          )}

          {f.manchetes && f.manchetes.length > 0 && (
            <div>
              <FechTitulo>Fontes do dia</FechTitulo>
              <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                {f.manchetes.map((h, i) => (
                  <a key={i} href={h.url} target="_blank" rel="noopener noreferrer" style={{ fontSize: 12, lineHeight: 1.6, textDecoration: "none", color: T.mut }}>
                    <span style={{ color: T.gold, marginRight: 6 }}>›</span>{h.title}{h.source && <span style={{ color: T.dim }}> · {h.source}</span>}
                  </a>
                ))}
              </div>
            </div>
          )}

          <Disclaimer title="Conteúdo informativo">
            Resumo gerado por IA a partir das cotações do pregão e das notícias do dia. É conteúdo educacional — <b>não é recomendação de investimento</b>.
          </Disclaimer>
        </div>
      )}
    </Modal>
  );
}

function PanoramaScreen({ session }) {
  const TICKERS = ["WIN", "WDO", "IBOV"];
  const LABELS = { WIN: "Mini Índice", WDO: "Mini Dólar", IBOV: "Ibovespa" };
  const toISO = (d) => { const x = new Date(d); x.setHours(12, 0, 0, 0); return x.toISOString().split("T")[0]; };
  const ddmm = (iso) => { const p = String(iso).split("-"); return p.length === 3 ? p[2] + "/" + p[1] : iso; };
  const bizDays = (n) => { const out = []; const d = new Date(); d.setHours(12, 0, 0, 0); while (out.length < n) { const wd = d.getDay(); if (wd >= 1 && wd <= 5) out.unshift(toISO(d)); d.setDate(d.getDate() - 1); } return out; };
  const empty = () => bizDays(5).map(iso => ({ date: iso, label: ddmm(iso), high: "", low: "" }));
  const todayISO = toISO(new Date());
  const [rows, setRows] = useState({ WIN: empty(), WDO: empty(), IBOV: empty() });
  const [news, setNews] = useState(null);
  const [newsLoading, setNewsLoading] = useState(false);
  const [newsError, setNewsError] = useState(null);
  const [marketLoaded, setMarketLoaded] = useState(false);
  const [loadingMarket, setLoadingMarket] = useState(true);
  const [manualTickers, setManualTickers] = useState([]);
  const [mkt, setMkt] = useState(null);
  const canWriteAnalise = !!session && (session.role === "superadmin" || session.role === "moderator");
  // Fechamento do dia: o botão lê o resumo (leitura leve, sem gerar); o modal pede o completo.
  const [fechInfo, setFechInfo] = useState(null);
  const [fechOpen, setFechOpen] = useState(false);
  useEffect(() => { let on = true; api.get("/api/fechamento?leve=1").then(j => { if (on) setFechInfo(j); }).catch(() => {}); return () => { on = false; }; }, []);
  const [analises, setAnalises] = useState({});
  const [analiseAtivo, setAnaliseAtivo] = useState(null); // ativo cujo modal está aberto
  const loadAnalises = async () => { try { const j = await api.get("/api/analise"); if (j && j.analises) setAnalises(j.analises); } catch (e) {} };
  useEffect(() => { loadAnalises(); }, []);
  const FAVS_KEY = "forcehub:mktFavs", SORT_KEY = "forcehub:mktSort";
  const [favs, setFavs] = useState(() => { try { const v = JSON.parse(localStorage.getItem(FAVS_KEY)); return Array.isArray(v) ? v : []; } catch (e) { return []; } });
  const [sort, setSort] = useState(() => { try { return localStorage.getItem(SORT_KEY) || "padrao"; } catch (e) { return "padrao"; } });
  const persistFavs = (next) => { try { localStorage.setItem(FAVS_KEY, JSON.stringify(next)); } catch (e) {} return next; };
  const toggleFav = (sym) => setFavs(prev => persistFavs(prev.includes(sym) ? prev.filter(s => s !== sym) : [...prev, sym]));
  const reorderFavs = (from, to) => setFavs(prev => { const a = [...prev]; const fi = a.indexOf(from), ti = a.indexOf(to); if (fi < 0 || ti < 0) return prev; a.splice(ti, 0, a.splice(fi, 1)[0]); return persistFavs(a); });
  const changeSort = (s) => { setSort(s); try { localStorage.setItem(SORT_KEY, s); } catch (e) {} };
  const favSet = new Set(favs);
  const allItems = [];
  if (mkt?.groups) for (const g of Object.keys(mkt.groups)) for (const it of (mkt.groups[g] || [])) allItems.push({ ...it, _group: g });
  const favItems = favs.map(s => allItems.find(it => it.symbol === s)).filter(Boolean);
  const srt = (arr) => { if (!arr || sort === "padrao") return arr; const k = (x) => x.changePct == null ? (sort === "altas" ? -1e9 : 1e9) : x.changePct; return [...arr].sort((a, b) => sort === "altas" ? k(b) - k(a) : k(a) - k(b)); };

  useEffect(() => {
    let active = true;
    const load = async () => { try { const j = await api.get("/api/markets"); if (active && j && j.groups) setMkt(j); } catch (e) {} };
    load();
    const t = setInterval(load, 45000);
    return () => { active = false; clearInterval(t); };
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        // Pede 10 pregões e usa os últimos 5: garante 5 dias úteis mesmo com feriado na janela.
        const r = await fetch("/api/market-data?days=10");
        if (!r.ok) return;
        const j = await r.json();
        if (!active || !j.ok || !j.data) return;
        let any = false;
        const manual = [];
        // Só barras com máx/mín de verdade (nada de células vazias). Cada ativo
        // exibe os SEUS últimos 5 pregões reais — se um contrato tem buraco num
        // dia (ex.: WIN sem 03/05), ele simplesmente puxa o pregão real anterior,
        // sempre 5 linhas, sem células vazias.
        const real = (tk) => (j.data[tk] || []).filter(b => b && b.high != null && b.low != null);
        setRows(prev => {
          const next = { ...prev };
          TICKERS.forEach(tk => {
            const fmtIn = (v) => v == null ? "" : (tk === "WDO" ? Number(v).toFixed(1) : String(Math.round(Number(v))));
            const bars = real(tk).slice(-5);
            if (bars.length) {
              any = true;
              next[tk] = bars.map(e => ({ date: e.date, label: ddmm(e.date), high: fmtIn(e.high), low: fmtIn(e.low) }));
            } else {
              manual.push(tk);
            }
          });
          return next;
        });
        if (any) setMarketLoaded(true);
        setManualTickers(manual);
      } catch (e) { /* mantém entrada manual */ }
      finally { if (active) setLoadingMarket(false); }
    })();
    return () => { active = false; };
  }, []);

  const setCell = (ticker, i, field, val) => setRows(prev => {
    const r = prev[ticker].map((row, j) => j === i ? { ...row, [field]: val } : row);
    return { ...prev, [ticker]: r };
  });
  const getAmp = (row) => {
    const h = parseFloat(String(row.high).replace(",", ".")), l = parseFloat(String(row.low).replace(",", "."));
    if (isNaN(h) || isNaN(l) || (!h && !l)) return null;
    return Math.abs(h - l);
  };
  const getAvg = (ticker) => {
    const amps = rows[ticker].map(r => getAmp(r)).filter(v => v != null && v > 0);
    if (!amps.length) return null;
    return amps.reduce((a, b) => a + b, 0) / amps.length;
  };
  const fmtV = (ticker, v) => {
    const n = parseFloat(String(v).replace(",", "."));
    if (!n || isNaN(n)) return "—";
    return ticker === "WDO" ? n.toFixed(1) : Math.round(n).toLocaleString("pt-BR");
  };
  const ampColor = (amp, avg) => {
    if (!avg || !amp) return T.gold;
    const r = amp / avg;
    return r >= 1.15 ? T.green : r <= 0.85 ? T.red : T.gold;
  };
  const loadNews = async (force) => {
    setNewsLoading(true); setNewsError(null);
    try {
      const j = await api.get("/api/news" + (force ? "?refresh=1" : ""));
      setNews({ summary: j.summary || "", events: Array.isArray(j.events) ? j.events : [], headlines: Array.isArray(j.headlines) ? j.headlines : [], generatedAt: j.generatedAt, stale: j.stale });
      if (j.ok === false && (!j.events || j.events.length === 0)) setNewsError(j.error || "Não foi possível carregar os eventos agora.");
    } catch (e) { setNewsError(e.message); }
    setNewsLoading(false);
  };
  // Carrega a agenda automaticamente ao abrir o Panorama (cache compartilhado no backend).
  useEffect(() => { loadNews(false); }, []);

  const cInput = (color) => ({ textAlign: "center", padding: "6px 4px", fontSize: 12, color, borderColor: color + "44" });

  return (
    <div className="fh-page" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <div style={{ fontSize: 13, color: T.mut }}>Máxima · mínima · amplitude da semana — preenchido automaticamente e editável.</div>
        {loadingMarket
          ? <span style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: T.mut }}><Spinner size={14} /> Carregando cotações...</span>
          : marketLoaded ? <Badge tone="green">● DADOS DO MERCADO</Badge> : <Badge tone="mut">○ ENTRADA MANUAL</Badge>}
      </div>
      {!loadingMarket && manualTickers.length > 0 && (
        <div style={{ fontSize: 11, color: T.dim, marginTop: -8 }}>
          ⓘ Sem cotação automática para {manualTickers.join(", ")} — preencha manualmente.
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(330px, 1fr))", gap: 14 }}>
        {TICKERS.map(ticker => {
          const avg = getAvg(ticker);
          return (
            <Card key={ticker} style={{ overflow: "hidden" }}>
              <div style={{ padding: "10px 14px", display: "flex", alignItems: "center", gap: 8, borderBottom: "1px solid " + T.line, background: T.panel2 }}>
                <span style={{ fontSize: 16, fontWeight: 800, color: T.gold, fontFamily: T.mono }}>{ticker}</span>
                <span style={{ fontSize: 12, color: T.mut }}>{LABELS[ticker]}</span>
                <div style={{ marginLeft: "auto", textAlign: "right", lineHeight: 1.1 }}>
                  <div style={{ fontSize: 9, color: T.dim, letterSpacing: 0.5 }}>AMPL. MÉDIA</div>
                  <div style={{ fontSize: 15, fontWeight: 800, color: T.gold, fontFamily: T.mono }}>{avg != null ? fmtV(ticker, avg) : "—"}</div>
                </div>
              </div>
              <div style={{ display: "grid", gridTemplateColumns: "48px 1fr 1fr 62px", gap: 8, padding: "6px 12px", borderBottom: "1px solid " + T.line }}>
                {["DATA", "MÁX", "MÍN", "AMPL"].map((h, k) => <div key={h} style={{ fontSize: 10, color: T.dim, letterSpacing: 0.4, textAlign: k === 3 ? "right" : "left" }}>{h}</div>)}
              </div>
              {rows[ticker].map((row, i) => {
                const amp = getAmp(row);
                const ac = ampColor(amp, avg);
                const isToday = row.date === todayISO;
                return (
                  <div key={row.date || i} style={{ display: "grid", gridTemplateColumns: "48px 1fr 1fr 62px", alignItems: "center", gap: 8, padding: "5px 12px", borderBottom: i < rows[ticker].length - 1 ? "1px solid " + T.line : "none", background: isToday ? T.goldSoft : "transparent" }}>
                    <span style={{ fontSize: 12, color: isToday ? T.gold : T.mut, fontWeight: isToday ? 700 : 400, fontFamily: T.mono }}>{row.label}</span>
                    <Input mono value={row.high} onChange={e => setCell(ticker, i, "high", e.target.value)} placeholder={ticker === "WDO" ? "0.0" : "000000"} style={cInput(T.blue)} />
                    <Input mono value={row.low} onChange={e => setCell(ticker, i, "low", e.target.value)} placeholder={ticker === "WDO" ? "0.0" : "000000"} style={cInput(T.purple)} />
                    <div style={{ textAlign: "right", fontFamily: T.mono }}>
                      {amp != null ? <span style={{ fontSize: 13, fontWeight: 700, color: ac }}>{fmtV(ticker, amp)}</span> : <span style={{ color: T.dim }}>—</span>}
                    </div>
                  </div>
                );
              })}
              <button className="fh-btn" onClick={() => setAnaliseAtivo(ticker)}
                style={{ width: "100%", border: "none", borderTop: "1px solid " + T.line, background: T.panel2, color: analises[ticker] ? T.text : T.mut, padding: "9px 14px", fontSize: 12, fontWeight: 600, cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "center", gap: 8 }}>
                <span style={{ width: 7, height: 7, borderRadius: "50%", background: analises[ticker] ? T.green : T.dim, boxShadow: analises[ticker] ? "0 0 6px " + T.green : "none" }} />
                📊 Análise técnica IA{analises[ticker] ? "" : (canWriteAnalise ? " — gerar" : " · em breve")}
              </button>
            </Card>
          );
        })}
      </div>

      {analiseAtivo && (
        <AnaliseModal ativo={analiseAtivo} label={LABELS[analiseAtivo]} data={analises[analiseAtivo]}
          canWrite={canWriteAnalise} onClose={() => setAnaliseAtivo(null)}
          onSaved={(a) => { setAnalises(prev => ({ ...prev, [analiseAtivo]: a })); }} />
      )}

      {/* Mercado global: relógio de sessões + painéis de cotação */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, marginTop: 4 }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: T.text }}>Mercado global</div>
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <div style={{ display: "flex", border: "1px solid " + T.line, borderRadius: 8, overflow: "hidden" }}>
            {[["padrao", "Padrão"], ["altas", "Altas"], ["baixas", "Baixas"]].map(([k, l]) => (
              <button key={k} onClick={() => changeSort(k)} style={{ padding: "5px 11px", fontSize: 11, fontWeight: 700, border: "none", cursor: "pointer", background: sort === k ? T.goldSoft : "transparent", color: sort === k ? T.gold : T.mut }}>{l}</button>
            ))}
          </div>
          {mkt?.generatedAt && <span style={{ fontSize: 11, color: T.dim, fontFamily: T.mono }}>atualizado {fmtTime(mkt.generatedAt)}{mkt.stale ? " · offline" : ""}</span>}
        </div>
      </div>
      <MarketClock />
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(285px, 1fr))", gap: 14 }}>
        {favItems.length > 0 && <MarketBoard title="⭐ Favoritos" items={favItems} favs={favSet} onToggleFav={toggleFav} reorderable onReorder={reorderFavs} />}
        <MarketBoard title="Índices" items={srt(mkt?.groups?.indices)} group="indices" favs={favSet} onToggleFav={toggleFav} />
        <MarketBoard title="Futuros" items={srt(mkt?.groups?.futuros)} group="indices" favs={favSet} onToggleFav={toggleFav} />
        <MarketBoard title="Juros e Moedas" items={srt([...(mkt?.groups?.juros || []).map(x => ({ ...x, _group: "juros" })), ...(mkt?.groups?.moedas || [])])} group="moedas" favs={favSet} onToggleFav={toggleFav} />
        <MarketBoard title="Commodities" items={srt(mkt?.groups?.commodities)} group="commodities" favs={favSet} onToggleFav={toggleFav} />
        <MarketBoard title="Cripto" items={srt(mkt?.groups?.cripto)} group="cripto" favs={favSet} onToggleFav={toggleFav} />
      </div>

      {/* Fechamento do dia: entre as cotações e a seção de notícias/panorama */}
      <FechamentoBotao info={fechInfo} onOpen={() => setFechOpen(true)} />
      {fechOpen && <FechamentoModal session={session} onClose={() => setFechOpen(false)} onLoaded={setFechInfo} />}

      {/* Panorama IA (direcional do dia) + Notícias em duas colunas */}
      <div className="fh-news-grid">
        <PanoramaIACard mkt={mkt} news={news} rows={rows} analises={analises} />
        <NewsPanel news={news} loading={newsLoading && !news} error={newsError} refreshing={newsLoading} onRefresh={() => loadNews(true)} />
      </div>
    </div>
  );
}

// ─── Linha de posição ───────────────────────────────────────────────────────────
// Converte um preço que pode vir como número ou string ("38,50"/"1.234,50") em
// número (ou null). Usado ao normalizar a resposta da IA na busca da carteira.
function numBR(v) {
  if (typeof v === "number") return isFinite(v) ? v : null;
  if (v == null) return null;
  let s = String(v).trim().replace(/[^\d.,-]/g, "");
  if (s.includes(",") && s.includes(".")) s = s.replace(/\./g, "").replace(",", ".");
  else if (s.includes(",")) s = s.replace(",", ".");
  const n = parseFloat(s);
  return isNaN(n) ? null : n;
}
// Formata um preço com segurança: "—" quando o valor é nulo/inválido (evita
// quebrar a tela ao renderizar recomendações/posições com preço ausente).
const px = (v, dp = 2) => (typeof v === "number" && isFinite(v)) ? v.toFixed(dp) : "—";

// Direção de uma recomendação/posição. Compat: se não houver campo `direcao`,
// deduz por alvo vs entrada (alvo abaixo da entrada = venda/short).
const tradeDir = (x) => (x.direcao === "VENDA" || (x.direcao == null && Number(x.alvo) < Number(x.entrada))) ? "VENDA" : "COMPRA";
const tradePot = (x) => { const r = ((x.alvo - x.entrada) / x.entrada) * 100; return tradeDir(x) === "VENDA" ? -r : r; };   // ganho até o alvo (%)
const tradeRisco = (x) => { const r = ((x.stop - x.entrada) / x.entrada) * 100; return tradeDir(x) === "VENDA" ? -r : r; }; // risco até o stop (%) — negativo
const closePct = (p, saida) => { const r = ((saida - p.entrada) / p.entrada) * 100; return tradeDir(p) === "VENDA" ? -r : r; };

// Sugestão padrão de alvo/stop (±5% da entrada, direção-aware) para o formulário
// de recomendação. Compra: alvo acima / stop abaixo · Venda: o inverso. Apenas
// pré-preenche — o analista pode sobrescrever livremente.
const DEF_ALVO_STOP_PCT = 5;
const sugAlvo = (entrada, dir) => { const v = parseFloat(entrada); return v > 0 ? v * (dir === "VENDA" ? 1 - DEF_ALVO_STOP_PCT / 100 : 1 + DEF_ALVO_STOP_PCT / 100) : null; };
const sugStop = (entrada, dir) => { const v = parseFloat(entrada); return v > 0 ? v * (dir === "VENDA" ? 1 + DEF_ALVO_STOP_PCT / 100 : 1 - DEF_ALVO_STOP_PCT / 100) : null; };
const fmt2 = (n) => (n == null || isNaN(n)) ? "" : String(+Number(n).toFixed(2));

// ─── Cotação ao vivo na Carteira (marcação a mercado) ────────────────────────
const liveResult = (item, price) => closePct(item, price); // % desde a entrada (direção-aware)
const hitTarget = (item, price) => tradeDir(item) === "VENDA" ? price <= Number(item.alvo) : price >= Number(item.alvo);
const hitStop = (item, price) => tradeDir(item) === "VENDA" ? price >= Number(item.stop) : price <= Number(item.stop);
// Estado do gatilho: itens legados (sem o campo) contam como posicionados.
const gatStatus = (x) => (x && x.gatilho && x.gatilho.status) || "POSICIONADA";
const isAguardando = (x) => gatStatus(x) === "AGUARDANDO" && x.status !== "EXPIRADA";

function LiveBar({ item, price }) {
  const s = Number(item.stop), e = Number(item.entrada), a = Number(item.alvo);
  const span = a - s;
  const clamp = (x) => Math.max(0, Math.min(1, x));
  const ePos = span ? clamp((e - s) / span) : 0.5;
  const pPos = span ? clamp((price - s) / span) : 0.5;
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ position: "relative", height: 6, borderRadius: 3, background: "linear-gradient(90deg," + T.red + "66," + T.gold + "44," + T.green + "66)" }}>
        <div title="Entrada" style={{ position: "absolute", left: "calc(" + (ePos * 100) + "% - 1px)", top: -2, width: 2, height: 10, background: T.text, opacity: 0.75 }} />
        <div title="Preço atual" style={{ position: "absolute", left: "calc(" + (pPos * 100) + "% - 5px)", top: -4, width: 0, height: 0, borderLeft: "5px solid transparent", borderRight: "5px solid transparent", borderTop: "7px solid " + T.gold }} />
      </div>
      <div style={{ display: "flex", justifyContent: "space-between", marginTop: 5, fontSize: 10, color: T.dim, fontFamily: T.mono }}>
        <span style={{ color: T.red }}>stop {s.toFixed(2)}</span>
        <span>entrada {e.toFixed(2)}</span>
        <span style={{ color: T.green }}>alvo {a.toFixed(2)}</span>
      </div>
    </div>
  );
}

function LivePanel({ item, cot }) {
  const st = gatStatus(item);

  // Entrada ainda não acionada: sem P&L e sem alvo/stop — só a distância até o gatilho.
  if (st === "AGUARDANDO") {
    const e = Number(item.entrada);
    const price = cot && cot.price != null ? cot.price : null;
    const dist = price != null && e ? ((price - e) / e) * 100 : null;
    return (
      <div style={{ padding: "0 16px 14px" }}>
        <div style={{ background: T.inset, border: "1px dashed " + T.gold + "55", borderRadius: 10, padding: "11px 13px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span style={{ fontSize: 13 }}>⏳</span>
              <span style={{ fontSize: 11, fontWeight: 700, color: T.gold, letterSpacing: 0.4 }}>AGUARDANDO ENTRADA</span>
              {price != null && <span style={{ fontSize: 14, fontWeight: 700, color: T.text, fontFamily: T.mono }}>R$ {price.toFixed(2)}</span>}
            </div>
            <div style={{ textAlign: "right" }}>
              <div style={{ fontSize: 10, color: T.dim }}>ATÉ A ENTRADA</div>
              <div style={{ fontSize: 14, fontWeight: 800, color: T.gold, fontFamily: T.mono }}>{dist != null ? (dist >= 0 ? "+" : "") + dist.toFixed(2) + "%" : "—"}</div>
            </div>
          </div>
          {price != null && <LiveBar item={item} price={price} />}
          <div style={{ marginTop: 8, fontSize: 11, color: T.dim }}>
            A operação só inicia quando o preço tocar R$ {e ? e.toFixed(2) : "—"} · validade {Math.min(Math.max(parseInt(item.validadeDias) || 3, 1), 30)} dia(s) útil(eis)
          </div>
        </div>
      </div>
    );
  }

  if (!cot || cot.price == null) return null;
  const price = cot.price;
  const res = liveResult(item, price), up = res >= 0;
  const dayUp = (cot.changePct ?? 0) >= 0;
  const tgt = hitTarget(item, price), stp = hitStop(item, price);
  const trigAt = item.gatilho && item.gatilho.triggeredAt && !item.gatilho.legacy ? new Date(item.gatilho.triggeredAt) : null;
  return (
    <div style={{ padding: "0 16px 14px" }}>
      <div style={{ background: T.inset, border: "1px solid " + (tgt ? T.green + "66" : stp ? T.red + "66" : T.line), borderRadius: 10, padding: "11px 13px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span title={cot.stale ? "último valor conhecido" : "ao vivo (delay ~15min)"} style={{ width: 7, height: 7, borderRadius: "50%", background: cot.stale ? T.dim : T.green, boxShadow: cot.stale ? "none" : "0 0 6px " + T.green }} />
            <span style={{ fontSize: 11, color: T.dim }}>ATUAL</span>
            <span style={{ fontSize: 16, fontWeight: 800, color: T.text, fontFamily: T.mono }}>R$ {price.toFixed(2)}</span>
            {cot.changePct != null && <span style={{ fontSize: 12, fontWeight: 700, color: dayUp ? T.green : T.red, fontFamily: T.mono }}>{(dayUp ? "▲ +" : "▼ ") + cot.changePct.toFixed(2)}%</span>}
          </div>
          <div style={{ textAlign: "right" }}>
            <div style={{ fontSize: 10, color: T.dim }}>DESDE A ENTRADA</div>
            <div style={{ fontSize: 16, fontWeight: 800, color: up ? T.green : T.red, fontFamily: T.mono }}>{(up ? "+" : "") + res.toFixed(2)}%</div>
          </div>
        </div>
        <LiveBar item={item} price={price} />
        <div style={{ marginTop: 9, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          {trigAt && <span style={{ fontSize: 11, color: T.dim }}>● posicionada em {trigAt.toLocaleDateString("pt-BR")}</span>}
          {(tgt || stp) && <Badge tone={tgt ? "green" : "red"}>{tgt ? "🎯 Alvo atingido" : "🛑 Stop atingido"}</Badge>}
        </div>
      </div>
    </div>
  );
}

function PosicaoRow({ p, cot, onFechar, onRemove, onExcluir, canManage }) {
  // Botão de exclusão do staff (qualquer status) — hard delete, não contabiliza.
  const StaffDel = () => (canManage && onExcluir)
    ? <button className="fh-btn" onClick={() => onExcluir(p.posId)} title="Excluir posição (staff) — não contabiliza" style={{ background: "transparent", border: "1px solid " + T.red + "55", color: T.red, borderRadius: 8, width: 30, height: 32, display: "inline-flex", alignItems: "center", justifyContent: "center" }}><Icon name="trash" size={14} /></button>
    : null;
  const [saida, setSaida] = useState("");
  const aguardando = isAguardando(p);
  const expirada = p.status === "EXPIRADA";
  const isAberta = p.status === "ABERTA" && !aguardando;
  const venda = tradeDir(p) === "VENDA";
  const live = isAberta && cot && cot.price != null ? closePct(p, cot.price) : null;
  const pctVal = p.precoSaida != null ? closePct(p, p.precoSaida) : (live != null ? live : null);
  const pctColor = pctVal == null ? T.dim : pctVal >= 0 ? T.green : T.red;
  const hit = live != null && hitTarget(p, cot.price) ? " 🎯" : live != null && hitStop(p, cot.price) ? " 🛑" : "";
  return (
    <div style={{ display: "grid", gridTemplateColumns: "84px 1fr 90px 90px 90px 90px 80px 190px", gap: 8, padding: "11px 16px", borderBottom: "1px solid " + T.line, alignItems: "center", fontFamily: T.mono }}>
      <div>
        <div style={{ fontSize: 14, fontWeight: 700, color: T.gold }}>{p.ticker}{hit}</div>
        <div style={{ fontSize: 10, color: venda ? T.red : T.green, fontWeight: 700 }}>{venda ? "▼ VENDA" : "▲ COMPRA"}</div>
        <div style={{ fontSize: 11, color: T.dim }}>{p.dataEntrada}</div>
      </div>
      <div style={{ fontSize: 13, color: T.mut, fontFamily: T.sans }}>{p.nome || "—"}</div>
      <div style={{ fontSize: 13, color: T.text }}>R$ {px(p.entrada)}</div>
      <div style={{ fontSize: 13, color: T.green }}>R$ {px(p.alvo)}</div>
      <div style={{ fontSize: 13, color: T.red }}>R$ {px(p.stop)}</div>
      <div style={{ fontSize: 13, color: aguardando ? T.gold : p.precoSaida ? T.gold : (live != null ? T.mut : T.dim), display: "flex", alignItems: "center", gap: 5 }}>
        {live != null && <span title={cot.stale ? "último valor conhecido" : "ao vivo (delay ~15min)"} style={{ width: 6, height: 6, borderRadius: "50%", background: cot.stale ? T.dim : T.green, flexShrink: 0 }} />}
        {aguardando ? "⏳" : p.precoSaida ? "R$ " + p.precoSaida.toFixed(2) : (live != null ? "R$ " + cot.price.toFixed(2) : "—")}
      </div>
      <div style={{ fontSize: 15, fontWeight: 700, color: pctColor }}>{pctVal == null ? "—" : (pctVal >= 0 ? "+" : "") + pctVal.toFixed(2) + "%"}</div>
      <div>
        {expirada ? (
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <Badge tone="mut" title={p.invalidadaPor === "alvo" ? "Preço atingiu o alvo sem acionar a entrada — o movimento aconteceu sem você" : p.invalidadaPor === "stop" ? "Preço atingiu o stop sem acionar a entrada — premissa da operação quebrada" : "Não acionada dentro do prazo de validade"}>✖ {p.invalidadaPor === "alvo" ? "alvo sem acionar" : p.invalidadaPor === "stop" ? "stop sem acionar" : "não acionada"}{p.expirouEm ? " · " + p.expirouEm : ""}</Badge>
            <StaffDel />
          </div>
        ) : aguardando ? (
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <Badge tone="gold">⏳ aguardando R$ {Number(p.entrada).toFixed(2)}</Badge>
            {onRemove && <button className="fh-btn" onClick={() => onRemove(p.posId)} title="Descartar (não vou acompanhar)" style={{ background: "transparent", border: "1px solid " + T.line, color: T.dim, borderRadius: 8, width: 30, height: 32, fontSize: 16 }}>×</button>}
          </div>
        ) : isAberta ? (
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <Input mono type="number" step="0.01" value={saida} onChange={e => setSaida(e.target.value)} placeholder="Saída R$" style={{ padding: "7px 9px", fontSize: 13 }} />
            <Button variant="danger" size="sm" onClick={() => { const v = parseFloat(saida); if (v) onFechar(p.posId, v); }}>Fechar</Button>
            {onRemove && <button className="fh-btn" onClick={() => onRemove(p.posId)} title="Descartar (não participei)" style={{ background: "transparent", border: "1px solid " + T.line, color: T.dim, borderRadius: 8, width: 30, height: 32, fontSize: 16 }}>×</button>}
          </div>
        ) : (
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <Badge tone="mut">{p.fechadoAuto ? (p.motivoFechamento === "alvo" ? "🎯 " : "🛑 ") : "✓ "}{p.dataSaida}</Badge>
            <StaffDel />
          </div>
        )}
      </div>
    </div>
  );
}


// Imagem (print do gráfico) de uma recomendação — carregada sob demanda.
function RecImage({ id, onOpen }) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    let on = true;
    (async () => { try { const j = await api.get("/api/carteira?img=" + encodeURIComponent(id)); if (on && j.image) setSrc(j.image); } catch (e) {} })();
    return () => { on = false; };
  }, [id]);
  if (!src) return null;
  return (
    <div style={{ padding: "0 16px 14px" }}>
      <img src={src} alt="Gráfico" onClick={() => onOpen && onOpen(src)} style={{ width: "100%", maxHeight: 200, objectFit: "cover", borderRadius: 8, border: "1px solid " + T.line, cursor: "zoom-in", display: "block" }} />
    </div>
  );
}

// Encerrar uma recomendação (resultado oficial da call) — só admin.
function EncerrarRec({ onConfirm }) {
  const [v, setV] = useState("");
  return (
    <div style={{ display: "flex", gap: 6, padding: "0 16px 14px", alignItems: "center" }}>
      <Input mono type="number" step="0.01" value={v} onChange={e => setV(e.target.value)} placeholder="Preço de saída (encerrar call)" style={{ flex: 1, padding: "7px 9px", fontSize: 13 }} />
      <Button variant="ghost" size="sm" onClick={() => { const x = parseFloat(v); if (x) onConfirm(x); }}>Encerrar</Button>
    </div>
  );
}

// Curva de capital: % acumulado dos trades fechados (verde no ganho, vermelho na perda).
function EquityCurve({ positions, title = "Curva de capital", noun = "trade", emptyHint = "A curva aparece quando você fechar a primeira posição." }) {
  const parse = (d) => { if (!d) return 0; const [dd, mm, yy] = String(d).split("/"); const t = new Date(`${yy}-${mm}-${dd}`).getTime(); return isNaN(t) ? 0 : t; };
  const closed = positions.filter(p => p.resultado != null).sort((a, b) => parse(a.dataSaida) - parse(b.dataSaida));
  let cum = 0;
  const pts = [{ cum: 0 }];
  closed.forEach(p => { cum += p.resultado; pts.push({ cum: +cum.toFixed(2) }); });
  const total = cum;

  if (!closed.length) {
    return (
      <Card style={{ overflow: "hidden" }}>
        <div style={{ padding: "14px 18px", borderBottom: "1px solid " + T.line, background: T.panel2, fontSize: 15, fontWeight: 700, color: T.text }}>{title}</div>
        <div style={{ padding: 28, textAlign: "center", fontSize: 14, color: T.dim }}>{emptyHint}</div>
      </Card>
    );
  }

  const W = 1000, H = 230, padL = 14, padR = 14, padT = 16, padB = 18;
  const vals = pts.map(p => p.cum);
  let minV = Math.min(0, ...vals), maxV = Math.max(0, ...vals);
  if (minV === maxV) { minV -= 1; maxV += 1; }
  const m = (maxV - minV) * 0.08; minV -= m; maxV += m;
  const n = pts.length;
  const x = (i) => padL + (n === 1 ? 0 : (i / (n - 1)) * (W - padL - padR));
  const y = (v) => padT + (1 - (v - minV) / (maxV - minV)) * (H - padT - padB);
  const line = pts.map((p, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(p.cum).toFixed(1)).join(" ");
  const area = "M" + x(0).toFixed(1) + " " + y(0).toFixed(1) + " " + pts.map((p, i) => "L" + x(i).toFixed(1) + " " + y(p.cum).toFixed(1)).join(" ") + " L" + x(n - 1).toFixed(1) + " " + y(0).toFixed(1) + " Z";
  const color = total >= 0 ? T.green : T.red;
  const y0 = y(0);
  const gid = "fh-eq-" + String(title).replace(/\W+/g, "");

  return (
    <Card style={{ overflow: "hidden" }}>
      <div style={{ padding: "14px 18px", borderBottom: "1px solid " + T.line, background: T.panel2, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: T.text }}>{title}</div>
        <div style={{ fontSize: 13, color: T.dim }}>{closed.length} {noun}{closed.length > 1 ? "s" : ""} · acumulado <span style={{ color, fontWeight: 700, fontFamily: T.mono }}>{(total >= 0 ? "+" : "") + total.toFixed(2)}%</span></div>
      </div>
      <div style={{ padding: 12 }}>
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", display: "block" }}>
          <defs>
            <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity="0.22" />
              <stop offset="100%" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          <line x1={padL} y1={y0} x2={W - padR} y2={y0} stroke={T.line} strokeWidth="1" strokeDasharray="4 4" />
          <path d={area} fill={`url(#${gid})`} />
          <path d={line} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx={x(n - 1)} cy={y(pts[n - 1].cum)} r="4" fill={color} />
        </svg>
      </div>
    </Card>
  );
}

// ─── Carteira Recomendada ─────────────────────────────────────────────────────
// Autocomplete de ticker com a lista oficial da brapi: o usuário é obrigado a
// selecionar um ativo existente (evita tickers inexistentes/errados).
function TickerSelect({ value, ok, onText, onPick }) {
  const [sugs, setSugs] = useState([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const tRef = useRef(null);
  const buscar = (txt) => {
    if (tRef.current) clearTimeout(tRef.current);
    if (!txt || txt.length < 2) { setSugs([]); setOpen(false); return; }
    tRef.current = setTimeout(async () => {
      setBusy(true);
      try { const j = await api.get("/api/tickers?q=" + encodeURIComponent(txt)); setSugs(j.results || []); setOpen(true); }
      catch (e) { setSugs([]); }
      finally { setBusy(false); }
    }, 350);
  };
  return (
    <div style={{ position: "relative" }}>
      <Input mono value={value}
        onChange={e => { const v = e.target.value.toUpperCase(); onText(v); buscar(v); }}
        onFocus={() => sugs.length > 0 && setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 180)}
        placeholder="PETR4"
        style={{ borderColor: value ? (ok ? T.green + "66" : T.gold + "66") : undefined }} />
      {busy && <span style={{ position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)" }}><Spinner size={13} /></span>}
      {open && sugs.length > 0 && (
        <div style={{ position: "absolute", top: "100%", left: 0, right: 0, zIndex: 40, marginTop: 4, background: T.panel2, border: "1px solid " + T.line, borderRadius: 8, maxHeight: 220, overflowY: "auto", boxShadow: "0 8px 24px rgba(0,0,0,.45)" }}>
          {sugs.map(s => (
            <div key={s.ticker} onMouseDown={() => { onPick(s); setOpen(false); }}
              style={{ padding: "8px 11px", cursor: "pointer", display: "flex", alignItems: "center", gap: 10, borderBottom: "1px solid " + T.line }}>
              <span style={{ fontFamily: T.mono, fontWeight: 700, color: T.gold, fontSize: 13, flexShrink: 0 }}>{s.ticker}</span>
              <span style={{ fontSize: 12, color: T.mut, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", flex: 1 }}>{s.nome}</span>
              {s.preco != null && <span style={{ fontFamily: T.mono, fontSize: 12, color: T.text, flexShrink: 0 }}>R$ {s.preco.toFixed(2)}</span>}
            </div>
          ))}
        </div>
      )}
      {open && !busy && sugs.length === 0 && value.length >= 2 && (
        <div style={{ position: "absolute", top: "100%", left: 0, right: 0, zIndex: 40, marginTop: 4, background: T.panel2, border: "1px solid " + T.line, borderRadius: 8, padding: "9px 11px", fontSize: 12, color: T.dim }}>Nenhum ativo encontrado.</div>
      )}
    </div>
  );
}

// ─── Carteira própria (ações + opções) ───────────────────────────────────────
// Montada pelo próprio usuário, separada das recomendações do analista.
//   • Ações: cotação ao vivo (delay ~15min) via /api/cotacoes.
//   • Opções: preço de fechamento (EOD) + gregas via brapi, marcado no backend.
const fmtVenc = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || "")); return m ? `${m[3]}/${m[2]}/${m[1].slice(2)}` : (iso || "—"); };
const carteiraDir = (p) => p.direcao === "VENDA" ? -1 : 1;   // long (+1) vs short/lançador (-1)
const precoAtualDe = (p, cot) => p.kind === "opcao" ? (typeof p.precoAtual === "number" ? p.precoAtual : null) : (cot && cot.price != null ? cot.price : null);
const pnlPctDe = (p, price) => (price == null || !p.precoMedio) ? null : carteiraDir(p) * ((price - p.precoMedio) / p.precoMedio) * 100;
const pnlCashDe = (p, price) => (price == null || p.precoMedio == null) ? null : carteiraDir(p) * (price - p.precoMedio) * (Number(p.qty) || 0);
const alertaDe = (p, price) => {
  if (price == null || p.status !== "ABERTA") return null;
  const venda = p.direcao === "VENDA";
  if (p.alvo != null && p.alvo !== "" && (venda ? price <= Number(p.alvo) : price >= Number(p.alvo))) return "alvo";
  if (p.stop != null && p.stop !== "" && (venda ? price >= Number(p.stop) : price <= Number(p.stop))) return "stop";
  return null;
};

// Seletor guiado de opção: ativo subjacente → vencimento → tipo → série (strike).
function OpcaoPicker({ form, setForm }) {
  const [exps, setExps] = useState([]);
  const [chain, setChain] = useState([]);
  const [loadingExp, setLoadingExp] = useState(false);
  const [loadingChain, setLoadingChain] = useState(false);
  const [erro, setErro] = useState("");

  const carregarVencimentos = async (underlying) => {
    setExps([]); setChain([]); setErro("");
    setForm(p => ({ ...p, expiration: "", symbol: "", strike: "", serieClose: null }));
    if (!underlying) return;
    setLoadingExp(true);
    try {
      const j = await api.get("/api/market?kind=options&op=expirations&underlying=" + encodeURIComponent(underlying));
      setExps(j.expirations || []);
      if (!(j.expirations || []).length) setErro("Sem opções listadas para " + underlying + ".");
    } catch (e) { setErro(e.message); }
    finally { setLoadingExp(false); }
  };
  const carregarChain = async (underlying, exp) => {
    setChain([]); setErro("");
    setForm(p => ({ ...p, symbol: "", strike: "", serieClose: null }));
    if (!underlying || !exp) return;
    setLoadingChain(true);
    try {
      const j = await api.get("/api/market?kind=options&op=chain&underlying=" + encodeURIComponent(underlying) + "&exp=" + encodeURIComponent(exp));
      setChain(j.series || []);
      if (!(j.series || []).length) setErro("Sem séries negociadas nesse vencimento.");
    } catch (e) { setErro(e.message); }
    finally { setLoadingChain(false); }
  };

  const series = chain.filter(s => s.side === form.side).sort((a, b) => (a.strike || 0) - (b.strike || 0));

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <Field label="Ativo subjacente" hint={form.underlying ? (form.underlyingOk ? "✓ " + form.underlying : "Selecione na lista") : "Ação/ETF/índice da opção (ex.: PETR4)"}>
        <TickerSelect value={form.underlying} ok={form.underlyingOk}
          onText={(v) => setForm(p => ({ ...p, underlying: v, underlyingOk: false }))}
          onPick={(s) => { setForm(p => ({ ...p, underlying: s.ticker, underlyingOk: true })); carregarVencimentos(s.ticker); }} />
      </Field>

      {form.underlyingOk && (
        <Field label="Vencimento" hint={loadingExp ? "Buscando vencimentos..." : "Data em que a opção vence"}>
          <select className="fh-input" value={form.expiration} disabled={loadingExp || !exps.length}
            onChange={e => { const v = e.target.value; setForm(p => ({ ...p, expiration: v })); carregarChain(form.underlying, v); }}
            style={{ width: "100%", fontFamily: T.mono }}>
            <option value="">{loadingExp ? "carregando..." : (exps.length ? "selecione o vencimento" : "sem vencimentos")}</option>
            {exps.map(d => <option key={d} value={d}>{fmtVenc(d)}</option>)}
          </select>
        </Field>
      )}

      {form.expiration && (
        <Field label="Tipo">
          <div style={{ display: "flex", gap: 8 }}>
            {[["call", "CALL (compra)", T.green], ["put", "PUT (venda)", T.red]].map(([v, l, c]) => {
              const on = form.side === v;
              return <button key={v} type="button" className="fh-btn" onClick={() => setForm(p => ({ ...p, side: v, symbol: "", strike: "", serieClose: null }))}
                style={{ flex: 1, padding: "9px 12px", fontSize: 13, fontWeight: 600, borderRadius: 8, border: "1px solid " + (on ? c + "88" : T.line), background: on ? c + "1a" : "transparent", color: on ? c : T.mut }}>{l}</button>;
            })}
          </div>
        </Field>
      )}

      {form.expiration && (
        <Field label="Série (strike)" hint={loadingChain ? "Buscando séries..." : "Strike em reais · último fechamento entre parênteses"}>
          <select className="fh-input" value={form.symbol} disabled={loadingChain || !series.length}
            onChange={e => {
              const s = series.find(x => x.symbol === e.target.value);
              setForm(p => ({ ...p, symbol: s ? s.symbol : "", strike: s ? s.strike : "", serieClose: s ? s.close : null, precoMedio: (p.precoMedio === "" && s && s.close != null) ? String(s.close) : p.precoMedio }));
            }}
            style={{ width: "100%", fontFamily: T.mono }}>
            <option value="">{loadingChain ? "carregando..." : (series.length ? "selecione o strike" : "sem séries")}</option>
            {series.map(s => <option key={s.symbol} value={s.symbol}>{"R$ " + (s.strike != null ? s.strike.toFixed(2) : "—") + " · " + s.symbol + (s.close != null ? "  (R$ " + s.close.toFixed(2) + ")" : "")}</option>)}
          </select>
        </Field>
      )}

      {erro && <div style={{ fontSize: 12, color: T.gold }}>{erro}</div>}
      {form.symbol && <div style={{ fontSize: 12, color: T.dim, fontFamily: T.mono }}>Série selecionada: <span style={{ color: T.gold }}>{form.symbol}</span> · {form.side.toUpperCase()} · strike R$ {Number(form.strike).toFixed(2)} · venc {fmtVenc(form.expiration)}</div>}
    </div>
  );
}

const CARTEIRA_FORM_VAZIO = { kind: "acao", ticker: "", tickerOk: false, nome: "", direcao: "COMPRA", qty: "", precoMedio: "", alvo: "", stop: "", obs: "", underlying: "", underlyingOk: false, expiration: "", side: "call", symbol: "", strike: "", serieClose: null };

function MinhaCarteira() {
  const [posicoes, setPosicoes] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState(CARTEIRA_FORM_VAZIO);
  const [cotacoes, setCotacoes] = useState({});
  const [cotAt, setCotAt] = useState(0);
  const [page, setPage] = useState(1);
  const idRef = useRef(1);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const p = await api.get("/api/posicoes?scope=own");
        if (!active) return;
        const list = p.posicoes || [];
        setPosicoes(list);
        idRef.current = Math.max(0, ...list.map(x => x.id || 0)) + 1;
      } catch (e) { if (active) setLoadError(e.message); }
      finally { if (active) setLoaded(true); }
    })();
    return () => { active = false; };
  }, []);

  // Cotações ao vivo das AÇÕES abertas (opções são marcadas no backend, EOD).
  useEffect(() => {
    let active = true;
    const tickers = [...new Set(posicoes.filter(p => p.kind !== "opcao" && p.status === "ABERTA").map(p => p.ticker).filter(Boolean))];
    if (!tickers.length) { setCotacoes({}); return; }
    const load = async () => {
      try { const j = await api.get("/api/cotacoes?tickers=" + encodeURIComponent(tickers.join(","))); if (active && j && j.quotes) { setCotacoes(j.quotes); setCotAt(j.generatedAt || Date.now()); } }
      catch (e) { /* mantém o último valor */ }
    };
    load();
    const t = setInterval(load, 600000);
    return () => { active = false; clearInterval(t); };
  }, [posicoes]);

  const salvar = async (list) => {
    try { await api.post("/api/posicoes?scope=own", { posicoes: list }); }
    catch (e) { setLoadError("Falha ao salvar a carteira: " + e.message); }
  };
  const setF = (k, v) => setForm(p => ({ ...p, [k]: v }));

  const podeAdicionar = () => {
    const pm = numBR(form.precoMedio), q = parseInt(form.qty);
    if (!(pm > 0) || !(q > 0)) return false;
    return form.kind === "opcao" ? !!(form.underlyingOk && form.symbol && form.expiration) : !!(form.ticker && form.tickerOk);
  };
  const adicionar = () => {
    if (!podeAdicionar()) return;
    const pm = numBR(form.precoMedio);
    const base = {
      id: idRef.current++, kind: form.kind, direcao: form.direcao, qty: parseInt(form.qty), precoMedio: pm,
      alvo: numBR(form.alvo), stop: numBR(form.stop), obs: form.obs, status: "ABERTA",
      abertoEm: new Date().toLocaleDateString("pt-BR"),
    };
    const nova = form.kind === "opcao"
      ? { ...base, ticker: form.underlying.toUpperCase(), symbol: form.symbol, side: form.side, strike: numBR(form.strike), expirationDate: form.expiration,
          nome: `${form.underlying.toUpperCase()} ${form.side.toUpperCase()} ${Number(form.strike).toFixed(2)} · ${fmtVenc(form.expiration)}` }
      : { ...base, ticker: form.ticker.toUpperCase(), nome: form.nome || form.ticker.toUpperCase() };
    const list = [...posicoes, nova];
    setPosicoes(list); salvar(list);
    setForm(CARTEIRA_FORM_VAZIO); setShowForm(false);
  };
  const remover = async (id) => {
    const p = posicoes.find(x => x.id === id);
    const rot = p ? (p.kind === "opcao" ? p.symbol : p.ticker) : "esta posição";
    if (!(await confirmDialog({ title: `Remover ${rot} da sua carteira?`, message: "A posição e o resultado dela saem da carteira. Não dá para desfazer.", confirmLabel: "Remover", tone: "danger" }))) return;
    const list = posicoes.filter(p => p.id !== id); setPosicoes(list); salvar(list);
  };
  const fechar = (id, precoSaida) => {
    const list = posicoes.map(p => {
      if (p.id !== id) return p;
      const pct = pnlPctDe(p, precoSaida);
      return { ...p, status: "FECHADA", precoSaida, dataSaida: new Date().toLocaleDateString("pt-BR"), resultado: pct != null ? +pct.toFixed(2) : null };
    });
    setPosicoes(list); salvar(list);
  };

  const abertas = posicoes.filter(p => p.status === "ABERTA");
  const priceDe = (p) => precoAtualDe(p, cotacoes[p.ticker]);
  const investido = abertas.reduce((s, p) => s + (Number(p.qty) || 0) * (p.precoMedio || 0), 0);
  const pnlAberto = abertas.reduce((s, p) => { const c = pnlCashDe(p, priceDe(p)); return s + (c || 0); }, 0);
  const marcaveis = abertas.filter(p => priceDe(p) != null).length;
  const fechadas = posicoes.filter(p => p.resultado != null);
  const realizado = fechadas.reduce((s, p) => s + p.resultado, 0);
  const temOpcaoAberta = abertas.some(p => p.kind === "opcao");

  const pg = pageInfo([...posicoes].sort((a, b) => (a.status === "ABERTA" ? 0 : 1) - (b.status === "ABERTA" ? 0 : 1)), page, 10);

  if (!loaded) return <Loading label="Carregando sua carteira..." />;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div style={{ fontSize: 13, color: T.dim }}>Sua carteira pessoal de ações e opções — separada das recomendações do analista.</div>
        <Button size="sm" onClick={() => { setForm(CARTEIRA_FORM_VAZIO); setShowForm(true); }}>+ Nova posição</Button>
      </div>

      {loadError && <Banner tone="gold">{loadError}</Banner>}

      <Disclaimer title="Preços com atraso · apenas acompanhamento">
        As cotações <b>não são em tempo real</b>: ações têm atraso de <b>~15 minutos</b> e as opções usam o <b>preço de fechamento do pregão (EOD)</b> — o P&L exibido é aproximado. Carteira montada por você, só para acompanhamento pessoal; conteúdo meramente informativo e educacional, <b>não é recomendação de compra ou venda</b>.
      </Disclaimer>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
        <Stat label="Posições abertas" value={abertas.length} tone="gold" />
        <Stat label="Investido" value={"R$ " + investido.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} tone="blue" />
        <Stat label="P&L aberto" value={(pnlAberto >= 0 ? "+" : "") + "R$ " + pnlAberto.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} tone={pnlAberto >= 0 ? "green" : "red"} />
        <Stat label="Resultado realizado" value={(realizado >= 0 ? "+" : "") + realizado.toFixed(2) + "%"} tone={realizado >= 0 ? "green" : "red"} />
        <Stat label="Total de posições" value={posicoes.length} tone="mut" />
      </div>

      <EquityCurve positions={posicoes} title="Resultado da minha carteira" noun="posição" emptyHint="A curva aparece quando você fechar a primeira posição." />

      {(marcaveis > 0 || temOpcaoAberta) && (
        <div style={{ fontSize: 12, color: T.mut, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <span style={{ width: 7, height: 7, borderRadius: "50%", background: T.green, display: "inline-block" }} /> ⏱ Ações com <b style={{ color: T.text }}>delay ~15 min</b>{cotAt ? " · atualizado " + fmtTime(cotAt) : ""} · opções por <b style={{ color: T.text }}>fechamento (EOD)</b> · posições com alvo/stop <b style={{ color: T.text }}>encerram sozinhas no nível</b>.
        </div>
      )}

      {posicoes.length === 0 ? (
        <EmptyState icon={<Icon name="positions" size={40} color={T.dim} />} title="Sua carteira está vazia" desc="Adicione ações e opções que você acompanha para ver o preço médio, a cotação e o resultado.">
          <Button onClick={() => setShowForm(true)}>+ Adicionar posição</Button>
        </EmptyState>
      ) : (
        <Card style={{ overflow: "hidden" }}>
          <div className="fh-scroll-x">
            <div style={{ minWidth: 880 }}>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 70px 96px 96px 110px 120px 180px", gap: 8, padding: "11px 16px", background: T.panel2, borderBottom: "1px solid " + T.line }}>
                {["ATIVO / SÉRIE", "QTD", "PREÇO MÉD.", "ATUAL", "P&L", "GREGAS / DIA", "FECHAR"].map(h => <div key={h} style={{ fontSize: 11, color: T.dim, letterSpacing: 0.5 }}>{h}</div>)}
              </div>
              {pg.slice.map(p => <CarteiraRow key={p.id} p={p} cot={cotacoes[p.ticker]} onFechar={fechar} onRemove={remover} />)}
            </div>
          </div>
          <Pager info={pg} setPage={setPage} label="posições" />
        </Card>
      )}

      {showForm && (
        <Modal title="Nova posição na minha carteira" onClose={() => setShowForm(false)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <Field label="O que você quer adicionar?">
              <div style={{ display: "flex", gap: 8 }}>
                {[["acao", "📈 Ação"], ["opcao", "🎯 Opção"]].map(([v, l]) => {
                  const on = form.kind === v;
                  return <button key={v} type="button" className="fh-btn" onClick={() => setForm({ ...CARTEIRA_FORM_VAZIO, kind: v })}
                    style={{ flex: 1, padding: "10px 12px", fontSize: 14, fontWeight: 600, borderRadius: 8, border: "1px solid " + (on ? T.gold + "88" : T.line), background: on ? T.goldSoft : "transparent", color: on ? T.gold : T.mut }}>{l}</button>;
                })}
              </div>
            </Field>

            {form.kind === "acao" ? (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 12 }}>
                <Field label="Ticker" hint={form.ticker ? (form.tickerOk ? "✓ Ativo válido" : "Selecione na lista") : "Digite 2+ letras"}>
                  <TickerSelect value={form.ticker} ok={form.tickerOk}
                    onText={(v) => setForm(p => ({ ...p, ticker: v, tickerOk: false }))}
                    onPick={(s) => setForm(p => ({ ...p, ticker: s.ticker, tickerOk: true, nome: p.nome || s.nome }))} />
                </Field>
                <Field label="Empresa (opcional)"><Input value={form.nome} onChange={e => setF("nome", e.target.value)} placeholder="Petrobras PN" /></Field>
              </div>
            ) : (
              <OpcaoPicker form={form} setForm={setForm} />
            )}

            <Field label="Direção" hint="Compra: você é titular/comprado. Venda: vendido/lançador.">
              <div style={{ display: "flex", gap: 8 }}>
                {[["COMPRA", "▲ Compra", T.green], ["VENDA", "▼ Venda", T.red]].map(([v, l, c]) => {
                  const on = form.direcao === v;
                  return <button key={v} type="button" className="fh-btn" onClick={() => setF("direcao", v)} style={{ flex: 1, padding: "9px 12px", fontSize: 13, fontWeight: 600, borderRadius: 8, border: "1px solid " + (on ? c + "88" : T.line), background: on ? c + "1a" : "transparent", color: on ? c : T.mut }}>{l}</button>;
                })}
              </div>
            </Field>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="Quantidade"><Input mono type="number" min="1" value={form.qty} onChange={e => setF("qty", e.target.value)} placeholder={form.kind === "opcao" ? "100" : "100"} /></Field>
              <Field label={form.kind === "opcao" ? "Prêmio médio (R$)" : "Preço médio (R$)"}><Input mono type="number" step="0.01" value={form.precoMedio} onChange={e => setF("precoMedio", e.target.value)} placeholder="0.00" /></Field>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <Field label="Alvo (opcional)" hint="Encerra sozinho ao alcançar"><Input mono type="number" step="0.01" value={form.alvo} onChange={e => setF("alvo", e.target.value)} placeholder="—" style={{ color: T.green }} /></Field>
              <Field label="Stop (opcional)" hint="Encerra sozinho ao proteger"><Input mono type="number" step="0.01" value={form.stop} onChange={e => setF("stop", e.target.value)} placeholder="—" style={{ color: T.red }} /></Field>
            </div>

            <Field label="Observações (opcional)"><Input value={form.obs} onChange={e => setF("obs", e.target.value)} placeholder="Tese, motivo da entrada..." /></Field>

            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <Button variant="ghost" onClick={() => setShowForm(false)}>Cancelar</Button>
              <Button onClick={adicionar} disabled={!podeAdicionar()}>Adicionar →</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

// Uma linha da carteira própria (ação ou opção).
function CarteiraRow({ p, cot, onFechar, onRemove }) {
  const [saida, setSaida] = useState("");
  const isOpcao = p.kind === "opcao";
  const venda = p.direcao === "VENDA";
  const aberta = p.status === "ABERTA";
  const price = aberta ? precoAtualDe(p, cot) : null;
  const pct = p.precoSaida != null ? pnlPctDe(p, p.precoSaida) : pnlPctDe(p, price);
  const cash = aberta ? pnlCashDe(p, price) : null;
  const pctColor = pct == null ? T.dim : pct >= 0 ? T.green : T.red;
  const alerta = alertaDe(p, price);
  const stale = isOpcao ? false : (cot && cot.stale);
  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 70px 96px 96px 110px 120px 180px", gap: 8, padding: "11px 16px", borderBottom: "1px solid " + T.line, alignItems: "center", fontFamily: T.mono }}>
      <div>
        <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
          <span style={{ fontSize: 14, fontWeight: 700, color: T.gold }}>{isOpcao ? p.symbol : p.ticker}</span>
          <span style={{ fontSize: 9, fontWeight: 700, padding: "1px 5px", borderRadius: 4, background: isOpcao ? T.blue + "22" : T.panel2, color: isOpcao ? T.blue : T.dim, border: "1px solid " + T.line }}>{isOpcao ? p.side.toUpperCase() : "AÇÃO"}</span>
          {alerta && <span title={alerta === "alvo" ? "Alvo atingido" : "Stop atingido"}>{alerta === "alvo" ? "🎯" : "🛑"}</span>}
        </div>
        <div style={{ fontSize: 10, color: venda ? T.red : T.green, fontWeight: 700 }}>{venda ? "▼ VENDA" : "▲ COMPRA"}{isOpcao ? " · venc " + fmtVenc(p.expirationDate) : ""}</div>
        <div style={{ fontSize: 10, color: T.dim }}>{p.abertoEm}</div>
      </div>
      <div style={{ fontSize: 13, color: T.text }}>{p.qty}</div>
      <div style={{ fontSize: 13, color: T.text }}>R$ {px(p.precoMedio)}</div>
      <div style={{ fontSize: 13, color: aberta ? (price != null ? T.text : T.dim) : T.gold, display: "flex", alignItems: "center", gap: 5 }}>
        {aberta && price != null && !isOpcao && <span title={stale ? "último valor" : "ao vivo"} style={{ width: 6, height: 6, borderRadius: "50%", background: stale ? T.dim : T.green, flexShrink: 0 }} />}
        {aberta ? (price != null ? "R$ " + price.toFixed(2) : (isOpcao ? "s/ pregão" : "—")) : "R$ " + px(p.precoSaida)}
      </div>
      <div>
        <div style={{ fontSize: 14, fontWeight: 700, color: pctColor }}>{pct == null ? "—" : (pct >= 0 ? "+" : "") + pct.toFixed(2) + "%"}</div>
        {cash != null && <div style={{ fontSize: 11, color: pctColor }}>{(cash >= 0 ? "+" : "") + "R$ " + cash.toFixed(2)}</div>}
      </div>
      <div style={{ fontSize: 11, color: T.dim }}>
        {isOpcao
          ? (p.greeks ? <span>Δ {p.greeks.delta != null ? p.greeks.delta.toFixed(2) : "—"}<br />IV {p.greeks.iv != null ? (p.greeks.iv * 100).toFixed(1) + "%" : "—"}</span> : (aberta ? "—" : ""))
          : (cot && cot.changePct != null ? <span style={{ color: cot.changePct >= 0 ? T.green : T.red }}>{(cot.changePct >= 0 ? "▲ +" : "▼ ") + cot.changePct.toFixed(2) + "%"}</span> : "—")}
      </div>
      <div>
        {aberta ? (
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <Input mono type="number" step="0.01" value={saida} onChange={e => setSaida(e.target.value)} placeholder="Saída R$" style={{ padding: "7px 9px", fontSize: 13 }} />
            <Button variant="danger" size="sm" onClick={() => { const v = parseFloat(saida); if (v) onFechar(p.id, v); }}>Fechar</Button>
            <button className="fh-btn" onClick={() => onRemove(p.id)} title="Remover" style={{ background: "transparent", border: "1px solid " + T.line, color: T.dim, borderRadius: 8, width: 30, height: 32, fontSize: 16 }}>×</button>
          </div>
        ) : (
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <Badge tone="mut" title={p.fechadoAuto ? ("Encerrada automaticamente no " + (p.motivoFechamento === "alvo" ? "alvo" : "stop") + (p.fechamentoAmbiguo ? " (alvo e stop no mesmo dia — assumido stop)" : "")) : undefined}>{p.fechadoAuto ? (p.motivoFechamento === "alvo" ? "🎯 " : "🛑 ") : "✓ "}{p.dataSaida}</Badge>
            <button className="fh-btn" onClick={() => onRemove(p.id)} title="Remover" style={{ background: "transparent", border: "1px solid " + T.line, color: T.dim, borderRadius: 8, width: 30, height: 32, fontSize: 16 }}>×</button>
          </div>
        )}
      </div>
    </div>
  );
}

function CarteiraScreen({ session, canWrite, canPortfolio }) {
  const uid = session?.user;
  const isStaff = session?.role === "superadmin" || session?.role === "moderator";
  const [acoes, setAcoes] = useState([]);
  const [posicoes, setPosicoes] = useState([]);
  const [incluirDiario, setIncluirDiario] = useState(() => getIncluirCarteira(session?.user));
  const [diarioMsg, setDiarioMsg] = useState("");
  const [aba, setAba] = useState("carteira");
  const [showForm, setShowForm] = useState(false);
  const [posPage, setPosPage] = useState(1);
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState(null);
  const [scanError, setScanError] = useState(null);
  const FORM_VAZIO = { ticker: "", tickerOk: false, nome: "", direcao: "COMPRA", entrada: "", alvo: "", stop: "", qty: "", obs: "", imagem: "", tipoEntrada: "gatilho", validade: "3" };
  const [form, setForm] = useState(FORM_VAZIO);
  const [formErro, setFormErro] = useState("");
  const [loadError, setLoadError] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [lightbox, setLightbox] = useState(null);
  const [imgBusy, setImgBusy] = useState(false);
  const recFileRef = useRef(null);
  const idRef = useRef(1);
  const [cotacoes, setCotacoes] = useState({});
  const [cotAt, setCotAt] = useState(0);

  const pickRecImage = async (file) => {
    if (!file) return;
    setImgBusy(true);
    try { const d = await resizeImage(file); setForm(p => ({ ...p, imagem: d })); }
    catch (e) { /* ignora arquivo inválido */ }
    finally { setImgBusy(false); if (recFileRef.current) recFileRef.current.value = ""; }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        // Recomendações são compartilhadas; posições são minhas (por usuário).
        const [c, p] = await Promise.all([api.get("/api/carteira"), api.get("/api/posicoes")]);
        if (!active) return;
        setAcoes(c.recomendacoes || []);
        setPosicoes(p.posicoes || []);
        const ids = [...(c.recomendacoes || []), ...(p.posicoes || [])].flatMap(x => [x.id || 0, x.posId || 0, x.recId || 0]);
        idRef.current = Math.max(0, ...ids) + 1;
        // Se o envio ao Diário estiver ativo, exporta encerradas (inclui as que o
        // servidor fechou por alvo/stop desde a última visita). Idempotente.
        if (getIncluirCarteira(uid)) syncCarteiraToDiario(p.posicoes || [], uid);
      } catch (e) { if (active) setLoadError(e.message); }
      finally { if (active) setLoaded(true); }
    })();
    return () => { active = false; };
  }, []);

  // Cotações ao vivo (delay ~15min) dos tickers em recomendações ativas + posições abertas.
  useEffect(() => {
    let active = true;
    const tickers = [...new Set([
      ...acoes.filter(a => a.status !== "ENCERRADA").map(a => a.ticker),
      ...posicoes.filter(p => p.status === "ABERTA").map(p => p.ticker),
    ].filter(Boolean))];
    if (!tickers.length) { setCotacoes({}); return; }
    const load = async () => {
      try { const j = await api.get("/api/cotacoes?tickers=" + encodeURIComponent(tickers.join(","))); if (active && j && j.quotes) { setCotacoes(j.quotes); setCotAt(j.generatedAt || Date.now()); } }
      catch (e) { /* mantém o último valor */ }
    };
    load();
    const t = setInterval(load, 600000); // 10 min (cadência da fonte; delay ~15 min)
    return () => { active = false; clearInterval(t); };
  }, [acoes, posicoes]);

  const saveRecs = async (recs) => {
    try { await api.post("/api/carteira", { recomendacoes: recs, posicoes: [] }); }
    catch (e) { setLoadError("Falha ao salvar recomendações: " + e.message); }
  };
  const savePos = async (poss) => {
    try { await api.post("/api/posicoes", { posicoes: poss }); }
    catch (e) { setLoadError("Falha ao salvar posições: " + e.message); }
  };

  const setF = (k, v) => setForm(p => ({ ...p, [k]: v }));
  // Ao digitar a entrada, pré-preenche alvo/stop na sugestão de 5% — mas só se o
  // campo estiver vazio ou ainda no valor sugerido (nunca sobrescreve um valor
  // que o analista digitou). Mesma regra ao trocar a direção (compra <-> venda).
  const onEntradaChange = (v) => setForm(p => {
    const next = { ...p, entrada: v };
    const prevA = fmt2(sugAlvo(p.entrada, p.direcao)), prevS = fmt2(sugStop(p.entrada, p.direcao));
    if (p.alvo === "" || p.alvo === prevA) next.alvo = fmt2(sugAlvo(v, p.direcao));
    if (p.stop === "" || p.stop === prevS) next.stop = fmt2(sugStop(v, p.direcao));
    return next;
  });
  const onDirecaoChange = (dir) => setForm(p => {
    const next = { ...p, direcao: dir };
    const prevA = fmt2(sugAlvo(p.entrada, p.direcao)), prevS = fmt2(sugStop(p.entrada, p.direcao));
    if (p.alvo === "" || p.alvo === prevA) next.alvo = fmt2(sugAlvo(p.entrada, dir));
    if (p.stop === "" || p.stop === prevS) next.stop = fmt2(sugStop(p.entrada, dir));
    return next;
  });
  const calcRR = (e, a, s) => {
    const ev = parseFloat(e), av = parseFloat(a), sv = parseFloat(s);
    if (!ev || !av || !sv || isNaN(ev) || isNaN(av) || isNaN(sv)) return null;
    return Math.abs((av - ev) / (ev - sv));
  };
  // Já existe uma recomendação EM ANDAMENTO (aguardando gatilho ou posicionada)
  // para este ticker? Bloqueia duplicar a call no mesmo ativo — encerradas e
  // não acionadas (EXPIRADA) não contam, pois já saíram do radar.
  const tickerEmAndamento = (tk) => {
    const t = String(tk || "").toUpperCase();
    return acoes.some(a => a.ticker === t && a.status !== "ENCERRADA" && a.status !== "EXPIRADA");
  };
  const addAcao = async () => {
    const e = parseFloat(form.entrada), a = parseFloat(form.alvo), s = parseFloat(form.stop);
    if (!form.ticker || !form.tickerOk || !e || !a || !s) return; // ticker precisa vir da lista da brapi
    if (tickerEmAndamento(form.ticker)) { setFormErro("Já existe uma recomendação em andamento para " + form.ticker.toUpperCase() + ". Encerre-a antes de criar outra."); return; }
    const id = idRef.current++;
    const agora = Date.now();
    const nova = {
      id, ticker: form.ticker.toUpperCase(), nome: form.nome, direcao: form.direcao, entrada: e, alvo: a, stop: s,
      qty: parseInt(form.qty) || 1, obs: form.obs, addedAt: new Date().toLocaleDateString("pt-BR"), ai: false, hasImage: !!form.imagem,
      pubTs: agora, validadeDias: Math.min(Math.max(parseInt(form.validade) || 3, 1), 30),
      gatilho: form.tipoEntrada === "mercado"
        ? { status: "POSICIONADA", triggeredAt: agora, mercado: true } // já posicionada (entrada a mercado)
        : { status: "AGUARDANDO", lastPrice: null },                   // inicia só quando o preço tocar a entrada
    };
    if (form.imagem) { try { await api.post("/api/carteira?img=" + id, { data: form.imagem }); } catch (err) { nova.hasImage = false; setLoadError("Falha ao salvar a imagem: " + err.message); } }
    const next = [...acoes, nova];
    setAcoes(next); saveRecs(next);
    setForm(FORM_VAZIO); setFormErro("");
    setShowForm(false);
  };
  const doRemoveAcao = (id) => {
    const alvo = acoes.find(x => x.id === id);
    const next = acoes.filter(x => x.id !== id);
    setAcoes(next); saveRecs(next);
    if (alvo && alvo.hasImage) { api.post("/api/carteira?img=" + id, { data: null }).catch(() => {}); }
  };
  const removeAcao = async (id) => {
    const a = acoes.find(x => x.id === id);
    const rot = a ? a.ticker : "esta recomendação";
    if (!(await confirmDialog({ title: `Excluir a recomendação de ${rot}?`, message: "Ela sai da carteira para todos os clientes. Não afeta posições que alunos já tenham aceitado. Não dá para desfazer.", tone: "danger" }))) return;
    doRemoveAcao(id);
  };
  const addFromScan = (op) => {
    // Não publica recomendação com preços inválidos (evita persistir entrada/
    // alvo/stop nulos, que quebravam a renderização da carteira).
    if (![op.entrada, op.alvo, op.stop].every(v => typeof v === "number" && isFinite(v))) {
      setScanError("Esta oportunidade veio sem preços válidos (entrada/alvo/stop). Edite-a manualmente ou busque novamente.");
      return;
    }
    if (tickerEmAndamento(op.ticker)) {
      setScanError("Já existe uma recomendação em andamento para " + String(op.ticker).toUpperCase() + ". Encerre-a antes de publicar outra.");
      return;
    }
    const nova = {
      id: idRef.current++, ticker: op.ticker, nome: op.nome, direcao: tradeDir(op), entrada: op.entrada, alvo: op.alvo, stop: op.stop,
      qty: 1, obs: op.setup + " | " + op.racional, addedAt: new Date().toLocaleDateString("pt-BR"), ai: true,
      pubTs: Date.now(), validadeDias: 3, gatilho: { status: "AGUARDANDO", lastPrice: null },
    };
    const nextAcoes = [...acoes, nova];
    setAcoes(nextAcoes); saveRecs(nextAcoes);
  };
  // Cliente "aceita" uma recomendação -> abre uma posição na carteira dele.
  // A posição herda o estado do gatilho da call (o acionamento é da CALL, não
  // do momento do aceite): call já posicionada -> posição nasce posicionada.
  const aceitar = (a) => {
    const nova = {
      posId: idRef.current++, recId: a.id, ticker: a.ticker, nome: a.nome, direcao: tradeDir(a), entrada: a.entrada, alvo: a.alvo, stop: a.stop,
      qty: a.qty || 1, ai: !!a.ai, status: "ABERTA", dataEntrada: new Date().toLocaleDateString("pt-BR"), resultado: null, precoSaida: null,
      pubTs: a.pubTs, validadeDias: a.validadeDias,
      gatilho: a.gatilho ? JSON.parse(JSON.stringify(a.gatilho)) : undefined,
    };
    const nextPos = [...posicoes, nova];
    setPosicoes(nextPos); savePos(nextPos);
    setAba("posicoes");
  };
  const removerPosicao = async (posId) => {
    const p = posicoes.find(x => x.posId === posId);
    const rot = p ? p.ticker : "esta operação";
    if (!(await confirmDialog({ title: `Descartar ${rot}?`, message: "A operação sai da sua carteira e não será mais acompanhada. Não dá para desfazer.", confirmLabel: "Descartar", tone: "danger" }))) return;
    const nextPos = posicoes.filter(p => p.posId !== posId);
    setPosicoes(nextPos); savePos(nextPos);
  };
  // Exclusão pelo staff (super admin/moderador): apaga a posição em QUALQUER
  // status — inclusive encerrada/expirada — e remove a linha espelhada no Diário
  // (ext "carteira:<posId>"), para que a operação não contabilize em lugar nenhum.
  // Ex.: o Victor aceitou uma call sem querer e a operação já tinha fechado.
  const excluirPosicao = async (posId) => {
    const alvo = posicoes.find(p => p.posId === posId);
    const rot = alvo ? (alvo.ticker || "esta posição") : "esta posição";
    if (!(await confirmDialog({ title: `Excluir ${rot} da carteira?`, message: "A operação será removida por completo e não contará como realizada (nem no desempenho, nem no Diário/Dashboard). Não dá para desfazer.", tone: "danger" }))) return;
    const nextPos = posicoes.filter(p => p.posId !== posId);
    setPosicoes(nextPos); savePos(nextPos);
    // Limpa a linha espelhada no Diário (conta real), se houver.
    try {
      const cur = await api.get("/api/trades?account=real");
      const trades = Array.isArray(cur.trades) ? cur.trades : [];
      const ext = cartExtOf(posId);
      if (trades.some(t => t && t.ext === ext)) {
        await api.post("/api/trades?account=real", { trades: trades.filter(t => !(t && t.ext === ext)), valorR: cur.valorR || null });
      }
    } catch (_) { /* best-effort */ }
  };
  // Exclusão de recomendação pelo staff, em qualquer status (inclusive já
  // encerrada): remove do histórico/desempenho. Não mexe nas posições que alunos
  // eventualmente aceitaram (cada um gere a sua). removeAcao cuida da imagem.
  const excluirRec = async (id) => {
    const a = acoes.find(x => x.id === id);
    const rot = a ? a.ticker : "esta recomendação";
    if (!(await confirmDialog({ title: `Excluir ${rot} do histórico de recomendações?`, message: "Sai do desempenho/track record e não conta como call realizada. Não afeta posições que alunos já tenham aceitado. Não dá para desfazer.", tone: "danger" }))) return;
    doRemoveAcao(id);
  };
  // Admin encerra a call -> resultado oficial (entra no track record compartilhado).
  const encerrarRec = (id, precoSaida) => {
    const next = acoes.map(a => {
      if (a.id !== id) return a;
      const pct = closePct(a, precoSaida);
      return { ...a, status: "ENCERRADA", precoSaida, dataSaida: new Date().toLocaleDateString("pt-BR"), resultado: parseFloat(pct.toFixed(2)) };
    });
    setAcoes(next); saveRecs(next);
  };
  const fecharPosicao = (posId, precoSaida) => {
    const nextPos = posicoes.map(p => {
      if (p.posId !== posId) return p;
      const pct = closePct(p, precoSaida); // direção-aware (short inverte o sinal)
      return { ...p, status: "FECHADA", precoSaida, dataSaida: new Date().toLocaleDateString("pt-BR"), resultado: parseFloat(pct.toFixed(2)) };
    });
    setPosicoes(nextPos); savePos(nextPos);
    // Envia a operação recém-encerrada ao Diário (se o toggle estiver ativo).
    if (getIncluirCarteira(uid)) runSyncDiario(nextPos);
  };
  // Liga/desliga o envio ao Diário. Ao ligar, exporta de imediato as encerradas.
  const runSyncDiario = async (poss) => {
    try { const n = await syncCarteiraToDiario(poss || posicoes, uid); if (n > 0) setDiarioMsg("✓ " + n + (n > 1 ? " operações enviadas" : " operação enviada") + " ao Diário de Trades."); }
    catch (_) {}
  };
  const toggleDiario = (v) => {
    setIncluirDiario(v); setIncluirCarteiraPref(uid, v); setDiarioMsg("");
    if (v) runSyncDiario(posicoes);
  };
  // Completa/valida as oportunidades da IA com a cotação REAL da brapi. A IA às
  // vezes traz ideias sem níveis numéricos (ex.: uma recomendação de casa de
  // análise) — aqui usamos o preço de mercado como entrada e a sugestão de 5%
  // para alvo/stop, além de sinalizar quando o preço da IA destoa do mercado.
  const enrichOpsComBrapi = async (ops) => {
    const tickers = [...new Set(ops.map(o => o.ticker).filter(Boolean))];
    let quotes = {};
    if (tickers.length) {
      try { const j = await api.get("/api/cotacoes?tickers=" + encodeURIComponent(tickers.join(","))); quotes = (j && j.quotes) || {}; } catch (_) {}
    }
    return ops.map(o => {
      const q = quotes[o.ticker];
      const preco = q && q.price != null ? q.price : null;
      const dir = o.direcao === "VENDA" ? "VENDA" : "COMPRA";
      let entrada = o.entrada, alvo = o.alvo, stop = o.stop;
      const flags = { entradaAuto: false, alvoAuto: false, stopAuto: false, semCotacao: preco == null, divergente: false, statusPreco: q && q.stale ? "stale" : (preco != null ? "vivo" : "indisp") };
      if (entrada == null && preco != null) { entrada = +preco.toFixed(2); flags.entradaAuto = true; } // entrada a mercado
      if (entrada != null && preco != null && Math.abs(entrada - preco) / preco > 0.15) flags.divergente = true; // preço da IA velho/errado
      if (alvo == null && entrada != null) { const s = sugAlvo(entrada, dir); if (s != null) { alvo = +s.toFixed(2); flags.alvoAuto = true; } }
      if (stop == null && entrada != null) { const s = sugStop(entrada, dir); if (s != null) { stop = +s.toFixed(2); flags.stopAuto = true; } }
      return { ...o, direcao: dir, entrada, alvo, stop, _preco: preco, _flags: flags };
    });
  };
  const scan = async () => {
    setScanning(true); setScanError(null); setScanResult(null);
    try {
      const today = new Date().toLocaleDateString("pt-BR");
      const prompt = "Voce e analista tecnico B3 swing trade. Hoje: " + today + ". Use web_search: melhores oportunidades tecnicas de swing trade na B3 hoje, tanto de COMPRA quanto de VENDA (short). RESPONDA EM PORTUGUES. Inclua oportunidades nos DOIS sentidos quando houver. Em cada item, 'direcao' = 'COMPRA' ou 'VENDA'. SEMPRE informe 'entrada', 'alvo' e 'stop' como NÚMEROS com base em níveis técnicos reais (suporte/resistência); se não houver níveis claros, use o preço atual como entrada. Para COMPRA: alvo ACIMA da entrada e stop ABAIXO. Para VENDA: alvo ABAIXO da entrada e stop ACIMA. Use tickers reais da B3 (ex.: PETR4, VALE3). Retorne APENAS JSON valido sem texto extra: {\"data\":\"" + today + "\",\"contexto\":\"resumo do mercado\",\"oportunidades\":[{\"ticker\":\"PETR4\",\"nome\":\"Petrobras PN\",\"direcao\":\"COMPRA\",\"entrada\":38.50,\"alvo\":40.50,\"stop\":37.20,\"setup\":\"Rompimento\",\"racional\":\"Análise\",\"prazo\":\"2-3 dias\"},{\"ticker\":\"VALE3\",\"nome\":\"Vale ON\",\"direcao\":\"VENDA\",\"entrada\":60.00,\"alvo\":57.00,\"stop\":61.50,\"setup\":\"Perda de suporte\",\"racional\":\"Análise\",\"prazo\":\"2-4 dias\"}]}";
      const parsed = await aiSearchJSON(prompt, ['"oportunidades"', '"oportunidade"', '"opportunities"']);
      const raw = parsed.oportunidades || parsed.oportunidade || parsed.opportunities || [];
      if (!raw.length) throw new Error("Nenhuma oportunidade encontrada. Tente novamente.");
      // A IA às vezes devolve os preços como string ("38,50"/"38.50") ou sem
      // níveis; normaliza para número e deduz a direção quando ausente.
      const norm = raw.map(o => {
        const entrada = numBR(o.entrada), alvo = numBR(o.alvo), stop = numBR(o.stop);
        const dir = o.direcao === "VENDA" ? "VENDA" : o.direcao === "COMPRA" ? "COMPRA" : (alvo != null && entrada != null && alvo < entrada ? "VENDA" : "COMPRA");
        return { ...o, ticker: String(o.ticker || "").toUpperCase().trim(), direcao: dir, entrada, alvo, stop };
      });
      const ops = await enrichOpsComBrapi(norm);
      setScanResult({ data: parsed.data || today, contexto: parsed.contexto || "", oportunidades: ops });
    } catch (e) { setScanError(e.message); }
    setScanning(false);
  };
  const rrColor = (r) => r >= 3 ? T.green : r >= 2 ? "#86efac" : r >= 1 ? T.gold : T.red;
  const abertas = posicoes.filter(p => p.status === "ABERTA").length;
  const aguardandoPos = posicoes.filter(p => p.status === "ABERTA" && isAguardando(p)).length;
  const fechadas = posicoes.filter(p => p.resultado != null);
  const acumulado = fechadas.reduce((s, p) => s + p.resultado, 0);
  const resultadoTotal = fechadas.length ? (acumulado / fechadas.length) : 0;
  // Abertas primeiro, depois as fechadas pelas mais recentes — e paginado.
  const posOrdenadas = [...posicoes].sort((a, b) => (a.status === "ABERTA" ? 0 : 1) - (b.status === "ABERTA" ? 0 : 1));
  const posPg = pageInfo(posOrdenadas, posPage, 8);
  const recsAtivas = acoes.filter(a => a.status !== "ENCERRADA" && a.status !== "EXPIRADA");
  const recsEncerradas = acoes.filter(a => a.status === "ENCERRADA");
  const recsExpiradas = acoes.filter(a => a.status === "EXPIRADA");

  const tabLabel = (icon, text) => <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><Icon name={icon} size={15} /> {text}</span>;
  // Recomendações são visíveis a quem tem leitura (cap "carteira"); os controles
  // de criar/buscar/excluir abaixo é que exigem "carteira_write".
  const tabs = [
    { key: "carteira", label: tabLabel("list", "Recomendações") },
    { key: "posicoes", label: tabLabel("positions", "Minhas posições (" + abertas + ")") },
    { key: "track", label: tabLabel("carteira", "Desempenho") },
    ...(canPortfolio ? [{ key: "propria", label: tabLabel("carteira", "Minha carteira") }] : []),
  ];

  return (
    <div className="fh-page" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", gap: 12, flexWrap: "wrap" }}>
        <Tabs items={tabs} value={aba} onChange={setAba} />
        {canWrite && aba !== "propria" && (
          <div style={{ display: "flex", gap: 10 }}>
            <Button variant="success" size="sm" onClick={scan} disabled={scanning}>{scanning ? "⟳ Buscando..." : <><Icon name="search" size={14} /> Buscar com IA</>}</Button>
            <Button size="sm" onClick={() => { setFormErro(""); setShowForm(true); }}>+ Nova recomendação</Button>
          </div>
        )}
      </div>

      {aba === "propria" && canPortfolio && <MinhaCarteira />}

      {loadError && aba !== "propria" && <Banner tone="gold">Persistência indisponível ({loadError}). Configure o banco (UPSTASH_REDIS_REST_URL/TOKEN) para salvar a carteira.</Banner>}

      {!loaded && aba !== "propria" && <Loading label="Carregando carteira..." />}

      {loaded && aba === "carteira" && (
        <>
          {scanError && <Banner tone="red">{scanError}</Banner>}
          {scanResult && (
            <Card style={{ overflow: "hidden", borderColor: T.green + "55" }}>
              <div style={{ padding: "14px 18px", display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid " + T.line, background: "#0c1f0c" }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: T.green, display: "flex", alignItems: "center", gap: 7 }}><Icon name="search" size={15} /> Oportunidades — {scanResult.data}</div>
                  {scanResult.contexto && <div style={{ fontSize: 13, color: T.mut, marginTop: 4 }}>{scanResult.contexto}</div>}
                </div>
                <Button variant="ghost" size="sm" onClick={() => setScanResult(null)}>×</Button>
              </div>
              <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
                {(scanResult.oportunidades || []).map((op, i) => {
                  const venda = tradeDir(op) === "VENDA";
                  const rr = op.entrada && op.stop ? Math.abs((op.alvo - op.entrada) / (op.entrada - op.stop)) : 0;
                  const pot = op.entrada ? tradePot(op).toFixed(1) : "0";
                  const fl = op._flags || {};
                  const completo = [op.entrada, op.alvo, op.stop].every(v => typeof v === "number" && isFinite(v));
                  const emAndamento = tickerEmAndamento(op.ticker);
                  const tiles = [
                    ["ENTRADA", op.entrada, T.text, fl.entradaAuto ? "a mercado" : null],
                    ["ALVO +" + pot + "%", op.alvo, T.green, fl.alvoAuto ? DEF_ALVO_STOP_PCT + "%" : null],
                    ["STOP", op.stop, T.red, fl.stopAuto ? DEF_ALVO_STOP_PCT + "%" : null],
                  ];
                  return (
                    <div key={i} style={{ background: T.inset, border: "1px solid " + (fl.divergente ? T.gold + "66" : T.line), borderRadius: 10, padding: "14px 16px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 10, flexWrap: "wrap", gap: 8 }}>
                        <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                          <span style={{ fontSize: 18, fontWeight: 800, color: T.gold, fontFamily: T.mono }}>{op.ticker}</span>
                          <span style={{ fontSize: 13, color: T.mut }}>{op.nome}</span>
                          <Badge tone={venda ? "red" : "green"}>{venda ? "▼ VENDA" : "▲ COMPRA"}</Badge>
                          {op.prazo && <Badge tone="mut">{op.prazo}</Badge>}
                        </div>
                        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
                          <span style={{ fontSize: 16, fontWeight: 700, color: T.green, fontFamily: T.mono }}>+{pot}%</span>
                          <span style={{ fontSize: 14, color: rrColor(rr), fontFamily: T.mono }}>R:R 1:{rr.toFixed(1)}</span>
                        </div>
                      </div>
                      {/* Cotação real da brapi (referência para o analista) */}
                      <div style={{ fontSize: 12, marginBottom: 10, display: "flex", alignItems: "center", gap: 6, color: fl.semCotacao ? T.red : T.mut }}>
                        <span style={{ width: 7, height: 7, borderRadius: "50%", background: fl.semCotacao ? T.red : fl.statusPreco === "stale" ? T.dim : T.green, display: "inline-block" }} />
                        {fl.semCotacao
                          ? <span>Sem cotação na brapi para <b>{op.ticker}</b> — confira o ticker (pode não existir ou estar sem pregão).</span>
                          : <span>Cotação brapi: <b style={{ color: T.text, fontFamily: T.mono }}>R$ {op._preco.toFixed(2)}</b>{fl.statusPreco === "stale" ? " (último valor)" : " (delay ~15 min)"}</span>}
                      </div>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10, marginBottom: 12 }}>
                        {tiles.map(([l, v, c, tag]) => (
                          <div key={l} style={{ background: T.panel2, borderRadius: 8, padding: "10px 14px", borderLeft: "3px solid " + c }}>
                            <div style={{ fontSize: 11, color: T.dim, marginBottom: 5, display: "flex", justifyContent: "space-between", gap: 6 }}>
                              <span>{l}</span>
                              {tag && <span title="Preenchido automaticamente" style={{ color: T.gold, fontWeight: 700 }}>auto · {tag}</span>}
                            </div>
                            <div style={{ fontSize: 17, fontWeight: 700, color: c, fontFamily: T.mono }}>R$ {typeof v === "number" && isFinite(v) ? v.toFixed(2) : "—"}</div>
                          </div>
                        ))}
                      </div>
                      {fl.divergente && <div style={{ fontSize: 12.5, color: T.gold, marginBottom: 10, lineHeight: 1.5 }}>⚠️ A entrada sugerida pela IA (R$ {op.entrada.toFixed(2)}) está &gt;15% do preço de mercado (R$ {op._preco.toFixed(2)}) — pode ser um dado desatualizado. Revise antes de publicar.</div>}
                      {(op.setup || op.racional) && <div style={{ fontSize: 13, color: T.mut, marginBottom: 12, lineHeight: 1.6 }}><span style={{ color: T.gold }}>📊 {op.setup}</span> — {op.racional}</div>}
                      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                        <Button variant="success" size="sm" onClick={() => addFromScan(op)} disabled={!completo || emAndamento}>✓ Publicar recomendação</Button>
                        <span style={{ fontSize: 12, color: (completo && !emAndamento) ? T.dim : T.red }}>{emAndamento ? "⛔ Já existe recomendação em andamento para " + op.ticker + " — encerre-a antes." : completo ? "Analise como CNPI antes de recomendar" : "Faltam níveis (entrada/alvo/stop) e não há cotação para completar — edite manualmente."}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>
          )}
          {recsAtivas.length === 0 && !scanResult && (
            <EmptyState icon={<Icon name="carteira" size={40} color={T.dim} />} title="Nenhuma recomendação ativa" desc={canWrite ? "Crie uma recomendação manualmente ou busque oportunidades com IA." : "O administrador ainda não publicou recomendações."}>
              {canWrite && <>
                <Button variant="success" onClick={scan}><Icon name="search" size={14} /> Buscar com IA</Button>
                <Button onClick={() => { setFormErro(""); setShowForm(true); }}>+ Adicionar manualmente</Button>
              </>}
            </EmptyState>
          )}
          {recsAtivas.length > 0 && (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(340px, 1fr))", gap: 14 }}>
              {recsAtivas.map(a => {
                const venda = tradeDir(a) === "VENDA";
                const rr = Math.abs((a.alvo - a.entrada) / (a.entrada - a.stop));
                const pot = tradePot(a).toFixed(1);
                const sp = tradeRisco(a).toFixed(1);
                // Qualquer posição (aberta OU encerrada) dessa recomendação conta:
                // evita reaceitar e duplicar a operação no histórico depois de fechar.
                const minhaPos = posicoes.find(p => p.recId === a.id);
                return (
                  <Card key={a.id} className="fh-card-hover" style={{ overflow: "hidden" }}>
                    <div style={{ padding: "13px 16px", display: "flex", justifyContent: "space-between", alignItems: "center", background: T.panel2, borderBottom: "1px solid " + T.line }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                        <span style={{ fontSize: 19, fontWeight: 800, color: T.gold, fontFamily: T.mono }}>{a.ticker}</span>
                        {a.nome && <span style={{ fontSize: 13, color: T.mut }}>{a.nome}</span>}
                        {a.ai && <Badge tone="green">IA</Badge>}
                      </div>
                      <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                        <Badge tone={venda ? "red" : "green"}>{venda ? "▼ VENDA" : "▲ COMPRA"}</Badge>
                        {canWrite && <Button variant="ghost" size="sm" onClick={() => removeAcao(a.id)} style={{ padding: "4px 9px" }}>✕</Button>}
                      </div>
                    </div>
                    <div style={{ padding: "14px 16px", display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 10 }}>
                      {[["ENTRADA", "R$ " + px(a.entrada), T.text], ["ALVO +" + pot + "%", "R$ " + px(a.alvo), T.green], ["STOP " + sp + "%", "R$ " + px(a.stop), T.red]].map(([l, v, c]) => (
                        <div key={l} style={{ background: T.inset, borderRadius: 8, padding: "10px 12px", borderLeft: "3px solid " + c }}>
                          <div style={{ fontSize: 11, color: T.dim, marginBottom: 5 }}>{l}</div>
                          <div style={{ fontSize: 16, fontWeight: 700, color: c, fontFamily: T.mono }}>{v}</div>
                        </div>
                      ))}
                    </div>
                    <div style={{ padding: "0 16px 14px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                      <div>
                        <div style={{ fontSize: 12, color: T.dim }}>Risco : Retorno</div>
                        <div style={{ fontSize: 26, fontWeight: 800, color: rrColor(rr), fontFamily: T.mono }}>1:{rr.toFixed(2)}</div>
                      </div>
                      <div style={{ fontSize: 12, color: T.dim, fontFamily: T.mono }}>{a.addedAt}</div>
                    </div>
                    <LivePanel item={a} cot={cotacoes[a.ticker]} />
                    <div style={{ padding: "0 16px 14px" }}>
                      {minhaPos
                        ? <Button variant="ghost" size="sm" disabled style={{ width: "100%" }}>{minhaPos.status === "ABERTA" ? "✓ Você está acompanhando" : "✓ Você acompanhou (encerrada)"}</Button>
                        : <Button variant="success" size="sm" onClick={() => aceitar(a)} style={{ width: "100%" }}>{isAguardando(a) ? "+ Acompanhar (entra no gatilho)" : "+ Aceitar e acompanhar"}</Button>}
                    </div>
                    {canWrite && <EncerrarRec onConfirm={(price) => encerrarRec(a.id, price)} />}
                    {a.hasImage && <RecImage id={a.id} onOpen={setLightbox} />}
                    {a.obs && <div style={{ padding: "11px 16px", borderTop: "1px solid " + T.line, fontSize: 13, color: T.mut, lineHeight: 1.6 }}>💬 {a.obs}</div>}
                  </Card>
                );
              })}
            </div>
          )}
        </>
      )}

      {loaded && aba === "posicoes" && (
        <>
          <Disclaimer title="Acompanhamento · preços com atraso">
            Ao aceitar uma recomendação você passa a <b>acompanhar</b> a operação: as cotações têm <b>atraso de ~15 minutos</b> e o alvo/stop são conferidos pelo servidor a cada ~10 min — o P&amp;L é aproximado. Aceitar <b>não é executar</b> a ordem na sua corretora nem é recomendação de compra ou venda; conteúdo educacional.
          </Disclaimer>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 12 }}>
            <Stat label="Abertas" value={abertas - aguardandoPos} tone="gold" />
            <Stat label="Aguardando" value={aguardandoPos} tone="mut" />
            <Stat label="Fechadas" value={posicoes.filter(p => p.status === "FECHADA").length} tone="mut" />
            <Stat label="Rent. média" value={(resultadoTotal >= 0 ? "+" : "") + resultadoTotal.toFixed(2) + "%"} tone={resultadoTotal >= 0 ? "green" : "red"} />
            <Stat label="Acumulado" value={(acumulado >= 0 ? "+" : "") + acumulado.toFixed(2) + "%"} tone={acumulado >= 0 ? "green" : "red"} />
            <Stat label="Total ops" value={posicoes.length} tone="blue" />
          </div>

          {/* Enviar operações encerradas ao Diário de Trades (linhas editáveis) */}
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", background: T.inset, border: "1px solid " + (incluirDiario ? T.lineGold : T.line), borderRadius: 10, padding: "12px 15px" }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13.5, fontWeight: 700, color: T.text }}>Enviar operações encerradas ao Diário de Trades</div>
              <div style={{ fontSize: 12, color: T.mut, marginTop: 3, lineHeight: 1.5 }}>Cada posição fechada (manual ou por alvo/stop) vira uma <b>linha editável</b> no seu Diário, sem duplicar. Também passa a contar no Dashboard (conta real). {diarioMsg && <b style={{ color: T.gold }}>{diarioMsg}</b>}</div>
            </div>
            <button className="fh-btn" onClick={() => toggleDiario(!incluirDiario)}
              style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 14px", borderRadius: 8, fontSize: 13, fontWeight: 600, border: "1px solid " + (incluirDiario ? T.lineGold : T.line), background: incluirDiario ? T.goldSoft : "transparent", color: incluirDiario ? T.gold : T.mut, flexShrink: 0 }}>
              <span style={{ width: 30, height: 16, borderRadius: 10, background: incluirDiario ? T.gold : T.line, position: "relative", transition: "all .15s" }}>
                <span style={{ position: "absolute", top: 2, left: incluirDiario ? 16 : 2, width: 12, height: 12, borderRadius: "50%", background: "#0a0a0b", transition: "all .15s" }} />
              </span>
              {incluirDiario ? "Ativado" : "Desativado"}
            </button>
          </div>

          <EquityCurve positions={posicoes} />
          {abertas > 0 && Object.keys(cotacoes).length > 0 && (
            <div style={{ fontSize: 11, color: T.dim, display: "flex", alignItems: "center", gap: 6 }}>
              <span style={{ width: 7, height: 7, borderRadius: "50%", background: T.green, display: "inline-block" }} /> Preços via brapi · atualiza a cada 10 min (delay ~15 min){cotAt ? " · atualizado " + fmtTime(cotAt) : ""} — colunas SAÍDA/RENT.% marcam a mercado as posições abertas.
            </div>
          )}
          {posicoes.length === 0 ? (
            <EmptyState icon={<Icon name="positions" size={40} color={T.dim} />} title="Nenhuma posição registrada" desc="Na aba Recomendações, clique em “Aceitar e acompanhar” para começar a registrar suas operações." />
          ) : (
            <Card style={{ overflow: "hidden" }}>
              <div className="fh-scroll-x">
                <div style={{ minWidth: 800 }}>
                  <div style={{ display: "grid", gridTemplateColumns: "84px 1fr 90px 90px 90px 90px 80px 190px", gap: 8, padding: "11px 16px", background: T.panel2, borderBottom: "1px solid " + T.line }}>
                    {["TICKER", "EMPRESA", "ENTRADA", "ALVO", "STOP", "SAÍDA", "RENT.%", "FECHAR"].map(h => <div key={h} style={{ fontSize: 11, color: T.dim, letterSpacing: 0.5 }}>{h}</div>)}
                  </div>
                  {posPg.slice.map(p => <PosicaoRow key={p.posId} p={p} cot={cotacoes[p.ticker]} onFechar={fecharPosicao} onRemove={removerPosicao} onExcluir={excluirPosicao} canManage={isStaff} />)}
                </div>
              </div>
              <Pager info={posPg} setPage={setPosPage} label="posições" />
            </Card>
          )}
        </>
      )}

      {loaded && aba === "track" && (() => {
        const acertos = recsEncerradas.filter(a => a.resultado > 0).length;
        const acc = recsEncerradas.length ? (acertos / recsEncerradas.length) * 100 : 0;
        const acum = recsEncerradas.reduce((s, a) => s + (a.resultado || 0), 0);
        return (
          <>
            <div style={{ fontSize: 13, color: T.dim }}>Histórico oficial das recomendações encerradas — desempenho das nossas chamadas.</div>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
              <Stat label="Calls encerradas" value={recsEncerradas.length} tone="blue" />
              <Stat label="Ativas" value={recsAtivas.length} tone="gold" />
              <Stat label="Não acionadas" value={recsExpiradas.length} tone="mut" />
              <Stat label="Assertividade" value={recsEncerradas.length ? acc.toFixed(0) + "%" : "—"} tone={acc >= 50 ? "green" : "red"} />
              <Stat label="Acumulado" value={(acum >= 0 ? "+" : "") + acum.toFixed(2) + "%"} tone={acum >= 0 ? "green" : "red"} />
            </div>

            <EquityCurve positions={recsEncerradas} title="Desempenho das recomendações" noun="call" emptyHint="A curva aparece quando você encerrar a primeira recomendação." />

            {recsEncerradas.length > 0 && (
              <Card style={{ overflow: "hidden" }}>
                <div className="fh-scroll-x">
                  <div style={{ minWidth: 640 }}>
                    <div style={{ display: "grid", gridTemplateColumns: "90px 96px 1fr 100px 90px 110px", gap: 8, padding: "11px 16px", background: T.panel2, borderBottom: "1px solid " + T.line }}>
                      {["TICKER", "DIREÇÃO", "ENTRADA → SAÍDA", "RESULTADO", "R:R", "ENCERRADA"].map(h => <div key={h} style={{ fontSize: 11, color: T.dim, letterSpacing: 0.5 }}>{h}</div>)}
                    </div>
                    {[...recsEncerradas].reverse().map(a => {
                      const venda = tradeDir(a) === "VENDA";
                      const rr = Math.abs((a.alvo - a.entrada) / (a.entrada - a.stop));
                      return (
                        <div key={a.id} style={{ display: "grid", gridTemplateColumns: "90px 96px 1fr 100px 90px 110px", gap: 8, padding: "11px 16px", borderBottom: "1px solid " + T.line, alignItems: "center", fontFamily: T.mono }}>
                          <div style={{ fontSize: 14, fontWeight: 700, color: T.gold }} title={a.fechadoAuto ? ("Fechada automaticamente no " + (a.motivoFechamento === "alvo" ? "alvo" : "stop") + (a.fechamentoAmbiguo ? " (alvo e stop no mesmo dia — assumido stop)" : "")) : undefined}>
                            {a.ticker}{a.fechadoAuto ? (a.motivoFechamento === "alvo" ? " 🎯" : " 🛑") : ""}
                          </div>
                          <div style={{ fontSize: 11, fontWeight: 700, color: venda ? T.red : T.green }}>{venda ? "▼ VENDA" : "▲ COMPRA"}</div>
                          <div style={{ fontSize: 13, color: T.mut }}>R$ {px(a.entrada)} → R$ {a.precoSaida != null ? a.precoSaida.toFixed(2) : "—"}</div>
                          <div style={{ fontSize: 15, fontWeight: 700, color: a.resultado >= 0 ? T.green : T.red }}>{(a.resultado >= 0 ? "+" : "") + a.resultado.toFixed(2)}%</div>
                          <div style={{ fontSize: 13, color: rrColor(rr) }}>1:{rr.toFixed(1)}</div>
                          <div style={{ fontSize: 12, color: T.dim, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                            <span>{a.dataSaida || "—"}</span>
                            {isStaff && <button className="fh-btn" onClick={() => excluirRec(a.id)} title="Excluir do histórico (staff)" style={{ background: "transparent", border: "1px solid " + T.red + "55", color: T.red, borderRadius: 8, width: 28, height: 28, display: "inline-flex", alignItems: "center", justifyContent: "center", flexShrink: 0 }}><Icon name="trash" size={13} /></button>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </Card>
            )}
          </>
        );
      })()}

      {showForm && (
        <Modal title="Nova ação recomendada" onClose={() => setShowForm(false)}>
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 2fr", gap: 12 }}>
              <Field label="Ticker" hint={form.ticker ? (form.tickerOk ? "✓ Ativo válido da B3" : "Selecione o ativo na lista") : "Digite 2+ letras e escolha na lista"}>
                <TickerSelect value={form.ticker} ok={form.tickerOk}
                  onText={(v) => { setFormErro(""); setForm(p => ({ ...p, ticker: v, tickerOk: false })); }}
                  onPick={(s) => { setFormErro(""); setForm(p => ({ ...p, ticker: s.ticker, tickerOk: true, nome: p.nome || s.nome })); }} />
              </Field>
              <Field label="Empresa"><Input value={form.nome} onChange={e => setF("nome", e.target.value)} placeholder="Petrobras PN" /></Field>
            </div>
            <Field label="Direção" hint="Compra: alvo acima da entrada · Venda: alvo abaixo da entrada.">
              <div style={{ display: "flex", gap: 8 }}>
                {[["COMPRA", "▲ Compra", T.green], ["VENDA", "▼ Venda", T.red]].map(([v, l, c]) => {
                  const on = form.direcao === v;
                  return <button key={v} className="fh-btn" onClick={() => onDirecaoChange(v)} style={{ flex: 1, padding: "9px 12px", fontSize: 13, fontWeight: 600, borderRadius: 8, border: "1px solid " + (on ? c + "88" : T.line), background: on ? c + "1a" : "transparent", color: on ? c : T.mut }}>{l}</button>;
                })}
              </div>
            </Field>
            <Field label="Acionamento da entrada" hint="Gatilho: a operação só inicia (e o alvo/stop só valem) quando o preço tocar a entrada. A mercado: já posicionada agora.">
              <div style={{ display: "flex", gap: 8, alignItems: "stretch", flexWrap: "wrap" }}>
                {[["gatilho", "⏳ Aguardar gatilho"], ["mercado", "⚡ Já posicionada (a mercado)"]].map(([v, l]) => {
                  const on = form.tipoEntrada === v;
                  return <button key={v} className="fh-btn" onClick={() => setF("tipoEntrada", v)} style={{ flex: 1, minWidth: 160, padding: "9px 12px", fontSize: 13, fontWeight: 600, borderRadius: 8, border: "1px solid " + (on ? T.gold + "88" : T.line), background: on ? T.goldSoft : "transparent", color: on ? T.gold : T.mut }}>{l}</button>;
                })}
                {form.tipoEntrada === "gatilho" && (
                  <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
                    <Input mono type="number" min="1" max="30" value={form.validade} onChange={e => setF("validade", e.target.value)} style={{ width: 64, textAlign: "center" }} />
                    <span style={{ fontSize: 12, color: T.dim, whiteSpace: "nowrap" }}>dia(s) útil(eis) p/ acionar</span>
                  </div>
                )}
              </div>
            </Field>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
              <Field label="Entrada (R$)" hint={`Preenche alvo/stop em ${DEF_ALVO_STOP_PCT}%`}>
                <Input mono type="number" step="0.01" value={form.entrada} onChange={e => onEntradaChange(e.target.value)} placeholder="0.00" style={{ color: T.text }} />
              </Field>
              {[["Alvo (R$)", "alvo", T.green], ["Stop (R$)", "stop", T.red]].map(([l, k, c]) => (
                <Field key={k} label={l} hint="Sugestão editável"><Input mono type="number" step="0.01" value={form[k]} onChange={e => setF(k, e.target.value)} placeholder="0.00" style={{ color: c }} /></Field>
              ))}
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "120px 1fr", gap: 12 }}>
              <Field label="Qtde"><Input mono type="number" min="1" value={form.qty} onChange={e => setF("qty", e.target.value)} placeholder="100" /></Field>
              <Field label="Tese / Obs"><Input value={form.obs} onChange={e => setF("obs", e.target.value)} placeholder="Rompimento de resistência..." /></Field>
            </div>
            <Field label="Print do gráfico (opcional)" hint="Anexe a screenshot do setup; ela aparece na recomendação para os clientes.">
              <input ref={recFileRef} type="file" accept="image/png,image/jpeg,image/webp" style={{ display: "none" }} onChange={e => pickRecImage(e.target.files && e.target.files[0])} />
              {form.imagem ? (
                <div style={{ display: "flex", alignItems: "flex-start", gap: 12, flexWrap: "wrap" }}>
                  <img src={form.imagem} alt="Prévia" style={{ maxWidth: 220, maxHeight: 140, borderRadius: 8, border: "1px solid " + T.line }} />
                  <Button variant="ghost" size="sm" onClick={() => setF("imagem", "")}>Remover imagem</Button>
                </div>
              ) : (
                <Button variant="ghost" onClick={() => recFileRef.current && recFileRef.current.click()} disabled={imgBusy}>
                  <Icon name="attach" size={16} /> {imgBusy ? "Processando..." : "Anexar print"}
                </Button>
              )}
            </Field>
            {calcRR(form.entrada, form.alvo, form.stop) !== null && (
              <div style={{ background: T.inset, border: "1px solid " + T.line, borderRadius: 10, padding: "14px 18px", display: "flex", gap: 28 }}>
                <div><div style={{ fontSize: 12, color: T.dim, marginBottom: 4 }}>R:R</div><div style={{ fontSize: 24, fontWeight: 800, color: rrColor(calcRR(form.entrada, form.alvo, form.stop)), fontFamily: T.mono }}>1:{calcRR(form.entrada, form.alvo, form.stop).toFixed(2)}</div></div>
                <div><div style={{ fontSize: 12, color: T.dim, marginBottom: 4 }}>Potencial</div><div style={{ fontSize: 19, color: T.green, fontFamily: T.mono }}>{(tradePot(form) >= 0 ? "+" : "") + tradePot(form).toFixed(1)}%</div></div>
                <div><div style={{ fontSize: 12, color: T.dim, marginBottom: 4 }}>Risco</div><div style={{ fontSize: 19, color: T.red, fontFamily: T.mono }}>{tradeRisco(form).toFixed(1)}%</div></div>
              </div>
            )}
            {(formErro || (form.tickerOk && tickerEmAndamento(form.ticker))) && (
              <Banner tone="red">{formErro || ("⛔ Já existe uma recomendação em andamento para " + form.ticker.toUpperCase() + ". Encerre-a antes de criar outra neste ativo.")}</Banner>
            )}
            <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
              <Button variant="ghost" onClick={() => setShowForm(false)}>Cancelar</Button>
              <Button onClick={addAcao} disabled={!form.tickerOk || tickerEmAndamento(form.ticker)}>Adicionar →</Button>
            </div>
          </div>
        </Modal>
      )}

      {lightbox && (
        <Modal title="Gráfico do ativo" onClose={() => setLightbox(null)} width={900}>
          <img src={lightbox} alt="Gráfico" style={{ width: "100%", borderRadius: 8, display: "block" }} />
        </Modal>
      )}
    </div>
  );
}

// ─── O Conselheiro ────────────────────────────────────────────────────────────
function ConselheiroScreen({ userId, account = "real", setAccount }) {
  const MARGEM_WIN = 1000; const MARGEM_WDO = 1500;
  const baseUrl = "/api/conselheiro?user=" + encodeURIComponent(userId || "anon") + "&account=" + account;
  const CHAT_W = 820; // largura máxima da coluna do chat (centralizada)
  const [msgs, setMsgs] = useState([]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [perfil, setPerfil] = useState(null);
  const [diario, setDiario] = useState([]);
  const [showDiario, setShowDiario] = useState(false);
  const [pending, setPending] = useState([]); // anexos a enviar na próxima mensagem
  const [attachError, setAttachError] = useState("");
  const endRef = useRef(null);
  const fileRef = useRef(null);
  // Conta atual sempre atualizada — usada para descartar respostas de IA que
  // chegam depois de uma troca de conta (evita gravar/mostrar na conta errada).
  const accountRef = useRef(account);
  accountRef.current = account;
  const MAX_FILE = 3.5 * 1024 * 1024; // ~3.5MB por arquivo (limite de payload serverless)
  const ACCEPT = "image/png,image/jpeg,image/webp,image/heic,image/heif,application/pdf";

  const pickFiles = async (fileList) => {
    setAttachError("");
    const files = Array.from(fileList || []);
    for (const f of files) {
      if (f.size > MAX_FILE) { setAttachError(`"${f.name}" excede 3,5 MB.`); continue; }
      try {
        const dataUrl = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result);
          r.onerror = reject;
          r.readAsDataURL(f);
        });
        const data = String(dataUrl).split(",")[1] || "";
        const mimeType = f.type || "application/octet-stream";
        setPending(p => [...p, { name: f.name, mimeType, data, dataUrl: String(dataUrl), isImage: mimeType.startsWith("image/") }]);
      } catch (e) { setAttachError("Falha ao ler " + f.name); }
    }
    if (fileRef.current) fileRef.current.value = "";
  };
  const removePending = (i) => setPending(p => p.filter((_, j) => j !== i));
  useEffect(() => { endRef.current && endRef.current.scrollIntoView({ behavior: "smooth" }); }, [msgs]);
  // Recarrega perfil/diário ao trocar de conta e reinicia o chat (cada conta
  // tem seu próprio perfil e histórico do Conselheiro).
  useEffect(() => {
    let alive = true;
    setPerfil(null); setDiario([]); setPending([]); setInput("");
    const load = async () => {
      try {
        const j = await api.get("/api/conselheiro?user=" + encodeURIComponent(userId || "anon") + "&account=" + account);
        if (!alive) return;
        if (j.perfil) setPerfil(j.perfil);
        if (Array.isArray(j.diario)) setDiario(j.diario);
      } catch (e) {}
      if (alive) setMsgs([{ role: "assistant", content: "Olá! Sou O Conselheiro — seu coaching de trading pessoal.\n\nEstou aqui para te ajudar a operar com disciplina, gestão de risco e consistência.\n\nPara começar: qual é o capital que você tem disponível para operar hoje?" }]);
    };
    load();
    return () => { alive = false; };
  }, [account]);

  const savePerfil = async (p) => { setPerfil(p); try { await api.post(baseUrl, { perfil: p }); } catch (e) {} };
  const saveDiario = async (entry) => { const novo = [...diario, entry]; setDiario(novo); try { await api.post(baseUrl, { diario: novo }); } catch (e) {} };
  const hoje = new Date().toLocaleDateString("pt-BR");
  const totalHoje = diario.filter(d => d.data === hoje).reduce((s, d) => s + d.resultado, 0);
  const totalSemana = diario.filter(d => { const dt = new Date(d.data.split("/").reverse().join("-")); const seg = new Date(); seg.setDate(seg.getDate() - seg.getDay() + 1); seg.setHours(0, 0, 0, 0); return dt >= seg; }).reduce((s, d) => s + d.resultado, 0);
  const totalMes = diario.filter(d => { const [, m, a] = d.data.split("/"); const n = new Date(); return parseInt(m) === n.getMonth() + 1 && parseInt(a) === n.getFullYear(); }).reduce((s, d) => s + d.resultado, 0);
  const pctStr = (v) => (v >= 0 ? "+R$ " : "-R$ ") + Math.abs(v).toFixed(2);
  const pctColor = (v) => v > 0 ? T.green : v < 0 ? T.red : T.mut;
  const buildSys = () => {
    const ps = perfil ? "Capital: R$ " + perfil.capital.toLocaleString("pt-BR") + " | Pref: " + perfil.preferencia + " | WIN: " + perfil.contratosWIN + " ctr | WDO: " + perfil.contratosWDO + " ctr" : "Perfil nao definido";
    const dh = diario.filter(d => d.data === hoje);
    return "Voce e O Conselheiro — coaching de trading pessoal na B3. Direto, empatico e tecnico. De trader para trader.\n\nMARGENS: WIN R$ 1.000/contrato | WDO R$ 1.500/contrato\nPERFIL: " + ps + "\nHOJE: " + (dh.length ? dh.map(d => "R$ " + (d.resultado >= 0 ? "+" : "") + d.resultado.toFixed(2)).join(", ") : "Sem resultado") + "\nBALANCO: Hoje " + pctStr(totalHoje) + " | Semana " + pctStr(totalSemana) + " | Mes " + pctStr(totalMes) + "\n\nRESPONSABILIDADES:\n1. CAPITAL: Quando informar capital, calcule contratos WIN (capital/1000) e WDO (capital/1500). Informe e pergunte preferencia.\n2. GESTAO: Sugira parciais, protecao. Alta volatilidade = parcial sem mover stop. Normal = parcial + stop na entrada.\n3. MAO DE ALFACE: Se fechar cedo/nao segurar: identifique o padrao, trabalhe autoconfianca, tecnicas (alarme no alvo, fechar tela), faca refletir.\n4. COMPORTAMENTO: Furia/revenge trading: alerte com firmeza e empatia, sugira travas da plataforma, recomende parar.\n5. AUTOCONFIANCA: Confianca vem de repeticao. Voce nao opera achismo, opera plano testado.\n6. RESULTADO (IMPORTANTE): SEMPRE que o trader relatar uma operacao ou resultado com valor (pontos, contratos ou R$), calcule o resultado financeiro em R$ (WIN: pontos x R$0,20 x contratos | WDO: pontos x R$10,00 x contratos) e REGISTRE no diario adicionando, ao FINAL da sua resposta, o JSON em uma linha: {\"action\":\"save\",\"resultado\":220,\"dificuldade\":\"\",\"reflexao\":\"\"} (resultado em R$, negativo se prejuizo; preencha dificuldade/reflexao se o trader mencionar, senao deixe vazio). No fim do dia, se ainda nao informado, pergunte o resultado e as dificuldades.\n\nANEXOS: O trader pode enviar imagens (prints de graficos, setups, trades) e PDFs (extratos, notas). Quando houver anexo, analise-o tecnicamente e relacione ao coaching.\n\nSeja proativo. Portuguese. Direto e objetivo.";
  };
  const send = async (msg) => {
    const txt = msg || input.trim();
    const attached = pending;
    if ((!txt && attached.length === 0) || loading) return;
    const sentAccount = account; // conta no momento do envio (a resposta pertence a ela)
    setInput(""); setPending([]); setAttachError("");
    const newMsgs = [...msgs, { role: "user", content: txt, files: attached }];
    setMsgs(newMsgs); setLoading(true);
    try {
      if (!perfil) {
        const nums = txt.match(/[\d.,]+/g);
        if (nums) {
          const n = parseFloat(nums[0].replace(/\./g, "").replace(",", "."));
          const capital = n * (txt.toLowerCase().includes("mil") && n < 1000 ? 1000 : 1);
          if (capital >= 100) savePerfil({ capital, contratosWIN: Math.floor(capital / MARGEM_WIN), contratosWDO: Math.floor(capital / MARGEM_WDO), preferencia: "a definir" });
        }
      }
      if (perfil && perfil.preferencia === "a definir") {
        const l = txt.toLowerCase();
        const pref = l.includes("índice") || l.includes("indice") || l.includes("win") ? "Índice (WIN)" : l.includes("dólar") || l.includes("dolar") || l.includes("wdo") ? "Dólar (WDO)" : (l.includes("dois") || l.includes("ambos") || l.includes("tudo")) ? "Índice e Dólar" : null;
        if (pref) savePerfil({ ...perfil, preferencia: pref });
      }
      // Envia os anexos apenas na mensagem atual (evita reenviar imagens a cada turno).
      const apiMessages = newMsgs.map((m, idx) => {
        const last = idx === newMsgs.length - 1;
        if (last && m.files && m.files.length) {
          const parts = [];
          if (m.content) parts.push({ type: "text", text: m.content });
          m.files.forEach(f => parts.push({ type: "file", mimeType: f.mimeType, data: f.data }));
          return { role: m.role, content: parts };
        }
        return { role: m.role, content: m.content };
      });
      const data = await callAI({ max_tokens: 1500, system: buildSys(), messages: apiMessages });
      // Se o usuário trocou de conta durante a geração, descarta a resposta:
      // ela pertence à conta anterior e não deve poluir nem gravar na atual.
      if (accountRef.current !== sentAccount) { setLoading(false); return; }
      const text = data.content ? data.content.map(b => b.text || "").join("") : "";
      // Detecta o JSON de salvamento de resultado (tolerante a espaços/formato).
      const saveJson = extractJSON(text, ['"action"']);
      if (saveJson && saveJson.value && saveJson.value.action === "save") {
        const e = saveJson.value;
        saveDiario({ data: hoje, resultado: e.resultado, dificuldade: e.dificuldade, reflexao: e.reflexao });
      }
      const display = text.replace(/\{[^{}]*"action"\s*:\s*"save"[\s\S]*?\}/g, "").trim();
      setMsgs(m => [...m, { role: "assistant", content: display || "Não consegui responder agora. Pode reformular sua mensagem?" }]);
    } catch (e) { if (accountRef.current === sentAccount) setMsgs(m => [...m, { role: "assistant", content: "Erro de conexão. Tente novamente." }]); }
    setLoading(false);
  };

  return (
    <div className="fh-fade" style={{ flex: 1, display: "flex", minHeight: 0 }}>
      <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
        <div style={{ flexShrink: 0, padding: "12px 18px", borderBottom: "1px solid " + T.line, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12 }}>
          <div style={{ display: "flex", gap: 18, alignItems: "center" }}>
            {setAccount && <AccountToggle account={account} setAccount={setAccount} size="sm" />}
            {diario.length > 0 && [["Hoje", totalHoje], ["Semana", totalSemana], ["Mês", totalMes]].map(([l, v]) => (
              <div key={l}>
                <div style={{ fontSize: 10, color: T.dim, textTransform: "uppercase", letterSpacing: 0.5 }}>{l}</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: pctColor(v), fontFamily: T.mono }}>{pctStr(v)}</div>
              </div>
            ))}
          </div>
          <Button variant={showDiario ? "gold" : "ghost"} size="sm" onClick={() => setShowDiario(v => !v)}><Icon name="journal" size={15} /> Diário</Button>
        </div>

        {perfil && perfil.preferencia !== "a definir" && (
          <div style={{ flexShrink: 0, maxWidth: CHAT_W, width: "calc(100% - 36px)", margin: "14px auto 0", background: T.panel2, border: "1px solid " + T.line, borderRadius: 12, padding: "12px 18px", display: "flex", gap: 28, flexWrap: "wrap" }}>
            {[["Capital", "R$ " + perfil.capital.toLocaleString("pt-BR"), T.gold], ["Preferência", perfil.preferencia, T.text], ["WIN", perfil.contratosWIN + " ctr", T.blue], ["WDO", perfil.contratosWDO + " ctr", T.purple]].map(([l, v, c]) => (
              <div key={l}>
                <div style={{ fontSize: 10, color: T.dim, textTransform: "uppercase", letterSpacing: 0.5 }}>{l}</div>
                <div style={{ fontSize: 15, color: c, fontWeight: 700, marginTop: 3 }}>{v}</div>
              </div>
            ))}
          </div>
        )}

        <div style={{ flex: 1, overflowY: "auto", padding: 18 }}>
          <div style={{ maxWidth: CHAT_W, margin: "0 auto", display: "flex", flexDirection: "column", gap: 14 }}>
          {msgs.map((m, i) => (
            <div key={i} style={{ display: "flex", justifyContent: m.role === "user" ? "flex-end" : "flex-start" }}>
              <div style={{ maxWidth: "82%", background: m.role === "user" ? T.goldSoft : T.panel, border: "1px solid " + (m.role === "user" ? T.lineGold : T.line), borderRadius: 14, padding: "13px 16px", fontSize: 15, color: T.text, lineHeight: 1.7, whiteSpace: "pre-wrap" }}>
                {m.role === "assistant" && (
                  <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 7 }}>
                    <span style={{ width: 6, height: 6, borderRadius: "50%", background: T.gold }} />
                    <span style={{ fontSize: 11, color: T.gold, letterSpacing: 1, fontWeight: 700 }}>O CONSELHEIRO</span>
                  </div>
                )}
                {m.content}
                {m.files && m.files.length > 0 && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: m.content ? 10 : 0 }}>
                    {m.files.map((f, k) => f.isImage
                      ? <img key={k} src={f.dataUrl} alt={f.name} style={{ maxWidth: 220, maxHeight: 220, borderRadius: 8, border: "1px solid " + T.lineGold }} />
                      : <span key={k} style={{ display: "inline-flex", alignItems: "center", gap: 6, background: T.inset, border: "1px solid " + T.line, borderRadius: 8, padding: "6px 10px", fontSize: 12, color: T.mut }}>📄 {f.name}</span>
                    )}
                  </div>
                )}
              </div>
            </div>
          ))}
          {loading && <div style={{ display: "flex" }}><div style={{ background: T.panel, border: "1px solid " + T.line, borderRadius: 14, padding: "16px 20px" }}><Dots /></div></div>}
          <div ref={endRef} />
          </div>
        </div>

        <div style={{ flexShrink: 0, padding: 16, borderTop: "1px solid " + T.line }}>
          <div style={{ maxWidth: CHAT_W, margin: "0 auto", display: "flex", flexDirection: "column", gap: 10 }}>
          {attachError && <div style={{ fontSize: 12, color: T.red }}>⚠ {attachError}</div>}
          {pending.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
              {pending.map((f, i) => (
                <div key={i} style={{ display: "flex", alignItems: "center", gap: 6, background: T.inset, border: "1px solid " + T.line, borderRadius: 8, padding: "5px 6px", fontSize: 12, color: T.mut }}>
                  {f.isImage ? <img src={f.dataUrl} alt={f.name} style={{ width: 28, height: 28, objectFit: "cover", borderRadius: 5 }} /> : <span style={{ fontSize: 16 }}>📄</span>}
                  <span style={{ maxWidth: 140, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{f.name}</span>
                  <button className="fh-btn" onClick={() => removePending(i)} style={{ background: "transparent", border: "none", color: T.dim, fontSize: 16, padding: 0, width: 18, height: 18 }}>×</button>
                </div>
              ))}
            </div>
          )}
          <div style={{ display: "flex", gap: 10 }}>
            <input ref={fileRef} type="file" accept={ACCEPT} multiple style={{ display: "none" }} onChange={e => pickFiles(e.target.files)} />
            <Button variant="ghost" onClick={() => fileRef.current && fileRef.current.click()} disabled={loading} title="Anexar imagem ou PDF" style={{ padding: "0 14px" }}><Icon name="attach" size={18} /></Button>
            <Input value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => e.key === "Enter" && send()} placeholder="Fale com O Conselheiro..." style={{ flex: 1 }} />
            <Button onClick={() => send()} disabled={loading} title="Enviar" style={{ padding: "0 18px" }}><Icon name="send" size={18} /></Button>
          </div>
          </div>
        </div>
      </div>

      {showDiario && (
        <aside className="fh-diary" style={{ width: 320, flexShrink: 0, borderLeft: "1px solid " + T.line, background: T.bg, display: "flex", flexDirection: "column" }}>
          <div style={{ padding: "16px 18px", borderBottom: "1px solid " + T.line }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
              <div style={{ fontSize: 14, color: T.gold, fontWeight: 700, display: "flex", alignItems: "center", gap: 7 }}><Icon name="journal" size={15} /> Diário do trader</div>
              <Button variant="ghost" size="sm" onClick={() => setShowDiario(false)} style={{ padding: "4px 10px" }}>×</Button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8 }}>
              {[["Hoje", totalHoje], ["Semana", totalSemana], ["Mês", totalMes]].map(([l, v]) => (
                <div key={l} style={{ background: T.panel, borderRadius: 8, padding: 10, textAlign: "center" }}>
                  <div style={{ fontSize: 10, color: T.dim, marginBottom: 4 }}>{l}</div>
                  <div style={{ fontSize: 14, fontWeight: 700, color: pctColor(v), fontFamily: T.mono }}>{pctStr(v)}</div>
                </div>
              ))}
            </div>
          </div>
          <div style={{ flex: 1, overflowY: "auto", padding: 12 }}>
            {diario.length === 0
              ? <div style={{ fontSize: 14, color: T.dim, textAlign: "center", marginTop: 30 }}>Nenhum resultado ainda</div>
              : [...diario].reverse().map((d, i) => (
                <div key={i} style={{ background: T.panel, border: "1px solid " + T.line, borderRadius: 10, padding: "12px 14px", marginBottom: 10 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 6 }}>
                    <span style={{ fontSize: 13, color: T.mut, fontFamily: T.mono }}>{d.data}</span>
                    <span style={{ fontSize: 15, fontWeight: 700, color: pctColor(d.resultado), fontFamily: T.mono }}>{pctStr(d.resultado)}</span>
                  </div>
                  {d.dificuldade && <div style={{ fontSize: 13, color: T.mut, lineHeight: 1.5 }}>⚠ {d.dificuldade}</div>}
                  {d.reflexao && <div style={{ fontSize: 12, color: T.dim, marginTop: 5, fontStyle: "italic" }}>💡 {d.reflexao}</div>}
                </div>
              ))}
          </div>
        </aside>
      )}
    </div>
  );
}

// ─── Gestão de Usuários (super admin / moderador) ─────────────────────────────
const CAP_SHORT = { panorama: "Pan", carteira: "Cart", carteira_write: "Cart✎", conselheiro: "IA", trades: "Dash", portfolio: "MinhaCart", estudos: "Est", personal: "PT", produtos: "Prod" };
const roleBadge = (r) => r === "superadmin"
  ? <Badge tone="gold">SUPER</Badge>
  : r === "moderator" ? <Badge tone="blue">MODER.</Badge> : <Badge tone="mut">CLIENTE</Badge>;

// Senha legível gerada no cliente (sem caracteres ambíguos) para o staff repassar.
const genLegPass = (len = 10) => { const a = "abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"; let o = ""; for (let i = 0; i < len; i++) o += a[Math.floor(Math.random() * a.length)]; return o; };

// ─── Clientes: busca, filtros e paginação (tudo no navegador) ────────────────
// A lista inteira já vem do /api/users; filtrar aqui é instantâneo.
const semAcento = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const ROLE_NOME = { client: "cliente", moderator: "moderador", superadmin: "super admin" };
const CLI_POR_PAGINA = 25;
const CLI_FILTROS_VAZIOS = { busca: "", papel: "todos", acesso: "todos", perm: "", ordem: "nome" };
const hoje0 = () => { const t = new Date(); t.setHours(0, 0, 0, 0); return t; };
// Situação do acesso: "vencido", "vence30" (vence nos próximos 30 dias), "ativo" (com prazo) ou "semprazo".
function situacaoAcesso(u) {
  if (!u.expiry) return "semprazo";
  const fim = new Date(String(u.expiry).slice(0, 10) + "T00:00:00"), t = hoje0();
  if (fim < t) return "vencido";
  return (fim - t) / 864e5 <= 30 ? "vence30" : "ativo";
}
// Texto onde a busca procura: login, nome, e-mail, telefone, papel, permissões
// (sigla e nome) e a data de acesso (como aparece na tela).
function textoBusca(u) {
  const perms = u.role === "client" ? (u.perms || []) : [];
  return semAcento([
    u.user, u.name, u.email, u.phone, ROLE_NOME[u.role] || u.role,
    ...perms.map(c => CAP_SHORT[c] + " " + CAP_LABELS[c]),
    u.role !== "client" ? "acesso total" : "",
    u.expiry ? new Date(String(u.expiry).slice(0, 10) + "T12:00:00").toLocaleDateString("pt-BR") : "sem prazo",
  ].filter(Boolean).join(" "));
}
function filtrarClientes(list, f) {
  const termos = semAcento(f.busca).split(/\s+/).filter(Boolean);
  const out = list.filter(u => {
    if (f.papel !== "todos" && u.role !== f.papel) return false;
    if (f.acesso !== "todos" && situacaoAcesso(u) !== f.acesso) return false;
    if (f.perm) {
      const tem = u.role !== "client" || (u.perms || []).includes(f.perm.replace(/^!/, ""));
      if (f.perm.startsWith("!") ? tem : !tem) return false;
    }
    if (termos.length) { const t = textoBusca(u); if (!termos.every(x => t.includes(x))) return false; }
    return true;
  });
  const nome = (u) => semAcento(u.name || u.user);
  const venc = (u) => u.expiry ? String(u.expiry).slice(0, 10) : "9999-99-99";
  const cmp = {
    nome: (a, b) => nome(a).localeCompare(nome(b)),
    usuario: (a, b) => a.user.localeCompare(b.user),
    recentes: (a, b) => (b.createdAt || 0) - (a.createdAt || 0) || nome(a).localeCompare(nome(b)),
    vencimento: (a, b) => venc(a).localeCompare(venc(b)) || nome(a).localeCompare(nome(b)),
  }[f.ordem] || (() => 0);
  return out.sort(cmp);
}

function ClientesScreen({ session }) {
  const currentUser = session?.user;
  const isSuper = session?.role === "superadmin";
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [modal, setModal] = useState(null); // { mode, user, name, pass, curPass, role, expiry, perms, targetSuper }
  const [revealCur, setRevealCur] = useState(false);
  const [revealNew, setRevealNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [demoMsg, setDemoMsg] = useState(null); // { ok, text }
  const [seeding, setSeeding] = useState(false);
  const [filtros, setFiltros] = useState(CLI_FILTROS_VAZIOS);
  const [pagina, setPagina] = useState(1);
  // Qualquer mudança de filtro volta para a 1ª página.
  const filtrar = (k, v) => { setFiltros(f => ({ ...f, [k]: v })); setPagina(1); };
  const limparFiltros = () => { setFiltros(CLI_FILTROS_VAZIOS); setPagina(1); };
  const filtrosAtivos = !!(filtros.busca.trim() || filtros.papel !== "todos" || filtros.acesso !== "todos" || filtros.perm);
  const filtrados = useMemo(() => filtrarClientes(list, filtros), [list, filtros]);
  const pag = pageInfo(filtrados, pagina, CLI_POR_PAGINA);
  // Contagens para as opções dos filtros (sobre a lista inteira).
  const contagem = useMemo(() => {
    const c = { client: 0, moderator: 0, superadmin: 0, vencido: 0, vence30: 0, ativo: 0, semprazo: 0 };
    for (const u of list) { c[u.role] = (c[u.role] || 0) + 1; c[situacaoAcesso(u)]++; }
    return c;
  }, [list]);

  const seedDemo = async () => {
    if (seeding) return;
    setSeeding(true); setDemoMsg(null);
    try {
      const j = await api.post("/api/seed-demo", { action: "seed" });
      setDemoMsg({ ok: true, text: `Turma demo pronta: ${j.count} alunos criados/atualizados (senha de todos: "${j.pass}"). Abra a aba Turma para o painel do mentor, ou entre como "demo" para o dashboard pessoal.` });
      await load();
    } catch (e) { setDemoMsg({ ok: false, text: e.message }); }
    finally { setSeeding(false); }
  };
  const deleteDemo = async () => {
    if (seeding) return;
    if (!(await confirmDialog({ title: "Apagar dados de teste?", message: "Apaga TODOS os alunos e dados de teste (contas demo). Os usuários reais não são afetados.", confirmLabel: "Apagar demo", tone: "danger" }))) return;
    setSeeding(true); setDemoMsg(null);
    try {
      const j = await api.post("/api/seed-demo", { action: "delete" });
      setDemoMsg({ ok: true, text: `Dados de teste removidos: ${j.removed} conta(s) demo apagada(s).` });
      await load();
    } catch (e) { setDemoMsg({ ok: false, text: e.message }); }
    finally { setSeeding(false); }
  };

  const load = async () => {
    setLoading(true); setError("");
    try { const j = await api.get("/api/users"); setList(j.users || []); }
    catch (e) { setError(e.message); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const openCreate = () => { setFormError(""); setRevealCur(false); setRevealNew(false); setModal({ mode: "create", user: "", name: "", email: "", pass: "", curPass: null, role: "client", expiry: "", perms: [...DEFAULT_CLIENT_PERMS], targetSuper: false }); };
  const openEdit = (u) => { setFormError(""); setRevealCur(false); setRevealNew(false); setModal({ mode: "edit", user: u.user, name: u.name || "", email: u.email || "", pass: "", curPass: u.pw || null, role: u.role, expiry: u.expiry ? String(u.expiry).slice(0, 10) : "", perms: Array.isArray(u.perms) ? [...u.perms] : [...DEFAULT_CLIENT_PERMS], targetSuper: u.role === "superadmin" }); };

  // Editar carteira pressupõe ler; tirar a leitura tira a edição.
  const togglePerm = (c) => setModal(m => {
    let perms = m.perms.includes(c) ? m.perms.filter(x => x !== c) : [...m.perms, c];
    if (c === "carteira_write" && perms.includes("carteira_write") && !perms.includes("carteira")) perms.push("carteira");
    if (c === "carteira" && !perms.includes("carteira")) perms = perms.filter(x => x !== "carteira_write");
    return { ...m, perms };
  });

  const save = async () => {
    if (saving) return;
    setSaving(true); setFormError("");
    try {
      const m = modal;
      const action = m.mode === "create" ? "create" : "update";
      const base = { user: m.user.trim().toLowerCase(), name: m.name.trim(), email: m.email.trim(), expiry: m.expiry || null, ...(m.pass ? { pass: m.pass } : {}) };
      // Papel/permissões vão no payload para qualquer alvo que não seja o super admin.
      const adminFields = !m.targetSuper ? { role: m.role, ...(m.role === "client" ? { perms: m.perms } : {}) } : {};
      await api.post("/api/users", { action, ...base, ...adminFields });
      setModal(null);
      await load();
    } catch (e) { setFormError(e.message); }
    finally { setSaving(false); }
  };

  const remove = async (u) => {
    if (!(await confirmDialog({ title: `Remover o acesso de ${u.name || u.user}?`, message: `Usuário ${u.user}. Esta ação não pode ser desfeita.`, confirmLabel: "Remover", tone: "danger" }))) return;
    try { await api.post("/api/users", { action: "delete", user: u.user }); await load(); }
    catch (e) { setError(e.message); }
  };

  const expired = (e) => { if (!e) return false; const t = new Date(); t.setHours(0, 0, 0, 0); return new Date(e) < t; };
  const fmtExp = (e) => !e ? "sem prazo" : new Date(e).toLocaleDateString("pt-BR");
  const showRoleField = !modal?.targetSuper;
  const showPerms = showRoleField && modal?.role === "client";
  const COLS = "0.9fr 1fr 92px 1.15fr 116px 86px";

  const permCell = (u) => {
    if (u.role !== "client") return <span style={{ fontSize: 11, color: T.gold }}>acesso total</span>;
    const ps = u.perms || [];
    if (!ps.length) return <span style={{ fontSize: 11, color: T.dim }}>sem acesso</span>;
    return (
      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
        {PAGE_CAPS.filter(c => ps.includes(c)).map(c => (
          <span key={c} title={CAP_LABELS[c]} style={{ fontSize: 10, color: T.mut, background: T.inset, border: "1px solid " + T.line, borderRadius: 5, padding: "2px 6px" }}>{CAP_SHORT[c]}</span>
        ))}
      </div>
    );
  };

  return (
    <div className="fh-page" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
        <div style={{ fontSize: 14, color: T.dim }}>
          {filtrosAtivos
            ? <>{filtrados.length} de {list.length} {list.length === 1 ? "usuário" : "usuários"}</>
            : <>{list.length} {list.length === 1 ? "usuário" : "usuários"}</>}
          {!isSuper && <span style={{ marginLeft: 6 }}>· apenas o super admin não pode ser alterado</span>}
        </div>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Button variant="ghost" size="sm" onClick={seedDemo} disabled={seeding} title="Cria/atualiza uma turma fictícia de teste">{seeding ? "⟳..." : "🧪 Turma demo"}</Button>
          <Button variant="ghost" size="sm" onClick={deleteDemo} disabled={seeding} title="Remove todos os alunos/dados de teste" style={{ color: T.red, borderColor: T.red }}>🗑 Limpar testes</Button>
          <Button size="sm" onClick={openCreate}>+ Novo usuário</Button>
        </div>
      </div>

      {demoMsg && <Banner tone={demoMsg.ok ? "green" : "red"}>{demoMsg.text}</Banner>}
      {error && <Banner tone="red">{error}</Banner>}

      {/* Busca e filtros */}
      {!loading && list.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ position: "relative" }}>
            <span aria-hidden="true" style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)", color: T.dim, display: "flex", pointerEvents: "none" }}><Icon name="search" size={16} /></span>
            <Input type="search" value={filtros.busca} onChange={e => filtrar("busca", e.target.value)} aria-label="Buscar usuários"
              placeholder="Buscar por nome, login, e-mail, telefone, papel, permissão ou data de acesso…" style={{ width: "100%", paddingLeft: 36 }} />
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            {[
              ["papel", "Papel", [["todos", "Todos os papéis"], ["client", `Clientes (${contagem.client || 0})`], ["moderator", `Moderadores (${contagem.moderator || 0})`], ["superadmin", `Super admin (${contagem.superadmin || 0})`]]],
              ["acesso", "Acesso", [["todos", "Qualquer acesso"], ["semprazo", `Sem prazo (${contagem.semprazo})`], ["ativo", `Com prazo, em dia (${contagem.ativo})`], ["vence30", `Vence em até 30 dias (${contagem.vence30})`], ["vencido", `Vencidos (${contagem.vencido})`]]],
              ["perm", "Permissão", [["", "Qualquer permissão"], ...PAGE_CAPS.flatMap(c => [[c, "Com " + CAP_LABELS[c]], ["!" + c, "Sem " + CAP_LABELS[c]]])]],
              ["ordem", "Ordenar", [["nome", "Ordem: nome (A–Z)"], ["usuario", "Ordem: login (A–Z)"], ["recentes", "Ordem: mais recentes"], ["vencimento", "Ordem: vence primeiro"]]],
            ].map(([k, rot, ops]) => {
              const ativo = k !== "ordem" && filtros[k] !== CLI_FILTROS_VAZIOS[k];
              return (
                <select key={k} className="fh-btn" aria-label={rot} value={filtros[k]} onChange={e => filtrar(k, e.target.value)}
                  style={{ padding: "7px 10px", borderRadius: 8, fontSize: 12.5, fontWeight: 600, colorScheme: "dark", maxWidth: "100%", border: "1px solid " + (ativo ? T.lineGold : T.line), background: ativo ? T.goldSoft : "transparent", color: ativo ? T.gold : T.mut }}>
                  {ops.map(([v, l]) => <option key={v} value={v} style={{ background: T.panel, color: T.text }}>{l}</option>)}
                </select>
              );
            })}
            {filtrosAtivos && <Button variant="ghost" size="sm" onClick={limparFiltros}>Limpar filtros</Button>}
          </div>
        </div>
      )}

      {loading ? <Loading label="Carregando usuários..." />
        : list.length === 0 ? <EmptyState icon={<Icon name="users" size={40} />} title="Nenhum usuário" desc="Cadastre o primeiro acesso clicando no botão acima." />
        : filtrados.length === 0 ? (
          <EmptyState icon={<Icon name="search" size={40} />} title="Nenhum usuário encontrado" desc="Nenhum usuário combina com a busca e os filtros escolhidos.">
            <Button variant="ghost" size="sm" onClick={limparFiltros}>Limpar filtros</Button>
          </EmptyState>
        ) : (
          <Card style={{ overflow: "hidden" }}>
            <div className="fh-scroll-x">
              <div style={{ minWidth: 700 }}>
                <div style={{ display: "grid", gridTemplateColumns: COLS, gap: 10, padding: "12px 16px", borderBottom: "1px solid " + T.line, background: T.panel2 }}>
                  {["USUÁRIO", "NOME", "PAPEL", "PERMISSÕES", "ACESSO ATÉ", ""].map((h, i) => <div key={i} style={{ fontSize: 10, color: T.dim, letterSpacing: 0.4, textAlign: i === 5 ? "right" : "left" }}>{h}</div>)}
                </div>
                {pag.slice.map(u => (
                  <div key={u.user} style={{ display: "grid", gridTemplateColumns: COLS, gap: 10, padding: "12px 16px", borderBottom: "1px solid " + T.line, alignItems: "center" }}>
                    <div style={{ fontSize: 14, color: T.text, fontFamily: T.mono, display: "flex", alignItems: "center", gap: 6, overflow: "hidden", textOverflow: "ellipsis" }}>{u.user}{u.user === currentUser && <span style={{ fontSize: 10, color: T.dim }}>(você)</span>}</div>
                    <div style={{ overflow: "hidden" }}>
                      <div style={{ fontSize: 14, color: T.mut, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{u.name || "—"}</div>
                      {u.email && <div title={u.email} style={{ fontSize: 11, color: T.dim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>✉ {u.email}</div>}
                    </div>
                    <div>{roleBadge(u.role)}</div>
                    <div>{permCell(u)}</div>
                    <div style={{ fontSize: 13, color: expired(u.expiry) ? T.red : T.mut, fontFamily: T.mono }}>{fmtExp(u.expiry)}{expired(u.expiry) ? " ⚠" : ""}</div>
                    <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                      {(u.role !== "superadmin" || (isSuper && u.user === currentUser))
                        ? <Button variant="ghost" size="sm" onClick={() => openEdit(u)} style={{ padding: "5px 10px" }}>Editar</Button>
                        : <span title="Somente o próprio super admin altera esta conta" style={{ fontSize: 13, color: T.dim, padding: "5px 10px" }}>🔒</span>}
                      {u.user !== currentUser && u.role !== "superadmin" && <Button variant="danger" size="sm" onClick={() => remove(u)} style={{ padding: "5px 9px" }} title="Remover">×</Button>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <Pager info={pag} setPage={(n) => { setPagina(n); try { document.querySelector(".fh-page").scrollTop = 0; } catch (_) {} }} label={filtrosAtivos ? "usuários encontrados" : "usuários"} />
          </Card>
        )}

      {modal && (
        <Modal title={modal.mode === "create" ? "Novo usuário" : "Editar acesso — " + modal.user} onClose={() => setModal(null)} width={480}>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <Field label="Usuário (login)" hint={modal.mode === "edit" ? "O login não pode ser alterado." : "Letras minúsculas, números, ponto, hífen ou underscore."}>
              <Input value={modal.user} disabled={modal.mode === "edit"} onChange={e => setModal(m => ({ ...m, user: e.target.value }))} placeholder="ex: joao.silva" mono />
            </Field>
            <Field label="Nome">
              <Input value={modal.name} onChange={e => setModal(m => ({ ...m, name: e.target.value }))} placeholder="Nome do usuário" />
            </Field>
            <Field label="E-mail (opcional)" hint="Para futuros alertas e redefinição de senha.">
              <Input type="email" value={modal.email} onChange={e => setModal(m => ({ ...m, email: e.target.value }))} placeholder="ex: joao@email.com" />
            </Field>
            {modal.mode === "edit" && (
              <Field label="Senha atual" hint={modal.curPass ? "Visível para super admin e moderadores. Copie para repassar, ou defina uma nova abaixo." : "Definida antes deste recurso (não recuperável). Defina uma nova senha abaixo para poder visualizá-la depois."}>
                {modal.curPass ? (
                  <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                    <Input mono readOnly type={revealCur ? "text" : "password"} value={modal.curPass} style={{ flex: 1 }} />
                    <Button variant="ghost" size="sm" onClick={() => setRevealCur(v => !v)} style={{ whiteSpace: "nowrap" }}>{revealCur ? "Ocultar" : "Revelar"}</Button>
                    <Button variant="ghost" size="sm" onClick={() => { try { navigator.clipboard && navigator.clipboard.writeText(modal.curPass); } catch (_) {} }} style={{ whiteSpace: "nowrap" }}>Copiar</Button>
                  </div>
                ) : (
                  <div style={{ fontSize: 12.5, color: T.dim, fontFamily: T.mono }}>— não disponível —</div>
                )}
              </Field>
            )}
            <Field label={modal.mode === "create" ? "Senha" : "Nova senha"} hint={modal.mode === "edit" ? "Deixe em branco para manter a senha atual." : "Mínimo de 6 caracteres."}>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <Input type={revealNew ? "text" : "password"} value={modal.pass} onChange={e => setModal(m => ({ ...m, pass: e.target.value }))} placeholder="••••••••" style={{ flex: 1 }} mono={revealNew} />
                <Button variant="ghost" size="sm" onClick={() => setRevealNew(v => !v)} style={{ whiteSpace: "nowrap" }}>{revealNew ? "Ocultar" : "Ver"}</Button>
                <Button variant="ghost" size="sm" onClick={() => { setModal(m => ({ ...m, pass: genLegPass() })); setRevealNew(true); }} style={{ whiteSpace: "nowrap" }}>Gerar</Button>
              </div>
            </Field>
            <div style={{ display: "flex", gap: 12 }}>
              {showRoleField && (
                <Field label="Papel" style={{ flex: 1 }}>
                  <select className="fh-input" value={modal.role} onChange={e => setModal(m => ({ ...m, role: e.target.value }))} style={{ width: "100%" }}>
                    <option value="client">Cliente</option>
                    <option value="moderator">Moderador</option>
                  </select>
                </Field>
              )}
              <Field label="Acesso até (opcional)" style={{ flex: 1 }}>
                <Input type="date" value={modal.expiry} onChange={e => setModal(m => ({ ...m, expiry: e.target.value }))} />
              </Field>
            </div>

            {showPerms && (
              <Field label="Permissões de acesso" hint="Quais páginas este cliente pode acessar.">
                <div style={{ display: "flex", flexDirection: "column", gap: 9, marginTop: 2 }}>
                  {PAGE_CAPS.map(c => {
                    const on = modal.perms.includes(c);
                    return (
                      <label key={c} style={{ display: "flex", alignItems: "center", gap: 10, cursor: "pointer", fontSize: 13.5, color: on ? T.text : T.mut }}>
                        <input type="checkbox" checked={on} onChange={() => togglePerm(c)} style={{ accentColor: T.gold, width: 16, height: 16 }} />
                        {CAP_LABELS[c]}
                      </label>
                    );
                  })}
                </div>
              </Field>
            )}
            {modal.role === "moderator" && showRoleField && (
              <div style={{ fontSize: 12, color: T.dim }}>Moderadores têm acesso total: páginas, turma e gestão de usuários — só não alteram o super admin.</div>
            )}

            {formError && <div style={{ fontSize: 13, color: T.red }}>⚠ {formError}</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 4 }}>
              <Button variant="ghost" onClick={() => setModal(null)}>Cancelar</Button>
              <Button onClick={save} disabled={saving}>{saving ? "Salvando..." : (modal.mode === "create" ? "Cadastrar →" : "Salvar")}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ─── Interessados (pré-cadastros do "Mostrar interesse") ──────────────────────
function fmtTelefone(d) {
  const s = String(d || "").replace(/\D/g, "");
  if (s.length === 11) return `(${s.slice(0, 2)}) ${s.slice(2, 7)}-${s.slice(7)}`;
  if (s.length === 10) return `(${s.slice(0, 2)}) ${s.slice(2, 6)}-${s.slice(6)}`;
  return s || "—";
}
function InteressadosScreen({ session }) {
  const [leads, setLeads] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [modal, setModal] = useState(null);   // converter: { lead, user, role, expiry }
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState("");
  const [result, setResult] = useState(null); // credenciais geradas: { login, pass, name, email }
  const [copied, setCopied] = useState(false);

  const load = async () => {
    setLoading(true); setError("");
    try { const j = await api.get("/api/leads"); setLeads(j.leads || []); }
    catch (e) { setError(e.message); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const openConvert = (lead) => { setFormError(""); setModal({ lead, user: "", role: "client", expiry: "" }); };
  const convert = async () => {
    if (saving) return;
    setSaving(true); setFormError("");
    try {
      const m = modal;
      const j = await api.post("/api/leads", { action: "convert", id: m.lead.id, user: m.user.trim().toLowerCase(), role: m.role, expiry: m.expiry || null });
      setModal(null);
      setResult({ login: j.login, pass: j.pass, name: j.name, email: j.email });
      await load();
    } catch (e) { setFormError(e.message); }
    finally { setSaving(false); }
  };
  const descartar = async (lead) => {
    if (!(await confirmDialog({ title: `Descartar o interesse de ${lead.nome}?`, message: "Esta ação não pode ser desfeita.", confirmLabel: "Descartar", tone: "danger" }))) return;
    try { await api.post("/api/leads", { action: "delete", id: lead.id }); await load(); }
    catch (e) { setError(e.message); }
  };

  const msgFor = (r) => `Olá ${r.name}! Seu acesso ao ForceHub está pronto. 🚀\n\nAcesse: ${window.location.origin}\nUsuário: ${r.login}\nSenha: ${r.pass}\n\nRecomendamos trocar a senha após o primeiro acesso.`;
  const copyCreds = async (r) => {
    try { await navigator.clipboard.writeText(msgFor(r)); setCopied(true); setTimeout(() => setCopied(false), 1800); }
    catch (e) { setError("Não foi possível copiar automaticamente — selecione e copie o texto manualmente."); }
  };

  const COLS = "1.1fr 1.3fr 140px 104px 168px";

  return (
    <div className="fh-page" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <div style={{ fontSize: 14, color: T.dim }}>
        {leads.length} {leads.length === 1 ? "interessado aguardando" : "interessados aguardando"} · convertê-los cria o acesso com uma senha automática para você enviar.
      </div>
      {error && <Banner tone="red">{error}</Banner>}

      {loading ? <Loading label="Carregando interessados..." />
        : leads.length === 0 ? <EmptyState icon={<Icon name="userplus" size={40} />} title="Nenhum interessado no momento" desc='Quando alguém usar "Mostrar interesse" na tela de login, o pré-cadastro aparece aqui.' />
        : (
          <Card style={{ overflow: "hidden" }}>
            <div className="fh-scroll-x">
              <div style={{ minWidth: 720 }}>
                <div style={{ display: "grid", gridTemplateColumns: COLS, gap: 10, padding: "12px 16px", borderBottom: "1px solid " + T.line, background: T.panel2 }}>
                  {["NOME", "E-MAIL", "TELEFONE", "RECEBIDO", ""].map((h, i) => <div key={i} style={{ fontSize: 10, color: T.dim, letterSpacing: 0.4, textAlign: i === 4 ? "right" : "left" }}>{h}</div>)}
                </div>
                {leads.map(l => (
                  <div key={l.id} style={{ display: "grid", gridTemplateColumns: COLS, gap: 10, padding: "12px 16px", borderBottom: "1px solid " + T.line, alignItems: "center" }}>
                    <div style={{ fontSize: 14, color: T.text, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{l.nome}</div>
                    <div title={l.email} style={{ fontSize: 13, color: T.mut, fontFamily: T.mono, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{l.email}</div>
                    <div style={{ fontSize: 13, color: T.mut, fontFamily: T.mono }}>{fmtTelefone(l.telefone)}</div>
                    <div style={{ fontSize: 12, color: T.dim, fontFamily: T.mono }}>{l.createdAt ? dmy(l.createdAt) : "—"}</div>
                    <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                      <Button size="sm" onClick={() => openConvert(l)} style={{ padding: "5px 10px" }}>Converter →</Button>
                      <Button variant="ghost" size="sm" onClick={() => descartar(l)} title="Descartar" style={{ padding: "5px 9px", color: T.red, borderColor: T.red }}><Icon name="trash" size={14} /></Button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </Card>
        )}

      {/* Modal de conversão */}
      {modal && (
        <Modal title={"Converter interessado — " + modal.lead.nome} onClose={() => setModal(null)} width={460}>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ fontSize: 12.5, color: T.dim, background: T.inset, border: "1px solid " + T.line, borderRadius: 8, padding: "10px 12px" }}>
              ✉ {modal.lead.email} · ☎ {fmtTelefone(modal.lead.telefone)}
            </div>
            <Field label="Login (opcional)" hint="Em branco = geramos um a partir do nome. Letras minúsculas, números, . _ -">
              <Input value={modal.user} onChange={e => setModal(m => ({ ...m, user: e.target.value }))} placeholder="(gerado automaticamente)" mono />
            </Field>
            <div style={{ display: "flex", gap: 12 }}>
              <Field label="Papel" style={{ flex: 1 }}>
                <select className="fh-input" value={modal.role} onChange={e => setModal(m => ({ ...m, role: e.target.value }))} style={{ width: "100%" }}>
                  <option value="client">Cliente</option>
                  <option value="moderator">Moderador</option>
                </select>
              </Field>
              <Field label="Acesso até (opcional)" style={{ flex: 1 }}>
                <Input type="date" value={modal.expiry} onChange={e => setModal(m => ({ ...m, expiry: e.target.value }))} />
              </Field>
            </div>
            <div style={{ fontSize: 12, color: T.dim }}>A senha é gerada automaticamente e exibida no fim para você enviar ao cliente.</div>
            {formError && <div style={{ fontSize: 13, color: T.red }}>⚠ {formError}</div>}
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10, marginTop: 4 }}>
              <Button variant="ghost" onClick={() => setModal(null)}>Cancelar</Button>
              <Button onClick={convert} disabled={saving}>{saving ? "Criando..." : "Criar acesso →"}</Button>
            </div>
          </div>
        </Modal>
      )}

      {/* Credenciais geradas */}
      {result && (
        <Modal title="Acesso criado com sucesso" onClose={() => setResult(null)} width={460}>
          <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
            <div style={{ fontSize: 13.5, color: T.mut }}><b style={{ color: T.text }}>{result.name}</b> agora tem acesso ativo. Envie as credenciais abaixo — <b style={{ color: T.gold }}>a senha não será exibida novamente</b>.</div>
            <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "8px 12px", background: T.inset, border: "1px solid " + T.lineGold, borderRadius: 10, padding: "14px 16px", fontFamily: T.mono }}>
              <span style={{ fontSize: 12, color: T.dim }}>Usuário</span><span style={{ fontSize: 14, color: T.text, fontWeight: 700 }}>{result.login}</span>
              <span style={{ fontSize: 12, color: T.dim }}>Senha</span><span style={{ fontSize: 14, color: T.gold, fontWeight: 700, letterSpacing: 1 }}>{result.pass}</span>
            </div>
            <div style={{ fontSize: 12, color: T.dim, whiteSpace: "pre-wrap", background: T.panel2, border: "1px solid " + T.line, borderRadius: 8, padding: "10px 12px" }}>{msgFor(result)}</div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 10 }}>
              <Button variant={copied ? "gold" : "ghost"} onClick={() => copyCreds(result)}>{copied ? <><Icon name="check" size={14} /> Copiado!</> : <><Icon name="copy" size={14} /> Copiar mensagem</>}</Button>
              <Button onClick={() => setResult(null)}>Concluir</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

// ─── App ────────────────────────────────────────────────────────────────────────
// ─── Diário de Trades + Dashboard de Performance ──────────────────────────────
// Inspirado na planilha de mentoria: cada operação vira um "evento" medido em
// R-múltiplo (risco) e, quando há o valor de 1R em R$, também no financeiro.
// Fontes: registro manual (api/trades) + o que O Conselheiro registra
// (api/conselheiro) + (opcional) as posições da carteira (api/posicoes).
const ATIVOS_SUG = ["WIN", "WDO", "IND", "DOL", "PETR4", "VALE3", "BOVA11"];
const FONTE_LABEL = { manual: "✍️ Manual", conselheiro: "🤖 Conselheiro", carteira: "📋 Carteira" };
const FONTE_TONE = { manual: "gold", conselheiro: "purple", carteira: "blue" };
const DOW = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];

const toTime = (s) => {
  if (!s) return 0;
  const str = String(s).trim();
  const iso = str.includes("/") ? str.split("/").reverse().join("-") : str.slice(0, 10);
  const t = new Date(iso + "T00:00:00").getTime();
  return isNaN(t) ? 0 : t;
};
const ymOf = (t) => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0"); };
const fmtR = (v, dp = 2) => (v >= 0 ? "+" : "") + Number(v).toFixed(dp) + "R";
const fmtBRL = (v) => (v < 0 ? "−R$ " : "R$ ") + Math.abs(Number(v)).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dmy = (t) => new Date(t).toLocaleDateString("pt-BR");
const signTone = (v) => v > 0 ? T.green : v < 0 ? T.red : T.mut;
const TONE_COLOR = { gold: T.gold, green: T.green, red: T.red, blue: T.blue, mut: T.mut, purple: T.purple, text: T.text };
const tone = (t) => TONE_COLOR[t] || T.text;

// ─── Carteira -> Diário de Trades (linhas editáveis, com dedup) ──────────────
// Quando o usuário ativa "incluir carteira", cada posição ENCERRADA da carteira
// vira uma linha normal (editável) no Diário, marcada com ext="carteira:<posId>"
// para nunca duplicar. A visibilidade no Diário e no Dashboard segue o mesmo
// toggle (persistido por usuário). Preferência guardada no navegador.
const CART_EXT_PREFIX = "carteira:";
const isCartRow = (t) => typeof (t && t.ext) === "string" && t.ext.startsWith(CART_EXT_PREFIX);
const cartExtOf = (posId) => CART_EXT_PREFIX + posId;
const incluirCartKey = (u) => "fh:incluirCarteira:" + (u || "anon");
function getIncluirCarteira(u) { try { return localStorage.getItem(incluirCartKey(u)) === "1"; } catch (_) { return false; } }
function setIncluirCarteiraPref(u, v) { try { localStorage.setItem(incluirCartKey(u), v ? "1" : "0"); } catch (_) {} }
// Posições já exportadas ao Diário — para não re-adicionar uma linha que o
// usuário apagou de propósito (respeita a exclusão, além do dedup por ext).
const cartExportedKey = (u) => "fh:cartExportados:" + (u || "anon");
function getCartExported(u) { try { return new Set(JSON.parse(localStorage.getItem(cartExportedKey(u)) || "[]")); } catch (_) { return new Set(); } }
function addCartExported(u, ids) { try { const s = getCartExported(u); ids.forEach(i => s.add(i)); localStorage.setItem(cartExportedKey(u), JSON.stringify([...s])); } catch (_) {} }
// dd/mm/aaaa -> aaaa-mm-dd (formato que o diário exige).
const isoFromBR = (s) => { const m = /^(\d{2})\/(\d{2})\/(\d{4})/.exec(String(s || "")); return m ? `${m[3]}-${m[2]}-${m[1]}` : null; };

// Envia ao Diário (conta real) as posições encerradas ainda não exportadas.
// Idempotente: deduplica pela chave ext E por um registro local de exportadas
// (assim uma linha apagada de propósito não volta). Retorna o nº de linhas novas.
async function syncCarteiraToDiario(positions, uid) {
  const closed = (positions || []).filter(p => p && p.posId != null && p.resultado != null && (p.status === "FECHADA" || p.status === "ENCERRADA"));
  if (!closed.length) return 0;
  let cur;
  try { cur = await api.get("/api/trades?account=real"); } catch (_) { return 0; }
  const trades = Array.isArray(cur.trades) ? cur.trades : [];
  const valorR = cur.valorR || null;
  const seen = new Set(trades.map(t => t && t.ext).filter(Boolean));
  const exported = getCartExported(uid);
  let maxId = trades.reduce((m, t) => Math.max(m, Number(t && t.id) || 0), 0);
  const novos = [];
  const novosIds = [];
  for (const p of closed) {
    const ext = cartExtOf(p.posId);
    if (seen.has(ext) || exported.has(p.posId)) continue;
    const data = isoFromBR(p.dataSaida) || isoFromBR(p.dataEntrada);
    if (!data) continue;
    const riscoPct = Math.abs(tradeRisco(p));
    const r = riscoPct ? +(p.resultado / riscoPct).toFixed(3) : null;
    const fin = r != null && valorR ? +(r * valorR).toFixed(2) : null;
    const motivo = p.fechadoAuto ? (p.motivoFechamento === "alvo" ? "alvo automático" : "stop automático") : "encerrada manualmente";
    novos.push({
      id: ++maxId, data, ativo: (p.ticker || "").toUpperCase() || null, direcao: tradeDir(p),
      r, fin, setup: "Carteira" + (p.ai ? " · IA" : ""),
      notas: [p.nome, motivo, p.resultado != null ? (p.resultado >= 0 ? "+" : "") + p.resultado.toFixed(2) + "%" : null].filter(Boolean).join(" · "),
      ext,
    });
    seen.add(ext); novosIds.push(p.posId);
  }
  if (!novos.length) return 0;
  try {
    await api.post("/api/trades?account=real", { trades: [...trades, ...novos], valorR });
    addCartExported(uid, novosIds);
    return novos.length;
  } catch (_) { return 0; }
}

// Converte cada fonte num "evento" comum (R quando possível, e R$).
function buildEvents({ manual, valorR, diario, posicoes, includeCarteira }) {
  const ev = [];
  (manual || []).forEach(m => {
    let r = typeof m.r === "number" ? m.r : null;
    let fin = typeof m.fin === "number" ? m.fin : null;
    // Deriva o que faltar a partir do valor de 1R (ex.: trades importados do
    // Profit guardam só o resultado em R$; ganham R-múltiplo quando há valorR).
    if (r == null && fin != null && valorR) r = +(fin / valorR).toFixed(3);
    if (fin == null && r != null && valorR) fin = +(r * valorR).toFixed(2);
    const t = toTime(m.data);
    ev.push({ id: "m" + m.id, srcId: m.id, t, ym: ymOf(t), dia: new Date(t).getDay(), ativo: m.ativo || null, direcao: m.direcao || null, r, fin, setup: m.setup || "", notas: m.notas || "", fonte: "manual", cart: isCartRow(m) });
  });
  (diario || []).forEach((d, i) => {
    const fin = typeof d.resultado === "number" ? d.resultado : null;
    const r = fin != null && valorR ? +(fin / valorR).toFixed(3) : null;
    const t = toTime(d.data);
    ev.push({ id: "c" + i, srcIdx: i, t, ym: ymOf(t), dia: new Date(t).getDay(), ativo: null, direcao: null, r, fin, setup: "", notas: d.reflexao || d.dificuldade || "", fonte: "conselheiro" });
  });
  if (includeCarteira) {
    // Rede de segurança: conta as posições encerradas que AINDA não viraram linha
    // no Diário (ext "carteira:<posId>"). As já exportadas entram via `manual`,
    // então filtramos aqui para nunca somar duas vezes.
    const inDiary = new Set((manual || []).filter(isCartRow).map(m => m.ext));
    (posicoes || []).filter(p => p.resultado != null && p.status !== "ABERTA" && !inDiary.has(cartExtOf(p.posId))).forEach(p => {
      const riscoPct = Math.abs(tradeRisco(p));
      const r = riscoPct ? +(p.resultado / riscoPct).toFixed(3) : null;
      const fin = r != null && valorR ? +(r * valorR).toFixed(2) : null;
      const t = toTime(p.dataSaida || p.dataEntrada);
      ev.push({ id: "p" + p.posId, t, ym: ymOf(t), dia: new Date(t).getDay(), ativo: p.ticker || null, direcao: tradeDir(p), r, fin, setup: "", notas: "", fonte: "carteira" });
    });
  }
  return ev.sort((a, b) => a.t - b.t);
}


// Tabela de interpretação do SQN (System Quality Number) — como na planilha.
const SQN_BANDS = [
  { min: -Infinity, label: "Em construção", tone: "red", hint: "Foque em disciplina e gestão de risco — a consistência ainda vai aparecer." },
  { min: 1.0, label: "Razoável", tone: "gold", hint: "Já existe um edge; dá pra ganhar consistência." },
  { min: 1.6, label: "Bom", tone: "green", hint: "Sistema sólido e consistente." },
  { min: 2.5, label: "Muito bom", tone: "green", hint: "Resultados consistentes e lucrativos." },
  { min: 4.0, label: "Excelente", tone: "purple", hint: "Alta qualidade e confiabilidade." },
];
const sqnBand = (v) => SQN_BANDS.reduce((acc, b) => v >= b.min ? b : acc, SQN_BANDS[0]);

function computeStats(events) {
  const withR = events.filter(e => typeof e.r === "number" && !isNaN(e.r));
  const rs = withR.map(e => e.r);
  const n = rs.length;
  const sum = (a) => a.reduce((s, x) => s + x, 0);
  const gains = rs.filter(r => r > 0), losses = rs.filter(r => r < 0);
  const somaR = sum(rs);
  const decididos = gains.length + losses.length;
  const winRate = decididos ? gains.length / decididos : 0;
  const mediaGain = gains.length ? sum(gains) / gains.length : 0;
  const mediaLoss = losses.length ? sum(losses) / losses.length : 0;
  const payoff = mediaLoss !== 0 ? mediaGain / Math.abs(mediaLoss) : 0;
  const mean = n ? somaR / n : 0;
  const variance = n ? sum(rs.map(r => (r - mean) ** 2)) / n : 0;
  const std = Math.sqrt(variance);
  const sqn = std > 0 && n > 0 ? (mean / std) * Math.sqrt(n) : 0;
  let cum = 0, peak = 0, trough = 0, maxDD = 0, runUp = 0;
  const curveR = [0];
  withR.forEach(e => { cum += e.r; curveR.push(+cum.toFixed(3)); if (cum > peak) peak = cum; if (cum - peak < maxDD) maxDD = cum - peak; if (cum < trough) trough = cum; if (cum - trough > runUp) runUp = cum - trough; });
  const withFin = events.filter(e => typeof e.fin === "number" && !isNaN(e.fin));
  let cf = 0; const curveFin = [0];
  withFin.forEach(e => { cf += e.fin; curveFin.push(+cf.toFixed(2)); });
  let cw = 0, cl = 0, maxW = 0, maxL = 0, lastSign = 0;
  withR.forEach(e => { if (e.r > 0) { cw++; cl = 0; lastSign = 1; } else if (e.r < 0) { cl++; cw = 0; lastSign = -1; } maxW = Math.max(maxW, cw); maxL = Math.max(maxL, cl); });
  const curStreak = lastSign > 0 ? cw : lastSign < 0 ? cl : 0;
  const byMonth = {}; withR.forEach(e => { byMonth[e.ym] = (byMonth[e.ym] || 0) + e.r; });
  const grp = (key) => { const o = {}; withR.forEach(e => { const k = key(e) || "—"; (o[k] = o[k] || { n: 0, somaR: 0, w: 0 }); o[k].n++; o[k].somaR += e.r; if (e.r > 0) o[k].w++; }); return o; };
  return {
    n, gains: gains.length, losses: losses.length, winRate, somaR, somaFin: cf, hasFin: withFin.length > 0,
    mediaGain, mediaLoss, payoff, expectativa: mean, std, sqn, sqnBand: sqnBand(sqn),
    maxDD, runUp, maiorGain: n ? Math.max(...rs) : 0, maiorLoss: n ? Math.min(...rs) : 0,
    maxW, maxL, curStreak, lastSign, curveR, curveFin,
    byMonth, byAtivo: grp(e => e.ativo), byDir: grp(e => e.direcao), byDow: grp(e => DOW[e.dia]),
  };
}

// Curva de série acumulada (genérica) — reaproveita o visual da carteira.
function Curve({ points, title, sub, total, unit = "R", color }) {
  if (!points || points.length < 2) {
    return (
      <Card style={{ overflow: "hidden" }}>
        <div style={{ padding: "14px 18px", borderBottom: "1px solid " + T.line, background: T.panel2, fontSize: 15, fontWeight: 700, color: T.text }}>{title}</div>
        <div style={{ padding: 28, textAlign: "center", fontSize: 14, color: T.dim }}>Registre operações para ver a curva.</div>
      </Card>
    );
  }
  const W = 1000, H = 230, padL = 14, padR = 14, padT = 16, padB = 18;
  const col = color || ((total ?? points[points.length - 1]) >= 0 ? T.green : T.red);
  let minV = Math.min(0, ...points), maxV = Math.max(0, ...points);
  if (minV === maxV) { minV -= 1; maxV += 1; }
  const mg = (maxV - minV) * 0.08; minV -= mg; maxV += mg;
  const np = points.length;
  const x = (i) => padL + (i / (np - 1)) * (W - padL - padR);
  const y = (v) => padT + (1 - (v - minV) / (maxV - minV)) * (H - padT - padB);
  const line = points.map((p, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(p).toFixed(1)).join(" ");
  const area = "M" + x(0).toFixed(1) + " " + y(0).toFixed(1) + " " + points.map((p, i) => "L" + x(i).toFixed(1) + " " + y(p).toFixed(1)).join(" ") + " L" + x(np - 1).toFixed(1) + " " + y(0).toFixed(1) + " Z";
  const gid = "fh-cv-" + unit;
  return (
    <Card style={{ overflow: "hidden" }}>
      <div style={{ padding: "14px 18px", borderBottom: "1px solid " + T.line, background: T.panel2, display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <div style={{ fontSize: 15, fontWeight: 700, color: T.text }}>{title}</div>
        {sub && <div style={{ fontSize: 13, color: T.dim }}>{sub}</div>}
      </div>
      <div style={{ padding: 12 }}>
        <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", display: "block" }}>
          <defs><linearGradient id={gid} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={col} stopOpacity="0.22" /><stop offset="100%" stopColor={col} stopOpacity="0" /></linearGradient></defs>
          <line x1={padL} y1={y(0)} x2={W - padR} y2={y(0)} stroke={T.line} strokeWidth="1" strokeDasharray="4 4" />
          <path d={area} fill={`url(#${gid})`} />
          <path d={line} fill="none" stroke={col} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
          <circle cx={x(np - 1)} cy={y(points[np - 1])} r="4" fill={col} />
        </svg>
      </div>
    </Card>
  );
}

// Donut (rosca) — distribuição de uma métrica em segmentos coloridos.
function Donut({ title, segments, centerLabel, centerSub }) {
  const total = segments.reduce((s, x) => s + (x.value || 0), 0);
  if (!total) return null;
  const cx = 100, cy = 100, R = 78, r = 50;
  const segs = segments.filter(s => s.value > 0);
  let acc = 0;
  const arcs = segs.map(seg => {
    const frac = seg.value / total;
    const a0 = acc * 2 * Math.PI - Math.PI / 2; acc += frac;
    const a1 = acc * 2 * Math.PI - Math.PI / 2;
    const large = frac > 0.5 ? 1 : 0;
    const p = (rad, ang) => [cx + rad * Math.cos(ang), cy + rad * Math.sin(ang)];
    const [x0, y0] = p(R, a0), [x1, y1] = p(R, a1), [xi1, yi1] = p(r, a1), [xi0, yi0] = p(r, a0);
    const d = `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${R} ${R} 0 ${large} 1 ${x1.toFixed(1)} ${y1.toFixed(1)} L ${xi1.toFixed(1)} ${yi1.toFixed(1)} A ${r} ${r} 0 ${large} 0 ${xi0.toFixed(1)} ${yi0.toFixed(1)} Z`;
    return { d, ...seg, frac };
  });
  return (
    <Card style={{ overflow: "hidden" }}>
      <div style={{ padding: "12px 16px", borderBottom: "1px solid " + T.line, background: T.panel2, fontSize: 14, fontWeight: 700, color: T.text }}>{title}</div>
      <div style={{ display: "flex", gap: 16, padding: 16, alignItems: "center", flexWrap: "wrap" }}>
        <svg viewBox="0 0 200 200" style={{ width: 150, height: 150, flexShrink: 0 }}>
          {segs.length === 1
            ? <circle cx={cx} cy={cy} r={(R + r) / 2} fill="none" stroke={segs[0].color} strokeWidth={R - r} />
            : arcs.map((a, i) => <path key={i} d={a.d} fill={a.color} />)}
          {centerLabel != null && <text x={cx} y={cy - 2} textAnchor="middle" fontSize="30" fontWeight="800" fill={T.text} fontFamily={T.mono}>{centerLabel}</text>}
          {centerSub && <text x={cx} y={cy + 18} textAnchor="middle" fontSize="11" fill={T.dim}>{centerSub}</text>}
        </svg>
        <div style={{ display: "flex", flexDirection: "column", gap: 7, flex: 1, minWidth: 120 }}>
          {arcs.map((a, i) => (
            <div key={i} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 13, alignItems: "center" }}>
              <span style={{ display: "flex", alignItems: "center", gap: 7, color: T.mut }}><span style={{ width: 10, height: 10, borderRadius: 3, background: a.color, flexShrink: 0 }} />{a.label}</span>
              <span style={{ color: T.text, fontFamily: T.mono }}>{a.value} · {(a.frac * 100).toFixed(0)}%</span>
            </div>
          ))}
        </div>
      </div>
    </Card>
  );
}

// Barras horizontais (largura ∝ |valor|, cor pelo sinal). rows: [{label, value, meta}]
function BarsH({ title, rows }) {
  if (!rows || !rows.length) return null;
  const max = Math.max(1, ...rows.map(r => Math.abs(r.value)));
  return (
    <Card style={{ overflow: "hidden" }}>
      <div style={{ padding: "13px 18px", borderBottom: "1px solid " + T.line, background: T.panel2, fontSize: 15, fontWeight: 700, color: T.text }}>{title}</div>
      <div style={{ padding: "12px 18px", display: "flex", flexDirection: "column", gap: 9 }}>
        {rows.map((r, i) => (
          <div key={i} style={{ display: "grid", gridTemplateColumns: "minmax(110px, 150px) 1fr 70px", gap: 10, alignItems: "center" }}>
            <div style={{ fontSize: 12, color: T.mut, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{r.label}{r.meta && <span style={{ color: T.dim }}> · {r.meta}</span>}</div>
            <div style={{ height: 16, background: T.inset, borderRadius: 5, overflow: "hidden", position: "relative" }}>
              <div style={{ position: "absolute", top: 0, bottom: 0, left: 0, width: (Math.abs(r.value) / max) * 100 + "%", background: signTone(r.value), opacity: 0.8, borderRadius: 5 }} />
            </div>
            <div style={{ fontSize: 13, fontWeight: 700, color: signTone(r.value), fontFamily: T.mono, textAlign: "right" }}>{fmtR(r.value, 1)}</div>
          </div>
        ))}
      </div>
    </Card>
  );
}

// Mini-cartão de número usado na prévia de importação.
function ImpStat({ label, value, tone: tn = "text" }) {
  return (
    <div style={{ background: T.panel2, border: "1px solid " + T.line, borderRadius: 10, padding: "10px 12px" }}>
      <div style={{ fontSize: 10, color: T.dim, letterSpacing: 0.4, textTransform: "uppercase" }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 800, color: tone(tn), marginTop: 2, fontFamily: T.mono }}>{value}</div>
    </div>
  );
}

// ─── Seletor de conta (Real vs Simulador) ────────────────────────────────────
// Estado compartilhado (no App) entre Diário, Dashboard e Conselheiro, para que
// as três telas leiam/gravem sempre a mesma conta. Real = dourado, Simulador =
// azul, para o usuário sempre saber em qual conta está (evita importar errado).
const ACCOUNT_OPTS = [["real", "Conta Real"], ["sim", "Simulador"]];
export const ACCOUNT_LABEL = { real: "Conta Real", sim: "Simulador" };
function AccountToggle({ account, setAccount, size = "md" }) {
  const pad = size === "sm" ? "5px 12px" : "7px 16px";
  const fs = size === "sm" ? 12.5 : 13.5;
  return (
    <div style={{ display: "inline-flex", gap: 3, background: T.inset, border: "1px solid " + T.line, borderRadius: 9, padding: 3 }} role="tablist" aria-label="Conta">
      {ACCOUNT_OPTS.map(([k, label]) => {
        const on = account === k;
        const accent = k === "sim" ? T.blue : T.gold;
        return (
          <button key={k} type="button" role="tab" aria-selected={on} onClick={() => setAccount(k)}
            style={{
              padding: pad, fontSize: fs, fontWeight: 700, cursor: "pointer", borderRadius: 6, border: "none",
              fontFamily: T.sans, letterSpacing: 0.2, transition: "all .13s",
              background: on ? accent : "transparent", color: on ? "#0a0a0b" : T.mut,
            }}>
            {label}
          </button>
        );
      })}
    </div>
  );
}

// ─── Diário de Trades (registro) ──────────────────────────────────────────────
function TradesScreen({ session, account = "real", setAccount }) {
  const userId = session?.user;
  const [trades, setTrades] = useState([]);
  const [valorR, setValorR] = useState(null);
  const [diario, setDiario] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [editing, setEditing] = useState(null); // null | { kind:"manual", id } | { kind:"conselheiro", idx }
  const [page, setPage] = useState(1);
  const idRef = useRef(1);
  const today = new Date().toISOString().slice(0, 10);
  const baseForm = { data: today, ativo: "WIN", direcao: "COMPRA", unidade: "R", valor: "", setup: "", notas: "" };
  const [form, setForm] = useState(baseForm);
  const [vrInput, setVrInput] = useState("");
  const [vrStatus, setVrStatus] = useState(""); // "" | "saving" | "saved"
  const [importErr, setImportErr] = useState("");
  const [preview, setPreview] = useState(null); // { novos, dupes, invalid, abertas, total, sumFin, minD, maxD }
  const [loadFailed, setLoadFailed] = useState(false); // falha ao carregar a conta -> bloqueia escrita
  const [reloadKey, setReloadKey] = useState(0);
  const fileRef = useRef(null);

  // Recarrega ao trocar de conta. Limpa TODO o estado (inclusive os dados) para
  // nunca reter o diário de uma conta ao entrar na outra: se o GET falhar, o
  // estado fica vazio e a tela bloqueia a escrita (loadFailed) — assim uma falha
  // de carregamento nunca sobrescreve a conta selecionada com dados errados.
  useEffect(() => {
    let alive = true;
    setLoading(true); setErr(""); setImportErr(""); setLoadFailed(false);
    setEditing(null); setShowForm(false); setPreview(null); setPage(1);
    setTrades([]); setValorR(null); setVrInput(""); setDiario([]);
    (async () => {
      try {
        const j = await api.get("/api/trades?account=" + account);
        if (!alive) return;
        const t = (j.trades || []).map(x => ({ ...x, id: typeof x.id === "number" ? x.id : idRef.current++ }));
        t.forEach(x => { if (typeof x.id === "number" && x.id >= idRef.current) idRef.current = x.id + 1; });
        setTrades(t); setValorR(j.valorR || null); setVrInput(j.valorR ? String(j.valorR) : "");
      } catch (e) { if (alive) { setErr(e.message); setLoadFailed(true); } }
      try {
        const c = await api.get("/api/conselheiro?user=" + encodeURIComponent(userId || "anon") + "&account=" + account);
        if (alive && Array.isArray(c.diario)) setDiario(c.diario);
      } catch (e) {}
      if (alive) setLoading(false);
    })();
    return () => { alive = false; };
  }, [account, reloadKey]);

  const persist = async (nextTrades, nextValorR) => {
    const vr = nextValorR !== undefined ? nextValorR : valorR;
    setTrades(nextTrades); if (nextValorR !== undefined) setValorR(nextValorR);
    try { await api.post("/api/trades?account=" + account, { trades: nextTrades, valorR: vr }); return true; }
    catch (e) { setErr("Falha ao salvar: " + e.message); return false; }
  };
  const saveValorR = async () => {
    const v = parseFloat(String(vrInput).replace(",", "."));
    setVrStatus("saving");
    const ok = await persist(trades, v > 0 ? v : null);
    setVrStatus(ok ? "saved" : "");
    if (ok) setTimeout(() => setVrStatus(""), 1800);
  };
  const addTrade = async () => {
    const valor = parseFloat(String(form.valor).replace(",", "."));
    if (isNaN(valor)) { setErr("Informe o resultado da operação."); return; }
    setErr("");
    let r, fin;
    if (form.unidade === "R") { r = valor; fin = valorR ? +(valor * valorR).toFixed(2) : null; }
    else { fin = valor; r = valorR ? +(valor / valorR).toFixed(3) : null; }

    if (editing && editing.kind === "conselheiro") {
      // Edita a anotação do Conselheiro: só data, resultado (R$) e reflexão; os
      // demais campos não existem nesse registro. Reenvia o diário (api/conselheiro).
      const novo = diario.map((d, i) => i === editing.idx ? { ...d, data: form.data, resultado: fin, reflexao: (form.notas || "").trim() } : d);
      setDiario(novo);
      try { await api.post("/api/conselheiro?user=" + encodeURIComponent(userId || "anon") + "&account=" + account, { diario: novo }); }
      catch (e) { setErr("Falha ao salvar: " + e.message); return; }
    } else {
      const base = { data: form.data, ativo: (form.ativo || "").trim().toUpperCase() || null, direcao: form.direcao, r, fin, setup: (form.setup || "").trim(), notas: (form.notas || "").trim() };
      if (editing && editing.kind === "manual") {
        // Edição: preserva id e demais campos (ex.: ext de importação) do trade.
        persist(trades.map(t => t.id === editing.id ? { ...t, ...base } : t));
      } else {
        persist([...trades, { id: idRef.current++, ...base }]);
      }
    }
    setEditing(null);
    setForm({ ...baseForm, data: form.data, ativo: form.ativo, direcao: form.direcao, unidade: form.unidade });
    setShowForm(false);
  };
  // Abre o formulário preenchido para editar — trade manual (inclui importados)
  // ou anotação do Conselheiro (só data/resultado/reflexão).
  const openEdit = (e) => {
    setErr("");
    if (e.fonte === "manual") {
      const t = trades.find(x => x.id === e.srcId);
      if (!t) return;
      const emR = t.r != null; // mostra em R quando há R-múltiplo; senão em R$
      setEditing({ kind: "manual", id: t.id });
      setForm({
        data: t.data, ativo: t.ativo || "", direcao: t.direcao || "COMPRA",
        unidade: emR ? "R" : "R$", valor: emR ? String(t.r) : (t.fin != null ? String(t.fin) : ""),
        setup: t.setup || "", notas: t.notas || "",
      });
      setShowForm(true);
    } else if (e.fonte === "conselheiro" && typeof e.srcIdx === "number") {
      const d = diario[e.srcIdx] || {};
      const raw = String(d.data || "");
      const dataISO = raw.includes("/") ? raw.split("/").reverse().join("-") : raw.slice(0, 10);
      setEditing({ kind: "conselheiro", idx: e.srcIdx });
      setForm({
        data: dataISO, ativo: "", direcao: "COMPRA",
        unidade: "R$", valor: e.fin != null ? String(e.fin) : "",
        setup: "", notas: e.notas || "",
      });
      setShowForm(true);
    }
  };
  const closeForm = () => { setShowForm(false); setEditing(null); };
  const removeTrade = (id) => persist(trades.filter(t => t.id !== id));
  // Exclui uma entrada registrada pelo Conselheiro (reenvia o diário filtrado —
  // mesmo padrão de gravação usado na tela do Conselheiro).
  const removeConselheiro = async (idx) => {
    const novo = diario.filter((_, i) => i !== idx);
    setDiario(novo);
    try { await api.post("/api/conselheiro?user=" + encodeURIComponent(userId || "anon") + "&account=" + account, { diario: novo }); }
    catch (e) { setErr("Falha ao excluir: " + e.message); }
  };
  // Confirmação antes de remover, seja manual ou registro do Conselheiro.
  const askRemove = async (e) => {
    const desc = [e.ativo, e.fin != null ? fmtBRL(e.fin) : (e.r != null ? fmtR(e.r) : null), e.t ? dmy(e.t) : null].filter(Boolean).join(" · ");
    const extra = e.fonte === "conselheiro" ? "\n\nEsta operação foi registrada pelo Conselheiro; a anotação associada também será removida." : "";
    if (!(await confirmDialog({ title: "Excluir esta operação?", message: `${desc || "(sem detalhes)"}${extra}`, tone: "danger" }))) return;
    if (e.fonte === "manual") removeTrade(e.srcId);
    else if (e.fonte === "conselheiro") removeConselheiro(e.srcIdx);
  };

  // Importação do CSV do Profit: lê em latin-1, faz o parse e deduplica contra o
  // que já existe (pela chave `ext`) antes de mostrar a prévia para confirmação.
  const onFile = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = ""; // permite reimportar o mesmo arquivo depois
    if (!file) return;
    setImportErr(""); setPreview(null);
    if (file.size > 5 * 1024 * 1024) { setImportErr("Arquivo muito grande (máx. 5 MB)."); return; }
    try {
      const buf = await file.arrayBuffer();
      let text;
      // Detecta a codificação: os relatórios do Profit variam — o de "Operações"
      // costuma vir em latin-1/windows-1252; o "Relatório de Performance" vem em
      // UTF-8. Tenta UTF-8 estrito; se os bytes não forem UTF-8 válido, é latin-1.
      // (Ler UTF-8 como latin-1 corrompe acentos e quebra a detecção de colunas.)
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(buf); }
      catch (e2) { text = new TextDecoder("windows-1252").decode(buf); }
      const res = parseProfitCsv(text, valorR);
      if (res.error) { setImportErr(res.error); return; }
      const seen = new Set(trades.map(t => t.ext).filter(Boolean));
      const batch = new Set();
      const novos = [];
      let dupes = 0;
      for (const t of res.trades) {
        if (seen.has(t.ext) || batch.has(t.ext)) { dupes++; continue; }
        batch.add(t.ext); novos.push(t);
      }
      const sumFin = novos.reduce((s, t) => s + (t.fin || 0), 0);
      const ds = novos.map(t => t.data).sort();
      setPreview({ novos, dupes, invalid: res.invalid, abertas: res.abertas || 0, total: res.trades.length, sumFin, minD: ds[0], maxD: ds[ds.length - 1], resCol: res.resCol });
    } catch (err) { setImportErr("Falha ao ler o arquivo: " + err.message); }
  };
  const confirmImport = () => {
    if (!preview || !preview.novos.length) { setPreview(null); return; }
    const novos = preview.novos.map(t => ({ ...t, id: idRef.current++ }));
    persist([...trades, ...novos]);
    setPreview(null);
  };

  // Linhas vindas da Carteira (ext "carteira:") só aparecem no Diário quando o
  // toggle "incluir carteira" está ativo — mesma preferência usada no Dashboard.
  const mostrarCarteira = getIncluirCarteira(userId);
  const eventsManual = mostrarCarteira ? trades : (trades || []).filter(t => !isCartRow(t));
  const events = buildEvents({ manual: eventsManual, valorR, diario, posicoes: [], includeCarteira: false });
  const lista = [...events].sort((a, b) => b.t - a.t);
  const pg = pageInfo(lista, page, 10);

  const inp = (k) => ({ value: form[k], onChange: e => setForm(f => ({ ...f, [k]: e.target.value })) });

  if (loading) return <div style={{ padding: 40 }}><Loading label="Carregando seu diário..." /></div>;

  // Falha ao carregar a conta: não renderiza o diário (evita que uma escrita
  // grave dados vazios/errados na conta selecionada). Oferece trocar de conta
  // ou tentar de novo.
  if (loadFailed) return (
    <div className="fh-page" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {setAccount && <AccountToggle account={account} setAccount={setAccount} size="sm" />}
      <Banner tone="red">Não foi possível carregar o diário da <b>{ACCOUNT_LABEL[account]}</b>. Verifique a conexão e tente novamente.</Banner>
      <div><Button variant="ghost" onClick={() => setReloadKey(k => k + 1)}>Tentar novamente</Button></div>
    </div>
  );

  return (
    <div className="fh-page" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {err && <Banner tone="red">{err}</Banner>}

      {/* Configuração: valor de 1R + novo trade */}
      <Card style={{ padding: 18, display: "flex", flexWrap: "wrap", gap: 16, alignItems: "flex-end", justifyContent: "space-between" }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: T.text }}>Diário de Trades</div>
            {setAccount && <AccountToggle account={account} setAccount={setAccount} size="sm" />}
          </div>
          <div style={{ fontSize: 13, color: T.dim, marginTop: 6 }}>Registre cada operação em R-múltiplo (risco) ou em R$. O <b>Dashboard</b> calcula as estatísticas a partir daqui. Diário separado por conta — você está em <b style={{ color: account === "sim" ? T.blue : T.gold }}>{ACCOUNT_LABEL[account]}</b>.</div>
        </div>
        <div style={{ display: "flex", gap: 16, alignItems: "flex-end", flexWrap: "wrap" }}>
          <Field label="Valor de 1R (R$)">
            <div style={{ display: "flex", gap: 6 }}>
              <Input mono type="number" step="0.01" value={vrInput} onChange={e => { setVrInput(e.target.value); if (vrStatus) setVrStatus(""); }} placeholder="ex.: 250" style={{ width: 120 }} />
              <Button variant={vrStatus === "saved" ? "gold" : "ghost"} size="sm" onClick={saveValorR} disabled={vrStatus === "saving"} style={{ minWidth: 96, transition: "all .15s" }}>
                {vrStatus === "saving"
                  ? <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}><Spinner size={13} /> Salvando…</span>
                  : vrStatus === "saved"
                    ? <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}><Icon name="check" size={14} /> Salvo!</span>
                    : "Salvar"}
              </Button>
            </div>
          </Field>
          <input ref={fileRef} type="file" accept=".csv,text/csv" onChange={onFile} style={{ display: "none" }} />
          <Button variant="ghost" onClick={() => { setImportErr(""); fileRef.current && fileRef.current.click(); }} title="Importar o relatório de Operações exportado do Profit (.csv)"><Icon name="upload" size={14} /> Importar Profit</Button>
          <Button variant="gold" onClick={() => { setErr(""); if (showForm) { closeForm(); } else { setEditing(null); setForm(f => ({ ...baseForm, data: f.data, ativo: f.ativo, direcao: f.direcao, unidade: f.unidade })); setShowForm(true); } }}>{showForm ? "× Fechar" : "+ Novo trade"}</Button>
        </div>
      </Card>

      {importErr && <Banner tone="red">{importErr}</Banner>}

      {/* Prévia da importação do Profit */}
      {preview && (
        <Card style={{ padding: 18, display: "flex", flexDirection: "column", gap: 14, border: "1px solid " + T.lineGold }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: T.gold, display: "flex", alignItems: "center", gap: 7 }}><Icon name="upload" size={15} /> Importar do Profit</div>
            <Button variant="ghost" size="sm" onClick={() => setPreview(null)} style={{ padding: "4px 10px" }}>×</Button>
          </div>
          <Banner tone={account === "sim" ? "blue" : "gold"}>Importando para a <b>{ACCOUNT_LABEL[account]}</b>. As operações vão para a conta selecionada — confira antes de confirmar.</Banner>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 10 }}>
            <ImpStat label="No arquivo" value={preview.total} />
            <ImpStat label="Novas" value={preview.novos.length} tone={preview.novos.length ? "green" : "mut"} />
            <ImpStat label="Já existentes" value={preview.dupes} tone="mut" />
            <ImpStat label="Ignoradas" value={preview.invalid} tone={preview.invalid ? "gold" : "mut"} />
          </div>
          {preview.novos.length > 0 && (
            <div style={{ fontSize: 13, color: T.mut }}>
              Período {preview.minD ? preview.minD.split("-").reverse().join("/") : "—"} a {preview.maxD ? preview.maxD.split("-").reverse().join("/") : "—"} · Resultado somado{" "}
              <b style={{ color: signTone(preview.sumFin) }}>{fmtBRL(preview.sumFin)}</b>
            </div>
          )}
          {preview.abertas > 0 && <div style={{ fontSize: 12, color: T.dim }}>{preview.abertas === 1 ? "1 posição ainda aberta no arquivo ficou" : `${preview.abertas} posições ainda abertas no arquivo ficaram`} de fora — o resultado dela é provisório. Importe de novo depois de zerar e ela entra com o valor final.</div>}
          {preview.resCol && <div style={{ fontSize: 12, color: T.dim }}>Coluna de resultado (R$) detectada: <b style={{ color: T.mut }}>{preview.resCol}</b> — confira se é o valor financeiro, não os pontos.</div>}
          {!valorR && preview.novos.length > 0 && <Banner tone="gold">Defina o <b>valor de 1R</b> acima para que estas operações entrem nas estatísticas do Dashboard (o resultado em R$ já fica registrado).</Banner>}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Button variant="ghost" size="sm" onClick={() => setPreview(null)}>Cancelar</Button>
            <Button size="sm" disabled={!preview.novos.length} onClick={confirmImport}>{preview.novos.length ? `Importar ${preview.novos.length} ${preview.novos.length === 1 ? "operação" : "operações"}` : "Nada novo para importar"}</Button>
          </div>
        </Card>
      )}

      {!valorR && <Banner tone="gold">Defina o <b>valor de 1R em R$</b> para converter automaticamente entre R-múltiplo e financeiro (e habilitar todas as estatísticas).</Banner>}

      {/* Formulário */}
      {showForm && (
        <Card style={{ padding: 18, display: "flex", flexDirection: "column", gap: 14 }}>
          <div style={{ fontSize: 14, fontWeight: 700, color: editing ? T.gold : T.text }}>{editing ? (editing.kind === "conselheiro" ? "Editar anotação do Conselheiro" : "Editar operação") : "Nova operação"}</div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
            <Field label="Data"><Input type="date" {...inp("data")} /></Field>
            {editing?.kind !== "conselheiro" && <>
            <Field label="Ativo">
              <Input list="fh-ativos" {...inp("ativo")} placeholder="WIN" />
              <datalist id="fh-ativos">{ATIVOS_SUG.map(a => <option key={a} value={a} />)}</datalist>
            </Field>
            <Field label="Direção">
              <div style={{ display: "flex", gap: 6 }}>
                {["COMPRA", "VENDA"].map(d => (
                  <button key={d} className="fh-btn" onClick={() => setForm(f => ({ ...f, direcao: d }))}
                    style={{ flex: 1, padding: "9px 0", borderRadius: 8, fontSize: 13, fontWeight: 700, border: "1px solid " + (form.direcao === d ? (d === "VENDA" ? T.red : T.green) : T.line), background: form.direcao === d ? (d === "VENDA" ? T.red : T.green) + "1a" : "transparent", color: form.direcao === d ? (d === "VENDA" ? T.red : T.green) : T.mut }}>
                    {d === "VENDA" ? "▼ Venda" : "▲ Compra"}
                  </button>
                ))}
              </div>
            </Field>
            </>}
            <Field label="Resultado">
              <div style={{ display: "flex", gap: 6 }}>
                <Input mono type="number" step="0.01" {...inp("valor")} placeholder={form.unidade === "R" ? "ex.: 1.5 ou -1" : "ex.: 375 ou -250"} style={{ flex: 1 }} />
                <button className="fh-btn" onClick={() => setForm(f => ({ ...f, unidade: f.unidade === "R" ? "R$" : "R" }))}
                  style={{ width: 48, borderRadius: 8, fontSize: 13, fontWeight: 700, border: "1px solid " + T.lineGold, background: T.goldSoft, color: T.gold }}>{form.unidade}</button>
              </div>
            </Field>
            {editing?.kind !== "conselheiro" && <Field label="Setup / estratégia"><Input {...inp("setup")} placeholder="ex.: rompimento, pullback" /></Field>}
            <Field label={editing?.kind === "conselheiro" ? "Reflexão / nota" : "Notas"}><Input {...inp("notas")} placeholder="opcional" /></Field>
          </div>
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Button variant="ghost" size="sm" onClick={closeForm}>Cancelar</Button>
            <Button size="sm" onClick={addTrade}>{editing ? "Salvar alterações" : "Registrar operação"}</Button>
          </div>
        </Card>
      )}

      {/* Lista */}
      <Card style={{ overflow: "hidden" }}>
        <div style={{ padding: "13px 18px", borderBottom: "1px solid " + T.line, background: T.panel2, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: T.text }}>Operações ({lista.length})</div>
          <div style={{ fontSize: 12, color: T.dim }}>manual + registradas pelo Conselheiro</div>
        </div>
        {lista.length === 0
          ? <div style={{ padding: 28, textAlign: "center", fontSize: 14, color: T.dim }}>Nenhuma operação ainda. Clique em <b>+ Novo trade</b> para começar.</div>
          : (
            <div className="fh-scroll-x">
              <div style={{ minWidth: 748 }}>
                <div style={{ display: "grid", gridTemplateColumns: "92px 110px 1fr 90px 100px 76px", gap: 8, padding: "8px 16px", fontSize: 10, color: T.dim, letterSpacing: 0.4, borderBottom: "1px solid " + T.line }}>
                  <div>DATA</div><div>ORIGEM</div><div>ATIVO / SETUP</div><div style={{ textAlign: "right" }}>R</div><div style={{ textAlign: "right" }}>R$</div><div style={{ position: "sticky", right: 0, background: T.panel }}></div>
                </div>
                {pg.slice.map(e => (
                  <div key={e.id} style={{ display: "grid", gridTemplateColumns: "92px 110px 1fr 90px 100px 76px", gap: 8, padding: "11px 16px", borderBottom: "1px solid " + T.line, alignItems: "center", fontFamily: T.mono }}>
                    <div style={{ fontSize: 12, color: T.mut }}>{e.t ? dmy(e.t) : "—"}</div>
                    <div><Badge tone={e.cart ? FONTE_TONE.carteira : FONTE_TONE[e.fonte]}>{e.cart ? FONTE_LABEL.carteira : FONTE_LABEL[e.fonte]}</Badge></div>
                    <div style={{ fontFamily: T.sans }}>
                      <span style={{ fontSize: 13, fontWeight: 700, color: T.gold }}>{e.ativo || "—"}</span>
                      {e.direcao && <span style={{ fontSize: 10, marginLeft: 6, color: e.direcao === "VENDA" ? T.red : T.green, fontWeight: 700 }}>{e.direcao === "VENDA" ? "▼" : "▲"}</span>}
                      {(e.setup || e.notas) && <div style={{ fontSize: 11, color: T.dim, marginTop: 2 }}>{e.setup || e.notas}</div>}
                    </div>
                    <div style={{ textAlign: "right", fontSize: 14, fontWeight: 700, color: e.r == null ? T.dim : signTone(e.r) }}>{e.r == null ? "—" : fmtR(e.r)}</div>
                    <div style={{ textAlign: "right", fontSize: 13, color: e.fin == null ? T.dim : signTone(e.fin) }}>{e.fin == null ? "—" : fmtBRL(e.fin)}</div>
                    <div style={{ position: "sticky", right: 0, background: T.panel, display: "flex", justifyContent: "flex-end", gap: 5 }}>
                      {(e.fonte === "manual" || e.fonte === "conselheiro")
                        ? <>
                            <button className="fh-btn" onClick={() => openEdit(e)} title="Editar operação" style={{ background: "transparent", border: "1px solid " + T.line, color: T.gold, borderRadius: 8, width: 30, height: 30, display: "inline-flex", alignItems: "center", justifyContent: "center" }}><Icon name="edit" size={14} /></button>
                            <button className="fh-btn" onClick={() => askRemove(e)} title="Excluir operação" style={{ background: "transparent", border: "1px solid " + T.line, color: T.red, borderRadius: 8, width: 30, height: 30, display: "inline-flex", alignItems: "center", justifyContent: "center" }}><Icon name="trash" size={15} /></button>
                          </>
                        : <span title="Registrado automaticamente" style={{ fontSize: 14, color: T.dim }}>🔒</span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        <Pager info={pg} setPage={setPage} label="operações" />
      </Card>
    </div>
  );
}

// ─── Dashboard de Performance ─────────────────────────────────────────────────
// targetUser/onBack: quando vem do painel da Turma, mostra o dashboard de um
// aluno (staff pode ler qualquer usuário no backend) com botão de voltar.
const PERIODOS = [["tudo", "Tudo"], ["30d", "30 dias"], ["90d", "90 dias"], ["ano", "Este ano"]];
function DashboardScreen({ session, targetUser, targetName, onBack, account = "real", setAccount }) {
  const uid = targetUser || session?.user;
  // Drill-down do aluno (painel da Turma) é sempre conta real; o dashboard
  // próprio segue a conta selecionada. A carteira (posições) é dinheiro real,
  // então só entra na conta real.
  const acc = targetUser ? "real" : account;
  const ownDash = !targetUser && !!setAccount;
  const [trades, setTrades] = useState([]);
  const [valorR, setValorR] = useState(null);
  const [diario, setDiario] = useState([]);
  const [posicoes, setPosicoes] = useState([]);
  const [includeCarteira, setIncludeCarteira] = useState(() => getIncluirCarteira(uid));
  const [periodo, setPeriodo] = useState("tudo");
  const [ativoF, setAtivoF] = useState("todos");
  const [curveUnit, setCurveUnit] = useState("R");
  const [loading, setLoading] = useState(true);
  const [ai, setAi] = useState(""); const [aiLoading, setAiLoading] = useState(false); const [aiErr, setAiErr] = useState("");

  useEffect(() => {
    let alive = true;
    setLoading(true); setAi(""); setAiErr(""); setAtivoF("todos");
    (async () => {
      const q = "?user=" + encodeURIComponent(uid || "anon") + "&account=" + acc;
      try { const j = await api.get("/api/trades" + q); if (alive) { setTrades(j.trades || []); setValorR(j.valorR || null); } } catch (e) {}
      try { const c = await api.get("/api/conselheiro" + q); if (alive && Array.isArray(c.diario)) setDiario(c.diario); } catch (e) {}
      // Posições/carteira são reais: só carrega na conta real (evita mostrar
      // posições reais dentro do simulador).
      if (acc === "real") {
        try { const p = await api.get("/api/posicoes?user=" + encodeURIComponent(uid || "anon")); if (alive && Array.isArray(p.posicoes)) setPosicoes(p.posicoes); } catch (e) {}
      } else if (alive) { setPosicoes([]); setIncludeCarteira(false); }
      if (alive) setLoading(false);
    })();
    return () => { alive = false; };
  }, [uid, acc]);

  // Carteira só na conta real. Com o toggle ON, as encerradas contam via Diário
  // (linhas "carteira:") mais as ainda não exportadas (dedup em buildEvents);
  // com OFF, filtramos essas linhas para não contarem no Dashboard.
  const cartOn = acc === "real" && includeCarteira;
  const manualEv = cartOn ? trades : (trades || []).filter(t => !isCartRow(t));
  const allEvents = buildEvents({ manual: manualEv, valorR, diario, posicoes: cartOn ? posicoes : [], includeCarteira: cartOn });
  const ativosDisp = Array.from(new Set(allEvents.map(e => e.ativo).filter(Boolean))).sort();
  // Meses de todas as operações (não só das do ativo filtrado): trocar de ativo
  // não deve encolher o seletor. t = 0 é data ilegível, fica fora.
  const mesesDisp = mesesDe(allEvents.filter(e => e.t).map(e => e.ym));
  const cutoff = periodo === "30d" ? Date.now() - 30 * 864e5 : periodo === "90d" ? Date.now() - 90 * 864e5 : periodo === "ano" ? new Date(new Date().getFullYear(), 0, 1).getTime() : 0;
  const noPeriodo = (e) => ehMes(periodo) ? e.ym === periodo : (!cutoff || e.t >= cutoff);
  const events = allEvents.filter(e => noPeriodo(e) && (ativoF === "todos" || e.ativo === ativoF));
  const periodoLabel = ehMes(periodo) ? rotuloMes(periodo) : (PERIODOS.find(p => p[0] === periodo) || [])[1] || "Tudo";
  const s = computeStats(events);

  const analisar = async () => {
    if (!s.n) return;
    setAiLoading(true); setAiErr(""); setAi("");
    try {
      const top = (o) => Object.entries(o).sort((a, b) => b[1].somaR - a[1].somaR).map(([k, v]) => `${k}: ${v.somaR.toFixed(1)}R (${v.n} ops, ${((v.w / v.n) * 100).toFixed(0)}% acerto)`).join("; ");
      const resumo = [
        `Período analisado: ${periodoLabel}${ativoF !== "todos" ? " · só " + ativoF : ""}`,
        `Operações: ${s.n} (${s.gains} gain / ${s.losses} loss)`,
        `Taxa de acerto: ${(s.winRate * 100).toFixed(1)}%`,
        `R acumulado: ${s.somaR.toFixed(2)}R`,
        `Expectativa por trade: ${s.expectativa.toFixed(3)}R`,
        `Payoff (média gain / média loss): ${s.payoff.toFixed(2)} (média gain ${s.mediaGain.toFixed(2)}R, média loss ${s.mediaLoss.toFixed(2)}R)`,
        `SQN: ${s.sqn.toFixed(2)} (${s.sqnBand.label})`,
        `Max drawdown: ${s.maxDD.toFixed(2)}R | Run-up: ${s.runUp.toFixed(2)}R`,
        `Maior sequência de loss: ${s.maxL} | de gain: ${s.maxW}`,
        `Por ativo: ${top(s.byAtivo) || "—"}`,
        `Por direção: ${top(s.byDir) || "—"}`,
      ].join("\n");
      const data = await callAI({
        system: "Você é O Conselheiro, coach de trading na B3, direto, técnico e empático — de trader para trader. Analise as estatísticas de performance e responda em português com: (1) um diagnóstico curto, (2) pontos fortes, (3) pontos de atenção e (4) 2 a 3 recomendações práticas. Use os conceitos de R-múltiplo, payoff, expectativa matemática e SQN. Não use tabelas; use parágrafos curtos e bullets com '-'.",
        messages: [{ role: "user", content: (targetName ? "Estatísticas do aluno " + targetName + " (analise para o mentor):\n" : "Minhas estatísticas de trading:\n") + "Conta: " + ACCOUNT_LABEL[acc] + (acc === "sim" ? " (simulador — operações de treino, sem risco real; considere isso no tom)" : "") + "\n" + resumo }],
        max_tokens: 1100,
      });
      const txt = (data.content || []).filter(b => b.type === "text").map(b => b.text).join("").trim();
      setAi(txt || "A IA não retornou análise. Tente novamente.");
    } catch (e) { setAiErr(e.message); }
    setAiLoading(false);
  };

  if (loading) return <div style={{ padding: 40 }}><Loading label="Calculando as estatísticas..." /></div>;

  if (!allEvents.length) {
    return (
      <div className="fh-page" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        {ownDash && (
          <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <AccountToggle account={account} setAccount={setAccount} size="sm" />
            <span style={{ fontSize: 13, color: T.dim }}>Performance da <b style={{ color: account === "sim" ? T.blue : T.gold }}>{ACCOUNT_LABEL[account]}</b></span>
          </div>
        )}
        {onBack && <Button variant="ghost" size="sm" onClick={onBack} style={{ marginBottom: 14 }}>← Voltar à turma</Button>}
        <EmptyState icon="📊" title={targetName ? targetName + " ainda não tem operações" : (account === "sim" ? "Simulador sem operações ainda" : "Sem dados ainda")}
          desc={targetName ? "Este aluno ainda não registrou trades (nem o Conselheiro registrou para ele)." : "Registre operações em Meus Trades (ou deixe O Conselheiro registrar) para ver seu dashboard de performance."} />
      </div>
    );
  }

  const months = Object.keys(s.byMonth).sort();
  const mLabel = (ym) => { const [y, mm] = ym.split("-"); return ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"][+mm - 1] + "/" + y.slice(2); };

  const chip = (active) => ({ padding: "6px 12px", borderRadius: 8, fontSize: 12, fontWeight: 600, border: "1px solid " + (active ? T.lineGold : T.line), background: active ? T.goldSoft : "transparent", color: active ? T.gold : T.mut });

  return (
    <div className="fh-page" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {ownDash && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <AccountToggle account={account} setAccount={setAccount} size="sm" />
          <span style={{ fontSize: 13, color: T.dim }}>Performance da <b style={{ color: account === "sim" ? T.blue : T.gold }}>{ACCOUNT_LABEL[account]}</b></span>
        </div>
      )}
      {targetName && (
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <Button variant="ghost" size="sm" onClick={onBack}>← Voltar à turma</Button>
          <div style={{ fontSize: 16, fontWeight: 700, color: T.text }}>{targetName} <span style={{ fontSize: 13, color: T.dim, fontFamily: T.mono }}>· {uid}</span></div>
        </div>
      )}

      {/* Fontes + filtros */}
      <Card style={{ padding: "14px 18px", display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
          <div style={{ fontSize: 13, color: T.dim }}>Base: <b style={{ color: T.text }}>{s.n}</b> operações · manual + Conselheiro{acc === "real" && includeCarteira ? " + carteira" : ""}</div>
          {acc === "real" && (
            <button className="fh-btn" onClick={() => setIncludeCarteira(v => { const nv = !v; if (ownDash) setIncluirCarteiraPref(uid, nv); return nv; })}
              style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 14px", borderRadius: 8, fontSize: 13, fontWeight: 600, border: "1px solid " + (includeCarteira ? T.lineGold : T.line), background: includeCarteira ? T.goldSoft : "transparent", color: includeCarteira ? T.gold : T.mut }}>
              <span style={{ width: 30, height: 16, borderRadius: 10, background: includeCarteira ? T.gold : T.line, position: "relative", transition: "all .15s" }}>
                <span style={{ position: "absolute", top: 2, left: includeCarteira ? 16 : 2, width: 12, height: 12, borderRadius: "50%", background: "#0a0a0b", transition: "all .15s" }} />
              </span>
              Incluir operações da Carteira
            </button>
          )}
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", borderTop: "1px solid " + T.line, paddingTop: 12 }}>
          <span style={{ fontSize: 11, color: T.dim, letterSpacing: 0.4 }}>PERÍODO</span>
          {PERIODOS.map(([k, l]) => <button key={k} className="fh-btn" onClick={() => setPeriodo(k)} style={chip(periodo === k)}>{l}</button>)}
          <MesSelect meses={mesesDisp} value={periodo} onChange={setPeriodo} />
          {ativosDisp.length > 0 && <>
            <span style={{ fontSize: 11, color: T.dim, letterSpacing: 0.4, marginLeft: 8 }}>ATIVO</span>
            <button className="fh-btn" onClick={() => setAtivoF("todos")} style={chip(ativoF === "todos")}>Todos</button>
            {ativosDisp.map(a => <button key={a} className="fh-btn" onClick={() => setAtivoF(a)} style={chip(ativoF === a)}>{a}</button>)}
          </>}
        </div>
      </Card>

      {s.n === 0 && <Banner tone="gold">Nenhuma operação no filtro selecionado.</Banner>}

      {/* KPIs principais */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
        <Stat label="Operações" value={s.n} />
        <Stat label="Taxa de acerto" value={(s.winRate * 100).toFixed(1) + "%"} tone={s.winRate >= 0.5 ? "green" : "gold"} />
        <Stat label="R acumulado" value={fmtR(s.somaR)} tone={s.somaR >= 0 ? "green" : "red"} />
        {s.hasFin && <Stat label="Resultado R$" value={fmtBRL(s.somaFin)} tone={s.somaFin >= 0 ? "green" : "red"} />}
        <Stat label="Payoff" value={s.payoff.toFixed(2)} tone={s.payoff >= 1 ? "green" : "red"} />
        <Stat label="Expectativa / trade" value={fmtR(s.expectativa, 3)} tone={s.expectativa >= 0 ? "green" : "red"} />
      </div>

      {/* SQN destacado */}
      <Card style={{ padding: 18, display: "flex", alignItems: "center", gap: 18, flexWrap: "wrap", borderColor: T.lineGold }}>
        <div style={{ minWidth: 120 }}>
          <div style={{ fontSize: 11, color: T.mut, letterSpacing: 0.5, textTransform: "uppercase" }}>SQN</div>
          <div style={{ fontSize: 38, fontWeight: 800, color: tone(s.sqnBand.tone), fontFamily: T.mono, lineHeight: 1.1 }}>{s.sqn.toFixed(2)}</div>
        </div>
        <div style={{ flex: 1, minWidth: 220 }}>
          <Badge tone={s.sqnBand.tone} style={{ fontSize: 12 }}>{s.sqnBand.label}</Badge>
          <div style={{ fontSize: 13, color: T.mut, marginTop: 8 }}>{s.sqnBand.hint}</div>
          <div style={{ fontSize: 11, color: T.dim, marginTop: 6 }}>System Quality Number — qualidade e consistência do sistema (expectativa ÷ desvio-padrão × √nº de trades).</div>
        </div>
      </Card>

      {/* Secundários */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 12 }}>
        <Stat label="Média gain" value={fmtR(s.mediaGain)} tone="green" />
        <Stat label="Média loss" value={fmtR(s.mediaLoss)} tone="red" />
        <Stat label="Max drawdown" value={fmtR(s.maxDD)} tone="red" />
        <Stat label="Run-up" value={fmtR(s.runUp)} tone="green" />
        <Stat label="Maior gain / loss" value={fmtR(s.maiorGain, 1) + " / " + fmtR(s.maiorLoss, 1)} />
        <Stat label="Sequências (G/L)" value={s.maxW + " / " + s.maxL} tone="mut" />
      </div>

      {/* Curva de capital — única, com seletor R / R$ */}
      {(() => {
        const emRS = curveUnit === "R$" && s.hasFin;
        const total = emRS ? s.somaFin : s.somaR;
        return (
          <Curve points={emRS ? s.curveFin : s.curveR} title="Curva de capital" total={total} unit={emRS ? "BRL" : "R"}
            sub={<span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
              {s.hasFin && [["R", "R"], ["R$", "R$"]].map(([k, l]) => <button key={k} className="fh-btn" onClick={() => setCurveUnit(k)} style={chip(curveUnit === k)}>{l}</button>)}
              <span style={{ marginLeft: 4 }}>acumulado <b style={{ color: signTone(total), fontFamily: T.mono }}>{emRS ? fmtBRL(s.somaFin) : fmtR(s.somaR)}</b></span>
            </span>} />
        );
      })()}

      {/* Distribuição (donuts) */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))", gap: 12 }}>
        <Donut title="Acertos × Erros" segments={[{ label: "Gains", value: s.gains, color: T.green }, { label: "Loss", value: s.losses, color: T.red }]} centerLabel={(s.winRate * 100).toFixed(0) + "%"} centerSub="acerto" />
        {(() => {
          const palette = [T.gold, T.green, T.blue, T.purple, T.red, "#f59e0b", "#22d3ee"];
          const segs = Object.entries(s.byAtivo).filter(([k]) => k !== "—").sort((a, b) => b[1].n - a[1].n).map(([k, v], i) => ({ label: k, value: v.n, color: palette[i % palette.length] }));
          return segs.length ? <Donut title="Operações por ativo" segments={segs} centerLabel={s.n} centerSub="ops" /> : null;
        })()}
      </div>

      {/* Resultado por mês (barras) */}
      <BarsH title="Resultado por mês (R)" rows={months.map(m => ({ label: mLabel(m), value: s.byMonth[m] }))} />

      {/* Quebras (barras) */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 12 }}>
        {[["R por ativo", s.byAtivo], ["R por direção", s.byDir], ["R por dia da semana", s.byDow]].map(([title, obj]) => (
          <BarsH key={title} title={title} rows={Object.entries(obj).sort((a, b) => b[1].somaR - a[1].somaR).map(([k, v]) => ({ label: k, value: v.somaR, meta: `${v.n} ops · ${((v.w / v.n) * 100).toFixed(0)}%` }))} />
        ))}
      </div>

      {/* Análise com IA */}
      <Card style={{ overflow: "hidden" }}>
        <div style={{ padding: "13px 18px", borderBottom: "1px solid " + T.line, background: T.panel2, display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: T.text, display: "flex", alignItems: "center", gap: 8 }}><Icon name="conselheiro" size={16} /> O Conselheiro analisa sua performance</div>
          <Button variant="gold" size="sm" onClick={analisar} disabled={aiLoading}>{aiLoading ? "⟳ Analisando..." : ai ? "↻ Analisar de novo" : "Analisar com IA"}</Button>
        </div>
        <div style={{ padding: "16px 18px" }}>
          {aiErr && <Banner tone="red">{aiErr}</Banner>}
          {!ai && !aiLoading && !aiErr && <div style={{ fontSize: 14, color: T.dim }}>Clique em <b>Analisar com IA</b> para receber um diagnóstico do seu sistema com base nas estatísticas acima.</div>}
          {aiLoading && <div style={{ display: "flex", justifyContent: "center", padding: 16 }}><Dots /></div>}
          {ai && <div style={{ fontSize: 14, color: T.text, lineHeight: 1.65, whiteSpace: "pre-wrap" }}>{ai}</div>}
        </div>
      </Card>
    </div>
  );
}

// ─── Painel da Turma (consolidado do mentor — staff) ──────────────────────────
const RANK_KEYS = [["somaR", "R acumulado"], ["winRate", "Acerto"], ["sqn", "SQN"], ["payoff", "Payoff"]];
const RANK_PERIODS = [["hoje", "Hoje"], ["7d", "7 dias"], ["30d", "30 dias"], ["90d", "90 dias"], ["tudo", "Tudo"]];
function TurmaScreen({ session }) {
  const [students, setStudents] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [includeCarteira, setIncludeCarteira] = useState(false);
  const [sortKey, setSortKey] = useState("somaR");
  const [period, setPeriod] = useState("tudo");
  const [aluno, setAluno] = useState(null);
  const [atPage, setAtPage] = useState(1);
  const [rkPage, setRkPage] = useState(1);

  useEffect(() => {
    (async () => {
      try { const j = await api.get("/api/cohort"); setStudents(j.students || []); }
      catch (e) { setErr(e.message); }
      setLoading(false);
    })();
  }, []);

  if (aluno) return <DashboardScreen key={aluno.user} session={session} targetUser={aluno.user} targetName={aluno.name} onBack={() => setAluno(null)} />;
  if (loading) return <div style={{ padding: 40 }}><Loading label="Carregando a turma..." /></div>;
  if (err) return <div className="fh-page"><Banner tone="red">{err}</Banner></div>;

  const all = students || [];
  const rows = all.map(st => {
    // Com o toggle OFF, remove as linhas "carteira:" do diário do aluno; com ON,
    // conta-as (mais as posições ainda não exportadas, deduplicadas em buildEvents).
    const manualAluno = includeCarteira ? st.trades : (st.trades || []).filter(t => !isCartRow(t));
    const ev = buildEvents({ manual: manualAluno, valorR: st.valorR, diario: st.diario, posicoes: includeCarteira ? st.positions : [], includeCarteira });
    const stat = computeStats(ev);
    const lastT = ev.length ? ev[ev.length - 1].t : 0;
    const peak = Math.max(0, ...stat.curveR);
    const curDD = +(peak - stat.curveR[stat.curveR.length - 1]).toFixed(2);
    const daysIdle = lastT ? Math.floor((Date.now() - lastT) / 864e5) : null;
    const bigLoss = ev.filter(e => e.r != null && e.r <= -1.5).length;
    const revenge = (st.diario || []).filter(d => /revenge|f[uú]ria|m[aã]o de alface|descontrol|tilt/i.test((d.reflexao || "") + " " + (d.dificuldade || ""))).length;
    const alerts = [];
    if (curDD >= 5) alerts.push({ tone: "red", label: `Drawdown −${curDD.toFixed(1)}R` });
    if (stat.lastSign < 0 && stat.curStreak >= 3) alerts.push({ tone: "red", label: `${stat.curStreak} loss seguidos` });
    if (daysIdle != null && daysIdle >= 10) alerts.push({ tone: "gold", label: `Parado há ${daysIdle}d` });
    if (revenge > 0) alerts.push({ tone: "purple", label: `${revenge}× revenge/descontrole` });
    else if (bigLoss >= 3) alerts.push({ tone: "gold", label: `${bigLoss} perdas > 1.5R` });
    return { st, stat, ev, lastT, curDD, daysIdle, alerts };
  });
  const ativos = rows.filter(r => r.stat.n > 0);

  const nAtivos = ativos.length;
  const nAlunos = all.filter(s => !s.staff).length;
  const nEquipe = all.filter(s => s.staff).length;
  const lucrativos = ativos.filter(r => r.stat.somaR > 0).length;
  const avg = (f) => nAtivos ? ativos.reduce((s, r) => s + f(r), 0) / nAtivos : 0;
  const somaRTotal = ativos.reduce((s, r) => s + r.stat.somaR, 0);

  const monthSet = {};
  ativos.forEach(r => Object.entries(r.stat.byMonth).forEach(([m, v]) => { monthSet[m] = (monthSet[m] || 0) + v; }));
  const months = Object.keys(monthSet).sort();
  let cumAvg = 0; const curve = [0];
  months.forEach(m => { cumAvg += monthSet[m] / (nAtivos || 1); curve.push(+cumAvg.toFixed(2)); });

  // Ranking com filtro de período: recomputa as estatísticas de cada aluno só
  // com as operações da janela escolhida (7/30/90 dias) ou tudo. Mantém apenas
  // quem operou na janela, e ordena pela métrica selecionada (maior primeiro).
  const day0 = new Date(); day0.setHours(0, 0, 0, 0); // início do dia de hoje
  const dias = period === "hoje" ? 1 : period === "7d" ? 7 : period === "30d" ? 30 : period === "90d" ? 90 : 0;
  const periodCut = dias ? day0.getTime() - (dias - 1) * 864e5 : 0; // inclui hoje + (dias-1) anteriores
  // Ou um mês fechado ("AAAA-MM"), escolhido no seletor ao lado dos chips.
  const mesRank = ehMes(period) ? period : null;
  const mesesRank = mesesDe(rows.flatMap(r => r.ev.filter(e => e.t).map(e => e.ym)));
  const naJanela = mesRank ? (e => e.ym === mesRank) : periodCut ? (e => e.t >= periodCut) : null;
  const rankRows = (naJanela
    ? rows.map(r => ({ st: r.st, alerts: r.alerts, stat: computeStats(r.ev.filter(naJanela)) }))
    : rows.map(r => ({ st: r.st, alerts: r.alerts, stat: r.stat }))
  ).filter(r => r.stat.n > 0);
  // Payoff sem perdas (só gains) é "infinito": ordena no topo e exibe "∞".
  const noLoss = (s) => s.losses === 0 && s.gains > 0;
  const sorters = { somaR: r => r.stat.somaR, winRate: r => r.stat.winRate, sqn: r => r.stat.sqn, payoff: r => noLoss(r.stat) ? Infinity : r.stat.payoff };
  const ranked = [...rankRows].sort((a, b) => sorters[sortKey](b) - sorters[sortKey](a));
  const setRank = (fn, v) => { fn(v); setRkPage(1); };
  const atencao = rows.filter(r => r.alerts.length).sort((a, b) => b.curDD - a.curDD);
  const atPg = pageInfo(atencao, atPage, 5);
  const rkPg = pageInfo(ranked, rkPage, 10);
  const periodLabel = (RANK_PERIODS.find(p => p[0] === period) || [])[1] || "Tudo";
  const mesRankTxt = mesRank ? rotuloMes(mesRank).toLowerCase() : "";

  const chip = (active) => ({ padding: "6px 12px", borderRadius: 8, fontSize: 12, fontWeight: 600, border: "1px solid " + (active ? T.lineGold : T.line), background: active ? T.goldSoft : "transparent", color: active ? T.gold : T.mut });

  return (
    <div className="fh-page" style={{ display: "flex", flexDirection: "column", gap: 18 }}>
      {/* Cabeçalho + toggle */}
      <Card style={{ padding: "14px 18px", display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
        <div style={{ fontSize: 13, color: T.dim }}>
          <b style={{ color: T.text }}>{nAlunos}</b> alunos{nEquipe > 0 && <> · <b style={{ color: T.text }}>{nEquipe}</b> equipe</>} · <b style={{ color: T.text }}>{nAtivos}</b> com operações · <b style={{ color: T.green }}>{lucrativos}</b> lucrativos
        </div>
        <button className="fh-btn" onClick={() => setIncludeCarteira(v => !v)}
          style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 14px", borderRadius: 8, fontSize: 13, fontWeight: 600, border: "1px solid " + (includeCarteira ? T.lineGold : T.line), background: includeCarteira ? T.goldSoft : "transparent", color: includeCarteira ? T.gold : T.mut }}>
          <span style={{ width: 30, height: 16, borderRadius: 10, background: includeCarteira ? T.gold : T.line, position: "relative" }}>
            <span style={{ position: "absolute", top: 2, left: includeCarteira ? 16 : 2, width: 12, height: 12, borderRadius: "50%", background: "#0a0a0b" }} />
          </span>
          Incluir operações da Carteira
        </button>
      </Card>

      {nAtivos === 0 ? <EmptyState icon="👥" title="Sem dados da turma" desc="Nenhum aluno registrou operações ainda. Gere a conta demo no painel Clientes para testar." /> : <>
      {/* Médias da turma */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
        <Stat label="Acerto médio" value={(avg(r => r.stat.winRate) * 100).toFixed(1) + "%"} tone="gold" />
        <Stat label="Payoff médio" value={avg(r => r.stat.payoff).toFixed(2)} tone={avg(r => r.stat.payoff) >= 1 ? "green" : "red"} />
        <Stat label="SQN médio" value={avg(r => r.stat.sqn).toFixed(2)} tone={tone(sqnBand(avg(r => r.stat.sqn)).tone) === T.green ? "green" : "gold"} />
        <Stat label="Expectativa média" value={fmtR(avg(r => r.stat.expectativa), 3)} tone={avg(r => r.stat.expectativa) >= 0 ? "green" : "red"} />
        <Stat label="R acumulado (turma)" value={fmtR(somaRTotal, 1)} tone={somaRTotal >= 0 ? "green" : "red"} />
        <Stat label="R médio / aluno" value={fmtR(somaRTotal / (nAtivos || 1), 1)} tone={somaRTotal >= 0 ? "green" : "red"} />
      </div>

      {/* Curva média da turma */}
      <Curve points={curve} title="Curva de capital média da turma (R por mês, acumulado)" total={cumAvg}
        sub={<span>R médio acumulado / aluno <b style={{ color: signTone(cumAvg), fontFamily: T.mono }}>{fmtR(cumAvg, 1)}</b></span>} unit="turma" />

      {/* Painel de Atenção */}
      <Card style={{ overflow: "hidden" }}>
        <div style={{ padding: "13px 18px", borderBottom: "1px solid " + T.line, background: T.panel2, fontSize: 15, fontWeight: 700, color: T.text }}>🚨 Painel de Atenção <span style={{ fontSize: 12, color: T.dim, fontWeight: 400 }}>· quem precisa de coaching</span></div>
        {atencao.length === 0
          ? <div style={{ padding: 22, textAlign: "center", fontSize: 14, color: T.green }}>Nenhum alerta no momento 🎉 a turma está saudável.</div>
          : atPg.slice.map(r => (
            <div key={r.st.user} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, padding: "12px 18px", borderBottom: "1px solid " + T.line, flexWrap: "wrap" }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <div style={{ fontSize: 14, fontWeight: 600, color: T.text }}>{r.st.name} {r.st.staff && <Badge tone="blue">equipe</Badge>} <span style={{ fontSize: 12, color: T.dim, fontFamily: T.mono }}>· {r.st.user}</span></div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>{r.alerts.map((a, i) => <Badge key={i} tone={a.tone}>{a.label}</Badge>)}</div>
              </div>
              <Button variant="ghost" size="sm" onClick={() => setAluno(r.st)}>Ver aluno →</Button>
            </div>
          ))}
        <Pager info={atPg} setPage={setAtPage} label="alertas" />
      </Card>

      {/* Ranking */}
      <Card style={{ overflow: "hidden" }}>
        <div style={{ padding: "13px 18px", borderBottom: "1px solid " + T.line, background: T.panel2, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", flexWrap: "wrap", gap: 8 }}>
            <div style={{ fontSize: 15, fontWeight: 700, color: T.text }}>Ranking da turma</div>
            <div style={{ fontSize: 12, color: T.dim }}>{ranked.length} {ranked.length === 1 ? "aluno" : "alunos"} · {mesRank ? mesRankTxt : period === "tudo" ? "histórico completo" : period === "hoje" ? "somente hoje" : "últimos " + periodLabel.toLowerCase()}</div>
          </div>
          <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
            <span style={{ fontSize: 11, color: T.dim }}>PERÍODO</span>
            {RANK_PERIODS.map(([k, l]) => <button key={k} className="fh-btn" onClick={() => setRank(setPeriod, k)} style={chip(period === k)}>{l}</button>)}
            <MesSelect meses={mesesRank} value={period} onChange={v => setRank(setPeriod, v)} />
            <span style={{ width: 1, height: 16, background: T.line, margin: "0 4px" }} />
            <span style={{ fontSize: 11, color: T.dim }}>ORDENAR</span>
            {RANK_KEYS.map(([k, l]) => <button key={k} className="fh-btn" onClick={() => setRank(setSortKey, k)} style={chip(sortKey === k)}>{l}</button>)}
          </div>
        </div>
        {ranked.length === 0
          ? <div style={{ padding: 24, textAlign: "center", fontSize: 14, color: T.dim }}>Nenhum aluno operou {mesRank ? "em " + mesRankTxt : period === "tudo" ? "ainda" : period === "hoje" ? "hoje" : "nos últimos " + periodLabel.toLowerCase()}.</div>
          : <>
        <div className="fh-scroll-x">
          <div style={{ minWidth: 760 }}>
            <div style={{ display: "grid", gridTemplateColumns: "28px 1fr 70px 70px 80px 70px 70px 90px", gap: 8, padding: "9px 16px", fontSize: 10, color: T.dim, letterSpacing: 0.4, borderBottom: "1px solid " + T.line }}>
              <div>#</div><div>ALUNO</div><div style={{ textAlign: "right" }}>OPS</div><div style={{ textAlign: "right" }}>ACERTO</div><div style={{ textAlign: "right" }}>R ACUM</div><div style={{ textAlign: "right" }}>SQN</div><div style={{ textAlign: "right" }}>PAYOFF</div><div></div>
            </div>
            {rkPg.slice.map((r, i) => (
              <div key={r.st.user} onClick={() => setAluno(r.st)} role="button" tabIndex={0}
                onKeyDown={e => { if (e.key === "Enter") setAluno(r.st); }}
                style={{ display: "grid", gridTemplateColumns: "28px 1fr 70px 70px 80px 70px 70px 90px", gap: 8, padding: "11px 16px", borderBottom: "1px solid " + T.line, alignItems: "center", fontFamily: T.mono, cursor: "pointer" }}
                className="fh-navitem">
                <div style={{ fontSize: 13, color: rkPg.from + i < 3 ? T.gold : T.dim, fontWeight: 700 }}>{rkPg.from + i + 1}</div>
                <div style={{ fontFamily: T.sans }}>
                  <div style={{ fontSize: 14, color: T.text, fontWeight: 600 }}>{r.st.name} {r.st.staff && <Badge tone="blue">equipe</Badge>}</div>
                  {r.alerts.length > 0 && <span style={{ fontSize: 11, color: T.red }}>⚠ {r.alerts.length} alerta{r.alerts.length > 1 ? "s" : ""}</span>}
                </div>
                <div style={{ textAlign: "right", fontSize: 13, color: T.dim }}>{r.stat.n}</div>
                <div style={{ textAlign: "right", fontSize: 13, color: T.mut }}>{(r.stat.winRate * 100).toFixed(0)}%</div>
                <div style={{ textAlign: "right", fontSize: 14, fontWeight: 700, color: signTone(r.stat.somaR) }}>{fmtR(r.stat.somaR, 1)}</div>
                <div style={{ textAlign: "right", fontSize: 13, color: tone(r.stat.sqnBand.tone) }}>{r.stat.sqn.toFixed(2)}</div>
                <div style={{ textAlign: "right", fontSize: 13, color: noLoss(r.stat) || r.stat.payoff >= 1 ? T.green : T.red }}>{noLoss(r.stat) ? "∞" : r.stat.payoff.toFixed(2)}</div>
                <div style={{ textAlign: "right" }}><span style={{ fontSize: 12, color: T.gold }}>Ver →</span></div>
              </div>
            ))}
          </div>
        </div>
        <Pager info={rkPg} setPage={setRkPage} label="alunos" />
        </>}
      </Card>
      </>}
    </div>
  );
}

// ─── Estudos ──────────────────────────────────────────────────────────────────
// Página de estudos de mercado, organizada em seções expansíveis (cada estudo é
// uma seção; o conteúdo só é montado/buscado quando o usuário abre).
//
// Estudo 1 — Amplitude diária: Mini Índice (WIN) x Ibovespa.
// A amplitude é (máxima − mínima) do dia. Ver as duas séries no mesmo eixo
// mostra (a) quanto o futuro se move a mais que o índice à vista — ele tem
// sessão mais longa e carrega o gap de overnight — e (b) se as duas andam
// juntas. A série é acumulada no servidor dia a dia (ver api/_estudos.js).

// Correlação de Pearson entre duas séries de mesmo tamanho (−1 a +1).
function pearson(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { const a = xs[i] - mx, b = ys[i] - my; sxy += a * b; sxx += a * a; syy += b * b; }
  if (sxx <= 0 || syy <= 0) return null;
  return sxy / Math.sqrt(sxx * syy);
}

const SERIES = [
  { key: "win",  label: "Mini Índice (WIN)", color: T.s1 },
  { key: "ibov", label: "Ibovespa",          color: T.s2 },
];
const dmyCurto = (iso) => { const p = String(iso).split("-"); return p.length === 3 ? `${p[2]}/${p[1]}` : iso; };
// Arredonda um passo de eixo para 1/2/2,5/5/10 x potência de 10 (marcas legíveis).
function passoRedondo(bruto) {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(bruto, 1e-6))));
  const r = bruto / p;
  return (r <= 1 ? 1 : r <= 2 ? 2 : r <= 2.5 ? 2.5 : r <= 5 ? 5 : 10) * p;
}
const fmtAmp = (v, modo) => v == null ? "—" : (modo === "pct" ? v.toFixed(2) + "%" : Math.round(v).toLocaleString("pt-BR") + " pts");

// Gráfico de linhas: duas séries, MESMA unidade e MESMO eixo (nunca dois eixos —
// escalas diferentes num só gráfico enganam a leitura). Cruz de referência com
// tooltip ao passar o mouse; rótulos diretos no fim de cada linha, para que a
// identidade não dependa só da cor.
function AmplitudeChart({ pontos, modo }) {
  const [hover, setHover] = useState(null);
  const boxRef = useRef(null);
  const n = pontos.length;
  const W = 1000, H = 300, padL = 56, padR = 104, padT = 18, padB = 32;
  const plotW = W - padL - padR, plotH = H - padT - padB;

  // Eixo Y: começa no zero (amplitude é magnitude) e sobe em passos "redondos" —
  // dividir o máximo por 4 daria marcas ilegíveis (792, 1.584, 2.375...).
  const bruto = Math.max(...pontos.flatMap(p => [p.win, p.ibov]), 0) || 1;
  const passo = passoRedondo(bruto / 4);
  const maxV = Math.max(Math.ceil(bruto / passo) * passo, passo);
  const ticksY = Array.from({ length: Math.round(maxV / passo) + 1 }, (_, i) => i * passo);

  const x = (i) => padL + (n === 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const y = (v) => padT + (1 - v / maxV) * plotH;
  const pathOf = (k) => pontos.map((p, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(p[k]).toFixed(1)).join(" ");

  // Rótulos no fim das linhas: quando as duas terminam em níveis próximos, os
  // textos se sobrepõem — afasta-os o mínimo necessário (o ponto fica no lugar).
  const yFim = { win: y(pontos[n - 1].win), ibov: y(pontos[n - 1].ibov) };
  const dif = yFim.win - yFim.ibov, MIN_SEP = 13;
  if (Math.abs(dif) < MIN_SEP) {
    const empurra = (MIN_SEP - Math.abs(dif)) / 2, sinal = dif >= 0 ? 1 : -1;
    yFim.win += sinal * empurra; yFim.ibov -= sinal * empurra;
  }
  // Eixo X: no máximo 7 datas, sem sobrepor.
  const stepX = Math.max(1, Math.ceil(n / 7));
  const ticksX = pontos.map((p, i) => ({ p, i })).filter(({ i }) => i % stepX === 0 || i === n - 1);

  const onMove = (e) => {
    const r = boxRef.current && boxRef.current.getBoundingClientRect();
    if (!r || !r.width) return;
    const vx = ((e.clientX - r.left) / r.width) * W;          // px da tela -> unidades do viewBox
    const i = Math.round(((vx - padL) / plotW) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  const h = hover != null ? pontos[hover] : null;

  return (
    <div ref={boxRef} style={{ position: "relative" }} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", display: "block", overflow: "visible" }} role="img"
        aria-label={`Amplitude diária do mini índice e do Ibovespa em ${modo === "pct" ? "porcentagem" : "pontos"}`}>
        {ticksY.map((v, i) => (
          <g key={i}>
            <line x1={padL} y1={y(v)} x2={padL + plotW} y2={y(v)} stroke={T.line} strokeWidth="1" opacity={i === 0 ? 0.9 : 0.45} />
            <text x={padL - 10} y={y(v) + 4} textAnchor="end" fontSize="12" fill={T.dim} fontFamily={T.mono}>
              {modo === "pct" ? v.toFixed(1) : Math.round(v).toLocaleString("pt-BR")}
            </text>
          </g>
        ))}
        {ticksX.map(({ p, i }) => (
          <text key={i} x={x(i)} y={H - 10} textAnchor="middle" fontSize="12" fill={T.dim} fontFamily={T.mono}>{dmyCurto(p.date)}</text>
        ))}

        {SERIES.map(s => <path key={s.key} d={pathOf(s.key)} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />)}

        {/* Rótulo direto no fim de cada linha (identidade sem depender da cor) */}
        {SERIES.map(s => {
          const last = pontos[n - 1];
          return (
            <g key={s.key}>
              <circle cx={x(n - 1)} cy={y(last[s.key])} r="3.5" fill={s.color} stroke={T.panel} strokeWidth="2" />
              <text x={x(n - 1) + 10} y={yFim[s.key] + 4} fontSize="12" fill={T.mut} fontFamily={T.sans}>
                {s.key === "win" ? "WIN" : "IBOV"}
              </text>
            </g>
          );
        })}

        {h && (
          <g pointerEvents="none">
            <line x1={x(hover)} y1={padT} x2={x(hover)} y2={padT + plotH} stroke={T.mut} strokeWidth="1" strokeDasharray="3 3" opacity="0.6" />
            {SERIES.map(s => <circle key={s.key} cx={x(hover)} cy={y(h[s.key])} r="5" fill={s.color} stroke={T.panel} strokeWidth="2" />)}
          </g>
        )}
      </svg>

      {h && (
        <div style={{
          position: "absolute", top: 0, left: `${(x(hover) / W) * 100}%`,
          transform: `translateX(${hover > n / 2 ? "calc(-100% - 12px)" : "12px"})`,
          background: T.inset, border: "1px solid " + T.line, borderRadius: 9, padding: "9px 12px",
          pointerEvents: "none", minWidth: 168, boxShadow: "0 8px 22px rgba(0,0,0,.55)",
        }}>
          <div style={{ fontSize: 11.5, color: T.dim, marginBottom: 6, fontFamily: T.mono }}>{dmyCurto(h.date)}/{String(h.date).slice(0, 4)}</div>
          {SERIES.map(s => (
            <div key={s.key} style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12.5, marginTop: 3 }}>
              <span style={{ width: 9, height: 3, borderRadius: 2, background: s.color, flexShrink: 0 }} />
              <span style={{ color: T.mut, flex: 1 }}>{s.key === "win" ? "WIN" : "IBOV"}</span>
              <span style={{ color: T.text, fontFamily: T.mono, fontWeight: 600 }}>{fmtAmp(h[s.key], modo)}</span>
            </div>
          ))}
          <div style={{ display: "flex", gap: 7, fontSize: 11.5, marginTop: 6, paddingTop: 6, borderTop: "1px solid " + T.line, color: T.dim }}>
            <span style={{ flex: 1 }}>WIN / IBOV</span>
            <span style={{ fontFamily: T.mono }}>{h.ibov ? (h.win / h.ibov).toFixed(2) + "x" : "—"}</span>
          </div>
        </div>
      )}
    </div>
  );
}

const JANELAS = [{ k: 30, r: "30 dias" }, { k: 60, r: "60 dias" }, { k: 120, r: "6 meses" }, { k: 0, r: "Tudo" }];

function EstudoAmplitude() {
  const [serie, setSerie] = useState(null);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [modo, setModo] = useState("pts");     // "pts" | "pct"
  const [janela, setJanela] = useState(30);
  const [tabela, setTabela] = useState(false);
  const [fontes, setFontes] = useState({});

  const carregar = async (refresh) => {
    setCarregando(true); setErro("");
    try {
      const j = await api.get("/api/market?kind=estudos" + (refresh ? "&refresh=1" : ""));
      setSerie(Array.isArray(j.serie) ? j.serie : []);
      setFontes(j.sources || {});
    } catch (e) { setErro(e.message); }
    finally { setCarregando(false); }
  };
  useEffect(() => { carregar(false); }, []);

  // Amplitude do dia, na unidade escolhida. Em %, precisa do fechamento — dias
  // sem fechamento em algum dos dois ficam de fora (não dá para comparar).
  const pontos = useMemo(() => {
    const base = (serie || []).map(d => {
      if (modo === "pct") {
        if (!d.win.c || !d.ibov.c) return null;
        return { date: d.date, win: ((d.win.h - d.win.l) / d.win.c) * 100, ibov: ((d.ibov.h - d.ibov.l) / d.ibov.c) * 100 };
      }
      return { date: d.date, win: d.win.h - d.win.l, ibov: d.ibov.h - d.ibov.l };
    }).filter(Boolean);
    // janela = nº de pregões (últimos N) ou um mês "AAAA-MM" do seletor.
    if (ehMes(janela)) return base.filter(p => String(p.date).startsWith(janela));
    return janela ? base.slice(-janela) : base;
  }, [serie, modo, janela]);
  const mesesSerie = useMemo(() => mesesDe((serie || []).map(d => String(d.date).slice(0, 7))), [serie]);

  const stats = useMemo(() => {
    if (pontos.length < 2) return null;
    const med = (k) => pontos.reduce((s, p) => s + p[k], 0) / pontos.length;
    const mw = med("win"), mi = med("ibov");
    return { mw, mi, razao: mi ? mw / mi : null, r: pearson(pontos.map(p => p.win), pontos.map(p => p.ibov)) };
  }, [pontos]);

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

  if (carregando && !serie) return <Loading label="Carregando a série histórica..." />;
  if (erro) return <Banner tone="red">{erro} <button className="fh-btn" onClick={() => carregar(false)} style={{ background: "transparent", border: "none", color: T.gold, textDecoration: "underline", padding: 0, marginLeft: 6 }}>tentar de novo</button></Banner>;

  // Vazio de verdade só quando a série inteira está vazia. Um filtro sem
  // pregões (mês sem fechamento em %, p. ex.) mantém os filtros na tela —
  // senão o aluno ficava preso no aviso, sem como trocar o filtro.
  if (!(serie || []).length) {
    return (
      <EmptyState icon="📈" title="A série ainda está sendo formada"
        desc="Os pregões são coletados e guardados automaticamente todo dia. Se acabou de publicar, aguarde a primeira coleta ou force uma agora.">
        <Button variant="gold" size="sm" onClick={() => carregar(true)}>Coletar agora</Button>
      </EmptyState>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Filtros numa linha só, acima do gráfico */}
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <Toggle opcoes={[{ k: "pts", r: "Pontos" }, { k: "pct", r: "%" }]} valor={modo} set={setModo} />
        <Toggle opcoes={JANELAS} valor={janela} set={setJanela} />
        <MesSelect meses={mesesSerie} value={janela} onChange={setJanela} />
        <div style={{ flex: 1 }} />
        <Button variant="ghost" size="sm" onClick={() => setTabela(t => !t)}>{tabela ? "Ver gráfico" : "Ver tabela"}</Button>
        <Button variant="ghost" size="sm" onClick={() => carregar(true)} disabled={carregando}>{carregando ? "Atualizando..." : "Atualizar"}</Button>
      </div>

      {/* Legenda: sempre presente com duas séries */}
      <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
        {SERIES.map(s => (
          <span key={s.key} style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, color: T.mut }}>
            <span style={{ width: 16, height: 3, borderRadius: 2, background: s.color }} />{s.label}
          </span>
        ))}
      </div>

      {!pontos.length ? (
        <Banner tone="gold">Nenhum pregão com dados nesse filtro{modo === "pct" ? " (em %, só entram dias com fechamento dos dois)" : ""}.</Banner>
      ) : tabela ? (
        <div className="fh-scroll-x">
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr>{["DIA", "WIN", "IBOV", "WIN/IBOV"].map((th, i) => (
                <th key={i} style={{ textAlign: i ? "right" : "left", padding: "8px 10px", fontSize: 10.5, letterSpacing: 0.4, color: T.dim, borderBottom: "1px solid " + T.line, fontWeight: 600 }}>{th}</th>
              ))}</tr>
            </thead>
            <tbody>
              {pontos.slice().reverse().map(p => (
                <tr key={p.date}>
                  <td style={{ padding: "7px 10px", color: T.mut, fontFamily: T.mono, borderBottom: "1px solid " + T.line }}>{dmyCurto(p.date)}/{String(p.date).slice(0, 4)}</td>
                  <td style={{ padding: "7px 10px", textAlign: "right", color: T.text, fontFamily: T.mono, borderBottom: "1px solid " + T.line }}>{fmtAmp(p.win, modo)}</td>
                  <td style={{ padding: "7px 10px", textAlign: "right", color: T.text, fontFamily: T.mono, borderBottom: "1px solid " + T.line }}>{fmtAmp(p.ibov, modo)}</td>
                  <td style={{ padding: "7px 10px", textAlign: "right", color: T.dim, fontFamily: T.mono, borderBottom: "1px solid " + T.line }}>{p.ibov ? (p.win / p.ibov).toFixed(2) + "x" : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <AmplitudeChart pontos={pontos} modo={modo} />
      )}

      {stats && (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 12 }}>
          <Stat label="Amplitude média WIN" value={fmtAmp(stats.mw, modo)} />
          <Stat label="Amplitude média IBOV" value={fmtAmp(stats.mi, modo)} />
          <Stat label="WIN / IBOV" value={stats.razao ? stats.razao.toFixed(2) + "x" : "—"} tone={stats.razao > 1 ? "gold" : "text"} />
          <Stat label="Correlação" value={stats.r == null ? "—" : stats.r.toFixed(2)} tone={stats.r >= 0.7 ? "green" : stats.r >= 0.4 ? "gold" : "mut"} />
        </div>
      )}

      <div style={{ fontSize: 12, color: T.dim, lineHeight: 1.65 }}>
        Amplitude = máxima − mínima do dia{modo === "pct" ? ", dividida pelo fechamento" : ""}. {pontos.length} pregões.
        {fontes.win ? " Fonte do índice: " + fontes.win + "." : ""} A razão acima de 1,0x indica que o mini índice
        oscilou mais que o Ibovespa no período — ele negocia por mais horas e absorve o gap de abertura.
        A correlação vai de −1 a +1: perto de +1, os dias agitados de um são os dias agitados do outro.
      </div>
    </div>
  );
}

function EstudosScreen() {
  // "fh-page" é o contêiner que rola (o layout trava a altura da janela).
  return (
    <div className="fh-page" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
      <Disclaimer title="Conteúdo educacional">
        Os estudos abaixo são material de apoio ao aprendizado e não constituem recomendação de investimento.
        Dados de mercado com atraso, sujeitos a falhas da fonte.
      </Disclaimer>
      <Section
        title="Amplitude diária: Mini Índice x Ibovespa"
        desc="Quanto cada um percorreu por dia (máxima − mínima) e o quanto andam juntos."
        icon="📊" defaultOpen>
        <EstudoAmplitude />
      </Section>
      <Section
        title="Compradores x vendedores: Ibovespa"
        desc="Quem empurrou mais o Ibovespa em cada dia — e em que horário cada lado costuma mandar."
        icon="🕯️">
        <EstudoFluxo />
      </Section>
    </div>
  );
}

export default function App() {
  const [session, setSession] = useState(null);
  const [active, setActive] = useState("panorama");
  // Aonde uma notificação leva no Personal Trader: { tipo, user, envioId, n }.
  const [alvoPersonal, setAlvoPersonal] = useState(null);
  // Estável (o sino é memo): leva ao aluno da notificação.
  const abrirAviso = useCallback((link) => { setAlvoPersonal({ ...link, n: Date.now() }); setActive("personal"); }, []);
  const [booting, setBooting] = useState(true);
  // Conta ativa (real | sim), compartilhada por Diário, Dashboard e Conselheiro
  // e lembrada entre sessões.
  const [account, setAccountRaw] = useState(() => {
    try { return localStorage.getItem("fh_account") === "sim" ? "sim" : "real"; } catch (e) { return "real"; }
  });
  const setAccount = (a) => { const v = a === "sim" ? "sim" : "real"; setAccountRaw(v); try { localStorage.setItem("fh_account", v); } catch (e) {} };
  const enter = (s) => { setSession(s); setActive(firstAllowed(s)); };
  const [ofertaToken] = useState(() => { try { return new URLSearchParams(window.location.search).get("oferta") || null; } catch (e) { return null; } });

  // Restaura a sessão a partir do cookie (mantém o login após recarregar).
  useEffect(() => {
    (async () => {
      try { const j = await api.get("/api/auth"); if (j.user) enter(j.user); }
      catch (e) { /* sem sessão */ }
      finally { setBooting(false); }
    })();
  }, []);

  const logout = async () => {
    setAlvoPersonal(null);
    try { await api.post("/api/auth", { action: "logout" }); } catch (e) {}
    setSession(null); setActive("panorama");
  };

  // Página efetiva: nunca renderiza algo que o usuário não pode acessar.
  const current = NAV.find(n => n.key === active && can(session, n.cap)) ? active : firstAllowed(session);

  // Link de oferta (/?oferta=<token>): página pública, abre com ou sem login —
  // é por ele que item interno chega a aluno específico ou a ganhador de sorteio.
  if (ofertaToken) {
    return (
      <>
        <GlobalStyle />
        <OfertaPublica token={ofertaToken} />
      </>
    );
  }

  if (booting) {
    return (
      <>
        <GlobalStyle />
        <div style={{ minHeight: "100vh", background: T.bg, display: "flex", alignItems: "center", justifyContent: "center" }}><Spinner /></div>
      </>
    );
  }

  if (!session) {
    return (
      <>
        <GlobalStyle />
        <LoginScreen onLogin={enter} />
      </>
    );
  }

  return (
    <>
      <GlobalStyle />
      <ConfirmHost />
      <Shell session={session} active={current} onNavigate={setActive} onLogout={logout} onUpdateSession={setSession}
        onAbrirAviso={abrirAviso}>
        {current === "panorama" && <PanoramaScreen session={session} />}
        {current === "carteira" && <CarteiraScreen session={session} canWrite={can(session, "carteira_write")} canPortfolio={can(session, "portfolio")} />}
        {current === "conselheiro" && <ConselheiroScreen userId={session?.user} account={account} setAccount={setAccount} />}
        {current === "estudos" && <EstudosScreen />}
        {current === "personal" && <PersonalScreen session={session} alvo={alvoPersonal} onAlvoUsado={() => setAlvoPersonal(null)} />}
        {current === "produtos" && <ProdutosScreen session={session} />}
        {current === "trades" && <TradesScreen session={session} account={account} setAccount={setAccount} />}
        {current === "dashboard" && <DashboardScreen session={session} account={account} setAccount={setAccount} />}
        {current === "turma" && <TurmaScreen session={session} />}
        {current === "clientes" && <ClientesScreen session={session} />}
        {current === "interessados" && <InteressadosScreen session={session} />}
      </Shell>
    </>
  );
}
