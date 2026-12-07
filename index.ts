// Supabase Edge Function: send-scheduled-push
// Security-hardened Web Push dispatcher & public VAPID key provider:
//   - GET                      -> Returns ONLY VAPID_PUBLIC_KEY (never VAPID_PRIVATE_KEY or secrets)
//   - POST { mode: "test" }    -> Strictly authenticated user JWT only; sends test push for that user only
//   - Scheduled batch POST     -> Strictly authenticated by server-side PUSH_CRON_SECRET (never open to users)
//
// Required Supabase Edge Function Secrets:
//   VAPID_PUBLIC_KEY
//   VAPID_PRIVATE_KEY
//   VAPID_SUBJECT (e.g. "mailto:your-email@example.com")
//   PUSH_CRON_SECRET (strong random server-side secret for cron scheduler calls)
//   SUPABASE_URL
//   SUPABASE_SERVICE_ROLE_KEY

import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.48.0";
import webpush from "npm:web-push@3.6.7";

const CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    });
}

// Constant-time string comparison to avoid timing leaks on cron secret verification
function timingSafeEqualString(a: string, b: string): boolean {
    if (!a || !b) return false;
    const enc = new TextEncoder();
    const aBytes = enc.encode(a);
    const bBytes = enc.encode(b);
    const maxLen = Math.max(aBytes.length, bBytes.length);
    let diff = aBytes.length ^ bBytes.length;
    for (let i = 0; i < maxLen; i++) {
        const x = i < aBytes.length ? aBytes[i] : 0;
        const y = i < bBytes.length ? bBytes[i] : 0;
        diff |= x ^ y;
    }
    return diff === 0;
}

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

function configureWebPushSafely(subject: string, publicKey: string, privateKey: string): string | null {
    const trimmedPub = publicKey.trim();
    const trimmedPriv = privateKey.trim();
    const trimmedSubj = subject.trim();
    if (!trimmedPub || !trimmedPriv || !trimmedSubj) {
        return "Incomplete server VAPID configuration.";
    }
    try {
        webpush.setVapidDetails(trimmedSubj, trimmedPub, trimmedPriv);
        return null;
    } catch {
        // Do NOT log or return key material on validation error
        return "Invalid server VAPID key or subject format. Check VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT secrets.";
    }
}

async function sendToSubscriptionsWithCleanup(
    supabase: ReturnType<typeof createClient>,
    userSubs: Array<{ user_id: string; endpoint: string; subscription: unknown }>,
    payloadJson: string
): Promise<{ delivered: number; removedExpired: number }> {
    let delivered = 0;
    let removedExpired = 0;

    for (const subRow of userSubs) {
        try {
            await webpush.sendNotification(subRow.subscription as webpush.PushSubscription, payloadJson);
            delivered++;
        } catch (pushErr: unknown) {
            const statusCode = (pushErr as { statusCode?: number })?.statusCode;
            if (statusCode === 410 || statusCode === 404) {
                // Subscription expired or revoked -> delete cleanly from push_subscriptions
                await supabase
                    .from("push_subscriptions")
                    .delete()
                    .eq("user_id", subRow.user_id)
                    .eq("endpoint", subRow.endpoint);
                removedExpired++;
            } else {
                console.warn("WebPush notification delivery failed", { statusCode: statusCode || "unknown" });
            }
        }
    }
    return { delivered, removedExpired };
}

serve(async (req: Request) => {
    if (req.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
    const vapidPublic = Deno.env.get("VAPID_PUBLIC_KEY") || "";
    const vapidPrivate = Deno.env.get("VAPID_PRIVATE_KEY") || "";
    const vapidSubject = Deno.env.get("VAPID_SUBJECT") || "mailto:admin@dailyworkplanner.app";
    const cronSecret = (Deno.env.get("PUSH_CRON_SECRET") || Deno.env.get("CRON_SECRET") || "").trim();

    // Public GET endpoint returns ONLY VAPID_PUBLIC_KEY (never VAPID_PRIVATE_KEY or cron/service secrets)
    if (req.method === "GET") {
        const trimmedPub = vapidPublic.trim();
        if (!trimmedPub) {
            return jsonResponse({ error: "VAPID_PUBLIC_KEY secret is not configured on the server." }, 500);
        }
        return jsonResponse({ publicKey: trimmedPub }, 200);
    }

    if (req.method !== "POST") {
        return jsonResponse({ error: "Method not allowed." }, 405);
    }

    if (!supabaseUrl || !serviceRoleKey || !vapidPublic || !vapidPrivate) {
        return jsonResponse({ error: "Missing required server secrets (VAPID/Supabase)." }, 500);
    }

    let reqBody: { mode?: string } = {};
    try {
        const text = await req.text();
        if (text) reqBody = JSON.parse(text);
    } catch {
        return jsonResponse({ error: "Invalid JSON request body." }, 400);
    }

    // Branch A: Authenticated per-user Test Push
    if (reqBody && reqBody.mode === "test") {
        const authHeader = req.headers.get("Authorization") || "";
        const jwt = authHeader.replace(/^Bearer\s+/i, "").trim();
        if (!jwt || jwt.startsWith("sb_publishable_")) {
            return jsonResponse({ error: "Authenticated user session token is required for test push." }, 401);
        }

        const vapidErr = configureWebPushSafely(vapidSubject, vapidPublic, vapidPrivate);
        if (vapidErr) {
            return jsonResponse({ error: vapidErr }, 500);
        }

        const supabase = createClient(supabaseUrl, serviceRoleKey);
        const { data: userData, error: userErr } = await supabase.auth.getUser(jwt);
        if (userErr || !userData?.user?.id) {
            return jsonResponse({ error: "Invalid or expired session token." }, 401);
        }

        const userId = userData.user.id;
        const { data: userSubs } = await supabase
            .from("push_subscriptions")
            .select("user_id, endpoint, subscription")
            .eq("user_id", userId)
            .eq("enabled", true);

        if (!userSubs || userSubs.length === 0) {
            return jsonResponse({ error: "No active push subscription found for your account." }, 404);
        }

        const payload = JSON.stringify({
            title: "Daily Work Planner · Test Notification",
            body: "Push notifications are active! You will be notified for scheduled tasks even if the tab is closed.",
            tag: `test-push-${Date.now()}`,
            url: "./index.html",
        });

        const res = await sendToSubscriptionsWithCleanup(supabase, userSubs, payload);
        return jsonResponse({ ok: res.delivered > 0, sent: res.delivered, removedExpired: res.removedExpired }, 200);
    }

    // Branch B: Scheduled Batch Dispatch (STRICTLY protected by server-side cron secret)
    if (!cronSecret) {
        return jsonResponse({ error: "Scheduled push endpoint misconfigured: PUSH_CRON_SECRET secret is missing." }, 500);
    }

    const providedCronHeader = (req.headers.get("x-cron-secret") || "").trim();
    const authHeader = (req.headers.get("Authorization") || "").trim();
    const bearerToken = /^Bearer\s+/i.test(authHeader) ? authHeader.replace(/^Bearer\s+/i, "").trim() : "";

    const isAuthorizedCron =
        timingSafeEqualString(providedCronHeader, cronSecret) ||
        timingSafeEqualString(bearerToken, cronSecret);

    if (!isAuthorizedCron) {
        return jsonResponse({ error: "Unauthorized: valid server cron secret required." }, 401);
    }

    const vapidErr = configureWebPushSafely(vapidSubject, vapidPublic, vapidPrivate);
    if (vapidErr) {
        return jsonResponse({ error: vapidErr }, 500);
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey);

    const { data: subs, error: subErr } = await supabase
        .from("push_subscriptions")
        .select("user_id, endpoint, subscription, timezone")
        .eq("enabled", true);

    if (subErr || !subs || subs.length === 0) {
        return jsonResponse({ sent: 0, note: "No active push subscriptions" }, 200);
    }

    const subsByUser = new Map<string, Array<{ user_id: string; endpoint: string; subscription: unknown; timezone: string }>>();
    for (const row of subs) {
        const arr = subsByUser.get(row.user_id) || [];
        arr.push(row);
        subsByUser.set(row.user_id, arr);
    }

    let sentCount = 0;
    let expiredCleaned = 0;

    for (const [userId, userSubs] of subsByUser.entries()) {
        const { data: setting } = await supabase
            .from("user_reminder_settings")
            .select("push_enabled, timezone, preferred_lang")
            .eq("user_id", userId)
            .maybeSingle();

        if (setting && setting.push_enabled === false) continue;

        const tz = (setting && setting.timezone) || userSubs[0].timezone || "UTC";
        const { dateKey, minutes } = getLocalDateAndMinutes(tz);

        // 1. Due personal_reminders (within 2-minute trigger window, not yet notified)
        const { data: reminders } = await supabase
            .from("personal_reminders")
            .select("*")
            .eq("user_id", userId)
            .eq("reminder_date", dateKey)
            .eq("status", "NONE")
            .is("notified_at", null)
            .lte("time_minutes", minutes)
            .gte("time_minutes", Math.max(0, minutes - 2));

        if (reminders && reminders.length > 0) {
            for (const rem of reminders) {
                const body = rem.custom_message || `${rem.title}${rem.client_name ? " (" + rem.client_name + ")" : ""}`;
                const payload = JSON.stringify({
                    title: rem.title || "Personal Reminder",
                    body,
                    tag: `personal-${rem.id}-${dateKey}-${rem.time_minutes}`,
                    url: "./index.html",
                });

                const res = await sendToSubscriptionsWithCleanup(supabase, userSubs, payload);
                expiredCleaned += res.removedExpired;
                if (res.delivered > 0) {
                    await supabase
                        .from("personal_reminders")
                        .update({ notified_at: new Date().toISOString() })
                        .eq("user_id", userId)
                        .eq("id", rem.id);
                    sentCount += res.delivered;
                }
            }
        }

        // 2. Due planner_days slots (deduplicated via sent_push_notifications)
        const { data: dayRow } = await supabase
            .from("planner_days")
            .select("slots")
            .eq("user_id", userId)
            .eq("day", dateKey)
            .maybeSingle();

        if (dayRow && Array.isArray(dayRow.slots)) {
            for (let idx = 0; idx < dayRow.slots.length; idx++) {
                const slot = dayRow.slots[idx];
                if (!slot || slot.status === "COMPLETED" || slot.status === "CANCELLED") continue;
                if (typeof slot.start !== "number") continue;

                const title = String(slot.taskText || slot.text || "").trim();
                if (!title) continue;

                if (slot.start <= minutes && slot.start >= minutes - 1) {
                    const slotId = String(slot.id || `slot-${idx + 1}`);
                    const notificationKey = `slot:${dateKey}:${slotId}:${slot.start}`;

                    const { data: existingLog } = await supabase
                        .from("sent_push_notifications")
                        .select("notification_key")
                        .eq("user_id", userId)
                        .eq("notification_key", notificationKey)
                        .maybeSingle();

                    if (existingLog) continue;

                    const body = slot.reminderMessage || (slot.clientName ? `${title} · ${slot.clientName}` : title);
                    const payload = JSON.stringify({
                        title: slot.isMeeting ? `Meeting: ${title}` : `Task Reminder: ${title}`,
                        body,
                        tag: `slot-${dateKey}-${slotId}-${slot.start}`,
                        url: "./index.html",
                    });

                    const res = await sendToSubscriptionsWithCleanup(supabase, userSubs, payload);
                    expiredCleaned += res.removedExpired;
                    if (res.delivered > 0) {
                        await supabase
                            .from("sent_push_notifications")
                            .upsert({
                                user_id: userId,
                                notification_key: notificationKey,
                                sent_at: new Date().toISOString(),
                            }, { onConflict: "user_id,notification_key", ignoreDuplicates: true });
                        sentCount += res.delivered;
                    }
                }
            }
        }
    }

    return jsonResponse({ sent: sentCount, expiredCleaned }, 200);
});
