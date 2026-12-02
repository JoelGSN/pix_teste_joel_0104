/*
  Middleware: exige sessão autenticada do proprietário.
  - Lê token em x-session-token (ou Authorization Bearer).
  - Não expõe dados sensíveis.
*/

import crypto from 'node:crypto';
import { extrairTokenSessao, validarSessaoPorToken } from '../auth.js';
import { obterConfigAcessoApiBancoInter } from '../config/bancoInterConfig.js';

function tokensIguais(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length === 0 || bb.length === 0 || ba.length !== bb.length) {
    const dummy = bb.length > 0 ? bb : Buffer.from([0]);
    crypto.timingSafeEqual(dummy, dummy);
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}

function extrairApiToken(req) {
  const h = req.headers?.['x-api-token'];
  if (typeof h === 'string' && h.trim()) return h.trim();
  const auth = req.headers?.authorization;
  if (typeof auth === 'string') {
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m && m[1]) return m[1].trim();
  }
  return '';
}

export async function autenticarSessao(req, res, next) {
  try {
    // 1) Sessao de usuario (frontend logado)
    const tokenSessao = extrairTokenSessao(req);
    if (tokenSessao) {
      const sessao = await validarSessaoPorToken(tokenSessao);
      if (sessao) {
        req.usuarioAutenticado = {
          id: sessao.usuarioId,
          username: sessao.username,
          perfil: sessao.perfil,
          nomeExibicao: sessao.nomeExibicao,
          flags: sessao.flags,
        };
        req.sessaoAutenticada = { id: sessao.sessaoId, expiraEm: sessao.expiraEm };
        return next();
      }
    }

    // 2) Compatibilidade: token de API do .env (nao exibido na UI)
    const apiToken = extrairApiToken(req);
    const { tokenAcesso } = obterConfigAcessoApiBancoInter();
    if (tokenAcesso && apiToken && tokensIguais(apiToken, tokenAcesso)) {
      req.usuarioAutenticado = {
        id: 'api-token',
        username: 'api-token',
        perfil: 'PROPRIETARIO',
        flags: { flag_extrato: 1, flag_recebimento: 1, flag_cadastros: 1, flag_opcoes: 1 },
      };
      return next();
    }

    return res.status(401).json({ ok: false, error: 'Autenticacao necessaria. Faca login.' });
  } catch {
    return res.status(500).json({ ok: false, error: 'Erro interno de autenticacao.' });
  }
}