import { run } from './db.js';

export async function registrarAuditoria({ usuarioId = null, username = null, acao, detalhe = null, ip = null }) {
  try {
    const id = globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
    const { randomUUID } = await import('node:crypto');
    const eid = id && id.includes('-') ? id : randomUUID();
    await run(
      `INSERT INTO auditoria_seguranca (id, usuario_id, username, acao, detalhe, ip, criado_em)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [eid, usuarioId, username ? String(username).slice(0, 120) : null, String(acao).slice(0, 80), detalhe ? String(detalhe).slice(0, 500) : null, ip ? String(ip).slice(0, 80) : null, new Date().toISOString()]
    );
  } catch (e) {
    // Nao falhar fluxo principal por auditoria
    console.error('[auditoria] falha ao registrar:', e?.message || e);
  }
}
