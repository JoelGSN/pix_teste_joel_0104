/*
  ARQUIVO: src/cadastrosPixBancos.js
  Cadastro de Chaves Pix e Bancos/Contas (SQLite) + resolução Pluggy antes de salvar banco.
  Segurança: nunca logar/retornar documento completo, senha, token ou segredo.
*/
import crypto from 'node:crypto';
import { all, get, run } from './db.js';
import { autenticarPluggyPagamentos } from './bancoInterPix.js';

const PLUGGY_API_BASE = 'https://api.pluggy.ai';
const ENDPOINT_INSTITUICOES = '/payments/recipients/institutions';
const TIPOS_CHAVE = new Set(['EMAIL', 'TELEFONE', 'CPF', 'ALEATORIA']);

function criarErro(mensagem, status = 400, detalhesPublicos) {
  const e = new Error(mensagem);
  e.status = status;
  if (detalhesPublicos) e.detalhesPublicos = detalhesPublicos;
  return e;
}

function texto(v) { return String(v ?? '').trim(); }
function soDigitos(v) { return String(v ?? '').replace(/\D/g, ''); }

function mascararDocumento(doc) {
  const d = soDigitos(doc);
  if (d.length === 11) return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`;
  if (d.length === 14) return `**.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-**`;
  return '***';
}

function mascararChavePix(tipo, chave) {
  const t = texto(tipo).toUpperCase();
  const c = texto(chave);
  if (t === 'CPF') {
    const d = soDigitos(c);
    if (d.length === 11) return `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**`;
  }
  if (t === 'EMAIL') {
    const [u, dom] = c.split('@');
    if (!dom) return '***';
    const inicio = (u || '').slice(0, 2);
    return `${inicio}***@${dom}`;
  }
  if (t === 'TELEFONE') {
    const d = c.replace(/\D/g, '');
    if (d.length >= 4) return `+********${d.slice(-4)}`;
  }
  return c;
}

function validarCpf(digits) {
  const cpf = soDigitos(digits);
  if (!/^\d{11}$/.test(cpf)) return false;
  if (/^(\d)\1{10}$/.test(cpf)) return false;
  const calc = (base) => {
    let soma = 0;
    for (let i = 0; i < base.length; i += 1) soma += Number(base[i]) * (base.length + 1 - i);
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  return calc(cpf.slice(0, 9)) === Number(cpf[9]) && calc(cpf.slice(0, 10)) === Number(cpf[10]);
}

function validarCnpj(digits) {
  const cnpj = soDigitos(digits);
  if (!/^\d{14}$/.test(cnpj)) return false;
  if (/^(\d)\1{13}$/.test(cnpj)) return false;
  const calc = (base, pesos) => {
    const soma = base.split('').reduce((acc, n, i) => acc + Number(n) * pesos[i], 0);
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  return calc(cnpj.slice(0, 12), [5,4,3,2,9,8,7,6,5,4,3,2]) === Number(cnpj[12])
    && calc(cnpj.slice(0, 13), [6,5,4,3,2,9,8,7,6,5,4,3,2]) === Number(cnpj[13]);
}

function validarDocumento(doc) {
  const d = soDigitos(doc);
  if (d.length === 11) return validarCpf(d) ? { ok: true, normalizado: d } : { ok: false, erro: 'CPF inválido. Informe 11 dígitos numéricos válidos.' };
  if (d.length === 14) return validarCnpj(d) ? { ok: true, normalizado: d } : { ok: false, erro: 'CNPJ inválido. Informe 14 dígitos numéricos válidos.' };
  return { ok: false, erro: 'Documento inválido. Informe CPF (11 dígitos) ou CNPJ (14 dígitos), somente números.' };
}

export function validarChavePixPorTipo(tipoRaw, chaveRaw) {
  const tipo = texto(tipoRaw).toUpperCase();
  const chave = texto(chaveRaw);
  if (!TIPOS_CHAVE.has(tipo)) throw criarErro('Tipo de chave Pix inválido. Use: E-mail, Telefone, CPF ou Aleatória.', 400);
  if (!chave) throw criarErro('Informe a chave Pix.', 400);

  if (tipo === 'EMAIL') {
    if (/\s/.test(chave) || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/i.test(chave) || chave.length > 77) {
      throw criarErro('E-mail Pix inválido. Use o formato nome@dominio.com (sem espaços).', 400);
    }
    return { tipo, chave: chave.toLowerCase() };
  }
  if (tipo === 'TELEFONE') {
    if (/\s/.test(chave) || !/^\+55[1-9]\d{9,10}$/.test(chave)) {
      throw criarErro('Telefone Pix inválido. Use E.164: +55 + DDD + número (ex.: +5521968775665), sem espaços ou traços.', 400);
    }
    return { tipo, chave };
  }
  if (tipo === 'CPF') {
    const cpf = soDigitos(chave);
    if (!validarCpf(cpf)) {
      throw criarErro('CPF Pix inválido. Informe 11 dígitos numéricos válidos (ex.: 11663056781), sem pontos ou traços.', 400);
    }
    return { tipo, chave: cpf };
  }
  const uuid = chave.toLowerCase();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uuid)) {
    throw criarErro('Chave aleatória inválida. Use UUID no formato xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx.', 400);
  }
  return { tipo, chave: uuid };
}

function sanitizarChavePix(linha) {
  if (!linha) return null;
  const tipo = texto(linha.tipo).toUpperCase();
  const chave = texto(linha.chave);
  return {
    id: linha.id,
    apelido: linha.apelido,
    tipo,
    chaveMascarada: mascararChavePix(tipo, chave),
    criadoEm: linha.criado_em,
    atualizadoEm: linha.atualizado_em,
  };
}

export async function listarChavesPix() {
  const linhas = await all('SELECT * FROM chaves_pix ORDER BY datetime(atualizado_em) DESC, apelido ASC');
  return linhas.map((l) => sanitizarChavePix(l));
}

export async function obterChavePixPorId(id) {
  const linha = await get('SELECT * FROM chaves_pix WHERE id = ?', [texto(id)]);
  if (!linha) throw criarErro('Chave Pix não encontrada.', 404);
  return linha;
}

export async function obterChavePixBrutaPorId(id) {
  const linha = await obterChavePixPorId(id);
  return { id: linha.id, apelido: linha.apelido, tipo: texto(linha.tipo).toUpperCase(), chave: linha.chave };
}

export async function criarChavePix({ apelido, tipo, chave }) {
  const apelidoLimpo = texto(apelido);
  if (!apelidoLimpo || apelidoLimpo.length > 60) throw criarErro('Informe um apelido para a chave Pix (até 60 caracteres).', 400);
  const validada = validarChavePixPorTipo(tipo, chave);
  const existente = await get('SELECT id FROM chaves_pix WHERE chave = ?', [validada.chave]);
  if (existente) throw criarErro('Esta chave Pix já está cadastrada.', 409);
  const agora = new Date().toISOString();
  const id = crypto.randomUUID();
  await run(
    'INSERT INTO chaves_pix (id, apelido, tipo, chave, criado_em, atualizado_em) VALUES (?, ?, ?, ?, ?, ?)',
    [id, apelidoLimpo, validada.tipo, validada.chave, agora, agora]
  );
  return sanitizarChavePix(await get('SELECT * FROM chaves_pix WHERE id = ?', [id]));
}

export async function atualizarChavePix(id, { apelido, tipo, chave }) {
  const atual = await obterChavePixPorId(id);
  const apelidoLimpo = texto(apelido);
  if (!apelidoLimpo || apelidoLimpo.length > 60) throw criarErro('Informe um apelido para a chave Pix (até 60 caracteres).', 400);
  const tipoFinal = texto(tipo).toUpperCase() || texto(atual.tipo).toUpperCase();
  let chaveFinal;
  if (tipoFinal === 'CPF' && !texto(chave)) chaveFinal = atual.chave;
  else chaveFinal = validarChavePixPorTipo(tipoFinal, chave).chave;
  const validada = validarChavePixPorTipo(tipoFinal, chaveFinal);
  const duplicada = await get('SELECT id FROM chaves_pix WHERE chave = ? AND id <> ?', [validada.chave, atual.id]);
  if (duplicada) throw criarErro('Esta chave Pix já está cadastrada em outro registro.', 409);
  const agora = new Date().toISOString();
  await run(
    'UPDATE chaves_pix SET apelido = ?, tipo = ?, chave = ?, atualizado_em = ? WHERE id = ?',
    [apelidoLimpo, validada.tipo, validada.chave, agora, atual.id]
  );
  return sanitizarChavePix(await get('SELECT * FROM chaves_pix WHERE id = ?', [atual.id]));
}

export async function removerChavePix(id) {
  const atual = await obterChavePixPorId(id);
  await run('DELETE FROM chaves_pix WHERE id = ?', [atual.id]);
  return { ok: true };
}
async function chamarPluggyApi(caminho, { method = 'GET', apiKey, body } = {}) {
  const headers = { Accept: 'application/json' };
  if (apiKey) headers['X-API-KEY'] = apiKey;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const resp = await fetch(`${PLUGGY_API_BASE}${caminho}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const txt = await resp.text();
  let dados = null; try { dados = txt ? JSON.parse(txt) : null; } catch { dados = null; }
  if (!resp.ok) {
    const msg = dados?.message || dados?.error || `Falha na API Pluggy (${resp.status}).`;
    throw criarErro(msg, resp.status >= 400 && resp.status < 500 ? resp.status : 502);
  }
  return dados;
}

async function consultarInstituicaoPorIspb(ispb, apiKey) {
  const ispbLimpo = soDigitos(ispb).padStart(8, '0');
  if (!/^\d{8}$/.test(ispbLimpo)) throw criarErro('ISPB inválido. Informe 8 dígitos numéricos.', 400);
  let page = 1, totalPaginas = 1;
  while (page <= totalPaginas) {
    let resposta;
    try {
      resposta = await chamarPluggyApi(`${ENDPOINT_INSTITUICOES}?page=${page}&pageSize=200`, { apiKey });
    } catch (erro) {
      const st = Number(erro?.status) || 502;
      throw criarErro(`Falha ao consultar instituição na Pluggy (ISPB ${ispbLimpo}). ${erro.message || ''}`.trim(), st >= 400 && st < 500 ? st : 502);
    }
    const lista = Array.isArray(resposta?.results) ? resposta.results : Array.isArray(resposta) ? resposta : [];
    const achado = lista.find((it) => soDigitos(it?.ispb || it?.compe || '') === ispbLimpo);
    if (achado?.id) {
      return { paymentInstitutionId: String(achado.id), instituicaoNomePluggy: texto(achado?.name) || null, ispb: ispbLimpo };
    }
    const total = Number(resposta?.total); const pageSize = Number(resposta?.pageSize || 200);
    totalPaginas = Number.isFinite(total) && Number.isFinite(pageSize) && pageSize > 0 ? Math.max(1, Math.ceil(total / pageSize)) : (lista.length === 200 ? page + 1 : page);
    if (!Number.isFinite(total) && lista.length < 200) break;
    page += 1;
  }
  throw criarErro(`Instituição não localizada na Pluggy para o ISPB ${ispbLimpo}. Verifique o ISPB antes de salvar.`, 400);
}

function normalizarDadosBancoEntrada(dados, atual = null) {
  const nomeBanco = texto(dados?.nomeBanco ?? dados?.nome_banco);
  const itemId = texto(dados?.itemId ?? dados?.item_id);
  const agencia = soDigitos(dados?.agencia);
  const conta = texto(dados?.conta).replace(/\s+/g, '').replace(/[^0-9A-Za-z-]/g, '');
  const tipoConta = texto(dados?.tipoConta ?? dados?.tipo_conta ?? atual?.tipo_conta ?? 'CHECKING_ACCOUNT').toUpperCase();
  const nomeTitular = texto(dados?.nomeTitular ?? dados?.nome_titular);
  const cidadeRecebedor = texto(dados?.cidadeRecebedor ?? dados?.cidade_recebedor ?? atual?.cidade_recebedor ?? 'SAO PAULO');
  const ispb = soDigitos(dados?.ispb).padStart(8, '0');
  const documentoEntrada = dados?.documento ?? dados?.documento_titular;
  const documento = texto(documentoEntrada) ? soDigitos(documentoEntrada) : (atual?.documento || '');

  if (!nomeBanco) throw criarErro('Informe o nome do banco.', 400);
  if (!itemId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(itemId)) {
    throw criarErro('Item ID inválido. Informe um UUID válido da conexão Pluggy.', 400);
  }
  if (!agencia || agencia.length < 1 || agencia.length > 10) throw criarErro('Agência inválida. Informe apenas números (1 a 10 dígitos).', 400);
  if (!conta || conta.length < 1 || conta.length > 20) throw criarErro('Conta inválida. Informe a conta (até 20 caracteres).', 400);
  if (!nomeTitular || nomeTitular.length < 2) throw criarErro('Informe o nome do titular.', 400);
  if (!documento) throw criarErro('Informe o documento do titular (CPF ou CNPJ).', 400);
  const docVal = validarDocumento(documento);
  if (!docVal.ok) throw criarErro(docVal.erro, 400);
  if (!/^\d{8}$/.test(ispb)) throw criarErro('ISPB inválido. Informe 8 dígitos numéricos.', 400);
  if (!['CHECKING_ACCOUNT', 'SAVINGS_ACCOUNT'].includes(tipoConta)) throw criarErro('Tipo de conta inválido. Use CHECKING_ACCOUNT ou SAVINGS_ACCOUNT.', 400);

  return {
    nomeBanco: nomeBanco.slice(0, 80),
    itemId,
    agencia,
    conta,
    tipoConta,
    nomeTitular: nomeTitular.slice(0, 100),
    documento: docVal.normalizado,
    documentoMascarado: mascararDocumento(docVal.normalizado),
    ispb,
    cidadeRecebedor: (cidadeRecebedor || 'SAO PAULO').slice(0, 40),
  };
}

function sanitizarBanco(linha) {
  if (!linha) return null;
  return {
    id: linha.id,
    nomeBanco: linha.nome_banco,
    itemId: linha.item_id,
    agencia: linha.agencia,
    conta: linha.conta,
    tipoConta: linha.tipo_conta,
    nomeTitular: linha.nome_titular,
    documentoMascarado: linha.documento_mascarado,
    ispb: linha.ispb,
    cidadeRecebedor: linha.cidade_recebedor,
    paymentInstitutionId: linha.payment_institution_id,
    instituicaoNomePluggy: linha.instituicao_nome_pluggy,
    recipientId: linha.recipient_id,
    logoUrl: linha.logo_url || null,
    criadoEm: linha.criado_em,
    atualizadoEm: linha.atualizado_em,
  };
}

async function resolverOuCriarRecebedorParaBanco(bancoNormalizado, apiKey) {
  const inst = await consultarInstituicaoPorIspb(bancoNormalizado.ispb, apiKey);
  // Tenta reutilizar recipient existente com mesmos dados (evita duplicar)
  let pagina = 1;
  while (pagina <= 5) {
    let resp;
    try { resp = await chamarPluggyApi(`/payments/recipients?page=${pagina}&pageSize=200`, { apiKey }); } catch { resp = null; }
    const lista = Array.isArray(resp?.results) ? resp.results : [];
    const achado = lista.find((r) => {
      const instId = String(r?.paymentInstitution?.id || '').trim();
      const branch = soDigitos(r?.account?.branch);
      const number = texto(r?.account?.number).replace(/\D/g, '');
      const tax = soDigitos(r?.taxNumber);
      return instId === inst.paymentInstitutionId && branch === bancoNormalizado.agencia && number === soDigitos(bancoNormalizado.conta) && tax === bancoNormalizado.documento;
    });
    if (achado?.id) return { ...inst, recipientId: String(achado.id), origemRecipient: 'existente' };
    const total = Number(resp?.total); const pageSize = Number(resp?.pageSize || 200);
    const totalPaginas = Number.isFinite(total) && Number.isFinite(pageSize) && pageSize > 0 ? Math.ceil(total / pageSize) : (lista.length === 200 ? pagina + 1 : pagina);
    if (pagina >= totalPaginas || lista.length < 200) break;
    pagina += 1;
  }

  // Cria recipient no Pluggy
  const payload = {
    name: texto(bancoNormalizado.nomeTitular).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().slice(0, 60),
    taxNumber: bancoNormalizado.documento,
    paymentInstitutionId: inst.paymentInstitutionId,
    isDefault: false,
    account: {
      type: bancoNormalizado.tipoConta,
      branch: bancoNormalizado.agencia,
      number: soDigitos(bancoNormalizado.conta),
    },
  };
  let criado;
  try {
    criado = await chamarPluggyApi('/payments/recipients', { method: 'POST', apiKey, body: payload });
  } catch (erro) {
    throw criarErro(`Não foi possível resolver/cadastrar o recebedor na Pluggy antes de salvar o banco. ${erro.message || 'Verifique os dados informados.'}`, erro.status >= 400 && erro.status < 500 ? erro.status : 502);
  }
  const recipientId = texto(criado?.id);
  if (!recipientId) throw criarErro('A Pluggy não retornou o recipientId do recebedor. Banco não foi salvo.', 502);
  return { ...inst, recipientId, origemRecipient: 'criado' };
}

export async function listarBancosCadastrados() {
  const linhas = await all('SELECT * FROM bancos_cadastrados ORDER BY datetime(atualizado_em) DESC, nome_banco ASC');
  return linhas.map(sanitizarBanco);
}

export async function obterBancoCadastradoPorId(id) {
  const linha = await get('SELECT * FROM bancos_cadastrados WHERE id = ?', [texto(id)]);
  if (!linha) throw criarErro('Banco cadastrado não encontrado.', 404);
  return linha;
}

export async function criarBancoCadastrado(dados) {
  const normalizado = normalizarDadosBancoEntrada(dados);
  const logoUrl = texto(dados?.logoUrl) || null;
  const apiKey = await autenticarPluggyPagamentos();
  const resolvido = await resolverOuCriarRecebedorParaBanco(normalizado, apiKey);
  const agora = new Date().toISOString();
  const id = crypto.randomUUID();
  await run(`
    INSERT INTO bancos_cadastrados (
      id, nome_banco, item_id, agencia, conta, tipo_conta, nome_titular, documento, documento_mascarado,
      ispb, cidade_recebedor, payment_institution_id, instituicao_nome_pluggy, recipient_id, logo_url, criado_em, atualizado_em
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    id, normalizado.nomeBanco, normalizado.itemId, normalizado.agencia, normalizado.conta, normalizado.tipoConta,
    normalizado.nomeTitular, normalizado.documento, normalizado.documentoMascarado, normalizado.ispb,
    normalizado.cidadeRecebedor, resolvido.paymentInstitutionId, resolvido.instituicaoNomePluggy, resolvido.recipientId, logoUrl, agora, agora,
  ]);
  return sanitizarBanco(await get('SELECT * FROM bancos_cadastrados WHERE id = ?', [id]));
}

export async function atualizarBancoCadastrado(id, dados) {
  const atual = await obterBancoCadastradoPorId(id);
  const normalizado = normalizarDadosBancoEntrada(dados, atual);
  const logoUrl = dados?.logoUrl !== undefined ? (texto(dados?.logoUrl) || null) : (atual.logo_url || null);
  const apiKey = await autenticarPluggyPagamentos();
  const resolvido = await resolverOuCriarRecebedorParaBanco(normalizado, apiKey);
  const agora = new Date().toISOString();
  await run(`
    UPDATE bancos_cadastrados SET
      nome_banco = ?, item_id = ?, agencia = ?, conta = ?, tipo_conta = ?, nome_titular = ?, documento = ?, documento_mascarado = ?,
      ispb = ?, cidade_recebedor = ?, payment_institution_id = ?, instituicao_nome_pluggy = ?, recipient_id = ?, logo_url = ?, atualizado_em = ?
    WHERE id = ?
  `, [
    normalizado.nomeBanco, normalizado.itemId, normalizado.agencia, normalizado.conta, normalizado.tipoConta,
    normalizado.nomeTitular, normalizado.documento, normalizado.documentoMascarado, normalizado.ispb,
    normalizado.cidadeRecebedor, resolvido.paymentInstitutionId, resolvido.instituicaoNomePluggy, resolvido.recipientId, logoUrl, agora, atual.id,
  ]);
  return sanitizarBanco(await get('SELECT * FROM bancos_cadastrados WHERE id = ?', [atual.id]));
}

export async function removerBancoCadastrado(id) {
  const atual = await obterBancoCadastradoPorId(id);
  await run('DELETE FROM bancos_cadastrados WHERE id = ?', [atual.id]);
  return { ok: true };
}
