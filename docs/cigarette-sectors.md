# Venda fracionada de cigarro por tipo de comércio

O tipo de produto **Cigarro (venda fracionada/maço)** só faz sentido para quem vende produtos de consumo. A regra fica em `sectorSellsCigarettes` (`src/lib/categories.ts`) e as telas usam o hook `useCigaretteSales`, que acompanha a troca de setor na hora (nuvem ou Ajustes).

| Setor | Venda fracionada de cigarro |
| --- | --- |
| Comércio de Venda / Mercearia | Sim |
| Bar, Lanchonete ou Restaurante | Sim |
| Outro Setor de Atuação | Sim |
| Prestação de Serviços | Não |
| Loja de Variedades / Varejo | Não |

Nos setores sem venda fracionada, o cadastro manual, o cadastro por foto (IA) e a importação de catálogo não oferecem o tipo cigarro, e escolher uma categoria com "cigarro" no nome não troca o tipo sozinho. Itens que a IA reconhecer como cigarro entram como produto comum, para revisão. O guia do app troca as dicas de cigarro por dicas gerais.

Produtos já cadastrados como cigarro continuam funcionando em qualquer setor: o formulário mantém o tipo e os preços por formato, e Caixa, Compras e Estoque seguem iguais. Assim, mudar o setor em Ajustes nunca altera dados já gravados.

Testes: `tests/cigaretteSector.test.mjs`, `tests/stockEditingRegression.test.mjs` e `tests/navigationCatalogUx.test.mjs`.
