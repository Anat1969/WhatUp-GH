-- יומן וואטסאפ: טבלה אחת, הגישה רק מהשרת עם מפתח service role.
create table if not exists public.whatup_journal (
  id uuid primary key,
  message_sid text not null unique,
  received_at timestamptz not null default now(),
  from_number text not null,
  profile_name text not null default '',
  body text not null default '',
  media_urls jsonb not null default '[]'::jsonb,
  summary text not null default '',
  drafts jsonb not null default '[]'::jsonb,
  draft text not null default '',
  status text not null default 'pending'
    check (status in ('pending','sending','sent','failed','ignored')),
  reply jsonb,
  error text
);
create index if not exists whatup_journal_received_idx on public.whatup_journal (received_at desc);
alter table public.whatup_journal enable row level security;
-- בלי מדיניות: anon ו-authenticated לא רואים כלום. service role עוקף RLS.
