# Forboox — Painel (SaaS)

Arquivo pronto: `index.html` (vendedor, fornecedor e dono no mesmo painel). A landing page é um zip separado (`forboox-landing`).

Observação: `fonte-editavel/` tem o código-fonte (`app.src.html`). Depois de editar, rode `python fonte-editavel/buildapp.py` para gerar o `index.html` com as imagens embutidas.

SaaS que conecta o vendedor ao catálogo de um fornecedor e ao Mercado Livre. O vendedor escolhe o produto, anuncia, e o fornecedor separa e envia.

## O que tem aqui

```
index.html             painel pronto (arquivo único, dados de teste)
supabase/migrations/   banco completo (tabelas, segurança por linha, regras de dinheiro, fluxo de pedido)
fonte-editavel/        fonte do painel (app.src.html) + buildapp.py + assets
```

## Aplicar o banco

Rode os arquivos de `supabase/migrations/` em ordem, no SQL Editor do Supabase (ou do Lovable Cloud):

1. `...000001_schema.sql` tabelas, regras de acesso, criação automática de perfil no cadastro
2. `...000002_hardening.sql` permissões das funções
3. `...000003_money_stock_orders.sql` taxas, preço sugerido, importação de estoque, pedido e status

Depois do primeiro cadastro do fornecedor, torne-o fornecedor (uma vez):

```sql
update public.profiles set role = 'supplier' where id = (select id from auth.users where email = 'EMAIL_DO_FORNECEDOR');
```

## Funções que o front chama (RPC)

| Função | Quem | O que faz |
|---|---|---|
| `import_supplier_stock(rows jsonb)` | fornecedor | Importa/atualiza produtos por `sku`. Linha: `{sku, name, category, cost, stock, image_url}`. Aceita custo com vírgula. Devolve `{inseridos, atualizados, erros[]}` |
| `suggest_price(product_id, margem, marketplace, tipo)` | logado | Preço de venda para atingir a margem (ex.: `0.20` = 20%), já descontando comissão, tarifa fixa e frete |
| `calc_fees(marketplace, tipo, preco, qtd)` | logado | Comissão, tarifa fixa e frete de uma venda |
| `simulate_order(listing_id, qtd, comprador)` | vendedor | Cria pedido de teste, baixa estoque e calcula lucro |
| `set_order_status(order_id, status, rastreio)` | fornecedor (vendedor só cancela pedido `novo`) | Muda status. `despachado` exige rastreio. `cancelado` devolve o estoque |

Fluxo de status: `novo → em_separacao → despachado → entregue`, com `cancelado` até separar e `devolvido` depois de enviado.

O lucro do pedido é a coluna `orders.profit` (total − custo − taxas − frete), calculada pelo banco.

## Regras de dinheiro

Ficam na tabela `fee_rules` e são editáveis, sem mexer em código. **Os valores iniciais são de referência e estão marcados `verificado = false`:**

- Mercado Livre clássico 12% e premium 17% (a comissão real varia de 10% a 19% por categoria), mais tarifa fixa por faixa de preço abaixo de R$ 79 (R$ 6,25 / 6,50 / 6,75; abaixo de R$ 12,50 vira 50% do preço).
- As regras do Mercado Livre mudaram mais de uma vez em 2026. Confira na tabela oficial antes de usar como verdade.
- Frete (R$ 15) é uma estimativa. Quando a integração estiver ativa, o valor real do Mercado Livre deve substituir.
- Shopee é um placeholder.

## O que ainda falta (depende de credenciais)

1. Criar o app no portal de desenvolvedores do Mercado Livre (Client ID e Secret) com a URL de callback e as notificações de pedidos e envios.
2. Funções do servidor: conectar conta (OAuth), receber notificações (`webhook_events` já existe, com dedupe), publicar anúncio, devolver rastreio ao Mercado Livre. Guardar as chaves nos segredos do servidor, nunca no repositório.
3. Liberar acesso após pagamento (aviso de pagamento da Applyfy).
4. Shopee.
5. Ligar as telas ao banco.

## Telas (copiadas de referência) e dados

Menu: Dashboard, Catálogo, Meus Anúncios, Pedidos, Financeiro, Integrações, Chamados, Configurações. Falta a tela do fornecedor (pedidos recebidos, lançar rastreio, importar estoque por planilha) — as funções dela já existem.

| Tela | Tabelas |
|---|---|
| Catálogo | `supplier_products` |
| Meus Anúncios | `listings` |
| Pedidos / Financeiro | `orders`, `order_events` |
| Integrações | `marketplace_accounts` |
| Chamados | `tickets`, `ticket_messages` |
| Configurações | `profiles` |

## Observação sobre hospedagem

`index.html` é um arquivo único e funcionam em qualquer hospedagem estática (Cloudflare Pages, Vercel, Netlify, GitHub Pages).

## Acessos (papéis) — login pelo Supabase

O login usa o **Supabase Auth**. Não existe mais senha nem hash dentro do código: quem é dono, fornecedor ou vendedor vem da coluna `profiles.role`, decidida pelo banco.

**Ligar o login (uma vez):**
1. Aplique as migrations (seção acima).
2. No Supabase, em *Project Settings > API*, copie a **Project URL** e a chave **anon / publishable**.
3. Cole as duas no topo do bloco `LOGIN` em `fonte-editavel/app.src.html` (`SUPABASE_URL` e `SUPABASE_ANON_KEY`) e rode `python fonte-editavel/buildapp.py`. Essa chave é pública de propósito; **nunca** coloque a chave `service_role` no front.
4. Em *Authentication > URL Configuration*, coloque o endereço onde o painel vai ficar no ar (é para lá que o link de confirmação de e-mail leva).
5. Crie a conta do dono e a do fornecedor pela tela "Criar conta" do painel e depois defina os papéis:

```sql
update public.profiles set role = 'admin'    where id = (select id from auth.users where email = 'EMAIL_DO_DONO');
update public.profiles set role = 'supplier' where id = (select id from auth.users where email = 'EMAIL_DO_FORNECEDOR');
```

Quem se cadastra entra como `seller`. Ninguém consegue mudar o próprio papel: a regra `profiles_self_update` bloqueia.

**Sem a URL e a chave preenchidas**, o painel abre em *modo demonstração*: qualquer e-mail entra como vendedor, e ninguém tem acesso de dono nem de fornecedor.

**Atenção:** as senhas antigas de dono e de fornecedor ficaram no histórico do git (em hash). Não use essas senhas nas contas novas do Supabase.

As telas ainda usam dados de teste na memória do navegador. O login já é de verdade, mas ligar cada tela às tabelas é o próximo passo (ver "O que ainda falta").

## Tela do fornecedor
Pedidos a separar (separar → despachar com rastreio → entregue, cancelar devolve estoque, lista de separação para imprimir), Estoque (importar CSV `sku,nome,categoria,custo,estoque,foto`, editar quantidade, pausar), Chamados e Configurações. Hoje roda com dados de teste em memória; o banco já tem as funções `import_supplier_stock` e `set_order_status` para ligar de verdade.

## Sincronização do catálogo (Vercel)

`api/ms-digital-sync.js` roda pelo Cron da Vercel às 00h e 12h (horário de Brasília) e grava em `supplier_products`. Variáveis em *Settings → Environment Variables* (nunca no código):

| Variável | Para quê |
|---|---|
| `SUPABASE_URL` | URL do projeto Supabase |
| `SUPABASE_SERVICE_ROLE_KEY` | Chave secreta do Supabase (grava sem passar pelas regras de acesso) |
| `MSDIGITAL_EMAIL` / `MSDIGITAL_SENHA` | Login na loja MS Digital, para trazer o preço de custo |
| `CRON_SECRET` | Permite disparar a sincronização na mão: `Authorization: Bearer <CRON_SECRET>` |

Cada rodada fica registrada na tabela `sync_runs`. Depois de mudar uma variável, faça um novo deploy.

## Mercado Livre (api/ml)

| Endereço | Quem chama | O que faz |
|---|---|---|
| `POST /api/ml/conectar` | painel (vendedor logado) | Devolve a URL de autorização do Mercado Livre, com `state` assinado (HMAC) |
| `GET /api/ml/retorno` | Mercado Livre (navegador do vendedor) | Troca o `code` pelos tokens e guarda a conta em `marketplace_accounts` / `marketplace_tokens` |
| `POST /api/ml/publicar` | painel | Publica um rascunho de `listings`: categoria, tipo de anúncio, atributos obrigatórios, medidas, fotos e descrição. Se faltar dado que só o vendedor sabe (medidas, voltagem…), responde 422 com `faltando` e a tela Preparar anúncio pede |
| `POST /api/ml/taxas` | painel | Comissão (`listing_prices`) e custo de envio (`shipping_options/free`) exatos do ML para a calculadora da tela Preparar anúncio |
| `POST /api/ml/conta` | painel | A conta do ML está apta a vender (pendências traduzidas) e os envios saem do galpão do fornecedor (último envio) |
| `POST /api/ml/envios` | fornecedor | Consulta no ML a situação dos envios ainda não despachados (falta DC-e, ML segurando até tal data…) |
| `POST /api/ml/etiquetas-lote` | fornecedor | Várias etiquetas num PDF só; o que não saiu volta no cabeçalho `X-Recusados` |
| `GET /api/ml/renovar-caidas` | cron diário | Tenta reativar contas do ML desconectadas que ainda têm refresh token |
| `POST /api/ml/pendencias` | painel | Vendas do ML que não viraram pedido (notificação ou busca), com o motivo explicado; some quando o pedido entra |
| `POST /api/ml/atualizar` | painel | Edita um anúncio já publicado: preço, fotos, descrição e título (cada um separado; o que o ML recusar volta em `recusados`) |
| `POST /api/ml/notificacoes` | Mercado Livre (webhook, tópico `orders_v2`) | Grava a notificação em `webhook_events` (descarta repetida) e importa o pedido |
| `POST /api/ml/sincronizar` | painel | Busca os pedidos dos últimos 15 dias das contas do vendedor e importa os que faltam |
| `POST /api/ml/dace` | painel (fornecedor/dono) | PDF do DACE (Declaração de Conteúdo) do pedido — só consulta; quem emite a DC-e é o vendedor |
| `POST /api/ml/etiqueta` | painel (fornecedor/dono) | PDF da etiqueta de envio do pedido, com o token do vendedor; grava o rastreio no pedido |

O pedido entra pela função `importar_pedido_ml` do banco (pedido + baixa de estoque + evento numa transação; pedido repetido é ignorado; cancelamento devolve o estoque).

**Variáveis na Vercel:** `ML_CLIENT_ID`, `ML_CLIENT_SECRET`, `ML_REDIRECT_URI` (= `https://SEU-DOMINIO/api/ml/retorno`) e, opcional, `FRONTEND_URL`.

**No app do Mercado Livre (portal de desenvolvedores):** URL de redirecionamento = `ML_REDIRECT_URI`; notificações em `https://SEU-DOMINIO/api/ml/notificacoes` com o tópico *Orders* (`orders_v2`).

**Na prévia** (protegida por login da Vercel) o Mercado Livre não consegue chamar o webhook: os pedidos entram pelo botão "Buscar pedidos do Mercado Livre" em Integrações. No ar, sem a proteção, o webhook funciona sozinho.


## Rotas do Mercado Livre numa função só

No plano grátis da Vercel cada arquivo em `api/` vira uma função (limite de 12). Por isso `api/ml/[acao].js` só despacha, e cada rota mora em `api/_lib/ml/rotas/<acao>.js`. Rota nova: criar o arquivo lá e registrar em `ROTAS`.

## Fornecedores (admin)

| Rota | Quem | O que faz |
|---|---|---|
| `POST /api/admin/fornecedores` | admin | Lista os logins de fornecedor |
| `POST /api/admin/criar-fornecedor` | admin | Cria o login (confirmado, senha forte de 16 caracteres devolvida uma única vez) e marca o perfil como fornecedor |
| `POST /api/admin/remover-fornecedor` | admin | Apaga o login de um fornecedor (nunca de vendedor ou admin) |

No painel: menu **Fornecedores**, visível só para o admin.

## Portal do Fornecedor (cópia do da FORNEXA)

O fornecedor lê só a view `pedidos_do_fornecedor` (sem preço de venda nem lucro do vendedor) e age por funções do banco:

| Função | O que faz |
|---|---|
| `fornecedor_reserva_pedido` | Reserva / tira da reserva (decisão só dele) |
| `fornecedor_atualiza_status` | Novo → Em separação → Enviado (bloqueia despacho sem pagamento conferido, quando exigido) |
| `fornecedor_define_codigo_interno` | Código de separação da equipe |
| `fornecedor_confirma_recebimento` | Confirma que o PIX caiu (sem volta); vale para todos os pedidos do mesmo PIX |
| `fornecedor_marca_reembolso` | Cancelado que já tinha sido pago: devolveu ao vendedor |
| `fornecedor_relata_problema` / `responde_chamado` / `marcar_chamado_lido` | Conversa do pedido, com contador de não lidas dos dois lados |
| `fornecedor_salva_config` | PIX, horário de corte, endereço de remetente, embalagem, transportadora Flex, exigir pagamento antes de despachar |

Lado do vendedor: `abrir_repasse_do_pedido` (gera o PIX copia-e-cola com identificador), `vendedor_declara_pagamento` (com comprovante na pasta fechada `comprovantes`), `desfazer_pagamento_do_pedido`, `vendedor_abre_chamado`, `resolve_chamado`.

A importação do pedido grava endereço, telefone e documento do comprador, logística e status do ML. A conferência de envios marca como entregue quando o ML entrega. Os testes do banco rodam num Postgres local (ver `supabase/migrations`).

### Devoluções e código do dia

`registrar_devolucao` (vendedor, no pedido), `vendedor_define_codigo_devolucao`, `vendedor_define_codigo_do_dia` / `meu_codigo_do_dia` (um código por vendedor e por dia, libera todas as devoluções dele e a coleta), `fornecedor_minhas_devolucoes` (agrupadas por vendedor com o código de hoje), `fornecedor_registra_tentativa`, `fornecedor_recebe_devolucao` (embalagem ok devolve ao estoque), `fornecedor_busca_venda` (pacote sem dono: nome do comprador, venda, rastreio ou código interno).

### Estoque do fornecedor

`fornecedor_meus_produtos`, `fornecedor_ajusta_estoque`, `fornecedor_define_disponibilidade` ("Esse eu não tenho" / "Voltei a ter"), `fornecedor_define_preco`, `fornecedor_cadastra_produto` (produto próprio, fora da MS Digital) e `fornecedor_segue_ms_digital`. Ajuste à mão marca `estoque_manual` / `custo_manual` e a sincronização da MS Digital deixa esses campos em paz até o fornecedor voltar a seguir a loja.

### Flex e trava de remetente

- **Flex pela transportadora do fornecedor**: com `fornecedor_config.transportadora_nome` preenchido, a etiqueta de pedido Flex (`self_service`) só sai se o cadastro do vendedor na transportadora estiver aprovado. Vendedor: `vendedor_declara_transportadora` / `meu_cadastro_transportadora`. Fornecedor: `fornecedor_cadastros_transportadora` / `fornecedor_avalia_cadastro` (tela Flex do Portal).
- **Remetente**: `gerarEtiqueta` lê o envio e, se a cidade de origem não é a do fornecedor, barra a etiqueta e marca `orders.remetente_barrado_em`. Vale para pedidos depois de `fornecedor_config.trava_remetente_desde`. O fornecedor pode liberar um pedido com `fornecedor_libera_remetente`; o vendedor vê o endereço certo para copiar em Pedidos.

### DC-e (Declaração de Conteúdo eletrônica)

Emitida pelo Forboox quando a venda chega (`api/_lib/ml/dce.js`, chamado no fim de `importarPedido`), como na FORNEXA: `POST /mlb/order/{venda}/dce/emission`. Marca `orders.dce_emitida_em` e `dce_emitida_pelo_sistema`. O vendedor desliga em Configurações (`profiles.dce_automatica`, RPC `definir_dce_automatica`) e emite na mão pelo botão do pedido (`POST /api/ml/emitir-dce`). Recusa do Mercado Livre (PJ contribuinte de ICMS vai por NF-e) só vira log. O fornecedor baixa o DACE impresso por `POST /api/ml/dace`.

### Portal do Fornecedor = o da FORNEXA

O fornecedor é o mesmo da FORNEXA, então o portal é o código de lá, sem redesenho: `portal-fornecedor/` (React + Tailwind, cópia de `SupplierPortal`, `EstoqueFornecedor`, `DevolucoesFornecedor`, `RecebimentoFornecedor` e `SupplierLogin`). Publicado em `/fornecedor` (build em `fornecedor/`; `cd portal-fornecedor && npm install && npx vite build`).

A ponte com o Forboox:
- `portal-fornecedor/src/lib/supabase.ts`: troca `pedidos_do_fornecedor`/`suppliers`/`mensagens_do_fornecedor` pelas visões `fx_*`, acerta nomes de parâmetro das funções e leva as Edge Functions da FORNEXA (`supplier-order-label`, `supplier-order-dace`, `supplier-labels-lote`, `supplier-atualizar-envios`, `comprovante-link`) para as rotas `/api/ml`.
- migration 19: as visões `fx_*` e as funções que só a FORNEXA tinha (`fornecedor_define_*`, `fornecedor_atualiza_status_pedido`, `fornecedor_confirma_repasse`, `fornecedor_responde_chamado`).

Fornecedor que entra pelo painel vai direto para `/fornecedor`. O admin abre o portal por Fornecedores → "Abrir o Portal do Fornecedor".
