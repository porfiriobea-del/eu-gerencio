# Serviços (Prestação de Serviços)

Em comércios do setor **Prestação de Serviços** (salão, barbearia, manicure, estética, reparos), o cadastro de um item novo começa com **"O que você vai cadastrar?"** e duas opções. **Serviço** é a escolha padrão. **Produto para revenda** serve para itens como esmalte e shampoo, que continuam com compra, estoque e reposição como em qualquer loja. A pergunta de venda fracionada continua fora desses comércios.

## O serviço

O cadastro de um serviço tem nome, categoria, foto opcional, preço, **custo do material por atendimento** (opcional, usado no lucro) e **duração do atendimento** em minutos (opcional, de 1 a 1440). O formulário mostra o lucro por atendimento. Não aparecem forma de compra, embalagem, estoque inicial, estoque mínimo e máximo, validade nem promoção.

O produto é gravado com `kind: 'service'` e `serviceDurationMinutes`. O estoque fica em 0, sem lotes, com `unitsPerPackage: 1` e `saleFormats: ['unidade']`. O tipo (serviço ou produto) é escolhido só no cadastro: ao editar, ele não muda, para não misturar estoque e lotes já registrados.

## Onde o serviço se comporta diferente

- **Caixa:** o serviço aparece sempre, mesmo com estoque 0, com "Serviço · 45 min", e pode ser vendido em qualquer quantidade. A venda não baixa estoque. O item vendido grava `costMethod: 'service'` e o custo do material como custo do item. Cancelar a venda não devolve nada ao estoque.
- **Funcionários:** a migração `supabase/migrations/20261218_services.sql` libera `kind` e `serviceDurationMinutes` para o Caixa da equipe e ensina `eu_staff_sale` a vender serviço sem estoque nem lotes. A migração é repetível e só troca trechos exatos da função; se algum trecho não for encontrado, ela para sem alterar nada.
- **Estoque:** cartões, tabela e lista do celular mostram "Serviço" no lugar da quantidade, sem botões de entrada ou saída e sem alertas de reposição.
- **Fora de estoque e compras:** serviços ficam fora de Compras, das sugestões de reposição, do painel de estoque baixo, da análise de estoque do relatório e das planilhas de estoque exportadas.
- **Custo:** mudar o custo do material não abre a revisão de preço que os produtos têm.

## Testes

`tests/stockEditingRegression.test.mjs` (cadastro de serviço e de produto em loja de serviços, validações e edição), `tests/posCartUx.test.mjs` (serviço no Caixa), `tests/cloudStore.test.mjs` (venda e cancelamento pelo dono), `tests/permissionsDatabase.test.mjs` (venda pelo funcionário no banco), `tests/cigaretteSector.test.mjs` (estoque, reposição e carrinho ignoram serviço) e `tests/languageModes.test.mjs` (textos nos três modos).
