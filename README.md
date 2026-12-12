# Pátio

O Pátio é um aplicativo SaaS de gestão e inteligência de vendas para concessionárias e lojas de veículos. A empresa é dona dos dados; vendedores acessam apenas o ambiente da própria empresa e podem perder o acesso sem que o histórico comercial seja apagado.

## Visão do produto

- Cadastro de empresa, equipe e marcas comercializadas.
- Perfis owner, admin e salesperson.
- Cadastro de veículos/produtos com informações fornecidas pela loja.
- Assistente de IA para orientar o vendedor durante atendimento, objeções e negociação, sem inventar dados do veículo.
- CRM com clientes, etapas de negociação, serviços e vendas.
- Histórico comercial preservado pela empresa quando um colaborador sai.
- Atalho para contato por WhatsApp, com integração mais profunda planejada.
- Isolamento de dados por empresa (multi-tenant).

## Arquitetura inicial

- Frontend: interface web existente em `index.html`.
- API: Cloudflare Workers em `src/index.js`.
- Banco: Cloudflare D1 em `schema.sql`.
- IA: Cloudflare Workers AI por binding `AI`.
- Sessões: cookie HttpOnly/Secure/SameSite com token aleatório; apenas o hash do token fica no D1.
- Senhas: PBKDF2-HMAC-SHA-256 com salt aleatório por usuário. Senhas não são armazenadas em texto puro.

## Configuração

1. Instale Node.js e Wrangler: `npm install -g wrangler`.
2. Entre na sua conta Cloudflare: `wrangler login`.
3. Crie o banco: `wrangler d1 create patio-db`.
4. Copie o `database_id` retornado para `wrangler.toml`, substituindo `COLE_AQUI_O_ID_DO_D1`.
5. Aplique o esquema: `wrangler d1 execute patio-db --file=./schema.sql`.
6. Publique a API: `wrangler deploy`.
7. Publique o frontend no mesmo domínio da API ou configure um roteamento same-origin para que as chamadas `/api/*` cheguem ao Worker.

## Endpoints implementados nesta fundação

- `POST /api/auth/register`: cria empresa e primeiro usuário (owner).
- `POST /api/auth/login`: autentica e cria sessão.
- `POST /api/auth/logout`: encerra a sessão.
- `GET /api/auth/me`: retorna usuário e empresa autenticados.
- `GET /api/clients` e `POST /api/clients`: lista e cadastra clientes da empresa autenticada.
- `GET /api/team`: lista equipe para owner/admin.
- `POST /api/team/deactivate`: revoga o acesso de um colaborador e encerra suas sessões.
- `POST /api/ai/sales-coach`: consulta o Workers AI com os detalhes informados pelo vendedor.

## Importante antes de produção

Esta é a fundação inicial, não um lançamento pronto. Ainda é necessário ligar a interface atual à API, criar fluxos de convite de funcionários e recuperação de senha, adicionar proteção contra tentativas automatizadas (rate limiting), verificação de e-mail, auditoria, backups e testes. Revise também os limites e a disponibilidade do plano Cloudflare antes de assumir custo zero em produção. Nunca coloque segredos no frontend ou no GitHub.
