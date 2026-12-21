-- Server-side economy (phase 2). Players cannot write these tables: no RLS policies, so only the
-- service role (used by the 'econ' Edge Function) reads and writes them. All changes go through
-- econ_tx / econ_mint / econ_reset, which run as single transactions.

create table if not exists public.econ_catalog (id int primary key, data jsonb not null, updated_at timestamptz not null default now());

create table if not exists public.econ_wallets (
  user_id uuid not null references auth.users(id) on delete cascade,
  prof text not null check (prof in ('main','god')),
  balance bigint not null default 0 check (balance >= 0),
  primary key (user_id, prof)
);

create table if not exists public.econ_ledger (
  id bigserial primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  prof text not null,
  ref text not null,
  kind text not null,
  amount bigint not null,
  note text,
  at timestamptz not null default now(),
  unique (user_id, prof, ref)
);

create table if not exists public.econ_inventory (
  user_id uuid not null references auth.users(id) on delete cascade,
  prof text not null,
  kind text not null check (kind in ('pack','coach')),
  key text not null,
  qty int not null check (qty >= 0),
  primary key (user_id, prof, kind, key)
);

create table if not exists public.econ_mints (
  id text primary key,
  card text not null,
  stars int not null,
  boosted boolean not null default false,
  frame text,
  owner uuid references auth.users(id) on delete set null,
  prof text,
  status text not null default 'owned' check (status in ('owned','sold','wiped')),
  source text,
  at timestamptz not null default now(),
  changed_at timestamptz
);
create index if not exists econ_mints_owner on public.econ_mints (owner, prof) where status = 'owned';

create table if not exists public.econ_offers (
  user_id uuid not null references auth.users(id) on delete cascade,
  prof text not null,
  pack text not null,
  ids text[] not null,
  primary key (user_id, prof, pack)
);

alter table public.econ_catalog enable row level security;
alter table public.econ_wallets enable row level security;
alter table public.econ_ledger enable row level security;
alter table public.econ_inventory enable row level security;
alter table public.econ_mints enable row level security;
alter table public.econ_offers enable row level security;

-- One atomic change: a ledger line (unique ref = claim once), a balance change that may not go
-- below zero, inventory deltas that may not go below zero, and optionally cards sold.
create or replace function public.econ_tx(p_uid uuid, p_prof text, p_ref text, p_kind text, p_amount bigint,
  p_note text, p_inv jsonb default '[]'::jsonb, p_sell text[] default null)
returns bigint language plpgsql security definer set search_path = public, extensions as $$
declare v_bal bigint; it jsonb; n int;
begin
  begin
    insert into econ_ledger (user_id, prof, ref, kind, amount, note)
    values (p_uid, p_prof, coalesce(p_ref, p_kind || ':' || gen_random_uuid()), p_kind, p_amount, p_note);
  exception when unique_violation then
    raise exception 'already_claimed' using errcode = 'P0001';
  end;
  insert into econ_wallets (user_id, prof, balance) values (p_uid, p_prof, 0) on conflict do nothing;
  begin
    update econ_wallets set balance = balance + p_amount where user_id = p_uid and prof = p_prof returning balance into v_bal;
  exception when check_violation then
    raise exception 'not_enough_coins' using errcode = 'P0001';
  end;
  for it in select * from jsonb_array_elements(coalesce(p_inv, '[]'::jsonb)) loop
    if (it->>'delta')::int >= 0 then
      insert into econ_inventory (user_id, prof, kind, key, qty) values (p_uid, p_prof, it->>'kind', it->>'key', (it->>'delta')::int)
      on conflict (user_id, prof, kind, key) do update set qty = econ_inventory.qty + excluded.qty;
    else
      update econ_inventory set qty = qty + (it->>'delta')::int
      where user_id = p_uid and prof = p_prof and kind = it->>'kind' and key = it->>'key' and qty + (it->>'delta')::int >= 0;
      get diagnostics n = row_count;
      if n = 0 then raise exception 'missing_item' using errcode = 'P0001'; end if;
      delete from econ_inventory where user_id = p_uid and prof = p_prof and qty = 0;
    end if;
  end loop;
  if p_sell is not null then
    update econ_mints set status = 'sold', changed_at = now()
    where id = any(p_sell) and owner = p_uid and prof = p_prof and status = 'owned';
    get diagnostics n = row_count;
    if n <> cardinality(p_sell) then raise exception 'card_not_owned' using errcode = 'P0001'; end if;
  end if;
  return v_bal;
end $$;

-- Mint cards with server-made IDs (HD-XXXX-XXXX, Crockford base32, unique).
create or replace function public.econ_mint(p_uid uuid, p_prof text, p_cards jsonb, p_source text)
returns setof econ_mints language plpgsql security definer set search_path = public, extensions as $$
declare c jsonb; v_id text; b bytea; n numeric; s text; i int; a text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; r econ_mints;
begin
  for c in select * from jsonb_array_elements(p_cards) loop
    loop
      b := gen_random_bytes(5); n := 0;
      for i in 0..4 loop n := n * 256 + get_byte(b, i); end loop;
      s := '';
      for i in 1..8 loop s := substr(a, (mod(n, 32))::int + 1, 1) || s; n := floor(n / 32); end loop;
      v_id := 'HD-' || substr(s, 1, 4) || '-' || substr(s, 5, 4);
      begin
        insert into econ_mints (id, card, stars, boosted, frame, owner, prof, source)
        values (v_id, c->>'card', (c->>'stars')::int, coalesce((c->>'boosted')::boolean, false), c->>'frame', p_uid, p_prof, p_source)
        returning * into r;
        exit;
      exception when unique_violation then
      end;
    end loop;
    return next r;
  end loop;
end $$;

-- Start a profile again: wipe its coins, items, offers and cards (card IDs stay reserved).
create or replace function public.econ_reset(p_uid uuid, p_prof text)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  delete from econ_ledger where user_id = p_uid and prof = p_prof;
  delete from econ_inventory where user_id = p_uid and prof = p_prof;
  delete from econ_offers where user_id = p_uid and prof = p_prof;
  delete from econ_wallets where user_id = p_uid and prof = p_prof;
  update econ_mints set status = 'wiped', changed_at = now() where owner = p_uid and prof = p_prof and status = 'owned';
end $$;

revoke execute on function public.econ_tx(uuid, text, text, text, bigint, text, jsonb, text[]) from public, anon, authenticated;
revoke execute on function public.econ_mint(uuid, text, jsonb, text) from public, anon, authenticated;
revoke execute on function public.econ_reset(uuid, text) from public, anon, authenticated;
grant execute on function public.econ_tx(uuid, text, text, text, bigint, text, jsonb, text[]) to service_role;
grant execute on function public.econ_mint(uuid, text, jsonb, text) to service_role;
grant execute on function public.econ_reset(uuid, text) to service_role;
