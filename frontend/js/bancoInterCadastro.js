/*
  frontend/js/bancoInterCadastro.js
  Tela de cadastro (Chaves Pix / Bancos) - CRUD via API, com sessÃ£o obrigatÃ³ria.
*/
const CHAVE_SESSAO = 'api_banco_sessao_token';
const el = (id) => document.getElementById(id);

function getSessaoToken() { return sessionStorage.getItem(CHAVE_SESSAO) || ''; }
function limparSessaoLocal() { sessionStorage.removeItem(CHAVE_SESSAO); }
function setStatus(id, msg, erro) { const n = el(id); if (!n) return; n.textContent = msg || ''; n.style.color = erro ? 'var(--bad)' : 'var(--muted)'; }

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const token = getSessaoToken();
  if (token) headers['x-session-token'] = token;
  const resp = await fetch(path, { ...options, headers });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    if (resp.status === 401) { limparSessaoLocal(); window.location.replace('/login.html'); }
    if (resp.status === 403) { const e = new Error(data.error || 'Acesso negado para este modulo.'); e.status = 403; throw e; }
    throw new Error(data.error || 'Erro na requisiÃ§Ã£o.');
  }
  return data;
}

function temFlag(flag) { const u = window.__usuarioAutenticado; return !!u && (String(u.perfil) === 'PROPRIETARIO' || Number(u.flags?.[flag]) === 1); }
function aplicarPermissoesNaTela() {
  if (!temFlag('flag_cadastros')) {
    ['btnSalvarChave','btnLimparChave','btnSalvarBanco','btnLimparBanco','btnRemoverLogoBanco'].forEach(id => { const n = el(id); if (n) n.classList.add('oculto-por-permissao'); });
    setStatus('statusBanco', 'Perfil sem permissao de cadastro: visualizacao/bloqueio aplicado.', true);
  }
  const u = window.__usuarioAutenticado;
  const ehProprietario = String(u?.perfil || '') === 'PROPRIETARIO';
  const painelImport = el('painelImportacaoBanco');
  if (painelImport) painelImport.style.display = ehProprietario ? 'block' : 'none';
}

async function garantirAutenticacao() {
  if (!getSessaoToken()) { window.location.replace('/login.html'); return false; }
  try { const st = await api('/api/auth/status'); if (!st.sessaoValida) { limparSessaoLocal(); window.location.replace('/login.html'); return false; } return true; }
  catch { limparSessaoLocal(); window.location.replace('/login.html'); return false; }
}

const AJUDA_CHAVE = {
  EMAIL: 'Formato E-mail: <code>nome@dominio.com</code> (sem espaÃ§os).',
  TELEFONE: 'Formato Telefone (E.164): <code>+55</code> + DDD + nÃºmero (ex.: <code>+5521968775665</code>), sem espaÃ§os ou traÃ§os.',
  CPF: 'Formato CPF: 11 dÃ­gitos numÃ©ricos (ex.: <code>11663056781</code>), sem pontos ou traÃ§os.',
  ALEATORIA: 'Formato AleatÃ³ria: UUID <code>xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx</code>.',
};
const PLACEHOLDER_CHAVE = {
  EMAIL: 'nome@dominio.com',
  TELEFONE: '+5521968775665',
  CPF: '11663056781',
  ALEATORIA: 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx',
};

function atualizarAjudaChave() {
  const tipo = (el('pixTipo').value || 'EMAIL').toUpperCase();
  el('pixAjudaFormato').innerHTML = AJUDA_CHAVE[tipo] || '';
  el('pixChave').placeholder = PLACEHOLDER_CHAVE[tipo] || '';
  if (tipo === 'CPF' && el('chavePixIdEdicao').value) {
    el('pixChave').placeholder = 'Deixe em branco para manter CPF atual';
  }
}

function limparFormChave() {
  el('chavePixIdEdicao').value = '';
  el('pixApelido').value = '';
  el('pixTipo').value = 'EMAIL';
  el('pixChave').value = '';
    el('btnSalvarChavePix').textContent = 'Salvar altera??es da chave';
  atualizarAjudaChave();
}

let logoArquivoSelecionado = null;
let logoUrlAtualEdicao = null;
let logoRemovidaNaEdicao = false;

function atualizarPreviewLogoBanco(src) {
  const wrap = el('bancoLogoPreviewWrap');
  const img = el('bancoLogoPreview');
  if (!wrap || !img) return;
  if (src) {
    img.src = src;
    wrap.style.display = 'block';
  } else {
    img.removeAttribute('src');
    wrap.style.display = 'none';
  }
}

function limparLogoBancoForm() {
  logoArquivoSelecionado = null;
  logoUrlAtualEdicao = null;
  logoRemovidaNaEdicao = false;
  const input = el('bancoLogo');
  if (input) input.value = '';
  atualizarPreviewLogoBanco('');
}

function limparFormBanco() {
  el('bancoIdEdicao').value = '';
  ['bancoNome','bancoItemId','bancoAgencia','bancoConta','bancoTitular','bancoDocumento','bancoIspb','bancoCidade'].forEach(id => el(id).value = '');
  el('bancoTipoConta').value = 'CHECKING_ACCOUNT';
  el('bancoCidade').value = 'SAO PAULO';
  el('btnSalvarBanco').textContent = 'Salvar banco';
  el('bancoDocumento').placeholder = 'Somente nÃºmeros (CPF 11 / CNPJ 14)';
  limparLogoBancoForm();
}

function renderChaves(chaves) {
  const tbody = el('tabelaChavesPix');
  if (!Array.isArray(chaves) || chaves.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" style="color:var(--muted)">Nenhuma chave cadastrada.</td></tr>'; return;
  }
  tbody.innerHTML = chaves.map(c => `
    <tr>
      <td>${c.apelido || '-'}</td>
      <td>${c.tipo || '-'}</td>
      <td style="word-break:break-all">${c.chaveMascarada || '-'}</td>
      <td>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button class="sec" data-edit-chave="${c.id}" type="button" style="width:auto;margin:0;padding:6px 8px">Editar</button>
          <button class="sec" data-del-chave="${c.id}" type="button" style="width:auto;margin:0;padding:6px 8px">Remover</button>
        </div>
      </td>
    </tr>`).join('');

  tbody.querySelectorAll('[data-edit-chave]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.getAttribute('data-edit-chave');
    const c = chaves.find(x => x.id === id); if (!c) return;
    el('chavePixIdEdicao').value = c.id;
    el('pixApelido').value = c.apelido || '';
    el('pixTipo').value = c.tipo || 'EMAIL';
    el('pixChave').value = (c.tipo === 'CPF') ? '' : (c.chaveMascarada || '');
    if (c.tipo === 'CPF') el('pixChave').placeholder = 'Deixe em branco para manter CPF atual';
    el('btnSalvarChavePix').textContent = 'Salvar altera??es da chave';
    atualizarAjudaChave();
    setStatus('statusChavePix', `Editando chave "${c.apelido}". CPF nÃ£o Ã© exibido completo por seguranÃ§a.`);
  }));
  tbody.querySelectorAll('[data-del-chave]').forEach(btn => btn.addEventListener('click', async () => {
    const id = btn.getAttribute('data-del-chave');
    const c = chaves.find(x => x.id === id);
    if (!c) return;
    const senha = await window.pedirSenhaModal({
      titulo: 'Confirmar remocao de chave Pix',
      descricao: `Digite sua senha para remover a chave "${c.apelido}".`,
      textoConfirmar: 'Remover'
    });
    if (!senha) { setStatus('statusChavePix', 'Remocao cancelada. A senha nao foi informada.'); return; }
    try {
      await api(`/api/cadastros/chaves-pix/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ senhaConfirmacao: senha }) });
      setStatus('statusChavePix', 'Chave Pix removida.');
      await carregarChaves();
    } catch (e) { setStatus('statusChavePix', e.message, true); }
  }));
}

function renderBancos(bancos) {
  const tbody = el('tabelaBancos');
  if (!Array.isArray(bancos) || bancos.length === 0) {
    tbody.innerHTML = '<tr><td colspan="5" style="color:var(--muted)">Nenhum banco cadastrado.</td></tr>'; return;
  }
  tbody.innerHTML = bancos.map(b => `
    <tr>
      <td>
        <div style="display:flex;gap:8px;align-items:center">
          ${b.logoUrl ? `<img src="${b.logoUrl}" alt="Logo ${b.nomeBanco || 'banco'}" style="width:28px;height:28px;object-fit:contain;border-radius:6px;background:var(--cor-branco);padding:2px">` : `<span style="width:28px;height:28px;border-radius:6px;background:var(--cor-fundo-botao-secundario);display:inline-flex;align-items:center;justify-content:center;font-size:10px;color:var(--cor-texto-secundario)">â€”</span>`}
          <div>${b.nomeBanco || '-'}<div style="color:var(--muted);font-size:11px">${b.instituicaoNomePluggy || ''}</div></div>
        </div>
      </td>
      <td>Ag ${b.agencia || '-'} / C ${b.conta || '-'}</td>
      <td>${b.nomeTitular || '-'}<div style="color:var(--muted);font-size:11px">${b.documentoMascarado || '***'}</div></td>
      <td>ISPB ${b.ispb || '-'}<div style="color:var(--muted);font-size:11px;word-break:break-all">Item: ${b.itemId || '-'}</div></td>
      <td>
        <div style="display:flex;gap:6px;flex-wrap:wrap">
          <button class="sec" data-edit-banco="${b.id}" type="button" style="width:auto;margin:0;padding:6px 8px">Editar</button>
          <button class="sec" data-del-banco="${b.id}" type="button" style="width:auto;margin:0;padding:6px 8px">Remover</button>
        </div>
      </td>
    </tr>`).join('');

  tbody.querySelectorAll('[data-edit-banco]').forEach(btn => btn.addEventListener('click', () => {
    const id = btn.getAttribute('data-edit-banco');
    const b = bancos.find(x => x.id === id); if (!b) return;
    el('bancoIdEdicao').value = b.id;
    el('bancoNome').value = b.nomeBanco || '';
    el('bancoItemId').value = b.itemId || '';
    el('bancoAgencia').value = b.agencia || '';
    el('bancoConta').value = b.conta || '';
    el('bancoTipoConta').value = b.tipoConta || 'CHECKING_ACCOUNT';
    el('bancoTitular').value = b.nomeTitular || '';
    el('bancoDocumento').value = '';
    el('bancoDocumento').placeholder = `Deixe em branco para manter (${b.documentoMascarado || 'documento atual'})`;
    el('bancoIspb').value = b.ispb || '';
    el('bancoCidade').value = b.cidadeRecebedor || 'SAO PAULO';
    logoArquivoSelecionado = null;
    logoUrlAtualEdicao = b.logoUrl || null;
    logoRemovidaNaEdicao = false;
    const inputLogo = el('bancoLogo'); if (inputLogo) inputLogo.value = '';
    atualizarPreviewLogoBanco(b.logoUrl || '');
    el('btnSalvarBanco').textContent = 'Salvar altera??es do banco';
    setStatus('statusBanco', `Editando banco "${b.nomeBanco}". Documento atual protegido por m?scara.`);
  }));
  tbody.querySelectorAll('[data-del-banco]').forEach(btn => btn.addEventListener('click', async () => {
    const id = btn.getAttribute('data-del-banco');
    const b = bancos.find(x => x.id === id);
    if (!b) return;
    const senha = await window.pedirSenhaModal({
      titulo: 'Confirmar remocao de banco',
      descricao: `Digite sua senha para remover o banco "${b.nomeBanco}".`,
      textoConfirmar: 'Remover'
    });
    if (!senha) { setStatus('statusBanco', 'Remocao cancelada. A senha nao foi informada.'); return; }
    try {
      await api(`/api/cadastros/bancos/${encodeURIComponent(id)}`, { method: 'DELETE', body: JSON.stringify({ senhaConfirmacao: senha }) });
      setStatus('statusBanco', 'Banco removido.');
      await carregarBancos();
    } catch (e) { setStatus('statusBanco', e.message, true); }
  }));
}

async function carregarChaves() {
  try { const r = await api('/api/cadastros/chaves-pix'); renderChaves(r.chaves || []); }
  catch (e) { setStatus('statusChavePix', e.message, true); }
}
async function carregarBancos() {
  try { const r = await api('/api/cadastros/bancos'); renderBancos(r.bancos || []); }
  catch (e) { setStatus('statusBanco', e.message, true); }
}

async function salvarChavePix() {
  const id = el('chavePixIdEdicao').value.trim();
  const payload = { apelido: el('pixApelido').value, tipo: el('pixTipo').value, chave: el('pixChave').value };
  const senha = await window.pedirSenhaModal({
    titulo: id ? 'Confirmar edicao de chave Pix' : 'Confirmar cadastro de chave Pix',
    descricao: 'Digite sua senha para confirmar esta acao.',
    textoConfirmar: id ? 'Salvar altera??es' : 'Cadastrar'
  });
  if (!senha) { setStatus('statusChavePix', 'Acao cancelada. A senha nao foi informada.'); return; }
  setStatus('statusChavePix', id ? 'Validando senha e salvando alteracoes...' : 'Validando senha e cadastrando chave Pix...');
  try {
    const body = JSON.stringify({ ...payload, senhaConfirmacao: senha });
    if (id) await api(`/api/cadastros/chaves-pix/${encodeURIComponent(id)}`, { method: 'PUT', body });
    else await api('/api/cadastros/chaves-pix', { method: 'POST', body });
    setStatus('statusChavePix', id ? 'Chave Pix atualizada com sucesso.' : 'Chave Pix cadastrada com sucesso.');
    limparFormChave();
    await carregarChaves();
  } catch (e) { setStatus('statusChavePix', e.message, true); }
}

async function enviarLogoBanco(senha) {
  if (!logoArquivoSelecionado) return null;
  const fd = new FormData();
  fd.append('senhaConfirmacao', senha);
  fd.append('logo', logoArquivoSelecionado);
  const headers = {};
  const token = getSessaoToken();
  if (token) headers['x-session-token'] = token;
  const resp = await fetch('/api/cadastros/bancos/logo', { method: 'POST', headers, body: fd });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    if (resp.status === 401) { limparSessaoLocal(); window.location.replace('/login.html'); }
    throw new Error(data.error || 'Erro ao enviar a logo.');
  }
  return data.logoUrl || null;
}

async function salvarBanco() {
  const id = el('bancoIdEdicao').value.trim();
  const payload = {
    nomeBanco: el('bancoNome').value,
    itemId: el('bancoItemId').value,
    agencia: el('bancoAgencia').value,
    conta: el('bancoConta').value,
    tipoConta: el('bancoTipoConta').value,
    nomeTitular: el('bancoTitular').value,
    documento: el('bancoDocumento').value,
    ispb: el('bancoIspb').value,
    cidadeRecebedor: el('bancoCidade').value || 'SAO PAULO',
  };
  const senha = await window.pedirSenhaModal({
    titulo: id ? 'Confirmar edicao de banco' : 'Confirmar cadastro de banco',
    descricao: 'Digite sua senha para confirmar esta acao.',
    textoConfirmar: id ? 'Salvar altera??es' : 'Cadastrar'
  });
  if (!senha) { setStatus('statusBanco', 'Acao cancelada. A senha nao foi informada.'); return; }
  setStatus('statusBanco', id ? 'Validando senha e resolvendo dados na Pluggy...' : 'Validando senha e resolvendo dados na Pluggy...');
  try {
    let logoUrl;
    if (logoArquivoSelecionado) logoUrl = await enviarLogoBanco(senha);
    else if (logoRemovidaNaEdicao) logoUrl = null;
    else if (id) logoUrl = logoUrlAtualEdicao;

    const bodyObj = { ...payload, senhaConfirmacao: senha };
    if (logoUrl !== undefined) bodyObj.logoUrl = logoUrl;
    const body = JSON.stringify(bodyObj);
    if (id) await api(`/api/cadastros/bancos/${encodeURIComponent(id)}`, { method: 'PUT', body });
    else await api('/api/cadastros/bancos', { method: 'POST', body });
    setStatus('statusBanco', id ? 'Banco atualizado com sucesso (resolucao automatica concluida).' : 'Banco cadastrado com sucesso (resolucao automatica concluida).');
    limparFormBanco();
    await carregarBancos();
  } catch (e) { setStatus('statusBanco', e.message, true); }
}

async function hardRefreshSeguro() {
  try {
    if ('caches' in window) { const ks = await caches.keys(); await Promise.all(ks.map(k => caches.delete(k))); }
    if ('serviceWorker' in navigator) { const regs = await navigator.serviceWorker.getRegistrations(); await Promise.all(regs.map(r => r.unregister())); }
  } catch (_) {}
  const url = new URL(window.location.href); url.searchParams.set('_hr', Date.now().toString());
  window.location.replace(url.toString());
}
async function importarBancoSqlite() {
  const u = window.__usuarioAutenticado;
  if (String(u?.perfil || '') !== 'PROPRIETARIO') { setStatus('statusImportacaoBanco', 'Apenas o proprietario pode importar banco.', true); return; }
  const input = el('arquivoImportacaoSqlite');
  const file = input?.files?.[0];
  if (!file) { setStatus('statusImportacaoBanco', 'Selecione um arquivo .sqlite/.db.', true); return; }
  const senha = await window.pedirSenhaModal({
    titulo: 'Confirmar importacao de banco',
    descricao: 'A importacao grava dados no banco atual. Digite sua senha de proprietario.',
    textoConfirmar: 'Importar'
  });
  if (!senha) { setStatus('statusImportacaoBanco', 'Importacao cancelada.'); return; }
  setStatus('statusImportacaoBanco', 'Importando dados para o banco atual...');
  try {
    const fd = new FormData();
    fd.append('senhaConfirmacao', senha);
    fd.append('arquivoSqlite', file);
    const headers = {};
    const token = getSessaoToken();
    if (token) headers['x-session-token'] = token;
    const resp = await fetch('/api/admin/importar-banco-sqlite', { method: 'POST', headers, body: fd });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      if (resp.status === 401) { limparSessaoLocal(); window.location.replace('/login.html'); }
      throw new Error(data.error || 'Erro na importacao.');
    }
    const r = data.resumo || {};
        setStatus('statusImportacaoBanco', `Importacao concluida (${r.providerDestino || 'destino'}). Importadas: ${r.totalImportadas || 0}, ignoradas: ${r.totalIgnoradas || 0}.`);
    if (input) input.value = '';
  } catch (e) { setStatus('statusImportacaoBanco', e.message, true); }
}

async function sair() { try { await api('/api/auth/logout', { method: 'POST' }); } catch (_) {} limparSessaoLocal(); window.location.replace('/login.html'); }

function configurarEventos() {
  el('pixTipo').addEventListener('change', atualizarAjudaChave);
  el('btnSalvarChavePix').addEventListener('click', salvarChavePix);
  el('btnCancelarEdicaoChave').addEventListener('click', () => { limparFormChave(); setStatus('statusChavePix', 'EdiÃ§Ã£o cancelada.'); });
  el('btnSalvarBanco').addEventListener('click', salvarBanco);
  el('btnCancelarEdicaoBanco').addEventListener('click', () => { limparFormBanco(); setStatus('statusBanco', 'EdiÃ§Ã£o cancelada.'); });
  const inputLogo = el('bancoLogo');
  if (inputLogo) inputLogo.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { setStatus('statusBanco', 'A logo deve ter no mÃ¡ximo 2 MB.', true); inputLogo.value = ''; return; }
    const tipos = ['image/png','image/jpeg','image/webp','image/svg+xml'];
    if (!tipos.includes(file.type)) { setStatus('statusBanco', 'Tipo de imagem invÃ¡lido. Use PNG, JPEG, WEBP ou SVG.', true); inputLogo.value = ''; return; }
    logoArquivoSelecionado = file;
    logoRemovidaNaEdicao = false;
    const reader = new FileReader();
    reader.onload = () => atualizarPreviewLogoBanco(String(reader.result || ''));
    reader.readAsDataURL(file);
  });
  const btnRemLogo = el('btnRemoverLogoBanco');
  if (btnRemLogo) btnRemLogo.addEventListener('click', () => {
    logoArquivoSelecionado = null;
    logoRemovidaNaEdicao = true;
    logoUrlAtualEdicao = null;
    const i = el('bancoLogo'); if (i) i.value = '';
    atualizarPreviewLogoBanco('');
  });
  const btnImp = el('btnImportarBancoSqlite'); if (btnImp) btnImp.addEventListener('click', importarBancoSqlite);
  el('botaoHardRefresh').addEventListener('click', hardRefreshSeguro);
  el('botaoSair').addEventListener('click', sair);
}

(async function iniciar() {
  if (!el('btnSalvarChavePix')) return;
  configurarEventos();
  const ok = await garantirAutenticacao();
  if (!ok) return;
  if (window.__usuarioAutenticado) aplicarPermissoesNaTela();
  else document.addEventListener('usuario-carregado', aplicarPermissoesNaTela, { once: true });
  atualizarAjudaChave();
  limparFormBanco();
  await Promise.all([carregarChaves(), carregarBancos()]);
})();




