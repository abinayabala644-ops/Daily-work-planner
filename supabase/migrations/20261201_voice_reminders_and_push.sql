-- Daily Work Planner: Voice Reminder Settings, Personal Reminders & Web Push Subscriptions
-- Run this migration in your Supabase SQL Editor to enable server-side persistence and closed-browser Push Notifications.

-- 1. User Reminder Settings
create table if not exists public.user_reminder_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  voice_enabled boolean not null default true,
  push_enabled boolean not null default false,
  preferred_lang text not null default 'en' check (preferred_lang in ('en', 'ta')),
  timezone text not null default 'UTC',
  updated_at timestamptz not null default now()
);

alter table public.user_reminder_settings enable row level security;

create policy "Users manage own reminder settings"
  on public.user_reminder_settings
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 2. Personal Voice & Scheduled Reminders
create table if not exists public.personal_reminders (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  activity_type text not null default 'personal',
  title text not null,
  reminder_date text not null, -- YYYY-MM-DD in user's local date
  time_minutes integer not null check (time_minutes >= 0 and time_minutes <= 1440),
  client_name text not null default '',
  details text not null default '',
  custom_message text not null default '',
  lang text not null default 'en' check (lang in ('en', 'ta')),
  status text not null default 'NONE' check (status in ('NONE', 'COMPLETED', 'CANCELLED')),
  snoozed_until bigint,
  notified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create index if not exists idx_personal_reminders_user_date
  on public.personal_reminders (user_id, reminder_date);

alter table public.personal_reminders enable row level security;

create policy "Users manage own personal reminders"
  on public.personal_reminders
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 3. Web Push Subscriptions (for closed-browser notifications)
create table if not exists public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null,
  subscription jsonb not null,
  timezone text not null default 'UTC',
  enabled boolean not null default true,
  updated_at timestamptz not null default now(),
  unique (user_id, endpoint)
);

alter table public.push_subscriptions enable row level security;

create policy "Users manage own push subscriptions"
  on public.push_subscriptions
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 4. Server-Side Deduplication Log for Scheduled Task Push Notifications
create table if not exists public.sent_push_notifications (
  user_id uuid not null references auth.users(id) on delete cascade,
  notification_key text not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, notification_key)
);

create index if not exists idx_sent_push_sent_at
  on public.sent_push_notifications (sent_at);

alter table public.sent_push_notifications enable row level security;

create policy "Users read own sent push log"
  on public.sent_push_notifications
  for select
  using (auth.uid() = user_id);
