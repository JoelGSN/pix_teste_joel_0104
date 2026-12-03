/*
  ARQUIVO: src/bancoInterWebhook.js
  - Valida assinatura Pluggy (X-Pluggy-Signature, HMAC-SHA256, segredo completo incl. whsec_).
  - Mantém fallback legado Svix/HMAC direto apenas quando formato não é Pluggy.
  - Deduplica por eventId, associa paymentRequestId e processa idempotentemente.
*/

import crypto from 'node:crypto';
import { all, get, run } from './db.js';
import { atualizarStatusCobrancaRecebimentoPixBancoInter, sincronizarStatusCobrancasPendentesPixBancoInter } from './bancoInterPix.js';

function obterChaveSecreta(secret, { permitirWhsecBase64 = true } = {}) {
  const texto = typeof secret === 'string' ? secret.trim() : '';
  if (!texto) return null;
  if (permitirWhsecBase64 && texto.startsWith('whsec_')) {
    const base64 = texto.slice('whsec_'.length).trim();
    if (!base64) return null;
    const chave = Buffer.from(base64, 'base64');
    return chave.length > 0 ? chave : null;
  }
  return Buffer.from(texto, 'utf8');
}

function normalizarHeaders(headers = {}) {
  const out = {};
  for (const [k, v] of Object.entries(headers || {})) out[String(k).toLowerCase()] = v;
  return out;
}

function obterClientIdWebhook(headersNormalizados = {}, payload = {}) {
  return String(
    headersNormalizados['x-pluggy-client-id']
    || headersNormalizados['x-client-id']
    || payload?.clientId
    || payload?.client_id
    || ''
  ).trim();
}

// Compara duas assinaturas em base64 usando tempo constante.
function assinaturasBase64Iguais(recebida, esperada) {
  const a = Buffer.from(String(recebida || ''), 'base64');
  const b = Buffer.from(String(esperada || ''), 'base64');

  if (a.length === 0 || b.length === 0 || a.length !== b.length) {
    // Comparação dummy para reduzir diferença de tempo quando tamanhos divergem.
    const dummy = b.length > 0 ? b : Buffer.from([0]);
    crypto.timingSafeEqual(dummy, dummy);
    return false;
  }

  return crypto.timingSafeEqual(a, b);
}

// Compara strings/buffers em tempo constante (UTF-8).
function textosIguais(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');

  if (bufA.length !== bufB.length) {
    const dummy = bufB.length > 0 ? bufB : Buffer.from([0]);
    crypto.timingSafeEqual(dummy, dummy);
    return false;
  }

  return crypto.timingSafeEqual(bufA, bufB);
}

// Remove prefixo "sha256=" caso o provedor envie nesse formato.
function normalizarAssinaturaDireta(valorHeader) {
  const texto = String(valorHeader || '').trim();
  if (!texto) return '';
  return texto.replace(/^sha256=/i, '').trim();
}

// Validação fallback: HMAC SHA-256 direto do rawBody.
// Aceita assinatura em hex ou base64 (com/sem prefixo sha256=).
function validarHmacDireto({ rawBody, assinaturaRecebida, chaveSecreta }) {
  const candidata = normalizarAssinaturaDireta(assinaturaRecebida);
  if (!candidata) return false;

  const hmacHex = crypto.createHmac('sha256', chaveSecreta).update(rawBody, 'utf8').digest('hex');
  const hmacBase64 = crypto.createHmac('sha256', chaveSecreta).update(rawBody, 'utf8').digest('base64');

  const hexIgual = textosIguais(candidata.toLowerCase(), hmacHex.toLowerCase());
  const base64Igual = assinaturasBase64Iguais(candidata, hmacBase64);
  return hexIgual || base64Igual;
}

function validarPluggyXSignature({ rawBody, headers, secret, toleranciaTimestampSegundos }) {
  const assinaturaHeader = String(headers['x-pluggy-signature'] || '').trim();
  if (!assinaturaHeader) return null; // não é Pluggy por esse formato
  if (typeof rawBody !== 'string') return { ok: false, status: 400, erro: 'Payload do webhook inválido (rawBody ausente).' };

  // Formato esperado: t=<timestamp>,v1=<signature>
  const partes = Object.fromEntries(
    assinaturaHeader.split(',').map((parte) => {
      const idx = parte.indexOf('=');
      if (idx < 0) return [parte.trim().toLowerCase(), ''];
      return [parte.slice(0, idx).trim().toLowerCase(), parte.slice(idx + 1).trim()];
    })
  );
  const t = String(partes.t || '').trim();
  const v1 = String(partes.v1 || '').trim();
  if (!/^\d+$/.test(t) || !v1) {
    return { ok: false, status: 400, erro: 'Header X-Pluggy-Signature malformado.' };
  }

  const agora = Math.floor(Date.now() / 1000);
  const tolerancia = Number.isFinite(toleranciaTimestampSegundos) && toleranciaTimestampSegundos >= 0 ? toleranciaTimestampSegundos : 300;
  if (Math.abs(agora - Number(t)) > tolerancia) {
    return { ok: false, status: 401, erro: 'Assinatura de webhook inválida ou expirada.' };
  }

  const segredo = typeof secret === 'string' ? secret.trim() : '';
  if (!segredo) return { ok: false, status: 401, erro: 'Assinatura de webhook inválida.' };

  // HMAC-SHA256 de "<timestamp>.<rawBody>" com o secret. Comparação em tempo constante.
  const payloadAssinado = `${t}.${rawBody}`;
  const esperadoHex = crypto.createHmac('sha256', segredo).update(payloadAssinado, 'utf8').digest('hex');
  const recebido = Buffer.from(v1, 'hex');
  const esperado = Buffer.from(esperadoHex, 'hex');
  const mesmoTamanho = recebido.length > 0 && recebido.length === esperado.length;
  const valido = mesmoTamanho && crypto.timingSafeEqual(recebido, esperado);
  if (!valido) return { ok: false, status: 401, erro: 'Assinatura de webhook inválida.' };

  return { ok: true, formato: 'PLUGGY_X_SIGNATURE', provedor: 'PLUGGY', eventId: String(headers['x-pluggy-event-id'] || '').trim() || null };
}

function validarSvix({ rawBody, headers, chaveSecreta, toleranciaTimestampSegundos }) {
  const svixId = String(headers['svix-id'] || '').trim();
  const svixTimestamp = String(headers['svix-timestamp'] || '').trim();
  const svixSignature = String(headers['svix-signature'] || '').trim();
  if (!svixId || !svixTimestamp || !svixSignature) return { ok: false, status: 401, erro: 'Assinatura de webhook ausente ou inválida.' };
  if (typeof rawBody !== 'string') return { ok: false, status: 400, erro: 'Payload do webhook inválido.' };
  if (!/^-?\d+$/.test(svixTimestamp)) return { ok: false, status: 400, erro: 'Header svix-timestamp inválido.' };

  const timestampSegundos = Number(svixTimestamp);
  const agoraSegundos = Math.floor(Date.now() / 1000);
  const tolerancia = Number.isFinite(toleranciaTimestampSegundos) && toleranciaTimestampSegundos >= 0 ? toleranciaTimestampSegundos : 300;
  if (Math.abs(agoraSegundos - timestampSegundos) > tolerancia) return { ok: false, status: 401, erro: 'Assinatura de webhook inválida ou expirada.' };

  const conteudoAssinado = `${svixId}.${svixTimestamp}.${rawBody}`;
  const esperadoBase64 = crypto.createHmac('sha256', chaveSecreta).update(conteudoAssinado, 'utf8').digest('base64');
  const partes = svixSignature.split(/\s+/).filter(Boolean);
  let encontrouV1 = false;
  let valida = false;
  for (const parte of partes) {
    const [versao, assinatura] = parte.split(',', 2);
    if (versao !== 'v1' || !assinatura) continue;
    encontrouV1 = true;
    if (assinaturasBase64Iguais(assinatura.trim(), esperadoBase64)) valida = true;
  }
  if (!encontrouV1) return { ok: false, status: 400, erro: 'Header svix-signature malformado.' };
  if (!valida) return { ok: false, status: 401, erro: 'Assinatura de webhook inválida.' };
  return { ok: true, formato: 'SVIX', provedor: 'BANCO_INTER', eventId: svixId };
}

/*
  FUNÇÃO: validarAssinaturaWebhookBancoInter
  - Valida a assinatura do webhook recebido.
  - Retorna { ok: true, formato } quando válida.
  - Retorna { ok: false, status, erro } quando inválida/malformada.
*/
export function validarAssinaturaWebhookBancoInter({
  rawBody,
  headers = {},
  secret,
  secretPluggy,
  secretLegado,
  headerAssinaturaDireta = 'x-signature',
  toleranciaTimestampSegundos = 300,
}) {
  const headersNormalizados = normalizarHeaders(headers);
  const segredoPluggy = String(secretPluggy || secret || '').trim();
  const segredoLegado = String(secretLegado || secret || '').trim();

  const resultadoPluggy = validarPluggyXSignature({
    rawBody,
    headers: headersNormalizados,
    secret: segredoPluggy,
    toleranciaTimestampSegundos,
  });
  if (resultadoPluggy) return resultadoPluggy;

  // Não misturar Pluggy com Svix/HMAC direto indiscriminadamente: fallback só para não-Pluggy.
  const temSvix = Boolean(headersNormalizados['svix-id'] || headersNormalizados['svix-timestamp'] || headersNormalizados['svix-signature']);
  const chaveLegada = obterChaveSecreta(segredoLegado, { permitirWhsecBase64: true });
  if (temSvix) {
    if (!chaveLegada) return { ok: false, status: 401, erro: 'Assinatura de webhook inválida.' };
    return validarSvix({ rawBody, headers: headersNormalizados, chaveSecreta: chaveLegada, toleranciaTimestampSegundos });
  }

  const nomeHeader = String(headerAssinaturaDireta || 'x-signature').toLowerCase().trim();
  const assinaturaDireta = headersNormalizados[nomeHeader];
  if (!assinaturaDireta) return { ok: false, status: 401, erro: 'Assinatura de webhook ausente ou inválida.' };
  if (typeof rawBody !== 'string') return { ok: false, status: 400, erro: 'Payload do webhook inválido.' };
  if (!chaveLegada) return { ok: false, status: 401, erro: 'Assinatura de webhook inválida.' };

  const valida = validarHmacDireto({ rawBody, assinaturaRecebida: assinaturaDireta, chaveSecreta: chaveLegada });
  if (!valida) return { ok: false, status: 401, erro: 'Assinatura de webhook inválida.' };
  return { ok: true, formato: 'HMAC_DIRETO', provedor: 'BANCO_INTER' };
}

/*
  FUNÇÃO: extrairNomeEventoWebhookBancoInter
  - Tenta descobrir o nome/tipo do evento no payload.
  - Retorna "desconhecido" quando não encontrar.
*/
// Eventos Pluggy esperados para item/transações (ou 'all' no cadastro do webhook).
const EVENTOS_WEBHOOK_SUPORTADOS = new Set([
  'item/created',
  'item/updated',
  'item/waiting_user_input',
  'item/login_succeeded',
  'connector/status_updated',
  'transactions/created',
  'transactions/updated',
  'transactions/deleted',
  'all',
]);

export function extrairNomeEventoWebhookBancoInter(payload) {
  if (!payload || typeof payload !== 'object') return 'desconhecido';

  const candidatos = [
    payload.event,
    payload.type,
    payload.evento,
    payload.eventType,
    payload.nome,
    payload.topic,
  ];

  for (const candidato of candidatos) {
    if (typeof candidato === 'string' && candidato.trim()) {
      return candidato.trim().slice(0, 255);
    }
  }

  return 'desconhecido';
}

export function ehEventoWebhookSuportado(evento) {
  return EVENTOS_WEBHOOK_SUPORTADOS.has(String(evento || '').trim());
}

/*
  FUNÇÃO: processarEventoWebhookBancoInter
  - Registra o evento no SQLite para auditoria.
  - Não armazena segredo e não expõe dados sensíveis em logs.
*/
export function extrairEventIdWebhook({ headers = {}, payload = {}, formato, validacao }) {
  const h = normalizarHeaders(headers);
  return String(
    validacao?.eventId
    || h['x-pluggy-event-id']
    || h['svix-id']
    || payload?.eventId
    || payload?.event_id
    || ''
  ).trim() || null;
}

export function extrairPaymentRequestIdWebhook(payload = {}) {
  const candidatos = [
    payload?.paymentRequestId,
    payload?.payment_request_id,
    payload?.paymentRequest?.id,
    payload?.data?.paymentRequestId,
    payload?.data?.payment_request_id,
    payload?.data?.paymentRequest?.id,
    payload?.data?.id,
    payload?.id,
  ];
  for (const c of candidatos) { const v = String(c || '').trim(); if (v) return v; }
  try {
    const txt = JSON.stringify(payload || {});
    const m = txt.match(/"paymentRequestId"s*:s*"([^"]+)"/i) || txt.match(/"payment_request_id"s*:s*"([^"]+)"/i);
    return m ? String(m[1]).trim() : null;
  } catch { return null; }
}

export function extrairReferenciaCobrancaWebhook(payload = {}) {
  return {
    paymentRequestId: extrairPaymentRequestIdWebhook(payload),
    paymentIntentId: String(payload?.paymentIntentId || payload?.payment_intent_id || payload?.data?.paymentIntentId || '').trim() || null,
  };
}

export async function registrarEventoWebhookBancoInter({
  evento, payload, assinaturaValida, provedor = 'DESCONHECIDO', eventIdExterno = null, paymentRequestId = null,
  statusProcessamento = 'RECEBIDO', assinaturaFormato = null, detalhesProcessamento = null,
}) {
  const id = crypto.randomUUID();
  const recebidoEm = new Date().toISOString();
  const eventoSeguro = typeof evento === 'string' && evento.trim() ? evento.trim().slice(0, 255) : 'desconhecido';
  let payloadJson = '{}';
  try { payloadJson = JSON.stringify(payload ?? {}); } catch { payloadJson = JSON.stringify({ erro: 'payload_nao_serializavel' }); }
  let detalhesJson = null;
  try { detalhesJson = detalhesProcessamento ? JSON.stringify(detalhesProcessamento) : null; } catch { detalhesJson = null; }

  await run(
    `INSERT INTO eventos_webhook_banco_inter (
      id, evento, assinatura_valida, payload_json, recebido_em, event_id_externo, provedor, payment_request_id,
      status_processamento, processado_em, assinatura_formato, detalhes_processamento_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, eventoSeguro, assinaturaValida ? 1 : 0, payloadJson, recebidoEm, eventIdExterno, provedor, paymentRequestId,
      statusProcessamento, statusProcessamento === 'RECEBIDO' ? null : recebidoEm, assinaturaFormato, detalhesJson]
  );

  return { id, evento: eventoSeguro, assinaturaValida: Boolean(assinaturaValida), recebidoEm, eventIdExterno, provedor, paymentRequestId, statusProcessamento };
}

export async function processarEventoWebhookBancoInter({
  evento, payload, assinaturaValida, headers = {}, formato = null, provedor = 'DESCONHECIDO', clientIdEsperado = null, eventIdExterno = null,
}) {
  const headersNormalizados = normalizarHeaders(headers);
  const clientIdRecebido = obterClientIdWebhook(headersNormalizados, payload);
  const { paymentRequestId, paymentIntentId } = extrairReferenciaCobrancaWebhook(payload);
  const eventId = eventIdExterno || extrairEventIdWebhook({ headers: headersNormalizados, payload, formato });
  const statusPayload = String(payload?.status || payload?.data?.status || '').trim() || null;

  if (assinaturaValida && provedor === 'PLUGGY' && clientIdEsperado && clientIdRecebido && clientIdRecebido !== String(clientIdEsperado).trim()) {
    const registro = await registrarEventoWebhookBancoInter({
      evento, payload, assinaturaValida: true, provedor, eventIdExterno: eventId, paymentRequestId,
      statusProcessamento: 'IGNORADO_CLIENT_ID_DIVERGENTE', assinaturaFormato: formato,
      detalhesProcessamento: { motivo: 'client_id_divergente' },
    });
    return { ok: true, ignorado: true, motivo: 'client_id_divergente', duplicado: false, registro };
  }

  if (assinaturaValida && eventId) {
    const existente = await get(
      'SELECT id, status_processamento FROM eventos_webhook_banco_inter WHERE provedor = ? AND event_id_externo = ? LIMIT 1',
      [provedor, eventId]
    );
    if (existente) {
      return { ok: true, duplicado: true, registro: existente, statusProcessamento: 'IGNORADO_DUPLICADO' };
    }
  }

  const registro = await registrarEventoWebhookBancoInter({
    evento, payload, assinaturaValida, provedor, eventIdExterno: eventId, paymentRequestId,
    statusProcessamento: assinaturaValida ? 'RECEBIDO' : 'IGNORADO_INVALIDO', assinaturaFormato: formato,
    detalhesProcessamento: assinaturaValida ? { paymentIntentId, statusPayload } : { motivo: 'assinatura_invalida' },
  });

  if (!assinaturaValida) return { ok: false, status: 401, erro: 'Assinatura de webhook inv?lida.', duplicado: false, registro };

  const eventoNormalizado = String(evento || '').trim();
  const ehEventoPagamento = ['payment_request/updated', 'payment_intent/completed', 'payment_intent/error'].includes(eventoNormalizado);
  if (ehEventoPagamento && paymentRequestId) {
    try {
      const cobranca = await atualizarStatusCobrancaRecebimentoPixBancoInter(paymentRequestId);
      await run(
        'UPDATE eventos_webhook_banco_inter SET status_processamento = ?, processado_em = ?, detalhes_processamento_json = ? WHERE id = ?',
        ['PROCESSADO', new Date().toISOString(), JSON.stringify({ paymentRequestId, paymentIntentId, evento: eventoNormalizado, acao: 'atualizada_via_pluggy', status: cobranca?.status, concluidoEm: cobranca?.concluidoEm || null }), registro.id]
      );
      return { ok: true, duplicado: false, registro: { ...registro, statusProcessamento: 'PROCESSADO' } };
    } catch (erro) {
      const semCobrancaLocal = Number(erro?.status) === 404;
      const statusProcessamento = semCobrancaLocal ? 'IGNORADO_SEM_COBRANCA' : 'ERRO';
      await run(
        'UPDATE eventos_webhook_banco_inter SET status_processamento = ?, processado_em = ?, detalhes_processamento_json = ? WHERE id = ?',
        [statusProcessamento, new Date().toISOString(), JSON.stringify({ paymentRequestId, paymentIntentId, evento: eventoNormalizado, erro: semCobrancaLocal ? 'cobranca_nao_encontrada' : 'falha_processamento_seguro' }), registro.id]
      );
      return { ok: true, duplicado: false, registro: { ...registro, statusProcessamento } };
    }
  }
  if (ehEventoPagamento && !paymentRequestId) {
    await run(
      'UPDATE eventos_webhook_banco_inter SET status_processamento = ?, processado_em = ?, detalhes_processamento_json = ? WHERE id = ?',
      ['IGNORADO_SEM_REFERENCIA', new Date().toISOString(), JSON.stringify({ evento: eventoNormalizado, motivo: 'paymentRequestId_ausente' }), registro.id]
    );
    return { ok: true, duplicado: false, registro: { ...registro, statusProcessamento: 'IGNORADO_SEM_REFERENCIA' } };
  }

  const suportado = ehEventoWebhookSuportado(eventoNormalizado);
  const eventosReconciliacao = new Set(['item/updated', 'connector/status_updated', 'transactions/created', 'transactions/updated', 'transactions/deleted']);
  if (suportado && eventosReconciliacao.has(eventoNormalizado)) {
    try {
      const sincronizacao = await sincronizarStatusCobrancasPendentesPixBancoInter();
      const statusFinal = (Array.isArray(sincronizacao?.erros) && sincronizacao.erros.length) ? 'PROCESSADO_COM_AVISO' : 'PROCESSADO';
      await run(
        'UPDATE eventos_webhook_banco_inter SET status_processamento = ?, processado_em = ?, detalhes_processamento_json = ? WHERE id = ?',
        [statusFinal, new Date().toISOString(), JSON.stringify({ tipo: 'evento_suportado_reconciliacao', evento: eventoNormalizado, paymentRequestIdAusente: !paymentRequestId, sincronizacao: { total: sincronizacao?.total ?? 0, consultadas: sincronizacao?.consultadas ?? 0, atualizadas: sincronizacao?.atualizadas ?? 0, erros: Array.isArray(sincronizacao?.erros) ? sincronizacao.erros.length : 0 } }), registro.id]
      );
      return { ok: true, duplicado: false, registro: { ...registro, statusProcessamento: statusFinal } };
    } catch {
      await run(
        'UPDATE eventos_webhook_banco_inter SET status_processamento = ?, processado_em = ?, detalhes_processamento_json = ? WHERE id = ?',
        ['ERRO', new Date().toISOString(), JSON.stringify({ tipo: 'evento_suportado_reconciliacao', evento: eventoNormalizado, erro: 'falha_reconciliacao_segura' }), registro.id]
      );
      return { ok: true, duplicado: false, registro: { ...registro, statusProcessamento: 'ERRO' } };
    }
  }

  const statusFinal = suportado ? 'PROCESSADO' : 'RECEBIDO';
  await run(
    'UPDATE eventos_webhook_banco_inter SET status_processamento = ?, processado_em = ?, detalhes_processamento_json = ? WHERE id = ?',
    [statusFinal, new Date().toISOString(), JSON.stringify({ tipo: suportado ? 'evento_suportado' : 'evento_nao_mapeado', evento: eventoNormalizado }), registro.id]
  );
  return { ok: true, duplicado: false, registro: { ...registro, statusProcessamento: statusFinal } };
}

export async function listarEventosWebhookBancoInter(limite = 20) {
  const limiteNumero = Number(limite);
  const limiteSeguro = Number.isInteger(limiteNumero)
    ? Math.min(Math.max(limiteNumero, 1), 100)
    : 20;

  return all(
    `
      SELECT id, evento, assinatura_valida, payload_json, recebido_em
      FROM eventos_webhook_banco_inter
      ORDER BY recebido_em DESC
      LIMIT ?
    `,
    [limiteSeguro]
  );
}
