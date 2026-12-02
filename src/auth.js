/*
  ARQUIVO: src/auth.js
  Autenticacao (proprietario unico + usuarios secundarios), sessoes, flags e auditoria.
  - Senha sempre com scrypt+salt (nunca texto puro).
  - Token de sessao aleatorio; so hash no banco.
*/
import crypto from 'node:crypto';
import { all, get, run } from './db.js';
import { registrarAuditoria } from './auditoria.js';

const SESSAO_HORAS = 8;
const USERNAME_PROPRIETARIO_PADRAO = 'proprietario';
const MAX_TENTATIVAS_LOGIN = 5;
const BLOQUEIO_MINUTOS = 15;
const PERFIS_VALIDOS = new Set(['PROPRIETARIO', 'OPERADOR', 'CONSULTA']);

function agoraIso() { return new Date().toISOString(); }
function hashToken(token) { return crypto.createHash('sha256').update(String(token || ''), 'utf8').digest('hex'); }

function timingSafeEqualTexto(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length !== bb.length) {
    const dummy = bb.length > 0 ? bb : Buffer.from([0]);
    crypto.timingSafeEqual(dummy, dummy);
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}

function normalizarUsername(username) {
  return String(username || '').trim().toLowerCase();
}

function validarSenhaForte(senha) {
  const s = String(senha || '');
  if (s.length < 8) return 'A senha deve ter pelo menos 8 caracteres.';
  if (s.length > 128) return 'Senha invalida.';
  return null;
}

function criarHashSenha(senha) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(senha), salt, 64).toString('hex');
  return { hash, salt };
}

function verificarSenha(senha, hashSalvo, saltSalvo) {
  try {
    const esperado = Buffer.from(String(hashSalvo || ''), 'hex');
    const calculado = crypto.scryptSync(String(senha || ''), String(saltSalvo || ''), 64);
    if (esperado.length !== calculado.length) return false;
    return crypto.timingSafeEqual(esperado, calculado);
  } catch { return false; }
}

function extrairIp(req) {
  const xf = req?.headers?.['x-forwarded-for'];
  if (typeof xf === 'string' && xf.trim()) return xf.split(',')[0].trim();
  return req?.ip || req?.socket?.remoteAddress || null;
}

async function obterProprietario() {
  return get(`SELECT * FROM usuarios_proprietario WHERE perfil='PROPRIETARIO' ORDER BY criado_em ASC LIMIT 1`)
    || get(`SELECT * FROM usuarios_proprietario ORDER BY criado_em ASC LIMIT 1`);
}

async function obterUsuarioPorUsername(username) {
  return get('SELECT * FROM usuarios_proprietario WHERE username = ? LIMIT 1', [normalizarUsername(username)]);
}

async function obterUsuarioPorId(id) {
  return get('SELECT * FROM usuarios_proprietario WHERE id = ? LIMIT 1', [id]);
}

function usuarioEstaBloqueado(usuario) {
  if (!usuario?.bloqueado_ate) return false;
  return new Date(usuario.bloqueado_ate).getTime() > Date.now();
}

function flagsDoUsuario(u) {
  const isProp = String(u?.perfil) === 'PROPRIETARIO';
  return {
    flag_extrato: isProp ? 1 : (u?.flag_extrato ? 1 : 0),
    flag_recebimento: isProp ? 1 : (u?.flag_recebimento ? 1 : 0),
    flag_cadastros: isProp ? 1 : (u?.flag_cadastros ? 1 : 0),
    flag_opcoes: isProp ? 1 : (u?.flag_opcoes ? 1 : 0),
  };
}

export async function obterStatusCadastroProprietario() {
  const dono = await obterProprietario();
  return { cadastroPermitido: !dono, proprietarioCadastrado: Boolean(dono) };
}

export async function cadastrarProprietario({ username, senha }) {
  const existente = await obterProprietario();
  if (existente) { const err = new Error('Cadastro bloqueado: o proprietario ja esta cadastrado.'); err.status = 403; throw err; }
  const usernameNormalizado = normalizarUsername(username) || USERNAME_PROPRIETARIO_PADRAO;
  // Mantem regra: primeiro cadastro e do proprietario (aceita o nome enviado, mas perfil PROPRIETARIO)
  const erroSenha = validarSenhaForte(senha);
  if (erroSenha) { const err = new Error(erroSenha); err.status = 400; throw err; }
  const { hash, salt } = criarHashSenha(senha);
  const id = crypto.randomUUID();
  const ts = agoraIso();
  await run(
    `INSERT INTO usuarios_proprietario (
      id, username, nome_exibicao, perfil, password_hash, password_salt, mfa_secret,
      keyfile_hash, keyfile_versao, keyfile_atualizado_em, ativo, versao_sessao,
      flag_extrato, flag_recebimento, flag_cadastros, flag_opcoes,
      tentativas_login_invalidas, bloqueado_ate, criado_em, atualizado_em
    ) VALUES (?, ?, ?, 'PROPRIETARIO', ?, ?, NULL, NULL, 0, NULL, 1, 1, 1,1,1,1, 0, NULL, ?, ?)`,
    [id, usernameNormalizado, 'Proprietario', hash, salt, ts, ts]
  );
  await registrarAuditoria({ usuarioId: id, username: usernameNormalizado, acao: 'CADASTRO_PROPRIETARIO', detalhe: 'Proprietario cadastrado' });
  return { id, username: usernameNormalizado, criadoEm: ts };
}

async function revogarSessoesUsuario(usuarioId) {
  await run('UPDATE sessoes_autenticacao SET revogado_em = ? WHERE usuario_id = ? AND revogado_em IS NULL', [agoraIso(), usuarioId]);
}

async function criarSessao(usuario) {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const id = crypto.randomUUID();
  const criadoEm = agoraIso();
  const expiraEm = new Date(Date.now() + SESSAO_HORAS * 60 * 60 * 1000).toISOString();
  await run(
    `INSERT INTO sessoes_autenticacao (id, usuario_id, token_hash, criado_em, expira_em, revogado_em, versao_sessao_usuario)
     VALUES (?, ?, ?, ?, ?, NULL, ?)`,
    [id, usuario.id, tokenHash, criadoEm, expiraEm, Number(usuario.versao_sessao || 1)]
  );
  return { token, expiraEm, sessaoId: id };
}

async function registrarFalhaLogin(usuario, req) {
  const tentativas = Number(usuario.tentativas_login_invalidas || 0) + 1;
  let bloqueadoAte = usuario.bloqueado_ate || null;
  if (tentativas >= MAX_TENTATIVAS_LOGIN) {
    bloqueadoAte = new Date(Date.now() + BLOQUEIO_MINUTOS * 60 * 1000).toISOString();
  }
  await run('UPDATE usuarios_proprietario SET tentativas_login_invalidas = ?, bloqueado_ate = ?, atualizado_em = ? WHERE id = ?',
    [tentativas, bloqueadoAte, agoraIso(), usuario.id]);
  await registrarAuditoria({ usuarioId: usuario.id, username: usuario.username, acao: 'LOGIN_FALHA', detalhe: `Tentativa invalida (${tentativas})`, ip: extrairIp(req) });
}

async function limparFalhasLogin(usuarioId) {
  await run('UPDATE usuarios_proprietario SET tentativas_login_invalidas = 0, bloqueado_ate = NULL, atualizado_em = ? WHERE id = ?', [agoraIso(), usuarioId]);
}

export async function loginProprietario({ username, senha }, req = null) {
  // Mantem nome da funcao por compatibilidade com server.js; agora suporta qualquer usuario ativo.
  const usernameNormalizado = normalizarUsername(username);
  const usuario = await obterUsuarioPorUsername(usernameNormalizado);
  if (!usuario) {
    await registrarAuditoria({ username: usernameNormalizado, acao: 'LOGIN_FALHA', detalhe: 'Usuario nao encontrado', ip: extrairIp(req) });
    const err = new Error('Credenciais invalidas.'); err.status = 401; throw err;
  }
  if (Number(usuario.ativo) !== 1) {
    await registrarAuditoria({ usuarioId: usuario.id, username: usuario.username, acao: 'LOGIN_BLOQUEADO', detalhe: 'Usuario inativo', ip: extrairIp(req) });
    const err = new Error('Usuario inativo.'); err.status = 403; throw err;
  }
  if (usuarioEstaBloqueado(usuario)) {
    await registrarAuditoria({ usuarioId: usuario.id, username: usuario.username, acao: 'LOGIN_BLOQUEADO', detalhe: 'Bloqueio temporario', ip: extrairIp(req) });
    const err = new Error('Usuario temporariamente bloqueado por tentativas invalidas. Tente mais tarde.'); err.status = 429; throw err;
  }
  if (!verificarSenha(senha, usuario.password_hash, usuario.password_salt)) {
    await registrarFalhaLogin(usuario, req);
    const err = new Error('Credenciais invalidas.'); err.status = 401; throw err;
  }

  // Keyfile do proprietario: se houver hash ativo, exige arquivo .key (enviado como base64 em keyfileConteudo)
  // Validacao implementada na etapa de keyfile; por enquanto, se ativo, bloqueia com mensagem clara.
  if (String(usuario.perfil) === 'PROPRIETARIO' && usuario.keyfile_hash) {
    const keyfileConteudo = req?.body?.keyfileConteudo;
    if (!keyfileConteudo) {
      const err = new Error('Arquivo-chave (.key) obrigatorio para o proprietario.'); err.status = 401; err.code = 'KEYFILE_REQUIRED'; throw err;
    }
    const ok = validarKeyfileConteudo(keyfileConteudo, usuario.keyfile_hash);
    if (!ok) {
      await registrarFalhaLogin(usuario, req);
      const err = new Error('Arquivo-chave invalido.'); err.status = 401; throw err;
    }
  }

  await limparFalhasLogin(usuario.id);

  // Sessao unica estrita para Proprietario: novo login encerra sessoes anteriores
  if (String(usuario.perfil) === 'PROPRIETARIO') {
    await revogarSessoesUsuario(usuario.id);
  }

  const sessao = await criarSessao(usuario);
  await registrarAuditoria({ usuarioId: usuario.id, username: usuario.username, acao: 'LOGIN_OK', detalhe: 'Login realizado', ip: extrairIp(req) });
  return {
    autenticado: true,
    usuario: { username: usuario.username, perfil: usuario.perfil, nomeExibicao: usuario.nome_exibicao || usuario.username, flags: flagsDoUsuario(usuario) },
    tokenSessao: sessao.token,
    expiraEm: sessao.expiraEm,
  };
}

function validarKeyfileConteudo(conteudo, hashEsperado) {
  try {
    const buf = Buffer.isBuffer(conteudo) ? conteudo : Buffer.from(String(conteudo || ''), 'base64');
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    const a = Buffer.from(hash, 'hex');
    const b = Buffer.from(String(hashEsperado || ''), 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch { return false; }
}

export async function validarSessaoPorToken(tokenSessao) {
  const token = String(tokenSessao || '').trim();
  if (!token) return null;
  const tokenHash = hashToken(token);
  const sessao = await get(
    `SELECT s.id, s.usuario_id, s.expira_em, s.revogado_em, s.versao_sessao_usuario,
            u.username, u.perfil, u.nome_exibicao, u.ativo, u.versao_sessao,
            u.flag_extrato, u.flag_recebimento, u.flag_cadastros, u.flag_opcoes
     FROM sessoes_autenticacao s
     JOIN usuarios_proprietario u ON u.id = s.usuario_id
     WHERE s.token_hash = ?
     LIMIT 1`,
    [tokenHash]
  );
  if (!sessao) return null;
  if (sessao.revogado_em) return null;
  if (new Date(sessao.expira_em).getTime() <= Date.now()) return null;
  if (Number(sessao.ativo) !== 1) return null;
  if (Number(sessao.versao_sessao_usuario || 1) !== Number(sessao.versao_sessao || 1)) return null;
  return {
    sessaoId: sessao.id,
    usuarioId: sessao.usuario_id,
    username: sessao.username,
    perfil: sessao.perfil,
    nomeExibicao: sessao.nome_exibicao || sessao.username,
    expiraEm: sessao.expira_em,
    flags: flagsDoUsuario(sessao),
  };
}

export async function revogarSessao(tokenSessao) {
  const token = String(tokenSessao || '').trim();
  if (!token) return { ok: true };
  const tokenHash = hashToken(token);
  await run('UPDATE sessoes_autenticacao SET revogado_em = ? WHERE token_hash = ? AND revogado_em IS NULL', [agoraIso(), tokenHash]);
  return { ok: true };
}

export async function encerrarTodasSessoes(usuarioId, motivo = 'Encerramento manual') {
  const u = await obterUsuarioPorId(usuarioId);
  if (!u) return;
  await run('UPDATE usuarios_proprietario SET versao_sessao = versao_sessao + 1, atualizado_em = ? WHERE id = ?', [agoraIso(), usuarioId]);
  await revogarSessoesUsuario(usuarioId);
  await registrarAuditoria({ usuarioId, username: u.username, acao: 'SESSOES_ENCERRADAS', detalhe: motivo });
}

export async function confirmarSenhaProprietario(usuarioId, senha) {
  const dono = await obterUsuarioPorId(usuarioId);
  if (!dono) { const err = new Error('Sessao invalida.'); err.status = 401; throw err; }
  if (!verificarSenha(senha, dono.password_hash, dono.password_salt)) {
    const err = new Error('Senha de confirmacao invalida.'); err.status = 401; throw err;
  }
  return true;
}

export async function confirmarSenhaUsuario(usuarioId, senha) { return confirmarSenhaProprietario(usuarioId, senha); }

export function extrairTokenSessao(req) {
  const h = req.headers?.['x-session-token'];
  if (typeof h === 'string' && h.trim()) return h.trim();
  const auth = req.headers?.authorization;
  if (typeof auth === 'string') {
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m && m[1]) return m[1].trim();
  }
  return '';
}

export { extrairIp, flagsDoUsuario };
