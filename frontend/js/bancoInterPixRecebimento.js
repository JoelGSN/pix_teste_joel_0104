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
const estadoPix = { cobrancas: [], filtroHistorico: 'todos', ultimaCobranca: null, bancosCadastrados: [] };

function pegarElemento(id) { return document.getElementById(id); }
function formatarMoeda(v) { return formatadorMoedaBRL.format(Number(v || 0)); }
function formatarDataHoraBR(iso) {
  if (!iso) return '-';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString('pt-BR');
}
function statusConcluido(status) {
  const s = String(status || '').trim().toUpperCase();
  return ['COMPLETED', 'PAID', 'CONCLUIDA', 'CONCLUIDO', 'SETTLED', 'RECEIVED'].includes(s);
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
    const st = pegarElemento('statusPix'); if (st) { st.style.color='var(--bad)'; st.textContent='Voce nao tem permissao para acoes de recebimento Pix neste perfil.'; }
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
    if (cobranca.descricao) linhas.push(`Descricao: ${cobranca.descricao}`);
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

function limparQrCodeTela() {
  estadoPix.ultimaCobranca = null;
  const area = pegarElemento('areaUltimoQrPix');
  if (area) { area.style.display = 'none'; area.dataset.copia = ''; area.dataset.link = ''; }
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

  pegarElemento('ultimoQrMetaPix').innerHTML = `<strong>ID:</strong> ${cobranca.id || '-'} | <strong>Valor:</strong> ${formatarMoeda(cobranca.valor)} | <strong>Status:</strong> ${cobranca.status || '-'}<br><strong>Descrição:</strong> ${cobranca.descricao || '-'}`;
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
  area.style.display = 'block';
  pegarElemento('ultimoQrVazio').style.display = 'none';
  atualizarPreviewWhats();
}

function obterCobrancasFiltradas() {
  const lista = Array.isArray(estadoPix.cobrancas) ? estadoPix.cobrancas : [];
  if (estadoPix.filtroHistorico === 'nao_concluidos') return lista.filter(c => !statusConcluido(c.status) && !c.concluidoEm);
  if (estadoPix.filtroHistorico === 'finalizados') return lista.filter(c => statusConcluido(c.status) || c.concluidoEm);
  return lista;
}

function renderizarHistorico() {
  const tbody = pegarElemento('tabelaHistoricoPix');
  const lista = obterCobrancasFiltradas();
  if (!lista.length) { tbody.innerHTML = '<tr><td colspan="5" style="color:var(--muted)">Nenhum registro.</td></tr>'; return; }
  tbody.innerHTML = lista.map(c => `<tr><td style="font-size:11px;word-break:break-all">${c.id || '-'}</td><td>${formatarDataHoraBR(c.criadoEm)}</td><td>${c.status || '-'}</td><td>${formatarMoeda(c.valor)}</td><td>${c.concluidoEm ? formatarDataHoraBR(c.concluidoEm) : '-'}</td></tr>`).join('');
}

async function carregarCobrancasPix({ silencioso = false } = {}) {
  const status = pegarElemento('statusPix');
  try {
    const r = await chamarApi('/api/pix/cobrancas?limite=20');
    estadoPix.cobrancas = Array.isArray(r.cobrancas) ? r.cobrancas : [];
    renderizarHistorico();
    return estadoPix.cobrancas;
  } catch (e) {
    if (!silencioso && status) status.textContent = `Erro ao carregar cobranças: ${e.message}`;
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

async function criarCobrancaPix() {
  const status = pegarElemento('statusPix');
  const valor = Number(pegarElemento('pixValor').value);
  const descricao = (pegarElemento('pixDescricao').value || '').trim();
  const bancoId = (pegarElemento('selectBancoQr')?.value || '').trim();
  const chavePixId = (pegarElemento('selectChavePixQr')?.value || '').trim();
  if (!bancoId) { status.textContent = 'Selecione um banco cadastrado para gerar o QR Code.'; status.style.color='var(--bad)'; return; }
  if (!chavePixId) { status.textContent = 'Selecione uma chave Pix cadastrada para gerar o QR Code.'; status.style.color='var(--bad)'; return; }
  if (!Number.isFinite(valor) || valor <= 0) { status.textContent = 'Informe um valor valido maior que zero.'; status.style.color='var(--bad)'; return; }

  const senha = await window.pedirSenhaModal({
    titulo: 'Confirmar geracao de QR Code',
    descricao: 'Digite sua senha para gerar a cobranca Pix.',
    textoConfirmar: 'Gerar QR Code'
  });
  if (!senha) { status.style.color='var(--muted)'; status.textContent = 'Geracao cancelada. A senha nao foi informada.'; return; }

  status.style.color='var(--muted)';
  status.textContent = 'Confirmando senha e gerando cobranca...';
  try {
    const r = await chamarApi('/api/pix/cobrancas', {
      method: 'POST',
      body: JSON.stringify({ valor, descricao, bancoId, chavePixId, senhaConfirmacao: senha }),
    });
    const cobranca = r.cobranca || {};
    renderizarUltimoQrCode(cobranca);
    await carregarCobrancasPix({ silencioso: true });
    if (cobranca.id) renderizarUltimoQrCode(cobranca);
    status.textContent = `Cobranca criada. Status: ${cobranca.status || '-'}${cobranca.avisoPagamento ? ' ' + cobranca.avisoPagamento : ''}`;
  } catch (e) {
    status.style.color='var(--bad)';
    status.textContent = `Erro ao gerar QR Code: ${e.message}`;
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
  if (abrir) { renderizarHistorico(); p.style.display = 'block'; }
  else p.style.display = 'none';
}

function definirFiltroHistorico(filtro) {
  estadoPix.filtroHistorico = filtro;
  renderizarHistorico();
  const mapa = { todos:'filtroHistoricoTodos', nao_concluidos:'filtroHistoricoNaoConcluidos', finalizados:'filtroHistoricoFinalizados' };
  Object.entries(mapa).forEach(([k,id]) => { const n=pegarElemento(id); if(n) n.style.outline = k===filtro ? '2px solid var(--accent)' : 'none'; });
}

async function hardRefreshSeguro() {
  limparQrCodeTela();
  estadoPix.cobrancas = [];
  estadoPix.filtroHistorico = 'todos';
  ['pixValor','pixDescricao'].forEach(id => { const n=pegarElemento(id); if(n) n.value=''; });
  pegarElemento('statusPix').textContent = 'Limpando dados da tela...';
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
  pegarElemento('botaoFecharQr').addEventListener('click', () => { limparQrCodeTela(); pegarElemento('statusPix').textContent = 'QR Code fechado e limpo.'; });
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
  if (temFlag('flag_recebimento')) await carregarCobrancasPix({ silencioso: true });
})();
