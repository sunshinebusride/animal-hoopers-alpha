-- Applied to project animal-hoopers-alpha (laerbkheyfvslznnauzj) on 21 Dec as two migrations.
-- Animal Hoopers alpha: accounts and cloud saves.
-- Paste this whole file into Supabase > SQL Editor > New query, then Run. Safe to run again.
--
-- Phase 1 (this file): sign-in, profiles, cloud save of each player's account and mountain progress,
-- plus the shared tables the game already uses (card mints, duel results, god-mode mountain layout).
-- Still client-trusted: a player could edit their own coins. Phase 2 moves coins and pack opens
-- into server functions before any real money is taken.

-- Profiles: one row per signed-in player.
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text check (char_length(display_name) between 2 and 20),
  is_admin boolean not null default false,
  created_at timestamptz not null default now()
);

-- New sign-ups get a profile row automatically.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id) values (new.id) on conflict do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Is the caller an admin? (Sam's account; set by hand, see the bottom of this file.)
revoke execute on function public.handle_new_user() from public, anon, authenticated;
create schema if not exists private;
grant usage on schema private to authenticated;
create or replace function private.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false)
$$;
revoke execute on function private.is_admin() from public, anon;
grant execute on function private.is_admin() to authenticated;

-- Each player's own documents: path 'account' (coins ledger, cards, packs) and 'local' (mountain progress).
create table if not exists public.player_docs (
  user_id uuid not null references auth.users(id) on delete cascade default auth.uid(),
  path text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, path)
);

-- Shared documents: 'mints/<id>' (card serials), 'duels/<id>' (match results), 'changes/<id>' (god-mode layout).
create table if not exists public.shared_docs (
  path text primary key,
  data jsonb not null,
  owner uuid not null references auth.users(id) on delete cascade default auth.uid(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.player_docs enable row level security;
alter table public.shared_docs enable row level security;

-- Profiles: read and edit your own (not the admin flag).
drop policy if exists "own profile read" on public.profiles;
create policy "own profile read" on public.profiles for select using (id = auth.uid());
drop policy if exists "own profile edit" on public.profiles;
create policy "own profile edit" on public.profiles for update using (id = auth.uid())
  with check (id = auth.uid() and is_admin = (select p.is_admin from public.profiles p where p.id = auth.uid()));

-- Player docs: only the owner can see or change them.
drop policy if exists "own docs" on public.player_docs;
create policy "own docs" on public.player_docs for all
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Shared docs: any signed-in player can read.
drop policy if exists "shared read" on public.shared_docs;
create policy "shared read" on public.shared_docs for select to authenticated using (true);
-- Anyone signed in can add mints and duel results as themselves; only admins write 'changes/'.
drop policy if exists "shared insert" on public.shared_docs;
create policy "shared insert" on public.shared_docs for insert to authenticated
  with check (owner = auth.uid() and (path like 'mints/%' or path like 'duels/%' or private.is_admin()));
-- Update and delete: the row's owner (e.g. selling a card back to the market), or an admin.
drop policy if exists "shared update" on public.shared_docs;
create policy "shared update" on public.shared_docs for update to authenticated
  using (owner = auth.uid() or private.is_admin())
  with check ((owner = auth.uid() and path not like 'changes/%') or private.is_admin());
drop policy if exists "shared delete" on public.shared_docs;
create policy "shared delete" on public.shared_docs for delete to authenticated
  using ((owner = auth.uid() and path not like 'changes/%') or private.is_admin());

-- After Sam signs in once, run this with his email to make him admin (God profile, god mode):
-- update public.profiles set is_admin = true where id = (select id from auth.users where email = 'SAM_EMAIL_HERE');
