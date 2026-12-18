-- Rotina que dispara a leitura das agendas a cada 15 minutos.
-- O segredo é gerado dentro do banco e não aparece em lugar nenhum fora dele.
create extension if not exists pg_cron;
create extension if not exists pg_net;

create schema if not exists privado;
revoke all on schema privado from public, anon, authenticated;
create table if not exists privado.segredos (nome text primary key, valor text not null);
insert into privado.segredos (nome, valor) values ('cron', encode(extensions.gen_random_bytes(32), 'hex')) on conflict (nome) do nothing;

create or replace function public.checa_cron(s text) returns boolean
language sql stable security definer set search_path = '' as
$$ select exists (select 1 from privado.segredos where nome = 'cron' and valor = s) $$;
revoke execute on function public.checa_cron(text) from public, anon, authenticated;
grant execute on function public.checa_cron(text) to service_role;

create or replace function privado.dispara_agenda() returns void
language plpgsql security definer set search_path = '' as
$$
begin
  perform net.http_post(
    url := 'https://xcmotfbidjvkmkcyhgjn.supabase.co/functions/v1/sync-agenda',
    headers := jsonb_build_object('Content-Type','application/json','x-cron-secret',(select valor from privado.segredos where nome = 'cron')),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
end
$$;

select cron.schedule('ler-agendas', '*/15 * * * *', 'select privado.dispara_agenda()');
