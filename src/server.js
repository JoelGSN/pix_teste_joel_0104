/*
  api_banco_deploy - servidor focado em recebimento Pix.
  Inclui: auth/sessao, cadastros (chaves/bancos), recebimento Pix, webhook.
*/
import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import multer from 'multer';
import { fileURLToPath } from 'node:url';

import { initDb, closeDb, dbInfo } from './db.js';
import { BANCO_INTER_CONFIG, obterUrlLocal, obterConfigWebhookBancoInter } from './config/bancoInterConfig.js';
import { validarAssinaturaWebhookBancoInter, processarEventoWebhookBancoInter, extrairNomeEventoWebhookBancoInter, listarEventosWebhookBancoInter, ehEventoWebhookSuportado } from './bancoInterWebhook.js';
import { obterCredenciaisPluggy } from './config/bancoInterConfig.js';
import { autenticarSessao } from './middleware/autenticarSessao.js';
import { exigirFlag, exigirQualquerFlag } from './middleware/autorizarFlag.js';
import { obterStatusCadastroProprietario, cadastrarProprietario, loginProprietario, revogarSessao, extrairTokenSessao, validarSessaoPorToken, confirmarSenhaUsuario, extrairIp } from './auth.js';
import { obterOuCriarRecebedorPixBancoInter, atualizarStatusCobrancaRecebimentoPixBancoInter, listarCobrancasRecebimentoPixBancoInter, gerarCobrancaRecebimentoPixComAtualizacaoInteligente, obterCobrancaRecebimentoPixPorId, sincronizarStatusCobrancasPendentesPixBancoInter } from './bancoInterPix.js';
import { listarChavesPix, criarChavePix, atualizarChavePix, removerChavePix, listarBancosCadastrados, criarBancoCadastrado, atualizarBancoCadastrado, removerBancoCadastrado, obterBancoCadastradoPorId } from './cadastrosPixBancos.js';
import { importarSqliteDeBuffer } from './importacaoBancoSqlite.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const caminhoFrontend = path.join(__dirname, '..', 'frontend');
const ehVercel = process.env.VERCEL === '1';
// Na Vercel, /var/task e somente leitura. Usamos /tmp para uploads (efemero).
const caminhoUploadsBancos = ehVercel
  ? path.join('/tmp', 'api_banco_uploads', 'bancos')
  : path.join(caminhoFrontend, 'uploads', 'bancos');

function garantirDirUploadsBancos() {
  try {
    fs.mkdirSync(caminhoUploadsBancos, { recursive: true });
  } catch (e) {
    // Nao derruba o servidor na inicializacao; rotas de upload retornam erro amigavel.
    console.warn('[uploads] nao foi possivel criar diretorio de uploads:', e?.message || e);
  }
}
garantirDirUploadsBancos();

const LOGO_MIME_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/svg+xml': '.svg' };
const uploadLogoBanco = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      garantirDirUploadsBancos();
      cb(null, caminhoUploadsBancos);
    },
    filename: (_req, file, cb) => {
      const ext = LOGO_MIME_EXT[file.mimetype] || '.bin';
      cb(null, `banco-${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`);
    },
  }),
  limits: { fileSize: 2 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (LOGO_MIME_EXT[file.mimetype]) return cb(null, true);
    return cb(Object.assign(new Error('Tipo de imagem invÃ¡lido. Use PNG, JPEG, WEBP ou SVG.'), { status: 400 }));
  },
});

const uploadImportacaoDb = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const nome = String(file.originalname || '').toLowerCase();
    if (nome.endsWith('.sqlite') || nome.endsWith('.db') || file.mimetype === 'application/octet-stream' || file.mimetype === 'application/x-sqlite3') return cb(null, true);
    return cb(Object.assign(new Error('Arquivo invalido. Envie um .sqlite/.db.'), { status: 400 }));
  },
});
function uploadLogoBancoMiddleware(req, res, next) {
  garantirDirUploadsBancos();
  uploadLogoBanco.single('logo')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ ok: false, error: 'A logo deve ter no máximo 2 MB.' });
    return next(err);
  });
}

function exigirProprietario(req, res, next) {
  const u = req.usuarioAutenticado;
  if (!u) return res.status(401).json({ ok: false, error: 'Autenticacao necessaria.' });
  if (String(u.perfil) !== 'PROPRIETARIO') {
    return res.status(403).json({ ok: false, error: 'Acesso restrito ao proprietario.', codigo: 'APENAS_PROPRIETARIO' });
  }
  return next();
}

function uploadImportacaoDbMiddleware(req, res, next) {
  uploadImportacaoDb.single('arquivoSqlite')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ ok: false, error: 'Arquivo SQLite excede o limite permitido.' });
    return next(err);
  });
}
function removerArquivoLogo(relPath) {
  const rel = String(relPath || '').trim();
  if (!rel.startsWith('/uploads/bancos/')) return;
  const nome = path.basename(rel);
  const abs = path.join(caminhoUploadsBancos, nome);
  if (fs.existsSync(abs)) { try { fs.unlinkSync(abs); } catch { /* ignora */ } }
}

function validarAssinaturaImagem(filePath, mimetype) {
  const buf = fs.readFileSync(filePath);
  if (!buf || buf.length === 0) return false;
  if (mimetype === 'image/png') return buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (mimetype === 'image/jpeg') return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (mimetype === 'image/webp') return buf.length >= 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP';
  if (mimetype === 'image/svg+xml') {
    const txt = buf.toString('utf8', 0, Math.min(buf.length, 4096)).toLowerCase();
    return (txt.includes('<svg') || txt.includes('<?xml')) && !txt.includes('<script') && !txt.includes('javascript:') && !txt.includes('onload=');
  }
  return false;
}

function validarLogoUrlBanco(logoUrl) {
  const v = String(logoUrl || '').trim();
  if (!v) return null;
  if (!/^\/uploads\/bancos\/[a-zA-Z0-9._-]+$/.test(v)) throw Object.assign(new Error('logoUrl invÃ¡lida.'), { status: 400 });
  return v;
}

app.disable('x-powered-by');
const origensCors = String(process.env.CORS_ORIGENS_PERMITIDAS || '').split(',').map((s) => s.trim()).filter(Boolean);
app.use(cors(origensCors.length > 0 ? { origin: origensCors } : { origin: false }));
app.use(express.json({
  limit: '100kb',
  verify: (req, _res, buf) => { req.rawBody = buf.toString('utf8'); },
}));
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
// Servir uploads locais e, na Vercel, tambem do /tmp (efemero).
app.use('/uploads', express.static(path.join(caminhoFrontend, 'uploads'), { dotfiles: 'deny', index: false, setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff') }));
if (ehVercel) {
  app.use('/uploads', express.static(path.join('/tmp', 'api_banco_uploads'), { dotfiles: 'deny', index: false, setHeaders: (res) => res.setHeader('X-Content-Type-Options', 'nosniff') }));
}
app.use(express.static(caminhoFrontend));

const avisoPersistenciaVercel = (ehVercel && !dbInfo.persistente)
  ? 'Vercel sem banco persistente (TURSO_DATABASE_URL): SQLite em /tmp e efemero. Login/usuarios podem sumir entre requisicoes.'
  : null;

app.get(BANCO_INTER_CONFIG.rotas.health, (_req, res) => res.json({
  ok: true,
  banco: BANCO_INTER_CONFIG.banco.codigo,
  modulo: 'recebimento-pix',
  persistencia: dbInfo.provider,
  persistente: dbInfo.persistente,
}));

app.get('/api/auth/status', async (req, res, next) => {
  try {
    const status = await obterStatusCadastroProprietario();
    const token = extrairTokenSessao(req);
    const sessaoValida = token ? Boolean(await validarSessaoPorToken(token)) : false;
    res.json({ ok: true, ...status, sessaoValida, ...(avisoPersistenciaVercel ? { avisoPersistencia: avisoPersistenciaVercel } : {}) });
  } catch (erro) { next(erro); }
});
app.post('/api/auth/cadastro', async (req, res, next) => {
  try {
    const { username, senha } = req.body || {};
    const usuario = await cadastrarProprietario({ username, senha });
    res.status(201).json({
      ok: true,
      usuario: { username: usuario.username },
      ...(avisoPersistenciaVercel ? { avisoPersistencia: avisoPersistenciaVercel } : {}),
    });
  } catch (erro) { next(erro); }
});
app.post('/api/auth/login', async (req, res, next) => {
  try {
    const { username, senha } = req.body || {};
    const resultado = await loginProprietario({ username, senha }, req);
    res.json({ ok: true, ...resultado, ...(avisoPersistenciaVercel ? { avisoPersistencia: avisoPersistenciaVercel } : {}) });
  } catch (erro) { next(erro); }
});
app.post('/api/auth/logout', async (req, res, next) => {
  try { await revogarSessao(extrairTokenSessao(req)); res.json({ ok: true }); } catch (erro) { next(erro); }
});

app.use((req, res, next) => {
  if (!req.path.startsWith('/api/')) return next();
  if (req.path === BANCO_INTER_CONFIG.rotas.webhookBancoInter) return next();
  if (['/api/auth/status', '/api/auth/cadastro', '/api/auth/login'].includes(req.path)) return next();
  return autenticarSessao(req, res, next);
});

app.get('/api/auth/me', async (req, res) => {
  const u = req.usuarioAutenticado;
  if (!u) return res.status(401).json({ ok: false, error: 'NÃ£o autenticado.' });
  res.json({ ok: true, usuario: { username: u.username, perfil: u.perfil, nomeExibicao: u.nomeExibicao || u.username, flags: u.flags } });
});

async function exigirConfirmacaoSenha(req, res, mensagem) {
  const senha = String(req.body?.senhaConfirmacao || req.headers['x-confirm-password'] || '');
  if (!senha) { res.status(400).json({ ok: false, error: mensagem || 'Confirme sua senha para continuar.' }); return false; }
  await confirmarSenhaUsuario(req.usuarioAutenticado.id, senha);
  return true;
}

// Webhook (assinatura, sem sessao)
app.post(BANCO_INTER_CONFIG.rotas.webhookBancoInter, async (req, res) => {
  try {
    const configWebhook = obterConfigWebhookBancoInter();
    const resultadoValidacao = validarAssinaturaWebhookBancoInter({
      rawBody: req.rawBody,
      headers: req.headers,
      secretPluggy: configWebhook.secretPluggy,
      toleranciaTimestampSegundos: configWebhook.toleranciaTimestampSegundos,
    });
    const evento = extrairNomeEventoWebhookBancoInter(req.body);
    const cred = obterCredenciaisPluggy();
    const clientIdEsperado = String(cred?.clientId || '').trim() || null;
    if (!resultadoValidacao.ok) {
      try {
        await processarEventoWebhookBancoInter({ evento, payload: req.body, headers: req.headers, assinaturaValida: false, formato: resultadoValidacao.formato || null, provedor: resultadoValidacao.provedor || 'DESCONHECIDO', clientIdEsperado });
      } catch { /* resposta segura */ }
      return res.status(resultadoValidacao.status || 401).json({ ok: false, error: resultadoValidacao.erro || 'Assinatura de webhook invÃ¡lida.' });
    }
    const resultado = await processarEventoWebhookBancoInter({ evento, payload: req.body, headers: req.headers, assinaturaValida: true, formato: resultadoValidacao.formato || null, provedor: resultadoValidacao.provedor || 'DESCONHECIDO', clientIdEsperado });
    console.log('[webhook-pluggy] evento recebido e validado', { evento, suportado: ehEventoWebhookSuportado(evento), provedor: resultadoValidacao.provedor || 'PLUGGY', duplicado: Boolean(resultado?.duplicado) });
    return res.status(200).json({ ok: true, recebido: true, duplicado: Boolean(resultado?.duplicado), eventoSuportado: ehEventoWebhookSuportado(evento) });
  } catch (_erro) {
    return res.status(500).json({ ok: false, error: 'Erro interno ao processar webhook do Banco Inter.' });
  }
});
app.get(BANCO_INTER_CONFIG.rotas.webhookEventos, async (req, res, next) => {
  try { res.json({ ok: true, eventos: await listarEventosWebhookBancoInter(req.query?.limite ?? req.query?.limit ?? 20) }); } catch (e) { next(e); }
});

// Cadastros (necessÃ¡rios para recebimento)
app.get(BANCO_INTER_CONFIG.rotas.cadastrosChavesPix, exigirQualquerFlag(['cadastros', 'recebimento']), async (_req, res, next) => {
  try { res.json({ ok: true, chaves: await listarChavesPix() }); } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.cadastrosChavesPix, exigirFlag('cadastros'), async (req, res, next) => {
  try { if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para cadastrar a chave Pix.')) return; res.status(201).json({ ok: true, chave: await criarChavePix(req.body || {}) }); } catch (e) { next(e); }
});
app.put(BANCO_INTER_CONFIG.rotas.cadastrosChavesPixItem, exigirFlag('cadastros'), async (req, res, next) => {
  try { if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para editar a chave Pix.')) return; res.json({ ok: true, chave: await atualizarChavePix(req.params.id, req.body || {}) }); } catch (e) { next(e); }
});
app.delete(BANCO_INTER_CONFIG.rotas.cadastrosChavesPixItem, exigirFlag('cadastros'), async (req, res, next) => {
  try { if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para remover a chave Pix.')) return; await removerChavePix(req.params.id); res.json({ ok: true }); } catch (e) { next(e); }
});

app.get(BANCO_INTER_CONFIG.rotas.cadastrosBancos, exigirQualquerFlag(['cadastros', 'extrato', 'recebimento']), async (_req, res, next) => {
  try { res.json({ ok: true, bancos: await listarBancosCadastrados() }); } catch (e) { next(e); }
});
app.post('/api/cadastros/bancos/logo', exigirFlag('cadastros'), uploadLogoBancoMiddleware, async (req, res, next) => {
  try {
    const senhaConfirmacao = String(req.body?.senhaConfirmacao || req.headers['x-confirm-password'] || '');
    if (!senhaConfirmacao) { if (req.file?.filename) removerArquivoLogo(`/uploads/bancos/${req.file.filename}`); return res.status(400).json({ ok: false, error: 'Confirme sua senha para enviar a logo.' }); }
    await confirmarSenhaUsuario(req.usuarioAutenticado.id, senhaConfirmacao);
    if (!req.file) return res.status(400).json({ ok: false, error: 'Selecione um arquivo de imagem vÃ¡lido.' });
    const abs = path.join(caminhoUploadsBancos, req.file.filename);
    if (!validarAssinaturaImagem(abs, req.file.mimetype)) { removerArquivoLogo(`/uploads/bancos/${req.file.filename}`); return res.status(400).json({ ok: false, error: 'Arquivo invÃ¡lido ou nÃ£o Ã© uma imagem suportada.' }); }
    res.status(201).json({ ok: true, logoUrl: `/uploads/bancos/${req.file.filename}` });
  } catch (e) { if (req.file?.filename) removerArquivoLogo(`/uploads/bancos/${req.file.filename}`); next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.cadastrosBancos, exigirFlag('cadastros'), async (req, res, next) => {
  try { if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para cadastrar o banco.')) return; const payload = { ...(req.body || {}) }; payload.logoUrl = validarLogoUrlBanco(payload.logoUrl); res.status(201).json({ ok: true, banco: await criarBancoCadastrado(payload) }); } catch (e) { next(e); }
});
app.put(BANCO_INTER_CONFIG.rotas.cadastrosBancosItem, exigirFlag('cadastros'), async (req, res, next) => {
  try { if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para editar o banco.')) return; const payload = { ...(req.body || {}) }; if (payload.logoUrl !== undefined) payload.logoUrl = validarLogoUrlBanco(payload.logoUrl); res.json({ ok: true, banco: await atualizarBancoCadastrado(req.params.id, payload) }); } catch (e) { next(e); }
});
app.delete(BANCO_INTER_CONFIG.rotas.cadastrosBancosItem, exigirFlag('cadastros'), async (req, res, next) => {
  try { if (!await exigirConfirmacaoSenha(req, res, 'Confirme sua senha para remover o banco.')) return; const atual = await obterBancoCadastradoPorId(req.params.id).catch(() => null); await removerBancoCadastrado(req.params.id); if (atual?.logo_url) removerArquivoLogo(atual.logo_url); res.json({ ok: true }); } catch (e) { next(e); }
});

// Recebimento Pix
app.post(BANCO_INTER_CONFIG.rotas.pixRecebedor, exigirFlag('recebimento'), async (req, res, next) => {
  try {
    const bancoId = String(req.body?.bancoId || '').trim();
    res.json({ ok: true, ...(await obterOuCriarRecebedorPixBancoInter(bancoId ? { bancoId } : {})) });
  } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.pixCobrancas, exigirFlag('recebimento'), async (req, res, next) => {
  try {
    const { valor, descricao, bancoId, chavePixId, senhaConfirmacao } = req.body || {};
    if (!String(senhaConfirmacao || '')) return res.status(400).json({ ok: false, error: 'Confirme sua senha para gerar cobranÃ§a/recebimento.' });
    await confirmarSenhaUsuario(req.usuarioAutenticado.id, senhaConfirmacao);
    if (!String(bancoId || '').trim()) return res.status(400).json({ ok: false, error: 'Selecione um banco cadastrado para gerar o QR Code.' });
    if (!String(chavePixId || '').trim()) return res.status(400).json({ ok: false, error: 'Selecione uma chave Pix cadastrada para gerar o QR Code.' });
    const resultado = await gerarCobrancaRecebimentoPixComAtualizacaoInteligente({ valor, descricao, bancoId, chavePixId });
    res.status(201).json({ ok: true, cobranca: resultado.cobranca, sincronizacao: resultado.sincronizacao });
  } catch (e) { next(e); }
});
app.get(BANCO_INTER_CONFIG.rotas.pixCobrancas, exigirFlag('recebimento'), async (req, res, next) => {
  try {
    const sincronizar = String(req.query?.sincronizar ?? '0').trim() === '1';
    let avisoSincronizacao = null;
    if (sincronizar) {
      try {
        await sincronizarStatusCobrancasPendentesPixBancoInter();
      } catch (e) {
        console.warn('[api] sincronizacao cobrancas falhou (best-effort):', e?.message || e);
        avisoSincronizacao = 'Nao foi possivel sincronizar status pendentes agora; exibindo historico local.';
      }
    }
    const cobrancas = await listarCobrancasRecebimentoPixBancoInter(req.query?.limite ?? req.query?.limit ?? 20);
    res.json({ ok: true, cobrancas, ...(avisoSincronizacao ? { avisoSincronizacao } : {}) });
  } catch (e) { next(e); }
});
app.post(BANCO_INTER_CONFIG.rotas.pixCobrancaAtualizar, exigirFlag('recebimento'), async (req, res, next) => {
  try { res.json({ ok: true, cobranca: await atualizarStatusCobrancaRecebimentoPixBancoInter(req.params.id) }); } catch (e) { next(e); }
});

app.get('/api/pix/cobrancas/:id', exigirFlag('recebimento'), async (req, res, next) => {
  try {
    const consultar = String(req.query?.consultar ?? '0').trim() === '1';
    const id = String(req.params.id || '').trim();
    const cobranca = consultar
      ? await atualizarStatusCobrancaRecebimentoPixBancoInter(id)
      : await obterCobrancaRecebimentoPixPorId(id);
    res.json({ ok: true, cobranca });
  } catch (e) { next(e); }
});

// Importacao de banco SQLite -> destino atual (Turso/SQLite). SOMENTE PROPRIETARIO.
app.post('/api/admin/importar-banco-sqlite', exigirProprietario, uploadImportacaoDbMiddleware, async (req, res, next) => {
  try {
    const senhaConfirmacao = String(req.body?.senhaConfirmacao || req.headers['x-confirm-password'] || '');
    if (!senhaConfirmacao) return res.status(400).json({ ok: false, error: 'Confirme sua senha para importar o banco.' });
    await confirmarSenhaUsuario(req.usuarioAutenticado.id, senhaConfirmacao);
    if (!req.file?.buffer) return res.status(400).json({ ok: false, error: 'Selecione um arquivo .sqlite para importar.' });

    const resumo = await importarSqliteDeBuffer(req.file.buffer, req.file.originalname || 'import.sqlite');
            try { await (await import('./auditoria.js')).registrarAuditoria({ usuarioId: req.usuarioAutenticado.id, username: req.usuarioAutenticado.username, acao: 'IMPORTACAO_BANCO_SQLITE', detalhe: `provider=${resumo.providerDestino};importadas=${resumo.totalImportadas};ignoradas=${resumo.totalIgnoradas}` }); } catch {}
    res.json({ ok: true, resumo });
  } catch (e) { next(e); }
});

// Erro central
app.use((erro, _req, res, _next) => {
  const statusBruto = erro?.status ?? erro?.code ?? erro?.response?.statusCode ?? erro?.statusCode;
  let status = Number.isInteger(Number(statusBruto)) ? Number(statusBruto) : 500;
  const mensagemOriginal = String(erro?.message || erro?.response?.body?.message || erro?.body?.message || '').trim();
  const codigoDescricao = erro?.codeDescription || erro?.response?.body?.codeDescription || erro?.response?.body?.code || null;
  const ehErroRede = ['ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(String(erro?.code || '').toUpperCase()) || /fetch failed|network|timeout/i.test(mensagemOriginal);
  if (status === 500 && ehErroRede) status = 503;
  const detalhesPublicos = Array.isArray(erro?.detalhesPublicos) ? erro.detalhesPublicos : null;
  let mensagemSegura;
  if (status >= 400 && status < 500) mensagemSegura = [mensagemOriginal || 'RequisiÃ§Ã£o invÃ¡lida', codigoDescricao].filter(Boolean).join(' | ');
  else if (status === 503) mensagemSegura = 'ServiÃ§o externo indisponÃ­vel no momento (Pluggy/Banco Inter). Tente novamente em instantes.';
  else mensagemSegura = 'Erro interno ao processar a solicitaÃ§Ã£o.';
  console.error('[api-banco-deploy]', { status, mensagem: mensagemOriginal || String(erro), codigoDescricao: codigoDescricao || null });
  const corpo = { error: mensagemSegura };
  if (detalhesPublicos && detalhesPublicos.length > 0) corpo.detalhes = detalhesPublicos;
  res.status(status).json(corpo);
});

await initDb();

export default app;

const ehExecucaoDireta = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
const rodandoNaVercel = process.env.VERCEL === '1';
if (ehExecucaoDireta && !rodandoNaVercel) {
  const servidorHttp = app.listen(BANCO_INTER_CONFIG.servidor.porta, BANCO_INTER_CONFIG.servidor.host, () => {
    console.log(`API Banco Inter (recebimento Pix) rodando em ${obterUrlLocal()}`);
  });
  let encerrandoServidor = false;
  async function encerrarServidor(sinal) {
    if (encerrandoServidor) return; encerrandoServidor = true;
    console.log(`\nEncerrando servidor (${sinal})...`);
    const forcarSaida = setTimeout(() => process.exit(1), 5000); forcarSaida.unref?.();
    try { await new Promise((resolve, reject) => servidorHttp.close((e) => (e ? reject(e) : resolve()))); } catch (e) { if (e?.code !== 'ERR_SERVER_NOT_RUNNING') console.error(e?.message || e); }
    try { await closeDb(); } catch (e) { console.error(e?.message || e); }
    clearTimeout(forcarSaida); process.exit(0);
  }
  process.on('SIGINT', () => { void encerrarServidor('SIGINT'); });
  process.on('SIGTERM', () => { void encerrarServidor('SIGTERM'); });
}









