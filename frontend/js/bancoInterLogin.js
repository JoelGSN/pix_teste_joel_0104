/*
  Login/cadastro do proprietário (usuário único).
  - Não expõe token de API na UI.
  - Token de sessão salvo em sessionStorage.
*/
const CHAVE_SESSAO = 'api_banco_sessao_token';

function el(id) { return document.getElementById(id); }
function setStatus(id, msg, erro) {
  const n = el(id);
  if (!n) return;
  n.textContent = msg || '';
  n.style.color = erro ? 'var(--bad)' : 'var(--muted)';
}

function setPainelCadastroVisivel(visivel) {
  const painel = el('painelCadastro');
  if (painel) painel.style.display = visivel ? 'block' : 'none';
}

async function api(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  const token = sessionStorage.getItem(CHAVE_SESSAO) || '';
  if (token) headers['x-session-token'] = token;
  const resp = await fetch(path, { ...options, headers });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(data.error || 'Erro na requisição.');
  return data;
}

async function carregarStatus() {
  try {
    const s = await api('/api/auth/status');
    if (s.sessaoValida) {
      window.location.replace('/recebimento-pix.html');
      return;
    }
    if (s.avisoPersistencia) {
      setStatus('statusCadastro', s.avisoPersistencia, true);
    }
    if (!s.cadastroPermitido) {
      const btnCad = el('btnCadastrar');
      if (btnCad) btnCad.disabled = true;
      setStatus('statusCadastro', 'Cadastro bloqueado: proprietário já cadastrado.');
    } else {
      setStatus('statusCadastro', 'Cadastro disponível para o proprietário.');
    }
  } catch (e) {
    setStatus('statusCadastro', e.message, true);
  }
}

async function cadastrar() {
  const username = (el('cadUsuario').value || '').trim() || 'proprietario';
  const senha = el('cadSenha').value || '';
  const senha2 = el('cadSenha2').value || '';
  if (senha !== senha2) return setStatus('statusCadastro', 'As senhas não conferem.', true);
  setStatus('statusCadastro', 'Cadastrando...');
  try {
    await api('/api/auth/cadastro', { method: 'POST', body: JSON.stringify({ username, senha }) });
    setStatus('statusCadastro', 'Cadastro realizado. Agora faça login.');
    el('cadSenha').value = ''; el('cadSenha2').value = '';
    el('btnCadastrar').disabled = true;
  } catch (e) {
    setStatus('statusCadastro', e.message, true);
  }
}

async function entrar() {
  const username = (el('loginUsuario').value || '').trim() || 'proprietario';
  const senha = el('loginSenha').value || '';
  setStatus('statusLogin', 'Entrando...');
  try {
    const r = await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, senha }) });
    sessionStorage.setItem(CHAVE_SESSAO, r.tokenSessao || '');
    el('loginSenha').value = '';
    window.location.replace('/recebimento-pix.html');
  } catch (e) {
    setStatus('statusLogin', e.message, true);
  }
}

const btnMostrarCadastro = el('btnMostrarCadastro');
if (btnMostrarCadastro) {
  btnMostrarCadastro.addEventListener('click', () => setPainelCadastroVisivel(true));
}
const btnCadastrar = el('btnCadastrar');
if (btnCadastrar) btnCadastrar.addEventListener('click', cadastrar);
const btnEntrar = el('btnEntrar');
if (btnEntrar) btnEntrar.addEventListener('click', entrar);
carregarStatus();
