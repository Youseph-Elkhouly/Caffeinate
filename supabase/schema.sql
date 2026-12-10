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
