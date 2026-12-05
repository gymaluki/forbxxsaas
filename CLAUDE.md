# Forboox — instruções para o Claude que for trabalhar neste repositório

Leia isto antes de mexer em qualquer coisa. O `README.md` tem os detalhes de cada parte; aqui estão o estado atual, as regras para não quebrar nada e o que falta.

## O que é

SaaS de dropshipping: o vendedor conecta a conta do Mercado Livre, escolhe produtos do catálogo do fornecedor (MS Digital), anuncia, e o fornecedor separa e envia. É um projeto separado da FORNEXA, mas o **Portal do Fornecedor é uma cópia do portal da FORNEXA** (o fornecedor é o mesmo e já conhece aquele portal).

## Onde está rodando (produção)

- Site: https://forbxxsaas-seven.vercel.app (Vercel, projeto `forbxxsaas`, plano Hobby; deploy automático a cada push na `main`).
- Banco: Supabase, projeto `hspyoxfncawdjbitfqgc` (plano gratuito). Migrations 1 a 20 já aplicadas.
- Variáveis de ambiente na Vercel (já configuradas, nunca colocar valores no repositório): `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `FRONTEND_URL`, `ML_CLIENT_ID`, `ML_CLIENT_SECRET`, `ML_REDIRECT_URI`, `MSDIGITAL_EMAIL`, `MSDIGITAL_SENHA`, `CRON_SECRET`.
- A chave publicável (`sb_publishable_...`) e a URL do Supabase ficam no front (`fonte-editavel/app.src.html` e `portal-fornecedor/src/lib/supabase.ts`); isso é normal, a segurança vem do RLS.

## Estrutura

```
fonte-editavel/app.src.html   painel do vendedor/admin (HTML + JS puro, arquivo único)
fonte-editavel/buildapp.py    gera o index.html a partir do app.src.html
index.html                    painel pronto (GERADO, não editar à mão)
portal-fornecedor/            Portal do Fornecedor (Vite + React + Tailwind, copiado da FORNEXA)
fornecedor/                   build do portal (GERADO), servido em /fornecedor
api/ml/[acao].js              todas as rotas do Mercado Livre numa função (tabela ROTAS)
api/_lib/ml/rotas/*.js        cada rota (conectar, retorno, sincronizar, publicar, etiqueta, dace, emitir-dce...)
api/_lib/ml/pedidos.js        importação de pedidos do ML (emite a DC-e automática no fim)
api/_lib/ml/dce.js            emissão da DC-e
api/admin/[acao].js           rotas do admin (criar acesso de fornecedor etc.)
api/ms-digital-sync.js        sincronização do catálogo MS Digital (cron)
supabase/migrations/          banco completo, em ordem
vercel.json                   crons (diários, plano Hobby), rewrites do /fornecedor
```

## Como mudar sem quebrar

1. **Painel:** edite `fonte-editavel/app.src.html` e rode `python3 fonte-editavel/buildapp.py`. Faça commit dos dois (`app.src.html` e `index.html`).
2. **Portal do Fornecedor:** edite em `portal-fornecedor/src`, depois `cd portal-fornecedor && npm install && npx vite build`. O build sai em `fornecedor/`; faça commit dele também.
3. **Banco:** toda mudança vira uma migration NOVA em `supabase/migrations/` (próximo número: `20261204000021_...` ou data mais nova). Nunca editar migration já aplicada.
   - Projetos novos do Supabase **não dão permissão automática** em tabela/função nova. Toda tabela, view ou função nova precisa de `grant` explícito (veja `..._20_permissoes.sql` como modelo). Sem isso o site recebe 403.
   - Funções chamadas pelo front são `security definer` e validam o papel por dentro (`is_admin()`, `is_supplier()` ou dono do registro). Mantenha esse padrão e devolva `{ok, erro}`.
4. Push na `main` = deploy em produção. Teste antes.

## Avisos do linter do Supabase que são INTENCIONAIS (não "corrigir")

- **View `pedidos_do_fornecedor` como SECURITY DEFINER:** precisa ser assim. Ela filtra por `where public.is_supplier()` e lê o e-mail do vendedor em `auth.users`. Trocar para `security_invoker` deixa o Portal do Fornecedor vazio. (As views `fx_*` da migration 19 são `security_invoker` e leem dela.)
- **`marketplace_tokens` e `webhook_events` com RLS e sem policy:** de propósito. Guardam tokens do Mercado Livre; só o servidor (service role) acessa.
- **Funções SECURITY DEFINER executáveis por `authenticated`:** cada uma valida o papel por dentro. `set_order_status` só está liberada para o service role.
- **Proteção contra senha vazada:** só existe no plano Pro do Supabase.

## Papéis

`profiles.role`: `seller` (padrão), `supplier`, `admin`. Fornecedor que faz login no painel é redirecionado para `/fornecedor`. O admin cria o acesso do fornecedor em **Fornecedores** no painel.

## Mercado Livre

- Hoje o Forboox usa o **app do Mercado Livre da FORNEXA** (o redirect `https://forbxxsaas-seven.vercel.app/api/ml/retorno` foi adicionado lá). As **notificações** desse app vão para a FORNEXA, então pedidos do Forboox entram pelo botão **"Sincronizar com Mercado Livre"** em Pedidos (e pela sincronização das rotas), não por webhook.
- Recomendado: criar um app próprio do Forboox no portal de desenvolvedores do ML e trocar `ML_CLIENT_ID`/`ML_CLIENT_SECRET` na Vercel, com notificações apontando para `/api/ml/notificacoes`.
- Conta desconectada fica com `status = 'removida'` e as rotas a ignoram.
- PF x PJ da conta vem do tipo de documento (CPF/CNPJ), não do objeto `company`.

## Funcionalidades já prontas (testadas)

Catálogo MS Digital sincronizado (cron 2x/dia), preparar e publicar anúncio com fotos e descrição, selo "Anunciado", pausa de anúncio sem estoque, importação de pedidos, etiqueta e DANFE/DACE, etiquetas em lote, DC-e automática (desligável por vendedor), devoluções com código do dia, estoque manual do fornecedor, Flex com cadastro na transportadora, trava de remetente, chamados vendedor↔fornecedor, repasse/comprovante PIX, Portal do Fornecedor igual ao da FORNEXA.

## O que falta / próximos passos

1. Pedido teste real (outra conta do ML comprando um anúncio do Forboox) e conferir: pedido em Pedidos, DC-e, pedido no portal, etiqueta, mudança de status.
2. Fornecedor preencher Configurações no portal (PIX, endereço, horário de corte).
3. App próprio do Mercado Livre para o Forboox (ver acima).
4. SMTP próprio no Supabase (ex.: Resend): o plano gratuito só manda 2 e-mails por hora, o que trava cadastros e recuperação de senha.
5. Pagamento/liberação de acesso (Applyfy) e Shopee: não iniciados.

## Regras de convivência

- Mais de uma pessoa/Claude mexe neste projeto. Antes de começar: `git pull`. Um de cada vez no banco.
- Nunca colocar senhas, service key, client secret ou tokens no repositório.
- Não apagar dados de produção nem publicar anúncios reais sem confirmação do dono.
