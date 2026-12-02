/*
  src/importacaoBancoSqlite.js
  Importa dados de um arquivo SQLite para o banco atual (Turso ou SQLite local).
  Uso restrito ao PROPRIETARIO (rota verifica). Sem segredos no codigo.
*/
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { all, run, get, dbInfo } from './db.js';

const TABELAS_ORDEM = [
  'usuarios_proprietario',
  'sessoes_autenticacao',
  'contas',
  'transacoes',
  'chaves_pix',
  'bancos_cadastrados',
  'cobrancas_pix',
  'eventos_webhook_banco_inter',
  'auditoria_seguranca',
];

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

async function obterColunasDestino(tabela) {
  const cols = await all(`PRAGMA table_info(${quoteIdent(tabela)})`);
  return cols.map((c) => c.name);
}

async function tabelaExisteDestino(tabela) {
  const row = await get("SELECT name FROM sqlite_master WHERE type='table' AND name = ?", [tabela]);
  return Boolean(row?.name);
}

export async function importarSqliteParaBancoAtual(caminhoArquivoSqlite) {
  if (!caminhoArquivoSqlite || !fs.existsSync(caminhoArquivoSqlite)) {
    const err = new Error('Arquivo SQLite nao encontrado para importacao.'); err.status = 400; throw err;
  }
  const fd = fs.openSync(caminhoArquivoSqlite, 'r');
  try {
    const header = Buffer.alloc(16);
    fs.readSync(fd, header, 0, 16, 0);
    if (header.toString('utf8', 0, 15) !== 'SQLite format 3') {
      const err = new Error('Arquivo invalido: nao e um SQLite valido.'); err.status = 400; throw err;
    }
  } finally { fs.closeSync(fd); }

  const src = new DatabaseSync(caminhoArquivoSqlite, { readOnly: true });
  const resumo = { providerDestino: dbInfo.provider, tabelas: [], totalImportadas: 0, totalIgnoradas: 0 };
  try {
    const tabelasSrc = src.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
    const ordem = [...TABELAS_ORDEM.filter((t) => tabelasSrc.includes(t)), ...tabelasSrc.filter((t) => !TABELAS_ORDEM.includes(t))];

    for (const tabela of ordem) {
      if (!(await tabelaExisteDestino(tabela))) {
        resumo.tabelas.push({ tabela, status: 'ignorada', motivo: 'tabela nao existe no destino' });
        continue;
      }
      const colsDestino = await obterColunasDestino(tabela);
      const colsSrc = src.prepare(`PRAGMA table_info(${quoteIdent(tabela)})`).all().map((c) => c.name);
      const colunas = colsSrc.filter((c) => colsDestino.includes(c));
      if (colunas.length === 0) {
        resumo.tabelas.push({ tabela, status: 'ignorada', motivo: 'sem colunas compativeis' });
        continue;
      }

      const rows = src.prepare(`SELECT ${colunas.map(quoteIdent).join(', ')} FROM ${quoteIdent(tabela)}`).all();
      let importadas = 0;
      let ignoradas = 0;
      const placeholders = colunas.map(() => '?').join(', ');
      const sql = `INSERT OR IGNORE INTO ${quoteIdent(tabela)} (${colunas.map(quoteIdent).join(', ')}) VALUES (${placeholders})`;
      for (const row of rows) {
        const vals = colunas.map((c) => row[c] === undefined ? null : row[c]);
        try {
          const r = await run(sql, vals);
          if (Number(r?.changes || 0) > 0) importadas += 1;
          else ignoradas += 1;
        } catch (_e) {
          ignoradas += 1;
        }
      }
      resumo.totalImportadas += importadas;
      resumo.totalIgnoradas += ignoradas;
      resumo.tabelas.push({ tabela, colunas: colunas.length, linhasOrigem: rows.length, importadas, ignoradas, status: 'ok' });
    }
  } finally {
    try { src.close(); } catch {}
  }
  return resumo;
}

export async function importarSqliteDeBuffer(buffer, nomeOriginal = 'import.sqlite') {
  const safe = String(nomeOriginal || 'import.sqlite').replace(/[^a-zA-Z0-9._-]/g, '_');
  const tmp = path.join(os.tmpdir(), `api-banco-import-${Date.now()}-${Math.random().toString(16).slice(2)}-${safe}`);
  fs.writeFileSync(tmp, buffer);
  try {
    return await importarSqliteParaBancoAtual(tmp);
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}
