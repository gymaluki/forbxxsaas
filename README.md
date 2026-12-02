# Forboox — Painel (SaaS)

Arquivo pronto: `index.html` (vendedor, fornecedor e dono no mesmo painel). A landing page é um zip separado (`forboox-landing`).

Observação: `fonte-editavel/` tem o código-fonte e o `buildapp.py` que embute as imagens; no `buildapp.py`, ajuste os caminhos no topo para a sua pasta.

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

## Acessos (papéis) — LEIA ANTES DE PUBLICAR

**Estado atual (protótipo):** o login do painel roda só no navegador.
- **Dono (admin):** e-mail e senha do dono estão conferidos por *hash* (SHA-256 com sal) dentro do `app.html`; a senha não aparece em texto. O dono vê o botão "Dono: Vendedor/Fornecedor" para alternar entre as duas visões.
- **Fornecedor:** a senha dele também é conferida por hash. O **primeiro Gmail** que entrar com ela vira o fornecedor (fica salvo no navegador); outro e-mail é recusado.
- **Vendedor:** qualquer e-mail e senha entram (acesso de teste).

**Isto NÃO é segurança de verdade.** Quem abrir o código-fonte pode tentar adivinhar as senhas offline, e o "primeiro Gmail" é salvo só naquele navegador. Antes de vender para clientes reais, troque pelo Supabase Auth e deixe o banco decidir os papéis:

```sql
-- dono
update public.profiles set role = 'admin'    where id = (select id from auth.users where email = 'EMAIL_DO_DONO');
-- fornecedor (o primeiro e-mail que se cadastrar)
update public.profiles set role = 'supplier' where id = (select id from auth.users where email = 'EMAIL_DO_FORNECEDOR');
```
Depois disso: desligue o bloco `AUTH`/`doLogin` do front, leia o papel de `profiles.role` ao entrar, e **troque as senhas combinadas** (elas passaram por chat). Não publique o repositório como público enquanto o login estiver neste modo.

## Tela do fornecedor
Pedidos a separar (separar → despachar com rastreio → entregue, cancelar devolve estoque, lista de separação para imprimir), Estoque (importar CSV `sku,nome,categoria,custo,estoque,foto`, editar quantidade, pausar), Chamados e Configurações. Hoje roda com dados de teste em memória; o banco já tem as funções `import_supplier_stock` e `set_order_status` para ligar de verdade.
