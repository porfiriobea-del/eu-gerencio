-- Reiniciar dados do comércio: apaga o histórico operacional e mantém o cadastro da loja.
-- Aplique depois de 20261017_team_permissions_shifts.sql, 20261021 e 20261023. Repetível.
-- Exige uma aprovação do PIN do dono com o alvo {"table":"*","id":"reset"}; a aprovação vale uma única vez.
begin;
create or replace function public.eu_reset_store_data(owner_approval text,products_mode text default 'zero',customers_mode text default 'zero')
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
 caller text:=public.eu_user_id();
 approval public.eu_delete_approvals;
 now_ms bigint:=(extract(epoch from clock_timestamp())*1000)::bigint;
 today text:=to_char(clock_timestamp() at time zone 'America/Sao_Paulo','YYYY-MM-DD');
 counts jsonb:='{}'::jsonb; n integer; entry record;
begin
 if caller is null or not exists(select 1 from public.eu_store_settings where collection_path='settings' and id=caller and owner_id=caller) then
  raise exception 'Owner required';
 end if;
 if products_mode is null or products_mode not in ('zero','keep','delete') or customers_mode is null or customers_mode not in ('zero','delete') then
  raise exception 'Invalid reset options';
 end if;
 select * into approval from public.eu_delete_approvals
  where token=owner_approval and user_id=caller and owner_id=caller and expires_at>now()
  and targets @> '[{"table":"*","id":"reset"}]'::jsonb for update;
 if not found then raise exception 'Owner PIN required';end if;
 perform pg_advisory_xact_lock(hashtextextended(caller,11));
 -- As exclusões de produtos/clientes passam pelo gatilho do PIN. A permissão ampla existe só dentro desta
 -- transação: a aprovação é apagada antes do commit e nunca fica visível para outras sessões.
 update public.eu_delete_approvals set targets=targets||'[{"table":"*","id":"*"}]'::jsonb where token=owner_approval;
 perform set_config('eu.delete_tokens',jsonb_build_array(owner_approval)::text,true);

 for entry in select * from (values ('eu_sale_items','saleItems'),('eu_sales','sales'),('eu_payments','payments'),('eu_purchases','purchases'),('eu_cash_closures','cashClosures')) t(tbl,label) loop
  execute format('delete from public.%I where owner_id=$1',entry.tbl) using caller;
  get diagnostics n=row_count; counts:=counts||jsonb_build_object(entry.label,n);
 end loop;

 -- Turnos em andamento continuam; o histórico de turnos encerrados é apagado.
 delete from public.eu_movements m where m.owner_id=caller
  and not exists(select 1 from public.eu_shifts s where s.owner_id=caller and s.status='open' and m.id='shift_start_'||s.id);
 get diagnostics n=row_count; counts:=counts||jsonb_build_object('movements',n);
 delete from public.eu_shifts where owner_id=caller and status<>'open';
 get diagnostics n=row_count; counts:=counts||jsonb_build_object('shifts',n);

 if products_mode='delete' then
  delete from public.eu_products where owner_id=caller;
 elsif products_mode='zero' then
  update public.eu_products set data=data||jsonb_build_object('stock',0,'fifoLots','[]'::jsonb,'initialStock',0,'initialStockDate',today,'pendingPriceReview',null,'updatedAt',now_ms)
   where owner_id=caller;
 else
  update public.eu_products set data=data||jsonb_build_object('initialStock',data->'stock','initialStockDate',today,'pendingPriceReview',null,'updatedAt',now_ms)
   where owner_id=caller;
 end if;
 get diagnostics n=row_count; counts:=counts||jsonb_build_object('products',n);

 if customers_mode='delete' then
  delete from public.eu_customers where owner_id=caller;
 else
  update public.eu_customers set data=(data-'debtImports'-'lastMovementAt')||jsonb_build_object('totalDebt',0,'previousDebt',0,'updatedAt',now_ms)
   where owner_id=caller;
 end if;
 get diagnostics n=row_count; counts:=counts||jsonb_build_object('customers',n);

 insert into public.eu_movements(collection_path,id,data) values('movements','store_reset_'||now_ms,jsonb_build_object(
  'ownerId',caller,'employeeId',caller,'employeeName','Proprietário','employeeRole','Administrador','type','manual_entry',
  'timestamp',now_ms,'createdAt',now_ms,'description','Dados do comércio reiniciados',
  'notes',format('Produtos: %s. Clientes: %s.',
   case products_mode when 'zero' then 'mantidos com estoque zerado' when 'keep' then 'mantidos com o estoque atual' else 'apagados' end,
   case customers_mode when 'zero' then 'mantidos com fiado zerado' else 'apagados' end)))
  on conflict do nothing;

 delete from public.eu_delete_approvals where token=owner_approval;
 perform set_config('eu.delete_tokens','[]',true);
 return counts||jsonb_build_object('productsMode',products_mode,'customersMode',customers_mode);
end $$;
revoke all on function public.eu_reset_store_data(text,text,text) from public;
grant execute on function public.eu_reset_store_data(text,text,text) to authenticated,anon;
commit;
