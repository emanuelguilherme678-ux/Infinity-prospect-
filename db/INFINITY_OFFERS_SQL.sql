-- Infinity Prospect | Central de ofertas (v1) — APLICADO no projeto bzpqsyjsnqcsseswtsvu (migrações infinity_offers_v1 e infinity_offers_v1_tighten_grants).
-- Mantido fora de supabase/migrations para não ser reaplicado por 'supabase db push' sem revisão.
-- Depende de public.is_admin() já existente.
-- Execute no Supabase SQL Editor do projeto conectado ao site.
-- Esta tabela não cria nem altera planos: cada oferta aponta para um plan_id já existente.

create table if not exists public.infinity_offers (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(title) between 1 and 90),
  description text not null check (char_length(description) between 1 and 280),
  cta_label text not null default 'Conhecer plano' check (char_length(cta_label) between 1 and 32),
  image_url text null,
  plan_id text not null check (plan_id in ('free','basico','pro','premium')),
  audience_plan text not null default 'all' check (audience_plan in ('all','free','basico','pro','premium')),
  display_type text not null default 'card' check (display_type in ('card','toast','modal')),
  cooldown_days smallint not null default 7 check (cooldown_days between 1 and 30),
  starts_at date null,
  ends_at date null,
  is_active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint infinity_offers_date_order check (starts_at is null or ends_at is null or ends_at >= starts_at)
);

create index if not exists infinity_offers_active_created_idx
  on public.infinity_offers (is_active, created_at desc);

alter table public.infinity_offers enable row level security;

-- Clientes podem consultar somente ofertas ativas e dentro do período.
drop policy if exists "Public can read active infinity offers" on public.infinity_offers;
create policy "Public can read active infinity offers"
  on public.infinity_offers
  for select
  to anon, authenticated
  using (
    (
      is_active = true
      and (starts_at is null or starts_at <= current_date)
      and (ends_at is null or ends_at >= current_date)
    )
    or public.is_admin()
  );

-- Somente contas reconhecidas pela função administrativa existente podem gerenciar ofertas.
drop policy if exists "Admins can insert infinity offers" on public.infinity_offers;
create policy "Admins can insert infinity offers"
  on public.infinity_offers
  for insert
  to authenticated
  with check (public.is_admin());

drop policy if exists "Admins can update infinity offers" on public.infinity_offers;
create policy "Admins can update infinity offers"
  on public.infinity_offers
  for update
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists "Admins can delete infinity offers" on public.infinity_offers;
create policy "Admins can delete infinity offers"
  on public.infinity_offers
  for delete
  to authenticated
  using (public.is_admin());

-- Grants restritos: os defaults do Supabase davam a anon/authenticated todos os privilégios (inclusive TRUNCATE, que o RLS não bloqueia).
revoke all on public.infinity_offers from anon;
revoke truncate, references, trigger on public.infinity_offers from authenticated;
grant select on public.infinity_offers to anon;
grant select, insert, update, delete on public.infinity_offers to authenticated;
