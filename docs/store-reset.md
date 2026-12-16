# Reiniciar dados do comércio

Em **Ajustes → Reiniciar dados do comércio** (modo simples: **Começar do zero**), o dono apaga o histórico da loja para recomeçar, sem perder a conta, o cadastro da loja nem a equipe. A opção não aparece para gerentes, funcionários ou para o dono enquanto um operador estiver selecionado.

## O que acontece

| Sempre apagado | Escolha do dono | Sempre mantido |
| --- | --- | --- |
| Vendas e itens vendidos, compras, pagamentos de fiado, fechamentos de caixa, histórico de movimentações e turnos encerrados | **Produtos:** manter e zerar o estoque (padrão), manter com o estoque atual, ou apagar todos. **Clientes:** manter e zerar o fiado (padrão) ou apagar todos | Nome e dados da loja, idioma, moeda, taxas, metas, equipe, convites, vínculos, PIN do dono, feedbacks enviados e a conta de acesso. Turnos em andamento continuam abertos |

Ao manter produtos, a data de estoque inicial passa a ser o dia do reinício (fuso America/Sao_Paulo); médias de venda e sugestões de reposição voltam a contar a partir dela. Preços, custos de referência, estoque mínimo e máximo não mudam. Com estoque zerado, os lotes PEPS também são zerados; com o estoque atual, os lotes são mantidos e o saldo vira o novo estoque inicial. Ao manter clientes, fiado atual, fiado anterior e importações do caderno são zerados.

Fica registrada uma movimentação "Dados do comércio reiniciados", com as escolhas feitas.

## Segurança

1. A pessoa digita a palavra de confirmação (REINICIAR, ou RESET em inglês).
2. O PIN do dono é pedido pelo diálogo já existente. A aprovação gerada vale só para o reinício (`{"table":"*","id":"reset"}`), dura 2 minutos e é consumida uma vez. Ela não serve para excluir a conta nem registros avulsos, e aprovações dessas outras ações não servem para o reinício.
3. A função `eu_reset_store_data` só aceita a identidade do próprio dono da loja e roda em uma transação: ou tudo é aplicado, ou nada.

A tela oferece baixar a cópia de segurança (JSON) antes de reiniciar. Não existe restauração automática a partir dela.

## Instalação

Execute `supabase/migrations/20261216_store_reset.sql` no mesmo projeto Supabase, depois das migrações existentes. Ela é repetível e só cria a função nova, com os GRANTs explícitos.

## Validação

- `tests/storeReset.test.mjs`: roda as migrações reais em PostgreSQL (PGlite) e verifica PIN, uso único, bloqueio para gerente, as três opções de produtos, as duas de clientes, preservação de loja/equipe/turnos abertos e isolamento entre lojas.
- `tests/languageModes.test.mjs`: textos nos três modos, troca de modo durante a sessão, palavra de confirmação e opção escondida para quem não é dono.
