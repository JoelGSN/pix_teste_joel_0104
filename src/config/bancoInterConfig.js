/*
  ============================================================
  ARQUIVO: src/config/bancoInterConfig.js
  ============================================================
  PARA QUE SERVE ESTE ARQUIVO?
  - Este é o arquivo "central" de configuração do projeto.
  - Aqui ficam reunidos: nome do banco, porta do servidor, rotas da API
    e leitura das variáveis do arquivo .env.
  - Vantagem: se mudar uma porta, rota ou nome de variável, você mexe
    principalmente aqui, em vez de procurar no projeto inteiro.
*/

import 'dotenv/config'; // Carrega as variáveis do arquivo .env para process.env

/*
  FUNÇÃO: lerTextoEnv
  O QUE FAZ:
  - Lê uma variável do .env de forma segura.
  - Se não existir, retorna texto vazio "".
  - Remove espaços extras e aspas no começo/fim.
*/
function lerTextoEnv(nomeVariavel) {
  const valor = process.env[nomeVariavel]; // Busca o valor no .env

  // Se não for texto (undefined, null etc.), devolve vazio.
  if (typeof valor !== 'string') {
    return '';
  }

  // trim() remove espaços; replace remove aspas simples/duplas das pontas.
  return valor.trim().replace(/^["']|["']$/g, '');
}

/*
  FUNÇÃO: lerPrimeiroTextoEnv
  O QUE FAZ:
  - Recebe uma lista de nomes de variáveis.
  - Tenta ler uma por uma e retorna a primeira que tiver valor.
  - Útil para compatibilidade: nome novo e nome antigo.
*/
function lerPrimeiroTextoEnv(nomesVariaveis) {
  for (const nome of nomesVariaveis) {
    const valor = lerTextoEnv(nome);
    if (valor) {
      return valor; // Achou valor válido, retorna imediatamente.
    }
  }

  return ''; // Nenhuma variável da lista tinha valor.
}

/*
  OBJETO PRINCIPAL: BANCO_INTER_CONFIG
  - Guarda toda a configuração do projeto em um único lugar.
  - Outros arquivos importam este objeto para usar porta, rotas, IDs etc.
*/
export const BANCO_INTER_CONFIG = {
  // Informações de identificação do banco (útil para logs e respostas).
  banco: {
    codigo: 'BANCO_INTER', // Código interno usado no projeto
    nome: 'Banco Inter',   // Nome amigável para exibição
    ispb: '00416968',      // ISPB do Banco Inter (referência)
  },

  // Configurações do servidor Express.
  servidor: {
    host: lerTextoEnv('HOST') || '0.0.0.0',
    porta: Number(lerTextoEnv('PORT')) || 3001,
  },

  // Rotas da API. Centralizar aqui evita erro de digitação.
  rotas: {
    health: '/health',
    syncPluggy: '/api/pluggy/sync',
    atualizarItemPluggy: '/api/pluggy/item/atualizar',
    contas: '/api/contas',
    transacoes: '/api/transacoes',
    webhookBancoInter: '/api/webhook/banco-inter',
    webhookEventos: '/api/webhook/eventos',
    pixRecebedor: '/api/pix/recebedor',
    pixCobrancas: '/api/pix/cobrancas',
    pixCobrancaAtualizar: '/api/pix/cobrancas/:id/atualizar',
    cadastrosChavesPix: '/api/cadastros/chaves-pix',
    cadastrosChavesPixItem: '/api/cadastros/chaves-pix/:id',
    cadastrosBancos: '/api/cadastros/bancos',
    cadastrosBancosItem: '/api/cadastros/bancos/:id',
  },

  // Dados da integração Pluggy lidos do .env.
  pluggy: {
    itemId: lerTextoEnv('PLUGGY_ITEM_ID'),
    clientId: lerTextoEnv('PLUGGY_CLIENT_ID'),
    clientSecret: lerTextoEnv('PLUGGY_CLIENT_SECRET'),
    apiKey: lerTextoEnv('PLUGGY_API_KEY'),
    pagamentosSandbox: lerTextoEnv('PLUGGY_PAGAMENTOS_SANDBOX') !== 'false',
  },

  // Configuração do webhook Pluggy/Banco Inter.
  // SEGREDO: lido exclusivamente do ambiente (.env/process.env).
  // Nunca expor em código, logs, respostas ou .env.example.
  webhookBancoInter: {
    // Pluggy: usar segredo completo, incluindo whsec_ (quando aplicável).
    secretPluggy: lerPrimeiroTextoEnv(['PLUGGY_WEBHOOK_SECRET', 'BANCO_INTER_WEBHOOK_SECRET']),
    // Fallback legado opcional (compatibilidade interna; sem valor real no código).
    secretLegado: lerTextoEnv('BANCO_INTER_WEBHOOK_SECRET'),
    toleranciaTimestampSegundos: Number(lerTextoEnv('BANCO_INTER_WEBHOOK_TOLERANCIA_SEGUNDOS')) || 300,
  },

  // Token de acesso da API (protege /api/*, exceto webhook autenticado por assinatura).
  acessoApi: {
    token: lerTextoEnv('API_ACESSO_TOKEN'),
  },

  // Dados do recebedor Pix Banco Inter (usados para cadastro na Pluggy Payments).
  pixRecebedorBancoInter: {
    recipientId: lerTextoEnv('BANCO_INTER_PIX_RECIPIENT_ID'),
    chavePix: lerTextoEnv('BANCO_INTER_CHAVE_PIX'),
    recebedorNome: lerTextoEnv('BANCO_INTER_RECEBEDOR_NOME'),
    recebedorCidade: lerTextoEnv('BANCO_INTER_RECEBEDOR_CIDADE'),
    agencia: lerTextoEnv('BANCO_INTER_AGENCIA'),
    conta: lerTextoEnv('BANCO_INTER_CONTA'),
    titularNome: lerTextoEnv('BANCO_INTER_TITULAR_NOME'),
    titularDocumento: lerTextoEnv('BANCO_INTER_TITULAR_DOCUMENTO'),
    ispb: lerTextoEnv('BANCO_INTER_ISPB') || '00416968',
    paymentInstitutionId: lerTextoEnv('BANCO_INTER_PAYMENT_INSTITUTION_ID'),
    tipoConta: lerTextoEnv('BANCO_INTER_TIPO_CONTA') || 'CHECKING_ACCOUNT',
  },

  // IDs das contas do Banco Inter na Pluggy.
  contasBancoInter: {
    contaCorrenteId: lerPrimeiroTextoEnv(['BANCO_INTER_CONTA_CORRENTE_ID','PLUGGY_CHECKING_ACCOUNT_ID']),
    cartaoCreditoId: lerPrimeiroTextoEnv(['BANCO_INTER_CARTAO_CREDITO_ID','PLUGGY_CREDIT_ACCOUNT_ID']),
  },
};

/*
  FUNÇÃO: obterUrlLocal
  O QUE FAZ:
  - Monta a URL local da API, útil para log no console.
*/
export function obterUrlLocal() {
  return `http://localhost:${BANCO_INTER_CONFIG.servidor.porta}`;
}

/*
  FUNÇÃO: obterIdsContasBancoInter
  O QUE FAZ:
  - Retorna os IDs das contas do Banco Inter.
  - Lê novamente do .env para garantir valor atual.
  - Mantém compatibilidade com nomes antigos de variável.
*/
export function obterIdsContasBancoInter() {
  return {
    contaCorrenteId:
      lerTextoEnv('BANCO_INTER_CONTA_CORRENTE_ID') ||
      lerTextoEnv('PLUGGY_CHECKING_ACCOUNT_ID'),
    cartaoCreditoId:
      lerTextoEnv('BANCO_INTER_CARTAO_CREDITO_ID') ||
      lerTextoEnv('PLUGGY_CREDIT_ACCOUNT_ID'),
  };
}

/*
  FUNÇÃO: obterConfigWebhookBancoInter
  O QUE FAZ:
  - Retorna a configuração atual do webhook lendo o .env.
  - Usado pelo server para validar assinatura sem expor secret.
*/
export function obterConfigWebhookBancoInter() {
  return {
    // Secret do webhook Pluggy lido exclusivamente do ambiente.
    // Lido somente do ambiente; aceita nome preferencial e legado por compatibilidade.
    secretPluggy: lerPrimeiroTextoEnv(['PLUGGY_WEBHOOK_SECRET', 'BANCO_INTER_WEBHOOK_SECRET']),
    // Fallback legado opcional (compatibilidade interna).
    secretLegado: lerTextoEnv('BANCO_INTER_WEBHOOK_SECRET'),
    toleranciaTimestampSegundos: Number(lerTextoEnv('BANCO_INTER_WEBHOOK_TOLERANCIA_SEGUNDOS')) || 300,
  };
}

/*
  FUNÇÃO: obterConfigAcessoApiBancoInter
  - Retorna config do token de acesso da API.
*/
export function obterConfigAcessoApiBancoInter() {
  return {
    tokenAcesso: lerTextoEnv('API_ACESSO_TOKEN'),
  };
}

/*
  FUNÇÃO: obterConfigPixRecebedorBancoInter
  - Retorna configuração do recebedor Pix Banco Inter (sem segredos).
*/
export function obterConfigPixRecebedorBancoInter() {
  return {
    recipientId: lerTextoEnv('BANCO_INTER_PIX_RECIPIENT_ID'),
    chavePix: lerTextoEnv('BANCO_INTER_CHAVE_PIX'),
    recebedorNome: lerTextoEnv('BANCO_INTER_RECEBEDOR_NOME'),
    recebedorCidade: lerTextoEnv('BANCO_INTER_RECEBEDOR_CIDADE'),
    agencia: lerTextoEnv('BANCO_INTER_AGENCIA'),
    conta: lerTextoEnv('BANCO_INTER_CONTA'),
    titularNome: lerTextoEnv('BANCO_INTER_TITULAR_NOME'),
    titularDocumento: lerTextoEnv('BANCO_INTER_TITULAR_DOCUMENTO'),
    ispb: lerTextoEnv('BANCO_INTER_ISPB') || '00416968',
    paymentInstitutionId: lerTextoEnv('BANCO_INTER_PAYMENT_INSTITUTION_ID'),
    tipoConta: lerTextoEnv('BANCO_INTER_TIPO_CONTA') || 'CHECKING_ACCOUNT',
    sandbox: lerTextoEnv('PLUGGY_PAGAMENTOS_SANDBOX') !== 'false',
  };
}

/*
  FUNÇÃO: obterCredenciaisPluggy
  - Retorna credenciais Pluggy para chamadas backend (auth/payments).
  - Prefere PLUGGY_API_KEY; fallback para PLUGGY_CLIENT_ID/PLUGGY_CLIENT_SECRET.
  - Não deve ser exposta ao frontend.
*/
export function obterCredenciaisPluggy() {
  return {
    apiKey: lerTextoEnv('PLUGGY_API_KEY'),
    clientId: lerTextoEnv('PLUGGY_CLIENT_ID'),
    clientSecret: lerTextoEnv('PLUGGY_CLIENT_SECRET'),
  };
}

/*
  FUNÇÃO: validarCredenciaisPluggyParaSync
  O QUE FAZ:
  - Verifica se as variáveis obrigatórias para sincronizar existem.
  - Só deve ser chamada quando for sincronizar (não precisa travar o app inteiro no boot).
  - Se faltar algo, lança erro claro dizendo QUAL variável falta.
  - IMPORTANTE: não retorna/exibe o valor do segredo, só o nome da variável.
*/
export function validarCredenciaisPluggyParaSync() {
  const faltando = []; // Lista de nomes de variáveis faltando

  if (!lerTextoEnv('PLUGGY_CLIENT_ID')) faltando.push('PLUGGY_CLIENT_ID');
  if (!lerTextoEnv('PLUGGY_CLIENT_SECRET')) faltando.push('PLUGGY_CLIENT_SECRET');
  if (!lerTextoEnv('PLUGGY_ITEM_ID')) faltando.push('PLUGGY_ITEM_ID');

  // Se houver qualquer variável faltando, cria erro com status 400 (erro do cliente/config).
  if (faltando.length > 0) {
    const erro = new Error(
      `Configuração incompleta para sincronizar Banco Inter. Defina no .env: ${faltando.join(', ')}.`
    );
    erro.status = 400;
    throw erro;
  }

  // Se está tudo ok, retorna as credenciais para uso interno no servidor.
  return {
    clientId: lerTextoEnv('PLUGGY_CLIENT_ID'),
    clientSecret: lerTextoEnv('PLUGGY_CLIENT_SECRET'),
    itemId: lerTextoEnv('PLUGGY_ITEM_ID'),
  };
}
