-- Portal Santino: tabelas e regras de acesso.
-- Papéis: 'admin' (JV) e 'dono' (Romário) veem tudo; 'barbeiro' (Bully) vê só o que é dele.

create table public.perfis (
  id uuid primary key references auth.users on delete cascade,
  nome text not null,
  papel text not null check (papel in ('admin','dono','barbeiro')),
  barbeiro text check (barbeiro in ('R','B'))
);

create table public.agenda_eventos (
  id text primary key,
  dia date not null,
  hora time not null,
  barbeiro text not null check (barbeiro in ('R','B')),
  nome text not null,
  servico text,
  valor numeric(10,2),
  telefone text,
  manual boolean not null default false,
  atualizado_em timestamptz not null default now()
);
create index on public.agenda_eventos (dia);

create table public.clientes (
  telefone text primary key,
  nome text not null,
  status text not null,
  ultima date,
  dias int,
  frequencia int,
  visitas int,
  visitas_12m int,
  valor_ano numeric(10,2),
  barbeiros text not null,
  conferir boolean not null default false,
  novo boolean not null default false
);

create table public.clientes_acoes (
  telefone text primary key,
  chamado_em date,
  nao_chamar boolean not null default false,
  por uuid default auth.uid()
);

create table public.lancamentos (
  evento_id text primary key,
  dia date not null,
  barbeiro text not null check (barbeiro in ('R','B')),
  cliente text not null,
  telefone text,
  servico text,
  valor numeric(10,2) not null default 0,
  pagamento text check (pagamento in ('Pix','Dinheiro','Débito','Crédito','Mensal','Descontar','Faltou')),
  avulso boolean not null default false,
  hora time,
  criado_por uuid default auth.uid(),
  criado_em timestamptz not null default now()
);
create index on public.lancamentos (dia);

create table public.produtos (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  preco numeric(10,2) not null,
  custo numeric(10,2) not null default 0
);

create table public.vendas (
  id uuid primary key default gen_random_uuid(),
  dia date not null,
  produto_id uuid references public.produtos,
  nome text not null,
  qtd int not null default 1,
  preco numeric(10,2) not null,
  custo numeric(10,2) not null default 0,
  criado_por uuid default auth.uid()
);

create table public.despesas (
  id uuid primary key default gen_random_uuid(),
  dia date not null,
  categoria text not null,
  descricao text,
  valor numeric(10,2) not null,
  tipo text not null check (tipo in ('B','P')),
  criado_por uuid default auth.uid()
);

create table public.mensalistas (
  id uuid primary key default gen_random_uuid(),
  nome text not null,
  telefone text,
  barbeiro text not null check (barbeiro in ('R','B')),
  plano text,
  valor numeric(10,2) not null,
  pago_mes text
);

create table public.config (
  chave text primary key,
  valor jsonb not null
);

-- Quem é o usuário logado
create or replace function public.meu_papel() returns text
language sql stable security definer set search_path = '' as
$$ select papel from public.perfis where id = (select auth.uid()) $$;

create or replace function public.meu_barbeiro() returns text
language sql stable security definer set search_path = '' as
$$ select barbeiro from public.perfis where id = (select auth.uid()) $$;

revoke execute on function public.meu_papel(), public.meu_barbeiro() from public, anon;
grant execute on function public.meu_papel(), public.meu_barbeiro() to authenticated;

alter table public.perfis          enable row level security;
alter table public.agenda_eventos  enable row level security;
alter table public.clientes        enable row level security;
alter table public.clientes_acoes  enable row level security;
alter table public.lancamentos     enable row level security;
alter table public.produtos        enable row level security;
alter table public.vendas          enable row level security;
alter table public.despesas        enable row level security;
alter table public.mensalistas     enable row level security;
alter table public.config          enable row level security;

create policy perfil_proprio on public.perfis for select to authenticated
  using (id = (select auth.uid()) or (select public.meu_papel()) in ('admin','dono'));

-- Dono e admin: tudo
create policy gestao_tudo on public.agenda_eventos for all to authenticated using ((select public.meu_papel()) in ('admin','dono')) with check ((select public.meu_papel()) in ('admin','dono'));
create policy gestao_tudo on public.clientes       for all to authenticated using ((select public.meu_papel()) in ('admin','dono')) with check ((select public.meu_papel()) in ('admin','dono'));
create policy gestao_tudo on public.clientes_acoes for all to authenticated using ((select public.meu_papel()) in ('admin','dono')) with check ((select public.meu_papel()) in ('admin','dono'));
create policy gestao_tudo on public.lancamentos    for all to authenticated using ((select public.meu_papel()) in ('admin','dono')) with check ((select public.meu_papel()) in ('admin','dono'));
create policy gestao_tudo on public.produtos       for all to authenticated using ((select public.meu_papel()) in ('admin','dono')) with check ((select public.meu_papel()) in ('admin','dono'));
create policy gestao_tudo on public.vendas         for all to authenticated using ((select public.meu_papel()) in ('admin','dono')) with check ((select public.meu_papel()) in ('admin','dono'));
create policy gestao_tudo on public.despesas       for all to authenticated using ((select public.meu_papel()) in ('admin','dono')) with check ((select public.meu_papel()) in ('admin','dono'));
create policy gestao_tudo on public.mensalistas    for all to authenticated using ((select public.meu_papel()) in ('admin','dono')) with check ((select public.meu_papel()) in ('admin','dono'));
create policy gestao_tudo on public.config         for all to authenticated using ((select public.meu_papel()) in ('admin','dono')) with check ((select public.meu_papel()) in ('admin','dono'));

-- Barbeiro: só a agenda, os lançamentos, os clientes e os mensalistas dele. Sem despesas.
create policy barbeiro_agenda on public.agenda_eventos for select to authenticated
  using ((select public.meu_papel()) = 'barbeiro' and barbeiro = (select public.meu_barbeiro()));
create policy barbeiro_lanc on public.lancamentos for all to authenticated
  using ((select public.meu_papel()) = 'barbeiro' and barbeiro = (select public.meu_barbeiro()))
  with check ((select public.meu_papel()) = 'barbeiro' and barbeiro = (select public.meu_barbeiro()));
create policy barbeiro_clientes on public.clientes for select to authenticated
  using ((select public.meu_papel()) = 'barbeiro' and position((select public.meu_barbeiro()) in barbeiros) > 0);
create policy barbeiro_mensal on public.mensalistas for select to authenticated
  using ((select public.meu_papel()) = 'barbeiro' and barbeiro = (select public.meu_barbeiro()));
create policy barbeiro_produtos on public.produtos for select to authenticated
  using ((select public.meu_papel()) = 'barbeiro');

-- Contatos exportados do Wix e telefones confirmados para nomes marcados à mão.
create table public.contatos_wix (telefone text primary key, nome text not null, criado date, ultima date);
create table public.nomes_telefone (nome text primary key, telefone text not null, por uuid default auth.uid(), em timestamptz not null default now());
alter table public.contatos_wix enable row level security;
alter table public.nomes_telefone enable row level security;
create policy gestao_tudo on public.contatos_wix for all to authenticated using ((select public.meu_papel()) in ('admin','dono')) with check ((select public.meu_papel()) in ('admin','dono'));
create policy gestao_tudo on public.nomes_telefone for all to authenticated using ((select public.meu_papel()) in ('admin','dono')) with check ((select public.meu_papel()) in ('admin','dono'));
