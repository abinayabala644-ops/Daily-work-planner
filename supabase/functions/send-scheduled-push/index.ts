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
//   SUPABASE_SECRET_KEYS (or legacy SUPABASE_SERVICE_ROLE_KEY)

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

function decodeBase64UrlToBytes(b64u: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(b64u)) return null;
  const padded = b64u.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64u.length % 4)) % 4);
  try {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function encodeBytesToBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function verifyZeroPaddedP256KeyPair(
  publicKeyB64Url: string,
  privateKeyB64Url: string
): Promise<{ paddedTo32Bytes: boolean; validP256Scalar: boolean; derivedPublicKeyMatches: boolean }> {
  const result = {
    paddedTo32Bytes: false,
    validP256Scalar: false,
    derivedPublicKeyMatches: false,
  };
  try {
    const rawPriv = decodeBase64UrlToBytes(privateKeyB64Url);
    if (!rawPriv || rawPriv.length !== 31) return result;

    const scalar32 = new Uint8Array(32);
    scalar32[0] = 0x00;
    scalar32.set(rawPriv, 1);
    result.paddedTo32Bytes = scalar32.length === 32;

    // Any 32-byte value starting with 0x00 and having a non-zero byte satisfies 1 <= d < P-256 order n
    result.validP256Scalar = scalar32.some((b) => b !== 0);
    if (!result.validP256Scalar) return result;

    const rawPub = decodeBase64UrlToBytes(publicKeyB64Url);
    if (!rawPub || rawPub.length !== 65 || rawPub[0] !== 0x04) return result;

    const jwkPrivate = {
      kty: "EC",
      crv: "P-256",
      d: encodeBytesToBase64Url(scalar32),
      x: encodeBytesToBase64Url(rawPub.subarray(1, 33)),
      y: encodeBytesToBase64Url(rawPub.subarray(33, 65)),
    };

    const privKey = await crypto.subtle.importKey(
      "jwk",
      jwkPrivate,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign"]
    );
    const pubKey = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(rawPub),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );
    const challenge = new TextEncoder().encode("vapid-keypair-check");
    const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privKey, challenge);
    result.derivedPublicKeyMatches = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      pubKey,
      sig,
      challenge
    );
    return result;
  } catch {
    return result;
  }
}

async function configureWebPushSafely(subject: string, publicKey: string, privateKey: string): Promise<string | null> {
  const trimmedPub = publicKey.trim();
  const trimmedPriv = privateKey.trim();
  const trimmedSubj = subject.trim();
  if (!trimmedPub || !trimmedPriv || !trimmedSubj) {
    return "Incomplete server VAPID configuration.";
  }
  try {
    webpush.setVapidDetails(trimmedSubj, trimmedPub, trimmedPriv);
    return null;
  } catch (err: unknown) {
    // Do NOT normalize keys, and do NOT log or return key material on validation error
    const rawMsg = err instanceof Error ? err.message : "";
    let reason = "unknown validation failure";
    if (/subject/i.test(rawMsg)) {
      if (/valid URL/i.test(rawMsg)) reason = "VAPID_SUBJECT failed URL parsing (check for quotes or whitespace)";
      else if (/https:|mailto:/i.test(rawMsg)) reason = "VAPID_SUBJECT protocol must be mailto: or https:";
      else reason = "VAPID_SUBJECT is missing or invalid";
    } else if (/public key/i.test(rawMsg)) {
      if (/URL safe Base 64/i.test(rawMsg)) reason = "VAPID_PUBLIC_KEY is not unpadded base64url (contains +, /, =, or invalid chars)";
      else if (/65 bytes/i.test(rawMsg)) reason = "VAPID_PUBLIC_KEY decoded length is not 65 bytes";
      else reason = "VAPID_PUBLIC_KEY invalid format";
    } else if (/private key/i.test(rawMsg)) {
      const charLength = trimmedPriv.length;
      const validBase64Url = /^[A-Za-z0-9_-]+$/.test(trimmedPriv);
      const decodedBytes = validBase64Url ? Math.floor((charLength * 3) / 4) : "n/a";
      const privMeta = `charLength=${charLength}, validBase64Url=${validBase64Url}, decodedBytes=${decodedBytes}`;
      if (/URL safe Base 64/i.test(rawMsg)) reason = `VAPID_PRIVATE_KEY is not unpadded base64url (${privMeta})`;
      else if (/32 bytes/i.test(rawMsg)) {
        if (charLength === 42 && validBase64Url) {
          const pairCheck = await verifyZeroPaddedP256KeyPair(trimmedPub, trimmedPriv);
          reason = `VAPID_PRIVATE_KEY decoded length is not 32 bytes (${privMeta}, paddedTo32Bytes=${pairCheck.paddedTo32Bytes}, validP256Scalar=${pairCheck.validP256Scalar}, derivedPublicKeyMatches=${pairCheck.derivedPublicKeyMatches})`;
        } else {
          reason = `VAPID_PRIVATE_KEY decoded length is not 32 bytes (${privMeta})`;
        }
      }
      else reason = `VAPID_PRIVATE_KEY invalid format (${privMeta})`;
    }
    return `Invalid server VAPID key or subject format (${reason}). Check VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT secrets.`;
  }
}

async function sendToSubscriptionsWithCleanup(
  supabase: ReturnType<typeof createClient<any>>,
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

function resolveSupabaseSecretKey(): string {
  const secretKeysRaw = (Deno.env.get("SUPABASE_SECRET_KEYS") || "").trim();
  if (secretKeysRaw) {
    try {
      const parsed = JSON.parse(secretKeysRaw) as Record<string, unknown>;
      if (parsed && typeof parsed.default === "string" && parsed.default.trim()) {
        return parsed.default.trim();
      }
    } catch {
      // Ignore malformed JSON and fall back cleanly
    }
  }
  return (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "").trim();
}

function createAdminSupabaseClient(supabaseUrl: string, secretKey: string) {
  const customFetch: typeof fetch = (input, init) => {
    if (!secretKey.startsWith("sb_secret_")) {
      return fetch(input, init);
    }
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    if (headers.get("Authorization") !== `Bearer ${secretKey}`) {
      return fetch(input, init);
    }
    headers.delete("Authorization");
    if (input instanceof Request && !init) {
      return fetch(new Request(input, { headers }));
    }
    return fetch(input, { ...init, headers });
  };
  return createClient(supabaseUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: customFetch },
  });
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
  const serviceRoleKey = resolveSupabaseSecretKey();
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

    const vapidErr = await configureWebPushSafely(vapidSubject, vapidPublic, vapidPrivate);
    if (vapidErr) {
      return jsonResponse({ error: vapidErr }, 500);
    }

    const supabase = createAdminSupabaseClient(supabaseUrl, serviceRoleKey);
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

  const vapidErr = await configureWebPushSafely(vapidSubject, vapidPublic, vapidPrivate);
  if (vapidErr) {
    return jsonResponse({ error: vapidErr }, 500);
  }

  const supabase = createAdminSupabaseClient(supabaseUrl, serviceRoleKey);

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
