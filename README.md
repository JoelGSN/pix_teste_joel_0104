# Deploy isolado - Recebimento Pix (api_banco)

Pasta mínima para testar em deploy apenas o fluxo de **recebimento Pix** (Pluggy Payments + webhook + cadastros de chave/banco).

## O que inclui
- Login/sessão do proprietário (necessário para acessar as telas protegidas)
- Cadastro de chaves Pix e bancos/contas
- Recebimento Pix: criar cobrança, QR/copia-e-cola, histórico, atualização de status
- Webhook Pluggy com validação de assinatura (raw body)

## O que NÃO inclui
- Sync/extrato Pluggy de contas/transações (`/api/pluggy/sync`, `/api/contas`, `/api/transacoes`)
- Opções/admin avançado da UI completa

## Rodar local
```powershell
cd G:\VSCode_Trabalhos\opencode\api_banco_deploy
Copy-Item .env.example .env
# Preencher .env (credenciais Pluggy, webhook secret, etc.)
npm install
npm run dev
```
Abrir: `http://localhost:3001/login.html`

## Fluxo de teste
1. Cadastrar/login do proprietário
2. Cadastrar banco e chave Pix em `cadastro.html`
3. Gerar cobrança em `recebimento-pix.html`
4. (Opcional) Configurar webhook Pluggy apontando para `/api/webhook/banco-inter`

## Banco de dados
- Copie um `banco.sqlite` pronto para `database/banco.sqlite` se quiser dados/cadastros já existentes.
- Em Vercel, SQLite em disco é efêmero; para produção persistente migre para banco externo (Turso/Postgres). Para teste rápido, funciona com limitações.

## Segurança
- Não commitar `.env`
- Não expor segredos no frontend
- Webhook valida assinatura HMAC/Pluggy antes de processar
