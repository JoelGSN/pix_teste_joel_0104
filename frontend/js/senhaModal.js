/*
  frontend/js/senhaModal.js
  Modal reutilizavel para confirmar senha em acoes sensiveis.
  - Sem campo fixo na tela.
  - Senha limpa ao fechar/cancelar/confirmar.
*/
(function () {
  function garantirModal() {
    let overlay = document.getElementById('modalSenhaOverlay');
    if (overlay) return overlay;

    overlay = document.createElement('div');
    overlay.id = 'modalSenhaOverlay';
    overlay.className = 'modal-senha-overlay';
    overlay.style.display = 'none';
    overlay.innerHTML = '' +
      '<div class="modal-senha" role="dialog" aria-modal="true" aria-labelledby="modalSenhaTitulo">' +
        '<h3 id="modalSenhaTitulo" style="margin:0 0 8px">Confirmar senha</h3>' +
        '<p id="modalSenhaDescricao" class="sub" style="margin:0 0 12px">Digite sua senha para continuar.</p>' +
        '<label for="modalSenhaInput">Senha</label>' +
        '<input id="modalSenhaInput" type="password" autocomplete="current-password" placeholder="Sua senha" />' +
        '<div id="modalSenhaErro" class="status" style="color:var(--bad);min-height:20px"></div>' +
        '<div class="row" style="margin-top:8px">' +
          '<button id="modalSenhaCancelar" class="sec" type="button">Cancelar</button>' +
          '<button id="modalSenhaConfirmar" type="button">Confirmar</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(overlay);

    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) {
        const cancelar = document.getElementById('modalSenhaCancelar');
        if (cancelar) cancelar.click();
      }
    });

    return overlay;
  }

  function pedirSenha(opts) {
    opts = opts || {};
    const overlay = garantirModal();
    const input = document.getElementById('modalSenhaInput');
    const erro = document.getElementById('modalSenhaErro');
    const titulo = document.getElementById('modalSenhaTitulo');
    const desc = document.getElementById('modalSenhaDescricao');
    const btnOk = document.getElementById('modalSenhaConfirmar');
    const btnCancel = document.getElementById('modalSenhaCancelar');

    titulo.textContent = opts.titulo || 'Confirmar senha';
    desc.textContent = opts.descricao || 'Digite sua senha para continuar.';
    btnOk.textContent = opts.textoConfirmar || 'Confirmar';
    erro.textContent = '';
    input.value = '';
    overlay.style.display = 'flex';

    setTimeout(function () { input.focus(); }, 30);

    return new Promise(function (resolve) {
      let finalizado = false;

      function limpar() {
        input.value = '';
        erro.textContent = '';
        overlay.style.display = 'none';
        btnOk.removeEventListener('click', onConfirmar);
        btnCancel.removeEventListener('click', onCancelar);
        input.removeEventListener('keydown', onKeydown);
        document.removeEventListener('keydown', onEsc, true);
      }

      function finalizar(valor) {
        if (finalizado) return;
        finalizado = true;
        limpar();
        resolve(valor);
      }

      function onConfirmar() {
        const senha = input.value || '';
        if (!senha) {
          erro.textContent = 'Informe sua senha para continuar.';
          input.focus();
          return;
        }
        finalizar(senha);
      }

      function onCancelar() { finalizar(null); }

      function onKeydown(e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          onConfirmar();
        }
      }

      function onEsc(e) {
        if (e.key === 'Escape' && overlay.style.display !== 'none') {
          e.preventDefault();
          onCancelar();
        }
      }

      btnOk.addEventListener('click', onConfirmar);
      btnCancel.addEventListener('click', onCancelar);
      input.addEventListener('keydown', onKeydown);
      document.addEventListener('keydown', onEsc, true);
    });
  }

  window.pedirSenhaModal = pedirSenha;
})();
