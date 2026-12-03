/*
  ARQUIVO: frontend/js/bancoInterPixRecebimento.js
  Tela de Recebimento Pix (protegida por login).
  - Senha confirmada no momento de gerar cobrança (não fica visível).
  - Fechar QR Code limpa QR/copia-e-cola/link/estado.
  - Hard Refresh limpa tudo sensível e recarrega.
  - Sem token de API exposto na tela.
*/

const CHAVE_SESSAO = 'api_banco_sessao_token';
const CHAVE_MSG_WHATS = 'api_banco_pix_msg_whatsapp';
const MSG_PADRAO_WHATS = 'Ola! Segue a cobranca Pix.';
const formatadorMoedaBRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const estadoPix = { cobrancas: [], filtroHistorico: 'todos', ultimaCobranca: null, bancosCadastrados: [], pollingId: null, pollingEmAndamento: false, erroHistorico: null, avisoSincronizacao: null };

function pegarElemento(id) { return document.getElementById(id); }
function formatarMoeda(v) { return formatadorMoedaBRL.format(Number(v || 0)); }
function formatarDataHoraBR(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('pt-BR');
}
function statusNormalizado(status) { return String(status || '').trim().toUpperCase(); }
function statusPago(status, concluidoEm) {
  const s = statusNormalizado(status);
  return s === 'COMPLETED' || s === 'PAID' || s === 'CONCLUIDA' || s === 'CONCLUIDO' || Boolean(concluidoEm);
}
function statusExpirado(status) { return statusNormalizado(status) === 'EXPIRED'; }
function statusExibicao(status, concluidoEm) {
  if (statusPago(status, concluidoEm) && !statusExpirado(status)) return 'Pago';
  if (statusExpirado(status)) return 'Expirado';
  const s = statusNormalizado(status);
  if (!s || s === 'CREATED' || s === 'PENDING' || s === 'WAITING') return 'Aguardando pagamento';
  return s;
}
function statusConcluido(status, concluidoEm) {
  const s = statusNormalizado(status);
  if (statusExpirado(s)) return true;
  if (statusPago(s, concluidoEm)) return true;
  return ['ERROR', 'CANCELED', 'REFUNDED', 'REFUND_IN_PROGRESS', 'REFUND_ERROR'].includes(s);
}
function badgeStatusHtml(status, concluidoEm) {
  const ex = statusExibicao(status, concluidoEm);
  const cls = ex === 'Pago' ? 'pago' : ex === 'Expirado' ? 'expirado' : ex === 'Aguardando pagamento' ? 'aguardando' : 'criada';
  return `<span class="badge-status ${cls}">${ex}</span>`;
}
function setStatusPix(msg, { erro = false } = {}) {
  const wrap = pegarElemento('statusPix');
  const txt = pegarElemento('statusPixTexto');
  if (txt) txt.textContent = msg || '';
  if (wrap) wrap.style.color = erro ? 'var(--bad)' : 'var(--muted)';
}

let progressoQrTimer = null;
function atualizarProgressoQr({ visivel = true, pct = 0, etapa = '', erro = false } = {}) {
  const bloco = pegarElemento('blocoProgressoQr');
  const fill = pegarElemento('progressoQrFill');
  const pctEl = pegarElemento('progressoQrPct');
  const etapaEl = pegarElemento('progressoQrEtapa');
  if (!bloco) return;
  bloco.style.display = visivel ? 'block' : 'none';
  bloco.classList.toggle('erro', Boolean(erro));
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  if (fill) fill.style.width = `${p}%`;
  if (pctEl) pctEl.textContent = `${p}%`;
  if (etapaEl) etapaEl.textContent = etapa || '';
  bloco.querySelectorAll('[data-etapa]').forEach((n) => {
    const e = Number(n.getAttribute('data-etapa') || '0');
    const atual = p < 35 ? 1 : p < 85 ? 2 : 3;
    n.classList.toggle('ativa', e === atual);
  });
}
function pararProgressoQr() { if (progressoQrTimer) { clearInterval(progressoQrTimer); progressoQrTimer = null; } }
function iniciarProgressoQr() {
  pararProgressoQr();
  const etapas = [
    { ate: 30, pct: 20, texto: 'Enviando solicitacao...' },
    { ate: 85, pct: 65, texto: 'Aguardando resposta da Pluggy / Banco Inter...' },
    { ate: 95, pct: 90, texto: 'Concluindo QR Code...' },
  ];
  let i = 0;
  atualizarProgressoQr({ visivel: true, pct: 8, etapa: etapas[0].texto });
  progressoQrTimer = setInterval(() => {
    const alvo = etapas[Math.min(i, etapas.length - 1)];
    const fill = pegarElemento('progressoQrFill');
    const atual = Number(String(fill?.style.width || '0').replace('%','')) || 0;
    if (atual < alvo.pct) atualizarProgressoQr({ visivel: true, pct: atual + 2, etapa: alvo.texto });
    if (atual >= alvo.ate && i < etapas.length - 1) i += 1;
  }, 250);
}
function concluirProgressoQr() { pararProgressoQr(); atualizarProgressoQr({ visivel: true, pct: 100, etapa: 'QR Code concluido.' }); setTimeout(() => atualizarProgressoQr({ visivel: false, pct: 0, etapa: '' }), 700); }
function falharProgressoQr() { pararProgressoQr(); atualizarProgressoQr({ visivel: true, pct: 100, etapa: 'Erro ao gerar QR Code.', erro: true }); setTimeout(() => atualizarProgressoQr({ visivel: false, pct: 0, etapa: '', erro: false }), 1200); }

function mostrarAvisoPixConcluido(visivel) {
  const el = pegarElemento('avisoPixConcluido');
  if (el) el.style.display = visivel ? 'block' : 'none';
}

function getSessaoToken() { return sessionStorage.getItem(CHAVE_SESSAO) || ''; }
function limparSessaoLocal() { sessionStorage.removeItem(CHAVE_SESSAO); }

async function chamarApi(caminho, opcoes = {}) {
  const headers = { 'Content-Type': 'application/json', ...(opcoes.headers || {}) };
  const token = getSessaoToken();
  if (token) headers['x-session-token'] = token;
  const resposta = await fetch(caminho, { ...opcoes, headers });
  const dados = await resposta.json().catch(() => ({}));
  if (!resposta.ok) {
    if (resposta.status === 401) { limparSessaoLocal(); window.location.replace('/login.html'); }
    if (resposta.status === 403) { const e = new Error(dados.error || 'Acesso negado para este modulo.'); e.status = 403; throw e; }
    throw new Error(dados.error || 'Erro na requisição');
  }
  return dados;
}

function temFlag(flag) { const u = window.__usuarioAutenticado; return !!u && (String(u.perfil) === 'PROPRIETARIO' || Number(u.flags?.[flag]) === 1); }
function ocultarPorId(id){ const n=pegarElemento(id); if(n) n.classList.add('oculto-por-permissao'); }
function aplicarPermissoesNaTela() {
  if (!temFlag('flag_recebimento')) {
    ['botaoCriarCobrancaPix','botaoFecharQr','botaoRegistrarRecebedorPix','botaoAlternarHistorico','btnBaixarQrWhats','btnCopiarQrWhats','btnCopiarMensagemWhats','btnEnviarWhats','btnCopiarCopiaColaUltimo','btnCopiarLinkUltimo'].forEach(ocultarPorId);
    setStatusPix('Voce nao tem permissao para acoes de recebimento Pix neste perfil.', { erro: true });
  }
}

async function copiarTextoComFeedback(texto, rotulo, statusEl) {
  const valor = String(texto || '').trim();
  if (!valor) { if (statusEl) statusEl.textContent = `${rotulo} não disponível.`; return false; }
  try { await navigator.clipboard.writeText(valor); }
  catch {
    const a = document.createElement('textarea'); a.value = valor; a.style.position='fixed'; a.style.opacity='0';
    document.body.appendChild(a); a.select(); document.execCommand('copy'); document.body.removeChild(a);
  }
  if (statusEl) statusEl.textContent = `${rotulo} copiado!`;
  return true;
}

function pareceImagemQrCode(valor) {
  const t = String(valor || '').trim();
  if (!t) return false;
  if (t.startsWith('data:image/')) return true;
  if (/^https?:\/\//i.test(t) && /\.(png|jpg|jpeg|gif|svg|webp)(\?|#|$)/i.test(t)) return true;
  return /^[A-Za-z0-9+/=\s]+$/.test(t) && t.replace(/\s+/g,'').length > 500 && !t.startsWith('000201');
}

function renderizarQrCodeVisual(cobranca) {
  const copiaECola = String(cobranca?.pixCopiaECola || '').trim();
  const qrCodePix = String(cobranca?.qrCodePix || '').trim();
  const legado = Boolean(cobranca?.legadoNaoOficial || cobranca?.meioPagamentoOficial === 'LEGADO_NAO_OFICIAL');
  if (legado) return '<div class="status" style="color:var(--warn)">QR Code local legado identificado. Não é cobrança oficial da Pluggy.</div>';
  const fonteQr = copiaECola || qrCodePix;
  if (!fonteQr) return '';

  if (pareceImagemQrCode(fonteQr) && !fonteQr.startsWith('000201')) {
    const src = fonteQr.startsWith('data:image/') || /^https?:\/\//i.test(fonteQr) ? fonteQr : `data:image/png;base64,${fonteQr.replace(/\s+/g,'')}`;
    return `<div style="background:var(--cor-branco);padding:8px;border-radius:8px;display:inline-block"><img src="${src}" alt="QR Code Pix" style="width:220px;height:220px;object-fit:contain;display:block"></div>`;
  }
  try {
    if (typeof qrcode !== 'function') throw new Error('lib');
    const qr = qrcode(0, 'M'); qr.addData(fonteQr); qr.make();
    return `<div style="background:var(--cor-branco);padding:8px;border-radius:8px;display:inline-block">${qr.createSvgTag({cellSize:4,margin:8,scalable:true})}</div>`;
  } catch { return '<div class="status" style="color:var(--bad)">Erro ao renderizar QR Code.</div>'; }
}

function obterMensagemPadraoWhats() {
  const salvo = localStorage.getItem(CHAVE_MSG_WHATS);
  return (salvo && salvo.trim()) ? salvo : MSG_PADRAO_WHATS;
}

function salvarMensagemPadraoWhats(valor) {
  localStorage.setItem(CHAVE_MSG_WHATS, String(valor || ''));
}

function normalizarTelefoneWhats(valor) {
  let digitos = String(valor || '').replace(/\D/g, '');
  if (!digitos) return '';
  if (digitos.startsWith('00')) digitos = digitos.slice(2);
  if (digitos.startsWith('0')) digitos = digitos.replace(/^0+/, '');
  if (digitos.length === 10 || digitos.length === 11) digitos = '55' + digitos;
  return digitos;
}

function telefoneWhatsValido(digitos) {
  if (!/^55\d{10,11}$/.test(digitos)) return false;
  const ddd = Number(digitos.slice(2, 4));
  return ddd >= 11 && ddd <= 99;
}

function montarMensagemWhats() {
  const cobranca = estadoPix.ultimaCobranca;
  const padrao = (pegarElemento('whatsMensagemPadrao')?.value || '').trim() || MSG_PADRAO_WHATS;
  const linhas = [padrao, ''];
  if (cobranca) {
    if (cobranca.valor !== undefined && cobranca.valor !== null && cobranca.valor !== '') linhas.push(`Valor: ${formatarMoeda(cobranca.valor)}`);
    const nome = String(cobranca?.bancoUtilizado?.nomeBanco || '').trim();
    if (nome) linhas.push(`Recebedor/Banco: ${nome}`);
    const chave = cobranca?.chavePixUtilizada || {};
    const chaveTxt = [chave.apelido, chave.tipo ? `[${chave.tipo}]` : '', chave.chaveMascarada].filter(Boolean).join(' ').trim();
    if (chaveTxt) linhas.push(`Chave Pix: ${chaveTxt}`);
    if (cobranca.descricao) linhas.push(`Descrição: ${cobranca.descricao}`);
    const copia = String(cobranca.pixCopiaECola || '').trim();
    if (copia) { linhas.push('', 'Pix copia e cola:', copia); }
    const link = String(cobranca.linkPagamento || '').trim();
    if (link) { linhas.push('', `Link de pagamento: ${link}`); }
    linhas.push('', 'QR Code: anexo/imagem (baixe o QR Code na tela e anexe no WhatsApp).');
  } else {
    linhas.push('Gere um QR Code Pix na tela para incluir os dados da cobranca.');
  }
  return linhas.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function atualizarPreviewWhats() {
  const preview = pegarElemento('whatsPreviewMensagem');
  if (preview) preview.value = montarMensagemWhats();
}

function obterElementoQrVisual() {
  const container = pegarElemento('ultimoQrVisualPix');
  if (!container) return null;
  return container.querySelector('canvas, img, svg');
}

function carregarImagem(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

async function obterQrCodePngBlob() {
  const elQr = obterElementoQrVisual();
  if (!elQr) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 520;
  canvas.height = 520;
  const ctx = canvas.getContext('2d');
    ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--cor-branco').trim() || '#ffffff';
  ctx.fillRect(0, 0, 520, 520);

  if (elQr.tagName.toLowerCase() === 'canvas') {
    ctx.drawImage(elQr, 0, 0, 520, 520);
  } else if (elQr.tagName.toLowerCase() === 'img') {
    const img = await carregarImagem(elQr.src);
    ctx.drawImage(img, 0, 0, 520, 520);
  } else if (elQr.tagName.toLowerCase() === 'svg') {
    const xml = new XMLSerializer().serializeToString(elQr);
    const blobSvg = new Blob([xml], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blobSvg);
    try {
      const img = await carregarImagem(url);
      ctx.drawImage(img, 0, 0, 520, 520);
    } finally {
      URL.revokeObjectURL(url);
    }
  } else {
    return null;
  }

  return await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

function obterImagemQrDataUrl() {
  const elQr = obterElementoQrVisual();
  if (!elQr) return '';
  if (elQr.tagName.toLowerCase() === 'img' && elQr.src) return elQr.src;
  if (elQr.tagName.toLowerCase() === 'canvas') return elQr.toDataURL('image/png');
  if (elQr.tagName.toLowerCase() === 'svg') {
    const xml = new XMLSerializer().serializeToString(elQr);
    const svg64 = btoa(unescape(encodeURIComponent(xml)));
    return 'data:image/svg+xml;base64,' + svg64;
  }
  return '';
}

async function baixarQrCodeWhats() {
  const status = pegarElemento('statusWhats');
  try {
    const blob = await obterQrCodePngBlob();
    if (!blob) { if (status) { status.style.color='var(--bad)'; status.textContent='Nenhum QR Code visual disponivel para baixar. Gere o QR Code primeiro.'; } return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'qr-code-pix.png';
    document.body.appendChild(a); a.click(); a.remove();
    URL.revokeObjectURL(url);
    if (status) { status.style.color='var(--muted)'; status.textContent='QR Code baixado. Anexe a imagem no WhatsApp antes de enviar.'; }
  } catch (_) {
    if (status) { status.style.color='var(--bad)'; status.textContent='Nao foi possivel baixar o QR Code automaticamente.'; }
  }
}

async function copiarQrCodeWhats() {
  const status = pegarElemento('statusWhats');
  try {
    const blob = await obterQrCodePngBlob();
    if (!blob) { if (status) { status.style.color='var(--bad)'; status.textContent='Nenhum QR Code visual disponivel para copiar. Gere o QR Code primeiro.'; } return; }
    if (!navigator.clipboard || typeof ClipboardItem === 'undefined' || !navigator.clipboard.write) {
      if (status) { status.style.color='var(--warn)'; status.textContent='Seu navegador nao permite copiar imagem automaticamente. Clique em "Baixar QR Code" e anexe no WhatsApp.'; }
      return;
    }
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    if (status) { status.style.color='var(--muted)'; status.textContent='QR Code copiado. No WhatsApp aberto (wa.me envia apenas texto), cole com Ctrl+V ou anexe a imagem na conversa.'; }
  } catch (_) {
    if (status) { status.style.color='var(--warn)'; status.textContent='Nao foi possivel copiar a imagem do QR Code. Use "Baixar QR Code" e anexe no WhatsApp.'; }
  }
}

function enviarWhatsApp() {
  const status = pegarElemento('statusWhats');
  const telEl = pegarElemento('whatsTelefone');
  const digitos = normalizarTelefoneWhats(telEl?.value || '');
  if (!digitos) { if (status) { status.style.color='var(--bad)'; status.textContent='Informe o telefone do destinatario (com DDD).'; } telEl?.focus(); return; }
  if (!telefoneWhatsValido(digitos)) { if (status) { status.style.color='var(--bad)'; status.textContent='Telefone invalido. Use DDD + numero (ex.: 11999999999). DDI 55 sera aplicado automaticamente quando necessario.'; } telEl?.focus(); return; }
  const msg = montarMensagemWhats();
  atualizarPreviewWhats();
  const url = `https://wa.me/${digitos}?text=${encodeURIComponent(msg)}`;
  window.open(url, '_blank', 'noopener,noreferrer');
  if (status) { status.style.color='var(--muted)'; status.textContent='WhatsApp aberto em nova aba. Se necessario, anexe o QR Code baixado.'; }
}

function pararPollingStatusPix() {
  if (estadoPix.pollingId) { clearInterval(estadoPix.pollingId); estadoPix.pollingId = null; }
  estadoPix.pollingEmAndamento = false;
}

function limparQrCodeTela() {
  pararPollingStatusPix();
  pararProgressoQr();
  mostrarAvisoPixConcluido(false);
  atualizarProgressoQr({ visivel: false, pct: 0, etapa: '', erro: false });
  estadoPix.ultimaCobranca = null;
  const area = pegarElemento('areaUltimoQrPix');
  if (area) { area.style.display = 'none'; area.dataset.copia = ''; area.dataset.link = ''; area.dataset.cobrancaId = ''; }
  pegarElemento('ultimoQrMetaPix').innerHTML = '';
  const uso = pegarElemento('ultimoQrUsoCadastro'); if (uso) uso.innerHTML = '';
  pegarElemento('ultimoQrVisualPix').innerHTML = '';
  pegarElemento('ultimoQrCopiaColaPix').value = '';
  pegarElemento('ultimoQrLinkInfo').innerHTML = '';
  pegarElemento('ultimoQrVazio').style.display = 'block';
  atualizarPreviewWhats();
  const st = pegarElemento('statusWhats'); if (st) st.textContent = '';
}

function renderizarUltimoQrCode(cobranca) {
  const area = pegarElemento('areaUltimoQrPix');
  if (!cobranca) { limparQrCodeTela(); return; }

  estadoPix.ultimaCobranca = cobranca;
  const copiaECola = String(cobranca.pixCopiaECola || '').trim();
  const qrCodePix = String(cobranca.qrCodePix || '').trim();
  const link = String(cobranca.linkPagamento || '').trim();
  const aviso = String(cobranca.avisoPagamento || '').trim();
  const legado = Boolean(cobranca.legadoNaoOficial || cobranca.meioPagamentoOficial === 'LEGADO_NAO_OFICIAL');

  pegarElemento('ultimoQrMetaPix').innerHTML = `<strong>ID:</strong>  | <strong>Valor:</strong>  | <strong>Status:</strong>  <br><strong>Descri\u00e7\u00e3o:</strong> `;
  const banco = cobranca.bancoUtilizado || {};
  const chave = cobranca.chavePixUtilizada || {};
  const uso = pegarElemento('ultimoQrUsoCadastro');
  if (uso) {
    const bancoTxt = banco.nomeBanco ? `<strong>Banco:</strong> ${banco.nomeBanco}${banco.ispb ? ` (ISPB ${banco.ispb})` : ''}` : '<strong>Banco:</strong> -';
    const chaveTxt = (chave.apelido || chave.tipo || chave.chaveMascarada)
      ? `<strong>Chave Pix:</strong> ${chave.apelido || '-'} ${chave.tipo ? `[${chave.tipo}]` : ''} ${chave.chaveMascarada ? `- ${chave.chaveMascarada}` : ''}`
      : '<strong>Chave Pix:</strong> -';
    uso.innerHTML = `${bancoTxt}<br>${chaveTxt}`;
  }
  if (legado) {
    pegarElemento('ultimoQrVisualPix').innerHTML = renderizarQrCodeVisual({ ...cobranca, legadoNaoOficial: true });
    pegarElemento('ultimoQrCopiaColaPix').value = 'QR Code local legado não oficial. Não usar.';
  } else if (copiaECola || qrCodePix) {
    pegarElemento('ultimoQrVisualPix').innerHTML = renderizarQrCodeVisual({ ...cobranca, pixCopiaECola: copiaECola || qrCodePix, qrCodePix });
    pegarElemento('ultimoQrCopiaColaPix').value = copiaECola || qrCodePix;
  } else if (link) {
    pegarElemento('ultimoQrVisualPix').innerHTML = '<div class="status" style="color:var(--muted)">QR Code não retornado. Use o link oficial.</div>';
    pegarElemento('ultimoQrCopiaColaPix').value = 'QR Code/copia-e-cola não disponível. Use o link oficial.';
  } else {
    pegarElemento('ultimoQrVisualPix').innerHTML = '<div class="status" style="color:var(--bad)">Meio de pagamento oficial indisponível.</div>';
    pegarElemento('ultimoQrCopiaColaPix').value = 'Meio de pagamento indisponível.';
  }

  const partes = [];
  if (link) partes.push(`<a href="${link}" target="_blank" rel="noopener noreferrer">Abrir link oficial de pagamento</a>`);
  if (aviso) partes.push(`<div style="margin-top:6px;color:var(--muted)">${aviso}</div>`);
  if (!link && !aviso) partes.push('Link de pagamento não disponível.');
  pegarElemento('ultimoQrLinkInfo').innerHTML = partes.join('');

  area.dataset.copia = copiaECola || qrCodePix;
  area.dataset.link = link;
  area.dataset.cobrancaId = String(cobranca.id || '');
  area.style.display = 'block';
  pegarElemento('ultimoQrVazio').style.display = 'none';
  atualizarPreviewWhats();
}

function obterCobrancasFiltradas() {
  const lista = Array.isArray(estadoPix.cobrancas) ? estadoPix.cobrancas : [];
  if (estadoPix.filtroHistorico === 'nao_concluidos') return lista.filter(c => !statusConcluido(c.statusExibicao || c.status, c.concluidoEm));
  if (estadoPix.filtroHistorico === 'finalizados') return lista.filter(c => statusConcluido(c.statusExibicao || c.status, c.concluidoEm));
  return lista;
}

function renderizarHistorico() {
  const tbody = pegarElemento('tabelaHistoricoPix');
  const lista = obterCobrancasFiltradas();
  if (estadoPix.erroHistorico) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:var(--bad)">${estadoPix.erroHistorico}</td></tr>`;
    return;
  }
  if (estadoPix.avisoSincronizacao) {
    setStatusPix(estadoPix.avisoSincronizacao, { erro: false });
  }
  if (!lista.length) { tbody.innerHTML = '<tr><td colspan="5" style="color:var(--muted)">Nenhum registro.</td></tr>'; return; }
  tbody.innerHTML = lista.map(c => `<tr><td style="font-size:11px;word-break:break-all">${c.id || '-'}</td><td>${formatarDataHoraBR(c.criadoEm)}</td><td>${badgeStatusHtml(c.statusExibicao || c.status, c.concluidoEm)}</td><td>${formatarMoeda(c.valor)}</td><td>${c.concluidoEm ? formatarDataHoraBR(c.concluidoEm) : '-'}</td></tr>`).join('');
}

async function carregarCobrancasPix({ silencioso = false, sincronizar = false, origemHistorico = false } = {}) {
  try {
    const qs = new URLSearchParams({ limite: '20' });
    if (sincronizar) qs.set('sincronizar', '1');
    const r = await chamarApi(`/api/pix/cobrancas?${qs.toString()}`);
    estadoPix.cobrancas = Array.isArray(r.cobrancas) ? r.cobrancas : [];
    estadoPix.erroHistorico = null;
    estadoPix.avisoSincronizacao = String(r.avisoSincronizacao || '').trim() || null;
    renderizarHistorico();
    if (!silencioso && estadoPix.avisoSincronizacao) setStatusPix(estadoPix.avisoSincronizacao, { erro: false });
    const atual = estadoPix.ultimaCobranca;
    if (atual?.id) {
      const encontrada = estadoPix.cobrancas.find((c) => c.id === atual.id);
      if (encontrada) {
        estadoPix.ultimaCobranca = { ...atual, ...encontrada };
        renderizarUltimoQrCode(estadoPix.ultimaCobranca);
        if (statusPago(encontrada.status, encontrada.concluidoEm) && !statusExpirado(encontrada.status)) {
          mostrarAvisoPixConcluido(true);
          pararPollingStatusPix();
        }
      }
    }
    return estadoPix.cobrancas;
  } catch (e) {
    const msg = `Erro ao carregar histórico de cobranças: ${e.message}`;
    if (origemHistorico) {
      estadoPix.erroHistorico = msg;
      estadoPix.avisoSincronizacao = null;
      renderizarHistorico();
      setStatusPix(msg, { erro: true });
    } else if (!silencioso) {
      setStatusPix(msg, { erro: true });
    }
    return [];
  }
}

function atualizarLogoBancoTopo(banco) {
  const img = pegarElemento('logoBancoTopo');
  if (!img) return;
  const logoUrl = banco && banco.logoUrl ? String(banco.logoUrl) : '';
  if (logoUrl) {
    img.src = logoUrl;
    img.alt = banco?.nomeBanco ? `Logo ${banco.nomeBanco}` : 'Logo do banco';
    img.classList.add('visivel');
  } else {
    img.removeAttribute('src');
    img.alt = '';
    img.classList.remove('visivel');
  }
}

function atualizarLogoPeloSelectBanco() {
  const sel = pegarElemento('selectBancoQr');
  const id = sel ? String(sel.value || '') : '';
  const banco = estadoPix.bancosCadastrados.find(b => b.id === id) || null;
  atualizarLogoBancoTopo(banco);
}

async function carregarCadastrosParaQr() {
  try {
    const [rb, rc] = await Promise.all([
      chamarApi('/api/cadastros/bancos'),
      chamarApi('/api/cadastros/chaves-pix'),
    ]);
    const bancos = Array.isArray(rb.bancos) ? rb.bancos : [];
    const chaves = Array.isArray(rc.chaves) ? rc.chaves : [];
    estadoPix.bancosCadastrados = bancos;
    const selB = pegarElemento('selectBancoQr');
    const selC = pegarElemento('selectChavePixQr');
    if (selB) selB.innerHTML = '<option value="">Selecione um banco...</option>' + bancos.map(b => `<option value="${b.id}">${b.nomeBanco} (ISPB ${b.ispb})</option>`).join('');
    if (selC) selC.innerHTML = '<option value="">Selecione uma chave Pix...</option>' + chaves.map(c => `<option value="${c.id}">${c.apelido} [${c.tipo}] - ${c.chaveMascarada}</option>`).join('');
    atualizarLogoPeloSelectBanco();
    return { bancos, chaves };
  } catch (e) {
    console.warn('Falha ao carregar cadastros para QR', e?.message);
    estadoPix.bancosCadastrados = [];
    atualizarLogoBancoTopo(null);
    return { bancos: [], chaves: [] };
  }
}

async function consultarStatusCobrancaAtual({ silencioso = true } = {}) {
  const atual = estadoPix.ultimaCobranca;
  if (!atual?.id || estadoPix.pollingEmAndamento) return;
  estadoPix.pollingEmAndamento = true;
  try {
    const r = await chamarApi(`/api/pix/cobrancas/${encodeURIComponent(atual.id)}?consultar=1`);
    const cobranca = r.cobranca || null;
    if (!cobranca) return;
    estadoPix.ultimaCobranca = { ...estadoPix.ultimaCobranca, ...cobranca };
    renderizarUltimoQrCode(estadoPix.ultimaCobranca);
    await carregarCobrancasPix({ silencioso: true, sincronizar: false });
    const ex = statusExibicao(estadoPix.ultimaCobranca.statusExibicao || estadoPix.ultimaCobranca.status, estadoPix.ultimaCobranca.concluidoEm);
    if (ex === 'Pago') { mostrarAvisoPixConcluido(true); setStatusPix('Pix concluido / pagamento confirmado.'); pararPollingStatusPix(); }
    else if (ex === 'Expirado') { mostrarAvisoPixConcluido(false); setStatusPix('Cobranca expirada.', { erro: true }); pararPollingStatusPix(); }
    else { mostrarAvisoPixConcluido(false); if (!silencioso) setStatusPix(`Aguardando pagamento... Status: ${ex}`); }
  } catch (e) {
    if (!silencioso) setStatusPix(`Erro ao consultar status: ${e.message}`, { erro: true });
  } finally {
    estadoPix.pollingEmAndamento = false;
  }
}

function iniciarPollingStatusPix() {
  pararPollingStatusPix();
  if (!estadoPix.ultimaCobranca?.id) return;
  estadoPix.pollingId = setInterval(() => { void consultarStatusCobrancaAtual({ silencioso: true }); }, 5000);
}

async function criarCobrancaPix() {
  const btn = pegarElemento('botaoCriarCobrancaPix');
  const valor = Number(pegarElemento('pixValor').value);
  const descricao = (pegarElemento('pixDescricao').value || '').trim();
  const bancoId = (pegarElemento('selectBancoQr')?.value || '').trim();
  const chavePixId = (pegarElemento('selectChavePixQr')?.value || '').trim();
  if (!bancoId) { setStatusPix('Selecione um banco cadastrado para gerar o QR Code.', { erro: true }); return; }
  if (!chavePixId) { setStatusPix('Selecione uma chave Pix cadastrada para gerar o QR Code.', { erro: true }); return; }
  if (!Number.isFinite(valor) || valor <= 0) { setStatusPix('Informe um valor valido maior que zero.', { erro: true }); return; }

  const senha = await window.pedirSenhaModal({
    titulo: 'Confirmar geracao de QR Code',
    descricao: 'Digite sua senha para gerar a cobrança Pix.',
    textoConfirmar: 'Gerar QR Code'
  });
  if (!senha) { setStatusPix('Geracao cancelada. A senha nao foi informada.'); return; }

  if (btn) btn.disabled = true;
  mostrarAvisoPixConcluido(false);
  iniciarProgressoQr();
  setStatusPix('Gerando QR Code...');
  try {
    const r = await chamarApi('/api/pix/cobrancas', {
      method: 'POST',
      body: JSON.stringify({ valor, descricao, bancoId, chavePixId, senhaConfirmacao: senha }),
    });
    const cobranca = r.cobranca || {};
    renderizarUltimoQrCode(cobranca);
    await carregarCobrancasPix({ silencioso: true, sincronizar: false });
    if (cobranca.id) renderizarUltimoQrCode({ ...estadoPix.ultimaCobranca, ...cobranca });
    concluirProgressoQr();
    const ex = statusExibicao(estadoPix.ultimaCobranca?.statusExibicao || cobranca.status, estadoPix.ultimaCobranca?.concluidoEm || cobranca.concluidoEm);
    if (ex === 'Pago') { mostrarAvisoPixConcluido(true); setStatusPix('Pix concluido / pagamento confirmado.'); }
    else if (ex === 'Expirado') { mostrarAvisoPixConcluido(false); setStatusPix('Cobranca expirada.', { erro: true }); }
    else { mostrarAvisoPixConcluido(false); setStatusPix(`Cobranca criada. Aguardando pagamento.${cobranca.avisoPagamento ? ' ' + cobranca.avisoPagamento : ''}`); }
    if (!statusConcluido(estadoPix.ultimaCobranca?.statusExibicao || cobranca.status, estadoPix.ultimaCobranca?.concluidoEm || cobranca.concluidoEm)) iniciarPollingStatusPix();
  } catch (e) {
    falharProgressoQr();
    setStatusPix(`Erro ao gerar QR Code: ${e.message}`, { erro: true });
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function registrarOuObterRecebedorPix() {
  const status = pegarElemento('statusRecebedor');
  status.textContent = 'Cadastrando/obtendo recebedor...';
  try {
    const r = await chamarApi('/api/pix/recebedor', { method: 'POST', body: '{}' });
    status.textContent = `Recebedor OK. recipientId: ${r.recipientId || '-'} (origem: ${r.origem || '-'})`;
  } catch (e) { status.style.color='var(--bad)'; status.textContent = `Erro no recebedor: ${e.message}`; }
}

function alternarHistorico() {
  const p = pegarElemento('painelHistoricoPix');
  const abrir = p.style.display === 'none';
  if (abrir) {
    setStatusPix('Carregando historico de cobrancas...');
    void carregarCobrancasPix({ silencioso: false, sincronizar: true, origemHistorico: true }).then(() => {
      renderizarHistorico();
      p.style.display = 'block';
    });
  } else p.style.display = 'none';
}

function definirFiltroHistorico(filtro) {
  estadoPix.filtroHistorico = filtro;
  renderizarHistorico();
  const mapa = { todos:'filtroHistoricoTodos', nao_concluidos:'filtroHistoricoNaoConcluidos', finalizados:'filtroHistoricoFinalizados' };
  Object.entries(mapa).forEach(([k,id]) => { const n=pegarElemento(id); if(n) n.style.outline = k===filtro ? '2px solid var(--accent)' : 'none'; });
}

async function hardRefreshSeguro() {
  pararPollingStatusPix();
  limparQrCodeTela();
  estadoPix.cobrancas = [];
  estadoPix.filtroHistorico = 'todos';
  ['pixValor','pixDescricao'].forEach(id => { const n=pegarElemento(id); if(n) n.value=''; });
  setStatusPix('Limpando dados da tela...');
  pegarElemento('statusRecebedor').textContent = '';
  pegarElemento('painelHistoricoPix').style.display = 'none';
  renderizarHistorico();
  try {
    if ('caches' in window) { const ks = await caches.keys(); await Promise.all(ks.map(k => caches.delete(k))); }
    if ('serviceWorker' in navigator) { const regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map(r => r.unregister())); }
  } catch (_) {}
  const url = new URL(window.location.href);
  url.searchParams.set('_hr', Date.now().toString());
  window.location.replace(url.toString());
}

async function sair() {
  try { await chamarApi('/api/auth/logout', { method: 'POST' }); } catch (_) {}
  limparSessaoLocal();
  limparQrCodeTela();
  window.location.replace('/login.html');
}

async function garantirAutenticacao() {
  if (!getSessaoToken()) { window.location.replace('/login.html'); return false; }
  try {
    const st = await chamarApi('/api/auth/status');
    if (!st.sessaoValida) { limparSessaoLocal(); window.location.replace('/login.html'); return false; }
    return true;
  } catch { limparSessaoLocal(); window.location.replace('/login.html'); return false; }
}

function configurarEventos() {
  pegarElemento('botaoCriarCobrancaPix').addEventListener('click', criarCobrancaPix);
  pegarElemento('botaoFecharQr').addEventListener('click', () => { limparQrCodeTela(); setStatusPix('QR Code fechado e limpo.'); });
  pegarElemento('botaoRegistrarRecebedorPix').addEventListener('click', registrarOuObterRecebedorPix);
  pegarElemento('botaoAlternarHistorico').addEventListener('click', alternarHistorico);
  pegarElemento('filtroHistoricoTodos').addEventListener('click', () => definirFiltroHistorico('todos'));
  pegarElemento('filtroHistoricoNaoConcluidos').addEventListener('click', () => definirFiltroHistorico('nao_concluidos'));
  pegarElemento('filtroHistoricoFinalizados').addEventListener('click', () => definirFiltroHistorico('finalizados'));
  pegarElemento('btnCopiarCopiaColaUltimo').addEventListener('click', () => copiarTextoComFeedback(pegarElemento('areaUltimoQrPix')?.dataset?.copia, 'Pix copia e cola', pegarElemento('statusPix')));
  pegarElemento('btnCopiarLinkUltimo').addEventListener('click', () => copiarTextoComFeedback(pegarElemento('areaUltimoQrPix')?.dataset?.link, 'Link', pegarElemento('statusPix')));
  pegarElemento('botaoHardRefresh').addEventListener('click', hardRefreshSeguro);
  const msgPadrao = pegarElemento('whatsMensagemPadrao');
  if (msgPadrao) msgPadrao.addEventListener('input', () => { salvarMensagemPadraoWhats(msgPadrao.value); atualizarPreviewWhats(); });
  pegarElemento('btnCopiarMensagemWhats')?.addEventListener('click', () => copiarTextoComFeedback(montarMensagemWhats(), 'Mensagem WhatsApp', pegarElemento('statusWhats')));
  pegarElemento('btnBaixarQrWhats')?.addEventListener('click', baixarQrCodeWhats);
  pegarElemento('btnCopiarQrWhats')?.addEventListener('click', copiarQrCodeWhats);
  pegarElemento('btnEnviarWhats')?.addEventListener('click', enviarWhatsApp);
  pegarElemento('selectBancoQr')?.addEventListener('change', atualizarLogoPeloSelectBanco);
  pegarElemento('botaoSair').addEventListener('click', sair);
}

(async function iniciar() {
  if (!pegarElemento('botaoCriarCobrancaPix')) return;
  configurarEventos();
  const ok = await garantirAutenticacao();
  if (!ok) return;
  if (window.__usuarioAutenticado) aplicarPermissoesNaTela();
  else document.addEventListener('usuario-carregado', aplicarPermissoesNaTela, { once: true });
  limparQrCodeTela();
  definirFiltroHistorico('todos');
  const msgPadrao = pegarElemento('whatsMensagemPadrao');
  if (msgPadrao) msgPadrao.value = obterMensagemPadraoWhats();
  atualizarPreviewWhats();
  await carregarCadastrosParaQr();
  if (temFlag('flag_recebimento')) await carregarCobrancasPix({ silencioso: true, sincronizar: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && estadoPix.ultimaCobranca?.id && !statusConcluido(estadoPix.ultimaCobranca.statusExibicao || estadoPix.ultimaCobranca.status, estadoPix.ultimaCobranca.concluidoEm)) {
      void consultarStatusCobrancaAtual({ silencioso: true });
    }
  });
})();
