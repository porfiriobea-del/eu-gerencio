-- Formas de venda escolhidas no cadastro do produto (saleFormats: unidade, pacote, fardo, maco).
-- O Caixa dos funcionários lê os produtos por uma lista fechada de campos; inclui saleFormats nessa lista.
-- Aplique depois de 20261023_fifo_costs.sql. Repetível: não altera a função se o campo já estiver liberado.
do $$
declare def text;
begin
 def:=pg_get_functiondef('public.eu_staff_read(text,text,text,text,jsonb,integer)'::regprocedure);
 if position('''saleFormats''' in def)=0 then
  if position('''promoNotes'',''createdAt''' in def)=0 then raise exception 'eu_staff_read product field list not found';end if;
  execute replace(def,'''promoNotes'',''createdAt''','''promoNotes'',''saleFormats'',''createdAt''');
 end if;
end $$;
