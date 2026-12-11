create table if not exists public.cafes (
  id bigint primary key,
  osm_id text unique not null,
  name text not null,
  lat double precision not null,
  lng double precision not null,
  address text,
  opening_hours text,
  website text,
  brand text,
  cuisine text,
  internet_access text,
  outdoor_seating text
);

create table if not exists public.votes (
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  cafe_id bigint not null references public.cafes on delete cascade,
  tags text[] not null default '{}',
  created_at timestamptz not null default now(),
  primary key (user_id, cafe_id)
);

create table if not exists public.cafe_videos (
  id bigint generated always as identity primary key,
  cafe_id bigint not null references public.cafes on delete cascade,
  tiktok_id text not null,
  added_by uuid default auth.uid() references auth.users on delete set null,
  created_at timestamptz not null default now(),
  unique (cafe_id, tiktok_id)
);

create or replace view public.cafe_scores with (security_invoker = on) as
select c.id as cafe_id,
       count(v.*)::int as votes,
       count(v.*) filter (where v.created_at > now() - interval '24 hours')::int as votes_24h,
       count(v.*) filter (where 'laptop' = any(v.tags))::int as laptop,
       count(v.*) filter (where 'business' = any(v.tags))::int as business,
       count(v.*) filter (where 'quiet' = any(v.tags))::int as quiet,
       count(v.*) filter (where 'date' = any(v.tags))::int as date
from public.cafes c join public.votes v on v.cafe_id = c.id
group by c.id;

alter table public.cafes enable row level security;
alter table public.votes enable row level security;
alter table public.cafe_videos enable row level security;

drop policy if exists "cafes readable" on public.cafes;
create policy "cafes readable" on public.cafes for select using (true);

drop policy if exists "votes readable" on public.votes;
create policy "votes readable" on public.votes for select using (true);
drop policy if exists "vote as yourself" on public.votes;
create policy "vote as yourself" on public.votes for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "retag own vote" on public.votes;
create policy "retag own vote" on public.votes for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
drop policy if exists "unvote own" on public.votes;
create policy "unvote own" on public.votes for delete to authenticated using (user_id = auth.uid());

drop policy if exists "videos readable" on public.cafe_videos;
create policy "videos readable" on public.cafe_videos for select using (true);
drop policy if exists "add videos" on public.cafe_videos;
create policy "add videos" on public.cafe_videos for insert to authenticated with check (added_by = auth.uid());

grant select on public.cafe_scores to anon, authenticated;

do $$ begin
  alter publication supabase_realtime add table public.votes;
exception when duplicate_object then null; end $$;
do $$ begin
  alter publication supabase_realtime add table public.cafe_videos;
exception when duplicate_object then null; end $$;

-- Canada-wide: each cafe knows its city, the app loads cafes by area, and name search runs in the database.
alter table public.cafes add column if not exists city text;
alter table public.cafes add column if not exists province text;
create index if not exists cafes_lat_lng on public.cafes (lat, lng);
create extension if not exists pg_trgm with schema extensions;
create index if not exists cafes_name_trgm on public.cafes using gin (name extensions.gin_trgm_ops);

-- Name search, closest first. Used by the search box, which can find a cafe anywhere in Canada.
drop function if exists public.search_cafes(text, double precision, double precision);
create or replace function public.search_cafes(q text, at_lat double precision, at_lng double precision)
returns setof public.cafes
language sql stable
set search_path = public, extensions
as $$
  select c.* from public.cafes c
  where c.name ilike '%' || q || '%'
  order by (c.lat - at_lat) ^ 2 + ((c.lng - at_lng) * cos(radians(at_lat))) ^ 2
  limit 15;
$$;
grant execute on function public.search_cafes(text, double precision, double precision) to anon, authenticated;

-- What kind of place it is: coffee (cafes and coffee shops) or bakery, brunch, bubble_tea, juice, tea, dessert,
-- donut, bagel: places you can get a coffee that aren't coffee shops first.
alter table public.cafes add column if not exists category text not null default 'coffee';

-- Where a cafe's opening_hours came from: null for OpenStreetMap, 'website' for the cafe's own site.
alter table public.cafes add column if not exists hours_source text;

-- Everyone who has opened Caffeinate: each browser gets an anonymous account on its first visit, so this is the
-- number of accounts. Returns only the count; auth.users itself stays private.
create or replace function public.user_count()
returns bigint
language sql stable security definer
set search_path = ''
as $$ select count(*) from auth.users $$;
revoke all on function public.user_count() from public;
grant execute on function public.user_count() to anon, authenticated;
