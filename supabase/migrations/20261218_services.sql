-- Serviços (kind='service'): vendidos sem estoque, compras ou lotes; o custo do item é o custo do material.
-- 1) O Caixa dos funcionários passa a ler kind e serviceDurationMinutes.
-- 2) eu_staff_sale vende serviço sem baixar estoque e grava costMethod='service'.
-- Aplique depois de 20261216_sale_formats.sql. Repetível: cada troca só acontece uma vez.
do $$
declare def text;
 anchor text;
 marker text:='-- eu-service-sale';
begin
 def:=pg_get_functiondef('public.eu_staff_read(text,text,text,text,jsonb,integer)'::regprocedure);
 if position('''serviceDurationMinutes''' in def)=0 then
  if position('''saleFormats'',''createdAt''' in def)=0 then raise exception 'eu_staff_read product field list not found (apply 20261216_sale_formats.sql first)';end if;
  execute replace(def,'''saleFormats'',''createdAt''','''saleFormats'',''kind'',''serviceDurationMinutes'',''createdAt''');
 end if;

 def:=pg_get_functiondef('public.eu_staff_sale(text,text,jsonb,jsonb,text)'::regprocedure);
 if position(marker in def)=0 then
  foreach anchor in array array[
   'balance:=(round((product->>''stock'')::numeric*20)-round(units*20)*(item->>''quantity'')::numeric)/20;',
   'update public.eu_products set data=(fifo->''product'')||jsonb_build_object(''updatedAt'',now_ms) where owner_id=store_id and id=item->>''productId'';',
   '''costMethod'',''fifo'''] loop
   if (length(def)-length(replace(def,anchor,'')))/length(anchor)<>1 then raise exception 'eu_staff_sale anchor not found: %',anchor;end if;
  end loop;
  def:=replace(def,'balance:=(round((product->>''stock'')::numeric*20)-round(units*20)*(item->>''quantity'')::numeric)/20;',
   marker||E'\n if product->>''kind''=''service'' then\n  if units<>1 then raise exception ''Invalid format'';end if;\n  balance:=null;\n  fifo:=jsonb_build_object(''costKnown'',true,''allocations'',''[]''::jsonb,''totalCost'',greatest(coalesce((product->>''unitCost'')::numeric,0),0)*(item->>''quantity'')::numeric);\n else\n balance:=(round((product->>''stock'')::numeric*20)-round(units*20)*(item->>''quantity'')::numeric)/20;');
  def:=replace(def,'update public.eu_products set data=(fifo->''product'')||jsonb_build_object(''updatedAt'',now_ms) where owner_id=store_id and id=item->>''productId'';',
   'update public.eu_products set data=(fifo->''product'')||jsonb_build_object(''updatedAt'',now_ms) where owner_id=store_id and id=item->>''productId'';'||E'\n end if;');
  def:=replace(def,'''costMethod'',''fifo''','''costMethod'',case when product->>''kind''=''service'' then ''service'' else ''fifo'' end');
  execute def;
 end if;
end $$;
