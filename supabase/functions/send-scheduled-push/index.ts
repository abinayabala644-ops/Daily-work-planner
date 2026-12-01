// Supabase Edge Function: send-scheduled-push
// Schedules & dispatches Web Push notifications for due planner_days slots and personal_reminders
// even when the user's website tab / browser is closed.
//
// Required Supabase Edge Function Secrets:
//   VAPID_PUBLIC_KEY
//   VAPID_PRIVATE_KEY
//   VAPID_SUBJECT (e.g. "mailto:your-email@example.com")
//   SUPABASE_URL
//   SUPABASE_SERVICE_ROLE_KEY

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.48.0";
import webpush from "npm:web-push@3.6.7";

function getLocalDateAndMinutes(timezone: string): { dateKey: string; minutes: number } {
  const now = new Date();
  try {
    const formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: timezone || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const parts = formatter.formatToParts(now);
    const map: Record<string, string> = {};
    parts.forEach((p) => { map[p.type] = p.value; });
    const h = parseInt(map.hour || "0", 10) % 24;
    const m = parseInt(map.minute || "0", 10);
    return {
      dateKey: `${map.year}-${map.month}-${map.day}`,
      minutes: h * 60 + m,
    };
  } catch {
    const h = now.getUTCHours();
    const m = now.getUTCMinutes();
    return {
      dateKey: now.toISOString().slice(0, 10),
      minutes: h * 60 + m,
    };
  }
}

serve(async () => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const vapidPublic = Deno.env.get("VAPID_PUBLIC_KEY") || "";
  const vapidPrivate = Deno.env.get("VAPID_PRIVATE_KEY") || "";
  const vapidSubject = Deno.env.get("VAPID_SUBJECT") || "mailto:admin@dailyworkplanner.app";

  if (!supabaseUrl || !serviceRoleKey || !vapidPublic || !vapidPrivate) {
    return new Response(JSON.stringify({ error: "Missing required secrets." }), { status: 500 });
  }

  webpush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);
  const supabase = createClient(supabaseUrl, serviceRoleKey);

  // 1. Fetch active push subscriptions joined with user settings
  const { data: subs, error: subErr } = await supabase
    .from("push_subscriptions")
    .select("user_id, endpoint, subscription, timezone")
    .eq("enabled", true);

  if (subErr || !subs || subs.length === 0) {
    return new Response(JSON.stringify({ sent: 0, note: "No active push subscriptions" }), { status: 200 });
  }

  let sentCount = 0;

  for (const subRow of subs) {
    const { data: setting } = await supabase
      .from("user_reminder_settings")
      .select("push_enabled, timezone, preferred_lang")
      .eq("user_id", subRow.user_id)
      .maybeSingle();

    if (setting && setting.push_enabled === false) continue;

    const tz = (setting && setting.timezone) || subRow.timezone || "UTC";
    const { dateKey, minutes } = getLocalDateAndMinutes(tz);

    // 2. Check due personal_reminders (within a 2-minute trigger window, not yet notified)
    const { data: reminders } = await supabase
      .from("personal_reminders")
      .select("*")
      .eq("user_id", subRow.user_id)
      .eq("reminder_date", dateKey)
      .eq("status", "NONE")
      .is("notified_at", null)
      .lte("time_minutes", minutes)
      .gte("time_minutes", Math.max(0, minutes - 2));

    if (reminders && reminders.length > 0) {
      for (const rem of reminders) {
        const body = rem.custom_message || `${rem.title}${rem.client_name ? " (" + rem.client_name + ")" : ""}`;
        try {
          await webpush.sendNotification(
            subRow.subscription,
            JSON.stringify({
              title: rem.title || "Personal Reminder",
              body,
              tag: `personal-${rem.id}-${dateKey}-${rem.time_minutes}`,
              url: "./index.html",
            })
          );
          await supabase
            .from("personal_reminders")
            .update({ notified_at: new Date().toISOString() })
            .eq("user_id", subRow.user_id)
            .eq("id", rem.id);
          sentCount++;
        } catch (pushErr) {
          console.warn("WebPush send failed for personal reminder:", pushErr);
        }
      }
    }

    // 3. Check today's planner_days slots due right now (within 1 minute of start)
    const { data: dayRow } = await supabase
      .from("planner_days")
      .select("slots")
      .eq("user_id", subRow.user_id)
      .eq("day", dateKey)
      .maybeSingle();

    if (dayRow && Array.isArray(dayRow.slots)) {
      for (const slot of dayRow.slots) {
        if (!slot || slot.status === "COMPLETED" || slot.status === "CANCELLED") continue;
        if (typeof slot.start !== "number") continue;
        if (slot.start <= minutes && slot.start >= minutes - 1) {
          const title = (slot.taskText || slot.text || "Scheduled Task").trim();
          const body = slot.reminderMessage || (slot.clientName ? `${title} · ${slot.clientName}` : title);
          try {
            await webpush.sendNotification(
              subRow.subscription,
              JSON.stringify({
                title: slot.isMeeting ? `Meeting: ${title}` : `Task Reminder: ${title}`,
                body,
                tag: `slot-${dateKey}-${slot.id}-${slot.start}`,
                url: "./index.html",
              })
            );
            sentCount++;
          } catch (pushErr) {
            console.warn("WebPush send failed for slot:", pushErr);
          }
        }
      }
    }
  }

  return new Response(JSON.stringify({ sent: sentCount }), {
    headers: { "Content-Type": "application/json" },
    status: 200,
  });
});
