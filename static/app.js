/* Distribuidora do Batata - lógica do painel */
'use strict';

/* ================= ESTADO ================= */
let TOKEN = localStorage.getItem('dbb_token') || '';
let USUARIO = null;
let CARRINHO = [];          // {produto_id, nome, preco, qtd, imagem}
let TIPO_VENDA = 'Varejo';
let PAGAMENTO = 'Dinheiro';
let loginUser = 'admin';
let modalOnConfirm = null;
let relAtual = null;        // dados do último relatório gerado
let PDV_CLIENTE = null;     // {id, nome, pontos}
let PDV_CLIENTES_LIST = []; // cache de clientes do PDV
let ETI_PRODUTOS = [];      // produtos para etiquetas

/* ================= HELPERS ================= */
const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function fmt(n) {
  return (Number(n) || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}
function fmtData(s) {
  if (!s) return '';
  const p = s.split(' ');
  const d = p[0] ? p[0].split('-') : [];
  return d.length === 3 ? `${d[2]}/${d[1]}/${d[0]}${p[1] ? ' ' + p[1].slice(0, 5) : ''}` : s;
}
function hoje() {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

/* ================= WHATSAPP (wa.me — API gratuita) ================= */
let CONFIG = {};
let CLI = [], FORN = [], ENT = [], COMBOS = [], PEDS = [];
function whatsappNum() {
  const d = (CONFIG.telefone || '').replace(/\D/g, '');
  return '55' + (d.length >= 11 ? d.slice(-11) : (d || '93991234567'));
}
function abrirWhatsApp(msg, numero) {
  const n = (numero || '').replace(/\D/g, '');
  const dest = n ? ('55' + (n.length >= 11 ? n.slice(-11) : n)) : whatsappNum();
  window.open('https://wa.me/' + dest + '?text=' + encodeURIComponent(msg || ''), '_blank');
}

async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (TOKEN) headers['Authorization'] = 'Bearer ' + TOKEN;
  const res = await fetch(path, { ...opts, headers });
  let data = {};
  try { data = await res.json(); } catch (e) { /* vazio */ }
  if (!res.ok) {
    const msg = data.erro || 'Erro na requisição';
    const err = new Error(msg);
    if (data.precisa_2fa) { err.precisa_2fa = true; throw err; }
    if (res.status === 401) { sair(); }
    throw err;
  }
  return data;
}

function toast(msg, tipo = 'success') {
  const cores = { success: 'border-success/40 text-success', erro: 'border-danger/40 text-danger', info: 'border-info/40 text-info' };
  const el = document.createElement('div');
  el.className = `bg-navy-900 border ${cores[tipo] || cores.info} rounded-xl px-4 py-3 text-xs font-bold shadow-xl flex items-center gap-2`;
  el.innerHTML = `<i class="fa-solid ${tipo === 'erro' ? 'fa-circle-exclamation' : tipo === 'info' ? 'fa-circle-info' : 'fa-circle-check'}"></i> ${esc(msg)}`;
  $('toasts').appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .4s'; setTimeout(() => el.remove(), 400); }, 3500);
}

function desenharGrafico(el, data, layout) {
  if (typeof Plotly !== 'undefined') {
    Plotly.newPlot(el, data, layout, { responsive: true, displayModeBar: false, displaylogo: false });
  } else {
    el.innerHTML = '<p class="text-[10px] text-slate-500">Gráfico indisponível (sem conexão com o CDN do Plotly)</p>';
  }
}

/* ================= MODAL ================= */
function abrirModal(titulo, html, onConfirm) {
  $('modalTitle').textContent = titulo;
  $('modalBody').innerHTML = html;
  modalOnConfirm = onConfirm || null;
  $('modal').classList.remove('hidden');
}
function fecharModal() {
  $('modal').classList.add('hidden');
  modalOnConfirm = null;
  $('modalCancel').textContent = 'Cancelar';
  $('modalConfirm').textContent = 'Confirmar';
  $('modalConfirm').style.background = '';
  $('modalCancel').onclick = fecharModal;
}
$('modalConfirm').addEventListener('click', () => { if (modalOnConfirm) modalOnConfirm(); });

/* ================= LOGIN ================= */
document.querySelectorAll('.login-user').forEach((b) => {
  b.addEventListener('click', () => {
    loginUser = b.dataset.user;
    document.querySelectorAll('.login-user').forEach((x) => x.classList.remove('border-gold', 'text-gold'));
    b.classList.add('border-gold', 'text-gold');
  });
});

async function entrar() {
  try {
    const r = await api('/api/me');
    USUARIO = r.usuario;
    $('loginScreen').classList.add('hidden');
    $('userNome').textContent = USUARIO.nome;
    $('userPerfil').textContent = USUARIO.perfil === 'admin' ? 'Administrador' : USUARIO.perfil === 'vendedor' ? 'Vendedor' : 'Estoquista';
    $('userAvatar').textContent = (USUARIO.nome || 'A').charAt(0).toUpperCase();
    aplicarPermissoes();
    atualizar2FAStatus();
    api('/api/config').then(r => { CONFIG = r.config || {}; }).catch(() => {});
    irPara('dashboard');
    atualizarEstoqueBaixo();
  } catch (e) {
    sair();
  }
}

async function fazerLogin(codigo) {
  $('loginErro').classList.add('hidden');
  try {
    const body = { usuario: loginUser, senha: $('loginPass').value };
    if (codigo) body.codigo_2fa = codigo;
    const r = await api('/api/login', { method: 'POST', body: JSON.stringify(body) });
    TOKEN = r.token;
    localStorage.setItem('dbb_token', TOKEN);
    USUARIO = r.usuario;
    $('loginPass').value = '';
    fecharModal();
    entrar();
  } catch (e) {
    if (e.precisa_2fa) { pedirCodigo2FA(); return; }
    $('loginErro').textContent = e.message;
    $('loginErro').classList.remove('hidden');
  }
}
function pedirCodigo2FA() {
  abrirModal('Verificação em duas etapas',
    '<p class="text-xs text-slate-400">Digite o código do seu app autenticador:</p>' +
    '<input id="cod2fa" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm tracking-[0.5em] text-center" inputmode="numeric" maxlength="6" placeholder="000000">',
    () => fazerLogin($('cod2fa').value));
  setTimeout(() => { const el = $('cod2fa'); if (el) el.focus(); }, 50);
}
$('loginEnter').addEventListener('click', fazerLogin);
$('loginPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') fazerLogin(); });

function sair() {
  TOKEN = '';
  USUARIO = null;
  localStorage.removeItem('dbb_token');
  CARRINHO = [];
  renderCarrinho();
  $('loginScreen').classList.remove('hidden');
}

function aplicarPermissoes() {
  const perfil = USUARIO.perfil;
  const visiveis = {
    admin: ['dashboard', 'pdv', 'pedidos', 'clientes', 'whatsapp', 'produtos', 'estoque', 'compras', 'financeiro', 'entregas', 'promocoes', 'etiquetas', 'relatorios', 'usuarios', 'config'],
    vendedor: ['dashboard', 'pdv', 'pedidos', 'clientes', 'whatsapp', 'produtos', 'estoque', 'entregas', 'promocoes', 'etiquetas', 'relatorios'],
    estoquista: ['dashboard', 'produtos', 'estoque', 'compras', 'entregas', 'promocoes', 'etiquetas', 'relatorios'],
  };
  document.querySelectorAll('.menu-item').forEach((a) => {
    const m = a.dataset.module;
    if (m === 'sair') return;
    a.classList.toggle('hidden', !(visiveis[perfil] || []).includes(m));
  });
}

/* ================= ROTEADOR ================= */
function irPara(modulo) {
  if (modulo === 'sair') { sair(); return; }
  document.querySelectorAll('.menu-item').forEach((a) => {
    a.classList.toggle('sidebar-item-active', a.dataset.module === modulo);
    if (a.dataset.module === modulo) a.classList.remove('text-slate-400');
  });
  if (modulo === 'pdv') {
    document.querySelectorAll('.panel').forEach((p) => p.classList.add('hidden'));
    const painel = $('panel-pdv'); if (painel) painel.classList.remove('hidden');
    carregarPDV();
    setTimeout(() => $('pdvBusca').focus(), 50);
    return;
  }
  document.querySelectorAll('.panel').forEach((p) => p.classList.add('hidden'));
  const painel = $('panel-' + modulo);
  if (painel) painel.classList.remove('hidden');
  const cargas = {
    dashboard: carregarDashboard, pedidos: carregarPedidos, clientes: carregarClientes,
    whatsapp: carregarWhatsapp, produtos: carregarProdutos, estoque: carregarEstoque,
    compras: carregarFornecedores, financeiro: carregarFinanceiro, entregas: carregarEntregas,
    promocoes: carregarCombos, relatorios: relVendas, etiquetas: carregarEtiquetas, usuarios: carregarUsuarios, config: carregarConfig,
  };
  if (cargas[modulo]) cargas[modulo]();
}

/* ================= DASHBOARD ================= */
async function carregarDashboard() {
  try {
    const r = await api('/api/resumo');
    $('kpiVendasHoje').textContent = fmt(r.vendas_hoje);
    $('kpiPedidos').textContent = r.pedidos_hoje;
    $('kpiTicket').textContent = fmt(r.ticket_medio);
    $('kpiClientes').textContent = r.clientes_ativos;
    $('kpiEstoqueBaixo').textContent = r.estoque_baixo;
    $('badgeNotif').textContent = r.estoque_baixo;

    // gráfico 7 dias
    const dias = {};
    for (let i = 6; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i);
      dias[d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')] = { varejo: 0, atacado: 0 };
    }
    (r.vendas7 || []).forEach((v) => { if (dias[v.dia]) dias[v.dia][v.tipo === 'Atacado' ? 'atacado' : 'varejo'] = v.total; });
    const labels = Object.keys(dias).map((d) => d.slice(8, 10) + '/' + d.slice(5, 7));
    const varejo = Object.values(dias).map((v) => v.varejo);
    const atacado = Object.values(dias).map((v) => v.atacado);
    desenharGrafico('salesChart', [
      { x: labels, y: varejo, type: 'scatter', mode: 'lines+markers', name: 'Varejo', line: { color: '#facc15', width: 3, shape: 'spline' }, marker: { size: 6, color: '#facc15' }, fill: 'tozeroy', fillcolor: 'rgba(250, 204, 21, 0.1)' },
      { x: labels, y: atacado, type: 'scatter', mode: 'lines+markers', name: 'Atacado', line: { color: '#3b82f6', width: 3, shape: 'spline' }, marker: { size: 6, color: '#3b82f6' }, fill: 'tozeroy', fillcolor: 'rgba(59, 130, 246, 0.1)' },
    ], {
      paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', margin: { t: 10, r: 10, b: 30, l: 30 }, showlegend: false,
      xaxis: { gridcolor: '#1e293b', tickfont: { size: 9, color: '#64748b' }, fixedrange: true },
      yaxis: { gridcolor: '#1e293b', tickfont: { size: 9, color: '#64748b' }, tickprefix: 'R$ ', fixedrange: true },
      hovermode: 'closest',
    });

    // top produtos
    $('topProdutos').innerHTML = (r.top_produtos || []).map((p, i) => `
      <div class="flex items-center justify-between bg-navy-950 p-2 rounded-lg border border-slate-800/50">
        <div class="flex items-center gap-3">
          <span class="text-xs font-black text-gold w-4">${i + 1}</span>
          ${p.imagem ? `<img class="w-8 h-8 object-contain" src="${esc(p.imagem)}" alt="">` : '<i class="fa-solid fa-bottle-water text-slate-600 w-8 text-center"></i>'}
          <p class="text-[11px] font-bold">${esc(p.nome)}</p>
        </div>
        <span class="text-[10px] font-black text-slate-400">${p.qtd} un</span>
      </div>`).join('') || '<p class="text-xs text-slate-500">Sem vendas ainda</p>';

    // últimos pedidos
    $('ultimosPedidos').innerHTML = (r.ultimos_pedidos || []).map((v) => `
      <div class="flex items-center justify-between bg-navy-950 p-2.5 rounded-lg border border-slate-800/50">
        <div class="flex items-center gap-3">
          <span class="text-[10px] font-black ${v.tipo === 'Atacado' ? 'bg-info/20 text-info' : 'bg-success/20 text-success'} px-2 py-0.5 rounded">#${esc(v.numero)}</span>
          <span class="text-[10px] font-bold ${v.tipo === 'Atacado' ? 'text-info' : 'text-success'}">${esc(v.tipo)}</span>
        </div>
        <div class="text-right">
          <p class="text-xs font-black">${fmt(v.total)}</p>
          <p class="text-[9px] text-slate-500">${esc(v.cliente_nome)}</p>
        </div>
      </div>`).join('') || '<p class="text-xs text-slate-500">Sem pedidos hoje</p>';

    // destaques
    $('destaques').innerHTML = (r.destaques || []).map((p) => `
      <div class="bg-white rounded-xl p-2 flex flex-col items-center">
        ${p.imagem ? `<img class="h-20 object-contain mb-2" src="${esc(p.imagem)}" alt="">` : '<i class="fa-solid fa-bottle-water text-4xl text-slate-300 mb-2"></i>'}
        <p class="text-[9px] font-black text-navy-950 text-center leading-tight">${esc(p.nome)}</p>
        <p class="text-[11px] font-black text-navy-950 mt-1">${fmt(p.preco)}</p>
        <span class="mt-2 text-[8px] font-black ${p.estoque > p.minimo ? 'bg-success text-white' : 'bg-danger text-white'} px-2 py-0.5 rounded uppercase">${p.estoque > p.minimo ? 'Em estoque' : 'Estoque baixo'}</span>
      </div>`).join('');

    // alertas estoque
    $('alertasEstoque').innerHTML = (r.alertas || []).map((p) => {
      const crit = p.estoque <= Math.ceil(p.minimo / 2);
      return `
      <div class="flex items-center justify-between text-[11px] bg-navy-950/50 p-2 rounded-lg">
        <div class="flex items-center gap-2">
          ${p.imagem ? `<img class="w-5 h-5 object-contain" src="${esc(p.imagem)}" alt="">` : '<i class="fa-solid fa-bottle-water text-slate-600"></i>'}
          <span class="font-bold">${esc(p.nome)}</span>
        </div>
        <div class="flex items-center gap-3">
          <span class="font-black ${crit ? 'text-danger' : 'text-warning'}">${p.estoque} un</span>
          <span class="${crit ? 'bg-danger' : 'bg-warning'} text-white text-[8px] px-2 py-0.5 rounded font-black uppercase">${crit ? 'Crítico' : 'Baixo'}</span>
        </div>
      </div>`;
    }).join('') || '<p class="text-xs text-slate-500">Estoque saudável</p>';
  } catch (e) {
    toast(e.message, 'erro');
  }
}

/* ================= PDV ================= */
let pdvProdutos = [];
$('pdvBusca').addEventListener('input', async (e) => {
  const term = e.target.value.trim();
  if (!term) { $('pdvSugestoes').classList.add('hidden'); renderCatalogoPDV(); return; }
  try {
    const r = await api('/api/produtos?term=' + encodeURIComponent(term));
    pdvProdutos = r.produtos.filter((p) => p.ativo);
    $('pdvSugestoes').innerHTML = pdvProdutos.slice(0, 8).map((p) => `
      <button onclick="addCarrinho(${p.id})" class="w-full flex items-center justify-between px-4 py-2.5 hover:bg-navy-900 text-left transition-colors">
        <span class="text-xs font-bold">${esc(p.nome)}</span>
        <span class="text-[10px] font-black text-gold">${fmt(p.preco)} <span class="text-slate-500">(${p.estoque} un)</span></span>
      </button>`).join('') || '<p class="px-4 py-2.5 text-xs text-slate-500">Nenhum produto encontrado</p>';
    $('pdvSugestoes').classList.remove('hidden');
    renderCatalogoPDV();
  } catch (e) { /* ignora */ }
});
$('pdvBusca').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && pdvProdutos.length) { addCarrinho(pdvProdutos[0].id); $('pdvBusca').value = ''; $('pdvSugestoes').classList.add('hidden'); }
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('#pdvBusca') && !e.target.closest('#pdvSugestoes')) $('pdvSugestoes').classList.add('hidden');
});

/* ================= PDV — CATÁLOGO ================= */
let pdvCategoriaAtual = '';
async function carregarPDV() {
  try {
    const r = await api('/api/produtos');
    pdvProdutos = r.produtos.filter((p) => p.ativo);
    renderCategoriasPDV();
    renderCatalogoPDV();
    carregarClientesPDV();
    setPagamento(PAGAMENTO);
  } catch (e) { /* ignora */ }
}
async function carregarClientesPDV() {
  try {
    const r = await api('/api/clientes');
    PDV_CLIENTES_LIST = r.clientes || [];
    const sel = $('pdvCliente');
    const atual = sel.value;
    sel.innerHTML = '<option value="">Consumidor Final</option>' + PDV_CLIENTES_LIST.map((c) => `<option value="${c.id}">${esc(c.nome)} (${c.pontos} pts)</option>`).join('');
    sel.value = atual;
  } catch (e) { /* ignora */ }
}
function selecionarClientePDV() {
  const id = parseInt($('pdvCliente').value) || 0;
  const c = PDV_CLIENTES_LIST.find((x) => x.id === id);
  if (!c) { PDV_CLIENTE = null; $('pdvClienteInfo').classList.add('hidden'); atualizarTotais(); return; }
  PDV_CLIENTE = { id: c.id, nome: c.nome, pontos: c.pontos || 0 };
  $('pdvPontos').textContent = c.pontos || 0;
  $('pdvPontosResgate').max = c.pontos || 0;
  $('pdvClienteInfo').classList.remove('hidden');
  atualizarTotais();
}
function renderCategoriasPDV() {
  const cats = ['Todos', ...Array.from(new Set(pdvProdutos.map((p) => p.categoria || 'Bebidas')))];
  $('pdvCategorias').innerHTML = cats.map((c) => `
    <button onclick="filtrarCategoria('${esc(c)}')" class="px-3 py-1.5 rounded-full text-[11px] font-black uppercase border transition-colors ${c === (pdvCategoriaAtual || 'Todos') ? 'bg-gold text-navy-950 border-gold' : 'bg-navy-900 text-slate-400 border-slate-800 hover:text-white'}">${esc(c)}</button>`).join('');
}
function filtrarCategoria(c) { pdvCategoriaAtual = c === 'Todos' ? '' : c; renderCategoriasPDV(); renderCatalogoPDV(); }
function renderCatalogoPDV() {
  const term = ($('pdvBusca').value || '').trim().toLowerCase();
  let lista = pdvProdutos;
  if (pdvCategoriaAtual) lista = lista.filter((p) => (p.categoria || 'Bebidas') === pdvCategoriaAtual);
  if (term) lista = lista.filter((p) => p.nome.toLowerCase().includes(term) || String(p.codigo_barras || '').includes(term));
  $('pdvCatalog').innerHTML = lista.map((p) => {
    const baixo = p.estoque <= p.minimo;
    return `<button onclick="addCarrinho(${p.id})" class="bg-navy-900 border border-slate-800 rounded-xl p-3 flex flex-col items-center text-center hover:border-gold transition-colors relative">
      ${baixo ? '<span class="absolute top-2 right-2 text-danger" title="Estoque baixo"><i class="fa-solid fa-triangle-exclamation text-sm"></i></span>' : ''}
      ${p.imagem ? `<img class="w-16 h-16 object-contain mb-2" src="${esc(p.imagem)}" alt="">` : '<i class="fa-solid fa-bottle-water text-3xl text-slate-600 w-16 mb-2"></i>'}
      <p class="text-[11px] font-black leading-tight mb-1 line-clamp-2">${esc(p.nome)}</p>
      <p class="text-[9px] ${baixo ? 'text-danger' : 'text-slate-500'} mb-1">${p.estoque} un</p>
      <p class="text-sm font-black text-gold">${fmt(precoEfetivo(p))}</p>
    </button>`;
  }).join('') || '<p class="text-slate-500 text-xs col-span-full text-center py-8">Nenhum produto encontrado</p>';
}
async function atualizarEstoqueBaixo() {
  try {
    const r = await api('/api/resumo');
    const n = r.estoque_baixo || 0;
    const badge = $('badgeEstoque');
    badge.textContent = n;
    badge.classList.toggle('hidden', n === 0);
    const kpi = $('kpiEstoqueBaixo'); if (kpi) kpi.textContent = n;
  } catch (e) { /* ignora */ }
}

function precoEfetivo(p) {
  return TIPO_VENDA === 'Atacado' ? Math.round(p.preco * 0.92 * 100) / 100 : p.preco;
}
function addCarrinho(id) {
  const p = pdvProdutos.find((x) => x.id === id);
  if (!p) return;
  const item = CARRINHO.find((i) => i.produto_id === id);
  if (item) item.qtd += 1;
  else CARRINHO.push({ produto_id: p.id, nome: p.nome, preco: p.preco, qtd: 1, imagem: p.imagem });
  $('pdvBusca').value = '';
  $('pdvSugestoes').classList.add('hidden');
  renderCarrinho();
}
function mudarQtd(id, delta) {
  const item = CARRINHO.find((i) => i.produto_id === id);
  if (!item) return;
  item.qtd += delta;
  if (item.qtd <= 0) CARRINHO = CARRINHO.filter((i) => i.produto_id !== id);
  renderCarrinho();
}
function removerItem(id) {
  CARRINHO = CARRINHO.filter((i) => i.produto_id !== id);
  renderCarrinho();
}
function renderCarrinho() {
  const vazio = CARRINHO.length === 0;
  $('cartVazio').classList.toggle('hidden', !vazio);
  $('cartItems').classList.toggle('hidden', vazio);
  $('cartItems').innerHTML = CARRINHO.map((i) => `
    <div class="bg-navy-950/50 p-3 rounded-xl border border-slate-800/50">
      <div class="flex gap-3">
        ${i.imagem ? `<img class="w-10 h-10 object-contain shrink-0" src="${esc(i.imagem)}" alt="">` : '<i class="fa-solid fa-bottle-water text-2xl text-slate-600 w-10 text-center shrink-0"></i>'}
        <div class="flex-1">
          <p class="text-[10px] font-black uppercase leading-tight">${esc(i.nome)}</p>
          <p class="text-[9px] text-slate-500 mt-0.5">${i.qtd} x ${fmt(precoEfetivo(i))}</p>
          <p class="text-xs font-black mt-1">${fmt(precoEfetivo(i) * i.qtd)}</p>
        </div>
        <div class="flex flex-col items-center gap-1">
          <div class="flex items-center gap-2 bg-navy-900 px-2 py-1 rounded-lg border border-slate-800">
            <button onclick="mudarQtd(${i.produto_id}, -1)" class="text-slate-500 hover:text-white"><i class="fa-solid fa-minus text-[10px]"></i></button>
            <span class="text-[10px] font-black w-3 text-center">${i.qtd}</span>
            <button onclick="mudarQtd(${i.produto_id}, 1)" class="text-slate-500 hover:text-white"><i class="fa-solid fa-plus text-[10px]"></i></button>
          </div>
          <button onclick="removerItem(${i.produto_id})" class="text-danger hover:text-red-400 mt-1"><i class="fa-solid fa-trash-can text-[10px]"></i></button>
        </div>
      </div>
    </div>`).join('');
  atualizarTotais();
}
function atualizarTotais() {
  const subtotal = CARRINHO.reduce((s, i) => s + precoEfetivo(i) * i.qtd, 0);
  const desconto = Math.min(parseFloat($('cartDesconto').value) || 0, subtotal);
  const pontosValor = parseFloat(CONFIG.pontos_valor || '0.05') || 0.05;
  let pontosResgate = parseInt($('pdvPontosResgate') ? $('pdvPontosResgate').value : 0) || 0;
  if (PDV_CLIENTE) pontosResgate = Math.min(pontosResgate, PDV_CLIENTE.pontos || 0);
  let descPontos = Math.round(pontosResgate * pontosValor * 100) / 100;
  if (descPontos > subtotal - desconto) descPontos = Math.max(subtotal - desconto, 0);
  $('cartSubtotal').textContent = fmt(subtotal);
  $('cartTotal').textContent = fmt(subtotal - desconto - descPontos);
  if ($('pdvDescontoPontos')) $('pdvDescontoPontos').textContent = fmt(descPontos);
  const trocoEl = $('pdvTroco');
  if (trocoEl) {
    const recebido = parseFloat($('pdvRecebido') ? $('pdvRecebido').value : 0) || 0;
    const total = subtotal - desconto - descPontos;
    const troco = (PAGAMENTO === 'Dinheiro' && recebido > 0) ? Math.max(recebido - total, 0) : 0;
    trocoEl.textContent = fmt(troco);
  }
}
function setTipoVenda(t) {
  TIPO_VENDA = t;
  $('pdvTipoVarejo').className = `flex-1 ${t === 'Varejo' ? 'bg-gold text-navy-950' : 'text-slate-500'} font-black py-2 rounded-lg text-xs uppercase tracking-tighter`;
  $('pdvTipoAtacado').className = `flex-1 ${t === 'Atacado' ? 'bg-gold text-navy-950' : 'text-slate-500'} font-black py-2 rounded-lg text-xs uppercase tracking-tighter`;
  renderCarrinho();
}
function setPagamento(p) {
  PAGAMENTO = p;
  const map = { Dinheiro: 'payDinheiro', PIX: 'payPix', 'Cartão': 'payCartao' };
  Object.entries(map).forEach(([k, id]) => {
    const b = $(id);
    const ativo = k === p;
    b.classList.toggle('ring-2', ativo);
    b.classList.toggle('ring-gold', ativo);
  });
  if ($('pdvRecebidoBox')) $('pdvRecebidoBox').classList.toggle('hidden', p !== 'Dinheiro');
  atualizarTotais();
}
async function finalizarVenda() {
  if (!CARRINHO.length) { toast('Carrinho vazio', 'erro'); return; }
  const desconto = parseFloat($('cartDesconto').value) || 0;
  const pontosResgate = PDV_CLIENTE ? (parseInt($('pdvPontosResgate') ? $('pdvPontosResgate').value : 0) || 0) : 0;
  const valorRecebido = PAGAMENTO === 'Dinheiro' ? (parseFloat($('pdvRecebido') ? $('pdvRecebido').value : 0) || 0) : 0;
  const payload = {
    itens: CARRINHO.map((i) => ({ produto_id: i.produto_id, quantidade: i.qtd, preco: precoEfetivo(i) })),
    tipo: TIPO_VENDA, pagamento: PAGAMENTO, desconto,
    cliente_id: PDV_CLIENTE ? PDV_CLIENTE.id : null,
    cliente_nome: PDV_CLIENTE ? PDV_CLIENTE.nome : 'Consumidor Final',
    pontos_resgate: pontosResgate,
    valor_recebido: valorRecebido,
  };
  if (!navigator.onLine) {
    enfileirarVendaOffline(payload);
    CARRINHO = []; $('cartDesconto').value = '0'; renderCarrinho();
    return;
  }
  try {
    const r = await api('/api/vendas', { method: 'POST', body: JSON.stringify(payload) });
    const v = r.venda;
    let msg = `Venda #${v.numero} registrada!`;
    if (PAGAMENTO === 'Dinheiro' && v.troco > 0) msg += ` Troco: ${fmt(v.troco)}`;
    toast(msg);
    if (PAGAMENTO === 'Dinheiro' && v.troco > 0) {
      mostrarTroco(v);
    } else {
      imprimirComprovante(v);
    }
    if (PAGAMENTO === 'PIX') mostrarPix(v.total);
    CARRINHO = [];
    $('cartDesconto').value = '0';
    if ($('pdvRecebido')) $('pdvRecebido').value = '0';
    if ($('pdvPontosResgate')) $('pdvPontosResgate').value = '0';
    if ($('pdvCliente')) $('pdvCliente').value = '';
    PDV_CLIENTE = null;
    if ($('pdvClienteInfo')) $('pdvClienteInfo').classList.add('hidden');
    renderCarrinho();
    carregarPDV();
    atualizarEstoqueBaixo();
    if (!$('panel-dashboard').classList.contains('hidden')) carregarDashboard();
  } catch (e) {
    if (e.message && /Failed to fetch|NetworkError|network/i.test(e.message)) {
      enfileirarVendaOffline(payload);
      CARRINHO = []; $('cartDesconto').value = '0'; renderCarrinho();
    } else {
      toast(e.message, 'erro');
    }
  }
}
function imprimirComprovante(v) {
  const itens = (v.itens || []).map((i) => `<tr><td>${esc(i.produto_nome)}</td><td>${i.quantidade}</td><td>${fmt(i.preco)}</td><td>${fmt(i.preco * i.quantidade)}</td></tr>`).join('');
  const w = window.open('', '_blank', 'width=380,height=600');
  w.document.write(`<html><head><title>Comprovante #${v.numero}</title><style>
    body{font-family:monospace;font-size:12px;padding:16px;color:#000}
    h1{font-size:14px;text-align:center;margin:0 0 4px}
    .c{text-align:center;font-size:10px;margin-bottom:12px}
    table{width:100%;border-collapse:collapse;margin:8px 0}
    td,th{padding:3px 2px;text-align:left;border-bottom:1px dashed #999}
    td:last-child,th:last-child{text-align:right}
    .t{font-weight:bold;font-size:14px;text-align:right;margin-top:8px}
    .r{display:flex;justify-content:space-between;font-size:11px;margin:2px 0}
    .sep{border-top:1px dashed #000;margin:8px 0}
  </style></head><body>
    <h1>DISTRIBUIDORA DO BATATA</h1>
    <div class="c">${esc($('cfgTelefone').value || '(93) 99123-4567')}<br>Comprovante de Venda</div>
    <div class="sep"></div>
    <div class="r"><span>Nº:</span><span>${esc(v.numero)}</span></div>
    <div class="r"><span>Data:</span><span>${esc(fmtData(v.data))}</span></div>
    <div class="r"><span>Tipo:</span><span>${esc(v.tipo)}</span></div>
    <div class="r"><span>Pagamento:</span><span>${esc(v.pagamento)}</span></div>
    <div class="r"><span>Cliente:</span><span>${esc(v.cliente_nome)}</span></div>
    <div class="sep"></div>
    <table><tr><th>Item</th><th>Qtd</th><th>Preço</th><th>Total</th></tr>${itens}</table>
    <div class="sep"></div>
    <div class="r"><span>Subtotal</span><span>${fmt(v.subtotal)}</span></div>
    <div class="r"><span>Desconto</span><span>${fmt(v.desconto)}</span></div>
    ${v.desconto_pontos ? `<div class="r"><span>Desconto Pontos</span><span>${fmt(v.desconto_pontos)}</span></div>` : ''}
    <div class="r"><span>ICMS (7%)</span><span>${fmt(v.icms)}</span></div>
    <div class="t">TOTAL: ${fmt(v.total)}</div>
    ${v.valor_recebido ? `<div class="r"><span>Recebido</span><span>${fmt(v.valor_recebido)}</span></div>` : ''}
    ${v.troco ? `<div class="r"><span>Troco</span><span>${fmt(v.troco)}</span></div>` : ''}
    <div class="sep"></div>
    <div class="c">Obrigado pela preferência!<br>Gelada no copo, alegria na mesa!</div>
    <script>window.onload=function(){window.print()}<\/script>
  </body></html>`);
  w.document.close();
}
function mostrarTroco(v) {
  abrirModal('Venda concluída', `
    <div class="text-center py-2">
      <p class="text-xs text-slate-400 mb-2">Venda #${esc(v.numero)} — Troco do cliente</p>
      <p class="text-5xl font-black text-success mb-4">${fmt(v.troco)}</p>
      <p class="text-[11px] text-slate-400">Recebido: ${fmt(v.valor_recebido)} · Total: ${fmt(v.total)}</p>
    </div>`, () => imprimirComprovante(v));
  $('modalConfirm').textContent = 'Imprimir Comprovante';
  $('modalConfirm').style.background = '#22c55e';
}

/* ================= PEDIDOS ================= */
  async function carregarPedidos() {
    try {
      const r = await api('/api/vendas');
      PEDS = r.vendas || [];
      renderPedidos(r.vendas);
  } catch (e) { toast(e.message, 'erro'); }
}
function renderPedidos(vendas) {
  const filtro = ($('pedFiltro').value || '').toLowerCase();
  const rows = vendas.filter((v) => !filtro || v.numero.includes(filtro) || (v.cliente_nome || '').toLowerCase().includes(filtro));
  $('pedTabela').innerHTML = rows.map((v) => `
    <tr class="border-t border-slate-800/50 hover:bg-navy-950/50 cursor-pointer" onclick="verPedido(${v.id})">
      <td class="px-4 py-3 font-black text-gold">#${esc(v.numero)}</td>
      <td class="px-4 py-3 text-slate-300">${esc(fmtData(v.data))}</td>
      <td class="px-4 py-3">${esc(v.cliente_nome)}</td>
      <td class="px-4 py-3"><span class="text-[10px] font-black ${v.tipo === 'Atacado' ? 'bg-info/20 text-info' : 'bg-success/20 text-success'} px-2 py-0.5 rounded">${esc(v.tipo)}</span></td>
      <td class="px-4 py-3 text-slate-300">${esc(v.pagamento)}</td>
      <td class="px-4 py-3 text-right font-black">${fmt(v.total)}</td>
      <td class="px-4 py-3 text-right"><button onclick="event.stopPropagation();enviarWhatsAppPedido(${v.id})" class="text-success hover:text-emerald-400 mr-2" title="WhatsApp"><i class="fa-brands fa-whatsapp"></i></button><button onclick="event.stopPropagation();verPedido(${v.id})" class="text-info hover:text-white"><i class="fa-solid fa-eye"></i></button></td>
    </tr>`).join('') || '<tr><td colspan="7" class="px-4 py-8 text-center text-slate-500 text-xs">Nenhum pedido encontrado</td></tr>';
}
$('pedFiltro').addEventListener('input', async () => {
  try { const r = await api('/api/vendas'); renderPedidos(r.vendas); } catch (e) { /* ignora */ }
});
async function verPedido(id) {
  try {
    const v = await api('/api/vendas/' + id);
    abrirModal('Pedido #' + v.numero, `
      <div class="grid grid-cols-2 gap-3 text-xs">
        <div class="bg-navy-950 rounded-lg p-3"><p class="text-slate-400 text-[10px] uppercase font-bold mb-1">Data</p><p class="font-black">${esc(fmtData(v.data))}</p></div>
        <div class="bg-navy-950 rounded-lg p-3"><p class="text-slate-400 text-[10px] uppercase font-bold mb-1">Cliente</p><p class="font-black">${esc(v.cliente_nome)}</p></div>
        <div class="bg-navy-950 rounded-lg p-3"><p class="text-slate-400 text-[10px] uppercase font-bold mb-1">Tipo</p><p class="font-black">${esc(v.tipo)}</p></div>
        <div class="bg-navy-950 rounded-lg p-3"><p class="text-slate-400 text-[10px] uppercase font-bold mb-1">Pagamento</p><p class="font-black">${esc(v.pagamento)}</p></div>
      </div>
      <table class="w-full text-xs">
        <thead class="text-[10px] uppercase text-slate-400"><tr><th class="text-left py-1">Item</th><th class="text-right py-1">Qtd</th><th class="text-right py-1">Preço</th><th class="text-right py-1">Total</th></tr></thead>
        <tbody>${(v.itens || []).map((i) => `<tr class="border-t border-slate-800/50"><td class="py-1.5">${esc(i.produto_nome)}</td><td class="py-1.5 text-right">${i.quantidade}</td><td class="py-1.5 text-right">${fmt(i.preco)}</td><td class="py-1.5 text-right font-black">${fmt(i.preco * i.quantidade)}</td></tr>`).join('')}</tbody>
      </table>
      <div class="border-t border-slate-800 pt-3 space-y-1 text-xs">
        <div class="flex justify-between"><span class="text-slate-400">Subtotal</span><span>${fmt(v.subtotal)}</span></div>
        <div class="flex justify-between"><span class="text-slate-400">Desconto</span><span>${fmt(v.desconto)}</span></div>
        ${v.desconto_pontos ? `<div class="flex justify-between"><span class="text-slate-400">Desconto Pontos</span><span>${fmt(v.desconto_pontos)}</span></div>` : ''}
        <div class="flex justify-between"><span class="text-slate-400">ICMS</span><span>${fmt(v.icms)}</span></div>
        <div class="flex justify-between text-sm font-black text-success"><span>Total</span><span>${fmt(v.total)}</span></div>
        ${v.valor_recebido ? `<div class="flex justify-between"><span class="text-slate-400">Recebido</span><span>${fmt(v.valor_recebido)}</span></div>` : ''}
        ${v.troco ? `<div class="flex justify-between"><span class="text-slate-400">Troco</span><span>${fmt(v.troco)}</span></div>` : ''}
      </div>
      ${USUARIO && USUARIO.perfil === 'admin' ? `<button onclick="emitirNFCe(${v.id})" class="mt-3 w-full bg-gold hover:bg-yellow-400 text-navy-950 font-black text-xs uppercase px-4 py-2 rounded-lg"><i class="fa-solid fa-file-invoice mr-1"></i>Emitir NFC-e</button>` : ''}`, null);
  } catch (e) { toast(e.message, 'erro'); }
}

/* ================= CLIENTES ================= */
  async function carregarClientes() {
    try {
      const r = await api('/api/clientes');
      CLI = r.clientes || [];
      $('cliTabela').innerHTML = r.clientes.map((c) => `
      <tr class="border-t border-slate-800/50 hover:bg-navy-950/50">
        <td class="px-4 py-3 font-bold">${esc(c.nome)}</td>
        <td class="px-4 py-3 text-slate-300">${esc(c.telefone)}</td>
        <td class="px-4 py-3 text-slate-300">${esc(c.endereco)}</td>
        <td class="px-4 py-3 text-right font-black text-gold">${c.pontos}</td>
        <td class="px-4 py-3 text-right">
          <button onclick="enviarWhatsAppCliente(${c.id})" class="text-success hover:text-emerald-400 mr-2" title="WhatsApp"><i class="fa-brands fa-whatsapp"></i></button>
          <button onclick="abrirFormCliente(${c.id})" class="text-info hover:text-white mr-2"><i class="fa-solid fa-pen"></i></button>
          <button onclick="excluirCliente(${c.id})" class="text-danger hover:text-red-400"><i class="fa-solid fa-trash"></i></button>
        </td>
      </tr>`).join('') || '<tr><td colspan="5" class="px-4 py-8 text-center text-slate-500 text-xs">Nenhum cliente cadastrado</td></tr>';
  } catch (e) { toast(e.message, 'erro'); }
}
function abrirFormCliente(id) {
  abrirModal(id ? 'Editar Cliente' : 'Novo Cliente', `
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Nome *</label><input id="fNome" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Telefone</label><input id="fTelefone" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Endereço</label><input id="fEndereco" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Pontos</label><input id="fPontos" type="number" value="0" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>`, async () => {
    const body = { nome: $('fNome').value, telefone: $('fTelefone').value, endereco: $('fEndereco').value, pontos: parseInt($('fPontos').value) || 0 };
    if (!body.nome) { toast('Informe o nome do cliente', 'erro'); return; }
    try {
      await api(id ? '/api/clientes/' + id : '/api/clientes', { method: 'POST', body: JSON.stringify(body) });
      toast('Cliente salvo!'); fecharModal(); carregarClientes();
    } catch (e) { toast(e.message, 'erro'); }
  });
  if (id) {
    api('/api/clientes').then((r) => {
      const c = r.clientes.find((x) => x.id === id);
      if (c) { $('fNome').value = c.nome; $('fTelefone').value = c.telefone; $('fEndereco').value = c.endereco; $('fPontos').value = c.pontos; }
    });
  }
}
async function excluirCliente(id) {
  if (!confirm('Excluir este cliente?')) return;
  try { await api('/api/clientes_del/' + id, { method: 'POST' }); toast('Cliente excluído'); carregarClientes(); } catch (e) { toast(e.message, 'erro'); }
}

/* ================= WHATSAPP ================= */
let wapClientes = [];
let wapSel = new Set();
let wapMensagens = [];
let wapMsgSel = null;
let wapFila = [];
let wapIdx = 0;
let WAP_CFG = {};

async function carregarWhatsapp() {
  try {
    const [c, m, cfg] = await Promise.all([api('/api/clientes'), api('/api/mensagens'), api('/api/config')]);
    wapClientes = c.clientes;
    wapMensagens = m.mensagens.filter((x) => x.ativo);
    WAP_CFG = cfg.config;
    renderWapClientes();
    renderWapMensagens();
  } catch (e) { toast(e.message, 'erro'); }
}
function msgPronta(texto, c) {
  const empresa = (WAP_CFG && WAP_CFG.nome_empresa) || 'Distribuidora do Batata';
  return String(texto || '')
    .replace(/\{nome\}/g, c.nome || 'Cliente')
    .replace(/\{empresa\}/g, empresa)
    .replace(/\{telefone\}/g, c.telefone || '');
}
function linkWap(telefone, texto) {
  const ddi = (WAP_CFG && WAP_CFG.whatsapp_ddi) || '55';
  let num = String(telefone || '').replace(/\D/g, '');
  if (num.startsWith('0')) num = num.slice(1);
  return 'https://wa.me/' + ddi + num + '?text=' + encodeURIComponent(texto);
}
function renderWapClientes() {
  const term = ($('wapBusca').value || '').toLowerCase();
  const lista = wapClientes.filter((c) => !term || c.nome.toLowerCase().includes(term));
  $('wapClientes').innerHTML = lista.map((c) => `
    <label class="flex items-center gap-3 bg-navy-950/50 border border-slate-800/50 rounded-lg px-3 py-2 cursor-pointer hover:bg-navy-950 transition-colors">
      <input type="checkbox" ${wapSel.has(c.id) ? 'checked' : ''} onchange="tocarClienteWap(${c.id}, this.checked)" class="accent-[#facc15]">
      <div class="flex-1 min-w-0">
        <p class="text-xs font-bold truncate">${esc(c.nome)}</p>
        <p class="text-[10px] text-slate-500">${esc(c.telefone || 'sem telefone')}</p>
      </div>
      ${wapSel.has(c.id) ? '<i class="fa-solid fa-check text-gold text-xs"></i>' : ''}
    </label>`).join('') || '<p class="text-xs text-slate-500">Nenhum cliente encontrado</p>';
  $('wapContador').textContent = wapSel.size + ' selecionado(s)';
  atualizarPreview();
}
function tocarClienteWap(id, checked) {
  if (checked) wapSel.add(id); else wapSel.delete(id);
  renderWapClientes();
}
function toggleTodosClientes() {
  const term = ($('wapBusca').value || '').toLowerCase();
  const lista = wapClientes.filter((c) => !term || c.nome.toLowerCase().includes(term));
  const todos = lista.length > 0 && lista.every((c) => wapSel.has(c.id));
  if (todos) lista.forEach((c) => wapSel.delete(c.id));
  else lista.forEach((c) => wapSel.add(c.id));
  renderWapClientes();
}
$('wapBusca').addEventListener('input', renderWapClientes);
function renderWapMensagens() {
  $('wapMensagens').innerHTML = wapMensagens.map((m) => `
    <button onclick="selecionarMsg(${m.id})" class="text-left bg-navy-950/50 border ${wapMsgSel && wapMsgSel.id === m.id ? 'border-gold' : 'border-slate-800/50'} rounded-xl p-3 hover:border-gold transition-colors">
      <p class="text-[11px] font-black uppercase">${esc(m.nome)}</p>
      <p class="text-[10px] text-slate-500 mt-1 truncate">${esc(m.texto)}</p>
    </button>`).join('') || '<p class="text-xs text-slate-500 col-span-2">Nenhuma mensagem. Crie uma em "Configurar WhatsApp".</p>';
  atualizarPreview();
}
function selecionarMsg(id) {
  wapMsgSel = wapMensagens.find((m) => m.id === id) || null;
  renderWapMensagens();
}
function atualizarPreview() {
  const primeiro = wapClientes.find((c) => wapSel.has(c.id)) || wapClientes[0] || { nome: 'Cliente', telefone: '' };
  if (!wapMsgSel) { $('wapPreview').textContent = 'Escolha uma mensagem pré-pronta para ver a pré-visualização.'; return; }
  $('wapPreview').textContent = msgPronta(wapMsgSel.texto, primeiro);
}
function iniciarEnvioWhatsapp() {
  const ids = [...wapSel];
  if (!ids.length) { toast('Selecione ao menos um cliente', 'erro'); return; }
  if (!wapMsgSel) { toast('Escolha uma mensagem pré-pronta', 'erro'); return; }
  wapFila = ids.map((id) => {
    const c = wapClientes.find((x) => x.id === id);
    return { nome: c.nome, telefone: c.telefone, texto: msgPronta(wapMsgSel.texto, c) };
  });
  wapIdx = 0;
  mostrarPassoWap();
}
function mostrarPassoWap() {
  if (wapIdx >= wapFila.length) {
    fecharModal();
    toast('Envio concluído!');
    wapFila = [];
    return;
  }
  const c = wapFila[wapIdx];
  const ultimo = wapIdx === wapFila.length - 1;
  abrirModal(`Mensagem ${wapIdx + 1} de ${wapFila.length}`, `
    <p class="text-xs font-black">${esc(c.nome)}</p>
    <p class="text-[11px] text-slate-400 mb-3"><i class="fa-brands fa-whatsapp text-success mr-1"></i>${esc(c.telefone || 'sem telefone cadastrado')}</p>
    <div class="bg-navy-950 border border-slate-800 rounded-xl p-3 text-xs text-slate-300 whitespace-pre-wrap max-h-48 overflow-y-auto no-scrollbar">${esc(c.texto)}</div>`, null);
  $('modalCancel').textContent = 'Pular';
  $('modalConfirm').textContent = ultimo ? 'Concluir' : 'Abrir no WhatsApp →';
  $('modalConfirm').style.background = '#22c55e';
  $('modalCancel').onclick = () => { wapIdx++; mostrarPassoWap(); };
  modalOnConfirm = () => {
    if (c.telefone) window.open(linkWap(c.telefone, c.texto), '_blank');
    wapIdx++;
    mostrarPassoWap();
  };
}
async function abrirConfigWhatsapp() {
  let cfg = {};
  try { cfg = (await api('/api/config')).config; } catch (e) { /* usa padrao */ }
  let mens = [];
  try { mens = (await api('/api/mensagens')).mensagens; } catch (e) { /* usa padrao */ }
  abrirModal('Configurar WhatsApp', `
    <div class="bg-success/10 border border-success/30 rounded-xl p-3 text-[11px] text-success font-bold"><i class="fa-solid fa-circle-info mr-1"></i>O sistema abre o WhatsApp com a mensagem pronta — é só apertar enviar.</div>
    <div class="grid grid-cols-2 gap-3">
      <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">DDI (código do país)</label><input id="fDdi" value="${esc(cfg.whatsapp_ddi || '55')}" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
      <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Teste de envio</label><input id="fTeste" placeholder="(93) 99999-9999" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    </div>
    <button onclick="testarWhatsapp()" class="bg-info hover:bg-blue-500 text-white font-black text-xs uppercase px-4 py-2 rounded-lg transition-colors"><i class="fa-brands fa-whatsapp mr-1"></i>Enviar Teste</button>
    <p class="text-[10px] font-bold uppercase text-slate-400 pt-2">Mensagens pré-prontas</p>
    <div class="space-y-2 max-h-44 overflow-y-auto no-scrollbar pr-1">
      ${mens.map((m) => `
        <div class="flex items-center justify-between bg-navy-950 rounded-lg px-3 py-2">
          <div class="flex-1 min-w-0">
            <p class="text-xs font-black">${esc(m.nome)}</p>
            <p class="text-[10px] text-slate-500 truncate">${esc(m.texto)}</p>
          </div>
          <button onclick="abrirFormMensagem(${m.id})" class="text-info hover:text-white ml-2"><i class="fa-solid fa-pen"></i></button>
          <button onclick="excluirMensagem(${m.id})" class="text-danger hover:text-red-400 ml-2"><i class="fa-solid fa-trash"></i></button>
        </div>`).join('')}
      <button onclick="abrirFormMensagem()" class="w-full border border-dashed border-slate-700 rounded-lg py-2 text-xs font-bold text-slate-400 hover:text-white transition-colors"><i class="fa-solid fa-plus mr-1"></i>Nova mensagem</button>
    </div>`, async () => {
    try {
      await api('/api/config', { method: 'POST', body: JSON.stringify({ whatsapp_ddi: $('fDdi').value || '55' }) });
      toast('Configurações salvas!'); fecharModal();
    } catch (e) { toast(e.message, 'erro'); }
  });
}
function testarWhatsapp() {
  const tel = $('fTeste').value;
  if (!tel) { toast('Informe um número para o teste', 'erro'); return; }
  const ddi = $('fDdi').value || '55';
  const empresa = (WAP_CFG && WAP_CFG.nome_empresa) || 'Distribuidora do Batata';
  window.open(linkWap(tel, `Teste da ${empresa} — mensagem do WhatsApp funcionando!`), '_blank');
  toast('Abrindo WhatsApp de teste...', 'info');
}
async function abrirFormMensagem(id) {
  let m = null;
  if (id) { try { m = (await api('/api/mensagens')).mensagens.find((x) => x.id === id); } catch (e) { /* ignora */ } }
  abrirModal(id ? 'Editar Mensagem' : 'Nova Mensagem', `
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Nome *</label><input id="fNome" value="${esc(m ? m.nome : '')}" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Mensagem</label><textarea id="fTexto" rows="5" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold">${esc(m ? m.texto : '')}</textarea></div>
    <p class="text-[10px] text-slate-500">Dicas: use {nome}, {empresa} e {telefone} para personalizar.</p>
    <label class="flex items-center gap-2 text-xs font-bold"><input id="fAtivo" type="checkbox" ${!m || m.ativo ? 'checked' : ''}> Mensagem ativa</label>`, async () => {
    const body = { nome: $('fNome').value, texto: $('fTexto').value, ativo: $('fAtivo').checked ? 1 : 0 };
    if (!body.nome) { toast('Informe o nome da mensagem', 'erro'); return; }
    try {
      await api(id ? '/api/mensagens/' + id : '/api/mensagens', { method: 'POST', body: JSON.stringify(body) });
      toast('Mensagem salva!'); fecharModal(); abrirConfigWhatsapp();
    } catch (e) { toast(e.message, 'erro'); }
  });
}
async function excluirMensagem(id) {
  if (!confirm('Excluir esta mensagem?')) return;
  try { await api('/api/mensagens_del/' + id, { method: 'POST' }); toast('Mensagem excluída'); abrirConfigWhatsapp(); } catch (e) { toast(e.message, 'erro'); }
}

/* ================= PRODUTOS ================= */
async function carregarProdutos() {
  try {
    const r = await api('/api/produtos');
    $('prodTabela').innerHTML = r.produtos.map((p) => `
      <tr class="border-t border-slate-800/50 hover:bg-navy-950/50">
        <td class="px-4 py-3"><div class="flex items-center gap-3">${p.imagem ? `<img class="w-8 h-8 object-contain" src="${esc(p.imagem)}" alt="">` : '<i class="fa-solid fa-bottle-water text-slate-600 w-8 text-center"></i>'}<div><p class="font-bold text-xs">${esc(p.nome)}</p><p class="text-[10px] text-slate-500">${esc(p.codigo_barras)}</p></div></div></td>
        <td class="px-4 py-3 text-slate-300 text-xs">${esc(p.categoria)}</td>
        <td class="px-4 py-3 text-right font-black text-gold">${fmt(p.preco)}</td>
        <td class="px-4 py-3 text-right ${p.estoque <= p.minimo ? 'text-danger font-black' : 'text-slate-300'}">${p.estoque}</td>
        <td class="px-4 py-3 text-right text-slate-300 text-xs">${p.icms}%</td>
        <td class="px-4 py-3 text-right">
          <button onclick="abrirFormProduto(${p.id})" class="text-info hover:text-white mr-2"><i class="fa-solid fa-pen"></i></button>
          <button onclick="excluirProduto(${p.id})" class="text-danger hover:text-red-400"><i class="fa-solid fa-trash"></i></button>
        </td>
      </tr>`).join('') || '<tr><td colspan="6" class="px-4 py-8 text-center text-slate-500 text-xs">Nenhum produto cadastrado</td></tr>';
  } catch (e) { toast(e.message, 'erro'); }
}
function abrirFormProduto(id) {
  abrirModal(id ? 'Editar Produto' : 'Novo Produto', `
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Nome *</label><input id="fNome" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div class="grid grid-cols-2 gap-3">
      <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Preço (R$)</label><input id="fPreco" type="number" step="0.01" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
      <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Custo (R$)</label><input id="fCusto" type="number" step="0.01" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
      <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Estoque</label><input id="fEstoque" type="number" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
      <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Mínimo</label><input id="fMinimo" type="number" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
      <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">ICMS (%)</label><input id="fIcms" type="number" step="0.1" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
      <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Categoria</label><input id="fCategoria" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    </div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Código de Barras</label><input id="fCodigo" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">URL da Imagem</label><input id="fImagem" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <label class="flex items-center gap-2 text-xs font-bold"><input id="fAtivo" type="checkbox" checked> Produto ativo</label>`, async () => {
    const body = {
      nome: $('fNome').value, preco: parseFloat($('fPreco').value) || 0, custo: parseFloat($('fCusto').value) || 0,
      estoque: parseInt($('fEstoque').value) || 0, minimo: parseInt($('fMinimo').value) || 0,
      icms: parseFloat($('fIcms').value) || 0, categoria: $('fCategoria').value, codigo_barras: $('fCodigo').value,
      imagem: $('fImagem').value, ativo: $('fAtivo').checked ? 1 : 0,
    };
    if (!body.nome) { toast('Informe o nome do produto', 'erro'); return; }
    try {
      await api(id ? '/api/produtos/' + id : '/api/produtos', { method: 'POST', body: JSON.stringify(body) });
      toast('Produto salvo!'); fecharModal(); carregarProdutos();
    } catch (e) { toast(e.message, 'erro'); }
  });
  if (id) {
    api('/api/produtos').then((r) => {
      const p = r.produtos.find((x) => x.id === id);
      if (p) {
        $('fNome').value = p.nome; $('fPreco').value = p.preco; $('fCusto').value = p.custo; $('fEstoque').value = p.estoque;
        $('fMinimo').value = p.minimo; $('fIcms').value = p.icms; $('fCategoria').value = p.categoria; $('fCodigo').value = p.codigo_barras;
        $('fImagem').value = p.imagem; $('fAtivo').checked = !!p.ativo;
      }
    });
  }
}
async function excluirProduto(id) {
  if (!confirm('Excluir este produto?')) return;
  try { await api('/api/produtos_del/' + id, { method: 'POST' }); toast('Produto excluído'); carregarProdutos(); } catch (e) { toast(e.message, 'erro'); }
}

/* ================= ESTOQUE ================= */
async function carregarEstoque() {
  try {
    const r = await api('/api/produtos');
    $('estTabela').innerHTML = r.produtos.map((p) => {
      const baixo = p.estoque <= p.minimo;
      return `
      <tr class="border-t border-slate-800/50 hover:bg-navy-950/50">
        <td class="px-4 py-3 font-bold text-xs">${esc(p.nome)}</td>
        <td class="px-4 py-3 text-right font-black ${baixo ? 'text-danger' : 'text-success'}">${p.estoque}</td>
        <td class="px-4 py-3 text-right text-slate-400">${p.minimo}</td>
        <td class="px-4 py-3"><span class="text-[10px] font-black ${baixo ? 'bg-danger/20 text-danger' : 'bg-success/20 text-success'} px-2 py-0.5 rounded uppercase">${baixo ? 'Baixo' : 'OK'}</span></td>
        <td class="px-4 py-3 text-right">
          <button onclick="ajustarEstoque(${p.id}, 1)" class="bg-success/20 text-success hover:bg-success/30 border border-success/30 rounded-lg px-2 py-1 text-[10px] font-black mr-1"><i class="fa-solid fa-plus"></i> Entrada</button>
          <button onclick="ajustarEstoque(${p.id}, -1)" class="bg-danger/20 text-danger hover:bg-danger/30 border border-danger/30 rounded-lg px-2 py-1 text-[10px] font-black"><i class="fa-solid fa-minus"></i> Saída</button>
        </td>
      </tr>`;
    }).join('') || '<tr><td colspan="5" class="px-4 py-8 text-center text-slate-500 text-xs">Nenhum produto</td></tr>';
  } catch (e) { toast(e.message, 'erro'); }
}
function ajustarEstoque(id, sinal) {
  abrirModal(sinal > 0 ? 'Entrada de Estoque' : 'Saída de Estoque', `
    <p class="text-xs text-slate-400">Quantidade a ${sinal > 0 ? 'adicionar' : 'remover'}:</p>
    <input id="fQtd" type="number" min="1" value="1" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold">`, async () => {
    const q = parseInt($('fQtd').value) || 0;
    if (q <= 0) { toast('Quantidade inválida', 'erro'); return; }
    try {
      await api('/api/estoque/' + id, { method: 'POST', body: JSON.stringify({ delta: sinal * q }) });
      toast('Estoque atualizado!'); fecharModal(); carregarEstoque();
    } catch (e) { toast(e.message, 'erro'); }
  });
}

/* ================= FORNECEDORES ================= */
  async function carregarFornecedores() {
    try {
      const r = await api('/api/fornecedores');
      FORN = r.fornecedores || [];
      $('forTabela').innerHTML = r.fornecedores.map((f) => `
      <tr class="border-t border-slate-800/50 hover:bg-navy-950/50">
        <td class="px-4 py-3 font-bold">${esc(f.nome)}</td>
        <td class="px-4 py-3 text-slate-300">${esc(f.contato)}</td>
        <td class="px-4 py-3 text-slate-300">${esc(f.telefone)}</td>
        <td class="px-4 py-3 text-slate-300">${esc(f.email)}</td>
        <td class="px-4 py-3 text-right">
          <button onclick="enviarWhatsAppFornecedor(${f.id})" class="text-success hover:text-emerald-400 mr-2" title="WhatsApp"><i class="fa-brands fa-whatsapp"></i></button>
          <button onclick="abrirFormFornecedor(${f.id})" class="text-info hover:text-white mr-2"><i class="fa-solid fa-pen"></i></button>
          <button onclick="excluirFornecedor(${f.id})" class="text-danger hover:text-red-400"><i class="fa-solid fa-trash"></i></button>
        </td>
      </tr>`).join('') || '<tr><td colspan="5" class="px-4 py-8 text-center text-slate-500 text-xs">Nenhum fornecedor</td></tr>';
  } catch (e) { toast(e.message, 'erro'); }
}
function abrirFormFornecedor(id) {
  abrirModal(id ? 'Editar Fornecedor' : 'Novo Fornecedor', `
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Nome *</label><input id="fNome" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Contato</label><input id="fContato" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Telefone</label><input id="fTelefone" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">E-mail</label><input id="fEmail" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>`, async () => {
    const body = { nome: $('fNome').value, contato: $('fContato').value, telefone: $('fTelefone').value, email: $('fEmail').value };
    if (!body.nome) { toast('Informe o nome do fornecedor', 'erro'); return; }
    try {
      await api(id ? '/api/fornecedores/' + id : '/api/fornecedores', { method: 'POST', body: JSON.stringify(body) });
      toast('Fornecedor salvo!'); fecharModal(); carregarFornecedores();
    } catch (e) { toast(e.message, 'erro'); }
  });
  if (id) {
    api('/api/fornecedores').then((r) => {
      const f = r.fornecedores.find((x) => x.id === id);
      if (f) { $('fNome').value = f.nome; $('fContato').value = f.contato; $('fTelefone').value = f.telefone; $('fEmail').value = f.email; }
    });
  }
}
async function excluirFornecedor(id) {
  if (!confirm('Excluir este fornecedor?')) return;
  try { await api('/api/fornecedores_del/' + id, { method: 'POST' }); toast('Fornecedor excluído'); carregarFornecedores(); } catch (e) { toast(e.message, 'erro'); }
}

/* ================= FINANCEIRO ================= */
async function carregarFinanceiro() {
  try {
    const [c, m] = await Promise.all([api('/api/caixa'), api('/api/movimentacoes')]);
    const cx = c.caixa;
    const aberto = cx && cx.aberto;
    $('caixaStatus').innerHTML = aberto
      ? `<span class="bg-success/20 text-success px-3 py-1 rounded-lg uppercase text-[11px]"><i class="fa-solid fa-circle text-[8px] mr-1"></i>Caixa Aberto desde ${esc(fmtData(cx.aberto_em))}</span>`
      : `<span class="bg-danger/20 text-danger px-3 py-1 rounded-lg uppercase text-[11px]"><i class="fa-solid fa-circle text-[8px] mr-1"></i>Caixa Fechado</span>`;
    $('caixaSaldoInicial').textContent = fmt(cx ? cx.saldo_inicial : 0);
    $('caixaDinheiro').textContent = fmt(cx ? cx.total_dinheiro : 0);
    $('caixaPix').textContent = fmt(cx ? cx.total_pix : 0);
    $('caixaCartao').textContent = fmt(cx ? cx.total_cartao : 0);
    $('caixaTotal').textContent = fmt(cx ? cx.saldo_inicial + cx.total_dinheiro + cx.total_pix + cx.total_cartao : 0);
    $('btnAbrirCaixa').classList.toggle('hidden', !!aberto);
    $('btnFecharCaixa').classList.toggle('hidden', !aberto);
    $('movTabela').innerHTML = m.movimentacoes.map((mv) => {
      const neg = mv.tipo === 'Saída' || mv.tipo === 'Sangria';
      return `
      <tr class="border-t border-slate-800/50">
        <td class="px-3 py-2 text-xs text-slate-400">${esc(fmtData(mv.data))}</td>
        <td class="px-3 py-2 text-xs"><span class="font-black ${neg ? 'text-danger' : 'text-success'}">${esc(mv.tipo)}</span></td>
        <td class="px-3 py-2 text-xs text-slate-300">${esc(mv.descricao)}</td>
        <td class="px-3 py-2 text-xs text-right font-black ${neg ? 'text-danger' : 'text-success'}">${neg ? '-' : '+'}${fmt(mv.valor)}</td>
      </tr>`;
    }).join('') || '<tr><td colspan="4" class="px-3 py-6 text-center text-slate-500 text-xs">Sem movimentações</td></tr>';
  } catch (e) { toast(e.message, 'erro'); }
}
function abrirFormCaixa() {
  abrirModal('Abrir Caixa', `
    <p class="text-xs text-slate-400">Informe o saldo inicial em dinheiro:</p>
    <input id="fSaldo" type="number" step="0.01" value="0" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold">`, async () => {
    try {
      await api('/api/caixa/abrir', { method: 'POST', body: JSON.stringify({ saldo_inicial: parseFloat($('fSaldo').value) || 0 }) });
      toast('Caixa aberto!'); fecharModal(); carregarFinanceiro();
    } catch (e) { toast(e.message, 'erro'); }
  });
}
async function fecharCaixa() {
  if (!confirm('Fechar o caixa? As vendas serão totalizadas.')) return;
  try {
    const r = await api('/api/caixa/fechar', { method: 'POST' });
    toast(`Caixa fechado — total ${fmt(r.caixa.total)}`);
    carregarFinanceiro();
  } catch (e) { toast(e.message, 'erro'); }
}
function abrirFormMov() {
  abrirModal('Nova Movimentação', `
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Tipo</label>
      <select id="fTipo" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold">
        <option>Entrada</option><option>Saída</option>
      </select></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Valor (R$)</label><input id="fValor" type="number" step="0.01" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Descrição</label><input id="fDesc" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>`, async () => {
    try {
      await api('/api/movimentacoes', { method: 'POST', body: JSON.stringify({ tipo: $('fTipo').value, valor: parseFloat($('fValor').value) || 0, descricao: $('fDesc').value }) });
      toast('Movimentação registrada!'); fecharModal(); carregarFinanceiro();
    } catch (e) { toast(e.message, 'erro'); }
  });
}

/* ================= ENTREGAS ================= */
  async function carregarEntregas() {
    try {
      const r = await api('/api/entregas');
      ENT = r.entregas || [];
      const cores = { 'Pendente': 'bg-warning/20 text-warning', 'Em Rota': 'bg-info/20 text-info', 'Entregue': 'bg-success/20 text-success' };
    $('entTabela').innerHTML = r.entregas.map((e) => `
      <tr class="border-t border-slate-800/50 hover:bg-navy-950/50">
        <td class="px-4 py-3 font-bold text-xs">${esc(e.cliente)}</td>
        <td class="px-4 py-3 text-slate-300 text-xs">${esc(e.endereco)}</td>
        <td class="px-4 py-3">
          <select onchange="mudarStatusEntrega(${e.id}, this.value)" class="bg-navy-950 border border-slate-800 rounded-lg px-2 py-1 text-[10px] font-black focus:outline-none focus:border-gold">
            ${['Pendente', 'Em Rota', 'Entregue'].map((s) => `<option ${s === e.status ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </td>
        <td class="px-4 py-3 text-slate-300 text-xs">${esc(e.motorista)}</td>
        <td class="px-4 py-3 text-right">
          <button onclick="enviarWhatsAppEntrega(${e.id})" class="text-success hover:text-emerald-400 mr-2" title="WhatsApp"><i class="fa-brands fa-whatsapp"></i></button>
          <button onclick="abrirFormEntrega(${e.id})" class="text-info hover:text-white mr-2"><i class="fa-solid fa-pen"></i></button>
          <button onclick="excluirEntrega(${e.id})" class="text-danger hover:text-red-400"><i class="fa-solid fa-trash"></i></button>
        </td>
      </tr>`).join('') || '<tr><td colspan="5" class="px-4 py-8 text-center text-slate-500 text-xs">Nenhuma entrega</td></tr>';
  } catch (e) { toast(e.message, 'erro'); }
}
async function mudarStatusEntrega(id, status) {
  try { await api('/api/entregas/' + id, { method: 'POST', body: JSON.stringify({ status }) }); toast('Status atualizado'); } catch (e) { toast(e.message, 'erro'); }
}
function abrirFormEntrega(id) {
  abrirModal(id ? 'Editar Entrega' : 'Nova Entrega', `
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Cliente *</label><input id="fCliente" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Endereço</label><input id="fEndereco" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Motorista</label><input id="fMotorista" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Status</label>
      <select id="fStatus" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold">
        <option>Pendente</option><option>Em Rota</option><option>Entregue</option>
      </select></div>`, async () => {
    const body = { cliente: $('fCliente').value, endereco: $('fEndereco').value, motorista: $('fMotorista').value, status: $('fStatus').value };
    if (!body.cliente) { toast('Informe o cliente', 'erro'); return; }
    try {
      await api(id ? '/api/entregas/' + id : '/api/entregas', { method: 'POST', body: JSON.stringify(body) });
      toast('Entrega salva!'); fecharModal(); carregarEntregas();
    } catch (e) { toast(e.message, 'erro'); }
  });
  if (id) {
    api('/api/entregas').then((r) => {
      const e = r.entregas.find((x) => x.id === id);
      if (e) { $('fCliente').value = e.cliente; $('fEndereco').value = e.endereco; $('fMotorista').value = e.motorista; $('fStatus').value = e.status; }
    });
  }
}
async function excluirEntrega(id) {
  if (!confirm('Excluir esta entrega?')) return;
  try { await api('/api/entregas_del/' + id, { method: 'POST' }); toast('Entrega excluída'); carregarEntregas(); } catch (e) { toast(e.message, 'erro'); }
}

/* ================= COMBOS / PROMOÇÕES ================= */
let comboItens = [];
  async function carregarCombos() {
    try {
      const r = await api('/api/combos');
      COMBOS = r.combos || [];
      $('comboTabela').innerHTML = r.combos.map((c) => `
      <tr class="border-t border-slate-800/50 hover:bg-navy-950/50">
        <td class="px-4 py-3 font-bold text-xs">${esc(c.nome)}</td>
        <td class="px-4 py-3 text-right font-black text-gold">${fmt(c.preco)}</td>
        <td class="px-4 py-3"><span class="text-[10px] font-black ${c.ativo ? 'bg-success/20 text-success' : 'bg-slate-700/30 text-slate-400'} px-2 py-0.5 rounded uppercase">${c.ativo ? 'Ativo' : 'Inativo'}</span></td>
        <td class="px-4 py-3 text-right">
          <button onclick="enviarWhatsAppCombo(${c.id})" class="text-success hover:text-emerald-400 mr-2" title="Divulgar"><i class="fa-brands fa-whatsapp"></i></button>
          <button onclick="excluirCombo(${c.id})" class="text-danger hover:text-red-400"><i class="fa-solid fa-trash"></i></button>
        </td>
      </tr>`).join('') || '<tr><td colspan="4" class="px-4 py-8 text-center text-slate-500 text-xs">Nenhum combo</td></tr>';
  } catch (e) { toast(e.message, 'erro'); }
}
async function abrirFormCombo() {
  comboItens = [];
  const r = await api('/api/produtos');
  const prods = r.produtos.filter((p) => p.ativo);
  abrirModal('Novo Combo', `
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Nome do Combo *</label><input id="fNome" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Preço (R$)</label><input id="fPreco" type="number" step="0.01" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div class="flex gap-2 items-end">
      <div class="flex-1"><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Adicionar Produto</label>
        <select id="fProduto" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-3 text-xs focus:outline-none focus:border-gold">
          ${prods.map((p) => `<option value="${p.id}">${esc(p.nome)} — ${fmt(p.preco)}</option>`).join('')}
        </select></div>
      <div class="w-20"><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Qtd</label><input id="fQtd" type="number" min="1" value="1" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-2 text-xs focus:outline-none focus:border-gold"></div>
      <button onclick="addComboItem()" class="bg-info text-white font-black text-xs px-3 py-2 rounded-lg"><i class="fa-solid fa-plus"></i></button>
    </div>
    <div id="comboLista" class="space-y-1"></div>
    <label class="flex items-center gap-2 text-xs font-bold"><input id="fAtivo" type="checkbox" checked> Combo ativo</label>`, async () => {
    const body = { nome: $('fNome').value, preco: parseFloat($('fPreco').value) || 0, ativo: $('fAtivo').checked ? 1 : 0, itens: comboItens };
    if (!body.nome || !comboItens.length) { toast('Informe o nome e ao menos 1 produto', 'erro'); return; }
    try {
      await api('/api/combos', { method: 'POST', body: JSON.stringify(body) });
      toast('Combo criado!'); fecharModal(); carregarCombos();
    } catch (e) { toast(e.message, 'erro'); }
  });
}
function addComboItem() {
  const sel = $('fProduto');
  const nome = sel.options[sel.selectedIndex].text.split(' — ')[0];
  const qtd = parseInt($('fQtd').value) || 1;
  comboItens.push({ produto_id: parseInt(sel.value), quantidade: qtd, nome });
  $('comboLista').innerHTML = comboItens.map((i, idx) => `
    <div class="flex items-center justify-between bg-navy-950 rounded-lg px-3 py-2 text-xs">
      <span class="font-bold">${esc(i.nome)} <span class="text-slate-500">x${i.quantidade}</span></span>
      <button onclick="comboItens.splice(${idx},1);addComboItem()" class="text-danger"><i class="fa-solid fa-xmark"></i></button>
    </div>`).join('');
}
async function excluirCombo(id) {
  if (!confirm('Excluir este combo?')) return;
  try { await api('/api/combos_del/' + id, { method: 'POST' }); toast('Combo excluído'); carregarCombos(); } catch (e) { toast(e.message, 'erro'); }
}

/* ================= RELATÓRIOS ================= */
function periodo() {
  return { de: $('relDe').value, ate: $('relAte').value };
}
async function relVendas() {
  try {
    const { de, ate } = periodo();
    const r = await api('/api/relatorios/vendas?de=' + de + '&ate=' + ate);
    relAtual = { tipo: 'vendas', dados: r };
    $('relTitulo').textContent = 'Relatório de Vendas';
    const th = $('relTabela').closest('table').querySelector('thead');
    if (th) th.innerHTML = '<tr><th class="text-left px-3 py-2">Nº</th><th class="text-left px-3 py-2">Data</th><th class="text-left px-3 py-2">Cliente</th><th class="text-left px-3 py-2">Pagamento</th><th class="text-right px-3 py-2">Total</th></tr>';
    $('relTotal').textContent = 'Total: ' + fmt(r.total);
    $('relTabela').innerHTML = r.vendas.map((v) => `
      <tr class="border-t border-slate-800/50">
        <td class="px-3 py-2 text-xs font-black text-gold">#${esc(v.numero)}</td>
        <td class="px-3 py-2 text-xs text-slate-400">${esc(fmtData(v.data))}</td>
        <td class="px-3 py-2 text-xs">${esc(v.cliente_nome)}</td>
        <td class="px-3 py-2 text-xs text-slate-400">${esc(v.pagamento)}</td>
        <td class="px-3 py-2 text-xs text-right font-black">${fmt(v.total)}</td>
      </tr>`).join('') || '<tr><td colspan="5" class="px-3 py-6 text-center text-slate-500 text-xs">Nenhuma venda no período</td></tr>';
    const dias = Object.keys(r.por_dia || {}).sort();
    desenharGrafico('relChart', [{
      x: dias.map((d) => d.slice(8, 10) + '/' + d.slice(5, 7)), y: dias.map((d) => r.por_dia[d]),
      type: 'bar', marker: { color: '#facc15' },
    }], {
      paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', margin: { t: 10, r: 10, b: 30, l: 40 }, showlegend: false,
      xaxis: { gridcolor: '#1e293b', tickfont: { size: 9, color: '#64748b' }, fixedrange: true },
      yaxis: { gridcolor: '#1e293b', tickfont: { size: 9, color: '#64748b' }, tickprefix: 'R$ ', fixedrange: true },
    });
  } catch (e) { toast(e.message, 'erro'); }
}
async function relProdutos() {
  try {
    const { de, ate } = periodo();
    const r = await api('/api/relatorios/produtos?de=' + de + '&ate=' + ate);
    relAtual = { tipo: 'produtos', dados: r.produtos };
    $('relTitulo').textContent = 'Relatório de Produtos';
    $('relTotal').textContent = '';
    $('relTabela').innerHTML = r.produtos.map((p, i) => `
      <tr class="border-t border-slate-800/50">
        <td class="px-3 py-2 text-xs font-black text-gold">${i + 1}</td>
        <td class="px-3 py-2 text-xs font-bold">${esc(p.nome)}</td>
        <td class="px-3 py-2 text-xs text-right">${p.qtd} un</td>
        <td class="px-3 py-2 text-xs text-right font-black">${fmt(p.total)}</td>
      </tr>`).join('') || '<tr><td colspan="4" class="px-3 py-6 text-center text-slate-500 text-xs">Sem dados no período</td></tr>';
    desenharGrafico('relChart', [{
      x: r.produtos.map((p) => p.nome), y: r.produtos.map((p) => p.qtd),
      type: 'bar', marker: { color: '#3b82f6' },
    }], {
      paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', margin: { t: 10, r: 10, b: 60, l: 40 }, showlegend: false,
      xaxis: { gridcolor: '#1e293b', tickfont: { size: 8, color: '#64748b' }, fixedrange: true },
      yaxis: { gridcolor: '#1e293b', tickfont: { size: 9, color: '#64748b' }, fixedrange: true },
    });
  } catch (e) { toast(e.message, 'erro'); }
}
async function relClientes() {
  try {
    const { de, ate } = periodo();
    const r = await api('/api/relatorios/clientes?de=' + de + '&ate=' + ate);
    relAtual = { tipo: 'clientes', dados: r.clientes };
    $('relTitulo').textContent = 'Relatório de Clientes';
    $('relTotal').textContent = '';
    $('relTabela').innerHTML = r.clientes.map((c, i) => `
      <tr class="border-t border-slate-800/50">
        <td class="px-3 py-2 text-xs font-black text-gold">${i + 1}</td>
        <td class="px-3 py-2 text-xs font-bold">${esc(c.nome)}</td>
        <td class="px-3 py-2 text-xs text-right">${c.n_vendas} vendas</td>
        <td class="px-3 py-2 text-xs text-right font-black">${fmt(c.total)}</td>
      </tr>`).join('') || '<tr><td colspan="4" class="px-3 py-6 text-center text-slate-500 text-xs">Sem dados no período</td></tr>';
    desenharGrafico('relChart', [{
      x: r.clientes.map((c) => c.nome), y: r.clientes.map((c) => c.total),
      type: 'bar', marker: { color: '#22c55e' },
    }], {
      paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', margin: { t: 10, r: 10, b: 60, l: 40 }, showlegend: false,
      xaxis: { gridcolor: '#1e293b', tickfont: { size: 8, color: '#64748b' }, fixedrange: true },
      yaxis: { gridcolor: '#1e293b', tickfont: { size: 9, color: '#64748b' }, tickprefix: 'R$ ', fixedrange: true },
    });
  } catch (e) { toast(e.message, 'erro'); }
}

async function relComissao() {
  try {
    const { de, ate } = periodo();
    const r = await api('/api/relatorios/comissao?de=' + de + '&ate=' + ate);
    relAtual = { tipo: 'comissao', dados: r };
    $('relTitulo').textContent = 'Comissão de Vendedores (' + (r.comissao_pct || 0) + '%)';
    $('relTotal').textContent = 'Total Comissão: ' + fmt(r.vendedores.reduce((s, v) => s + v.comissao, 0));
    const th = $('relTabela').closest('table').querySelector('thead');
    if (th) th.innerHTML = '<tr><th class="text-left px-3 py-2">Vendedor</th><th class="text-left px-3 py-2">Vendas</th><th class="text-right px-3 py-2">Total</th><th class="text-right px-3 py-2">Comissão</th></tr>';
    $('relTabela').innerHTML = r.vendedores.map((v) => `
      <tr class="border-t border-slate-800/50 hover:bg-navy-950/50">
        <td class="px-3 py-2 text-xs font-black text-gold">${esc(v.usuario)}</td>
        <td class="px-3 py-2 text-xs text-slate-400">${v.n} vendas</td>
        <td class="px-3 py-2 text-xs text-right">${fmt(v.total)}</td>
        <td class="px-3 py-2 text-xs text-right font-black text-success">${fmt(v.comissao)}</td>
      </tr>`).join('') || '<tr><td colspan="4" class="px-3 py-6 text-center text-slate-500 text-xs">Sem vendas no período</td></tr>';
    desenharGrafico('relChart', [{
      x: r.vendedores.map((v) => v.usuario), y: r.vendedores.map((v) => v.comissao),
      type: 'bar', marker: { color: '#facc15' },
    }], {
      paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', margin: { t: 10, r: 10, b: 40, l: 40 }, showlegend: false,
      xaxis: { gridcolor: '#1e293b', tickfont: { size: 9, color: '#64748b' }, fixedrange: true },
      yaxis: { gridcolor: '#1e293b', tickfont: { size: 9, color: '#64748b' }, tickprefix: 'R$ ', fixedrange: true },
    });
  } catch (e) { toast(e.message, 'erro'); }
}
async function relFechamentos() {
  try {
    const r = await api('/api/relatorios/fechamentos');
    relAtual = { tipo: 'fechamentos', dados: r.fechamentos };
    $('relTitulo').textContent = 'Relatório de Fechamentos';
    $('relTotal').textContent = '';
    const th = $('relTabela').closest('table').querySelector('thead');
    if (th) th.innerHTML = '<tr><th class="text-left px-3 py-2">#</th><th class="text-left px-3 py-2">Status</th><th class="text-left px-3 py-2">Aberto em</th><th class="text-right px-3 py-2">Dinheiro</th><th class="text-right px-3 py-2">PIX</th><th class="text-right px-3 py-2">Cartão</th><th class="text-right px-3 py-2">Total</th><th class="text-right px-3 py-2">Mov.</th></tr>';
    $('relTabela').innerHTML = r.fechamentos.map((c) => `
      <tr class="border-t border-slate-800/50 ${c.aberto ? 'bg-success/5' : ''} hover:bg-navy-950/50">
        <td class="px-3 py-2 text-xs font-black text-gold">#${esc(c.id)}</td>
        <td class="px-3 py-2 text-xs"><span class="font-black ${c.aberto ? 'text-success' : 'text-slate-400'}">${c.aberto ? 'Aberto' : 'Fechado'}</span></td>
        <td class="px-3 py-2 text-xs text-slate-400">${esc(fmtData(c.aberto_em))}</td>
        <td class="px-3 py-2 text-xs text-right">${fmt(c.total_dinheiro)}</td>
        <td class="px-3 py-2 text-xs text-right">${fmt(c.total_pix)}</td>
        <td class="px-3 py-2 text-xs text-right">${fmt(c.total_cartao)}</td>
        <td class="px-3 py-2 text-xs text-right font-black">${fmt(c.total_geral)}</td>
        <td class="px-3 py-2 text-xs text-right"><button onclick="verMovimentosCaixa(${c.id})" class="text-info hover:text-white"><i class="fa-solid fa-list"></i></button></td>
      </tr>`).join('') || '<tr><td colspan="8" class="px-3 py-6 text-center text-slate-500 text-xs">Nenhum fechamento</td></tr>';
    desenharGrafico('relChart', [{
      x: r.fechamentos.map((c) => '#' + c.id), y: r.fechamentos.map((c) => c.total_geral),
      type: 'bar', marker: { color: '#22c55e' },
    }], {
      paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)', margin: { t: 10, r: 10, b: 40, l: 40 }, showlegend: false,
      xaxis: { gridcolor: '#1e293b', tickfont: { size: 9, color: '#64748b' }, fixedrange: true },
      yaxis: { gridcolor: '#1e293b', tickfont: { size: 9, color: '#64748b' }, tickprefix: 'R$ ', fixedrange: true },
    });
  } catch (e) { toast(e.message, 'erro'); }
}
async function verMovimentosCaixa(id) {
  try {
    const r = await api('/api/movimentacoes?caixa_id=' + id);
    abrirModal('Movimentações do Caixa #' + id, `
      <div class="overflow-y-auto max-h-96">
        <table class="w-full text-xs">
          <thead class="bg-navy-950 text-[10px] uppercase text-slate-400"><tr><th class="text-left px-3 py-2">Data</th><th class="text-left px-3 py-2">Tipo</th><th class="text-left px-3 py-2">Descrição</th><th class="text-right px-3 py-2">Valor</th></tr></thead>
          <tbody>${(r.movimentacoes || []).map((mv) => {
            const neg = mv.tipo === 'Saída' || mv.tipo === 'Sangria';
            return `<tr class="border-t border-slate-800/50"><td class="px-3 py-2 text-slate-400">${esc(fmtData(mv.data))}</td><td class="px-3 py-2"><span class="font-black ${neg ? 'text-danger' : 'text-success'}">${esc(mv.tipo)}</span></td><td class="px-3 py-2 text-slate-300">${esc(mv.descricao)}</td><td class="px-3 py-2 text-right font-black ${neg ? 'text-danger' : 'text-success'}">${neg ? '-' : '+'}${fmt(mv.valor)}</td></tr>`;
          }).join('')}</tbody>
        </table>
      </div>`, null);
  } catch (e) { toast(e.message, 'erro'); }
}
function abrirFormSangria() {
  abrirModal('Sangria de Caixa', `
    <p class="text-xs text-slate-400">Retirada de dinheiro do caixa (ex.: pagar fornecedor, troco para operação).</p>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Valor (R$)</label><input id="fValorSangria" type="number" step="0.01" min="0.01" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Descrição</label><input id="fDescSangria" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>`, async () => {
    try {
      await api('/api/caixa/sangria', { method: 'POST', body: JSON.stringify({ valor: parseFloat($('fValorSangria').value) || 0, descricao: $('fDescSangria').value }) });
      toast('Sangria registrada!'); fecharModal(); carregarFinanceiro();
    } catch (e) { toast(e.message, 'erro'); }
  });
}
function abrirFormSuprimento() {
  abrirModal('Suprimento de Caixa', `
    <p class="text-xs text-slate-400">Entrada de dinheiro no caixa (ex.: troco inicial, reforço).</p>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Valor (R$)</label><input id="fValorSuprimento" type="number" step="0.01" min="0.01" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Descrição</label><input id="fDescSuprimento" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>`, async () => {
    try {
      await api('/api/caixa/suprimento', { method: 'POST', body: JSON.stringify({ valor: parseFloat($('fValorSuprimento').value) || 0, descricao: $('fDescSuprimento').value }) });
      toast('Suprimento registrado!'); fecharModal(); carregarFinanceiro();
    } catch (e) { toast(e.message, 'erro'); }
  });
}
async function carregarEtiquetas() {
  try {
    const r = await api('/api/produtos');
    ETI_PRODUTOS = (r.produtos || []).filter((p) => p.ativo);
    $('etiLista').innerHTML = ETI_PRODUTOS.map((p) => `
      <label class="group flex items-center gap-3 bg-navy-950 rounded-xl p-3 border border-slate-800 cursor-pointer hover:border-gold transition-colors">
        <input type="checkbox" class="eti-check w-4 h-4 accent-gold shrink-0" data-id="${p.id}" ${p.estoque > 0 ? 'checked' : ''}>
        <div class="w-10 h-10 shrink-0 flex items-center justify-center">
          ${p.imagem ? `<img class="w-10 h-10 object-contain" src="${esc(p.imagem)}" alt="">` : '<i class="fa-solid fa-bottle-water text-2xl text-slate-600"></i>'}
        </div>
        <div class="flex-1 min-w-0">
          <p class="text-[11px] font-black leading-tight truncate">${esc(p.nome)}</p>
          <p class="text-[13px] text-gold font-black mt-0.5">${fmt(p.preco)}</p>
          <p class="text-[9px] text-slate-500 mt-0.5">${p.estoque} un · ${esc(p.codigo_barras || 'sem código')}</p>
        </div>
      </label>`).join('') || '<p class="text-slate-500 text-xs col-span-full text-center py-8">Nenhum produto</p>';
    const et = $('etiTotal'); if (et) et.textContent = ETI_PRODUTOS.length + ' produtos';
  } catch (e) { toast(e.message, 'erro'); }
}
function etiSelecionarTodos(v) {
  document.querySelectorAll('.eti-check').forEach((c) => { c.checked = v; });
}
function imprimirEtiquetas() {
  const ids = Array.from(document.querySelectorAll('.eti-check:checked')).map((c) => parseInt(c.dataset.id));
  if (!ids.length) { toast('Selecione ao menos uma etiqueta', 'erro'); return; }
  const prods = ETI_PRODUTOS.filter((p) => ids.includes(p.id));
  const eti = prods.map((p) => `
    <div class="eti" style="width:50mm;height:30mm;padding:2.5mm;box-sizing:border-box;border:1px solid #333;display:flex;flex-direction:column;justify-content:space-between;font-family:Arial,sans-serif;page-break-inside:avoid">
      <div style="font-size:7px;font-weight:bold;letter-spacing:0.5px;color:#000;text-transform:uppercase">Distribuidora do Batata</div>
      <div style="font-size:11px;font-weight:bold;line-height:1.05;max-height:24px;overflow:hidden;color:#000">${esc(p.nome)}</div>
      <div style="display:flex;justify-content:space-between;align-items:flex-end">
        <div style="font-size:20px;font-weight:bold;color:#000">${fmt(p.preco)}</div>
        <div style="font-size:7px;color:#333;text-align:right">${esc(p.codigo_barras || '')}</div>
      </div>
    </div>`).join('');
  const w = window.open('', '_blank', 'width=400,height=600');
  w.document.write(`<html><head><title>Etiquetas</title><style>
    body{margin:0;padding:5mm;font-family:Arial}
    .eti{margin-bottom:2mm}
    @media print { body{padding:0} }
  </style></head><body>${eti}<script>window.onload=function(){window.print()}<\/script></body></html>`);
  w.document.close();
}

function relCSV() {
  if (!relAtual) { toast('Gere um relatório primeiro', 'erro'); return; }
  let linhas = [];
  if (relAtual.tipo === 'vendas') {
    linhas = [['Nº', 'Data', 'Cliente', 'Tipo', 'Pagamento', 'Total']];
    relAtual.dados.vendas.forEach((v) => linhas.push([v.numero, v.data, v.cliente_nome, v.tipo, v.pagamento, v.total.toFixed(2).replace('.', ',')]));
    linhas.push(['', '', '', '', 'TOTAL', relAtual.dados.total.toFixed(2).replace('.', ',')]);
  } else if (relAtual.tipo === 'produtos') {
    linhas = [['Produto', 'Quantidade', 'Total']];
    relAtual.dados.forEach((p) => linhas.push([p.nome, p.qtd, p.total.toFixed(2).replace('.', ',')]));
  } else {
    linhas = [['Cliente', 'Vendas', 'Total']];
    relAtual.dados.forEach((c) => linhas.push([c.nome, c.n_vendas, c.total.toFixed(2).replace('.', ',')]));
  }
  const csv = '\uFEFF' + linhas.map((l) => l.map((c) => '"' + String(c).replace(/"/g, '""') + '"').join(';')).join('\r\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'relatorio_' + relAtual.tipo + '_' + hoje() + '.csv';
  a.click();
  toast('CSV exportado!');
}

/* ================= WHATSAPP (compartilhar) ================= */
function enviarWhatsAppCliente(id) {
  const c = CLI.find(x => x.id === id); if (!c) return;
  abrirWhatsApp('Olá ' + c.nome + '! Segue a Distribuidora do Batata. 🍺', c.telefone);
}
function enviarWhatsAppFornecedor(id) {
  const f = FORN.find(x => x.id === id); if (!f) return;
  abrirWhatsApp('Pedido de compra — Distribuidora do Batata 🍺\nFornecedor: ' + f.nome, f.telefone);
}
function enviarWhatsAppEntrega(id) {
  const e = ENT.find(x => x.id === id); if (!e) return;
  abrirWhatsApp('Olá ' + e.cliente + '! Sua entrega da Distribuidora do Batata está: ' + e.status + '. 🚚');
}
function enviarWhatsAppCombo(id) {
  const c = COMBOS.find(x => x.id === id); if (!c) return;
  abrirWhatsApp('🎉 Promoção: ' + c.nome + ' por apenas ' + fmt(c.preco) + '! Distribuidora do Batata 🍺');
}
function enviarWhatsAppPedido(id) {
  const v = PEDS.find(x => x.id === id); if (!v) return;
  abrirWhatsApp('Pedido #' + v.numero + ' — ' + v.cliente_nome + '\nTotal: ' + fmt(v.total) + ' (' + v.pagamento + ')\nDistribuidora do Batata 🍺');
}
async function enviarCatalogoWhatsApp() {
  try {
    const r = await api('/api/produtos');
    const ativos = (r.produtos || []).filter(p => p.ativo);
    if (!ativos.length) { toast('Nenhum produto ativo', 'info'); return; }
    const txt = '🍺 *Catálogo Distribuidora do Batata*\n' + ativos.map(p => '• ' + p.nome + ' — ' + fmt(p.preco)).join('\n');
    abrirWhatsApp(txt);
  } catch (e) { toast(e.message, 'erro'); }
}
async function enviarAlertaEstoqueWhatsApp() {
  try {
    const r = await api('/api/produtos');
    const baixos = (r.produtos || []).filter(p => p.estoque <= p.minimo);
    const txt = baixos.length
      ? '⚠️ *Alerta de Estoque Baixo*\n' + baixos.map(p => '• ' + p.nome + ': ' + p.estoque + ' un (mín ' + p.minimo + ')').join('\n')
      : '✅ Estoque saudável — nenhum produto abaixo do mínimo.';
    abrirWhatsApp(txt);
  } catch (e) { toast(e.message, 'erro'); }
}
async function enviarResumoFinanceiroWhatsApp() {
  try {
    const [c, m] = await Promise.all([api('/api/caixa'), api('/api/movimentacoes')]);
    const cx = c.caixa;
    const total = cx ? cx.saldo_inicial + cx.total_dinheiro + cx.total_pix + cx.total_cartao : 0;
    const txt = '💰 *Resumo de Caixa — Distribuidora do Batata*\n' +
      'Saldo inicial: ' + fmt(cx ? cx.saldo_inicial : 0) + '\n' +
      'Dinheiro: ' + fmt(cx ? cx.total_dinheiro : 0) + '\n' +
      'PIX: ' + fmt(cx ? cx.total_pix : 0) + '\n' +
      'Cartão: ' + fmt(cx ? cx.total_cartao : 0) + '\n' +
      'Total: ' + fmt(total);
    abrirWhatsApp(txt);
  } catch (e) { toast(e.message, 'erro'); }
}
function enviarRelatorioWhatsApp() {
  if (!relAtual) { toast('Gere um relatório primeiro', 'erro'); return; }
  let txt = '📊 *Relatório Distribuidora do Batata*\n';
  if (relAtual.tipo === 'vendas') {
    txt += 'Total de vendas: ' + fmt(relAtual.dados.total) + '\n' +
      (relAtual.dados.vendas || []).slice(0, 10).map(v => '• #' + v.numero + ' ' + v.cliente_nome + ' — ' + fmt(v.total)).join('\n');
  } else if (relAtual.tipo === 'produtos') {
    txt += (relAtual.dados || []).slice(0, 10).map(p => '• ' + p.nome + ': ' + p.qtd + ' un — ' + fmt(p.total)).join('\n');
  } else {
    txt += (relAtual.dados || []).slice(0, 10).map(c => '• ' + c.nome + ': ' + c.n_vendas + ' vendas — ' + fmt(c.total)).join('\n');
  }
  abrirWhatsApp(txt);
}
function enviarOrcamentoWhatsApp() {
  if (!CARRINHO.length) { toast('Carrinho vazio', 'info'); return; }
  const linhas = CARRINHO.map(i => '• ' + i.nome + ' x' + i.qtd + ' — ' + fmt(i.preco * i.qtd));
  const total = CARRINHO.reduce((s, i) => s + i.preco * i.qtd, 0);
  abrirWhatsApp('🛒 *Orçamento Distribuidora do Batata*\n' + linhas.join('\n') + '\nTotal: ' + fmt(total));
}

/* ================= USUÁRIOS ================= */
async function carregarUsuarios() {
  try {
    const r = await api('/api/usuarios');
    $('usuTabela').innerHTML = r.usuarios.map((u) => `
      <tr class="border-t border-slate-800/50 hover:bg-navy-950/50">
        <td class="px-4 py-3 font-bold text-xs">${esc(u.usuario)}</td>
        <td class="px-4 py-3 text-slate-300 text-xs">${esc(u.nome)}</td>
        <td class="px-4 py-3"><span class="text-[10px] font-black ${u.perfil === 'admin' ? 'bg-gold/20 text-gold' : u.perfil === 'vendedor' ? 'bg-info/20 text-info' : 'bg-success/20 text-success'} px-2 py-0.5 rounded uppercase">${esc(u.perfil)}</span></td>
        <td class="px-4 py-3 text-right">
          <button onclick="abrirFormUsuario(${u.id})" class="text-info hover:text-white mr-2"><i class="fa-solid fa-pen"></i></button>
          <button onclick="excluirUsuario(${u.id})" class="text-danger hover:text-red-400"><i class="fa-solid fa-trash"></i></button>
        </td>
      </tr>`).join('') || '<tr><td colspan="4" class="px-4 py-8 text-center text-slate-500 text-xs">Nenhum usuário</td></tr>';
  } catch (e) { toast(e.message, 'erro'); }
}
function abrirFormUsuario(id) {
  abrirModal(id ? 'Editar Usuário' : 'Novo Usuário', `
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Usuário *</label><input id="fUsuario" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Senha *</label><input id="fSenha" type="password" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Nome</label><input id="fNome" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold"></div>
    <div><label class="text-[10px] font-bold text-slate-400 uppercase mb-1 block">Perfil</label>
      <select id="fPerfil" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm focus:outline-none focus:border-gold">
        <option value="admin">Administrador</option><option value="vendedor">Vendedor</option><option value="estoquista">Estoquista</option>
      </select></div>`, async () => {
    const body = { usuario: $('fUsuario').value, senha: $('fSenha').value, nome: $('fNome').value, perfil: $('fPerfil').value };
    if (!body.usuario || !body.senha) { toast('Informe usuário e senha', 'erro'); return; }
    try {
      await api(id ? '/api/usuarios/' + id : '/api/usuarios', { method: 'POST', body: JSON.stringify(body) });
      toast('Usuário salvo!'); fecharModal(); carregarUsuarios();
    } catch (e) { toast(e.message, 'erro'); }
  });
  if (id) {
    api('/api/usuarios').then((r) => {
      const u = r.usuarios.find((x) => x.id === id);
      if (u) { $('fUsuario').value = u.usuario; $('fNome').value = u.nome; $('fPerfil').value = u.perfil; }
    });
  }
}
async function excluirUsuario(id) {
  if (!confirm('Excluir este usuário?')) return;
  try { await api('/api/usuarios_del/' + id, { method: 'POST' }); toast('Usuário excluído'); carregarUsuarios(); } catch (e) { toast(e.message, 'erro'); }
}

/* ================= CONFIGURAÇÕES ================= */
  async function carregarConfig() {
    try {
      const r = await api('/api/config');
      CONFIG = r.config || {};
      $('cfgNome').value = r.config.nome_empresa || '';
    $('cfgTelefone').value = r.config.telefone || '';
    $('cfgEndereco').value = r.config.endereco || '';
    $('cfgChavePix').value = r.config.chave_pix || '';
    $('cfgCidade').value = r.config.cidade || '';
    $('cfgComissao').value = r.config.comissao_pct || '5';
    $('cfgPontosValor').value = r.config.pontos_valor || '0.05';
    atualizar2FAStatus();
  } catch (e) { toast(e.message, 'erro'); }
}
async function salvarConfig() {
  try {
    await api('/api/config', { method: 'POST', body: JSON.stringify({
      nome_empresa: $('cfgNome').value, telefone: $('cfgTelefone').value, endereco: $('cfgEndereco').value,
      chave_pix: $('cfgChavePix').value, cidade: $('cfgCidade').value,
      comissao_pct: $('cfgComissao').value || '5', pontos_valor: $('cfgPontosValor').value || '0.05',
    }) });
    CONFIG = Object.assign({}, CONFIG, {
      comissao_pct: $('cfgComissao').value || '5',
      pontos_valor: $('cfgPontosValor').value || '0.05',
    });
    toast('Configurações salvas!');
  } catch (e) { toast(e.message, 'erro'); }
}
async function exportarDados() {
  try {
    const r = await api('/api/dados/exportar', { method: 'POST' });
    const blob = new Blob([JSON.stringify(r, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'backup_distribuidora_' + hoje() + '.json';
    a.click();
    toast('Backup exportado!');
  } catch (e) { toast(e.message, 'erro'); }
}
async function backupBanco() {
  try {
    const r = await api('/api/dados/backup', { method: 'POST' });
    toast('Backup do banco criado: ' + r.arquivo.split(/[\\/]/).pop());
  } catch (e) { toast(e.message, 'erro'); }
}
function atualizar2FAStatus() {
  const ativo = !!(USUARIO && USUARIO.precisa_2fa);
  const box = $('box2faStatus');
  if (box) box.innerHTML = ativo ? '<span class="text-success">2FA ativo nesta conta.</span>' : '<span class="text-slate-500">2FA não está ativo.</span>';
  const on = $('btnAtivar2FA'), off = $('btnDesativar2FA');
  if (on) on.classList.toggle('hidden', ativo);
  if (off) off.classList.toggle('hidden', !ativo);
}
async function abrir2FA() {
  try {
    const r = await api('/api/2fa/iniciar', { method: 'POST' });
    const html =
      '<p class="text-xs text-slate-400">Escaneie com Google Authenticator / Authy:</p>' +
      '<div id="qrcode2fa" class="flex justify-center my-3"></div>' +
      '<p class="text-[10px] text-slate-500 text-center">Chave manual: <code class="text-gold">' + esc(r.segredo) + '</code></p>' +
      '<input id="cod2faSetup" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm tracking-[0.5em] text-center" inputmode="numeric" maxlength="6" placeholder="000000">' +
      '<p id="erro2fa" class="text-[11px] text-danger hidden"></p>';
    abrirModal('Ativar 2FA', html, async () => {
      try {
        await api('/api/2fa/confirmar', { method: 'POST', body: JSON.stringify({ segredo: r.segredo, codigo: $('cod2faSetup').value }) });
        toast('2FA ativado com sucesso!');
        fecharModal();
        if (USUARIO) USUARIO.precisa_2fa = true;
        atualizar2FAStatus();
      } catch (e) {
        const el = $('erro2fa'); if (el) { el.textContent = e.message; el.classList.remove('hidden'); }
      }
    });
    if (typeof QRCode !== 'undefined') new QRCode($('qrcode2fa'), { text: r.uri, width: 160, height: 160 });
  } catch (e) { toast(e.message, 'erro'); }
}
async function desativar2FA() {
  abrirModal('Desativar 2FA',
    '<p class="text-xs text-slate-400">Digite o código do autenticador para desativar:</p>' +
    '<input id="cod2faOff" class="w-full bg-navy-950 border border-slate-800 rounded-lg py-2 px-4 text-sm tracking-[0.5em] text-center" inputmode="numeric" maxlength="6" placeholder="000000">',
    async () => {
      try {
        await api('/api/2fa/desativar', { method: 'POST', body: JSON.stringify({ codigo: $('cod2faOff').value }) });
        toast('2FA desativado.');
        fecharModal();
        if (USUARIO) USUARIO.precisa_2fa = false;
        atualizar2FAStatus();
      } catch (e) { toast(e.message, 'erro'); }
    });
}
async function carregarAuditoria() {
  try {
    const r = await api('/api/auditoria');
    const linhas = (r.auditoria || []).map(a =>
      '<tr class="border-b border-slate-800"><td class="py-1 pr-3 text-[11px] text-slate-500 whitespace-nowrap">' + esc(fmtData(a.data)) + '</td>' +
      '<td class="py-1 pr-3 text-[11px] text-slate-300">' + esc(a.usuario) + '</td>' +
      '<td class="py-1 pr-3 text-[11px] text-gold uppercase">' + esc(a.acao) + '</td>' +
      '<td class="py-1 text-[11px] text-slate-400">' + esc(a.detalhe) + '</td></tr>').join('');
    abrirModal('Trilha de Auditoria', '<div class="max-h-80 overflow-auto"><table class="w-full">' + (linhas || '<tr><td class="text-[11px] text-slate-500">Sem registros.</td></tr>') + '</table></div>');
  } catch (e) { toast(e.message, 'erro'); }
}
async function importarDados(input) {
  const file = input.files[0];
  if (!file) return;
  try {
    const texto = await file.text();
    const dados = JSON.parse(texto);
    await api('/api/dados/importar', { method: 'POST', body: JSON.stringify(dados) });
    toast('Dados importados!');
    irPara('dashboard');
  } catch (e) { toast('Arquivo inválido: ' + e.message, 'erro'); }
}
async function resetarDados() {
  if (!confirm('Isso apagará TODOS os dados e recriará o banco. Continuar?')) return;
  try {
    await api('/api/dados/resetar', { method: 'POST' });
    toast('Banco resetado!');
    irPara('dashboard');
  } catch (e) { toast(e.message, 'erro'); }
}

/* ================= BUSCA GLOBAL ================= */
let buscaTimer = null;
$('buscaGlobal').addEventListener('input', (e) => {
  clearTimeout(buscaTimer);
  const term = e.target.value.trim();
  if (!term) { $('buscaResultados').classList.add('hidden'); return; }
  buscaTimer = setTimeout(async () => {
    try {
      const [pr, cl, ve] = await Promise.all([
        api('/api/produtos?term=' + encodeURIComponent(term)),
        api('/api/clientes'),
        api('/api/vendas'),
      ]);
      const prods = pr.produtos.filter((p) => p.nome.toLowerCase().includes(term.toLowerCase())).slice(0, 4);
      const clis = cl.clientes.filter((c) => c.nome.toLowerCase().includes(term.toLowerCase())).slice(0, 3);
      const vends = ve.vendas.filter((v) => v.numero.includes(term) || (v.cliente_nome || '').toLowerCase().includes(term.toLowerCase())).slice(0, 3);
      let html = '';
      if (prods.length) html += `<p class="px-4 pt-3 pb-1 text-[9px] font-black uppercase text-slate-500">Produtos</p>` + prods.map((p) => `<button onclick="irPara('produtos')" class="w-full flex items-center justify-between px-4 py-2 hover:bg-navy-950 text-left"><span class="text-xs font-bold">${esc(p.nome)}</span><span class="text-[10px] font-black text-gold">${fmt(p.preco)}</span></button>`).join('');
      if (clis.length) html += `<p class="px-4 pt-3 pb-1 text-[9px] font-black uppercase text-slate-500">Clientes</p>` + clis.map((c) => `<button onclick="irPara('clientes')" class="w-full flex items-center justify-between px-4 py-2 hover:bg-navy-950 text-left"><span class="text-xs font-bold">${esc(c.nome)}</span><span class="text-[10px] text-slate-500">${esc(c.telefone)}</span></button>`).join('');
      if (vends.length) html += `<p class="px-4 pt-3 pb-1 text-[9px] font-black uppercase text-slate-500">Pedidos</p>` + vends.map((v) => `<button onclick="irPara('pedidos')" class="w-full flex items-center justify-between px-4 py-2 hover:bg-navy-950 text-left"><span class="text-xs font-bold">#${esc(v.numero)}</span><span class="text-[10px] font-black text-success">${fmt(v.total)}</span></button>`).join('');
      $('buscaResultados').innerHTML = html || '<p class="px-4 py-3 text-xs text-slate-500">Nada encontrado</p>';
      $('buscaResultados').classList.remove('hidden');
    } catch (e) { /* ignora */ }
  }, 300);
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('#buscaGlobal') && !e.target.closest('#buscaResultados')) $('buscaResultados').classList.add('hidden');
});

/* ================= MENU ================= */
document.querySelectorAll('.menu-item').forEach((a) => {
  a.addEventListener('click', (e) => {
    e.preventDefault();
    irPara(a.dataset.module);
  });
});

/* ================= PIX (EMV / QR Code) ================= */
function crc16Pix(str) {
  let crc = 0xFFFF;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      if (crc & 0x8000) crc = (crc << 1) ^ 0x1021;
      else crc = crc << 1;
      crc &= 0xFFFF;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
function gerarPixEMV(valor, chave, nome, cidade, txid) {
  const v = parseFloat(valor || 0).toFixed(2);
  const nomeN = (nome || 'DISTRIBUIDORA').slice(0, 25);
  const cidN = (cidade || 'SAO PAULO').slice(0, 15).toUpperCase().replace(/[^A-Z0-9 ]/g, '');
  const tid = (txid || '***').slice(0, 50);
  const chaveS = (chave || '').replace(/\D/g, '');
  const merc = '0014BR.GOV.BCB.PIX' + (chaveS ? '01' + String(chaveS.length).padStart(2, '0') + chaveS : '');
  let payload = '00020126' + String(merc.length).padStart(2, '0') + merc;
  payload += '520400005303986';
  if (v !== '0.00') payload += '54' + String(v.length).padStart(2, '0') + v;
  payload += '5802BR' + '59' + String(nomeN.length).padStart(2, '0') + nomeN + '60' + String(cidN.length).padStart(2, '0') + cidN;
  payload += '62' + String(4 + tid.length).padStart(2, '0') + '05' + String(tid.length).padStart(2, '0') + tid;
  payload += '6304';
  payload += crc16Pix(payload + '0000');
  return payload;
}
function mostrarPix(valor) {
  const chave = (CONFIG.chave_pix || '').trim();
  const nome = (CONFIG.nome_empresa || 'DISTRIBUIDORA DO BATATA').slice(0, 25);
  const cidade = (CONFIG.cidade || 'SAO PAULO');
  const txid = 'DBB' + String(Date.now()).slice(-10);
  const emv = gerarPixEMV(valor, chave, nome, cidade, txid);
  abrirModal('Pagar com PIX', `
    <div class="text-center">
      <p class="text-xs text-slate-400 mb-2">Escaneie o QR Code para receber via PIX</p>
      <div id="pixQr" class="mx-auto mb-3 bg-white p-3 rounded-xl inline-block"></div>
      <p class="text-sm font-black text-gold mb-1">${fmt(valor)}</p>
      <p class="text-[10px] text-slate-500 break-all">${esc(emv)}</p>
      <button onclick="copiarPix('${esc(emv)}')" class="mt-3 bg-info hover:bg-blue-500 text-white font-black text-xs uppercase px-4 py-2 rounded-lg"><i class="fa-solid fa-copy mr-1"></i>Copiar código PIX</button>
    </div>`, null);
  if (typeof QRCode !== 'undefined') {
    new QRCode($('pixQr'), { text: emv, width: 200, height: 200, colorDark: '#000000', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.M });
  } else {
    $('pixQr').innerHTML = '<p class="text-[10px] text-slate-500">QR indisponível (sem CDN)</p>';
  }
}
function copiarPix(emv) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(emv).then(() => toast('Código PIX copiado!', 'info'), () => toast('Não foi possível copiar', 'erro'));
  } else {
    toast('Não foi possível copiar', 'erro');
  }
}

/* ================= VENDAS OFFLINE (fila) ================= */
function filaOffline() {
  try { return JSON.parse(localStorage.getItem('dbb_fila_offline') || '[]'); } catch (e) { return []; }
}
function salvarFilaOffline(lista) {
  localStorage.setItem('dbb_fila_offline', JSON.stringify(lista));
  atualizarBannerOffline();
}
function enfileirarVendaOffline(payload) {
  const lista = filaOffline();
  lista.push({ payload, ts: Date.now() });
  salvarFilaOffline(lista);
  toast('Sem conexão — venda salva na fila local e enviada ao reconectar.', 'info');
}
async function sincronizarFila() {
  const lista = filaOffline();
  if (!lista.length) return;
  for (const item of lista) {
    try {
      await api('/api/vendas', { method: 'POST', body: JSON.stringify(item.payload) });
    } catch (e) {
      return;
    }
  }
  localStorage.removeItem('dbb_fila_offline');
  atualizarBannerOffline();
  toast('Fila de vendas sincronizada!', 'success');
  if (!$('panel-dashboard').classList.contains('hidden')) carregarDashboard();
}
function atualizarBannerOffline() {
  const el = $('offlineBanner');
  if (!el) return;
  const n = filaOffline().length;
  if (n > 0) {
    el.classList.remove('hidden');
    $('offlineTexto').textContent = n + ' venda(s) na fila offline — aguardando conexão';
  } else {
    el.classList.add('hidden');
  }
}

/* ================= NFC-e ================= */
async function emitirNFCe(id) {
  try {
    const r = await api('/api/notas/emitir', { method: 'POST', body: JSON.stringify({ venda_id: id }) });
    const chave = r.nota.chave;
    const xml = r.nota.xml || '';
    abrirModal('NFC-e emitida', `
      <p class="text-[11px] text-slate-400">Chave de acesso:</p>
      <p class="text-[11px] text-gold break-all mb-2">${esc(chave)}</p>
      <textarea readonly class="w-full h-32 bg-navy-950 border border-slate-800 rounded-lg p-2 text-[10px] text-slate-400">${esc(xml)}</textarea>
      <div class="flex flex-wrap gap-2 mt-3">
        <button onclick="baixarXml('${esc(chave)}')" class="bg-navy-800 hover:bg-navy-850 text-white font-bold text-xs uppercase px-4 py-2 rounded-lg"><i class="fa-solid fa-download mr-1"></i>Baixar XML</button>
        <button onclick="enviarSefaz(${id})" class="bg-gold hover:bg-gold-hover text-navy-950 font-black text-xs uppercase px-4 py-2 rounded-lg"><i class="fa-solid fa-paper-plane mr-1"></i>Transmitir Sefaz</button>
      </div>`, null);
    toast('NFC-e emitida: ' + chave.slice(0, 20) + '...');
  } catch (e) { toast(e.message, 'erro'); }
}
function baixarXml(chave) {
  const ta = document.querySelector('#modalBody textarea');
  const xml = ta ? ta.value : '';
  const blob = new Blob([xml], { type: 'application/xml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'nfce_' + chave + '.xml';
  a.click();
}
async function enviarSefaz(id) {
  try {
    const r = await api('/api/notas/enviar_sefaz', { method: 'POST', body: JSON.stringify({ venda_id: id }) });
    toast('Transmitido à Sefaz!');
    abrirModal('Resposta da Sefaz', '<pre class="text-[10px] text-slate-300 whitespace-pre-wrap max-h-80 overflow-auto">' + esc((r.sefaz || '').slice(0, 4000)) + '</pre>');
  } catch (e) { toast(e.message, 'erro'); }
}

/* ================= PWA ================= */
function registrarSW() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  window.addEventListener('online', () => { toast('Conexão restabelecida', 'success'); sincronizarFila(); });
  window.addEventListener('offline', () => { toast('Você está offline — vendas serão salvas na fila', 'info'); atualizarBannerOffline(); });
  atualizarBannerOffline();
}

/* ================= INICIALIZAÇÃO ================= */
registrarSW();
if (TOKEN) entrar(); else sair();