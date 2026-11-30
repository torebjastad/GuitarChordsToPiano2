-- Legato: public library of arrangements. Run after schema.sql, in
-- Supabase → SQL Editor → New query → Run. Safe to run again.
--
-- An arrangement is what someone did to a song (voicings, octaves, timing,
-- transposition) plus the link to the Ultimate Guitar tab it was made on. The
-- lyrics are not stored here: whoever adds an arrangement gets the text from
-- Ultimate Guitar, and the arrangement is laid over it.
create table if not exists public.arrangements (
  id          uuid        primary key default gen_random_uuid(),
  owner       uuid        not null default auth.uid() references auth.users (id) on delete cascade,
  arranger    text        not null check (char_length(arranger) between 1 and 40),
  title       text        not null,
  artist      text        not null default '',
  song_key    text        not null,   -- normalised "artist|title": groups the versions of one song
  source_url  text        not null check (source_url ~* '^https://([a-z0-9-]+\.)?ultimate-guitar\.com/'),
  tab_id      text,                   -- which Ultimate Guitar version of the song it was made on
  chords      text[]      not null,   -- the tab's chord sequence, to check the arrangement still fits
  prefs       jsonb       not null default '{}',
  edits       jsonb       not null default '{}',
  note        text        check (note is null or char_length(note) <= 280),
  fingerprint text        not null,   -- hash of tab + settings + edits: the same arrangement twice is refused
  uses        integer     not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists arrangements_song_key on public.arrangements (song_key);
create unique index if not exists arrangements_fingerprint on public.arrangements (fingerprint);

alter table public.arrangements enable row level security;
grant select, insert, update, delete on public.arrangements to authenticated;
revoke all on public.arrangements from anon;

drop policy if exists "anyone signed in can read" on public.arrangements;
drop policy if exists "publish as yourself" on public.arrangements;
drop policy if exists "change your own" on public.arrangements;
drop policy if exists "remove your own" on public.arrangements;

-- the library is public to every signed-in user; only the arranger can change or remove theirs
create policy "anyone signed in can read" on public.arrangements for select to authenticated using (true);
create policy "publish as yourself" on public.arrangements for insert to authenticated with check ((select auth.uid()) = owner);
create policy "change your own" on public.arrangements for update to authenticated
  using ((select auth.uid()) = owner) with check ((select auth.uid()) = owner);
create policy "remove your own" on public.arrangements for delete to authenticated using ((select auth.uid()) = owner);

drop trigger if exists arrangements_touch on public.arrangements;
create trigger arrangements_touch before update on public.arrangements for each row execute function public.touch_updated_at();

-- someone added an arrangement to their songs: count it (only other people's adds count)
create or replace function public.use_arrangement(arrangement uuid) returns void
language sql security definer set search_path = '' as $$
  update public.arrangements set uses = uses + 1 where id = arrangement and owner <> auth.uid();
$$;
revoke all on function public.use_arrangement(uuid) from public, anon;
grant execute on function public.use_arrangement(uuid) to authenticated;
