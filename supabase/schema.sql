-- Legato: cloud sync schema. Paste into Supabase → SQL Editor → New query → Run.
-- Safe to run again.

-- One row per song per user. "data" is the whole song (text, settings, voicing
-- edits) as JSON; "rev" is its revision, so the newest edit wins when syncing.
-- Deleted songs stay as a row with deleted = true, so the deletion reaches your
-- other devices too.
create table if not exists public.songs (
  user_id    uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  id         text        not null,
  rev        bigint      not null default 0,
  deleted    boolean     not null default false,
  data       jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

-- Row Level Security: the database itself refuses any row that isn't yours.
-- auth.uid() is the user id inside the access token sent with each request, so
-- the public API key alone can read or change nothing.
alter table public.songs enable row level security;

-- Let signed-in users reach the table through the Data API at all (the policies
-- below then limit them to their own rows). Signed-out visitors get nothing.
grant select, insert, update, delete on public.songs to authenticated;
revoke all on public.songs from anon;

drop policy if exists "read own songs" on public.songs;
drop policy if exists "add own songs" on public.songs;
drop policy if exists "change own songs" on public.songs;
drop policy if exists "remove own songs" on public.songs;

create policy "read own songs"   on public.songs for select to authenticated using ((select auth.uid()) = user_id);
create policy "add own songs"    on public.songs for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "change own songs" on public.songs for update to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "remove own songs" on public.songs for delete to authenticated using ((select auth.uid()) = user_id);

-- keep updated_at current on every change (handy when looking at the table)
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists songs_touch on public.songs;
create trigger songs_touch before update on public.songs for each row execute function public.touch_updated_at();

-- "Delete my account": removes the signed-in user; their songs go with it
-- (on delete cascade above). Runs with the owner's rights, but only ever on the
-- caller's own user id.
create or replace function public.delete_my_account() returns void
language sql security definer set search_path = '' as $$
  delete from auth.users where id = auth.uid();
$$;
revoke all on function public.delete_my_account() from public, anon;
grant execute on function public.delete_my_account() to authenticated;
