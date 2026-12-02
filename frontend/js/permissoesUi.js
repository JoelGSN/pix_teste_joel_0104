/* frontend/js/permissoesUi.js
   Oculta nav/acoes por flags de perfil. Nao substitui seguranca do backend. */
(function () {
  const CHAVE_SESSAO = 'api_banco_sessao_token';
  function token() { return sessionStorage.getItem(CHAVE_SESSAO) || ''; }

  async function buscarUsuario() {
    const t = token();
    if (!t) return null;
    try {
      const resp = await fetch('/api/auth/me', { headers: { 'x-session-token': t } });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) return null;
      return data.usuario || null;
    } catch { return null; }
  }

  function temFlag(usuario, flag) {
    if (!usuario) return false;
    if (String(usuario.perfil) === 'PROPRIETARIO') return true;
    return Number(usuario.flags?.[flag]) === 1;
  }

  function ocultar(el) {
    if (!el) return;
    el.classList.add('oculto-por-permissao');
    el.setAttribute('aria-hidden', 'true');
    el.tabIndex = -1;
  }

  function aplicar(usuario) {
    if (!usuario) return;
    const mapaNav = [
      { sel: 'a[href="/index.html"]', flag: 'flag_recebimento' },
      { sel: 'a[href="/recebimento-pix.html"]', flag: 'flag_recebimento' },
      { sel: 'a[href="/cadastro.html"]', flag: 'flag_cadastros' },
      { sel: 'a[href="/opcoes.html"]', flag: 'flag_opcoes' },
    ];
    mapaNav.forEach(({ sel, flag }) => {
      if (!temFlag(usuario, flag)) document.querySelectorAll(sel).forEach(ocultar);
    });

    // Tela atual sem permissao: redireciona para primeira permitida
    const pagina = (location.pathname.split('/').pop() || 'index.html').toLowerCase();
    const paginaFlag = {
      'index.html': 'flag_recebimento',
      'recebimento-pix.html': 'flag_recebimento',
      'cadastro.html': 'flag_cadastros',
      'opcoes.html': 'flag_opcoes',
    }[pagina];
    if (paginaFlag && !temFlag(usuario, paginaFlag)) {
      const destino = mapaNav.find(m => temFlag(usuario, m.flag));
      if (destino) window.location.replace(destino.sel.match(/href="([^"]+)"/)[1]);
      return;
    }

    // Acoes por tela
    if (!temFlag(usuario, 'flag_recebimento')) {
      ['botaoSincronizarBanco','botaoConsultarExtrato','botaoLimparFiltros'].forEach(id => ocultar(document.getElementById(id)));
    }
    if (!temFlag(usuario, 'flag_recebimento')) {
      ['botaoCriarCobrancaPix','botaoFecharQr','botaoRegistrarRecebedorPix','botaoAlternarHistorico','filtroHistoricoTodos','filtroHistoricoNaoConcluidos','filtroHistoricoFinalizados','btnBaixarQrWhats','btnCopiarQrWhats','btnCopiarMensagemWhats','btnEnviarWhats','btnCopiarCopiaColaUltimo','btnCopiarLinkUltimo'].forEach(id => ocultar(document.getElementById(id)));
    }
    if (!temFlag(usuario, 'flag_cadastros')) {
      ['btnSalvarChave','btnLimparChave','btnSalvarBanco','btnLimparBanco','btnRemoverLogoBanco'].forEach(id => ocultar(document.getElementById(id)));
    }

    document.body.dataset.perfilUsuario = String(usuario.perfil || '');
    document.body.dataset.flagsUsuario = JSON.stringify(usuario.flags || {});
  }

  async function init() {
    const usuario = await buscarUsuario();
    window.__usuarioAutenticado = usuario;
    aplicar(usuario);
    document.dispatchEvent(new CustomEvent('usuario-carregado', { detail: usuario }));
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
