/*
  db.js - Camada de banco com 2 modos:
  - Turso/libSQL remoto: quando TURSO_DATABASE_URL estiver definida (persistente na Vercel)
  - SQLite local: quando TURSO_DATABASE_URL estiver vazia (node:sqlite, arquivo local)

  API pública mantida: initDb, closeDb, run, get, all, dbPath, dbInfo
*/
import { DatabaseSync } from 'node:sqlite';
import { createClient } from '@libsql/client';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ehVercel = process.env.VERCEL === '1';
const tursoUrl = String(process.env.TURSO_DATABASE_URL || '').trim();
const tursoToken = String(process.env.TURSO_AUTH_TOKEN || '').trim();
const usarTurso = Boolean(tursoUrl);

const dbDir = ehVercel ? path.join('/tmp', 'api_banco_db') : path.resolve(__dirname, '../database');
const dbPath = usarTurso ? null : path.join(dbDir, 'banco.sqlite');

if (!usarTurso) {
  fs.mkdirSync(dbDir, { recursive: true });
  if (ehVercel) {
    console.warn('[db] VERCEL=1 sem TURSO_DATABASE_URL: SQLite em /tmp e efemero; login/sessao podem sumir entre instancias.');
  }
} else {
  console.log('[db] TURSO_DATABASE_URL configurada: usando Turso/libSQL persistente.');
}

const turso = usarTurso ? createClient({ url: tursoUrl, ...(tursoToken ? { authToken: tursoToken } : {}) }) : null;
const raw = usarTurso ? null : new DatabaseSync(dbPath);

function normalizarArgs(params = []) {
  return (Array.isArray(params) ? params : [params]).map((v) => (v === undefined ? null : v));
}

function normalizarRow(row) {
  if (!row || typeof row !== 'object') return row;
  const out = Array.isArray(row) ? [...row] : { ...row };
  for (const k of Object.keys(out)) {
    const v = out[k];
    if (typeof v === 'bigint') {
      const n = Number(v);
      out[k] = Number.isSafeInteger(n) ? n : v.toString();
    }
  }
  return out;
}

async function run(sql, params = []) {
  const args = normalizarArgs(params);
  if (usarTurso) {
    const r = await turso.execute({ sql, args });
    const last = r.lastInsertRowid;
    const lastID = typeof last === 'bigint' ? (Number.isSafeInteger(Number(last)) ? Number(last) : last.toString()) : last;
    return { changes: Number(r.rowsAffected ?? 0), lastID };
  }
  try {
    const stmt = raw.prepare(sql);
    const r = stmt.run(...args);
    return { changes: Number(r.changes ?? 0), lastID: r.lastInsertRowid };
  } catch (err) { return Promise.reject(err); }
}

async function get(sql, params = []) {
  const args = normalizarArgs(params);
  if (usarTurso) {
    const r = await turso.execute({ sql, args });
    const row = r.rows?.[0];
    return row ? normalizarRow(row) : undefined;
  }
  try {
    const stmt = raw.prepare(sql);
    const row = stmt.get(...args);
    return row === undefined ? undefined : normalizarRow(row);
  } catch (err) { return Promise.reject(err); }
}

async function all(sql, params = []) {
  const args = normalizarArgs(params);
  if (usarTurso) {
    const r = await turso.execute({ sql, args });
    return (r.rows || []).map(normalizarRow);
  }
  try {
    const stmt = raw.prepare(sql);
    const rows = stmt.all(...args);
    return (rows || []).map(normalizarRow);
  } catch (err) { return Promise.reject(err); }
}

export async function initDb() {
  if (!usarTurso) {
    await run('PRAGMA journal_mode = WAL');
  }
  await run('PRAGMA foreign_keys = ON');

  await run(`
    CREATE TABLE IF NOT EXISTS contas (
      id TEXT PRIMARY KEY, item_id TEXT NOT NULL, tipo TEXT, subtipo TEXT, nome TEXT, numero TEXT,
      saldo REAL, limite_disponivel REAL, limite_total REAL, atualizado_em TEXT NOT NULL
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS transacoes (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, tipo_conta TEXT, data TEXT NOT NULL, descricao TEXT,
      valor REAL NOT NULL, categoria TEXT, metodo_pagamento TEXT, dados_brutos_json TEXT,
      FOREIGN KEY (account_id) REFERENCES contas(id) ON DELETE CASCADE
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS eventos_webhook_banco_inter (
      id TEXT PRIMARY KEY, evento TEXT, assinatura_valida INTEGER NOT NULL DEFAULT 0, payload_json TEXT NOT NULL,
      recebido_em TEXT NOT NULL, event_id_externo TEXT, provedor TEXT, payment_request_id TEXT,
      status_processamento TEXT, processado_em TEXT, assinatura_formato TEXT, detalhes_processamento_json TEXT
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS cobrancas_pix (
      id TEXT PRIMARY KEY, recipient_id TEXT, valor REAL NOT NULL, descricao TEXT, status TEXT,
      link_pagamento TEXT, qr_code_pix TEXT, pix_copia_e_cola TEXT, payload_json TEXT,
      criado_em TEXT NOT NULL, atualizado_em TEXT NOT NULL, concluido_em TEXT
    )
  `);

  const colunasCobrancas = await all("PRAGMA table_info(cobrancas_pix)");
  const nomesColunas = new Set(colunasCobrancas.map((c) => c.name));
  for (const [col, tipo] of [['qr_code_pix','TEXT'],['pix_copia_e_cola','TEXT'],['concluido_em','TEXT'],['origem_meio_pagamento','TEXT'],['status_confirmacao_financeira','TEXT'],['confirmado_em','TEXT'],['confirmacao_fonte','TEXT'],['banco_id','TEXT'],['banco_nome','TEXT'],['chave_pix_id','TEXT'],['chave_pix_apelido','TEXT'],['chave_pix_tipo','TEXT'],['chave_pix_identificacao','TEXT']]) {
    if (!nomesColunas.has(col)) await run(`ALTER TABLE cobrancas_pix ADD COLUMN ${col} ${tipo}`);
  }

  await run(`
    CREATE TABLE IF NOT EXISTS chaves_pix (
      id TEXT PRIMARY KEY, apelido TEXT NOT NULL, tipo TEXT NOT NULL, chave TEXT NOT NULL UNIQUE,
      criado_em TEXT NOT NULL, atualizado_em TEXT NOT NULL
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_chaves_pix_tipo ON chaves_pix(tipo)');

  await run(`
    CREATE TABLE IF NOT EXISTS bancos_cadastrados (
      id TEXT PRIMARY KEY, nome_banco TEXT NOT NULL, item_id TEXT NOT NULL, agencia TEXT NOT NULL, conta TEXT NOT NULL,
      tipo_conta TEXT NOT NULL DEFAULT 'CHECKING_ACCOUNT', nome_titular TEXT NOT NULL, documento TEXT NOT NULL,
      documento_mascarado TEXT NOT NULL, ispb TEXT NOT NULL, cidade_recebedor TEXT NOT NULL DEFAULT 'SAO PAULO',
      payment_institution_id TEXT NOT NULL, instituicao_nome_pluggy TEXT, recipient_id TEXT, logo_url TEXT,
      criado_em TEXT NOT NULL, atualizado_em TEXT NOT NULL
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_bancos_cadastrados_ispb ON bancos_cadastrados(ispb)');

  const colunasBancos = await all("PRAGMA table_info(bancos_cadastrados)");
  const nomesColunasBancos = new Set(colunasBancos.map((c) => c.name));
  if (!nomesColunasBancos.has('logo_url')) await run('ALTER TABLE bancos_cadastrados ADD COLUMN logo_url TEXT');

  await run(`
    UPDATE cobrancas_pix SET origem_meio_pagamento = 'LEGADO_LOCAL'
    WHERE (origem_meio_pagamento IS NULL OR origem_meio_pagamento = '')
      AND payload_json LIKE '%"pixCopiaEColaGeradoLocalmente":true%'
  `);

  const colunasEventos = await all("PRAGMA table_info(eventos_webhook_banco_inter)");
  const nomesColunasEventos = new Set(colunasEventos.map((c) => c.name));
  for (const [nome, tipo] of [['event_id_externo','TEXT'],['provedor','TEXT'],['payment_request_id','TEXT'],['status_processamento','TEXT'],['processado_em','TEXT'],['assinatura_formato','TEXT'],['detalhes_processamento_json','TEXT']]) {
    if (!nomesColunasEventos.has(nome)) await run(`ALTER TABLE eventos_webhook_banco_inter ADD COLUMN ${nome} ${tipo}`);
  }

  await run('CREATE INDEX IF NOT EXISTS idx_transacoes_account_id ON transacoes(account_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_transacoes_data ON transacoes(data)');
  await run('CREATE INDEX IF NOT EXISTS idx_transacoes_tipo_conta ON transacoes(tipo_conta)');
  await run('CREATE INDEX IF NOT EXISTS idx_transacoes_categoria ON transacoes(categoria)');
  await run('CREATE INDEX IF NOT EXISTS idx_eventos_webhook_banco_inter_recebido_em ON eventos_webhook_banco_inter(recebido_em)');
  await run('CREATE INDEX IF NOT EXISTS idx_eventos_webhook_banco_inter_event_id ON eventos_webhook_banco_inter(event_id_externo)');
  await run('CREATE INDEX IF NOT EXISTS idx_eventos_webhook_banco_inter_payment_request ON eventos_webhook_banco_inter(payment_request_id)');
  await run('CREATE INDEX IF NOT EXISTS idx_cobrancas_pix_criado_em ON cobrancas_pix(criado_em)');

  await run(`
    CREATE TABLE IF NOT EXISTS usuarios_proprietario (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, nome_exibicao TEXT, perfil TEXT NOT NULL DEFAULT 'PROPRIETARIO',
      password_hash TEXT NOT NULL, password_salt TEXT NOT NULL, mfa_secret TEXT, keyfile_hash TEXT,
      keyfile_versao INTEGER NOT NULL DEFAULT 0, keyfile_atualizado_em TEXT, ativo INTEGER NOT NULL DEFAULT 1,
      versao_sessao INTEGER NOT NULL DEFAULT 1, flag_extrato INTEGER NOT NULL DEFAULT 1, flag_recebimento INTEGER NOT NULL DEFAULT 1,
      flag_cadastros INTEGER NOT NULL DEFAULT 1, flag_opcoes INTEGER NOT NULL DEFAULT 1,
      tentativas_login_invalidas INTEGER NOT NULL DEFAULT 0, bloqueado_ate TEXT, criado_em TEXT NOT NULL, atualizado_em TEXT NOT NULL
    )
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS sessoes_autenticacao (
      id TEXT PRIMARY KEY, usuario_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, criado_em TEXT NOT NULL,
      expira_em TEXT NOT NULL, revogado_em TEXT, versao_sessao_usuario INTEGER NOT NULL DEFAULT 1,
      FOREIGN KEY (usuario_id) REFERENCES usuarios_proprietario(id) ON DELETE CASCADE
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_sessoes_autenticacao_token_hash ON sessoes_autenticacao(token_hash)');
  await run('CREATE INDEX IF NOT EXISTS idx_sessoes_autenticacao_expira_em ON sessoes_autenticacao(expira_em)');
  await run('CREATE INDEX IF NOT EXISTS idx_sessoes_autenticacao_usuario ON sessoes_autenticacao(usuario_id)');

  const colunasUsuarios = await all("PRAGMA table_info(usuarios_proprietario)");
  const nomesColunasUsuarios = new Set(colunasUsuarios.map((c) => c.name));
  for (const [nome, tipo] of [['nome_exibicao','TEXT'],['perfil',"TEXT NOT NULL DEFAULT 'PROPRIETARIO'"],['mfa_secret','TEXT'],['keyfile_hash','TEXT'],['keyfile_versao','INTEGER NOT NULL DEFAULT 0'],['keyfile_atualizado_em','TEXT'],['ativo','INTEGER NOT NULL DEFAULT 1'],['versao_sessao','INTEGER NOT NULL DEFAULT 1'],['flag_extrato','INTEGER NOT NULL DEFAULT 1'],['flag_recebimento','INTEGER NOT NULL DEFAULT 1'],['flag_cadastros','INTEGER NOT NULL DEFAULT 1'],['flag_opcoes','INTEGER NOT NULL DEFAULT 1'],['tentativas_login_invalidas','INTEGER NOT NULL DEFAULT 0'],['bloqueado_ate','TEXT']]) {
    if (!nomesColunasUsuarios.has(nome)) await run(`ALTER TABLE usuarios_proprietario ADD COLUMN ${nome} ${tipo}`);
  }
  await run(`
    UPDATE usuarios_proprietario
    SET perfil = 'PROPRIETARIO', ativo = 1, flag_extrato = 1, flag_recebimento = 1, flag_cadastros = 1, flag_opcoes = 1
    WHERE id = (SELECT id FROM usuarios_proprietario ORDER BY criado_em ASC LIMIT 1)
  `);

  await run(`
    CREATE TABLE IF NOT EXISTS auditoria_seguranca (
      id TEXT PRIMARY KEY, usuario_id TEXT, username TEXT, acao TEXT NOT NULL, detalhe TEXT, ip TEXT, criado_em TEXT NOT NULL
    )
  `);
  await run('CREATE INDEX IF NOT EXISTS idx_auditoria_seguranca_criado_em ON auditoria_seguranca(criado_em)');

  const colunasSessoes = await all("PRAGMA table_info(sessoes_autenticacao)");
  const nomesColunasSessoes = new Set(colunasSessoes.map((c) => c.name));
  if (!nomesColunasSessoes.has('versao_sessao_usuario')) await run('ALTER TABLE sessoes_autenticacao ADD COLUMN versao_sessao_usuario INTEGER NOT NULL DEFAULT 1');

  const duplicadosWebhook = await get(`
    SELECT provedor, event_id_externo, COUNT(*) AS qtd
    FROM eventos_webhook_banco_inter
    WHERE event_id_externo IS NOT NULL AND event_id_externo <> ''
    GROUP BY provedor, event_id_externo
    HAVING COUNT(*) > 1
    LIMIT 1
  `);
  if (duplicadosWebhook) throw new Error('Migracao interrompida: duplicidade de event_id_externo em eventos_webhook_banco_inter.');
  await run(`
    CREATE UNIQUE INDEX IF NOT EXISTS ux_eventos_webhook_provedor_event_id
    ON eventos_webhook_banco_inter(provedor, event_id_externo)
    WHERE event_id_externo IS NOT NULL AND event_id_externo <> ''
  `);
}

export async function closeDb() {
  try {
    if (usarTurso) { turso.close(); return; }
    raw.close();
  } catch (e) { return Promise.reject(e); }
}

export const dbInfo = {
  provider: usarTurso ? 'turso' : 'sqlite_local',
  persistente: usarTurso,
  caminho: usarTurso ? 'TURSO_DATABASE_URL' : dbPath,
};

export { run, get, all, dbPath };

