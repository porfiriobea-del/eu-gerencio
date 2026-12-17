# Venda fracionada e formas de venda

No **Novo Produto**, o campo "Tipo" deu lugar à pergunta **"Você vende em valores diversificados/fracionados?"** (texto do modo neutro; os modos técnico e simples têm versões próprias). Se a resposta for **Sim**, a pessoa marca como vende o item, podendo escolher mais de uma opção:

- **Unidade avulsa**
- **Pacote**
- **Fardo / Caixa**
- **Maço (para cigarro)**: transforma o item em cigarro, com preços de maço (10 carteiras), carteira, meia carteira e avulso, e estoque em carteiras.

Com **Não**, o item é vendido só por unidade. A compra do fornecedor (avulsa, pacote ou fardo) continua configurada na seção de compra, separada da venda.

## Regras

- **Só em comércio de vendas.** Em Prestação de Serviços a pergunta não aparece e o cadastro por foto ou catálogo não cria cigarros. Regra em `sectorSellsCigarettes` (`src/lib/categories.ts`), acompanhada ao vivo pelo hook `useCigaretteSales`.
- **Resposta sugerida pelo setor.** Produto novo em Mercearia e em Bar/Lanchonete começa com Sim (só unidade marcada); Loja de Variedades/Varejo e Outro começam com Não (`sectorSuggestsFractionalSales`). A categoria também sugere: Bebidas marca unidade + fardo; Cigarros marca maço + unidade.
- **Uma embalagem fechada por item.** Pacote e fardo/caixa usam a quantidade por embalagem informada na compra; marcar um desmarca o outro. Maço não combina com pacote ou fardo.
- **Unidade avulsa desmarcada:** o preço por unidade continua no cadastro como referência (lucro e preço da embalagem) e não aparece no Caixa. No cigarro, o preço do avulso é zerado.
- Sim sem nenhuma opção marcada, ou pacote/fardo com 1 unidade por embalagem, não deixa salvar.

## Onde fica gravado

O produto guarda `saleFormats` (`unidade`, `pacote`, `fardo`, `maco`). O Caixa (dono e funcionários) mostra só os botões dessas formas (`sellsUnit`, `sellsPackage` em `src/lib/productUnits.ts`). Produtos cadastrados antes continuam como estavam: unidade, mais pacote ou fardo quando a embalagem tem mais de 1 unidade.

A migração `supabase/migrations/20261216_sale_formats.sql` inclui `saleFormats` na lista de campos que o Caixa dos funcionários pode ler. Ela é repetível e não altera custos nem outros campos.

## Testes

`tests/stockEditingRegression.test.mjs` (pergunta, opções, salvamento e serviços), `tests/posCartUx.test.mjs` (botões do Caixa), `tests/permissionsDatabase.test.mjs` (leitura dos funcionários), `tests/cigaretteSector.test.mjs` (regra e sugestão por setor) e `tests/languageModes.test.mjs` (textos nos três modos).
