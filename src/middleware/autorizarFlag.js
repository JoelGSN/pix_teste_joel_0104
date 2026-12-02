import { registrarAuditoria } from '../auditoria.js';

const MAPA_FLAG = {
  extrato: 'flag_extrato',
  recebimento: 'flag_recebimento',
  cadastros: 'flag_cadastros',
  opcoes: 'flag_opcoes',
};

function temPermissao(u, flag) {
  if (!u) return false;
  if (String(u.perfil) === 'PROPRIETARIO') return true;
  return Number(u.flags?.[flag]) === 1;
}

async function negar(req, res, modulo) {
  const u = req.usuarioAutenticado;
  try {
    await registrarAuditoria({
      usuarioId: u?.id,
      username: u?.username,
      acao: 'ACESSO_NEGADO',
      detalhe: `Modulo=${modulo}`,
      ip: req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || null,
    });
  } catch {}
  return res.status(403).json({ ok: false, error: 'Acesso negado para este modulo.', modulo, codigo: 'PERMISSAO_INSUFICIENTE' });
}

export function exigirFlag(modulo) {
  const flag = MAPA_FLAG[modulo];
  if (!flag) throw new Error(`Modulo de autorizacao invalido: ${modulo}`);
  return async (req, res, next) => {
    try {
      const u = req.usuarioAutenticado;
      if (!u) return res.status(401).json({ ok: false, error: 'Autenticacao necessaria.' });
      if (temPermissao(u, flag)) return next();
      return negar(req, res, modulo);
    } catch {
      return res.status(500).json({ ok: false, error: 'Erro interno de autorizacao.' });
    }
  };
}

export function exigirQualquerFlag(modulos = []) {
  const flags = modulos.map((m) => ({ modulo: m, flag: MAPA_FLAG[m] }));
  if (flags.some(f => !f.flag)) throw new Error('Modulo de autorizacao invalido');
  return async (req, res, next) => {
    try {
      const u = req.usuarioAutenticado;
      if (!u) return res.status(401).json({ ok: false, error: 'Autenticacao necessaria.' });
      if (flags.some(f => temPermissao(u, f.flag))) return next();
      return negar(req, res, modulos.join('|'));
    } catch {
      return res.status(500).json({ ok: false, error: 'Erro interno de autorizacao.' });
    }
  };
}
