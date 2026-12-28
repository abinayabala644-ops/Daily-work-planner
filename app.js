/**
 * Daily Work Planner - Pure Vanilla JavaScript Implementation
 *
 * Rules:
 * - Plans are saved in the Supabase table "planner_days" (user_id, day, start_min, end_min, slots).
 * - Fallback to localStorage under "dailyPlanner:<userId>" when offline or unconfigured.
 * - Always opens on Settings page on every visit with TODAY selected, or Summary if today has saved slots.
 * - Times stored as minutes since midnight; single 12-hour AM/PM formatting helper.
 * - Slot start time is never stored (derived sequentially from day.startMinutes).
 * - Slots 1 to N: NO checkbox and NO Completed / Not Completed buttons on ANY slot page.
 * - The LAST slot (ending at day.endMinutes) has Next open the Summary page.
 * - DAILY WORK SUMMARY PAGE:
 *     1. Title "Daily Work Summary" with formatted date, day range, and slot count.
 *     2. Organized list of ALL slots in time order (each card has ✓ Completed and ✗ Not Completed buttons).
 *     3. Unfinished plan banner ("This plan is not finished." + "Continue planning" button) if incomplete.
 *     4. Result card at the very end when all slots completed AND plan is finished; otherwise small hint line.
 *     5. Existing buttons: Back, Start New Day (clears only the selected date).
 * - Multi-day support:
 *     - Yesterday, Today, Tomorrow quick buttons on first page.
 *     - Monthly calendar native dialog with full completion status indicators:
 *       Fully completed (green ✓), Partly completed (amber –), Not completed (red ✗), Planned unmarked (outline circle).
 *     - Per-date schedules stored under state.days["YYYY-MM-DD"].
 */

(function () {
  'use strict';

  const MIN_WORK_TIME = 9 * 60;  // 540 (9:00 AM)
  const MAX_WORK_TIME = 18 * 60; // 1080 (6:00 PM)
  const MIN_SLOT_DURATION = 5;

  let currentUserId = "anonymous";
  let currentUserEmail = "";
  let storageKey = "dailyPlanner:anonymous";

  // Safe ISO timestamp generator without using Date.prototype.toISOString directly for dates
  function getIsoTimestamp(d = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    const padMs = (n) => String(n).padStart(3, '0');
    return d.getUTCFullYear() + '-' +
      pad(d.getUTCMonth() + 1) + '-' +
      pad(d.getUTCDate()) + 'T' +
      pad(d.getUTCHours()) + ':' +
      pad(d.getUTCMinutes()) + ':' +
      pad(d.getUTCSeconds()) + '.' +
      padMs(d.getUTCMilliseconds()) + 'Z';
  }

  // --- LOCAL DATE HELPERS (Never use toISOString to avoid UTC shift bugs) ---
  function getLocalDateKey(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function parseLocalDateKey(dateKey) {
    const parts = dateKey.split('-');
    return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10));
  }

  function addDays(dateObj, days) {
    const res = new Date(dateObj.getFullYear(), dateObj.getMonth(), dateObj.getDate());
    res.setDate(res.getDate() + days);
    return res;
  }

  function formatFullDisplayDate(dateObj) {
    const days = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    return `${days[dateObj.getDay()]}, ${dateObj.getDate()} ${months[dateObj.getMonth()]} ${dateObj.getFullYear()}`;
  }

  function formatShortDisplayDate(dateObj) {
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return `${days[dateObj.getDay()]}, ${dateObj.getDate()} ${months[dateObj.getMonth()]} ${dateObj.getFullYear()}`;
  }

  function formatMonthTitle(year, monthIndex) {
    const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    return `${months[monthIndex]} ${year}`;
  }

  // --- STATE ---
  let state = {
    lastTimes: {
      startMinutes: MIN_WORK_TIME,
      endMinutes: MAX_WORK_TIME,
    },
    days: {}, // keyed by "YYYY-MM-DD"
  };

  // Runtime date selection (always starts at TODAY on load)
  const todayDate = new Date();
  let selectedDateKey = getLocalDateKey(todayDate);

  // Calendar modal viewing month/year
  let calendarViewYear = todayDate.getFullYear();
  let calendarViewMonth = todayDate.getMonth();

  let currentSlotIndex = 0;
  let unconfirmedSettingsChange = null;
  let durationChangeConfirm = null;
  let textSaveDebounceTimer = null;

  // DOM Views
  const views = {
    home: document.getElementById('view-home'),
    upcomingSchedule: document.getElementById('view-upcoming-schedule'), // Page A
    upcomingEventDetails: document.getElementById('view-upcoming-event-details'), // Page C
    prevSummary: document.getElementById('view-prev-summary'),
    upcomingDateSummary: document.getElementById('view-upcoming-date-summary'),
    weekReview: document.getElementById('view-week-review'), // My Week Review
    settings: document.getElementById('view-settings'),
    slot: document.getElementById('view-slot'),
    summary: document.getElementById('view-summary'),
  };

  // Top Bar Navigation Elements
  const btnTopDaySchedule = document.getElementById('btn-top-day-schedule');
  const brandLogoBtn = document.getElementById('brand-logo-btn');

  // My Week Review Elements
  const btnActivityWeekReview = document.getElementById('btn-activity-week-review');
  const weekReviewContent = document.getElementById('week-review-content');

  // Previous Work Summary Screen Elements
  const prevSummaryNextBtn = document.getElementById('prev-summary-next-btn');
  const prevSummaryContent = document.getElementById('prev-summary-content');

  // Upcoming Work Date Summary Screen Elements
  const upcomingDateSummaryBackBtn = document.getElementById('upcoming-date-summary-back-btn');
  const upcomingDateSummaryTitle = document.getElementById('upcoming-date-summary-title');
  const upcomingDateSummarySubtitle = document.getElementById('upcoming-date-summary-subtitle');
  const upcomingDateSummaryContent = document.getElementById('upcoming-date-summary-content');

  // Home Page Elements
  const btnDayScheduleCta = document.getElementById('btn-day-schedule-cta');
  const btnDayScheduleCtaLabel = document.getElementById('btn-day-schedule-cta-label');
  const btnDayScheduleCtaIcon = document.getElementById('btn-day-schedule-cta-icon');
  const homeProverbIcon = document.getElementById('home-proverb-icon');
  const homeDailyProverb = document.getElementById('home-daily-proverb');
  const homeDailyEmoji = document.getElementById('home-daily-emoji');
  const btnActivityPrev = document.getElementById('btn-activity-prev');
  const btnActivityToday = document.getElementById('btn-activity-today');
  const btnActivityUpcoming = document.getElementById('btn-activity-upcoming');
  const homeUnfinishedBanner = document.getElementById('home-unfinished-banner');
  const homeUnfinishedDetails = document.getElementById('home-unfinished-details');
  const homeUnfinishedContinueBtn = document.getElementById('home-unfinished-continue-btn');
  const homeTodayProgressCard = document.getElementById('home-today-progress-card');
  const homeTodayProgressContent = document.getElementById('home-today-progress-content');

  // In-app Reminder Banner Elements
  const appReminderBanner = document.getElementById('app-reminder-banner');
  const reminderBannerTask = document.getElementById('reminder-banner-task');
  const reminderBannerTiming = document.getElementById('reminder-banner-timing');
  const reminderDismissBtn = document.getElementById('reminder-dismiss-btn');

  // First Page Navigation Elements
  const btnYesterday = document.getElementById('btn-yesterday');
  const btnToday = document.getElementById('btn-today');
  const btnTomorrow = document.getElementById('btn-tomorrow');
  const selectedDateText = document.getElementById('selected-date-text');
  const calendarToggleBtn = document.getElementById('calendar-toggle-btn');

  // Settings Elements
  const startInput = document.getElementById('starting-time-input');
  const endInput = document.getElementById('ending-time-input');
  const settingsNextBtn = document.getElementById('settings-next-btn');
  const errorStartTime = document.getElementById('error-start-time');
  const errorEndTime = document.getElementById('error-end-time');

  // Slot Elements
  const slotBackBtn = document.getElementById('slot-back-btn');
  const slotBadge = document.getElementById('slot-badge');
  const slotDateDisplay = document.getElementById('slot-date-display');
  const slotLegacyNotice = document.getElementById('slot-legacy-notice');
  const slotStartDisplay = document.getElementById('slot-start-display');
  const slotStartHint = document.getElementById('slot-start-hint');
  const slotEndSelect = document.getElementById('slot-end-select');
  const slotRulesMessage = document.getElementById('slot-rules-message');
  const slotReminderBellBtn = document.getElementById('slot-reminder-bell-btn');
  const slotReminderBellLabel = document.getElementById('slot-reminder-bell-label');
  const slotTaskInput = document.getElementById('slot-task-input');
  const slotNextBtn = document.getElementById('slot-next-btn');
  const slotEndLastHint = document.getElementById('slot-end-last-hint');

  // Summary Elements
  const summaryHeaderTitle = document.getElementById('summary-header-title');
  const summaryHeaderSubtitle = document.getElementById('summary-header-subtitle');
  const summaryUnfinishedBanner = document.getElementById('summary-unfinished-banner');
  const summaryContinuePlanningBtn = document.getElementById('summary-continue-planning-btn');
  const summaryEmptyState = document.getElementById('summary-empty-state');
  const summaryEmptyMessage = document.getElementById('summary-empty-message');
  const summaryPlanThisDayBtn = document.getElementById('summary-plan-this-day-btn');
  const summaryCalendarToggleBtn = document.getElementById('summary-calendar-toggle-btn');
  const summaryBackBtn = document.getElementById('summary-back-btn');
  const summaryUpcomingBtn = document.getElementById('summary-upcoming-btn');
  const summaryEditTimesBtn = document.getElementById('summary-edit-times-btn');
  const summarySlotsList = document.getElementById('summary-slots-list');
  const summaryResultArea = document.getElementById('summary-result-area');
  const summaryFinishMessage = document.getElementById('summary-finish-message');
  const summarySaveSection = document.getElementById('summary-save-section');
  const summarySaveMessage = document.getElementById('summary-save-message');
  const summarySaveHint = document.getElementById('summary-save-hint');
  const summarySaveBtn = document.getElementById('summary-save-btn');
  const summaryNextBtn = document.getElementById('summary-next-btn');

  // Edit Slot Dialog Elements
  const summaryEditSlotDialog = document.getElementById('summary-edit-slot-dialog');
  const summaryEditDialogTitle = document.getElementById('summary-edit-dialog-title');
  const summaryEditStartInput = document.getElementById('summary-edit-start-input');
  const summaryEditEndInput = document.getElementById('summary-edit-end-input');
  const summaryEditTaskInput = document.getElementById('summary-edit-task-input');
  const summaryEditStartError = document.getElementById('summary-edit-start-error');
  const summaryEditEndError = document.getElementById('summary-edit-end-error');
  const summaryEditDialogSaveBtn = document.getElementById('summary-edit-dialog-save-btn');
  const summaryEditDialogCancelBtn = document.getElementById('summary-edit-dialog-cancel-btn');
  const summaryEditDialogCloseBtn = document.getElementById('summary-edit-dialog-close-btn');

  let currentEditingSlotIndex = null;
  let currentEditingDateKey = null;

  // Calendar Dialog Elements
  const calendarDialog = document.getElementById('calendar-dialog');
  const calendarMonthTitle = document.getElementById('calendar-month-title');
  const calendarPrevMonthBtn = document.getElementById('calendar-prev-month-btn');
  const calendarNextMonthBtn = document.getElementById('calendar-next-month-btn');
  const calendarCloseBtn = document.getElementById('calendar-close-btn');
  const calendarDaysGrid = document.getElementById('calendar-days-grid');

  // Conflict Confirm Dialog Elements
  const conflictConfirmDialog = document.getElementById('conflict-confirm-dialog');
  const conflictConfirmMessage = document.getElementById('conflict-confirm-message');
  const conflictKeepBtn = document.getElementById('conflict-keep-btn');
  const conflictCancelBtn = document.getElementById('conflict-cancel-btn');
  let pendingConflictData = null;

  // Existing Slot Conflict Warning Dialog Elements
  const slotOverlapWarningDialog = document.getElementById('slot-overlap-warning-dialog');
  const slotOverlapWarningMessage = document.getElementById('slot-overlap-warning-message');
  const slotOverlapExistingLine = document.getElementById('slot-overlap-existing-line');
  const slotOverlapNewLine = document.getElementById('slot-overlap-new-line');
  const slotOverlapOptCancelExistingBtn = document.getElementById('slot-overlap-opt-cancel-existing-btn');
  const slotOverlapOptKeepBothBtn = document.getElementById('slot-overlap-opt-keep-both-btn');
  const slotOverlapOptCancelNewBtn = document.getElementById('slot-overlap-opt-cancel-new-btn');
  let pendingSlotOverlapContext = null;
  let renderedSlotSnapshot = null;

  // Other Dialogs
  const settingsConfirmDialog = document.getElementById('settings-confirm-dialog');
  const settingsDialogCancel = document.getElementById('settings-dialog-cancel');
  const settingsAffectedTitle = document.getElementById('settings-affected-title');
  const settingsAffectedDesc = document.getElementById('settings-affected-desc');
  const settingsAffectedSlotsList = document.getElementById('settings-affected-slots-list');
  const settingsRemoveConfirmBox = document.getElementById('settings-remove-confirm-box');
  const settingsRemoveConfirmText = document.getElementById('settings-remove-confirm-text');
  const settingsRemoveConfirmBackBtn = document.getElementById('settings-remove-confirm-back-btn');
  const settingsRemoveConfirmYesBtn = document.getElementById('settings-remove-confirm-yes-btn');
  const settingsAffectedKeepBtn = document.getElementById('settings-affected-keep-btn');
  const settingsAffectedEditBtn = document.getElementById('settings-affected-edit-btn');
  const settingsAffectedRemoveBtn = document.getElementById('settings-affected-remove-btn');
  let pendingTimeChangeAffected = null;
  let pendingAffectedSlotEditContext = null;

  const durationConfirmDialog = document.getElementById('duration-confirm-dialog');
  const durationDialogCancel = document.getElementById('duration-dialog-cancel');
  const durationDialogContinue = document.getElementById('duration-dialog-continue');

  // Work Detail Dialog Elements
  const workDetailDialog = document.getElementById('work-detail-dialog');
  const detailDateVal = document.getElementById('detail-date-val');
  const detailTaskVal = document.getElementById('detail-task-val');
  const detailTimeVal = document.getElementById('detail-time-val');
  const detailStatusVal = document.getElementById('detail-status-val');
  const detailMarkRow = document.getElementById('detail-mark-row');
  const detailMarkVal = document.getElementById('detail-mark-val');
  const workDetailCloseBtn = document.getElementById('work-detail-close-btn');

  // Upcoming Schedule Pages Elements
  // Page A
  const upcomingAddScheduleBtn = document.getElementById('upcoming-add-schedule-btn');
  const upcomingDatesContainer = document.getElementById('upcoming-dates-container');

  // Page C
  const upcomingEventDetailsBackBtn = document.getElementById('upcoming-event-details-back-btn');
  const upcomingEventDetailsTitle = document.getElementById('upcoming-event-details-title');
  const upcomingEventDetailsContent = document.getElementById('upcoming-event-details-content');

  // Log out button
  const btnLogout = document.getElementById('btn-logout');

  // Top buttons
  const btnTopDailySummary = document.getElementById('btn-top-daily-summary');
  const btnTopChangePassword = document.getElementById('btn-top-change-password');
  const changePasswordDialog = document.getElementById('change-password-dialog');
  const changePasswordForm = document.getElementById('change-password-form');
  const changePwdDesc = document.getElementById('change-pwd-desc');
  const changePwdPrevInput = document.getElementById('change-pwd-prev');
  const changePwdNewInput = document.getElementById('change-pwd-new');
  const changePwdConfirmInput = document.getElementById('change-pwd-confirm');
  const changePwdShowToggle = document.getElementById('change-pwd-show-toggle');
  const changePwdShowRow = document.getElementById('change-pwd-show-row');
  const changePwdMessage = document.getElementById('change-pwd-message');
  const changePwdActions = document.getElementById('change-pwd-actions');
  const changePwdCancelBtn = document.getElementById('change-pwd-cancel-btn');
  const changePwdSubmitBtn = document.getElementById('change-pwd-submit-btn');
  const changePwdOkActions = document.getElementById('change-pwd-ok-actions');
  const changePwdOkBtn = document.getElementById('change-pwd-ok-btn');

  // --- TIME HELPERS ---
  function minutesToTimeString(minutes) {
    const norm = ((minutes % 1440) + 1440) % 1440;
    const h = Math.floor(norm / 60);
    const m = norm % 60;
    const hStr = h < 10 ? '0' + h : String(h);
    const mStr = m < 10 ? '0' + m : String(m);
    return `${hStr}:${mStr}`;
  }

  function timeStringToMinutes(timeStr) {
    if (!timeStr || typeof timeStr !== 'string') return 0;
    const parts = timeStr.split(':');
    const h = parseInt(parts[0], 10) || 0;
    const m = parseInt(parts[1], 10) || 0;
    return h * 60 + m;
  }

  function formatMinutesTo12Hour(minutes) {
    const norm = ((minutes % 1440) + 1440) % 1440;
    let h = Math.floor(norm / 60);
    const m = norm % 60;
    const ampm = h >= 12 ? 'PM' : 'AM';
    h = h % 12;
    if (h === 0) h = 12;
    const mStr = m < 10 ? '0' + m : String(m);
    return `${h}:${mStr} ${ampm}`;
  }

  function formatRemainingTime(minutes) {
    if (minutes <= 0) return "0 min";
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    if (h > 0 && m > 0) return `${h} hr ${m} min`;
    if (h > 0 && m === 0) return `${h} hr`;
    return `${m} min`;
  }

  function parseFlexibleTime(input) {
    if (!input || typeof input !== 'string') {
      return { minutes: null, error: 'EMPTY' };
    }
    const raw = input.trim();
    if (!raw) {
      return { minutes: null, error: 'EMPTY' };
    }

    // Only allow digits, colon, dot, space, and a, p, m
    if (!/^[0-9:\.\sapmAPM]+$/.test(raw)) {
      return { minutes: null, error: 'INVALID' };
    }

    const lower = raw.toLowerCase().trim();

    let meridiem = null;
    let timePart = lower;
    if (lower.endsWith('am') || lower.endsWith('a.m.')) {
      meridiem = 'am';
      timePart = lower.replace(/a\.?m\.?$/, '').trim();
    } else if (lower.endsWith('pm') || lower.endsWith('p.m.')) {
      meridiem = 'pm';
      timePart = lower.replace(/p\.?m\.?$/, '').trim();
    } else if (/[a-z]/.test(lower)) {
      return { minutes: null, error: 'INVALID' };
    }

    let hour = null;
    let min = 0;

    if (/^(\d{1,2})[:\.\s]+(\d{1,2})$/.test(timePart)) {
      const match = timePart.match(/^(\d{1,2})[:\.\s]+(\d{1,2})$/);
      hour = parseInt(match[1], 10);
      min = parseInt(match[2], 10);
    } else if (/^\d{3,4}$/.test(timePart)) {
      if (timePart.length === 3) {
        hour = parseInt(timePart.slice(0, 1), 10);
        min = parseInt(timePart.slice(1), 10);
      } else {
        hour = parseInt(timePart.slice(0, 2), 10);
        min = parseInt(timePart.slice(2), 10);
      }
    } else if (/^\d{1,2}$/.test(timePart)) {
      hour = parseInt(timePart, 10);
      min = 0;
    } else {
      return { minutes: null, error: 'INVALID' };
    }

    if (isNaN(hour) || isNaN(min) || min < 0 || min > 59) {
      return { minutes: null, error: 'INVALID' };
    }

    if (meridiem) {
      if (hour < 1 || hour > 12) {
        return { minutes: null, error: 'INVALID' };
      }
      let h24 = hour % 12;
      if (meridiem === 'pm') {
        h24 += 12;
      }
      return { minutes: h24 * 60 + min, error: null };
    }

    // No am/pm specified
    if (hour >= 13 && hour <= 23) {
      return { minutes: hour * 60 + min, error: null };
    }

    if (hour === 0) {
      return { minutes: min, error: 'OUT_OF_RANGE' };
    }

    if (hour > 23) {
      return { minutes: null, error: 'INVALID' };
    }

    // Hour 1 to 12 without meridiem
    // If hour is 1..7, default to afternoon/evening PM (e.g. 1 -> 1:00 PM, 6 -> 6:00 PM, 7 -> 7:00 PM)
    // If hour is 8..11, default to morning AM (e.g. 9 -> 9:00 AM, 10 -> 10:00 AM)
    // If hour is 12, default to 12:00 PM (noon)
    if (hour === 12) {
      return { minutes: 12 * 60 + min, error: null };
    } else if (hour >= 1 && hour <= 7) {
      return { minutes: (hour + 12) * 60 + min, error: null };
    } else {
      return { minutes: hour * 60 + min, error: null };
    }
  }


  // --- SUPABASE CLIENT HELPERS ---
  function areKeysPlaceholder() {
    return (
      typeof SUPABASE_URL === 'undefined' ||
      typeof SUPABASE_ANON_KEY === 'undefined' ||
      !SUPABASE_URL ||
      !SUPABASE_ANON_KEY ||
      SUPABASE_URL === 'PASTE_PROJECT_URL_HERE' ||
      SUPABASE_ANON_KEY === 'PASTE_ANON_KEY_HERE'
    );
  }

  function getSupabaseClient() {
    if (areKeysPlaceholder()) return null;
    if (window.supabase && typeof window.supabase.createClient === 'function') {
      try {
        return window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
      } catch (e) {
        console.error('Supabase init error:', e);
        return null;
      }
    }
    return null;
  }

  const supabaseClient = getSupabaseClient();

  // --- STORAGE & PERSISTENCE ---
  function sanitizeSlots(slotsArray, dayStartMinutes = MIN_WORK_TIME) {
    if (!Array.isArray(slotsArray)) return [];
    let currentAccumulatedStart = typeof dayStartMinutes === "number" ? dayStartMinutes : MIN_WORK_TIME;

    return slotsArray.map((s, idx) => {
      let start = (typeof s?.start === "number" && !isNaN(s.start)) ? s.start : null;
      let end = (typeof s?.end === "number" && !isNaN(s.end)) ? s.end : null;

      // Backward compatibility: old saved slots with durationMinutes instead of start and end
      if (start === null && end === null && typeof s?.durationMinutes === "number" && !isNaN(s.durationMinutes) && s.durationMinutes > 0) {
        start = currentAccumulatedStart;
        end = start + s.durationMinutes;
        currentAccumulatedStart = end;
      }

      const taskText = typeof s?.taskText === "string" ? s.taskText : (typeof s?.text === "string" ? s.text : "");
      const status = (s?.status === "COMPLETED" || s?.status === "NOT_COMPLETED" || s?.status === "CANCELLED") ? s.status : "NONE";
      const markedAt = (status !== "NONE" && (typeof s?.markedAt === "string" || typeof s?.markedAt === "number")) ? s.markedAt : null;

      const cleaned = {
        id: typeof s?.id === "string" ? s.id : `slot-${idx + 1}`,
        start,
        end,
        text: taskText,
        taskText,
        status,
        markedAt,
      };
      if (s?.isMeeting) cleaned.isMeeting = true;
      if (typeof s?.activityType === "string" && s.activityType) cleaned.activityType = s.activityType;
      if (typeof s?.clientName === "string" && s.clientName) cleaned.clientName = s.clientName;
      if (typeof s?.details === "string" && s.details) cleaned.details = s.details;
      if (typeof s?.reminderMessage === "string" && s.reminderMessage) cleaned.reminderMessage = s.reminderMessage;
      if (s?.reminderLang === "ta" || s?.reminderLang === "en") cleaned.reminderLang = s.reminderLang;
      if (s?.startedAt) cleaned.startedAt = s.startedAt;
      if (s?.alarmEnabled === true) cleaned.alarmEnabled = true;
      return cleaned;
    });
  }

  function mergeSlotsArrays(existingSlots = [], incomingSlots = [], defaultStart = MIN_WORK_TIME) {
    const sanitizedExisting = sanitizeSlots(existingSlots, defaultStart);
    const sanitizedIncoming = sanitizeSlots(incomingSlots, defaultStart);
    const result = [];

    function findMatchingIndex(target) {
      return result.findIndex(s => {
        // Direct match on start and end
        if (typeof target.start === "number" && typeof target.end === "number" &&
            typeof s.start === "number" && typeof s.end === "number") {
          if (s.start === target.start && s.end === target.end) {
            const sCancelled = s.status === "CANCELLED";
            const tCancelled = target.status === "CANCELLED";
            if (sCancelled !== tCancelled) return false;
            const sText = (s.taskText || s.text || "").trim();
            const tText = (target.taskText || target.text || "").trim();
            if (sText && tText && sText !== tText && target.id && s.id && target.id !== s.id) return false;
            return true;
          }
        }
        // Match by unique ID if present and not generic
        if (target.id && s.id && target.id === s.id && !target.id.startsWith("slot-")) {
          return true;
        }
        // Match by taskText and start time if start is identical
        const sText = (s.taskText || s.text || "").trim();
        const tText = (target.taskText || target.text || "").trim();
        if (sText && tText && sText === tText && s.start === target.start) {
          return true;
        }
        return false;
      });
    }

    // 1. Add all sanitized existing slots
    sanitizedExisting.forEach(s => {
      result.push({ ...s });
    });

    // 2. Merge incoming slots
    sanitizedIncoming.forEach(inc => {
      const matchIdx = findMatchingIndex(inc);
      if (matchIdx !== -1) {
        // Merge without overwriting valid details
        const cur = result[matchIdx];
        const curText = (cur.taskText || cur.text || "").trim();
        const incText = (inc.taskText || inc.text || "").trim();
        if (!curText && incText) {
          cur.taskText = incText;
          cur.text = incText;
        }
        if (inc.status && inc.status !== "NONE") {
          cur.status = inc.status;
          cur.markedAt = inc.markedAt || cur.markedAt || null;
        }
        if (typeof inc.start === "number" && (typeof cur.start !== "number" || isNaN(cur.start))) {
          cur.start = inc.start;
        }
        if (typeof inc.end === "number" && (typeof cur.end !== "number" || isNaN(cur.end))) {
          cur.end = inc.end;
        }
        // Preserve optional meeting / reminder metadata without overwriting existing populated values
        if (inc.isMeeting && !cur.isMeeting) cur.isMeeting = true;
        if (inc.activityType && !cur.activityType) cur.activityType = inc.activityType;
        if (inc.clientName && !cur.clientName) cur.clientName = inc.clientName;
        if (inc.details && !cur.details) cur.details = inc.details;
        if (inc.reminderMessage && !cur.reminderMessage) cur.reminderMessage = inc.reminderMessage;
        if (inc.reminderLang && !cur.reminderLang) cur.reminderLang = inc.reminderLang;
        if (inc.startedAt && !cur.startedAt) cur.startedAt = inc.startedAt;
        if (inc.alarmEnabled === true && cur.alarmEnabled !== true) cur.alarmEnabled = true;
      } else {
        result.push({ ...inc });
      }
    });

    // Filter out trailing empty unstarted slots if other valid slots exist
    const hasValid = result.some(s => !isSlotEmpty(s));
    let cleaned = result;
    if (hasValid) {
      cleaned = result.filter(s => !isSlotEmpty(s));
    }

    // Sort chronologically by startMinutes
    cleaned.sort((a, b) => {
      const aStart = typeof a.start === "number" ? a.start : 0;
      const bStart = typeof b.start === "number" ? b.start : 0;
      return aStart - bStart;
    });

    // Re-assign stable IDs if generic
    cleaned.forEach((s, idx) => {
      if (!s.id || s.id.startsWith("slot-")) {
        s.id = `slot-${idx + 1}`;
      }
    });

    return cleaned;
  }

  function mergeDayData(dateKey, incomingStart, incomingEnd, incomingSlots = [], incomingSavedAt = null) {
    const existing = state.days[dateKey];
    const sMin = typeof incomingStart === "number" ? incomingStart : (existing && typeof existing.startMinutes === "number" ? existing.startMinutes : MIN_WORK_TIME);
    const eMin = typeof incomingEnd === "number" ? incomingEnd : (existing && typeof existing.endMinutes === "number" ? existing.endMinutes : MAX_WORK_TIME);

    if (!existing) {
      state.days[dateKey] = {
        startMinutes: sMin,
        endMinutes: eMin,
        slots: sanitizeSlots(incomingSlots, sMin),
        savedAt: typeof incomingSavedAt === "string" ? incomingSavedAt : null,
      };
      return;
    }

    // Merge existing and incoming slots without overwriting
    const mergedSlots = mergeSlotsArrays(existing.slots || [], incomingSlots || [], sMin);

    // Preserve the latest persisted daily Starting Time and Ending Time strictly
    existing.startMinutes = sMin;
    existing.endMinutes = eMin;
    existing.slots = mergedSlots;
    if (typeof incomingSavedAt === "string" && incomingSavedAt) {
      existing.savedAt = incomingSavedAt;
    }
  }

  function loadFromLocalStorage() {
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          if (parsed.lastTimes && typeof parsed.lastTimes === "object") {
            state.lastTimes = {
              startMinutes: typeof parsed.lastTimes.startMinutes === "number" ? parsed.lastTimes.startMinutes : MIN_WORK_TIME,
              endMinutes: typeof parsed.lastTimes.endMinutes === "number" ? parsed.lastTimes.endMinutes : MAX_WORK_TIME,
            };
          }
          if (parsed.days && typeof parsed.days === "object") {
            Object.keys(parsed.days).forEach((dateKey) => {
              const d = parsed.days[dateKey];
              if (d && typeof d === "object") {
                state.days[dateKey] = {
                  startMinutes: typeof d.startMinutes === "number" ? d.startMinutes : state.lastTimes.startMinutes,
                  endMinutes: typeof d.endMinutes === "number" ? d.endMinutes : state.lastTimes.endMinutes,
                  slots: sanitizeSlots(d.slots),
                  savedAt: (typeof d.savedAt === "string" || typeof d.saved_at === "string") ? (d.savedAt || d.saved_at) : null,
                };
              }
            });
          }
        }
      }
    } catch (e) {
      console.warn("Local storage read error:", e);
    }
  }

  function saveToLocalStorage() {
    try {
      localStorage.setItem(storageKey, JSON.stringify(state));
    } catch (e) {
      console.warn("Local storage write error:", e);
    }
  }

  const activeDaySyncPromises = {};

  async function syncDayToSupabase(dateKey, throwOnError = false) {
    if (!supabaseClient || !currentUserId || currentUserId === "anonymous") return;
    const dayData = state.days[dateKey];
    const runSync = (async () => {
      try {
        if (!dayData) {
          // Cleared day: delete row in database
          const { error: delError } = await supabaseClient
            .from('planner_days')
            .delete()
            .eq('user_id', currentUserId)
            .eq('day', dateKey);
          if (delError) {
            if (throwOnError) throw delError;
            console.warn("Supabase syncDay delete error:", delError);
          }
        } else {
          // Upsert row
          const serializedSlots = (dayData.slots || []).map((s, idx) => {
            const item = {
              id: s.id || `slot-${idx + 1}`,
              start: typeof s.start === "number" ? s.start : null,
              end: typeof s.end === "number" ? s.end : null,
              text: typeof s.taskText === "string" ? s.taskText : (s.text || ""),
              taskText: typeof s.taskText === "string" ? s.taskText : (s.text || ""),
              status: s.status || "NONE",
              markedAt: s.markedAt || null,
            };
            if (s.isMeeting) item.isMeeting = true;
            if (s.activityType) item.activityType = s.activityType;
            if (s.clientName) item.clientName = s.clientName;
            if (s.details) item.details = s.details;
            if (s.reminderMessage) item.reminderMessage = s.reminderMessage;
            if (s.reminderLang) item.reminderLang = s.reminderLang;
            if (s.startedAt) item.startedAt = s.startedAt;
            if (s.alarmEnabled === true) item.alarmEnabled = true;
            return item;
          });

          const { error: upsertError } = await supabaseClient
            .from('planner_days')
            .upsert({
              user_id: currentUserId,
              day: dateKey,
              start_min: dayData.startMinutes,
              end_min: dayData.endMinutes,
              slots: serializedSlots,
              saved_at: dayData.savedAt || null,
            }, { onConflict: 'user_id,day' });

          if (upsertError) {
            if (throwOnError) throw upsertError;
            console.warn("Supabase syncDay upsert error:", upsertError);
          }
        }
      } catch (err) {
        if (throwOnError) throw err;
        console.warn("Supabase syncDay error:", err);
      }
    })();
    activeDaySyncPromises[dateKey] = runSync.catch(() => {});
    return runSync;
  }


  async function loadRange(fromKey, toKey) {
    if (!supabaseClient || !currentUserId || currentUserId === "anonymous") {
      return;
    }
    try {
      const pageSize = 1000;
      let page = 0;
      let keepFetching = true;

      while (keepFetching) {
        const fromIdx = page * pageSize;
        const toIdx = (page + 1) * pageSize - 1;

        const { data, error } = await supabaseClient
          .from('planner_days')
          .select('day, start_min, end_min, slots, saved_at')
          .eq('user_id', currentUserId)
          .gte('day', fromKey)
          .lte('day', toKey)
          .order('day', { ascending: false })
          .range(fromIdx, toIdx);

        if (error) {
          console.warn("loadRange error:", error);
          throw error;
        }

        if (Array.isArray(data)) {
          data.forEach((row) => {
            if (row && typeof row.day === "string") {
              const sMin = typeof row.start_min === "number" ? row.start_min : MIN_WORK_TIME;
              const eMin = typeof row.end_min === "number" ? row.end_min : MAX_WORK_TIME;
              mergeDayData(row.day, sMin, eMin, row.slots, row.saved_at);
            }
          });

          if (data.length < pageSize) {
            keepFetching = false;
          } else {
            page++;
          }
        } else {
          keepFetching = false;
        }
      }

      saveToLocalStorage();
    } catch (err) {
      console.warn("loadRange error:", err);
      throw err;
    }
  }


  async function loadAllSavedWorkUpToNow() {
    loadFromLocalStorage();

    if (supabaseClient && currentUserId && currentUserId !== "anonymous") {
      const todayStr = getLocalDateKey(todayDate);
      const pageSize = 1000;
      let page = 0;
      let keepFetching = true;

      while (keepFetching) {
        const fromIdx = page * pageSize;
        const toIdx = (page + 1) * pageSize - 1;

        const { data, error } = await supabaseClient
          .from('planner_days')
          .select('day, start_min, end_min, slots, saved_at')
          .eq('user_id', currentUserId)
          .lte('day', todayStr)
          .order('day', { ascending: false })
          .range(fromIdx, toIdx);

        if (error) {
          console.warn("loadAllSavedWorkUpToNow error:", error);
          throw error;
        }

        if (Array.isArray(data)) {
          data.forEach((row) => {
            if (row && typeof row.day === "string") {
              const sMin = typeof row.start_min === "number" ? row.start_min : MIN_WORK_TIME;
              const eMin = typeof row.end_min === "number" ? row.end_min : MAX_WORK_TIME;
              mergeDayData(row.day, sMin, eMin, row.slots, row.saved_at);
            }
          });

          if (data.length < pageSize) {
            keepFetching = false;
          } else {
            page++;
          }
        } else {
          keepFetching = false;
        }
      }

      saveToLocalStorage();
    }
  }


  async function loadAllUpcomingWork() {
    loadFromLocalStorage();

    if (supabaseClient && currentUserId && currentUserId !== "anonymous") {
      const todayStr = getLocalDateKey(todayDate);
      const pageSize = 1000;
      let page = 0;
      let keepFetching = true;

      while (keepFetching) {
        const fromIdx = page * pageSize;
        const toIdx = (page + 1) * pageSize - 1;

        const { data, error } = await supabaseClient
          .from('planner_days')
          .select('day, start_min, end_min, slots, saved_at')
          .eq('user_id', currentUserId)
          .gte('day', todayStr)
          .order('day', { ascending: true })
          .range(fromIdx, toIdx);

        if (error) {
          console.warn("loadAllUpcomingWork error:", error);
          throw error;
        }

        if (Array.isArray(data)) {
          data.forEach((row) => {
            if (row && typeof row.day === "string") {
              const sMin = typeof row.start_min === "number" ? row.start_min : MIN_WORK_TIME;
              const eMin = typeof row.end_min === "number" ? row.end_min : MAX_WORK_TIME;
              mergeDayData(row.day, sMin, eMin, row.slots, row.saved_at);
            }
          });

          if (data.length < pageSize) {
            keepFetching = false;
          } else {
            page++;
          }
        } else {
          keepFetching = false;
        }
      }

      saveToLocalStorage();
    }
  }

  async function loadPlans() {
    // 1. Load from user-scoped localStorage first
    loadFromLocalStorage();

    // 2. Fetch from Supabase planner_days if signed in
    if (supabaseClient && currentUserId && currentUserId !== "anonymous") {
      try {
        const { data, error } = await supabaseClient
          .from('planner_days')
          .select('day, start_min, end_min, slots, saved_at')
          .eq('user_id', currentUserId);

        if (!error && Array.isArray(data)) {
          data.forEach((row) => {
            if (row && typeof row.day === "string") {
              const sMin = typeof row.start_min === "number" ? row.start_min : MIN_WORK_TIME;
              const eMin = typeof row.end_min === "number" ? row.end_min : MAX_WORK_TIME;
              mergeDayData(row.day, sMin, eMin, row.slots, row.saved_at);
            }
          });
          // Update local cache
          saveToLocalStorage();
        }
      } catch (err) {
        console.warn("Supabase loadPlans error:", err);
      }
    }
  }

  function saveStorage(syncDateKey) {
    saveToLocalStorage();
    const dateToSync = syncDateKey || selectedDateKey;
    if (dateToSync) {
      syncDayToSupabase(dateToSync);
    }
    const todayStr = getLocalDateKey(todayDate);
    if (dateToSync === todayStr) {
      if (typeof syncTodayDayScheduleButtonFromState === 'function') {
        syncTodayDayScheduleButtonFromState();
      }
      if (views.home && views.home.classList.contains('active')) {
        cachedTodaySlots = getTodayWorkProgressSlots();
        renderTodayWorkProgressInPlace();
      }
    }
  }

  function flushPendingDebouncedSave() {
    if (textSaveDebounceTimer) {
      clearTimeout(textSaveDebounceTimer);
      textSaveDebounceTimer = null;
      saveStorage(selectedDateKey);
    }
  }

  // --- DAY DATA GETTER & STATUS HELPERS ---
  function getCurrentDayData() {
    return state.days[selectedDateKey] || null;
  }

  function getExpectedSlotStart(dayData, slotIndex) {
    if (!dayData) return MIN_WORK_TIME;
    if (slotIndex === 0) {
      return typeof dayData.startMinutes === "number" ? dayData.startMinutes : MIN_WORK_TIME;
    }
    const prev = dayData.slots && dayData.slots[slotIndex - 1];
    if (prev && typeof prev.end === "number" && !isNaN(prev.end)) {
      return prev.end;
    }
    return typeof dayData.startMinutes === "number" ? dayData.startMinutes : MIN_WORK_TIME;
  }

  function getEffectiveSlotStart(dayData, slotIndex) {
    if (!dayData || !dayData.slots || !dayData.slots[slotIndex]) return MIN_WORK_TIME;
    const slot = dayData.slots[slotIndex];
    if (typeof slot.start === "number" && !isNaN(slot.start)) {
      return slot.start;
    }
    return getExpectedSlotStart(dayData, slotIndex);
  }

  function isSlotEmpty(slot) {
    if (!slot) return true;
    const noEnd = slot.end === null || slot.end === undefined || isNaN(slot.end);
    const textVal = (typeof slot.taskText === "string" ? slot.taskText : (slot.text || "")).trim();
    return noEnd && textVal === "";
  }

  function isSlotValid(slot, index, slots, dayStartMinutes, dayEndMinutes, allowSavedOverflow = false) {
    return getSlotValidationError(slot, index, slots, dayStartMinutes, dayEndMinutes, allowSavedOverflow) === null;
  }

  function getSlotValidationError(slot, index, slots, dayStartMinutes, dayEndMinutes, allowSavedOverflow = false) {
    if (!slot) return "Please choose an End time.";
    if (slot.invalidFormat) {
      return "Type a time like 2:00 or 9:30 AM.";
    }
    if (slot.end === null || slot.end === undefined || isNaN(slot.end)) {
      return "Please choose an End time.";
    }

    const slotStart = typeof slot.start === "number" && !isNaN(slot.start) ? slot.start : dayStartMinutes;
    const effectiveDayEnd = typeof dayEndMinutes === "number" && !isNaN(dayEndMinutes) ? dayEndMinutes : 1440;

    if (!allowSavedOverflow && slot.end > effectiveDayEnd) {
      return `The day ends at ${formatMinutesTo12Hour(effectiveDayEnd)}. Choose an earlier End time.`;
    }

    if (slot.end < slotStart + 5) {
      return "The End time must be at least 5 minutes after the Start time.";
    }

    return null;
  }

  function areAllSlotsValid(dayData) {
    if (!dayData || !Array.isArray(dayData.slots) || dayData.slots.length === 0) return false;
    const { startMinutes, endMinutes, slots } = dayData;
    for (let i = 0; i < slots.length; i++) {
      if (isSlotEmpty(slots[i])) return false;
      if (!isSlotValid(slots[i], i, slots, startMinutes, endMinutes)) return false;
    }
    return true;
  }

  function isScheduleFinished(dayData) {
    return areAllSlotsValid(dayData);
  }

  function getFirstUnfinishedSlotIndex(dayData) {
    if (!dayData || !Array.isArray(dayData.slots) || dayData.slots.length === 0) return 0;
    const { startMinutes, endMinutes, slots } = dayData;
    for (let i = 0; i < slots.length; i++) {
      if (!isSlotValid(slots[i], i, slots, startMinutes, endMinutes)) {
        return i;
      }
    }
    return 0;
  }

  function getSlotsWithTimes() {
    const dayData = getCurrentDayData();
    if (!dayData || !Array.isArray(dayData.slots)) return [];
    return dayData.slots.map((slot, index) => {
      const s = getEffectiveSlotStart(dayData, index);
      const e = typeof slot.end === "number" ? slot.end : s;
      return {
        slot,
        slotNumber: index + 1,
        startMinutes: s,
        endMinutes: e,
      };
    });
  }

  function getDayCompletionStatus(dateKey) {
    const day = state.days[dateKey];
    if (!day || !day.slots || day.slots.length === 0) return "NONE";

    // If day is SAVED (savedAt is set)
    if (day.savedAt) {
      const total = day.slots.length;
      const completedCount = day.slots.filter(s => s.status === "COMPLETED").length;
      const notCompletedCount = day.slots.filter(s => s.status === "NOT_COMPLETED").length;

      if (completedCount === total) return "FULLY_COMPLETED";
      if (completedCount > 0 && notCompletedCount > 0) return "PARTLY_COMPLETED";
      if (completedCount > 0 && completedCount < total) return "PARTLY_COMPLETED";
      if (notCompletedCount > 0 && completedCount === 0) return "NOT_COMPLETED";

      return "PLANNED_UNMARKED"; // Saved but nothing is marked
    }

    // Days with only a draft show a plain outline
    return "PLANNED_UNMARKED";
  }


  // --- HOME VIEW (MY WORK BOARD) LOGIC ---
  const PROVERBS = [
    {
      text: "Well begun is half done.",
      emoji: "✨",
      iconSvg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.912 5.813a2 2 0 0 0 1.275 1.275L21 12l-5.813 1.912a2 2 0 0 0-1.275 1.275L12 21l-1.912-5.813a2 2 0 0 0-1.275-1.275L3 12l5.813-1.912a2 2 0 0 0 1.275-1.275L12 3z"></path></svg>',
    },
    {
      text: "A stitch in time saves nine.",
      emoji: "🧵",
      iconSvg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><polyline points="12 7 12 12 15 14"></polyline></svg>',
    },
    {
      text: "Slow and steady wins the race.",
      emoji: "🐢",
      iconSvg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"></polygon></svg>',
    },
    {
      text: "Practice makes perfect.",
      emoji: "🎯",
      iconSvg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="12" r="5"></circle><circle cx="12" cy="12" r="1.5"></circle></svg>',
    },
    {
      text: "Rome was not built in a day.",
      emoji: "🏛️",
      iconSvg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 12 12 17 22 12"></polyline><polyline points="2 17 12 22 22 17"></polyline></svg>',
    },
    {
      text: "Where there is a will, there is a way.",
      emoji: "💪",
      iconSvg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 21l4-10 4 10"></path><path d="M4 17l4-8 4 6 4-9 4 11"></path></svg>',
    },
    {
      text: "The early bird catches the worm.",
      emoji: "🌅",
      iconSvg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v4"></path><path d="M4.93 10.93l1.41 1.41"></path><path d="M2 18h20"></path><path d="M17.66 12.34l1.41-1.41"></path><path d="M7 18a5 5 0 0 1 10 0"></path></svg>',
    },
    {
      text: "A journey of a thousand miles begins with a single step.",
      emoji: "🌸",
      iconSvg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="19" r="2"></circle><circle cx="18" cy="5" r="2"></circle><path d="M8 19h5a4 4 0 0 0 0-8h-2a4 4 0 0 1 0-8h5"></path></svg>',
    },
    {
      text: "Better late than never.",
      emoji: "⏰",
      iconSvg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"></path><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path></svg>',
    },
    {
      text: "Actions speak louder than words.",
      emoji: "🌟",
      iconSvg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>',
    },
    {
      text: "Time and tide wait for no man.",
      emoji: "⏳",
      iconSvg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 22h14"></path><path d="M5 2h14"></path><path d="M17 22v-4.17a2 2 0 0 0-.59-1.42L12 12l-4.41 4.41A2 2 0 0 0 7 17.83V22"></path><path d="M7 2v4.17a2 2 0 0 0 .59 1.42L12 12l4.41-4.41A2 2 0 0 0 17 6.17V2"></path></svg>',
    },
    {
      text: "Many hands make light work.",
      emoji: "🤝",
      iconSvg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M22 21v-2a4 4 0 0 0-3-3.87"></path><path d="M16 3.13a4 4 0 0 1 0 7.75"></path></svg>',
    }
  ];

  let currentActivityTab = null; // 'previous' | 'today' | 'upcoming' | null
  let selectedPreviousWorkDateKey = getLocalDateKey(addDays(todayDate, -1));

  if (workDetailCloseBtn && workDetailDialog) {
    workDetailCloseBtn.addEventListener('click', () => {
      workDetailDialog.close();
    });
  }

  function showWorkDetailModal(slotItem) {
    if (!workDetailDialog) return;
    const dObj = parseLocalDateKey(slotItem.dateKey);

    if (detailDateVal) {
      detailDateVal.textContent = formatFullDisplayDate(dObj);
    }
    if (detailTaskVal) {
      detailTaskVal.textContent = slotItem.taskText || "No task written";
    }
    if (detailTimeVal) {
      detailTimeVal.textContent = `${formatMinutesTo12Hour(slotItem.startMinutes)} - ${formatMinutesTo12Hour(slotItem.endMinutes)}`;
    }
    if (detailStatusVal) {
      const emoji = slotItem.status === 'COMPLETED' ? '😊 ' : (slotItem.status === 'NOT_COMPLETED' ? '😔 ' : '⏳ ');
      const statusLabel = slotItem.status === 'COMPLETED' ? 'Completed' : (slotItem.status === 'NOT_COMPLETED' ? 'Not Completed' : 'Not marked yet');
      detailStatusVal.textContent = emoji + statusLabel;
    }
    if (detailMarkRow && detailMarkVal) {
      const markMsg = formatMarkedAtMessage(slotItem.status, slotItem.markedAt, slotItem.dateKey);
      if (markMsg && !markMsg.muted) {
        detailMarkVal.textContent = markMsg.text;
        detailMarkRow.style.display = 'flex';
      } else {
        detailMarkRow.style.display = 'none';
      }
    }

    workDetailDialog.showModal();
  }

  function updateHomeProverb() {
    if (!homeDailyProverb) return;
    const now = new Date();
    // Choose by LOCAL calendar date (day number since a fixed date modulo 12, never random)
    const localMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const fixedEpoch = new Date(2026, 0, 1);
    const diffDays = Math.floor((localMidnight.getTime() - fixedEpoch.getTime()) / 86400000);
    const proverbIndex = ((diffDays % PROVERBS.length) + PROVERBS.length) % PROVERBS.length;
    const item = PROVERBS[proverbIndex];
    if (typeof item === 'object') {
      homeDailyProverb.textContent = item.text;
      if (homeDailyEmoji) homeDailyEmoji.textContent = item.emoji;
      if (homeProverbIcon && item.iconSvg) homeProverbIcon.innerHTML = item.iconSvg;
    } else {
      homeDailyProverb.textContent = item;
    }
  }

  function updateActivityNavButtonsState(activeTab) {
    if (btnActivityPrev) {
      btnActivityPrev.setAttribute('aria-pressed', String(activeTab === 'previous'));
    }
    if (btnActivityUpcoming) {
      btnActivityUpcoming.setAttribute('aria-pressed', String(activeTab === 'upcoming'));
    }
  }

  function createSlotTileElement(slotItem, includeDate = true, isPlannedContext = false) {
    const li = document.createElement('li');
    let statusClass = 'unmarked';
    if (slotItem.status === 'COMPLETED') {
      statusClass = 'comp';
    } else if (slotItem.status === 'NOT_COMPLETED') {
      statusClass = 'not-comp';
    } else if (isPlannedContext) {
      statusClass = 'planned';
    }
    li.className = 'home-tile-card ' + statusClass;
    li.tabIndex = 0;
    li.setAttribute('role', 'button');
    li.setAttribute('aria-label', `View details for ${slotItem.taskText || 'task'} on ${slotItem.dateKey}`);

    // Date
    if (includeDate) {
      const dateEl = document.createElement('div');
      dateEl.className = 'home-tile-date';
      dateEl.style.fontSize = '0.85rem';
      dateEl.style.fontWeight = '700';
      dateEl.style.color = 'var(--slate-700)';
      const dObj = parseLocalDateKey(slotItem.dateKey);
      dateEl.textContent = formatShortDisplayDate(dObj);
      li.appendChild(dateEl);
    }

    // Work / Task Name
    const taskDiv = document.createElement('div');
    if (slotItem.taskText) {
      taskDiv.className = 'home-tile-task';
      taskDiv.textContent = slotItem.taskText;
    } else {
      taskDiv.className = 'home-tile-task muted';
      taskDiv.textContent = 'No task written';
    }
    li.appendChild(taskDiv);

    // Starting Time and Finished By Time
    const timeSpan = document.createElement('div');
    timeSpan.className = 'home-tile-time';
    timeSpan.textContent = `${formatMinutesTo12Hour(slotItem.startMinutes)} - ${formatMinutesTo12Hour(slotItem.endMinutes)}`;
    li.appendChild(timeSpan);

    // Completion Status + Relevant completion symbol and words
    const statusDiv = document.createElement('div');
    statusDiv.className = 'home-tile-status ' + statusClass;
    if (isPlannedContext && (!slotItem.status || slotItem.status === 'NONE')) {
      const dot = document.createElement('span');
      dot.className = 'cal-status-planned-icon';
      dot.setAttribute('aria-hidden', 'true');
      statusDiv.appendChild(dot);
      const txt = document.createTextNode(' Planned');
      statusDiv.appendChild(txt);
    } else {
      let emoji = '⏳';
      let statusText = 'Not marked yet';
      if (slotItem.status === 'COMPLETED') {
        emoji = '😊';
        statusText = 'Completed';
      } else if (slotItem.status === 'NOT_COMPLETED') {
        emoji = '😔';
        statusText = 'Not Completed';
      }
      statusDiv.textContent = `${emoji} ${statusText}`;
    }
    li.appendChild(statusDiv);

    // Mark message if recorded
    if (slotItem.markedAt) {
      const markMsg = formatMarkedAtMessage(slotItem.status, slotItem.markedAt, slotItem.dateKey);
      if (markMsg && !markMsg.muted) {
        const markDiv = document.createElement('div');
        markDiv.className = 'home-tile-markmsg';
        markDiv.textContent = markMsg.text;
        li.appendChild(markDiv);
      }
    }

    // Click handler to open saved details modal
    li.addEventListener('click', () => {
      showWorkDetailModal(slotItem);
    });
    li.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        showWorkDetailModal(slotItem);
      }
    });

    return li;
  }

  function formatDayHeadingWithDate(dateKey) {
    const todayStr = getLocalDateKey(todayDate);
    const yesterdayStr = getLocalDateKey(addDays(todayDate, -1));
    const tomorrowStr = getLocalDateKey(addDays(todayDate, 1));
    const dObj = parseLocalDateKey(dateKey);

    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const formattedDate = `${days[dObj.getDay()]}, ${dObj.getDate()} ${months[dObj.getMonth()]} ${dObj.getFullYear()}`;

    if (dateKey === todayStr) {
      return `Today - ${formattedDate}`;
    }
    if (dateKey === yesterdayStr) {
      return `Yesterday - ${formattedDate}`;
    }
    if (dateKey === tomorrowStr) {
      return `Tomorrow - ${formattedDate}`;
    }
    return formattedDate;
  }

  function getValidSlotsForDay(dayData, dateKey) {
    if (!dayData || !Array.isArray(dayData.slots)) return [];
    const validSlots = [];
    dayData.slots.forEach((s, idx) => {
      const sStart = getEffectiveSlotStart(dayData, idx);
      const sEnd = typeof s.end === "number" ? s.end : null;
      if (sEnd !== null && !isNaN(sEnd) && sStart !== null && !isNaN(sStart)) {
        const text = (typeof s.taskText === "string" ? s.taskText : (s.text || "")).trim();
        const status = s.status || "NONE";
        validSlots.push({
          dateKey,
          startMinutes: sStart,
          endMinutes: sEnd,
          taskText: text,
          status,
          markedAt: s.markedAt || null,
          slotIndex: idx,
        });
      }
    });
    validSlots.sort((a, b) => a.startMinutes - b.startMinutes);
    return validSlots;
  }

  function openDateSummaryFromPreviousWork(dateKey) {
    selectedDateKey = dateKey;
    flushPendingDebouncedSave();
    clearSummarySaveMessage();
    updateDateButtonsState();
    renderSummaryView();
    switchView('summary');
    if (summaryHeaderTitle) {
      summaryHeaderTitle.focus();
    }
  }

  function renderPreviousWork7Days(daysList, fromKey, toKey) {
    if (!prevSummaryContent) return;
    prevSummaryContent.innerHTML = "";

    // 1. Toolbar with calendar icon and date selector
    const toolbar = document.createElement('div');
    toolbar.className = 'prev-work-toolbar';

    const dateLabel = document.createElement('label');
    dateLabel.className = 'prev-work-date-label';
    dateLabel.htmlFor = 'prev-work-date-selector';
    dateLabel.innerHTML = `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect>
      <line x1="16" y1="2" x2="16" y2="6"></line>
      <line x1="8" y1="2" x2="8" y2="6"></line>
      <line x1="3" y1="10" x2="21" y2="10"></line>
    </svg>Select Date:`;

    const dateInput = document.createElement('input');
    dateInput.type = 'date';
    dateInput.id = 'prev-work-date-selector';
    dateInput.className = 'prev-work-date-input';
    dateInput.value = selectedPreviousWorkDateKey;
    // Restrict previous work date selector to past dates (yesterday and earlier)
    const yesterdayStr = getLocalDateKey(addDays(todayDate, -1));
    dateInput.max = yesterdayStr;
    dateInput.addEventListener('change', () => {
      if (dateInput.value) {
        selectedPreviousWorkDateKey = dateInput.value;
        loadAndShowActivity('previous');
      }
    });

    const rangeInfo = document.createElement('p');
    rangeInfo.className = 'prev-work-range-info';
    const fromObj = parseLocalDateKey(fromKey);
    const toObj = parseLocalDateKey(toKey);
    rangeInfo.textContent = `Showing previous 6 calendar days plus selected date (7 days total: ${formatShortDisplayDate(fromObj)} – ${formatShortDisplayDate(toObj)})`;

    toolbar.appendChild(dateLabel);
    toolbar.appendChild(dateInput);
    toolbar.appendChild(rangeInfo);
    prevSummaryContent.appendChild(toolbar);

    // 2. Row of 7 date buttons in one horizontal row (from toKey down to fromKey, newest first)
    const strip = document.createElement('ul');
    strip.className = 'prev-7-days-strip';
    strip.setAttribute('role', 'group');
    strip.setAttribute('aria-label', 'Previous 7 days');

    const daysShort = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const monthsShort = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

    daysList.forEach(item => {
      const li = document.createElement('li');
      li.style.display = 'contents';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'prev-7-day-btn';
      btn.dataset.dateKey = item.dateKey;

      const dObj = parseLocalDateKey(item.dateKey);
      const weekday = daysShort[dObj.getDay()];
      const dayNum = dObj.getDate();
      const monthName = monthsShort[dObj.getMonth()];
      const yearNum = dObj.getFullYear();

      const spanWeekday = document.createElement('span');
      spanWeekday.className = 'prev-day-weekday';
      spanWeekday.textContent = weekday;

      const spanDate = document.createElement('span');
      spanDate.className = 'prev-day-date';
      spanDate.textContent = `${dayNum} ${monthName}`;

      const spanCount = document.createElement('span');
      spanCount.className = 'prev-day-count';
      spanCount.dataset.countFor = item.dateKey;
      spanCount.textContent = item.countText || '…';

      btn.appendChild(spanWeekday);
      btn.appendChild(spanDate);
      btn.appendChild(spanCount);

      const countAccessible = (item.countText && item.countText !== '…') ? item.countText : 'loading slots';
      btn.setAttribute('aria-label', `${weekday}, ${dayNum} ${monthName} ${yearNum}, ${countAccessible}. Open summary.`);

      btn.addEventListener('click', () => {
        openDateSummaryFromPreviousWork(item.dateKey);
      });

      li.appendChild(btn);
      strip.appendChild(li);
    });

    prevSummaryContent.appendChild(strip);
  }

  async function loadPreviousWorkCounts(daysList, fromKey, toKey) {
    // Container for inline load failure feedback under the buttons
    let errorContainer = document.getElementById('prev-work-load-error');
    if (errorContainer) {
      errorContainer.remove();
    }

    try {
      // 1. Ensure local state is fresh
      loadFromLocalStorage();

      // 2. If signed in, load the 7-day range from Supabase
      if (supabaseClient && currentUserId && currentUserId !== "anonymous") {
        await loadRange(fromKey, toKey);
      }

      // 3. Update count spans on each rendered button
      daysList.forEach(item => {
        const dayData = state.days[item.dateKey];
        const validSlots = getValidSlotsForDay(dayData, item.dateKey);
        const count = validSlots.length;
        const countText = count > 1 ? `${count} slots` : (count === 1 ? '1 slot' : 'No work');
        item.countText = countText;

        const span = prevSummaryContent ? prevSummaryContent.querySelector(`.prev-day-count[data-count-for="${item.dateKey}"]`) : null;
        if (span) {
          span.textContent = countText;
          const btn = span.closest('.prev-7-day-btn');
          if (btn) {
            const dObj = parseLocalDateKey(item.dateKey);
            const daysShort = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
            const monthsShort = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
            const weekday = daysShort[dObj.getDay()];
            const dayNum = dObj.getDate();
            const monthName = monthsShort[dObj.getMonth()];
            const yearNum = dObj.getFullYear();
            btn.setAttribute('aria-label', `${weekday}, ${dayNum} ${monthName} ${yearNum}, ${countText}. Open summary.`);
          }
        }
      });
    } catch (err) {
      console.warn("Could not load counts for previous 7 days:", err);
      // Requirement: "If loading the counts fails, keep the buttons, show "—" as the count,
      // and show one line under the row: "Could not load your work." with a Retry button (44px) that reloads only the counts."
      daysList.forEach(item => {
        item.countText = '—';
        const span = prevSummaryContent ? prevSummaryContent.querySelector(`.prev-day-count[data-count-for="${item.dateKey}"]`) : null;
        if (span) {
          span.textContent = '—';
        }
      });

      if (prevSummaryContent && !document.getElementById('prev-work-load-error')) {
        const errDiv = document.createElement('div');
        errDiv.id = 'prev-work-load-error';
        errDiv.style.marginTop = '12px';

        const p = document.createElement('p');
        p.className = 'activity-panel-message';
        p.style.textAlign = 'left';
        p.style.margin = '0 0 8px 0';
        p.textContent = "Could not load your work.";

        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'btn btn-secondary';
        retry.style.minHeight = '44px';
        retry.textContent = 'Retry';
        retry.addEventListener('click', () => {
          // Put counts back to loading "…" and re-run only the count fetch
          daysList.forEach(item => {
            const span = prevSummaryContent.querySelector(`.prev-day-count[data-count-for="${item.dateKey}"]`);
            if (span) span.textContent = '…';
          });
          loadPreviousWorkCounts(daysList, fromKey, toKey);
        });

        errDiv.appendChild(p);
        errDiv.appendChild(retry);
        prevSummaryContent.appendChild(errDiv);
      }
    }
  }

  async function hasAnyFutureWorkSaved(todayStr) {
    // 1. Check local state cache
    const localHas = Object.keys(state.days).some(k => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k) || k <= todayStr) return false;
      const slots = getValidSlotsForDay(state.days[k], k);
      return slots.length > 0;
    });
    if (localHas) return true;

    // 2. If signed in, check Supabase
    if (supabaseClient && currentUserId && currentUserId !== "anonymous") {
      try {
        const { data, error } = await supabaseClient
          .from('planner_days')
          .select('day, start_min, slots')
          .eq('user_id', currentUserId)
          .gt('day', todayStr)
          .limit(10);

        if (!error && Array.isArray(data)) {
          for (const row of data) {
            if (row && typeof row.day === "string") {
              const sMin = typeof row.start_min === "number" ? row.start_min : MIN_WORK_TIME;
              const sanitized = sanitizeSlots(row.slots, sMin);
              const valid = getValidSlotsForDay({ slots: sanitized, startMinutes: sMin }, row.day);
              if (valid.length > 0) return true;
            }
          }
        }
      } catch (err) {
        console.warn("hasAnyFutureWorkSaved error:", err);
      }
    }
    return false;
  }

  async function loadAndShowActivity(tab) {
    currentActivityTab = tab;
    updateActivityNavButtonsState(tab);

    if (tab === 'today') {
      // Choosing "Today Schedule" directly opens the Daily Work Planner for TODAY
      flushPendingDebouncedSave();
      clearSummarySaveMessage();
      openSettingsForDate(getLocalDateKey(todayDate));
      return;
    }

    if (tab === 'previous') {
      // Choosing "Previous Work" opens ONE screen titled "Previous Work Summary"
      switchView('prevSummary');

      const todayStr = getLocalDateKey(todayDate);
      // Enforce strictly previous work: do not include today's schedule
      if (selectedPreviousWorkDateKey >= todayStr) {
        selectedPreviousWorkDateKey = getLocalDateKey(addDays(todayDate, -1));
      }
      const selObj = parseLocalDateKey(selectedPreviousWorkDateKey);
      const fromDateObj = addDays(selObj, -6);
      const fromKey = getLocalDateKey(fromDateObj);
      const toKey = selectedPreviousWorkDateKey;

      // Ensure local state cache is up-to-date
      loadFromLocalStorage();

      // Build the 7 dates in descending order (newest date first: selected date down to 6 days prior)
      const daysList = [];
      for (let offset = 0; offset >= -6; offset--) {
        const dKey = getLocalDateKey(addDays(selObj, offset));
        const dayData = state.days[dKey];
        let initialCountText = '…';
        if (dayData && Array.isArray(dayData.slots)) {
          const validSlots = getValidSlotsForDay(dayData, dKey);
          initialCountText = validSlots.length > 1 ? `${validSlots.length} slots` : (validSlots.length === 1 ? '1 slot' : 'No work');
        }
        daysList.push({
          dateKey: dKey,
          countText: initialCountText,
        });
      }

      // 1. Immediately render the row of 7 buttons so it works without waiting and even if loading fails
      renderPreviousWork7Days(daysList, fromKey, toKey);

      // 2. Asynchronously load the range from Supabase and update counts
      loadPreviousWorkCounts(daysList, fromKey, toKey);
      return;
    }

    if (activityPanelTitle) {
      activityPanelTitle.style.display = 'block';
      activityPanelTitle.textContent = 'Upcoming Work';
    }

    if (activityPanelSubtitle) {
      activityPanelSubtitle.style.display = 'none';
      activityPanelSubtitle.textContent = '';
    }

    if (activityPanelContent) {
      activityPanelContent.innerHTML = '<p class="activity-panel-message">Loading…</p>';
    }

    const todayStr = getLocalDateKey(todayDate);

    try {
      if (tab === 'upcoming') {
        const tomorrowDateObj = addDays(todayDate, 1);
        const endDateObj = addDays(todayDate, 7);
        const fromKey = getLocalDateKey(tomorrowDateObj);
        const toKey = getLocalDateKey(endDateObj);

        // Subtitle under Upcoming Work heading
        if (activityPanelSubtitle) {
          activityPanelSubtitle.textContent = `Next 7 days: ${formatShortDisplayDate(tomorrowDateObj)} - ${formatShortDisplayDate(endDateObj)}`;
          activityPanelSubtitle.style.display = 'block';
        }

        // Always ensure local data is loaded
        loadFromLocalStorage();

        // Load 7 days in one range request
        if (supabaseClient && currentUserId && currentUserId !== "anonymous") {
          await loadRange(fromKey, toKey);
        }

        // Collect days in window that have saved work slots
        const windowDays = [];
        for (let i = 1; i <= 7; i++) {
          const dKey = getLocalDateKey(addDays(todayDate, i));
          const dayData = state.days[dKey];
          const validSlots = getValidSlotsForDay(dayData, dKey);
          if (validSlots.length > 0) {
            windowDays.push({
              dateKey: dKey,
              slots: validSlots,
            });
          }
        }

        if (activityPanelContent) {
          activityPanelContent.innerHTML = "";
        }

        if (windowDays.length > 0) {
          // Render one section per date, earliest first
          windowDays.forEach(dayItem => {
            const section = document.createElement('section');
            section.className = 'home-day-section';

            const header = document.createElement('div');
            header.className = 'home-day-header';

            const h3 = document.createElement('h3');
            h3.className = 'home-day-title';
            h3.textContent = formatDayHeadingWithDate(dayItem.dateKey);
            header.appendChild(h3);

            const countSpan = document.createElement('span');
            countSpan.className = 'home-day-count';
            countSpan.textContent = `${dayItem.slots.length} ${dayItem.slots.length === 1 ? 'slot' : 'slots'}`;
            header.appendChild(countSpan);

            section.appendChild(header);

            const ul = document.createElement('ul');
            ul.className = 'home-tiles-grid';

            dayItem.slots.forEach(slotItem => {
              const tile = createSlotTileElement(slotItem, false, true);
              ul.appendChild(tile);
            });

            section.appendChild(ul);
            activityPanelContent.appendChild(section);
          });
        } else {
          // No saved work in the next 7 days window - distinguish between empty window and empty future
          const hasAnyFuture = await hasAnyFutureWorkSaved(todayStr);

          if (hasAnyFuture) {
            const p = document.createElement('p');
            p.className = 'activity-panel-message';
            p.textContent = "No work scheduled in the next 7 days.";

            const hint = document.createElement('p');
            hint.className = 'activity-panel-hint';
            hint.textContent = "Plan a day from the planner calendar to see it here.";

            activityPanelContent.appendChild(p);
            activityPanelContent.appendChild(hint);
          } else {
            const p = document.createElement('p');
            p.className = 'activity-panel-message';
            p.textContent = "You have not added any work yet.";
            activityPanelContent.appendChild(p);
          }
        }
      }
    } catch (err) {
      if (activityPanelContent) {
        activityPanelContent.innerHTML = "";
        const p = document.createElement('p');
        p.className = 'activity-panel-message';
        p.textContent = "Could not load your work.";

        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'btn btn-secondary';
        retry.style.minHeight = '44px';
        retry.style.marginTop = '8px';
        retry.textContent = 'Retry';
        retry.addEventListener('click', () => loadAndShowActivity(tab));

        activityPanelContent.appendChild(p);
        activityPanelContent.appendChild(retry);
      }
    }
  }

  // --- UPCOMING SCHEDULE (PAGE A & DETAILS PAGE C) ---
  let pageCSelectedDateKey = null;

  // --- PAGE A: UPCOMING SCHEDULE (SAVED DATES ONLY) ---
  async function openUpcomingSchedulePageA() {
    switchView('upcomingSchedule');
    await loadAndRenderPageASavedDates();
  }

  async function loadAndRenderPageASavedDates() {
    if (!upcomingDatesContainer) return;
    upcomingDatesContainer.innerHTML = '<p class="activity-panel-message">Loading…</p>';

    const tomorrowObj = addDays(todayDate, 1);
    const maxDateObj = addDays(todayDate, 365);
    const fromKey = getLocalDateKey(tomorrowObj);
    const toKey = getLocalDateKey(maxDateObj);

    try {
      loadFromLocalStorage();
      if (supabaseClient && currentUserId && currentUserId !== 'anonymous') {
        await loadRange(fromKey, toKey);
      }

      // Collect all dates strictly AFTER today that have at least one valid slot
      const savedDates = [];
      const todayStr = getLocalDateKey(todayDate);

      // Check dates in chronological order from tomorrow up to 365 days
      for (let i = 1; i <= 365; i++) {
        const dKey = getLocalDateKey(addDays(todayDate, i));
        if (dKey <= todayStr) continue;
        const dayData = state.days[dKey];
        const validSlots = getValidSlotsForDay(dayData, dKey);
        if (validSlots.length > 0) {
          savedDates.push({
            dateKey: dKey,
            slotsCount: validSlots.length,
          });
        }
      }

      upcomingDatesContainer.innerHTML = '';

      if (savedDates.length === 0) {
        const emptyP = document.createElement('p');
        emptyP.className = 'activity-panel-message';
        emptyP.style.textAlign = 'left';
        emptyP.style.padding = '16px 0';
        emptyP.textContent = 'You have not saved any upcoming event yet.';
        upcomingDatesContainer.appendChild(emptyP);
        return;
      }

      const grid = document.createElement('div');
      grid.className = 'upcoming-date-buttons-grid';
      grid.setAttribute('role', 'group');
      grid.setAttribute('aria-label', 'Saved Upcoming Dates');

      savedDates.forEach(item => {
        const dObj = parseLocalDateKey(item.dateKey);
        const formattedDate = formatFullDisplayDate(dObj); // e.g. "Thu, 12 Nov 2026"

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn-upcoming-date';
        btn.textContent = formattedDate;
        btn.setAttribute('aria-label', `View saved schedule for ${formattedDate}`);

        btn.addEventListener('click', () => {
          openUpcomingEventDetailsPageC(item.dateKey);
        });

        grid.appendChild(btn);
      });

      upcomingDatesContainer.appendChild(grid);
    } catch (err) {
      console.error('Failed to load upcoming dates:', err);
      upcomingDatesContainer.innerHTML = '';

      const errP = document.createElement('p');
      errP.className = 'activity-panel-message';
      errP.textContent = 'Could not load your schedule.';

      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'btn btn-secondary';
      retryBtn.style.minHeight = '44px';
      retryBtn.style.marginTop = '8px';
      retryBtn.textContent = 'Retry';
      retryBtn.addEventListener('click', () => loadAndRenderPageASavedDates());

      upcomingDatesContainer.appendChild(errP);
      upcomingDatesContainer.appendChild(retryBtn);
    }
  }

  // --- PAGE C: SAVED UPCOMING EVENT DETAILS (ONE DATE) ---
  async function openUpcomingEventDetailsPageC(dateKey) {
    pageCSelectedDateKey = dateKey;
    switchView('upcomingEventDetails');

    const dObj = parseLocalDateKey(dateKey);
    const formattedDate = formatFullDisplayDate(dObj);

    if (upcomingEventDetailsTitle) {
      upcomingEventDetailsTitle.textContent = formattedDate;
    }

    if (!upcomingEventDetailsContent) return;
    upcomingEventDetailsContent.innerHTML = '<p class="activity-panel-message">Loading…</p>';

    try {
      loadFromLocalStorage();
      if (supabaseClient && currentUserId && currentUserId !== 'anonymous') {
        await loadRange(dateKey, dateKey);
      }

      const dayData = state.days[dateKey];
      const validSlots = getValidSlotsForDay(dayData, dateKey);

      upcomingEventDetailsContent.innerHTML = '';

      if (validSlots.length === 0) {
        const emptyP = document.createElement('p');
        emptyP.className = 'activity-panel-message';
        emptyP.style.textAlign = 'left';
        emptyP.style.padding = '16px 0';
        emptyP.textContent = 'No saved event for this date.';
        upcomingEventDetailsContent.appendChild(emptyP);
        return;
      }

      const ul = document.createElement('ul');
      ul.className = 'upcoming-detail-list';

      validSlots.forEach(slotItem => {
        const li = document.createElement('li');
        li.className = 'upcoming-detail-card';

        const row = document.createElement('div');
        row.className = 'upcoming-detail-row';

        // Starting Time
        const startItem = document.createElement('div');
        startItem.className = 'upcoming-detail-item';
        const startLbl = document.createElement('span');
        startLbl.className = 'upcoming-detail-label';
        startLbl.textContent = 'Starting time:';
        const startVal = document.createElement('span');
        startVal.className = 'upcoming-detail-value';
        startVal.textContent = formatMinutesTo12Hour(slotItem.startMinutes);
        startItem.appendChild(startLbl);
        startItem.appendChild(startVal);
        row.appendChild(startItem);

        // Ending Time
        const endItem = document.createElement('div');
        endItem.className = 'upcoming-detail-item';
        const endLbl = document.createElement('span');
        endLbl.className = 'upcoming-detail-label';
        endLbl.textContent = 'Ending time:';
        const endVal = document.createElement('span');
        endVal.className = 'upcoming-detail-value';
        endVal.textContent = formatMinutesTo12Hour(slotItem.endMinutes);
        endItem.appendChild(endLbl);
        endItem.appendChild(endVal);
        row.appendChild(endItem);

        li.appendChild(row);

        // Work
        const workLabel = document.createElement('div');
        workLabel.className = 'upcoming-detail-work-label';
        workLabel.textContent = 'Work:';
        li.appendChild(workLabel);

        const workText = document.createElement('div');
        const taskContent = (slotItem.taskText || '').trim();
        if (taskContent) {
          workText.className = 'upcoming-detail-work-text';
          workText.textContent = taskContent;
        } else {
          workText.className = 'upcoming-detail-work-text muted';
          workText.textContent = 'No task written';
        }
        li.appendChild(workText);

        // Actions: Edit and Cancel buttons at the end of each slot, in the right-side corner
        const actionsDiv = document.createElement('div');
        actionsDiv.className = 'upcoming-detail-actions';

        // Edit button
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn-upcoming-slot-edit';
        editBtn.setAttribute('aria-label', `Edit slot on ${dateKey}`);
        editBtn.innerHTML = `
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M12 20h9"></path>
            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
          </svg>
          <span>Edit</span>
        `;
        editBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const targetIndex = typeof slotItem.slotIndex === 'number' ? slotItem.slotIndex : 0;
          openEditSlotModal(targetIndex, dateKey);
        });
        actionsDiv.appendChild(editBtn);

        // Cancel button
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn-upcoming-slot-cancel';
        cancelBtn.setAttribute('aria-label', `Cancel slot on ${dateKey}`);
        cancelBtn.innerHTML = `
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
          <span>Cancel</span>
        `;
        cancelBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const currentDay = state.days[dateKey];
          if (!currentDay || !Array.isArray(currentDay.slots)) return;

          const targetIndex = typeof slotItem.slotIndex === 'number' ? slotItem.slotIndex : -1;
          if (targetIndex < 0 || targetIndex >= currentDay.slots.length) return;

          // Remove the selected slot from the schedule
          currentDay.slots.splice(targetIndex, 1);

          // If slots remain, adjust the sequence continuity
          if (currentDay.slots.length > 0) {
            let prevEnd = currentDay.slots[0].start || currentDay.startMinutes || 0;
            if (targetIndex === 0) {
              // If the first slot was removed, align day startMinutes to the new first slot
              currentDay.startMinutes = currentDay.slots[0].start;
              prevEnd = currentDay.slots[0].end;
            }
            for (let j = Math.max(1, targetIndex); j < currentDay.slots.length; j++) {
              const s = currentDay.slots[j];
              const dur = (typeof s.end === "number" && typeof s.start === "number" && s.end > s.start)
                ? (s.end - s.start)
                : (s.end ? Math.max(30, s.end - prevEnd) : 60);
              s.start = prevEnd;
              s.end = prevEnd + dur;
              prevEnd = s.end;
            }
            const lastSlot = currentDay.slots[currentDay.slots.length - 1];
            if (lastSlot && typeof lastSlot.end === "number") {
              currentDay.endMinutes = lastSlot.end;
            }
          }

          // Save immediately to persistent storage (localStorage & Supabase)
          saveStorage(dateKey);

          // Refresh the Upcoming Event Details view
          openUpcomingEventDetailsPageC(dateKey);
        });
        actionsDiv.appendChild(cancelBtn);

        li.appendChild(actionsDiv);

        ul.appendChild(li);
      });

      upcomingEventDetailsContent.appendChild(ul);
    } catch (err) {
      console.error('Failed to load date details:', err);
      upcomingEventDetailsContent.innerHTML = '';

      const errP = document.createElement('p');
      errP.className = 'activity-panel-message';
      errP.textContent = 'Could not load this date.';

      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'btn btn-secondary';
      retryBtn.style.minHeight = '44px';
      retryBtn.style.marginTop = '8px';
      retryBtn.textContent = 'Retry';
      retryBtn.addEventListener('click', () => openUpcomingEventDetailsPageC(dateKey));

      upcomingEventDetailsContent.appendChild(errP);
      upcomingEventDetailsContent.appendChild(retryBtn);
    }
  }

  // Bind Listeners for Upcoming Schedule
  if (upcomingAddScheduleBtn) {
    upcomingAddScheduleBtn.addEventListener('click', () => {
      const tomorrowStr = getLocalDateKey(addDays(todayDate, 1));
      selectedDateKey = tomorrowStr;
      initSettingsView();
      switchView('settings');
      if (startInput) startInput.focus();
    });
  }

  if (upcomingEventDetailsBackBtn) {
    upcomingEventDetailsBackBtn.addEventListener('click', () => {
      openUpcomingSchedulePageA();
    });
  }

  if (btnActivityPrev) {
    btnActivityPrev.addEventListener('click', () => {
      loadAndShowActivity('previous');
    });
  }

  if (btnActivityToday) {
    btnActivityToday.addEventListener('click', () => {
      loadAndShowActivity('today');
    });
  }

  if (btnActivityUpcoming) {
    btnActivityUpcoming.addEventListener('click', () => {
      openUpcomingSchedulePageA();
    });
  }

  if (summaryUpcomingBtn) {
    summaryUpcomingBtn.addEventListener('click', () => {
      openUpcomingSchedulePageA();
    });
  }


  // Week Review Event Listeners
  if (btnActivityWeekReview) {
    btnActivityWeekReview.addEventListener('click', () => {
      openWeekReview();
    });
  }

  // --- MY WEEK REVIEW SYSTEM ---
  function escapeHtml(str) {
    if (typeof str !== 'string') return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function getCurrentWeekRange(refDate = todayDate) {
    const day = refDate.getDay(); // 0 is Sun, 1 is Mon, ... 6 is Sat
    const diffToMonday = day === 0 ? -6 : 1 - day;
    const monday = addDays(refDate, diffToMonday);
    const sunday = addDays(monday, 6);
    return { monday, sunday };
  }

  async function openWeekReview() {
    flushPendingDebouncedSave();
    switchView('weekReview');
    if (weekReviewContent) {
      weekReviewContent.innerHTML = '<p class="activity-panel-message">Preparing your personal weekly story… ✨</p>';
    }

    const { monday, sunday } = getCurrentWeekRange(todayDate);
    const mondayKey = getLocalDateKey(monday);
    const sundayKey = getLocalDateKey(sunday);

    try {
      loadFromLocalStorage();
      if (supabaseClient && currentUserId && currentUserId !== 'anonymous') {
        await loadRange(mondayKey, sundayKey);
      }
    } catch (e) {
      console.warn('Error loading week review data from Supabase:', e);
    }

    renderWeekReview(monday, sunday);
  }

  function renderWeekReview(monday, sunday) {
    if (!weekReviewContent) return;
    weekReviewContent.innerHTML = '';

    const monthsShort = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const daysData = [];

    let totalSlotsCount = 0;
    let completedSlotsCount = 0;
    let unfinishedSlotsCount = 0;
    let unmarkedSlotsCount = 0;
    let totalMinutesFocused = 0;

    const allCompletedTasks = [];
    const allMissedTasks = [];

    for (let i = 0; i < 7; i++) {
      const dObj = addDays(monday, i);
      const key = getLocalDateKey(dObj);
      const dayData = state.days[key];
      const validSlots = (dayData && Array.isArray(dayData.slots))
        ? dayData.slots.filter(s => !isSlotEmpty(s))
        : [];

      const dayCompleted = [];
      const dayMissed = [];

      validSlots.forEach(s => {
        totalSlotsCount++;
        const duration = (s.end !== null && s.start !== null && s.end > s.start) ? (s.end - s.start) : 0;
        const taskLabel = (typeof s.taskText === "string" ? s.taskText : (s.text || "")).trim() || "Focus Task";

        if (s.status === 'COMPLETED') {
          completedSlotsCount++;
          totalMinutesFocused += duration;
          allCompletedTasks.push(taskLabel);
          dayCompleted.push(taskLabel);
        } else if (s.status === 'NOT_COMPLETED') {
          unfinishedSlotsCount++;
          allMissedTasks.push(taskLabel);
          dayMissed.push(taskLabel);
        } else {
          unmarkedSlotsCount++;
          totalMinutesFocused += duration;
        }
      });

      daysData.push({
        dObj,
        key,
        slots: validSlots,
        dayName: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][i],
        completed: dayCompleted,
        missed: dayMissed
      });
    }

    const completionRate = totalSlotsCount > 0 ? Math.round((completedSlotsCount / totalSlotsCount) * 100) : 0;
    const hoursFocused = (totalMinutesFocused / 60).toFixed(1);
    const fromStr = `${monday.getDate()} ${monthsShort[monday.getMonth()]}`;
    const toStr = `${sunday.getDate()} ${monthsShort[sunday.getMonth()]} ${sunday.getFullYear()}`;

    // Main Container
    const container = document.createElement('div');
    container.className = 'week-review-container';

    // 1. My Weekly Diary Story Section (Replaces the top stats box)
    const diaryBook = document.createElement('div');
    diaryBook.className = 'vintage-diary-book';

    // Header with stickers, title and date
    const headerDecor = document.createElement('div');
    headerDecor.className = 'diary-header-decor';
    headerDecor.innerHTML = `
      <div class="diary-top-stickers">
        <span class="diary-sticker-icon" title="Flowers">🌸</span>
        <span class="diary-sticker-icon" title="Cute Smiley">😊</span>
        <span class="diary-sticker-icon" title="Lovely Doll">🧸</span>
        <span class="diary-sticker-icon" title="Sparkles">✨</span>
        <span class="diary-sticker-icon" title="Rose">🌹</span>
      </div>
      <h2 class="diary-title-handwritten">My Weekly Diary &amp; Story</h2>
      <div class="diary-date-stamp">🌿 Week of ${fromStr} – ${toStr} • Personal Journal Notes ☕</div>
      <div class="diary-stats-ribbon">
        <span class="diary-stat-tag">🎯 Planned: ${totalSlotsCount}</span>
        <span class="diary-stat-tag" style="color: #1e6935;">✅ Completed: ${completedSlotsCount}</span>
        <span class="diary-stat-tag" style="color: #991b1b;">⏳ Missed: ${unfinishedSlotsCount}</span>
        <span class="diary-stat-tag" style="color: #6b21a8;">⏱️ Focus: ${hoursFocused} hrs</span>
        <span class="diary-stat-tag" style="color: #1d4ed8;">📊 Success Rate: ${completionRate}%</span>
      </div>
    `;
    diaryBook.appendChild(headerDecor);

    // Continuous handwritten conversational diary story
    const storyBody = document.createElement('div');
    storyBody.className = 'diary-story-body';

    let storyHtml = '';

    // Warm Opening
    storyHtml += `
      <p class="diary-paragraph">
        <strong>Dear Diary &amp; my dear friend,</strong> 🌷<br/>
        As I sit down with a gentle cup of warm tea today, looking back through every page and hour of this week, my heart feels so full. Every week has its own heartbeat, its quiet victories, and moments that teach us patience. Looking at my planner, I set out to tackle <strong>${totalSlotsCount} activities</strong>, pouring in over <strong>${hoursFocused} hours</strong> of honest, deep concentration!
      </p>
    `;

    // Interlude 1: Cute divider
    storyHtml += `
      <div class="diary-decor-divider" aria-hidden="true">
        <div class="diary-decor-line"></div>
        <div class="diary-decor-icons">🌸 🧸 🍃 🧸 🌸</div>
        <div class="diary-decor-line"></div>
      </div>
    `;

    // Completed Tasks Narrative
    if (completedSlotsCount > 0) {
      const topWins = allCompletedTasks.slice(0, 6);
      const winsListFormatted = topWins.map(t => `<span class="diary-highlight-completed">“${escapeHtml(t)}”</span>`).join(', ');
      storyHtml += `
        <p class="diary-paragraph">
          Let’s take a joyful moment to celebrate what got done! 🎉 You poured real passion and focus into finishing <strong>${completedSlotsCount} tasks</strong>. Remember how good it felt checking off ${winsListFormatted}${allCompletedTasks.length > 6 ? ` and ${allCompletedTasks.length - 6} other wonderful goals` : ''}? That wasn't just luck; that was your sheer persistence showing up day after day! Every completed slot brought you one step closer to where you want to be in life. You should feel truly proud of yourself! 🌼💛
        </p>
      `;
    } else {
      storyHtml += `
        <p class="diary-paragraph">
          This was a quiet, gentle week where things were just finding their rhythm. Even when no tasks were marked as finished yet, simply opening up your planner, holding yourself accountable, and setting your intentions is a deeply brave act. A blank page is never an empty page — it is an invitation for fresh magic. 🌿✨
        </p>
      `;
    }

    // Daily Walkthrough
    const activeDays = daysData.filter(d => d.slots.length > 0);
    if (activeDays.length > 0) {
      storyHtml += `
        <p class="diary-paragraph">
          Looking back at the day-by-day journey:
      `;
      const dailySentences = daysData.map(d => {
        if (d.slots.length === 0) {
          return `On <em>${d.dayName}</em>, you took a calm, restful breather to recharge your energy ☕.`;
        }
        if (d.completed.length === d.slots.length) {
          return `<em>${d.dayName}</em> was an absolute masterpiece where you conquered everything you planned (${d.completed.map(t => `“${escapeHtml(t)}”`).join(', ')}) 🌟!`;
        }
        if (d.completed.length > 0 && d.missed.length > 0) {
          return `On <em>${d.dayName}</em>, you successfully completed ${d.completed.map(t => `“${escapeHtml(t)}”`).join(', ')}, while leaving ${d.missed.map(t => `“${escapeHtml(t)}”`).join(', ')} to rest for another time 👍.`;
        }
        if (d.completed.length > 0) {
          return `<em>${d.dayName}</em> gave you great steady momentum with ${d.completed.map(t => `“${escapeHtml(t)}”`).join(', ')} ✨.`;
        }
        return `On <em>${d.dayName}</em>, you had planned ${d.missed.map(t => `“${escapeHtml(t)}”`).join(', ')}, and while the day shifted, your heart was right there trying 🌱.`;
      });

      storyHtml += ' ' + dailySentences.join(' ') + `</p>`;
    }

    // Interlude 2: Flowers & Doll divider
    storyHtml += `
      <div class="diary-decor-divider" aria-hidden="true">
        <div class="diary-decor-line"></div>
        <div class="diary-decor-icons">🎀 🌻 🧸 🌻 🎀</div>
        <div class="diary-decor-line"></div>
      </div>
    `;

    // Caring Reflections on Missed / Skipped Tasks
    if (unfinishedSlotsCount > 0) {
      const missedListFormatted = allMissedTasks.slice(0, 5).map(t => `<span class="diary-highlight-missed">“${escapeHtml(t)}”</span>`).join(', ');
      storyHtml += `
        <p class="diary-paragraph">
          Now, let's talk about the items that were missed or skipped this week — tasks like ${missedListFormatted}${allMissedTasks.length > 5 ? ` and a few others` : ''}. Please listen closely, my friend: <em>missing a task does not mean you failed.</em> 🤗 Sometimes energy dips, unexpected life surprises happen, or a task simply felt heavier than anticipated. In this diary, missed tasks are not judged; they are gentle compass markers guiding us. We can break them down into lighter, smaller 20-minute bites, or simply welcome them with a smiling face next week. Give yourself kindness and grace! 💕🌈
        </p>
      `;
    } else if (totalSlotsCount > 0) {
      storyHtml += `
        <p class="diary-paragraph">
          Looking closely, there wasn't a single missed task left behind in your schedule this week! 🎯 What a rare and delightful feat of focus! Give yourself a warm hug for following through with your commitments so gracefully. 🌺💫
        </p>
      `;
    }

    // Looking Ahead & Loving Sign-off
    storyHtml += `
      <p class="diary-paragraph">
        As this week gently folds its pages into memory, take a deep, refreshing breath. Relax your shoulders. You worked hard, you learned, you grew, and you are becoming stronger and calmer with every passing day. Next week brings an untouched morning sun and brand-new opportunities waiting just for you. Believe in yourself, keep your smile bright, and know that you are doing so wonderfully well! 🌸✨🧸
      </p>

      <div class="diary-signoff">
        <div class="diary-signoff-line">With love, warm smiles &amp; cheer, 💖🌼</div>
        <div class="diary-signature">Your Weekly Companion &amp; Friend ✨🧸</div>
      </div>
    `;

    storyBody.innerHTML = storyHtml;
    diaryBook.appendChild(storyBody);
    container.appendChild(diaryBook);

    // 2. Chapters of Your Week (Displayed below the diary story, in order)
    const storySection = document.createElement('div');
    storySection.className = 'week-story-section';

    const storyHeading = document.createElement('h3');
    storyHeading.className = 'week-story-heading';
    storyHeading.innerHTML = `<span>📖</span> Chapters of Your Week`;
    storySection.appendChild(storyHeading);

    const chapterTitles = [
      { prefix: "Chapter 1", emoji: "🌅", theme: "Monday — Setting the Tone" },
      { prefix: "Chapter 2", emoji: "⚡", theme: "Tuesday — Building Momentum" },
      { prefix: "Chapter 3", emoji: "🎯", theme: "Wednesday — The Mid-Week Anchor" },
      { prefix: "Chapter 4", emoji: "🚀", theme: "Thursday — Pushing Forward" },
      { prefix: "Chapter 5", emoji: "🏁", theme: "Friday — The Final Lap" },
      { prefix: "Chapter 6", emoji: "🌿", theme: "Saturday — Weekend Reflection" },
      { prefix: "Chapter 7", emoji: "☀️", theme: "Sunday — Rest & Renewal" },
    ];

    daysData.forEach((dayItem, idx) => {
      const chapterInfo = chapterTitles[idx];
      const dateFormatted = `${dayItem.dObj.getDate()} ${monthsShort[dayItem.dObj.getMonth()]}`;
      const hasSlots = dayItem.slots.length > 0;

      const chapterCard = document.createElement('div');
      chapterCard.className = 'week-chapter-card';

      if (!hasSlots) {
        chapterCard.innerHTML = `
          <div class="week-chapter-header">
            <div class="week-chapter-title">
              <span>${chapterInfo.emoji}</span>
              <span>${chapterInfo.prefix}: ${chapterInfo.theme}</span>
            </div>
            <span class="week-chapter-date">${dateFormatted}</span>
          </div>
          <div class="week-chapter-empty">
            <span>☕</span>
            <span>No work on this day.</span>
          </div>
        `;
      } else {
        const completedDaySlots = dayItem.slots.filter(s => s.status === 'COMPLETED');
        const unfinishedDaySlots = dayItem.slots.filter(s => s.status === 'NOT_COMPLETED');

        // Short, concise descriptions as requested
        let narrative = "";
        if (completedDaySlots.length === dayItem.slots.length) {
          narrative = `Completed all ${completedDaySlots.length} task(s) today.`;
        } else if (completedDaySlots.length > 0 && unfinishedDaySlots.length > 0) {
          narrative = `Finished ${completedDaySlots.length} task(s), ${unfinishedDaySlots.length} task(s) remaining.`;
        } else if (completedDaySlots.length > 0) {
          narrative = `Completed ${completedDaySlots.length} focus task(s).`;
        } else {
          narrative = `Planned ${dayItem.slots.length} task(s) for today.`;
        }

        const taskItemsHtml = dayItem.slots.map(s => {
          const taskLabel = (typeof s.taskText === "string" ? s.taskText : (s.text || "")).trim() || "Planned Activity";
          const timeLabel = (s.start !== null && s.end !== null) ? `${minutesToTimeString(s.start)} – ${minutesToTimeString(s.end)}` : "";
          let itemClass = "unmarked";
          let badgeText = "Planned";

          if (s.status === 'COMPLETED') {
            itemClass = "completed";
            badgeText = "✓ Completed";
          } else if (s.status === 'NOT_COMPLETED') {
            itemClass = "unfinished";
            badgeText = "⏳ Incomplete";
          }

          return `
            <div class="week-task-item ${itemClass}">
              <div class="week-task-left">
                <span class="week-task-badge">${badgeText}</span>
                <span class="week-task-text">${escapeHtml(taskLabel)}</span>
              </div>
              <span class="week-task-time">${escapeHtml(timeLabel)}</span>
            </div>
          `;
        }).join('');

        chapterCard.innerHTML = `
          <div class="week-chapter-header">
            <div class="week-chapter-title">
              <span>${chapterInfo.emoji}</span>
              <span>${chapterInfo.prefix}: ${chapterInfo.theme}</span>
            </div>
            <span class="week-chapter-date">${dateFormatted} • ${dayItem.slots.length} slot(s)</span>
          </div>
          <p class="week-chapter-narrative">${escapeHtml(narrative)}</p>
          <div class="week-chapter-tasks">
            ${taskItemsHtml}
          </div>
        `;
      }

      storySection.appendChild(chapterCard);
    });

    container.appendChild(storySection);

    weekReviewContent.appendChild(container);
  }

  // --- TODAY'S WORK PROGRESS SYSTEM ON HOME ---
  let todayProgressTimer = null;
  let summaryRuleTimer = null;
  let cachedTodaySlots = []; // valid slots with text for today

  function getDeviceCurrentMinutes() {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  }

  function getTodayWorkProgressSlots() {
    const todayStr = getLocalDateKey(todayDate);
    const dayData = state.days[todayStr];
    if (!dayData || !Array.isArray(dayData.slots)) return [];

    const result = [];
    dayData.slots.forEach((s, idx) => {
      const sStart = getEffectiveSlotStart(dayData, idx);
      const sEnd = typeof s.end === "number" ? s.end : null;
      if (sStart !== null && sEnd !== null && !isNaN(sStart) && !isNaN(sEnd)) {
        const text = (typeof s.taskText === "string" ? s.taskText : (s.text || "")).trim();
        if (text.length > 0) {
          result.push({
            slotIndex: idx,
            slotNumber: idx + 1,
            startMinutes: sStart,
            endMinutes: sEnd,
            taskText: text,
            status: s.status || "NONE",
            markedAt: s.markedAt || null,
          });
        }
      }
    });

    result.sort((a, b) => a.startMinutes - b.startMinutes);
    return result;
  }

  async function loadAndRenderTodayWorkProgress() {
    if (!homeTodayProgressContent) return;

    // Check date change / rollover
    checkDateRollover();

    homeTodayProgressContent.innerHTML = '';
    const loadingP = document.createElement('p');
    loadingP.className = 'today-progress-message';
    loadingP.textContent = 'Loading…';
    homeTodayProgressContent.appendChild(loadingP);

    const todayStr = getLocalDateKey(todayDate);

    try {
      loadFromLocalStorage();
      if (supabaseClient && currentUserId && currentUserId !== 'anonymous') {
        await loadRange(todayStr, todayStr);
      }

      cachedTodaySlots = getTodayWorkProgressSlots();
      renderTodayWorkProgressInPlace();
      syncTodayDayScheduleButtonFromState();
    } catch (err) {
      console.warn('Failed to load today work progress:', err);
      homeTodayProgressContent.innerHTML = '';

      const errP = document.createElement('p');
      errP.className = 'today-progress-message';
      errP.textContent = 'Could not load today’s work.';

      const retryBtn = document.createElement('button');
      retryBtn.type = 'button';
      retryBtn.className = 'btn btn-secondary';
      retryBtn.style.minHeight = '44px';
      retryBtn.style.marginTop = '10px';
      retryBtn.textContent = 'Retry';
      retryBtn.addEventListener('click', () => {
        loadAndRenderTodayWorkProgress();
      });

      homeTodayProgressContent.appendChild(errP);
      homeTodayProgressContent.appendChild(retryBtn);
    }
  }

  function renderTodayWorkProgressInPlace() {
    if (!homeTodayProgressContent) return;

    if (!cachedTodaySlots || cachedTodaySlots.length === 0) {
      homeTodayProgressContent.innerHTML = '';
      const emptyP = document.createElement('p');
      emptyP.className = 'today-progress-message';
      emptyP.textContent = 'No work with details is scheduled for today.';
      homeTodayProgressContent.appendChild(emptyP);
      return;
    }

    const currentMin = getDeviceCurrentMinutes();

    let ul = homeTodayProgressContent.querySelector('.today-progress-list');
    if (!ul) {
      homeTodayProgressContent.innerHTML = '';
      ul = document.createElement('ul');
      ul.className = 'today-progress-list';
      homeTodayProgressContent.appendChild(ul);
    }

    // Render / update each row
    const renderedIndices = new Set();
    cachedTodaySlots.forEach((slotItem) => {
      renderedIndices.add(String(slotItem.slotIndex));
      const isRunning = slotItem.startMinutes <= currentMin && currentMin < slotItem.endMinutes;
      const timeRangeText = `${formatMinutesTo12Hour(slotItem.startMinutes)} - ${formatMinutesTo12Hour(slotItem.endMinutes)}`;

      let statusKind = 'unmarked';
      let statusWord = 'Not marked yet';
      let statusSymbol = '';

      if (slotItem.status === 'COMPLETED') {
        statusKind = 'completed';
        statusWord = '✓ Completed';
      } else if (slotItem.status === 'CANCELLED') {
        statusKind = 'cancelled';
        statusWord = 'Cancelled';
      } else if (slotItem.status === 'NOT_COMPLETED') {
        statusKind = 'not-completed';
        statusWord = '✗ Not Completed';
      } else if (currentMin < slotItem.startMinutes) {
        statusKind = 'upcoming';
        statusWord = 'Upcoming';
      } else {
        statusKind = 'unmarked';
        statusWord = 'Not marked yet';
      }

      let li = ul.querySelector(`li[data-slot-idx="${slotItem.slotIndex}"]`);
      if (!li) {
        li = document.createElement('li');
        li.className = 'today-progress-item';
        li.dataset.slotIdx = String(slotItem.slotIndex);

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'today-progress-btn';

        const timeCol = document.createElement('div');
        timeCol.className = 'today-slot-time-col';

        const badgeNow = document.createElement('span');
        badgeNow.className = 'today-slot-badge-now';
        badgeNow.textContent = 'Now';
        badgeNow.style.display = 'none';

        const timeSpan = document.createElement('span');
        timeSpan.className = 'today-slot-time-range';
        timeSpan.textContent = timeRangeText;

        timeCol.appendChild(badgeNow);
        timeCol.appendChild(timeSpan);

        const bodyCol = document.createElement('div');
        bodyCol.className = 'today-slot-body-col';

        const workDiv = document.createElement('div');
        workDiv.className = 'today-slot-work-text';
        workDiv.textContent = slotItem.taskText;

        const statusDiv = document.createElement('div');
        statusDiv.className = 'today-slot-status-label';
        statusDiv.textContent = statusWord;

        bodyCol.appendChild(workDiv);
        bodyCol.appendChild(statusDiv);

        btn.appendChild(timeCol);
        btn.appendChild(bodyCol);

        // Click handler: opens today's planner at that slot
        btn.addEventListener('click', () => {
          openTodayPlannerAtSlot(slotItem.slotIndex);
        });

        li.appendChild(btn);
      }

      ul.appendChild(li);

      // Update classes and dynamic elements in place
      const rowBtn = li.querySelector('.today-progress-btn');
      if (rowBtn) {
        rowBtn.className = 'today-progress-btn status-' + statusKind + (isRunning ? ' is-current-slot' : '');

        const badge = rowBtn.querySelector('.today-slot-badge-now');
        if (badge) {
          badge.style.display = isRunning ? 'inline-flex' : 'none';
        }

        const timeSpan = rowBtn.querySelector('.today-slot-time-range');
        if (timeSpan) {
          timeSpan.textContent = timeRangeText;
        }

        const statusLabel = rowBtn.querySelector('.today-slot-status-label');
        if (statusLabel) {
          statusLabel.textContent = statusWord;
        }

        const workEl = rowBtn.querySelector('.today-slot-work-text');
        if (workEl) {
          workEl.textContent = slotItem.taskText;
        }

        // Accessible label
        const statusAccessible = slotItem.status === 'COMPLETED' ? 'Completed' : (slotItem.status === 'CANCELLED' ? 'Cancelled' : (slotItem.status === 'NOT_COMPLETED' ? 'Not Completed' : (currentMin < slotItem.startMinutes ? 'Upcoming' : 'Not marked yet')));
        rowBtn.setAttribute('aria-label', `Open slot ${slotItem.slotNumber}: ${timeRangeText}, ${slotItem.taskText}, ${statusAccessible}.`);
      }
    });

    // Clean up any stale DOM items no longer in cachedTodaySlots
    Array.from(ul.querySelectorAll('li[data-slot-idx]')).forEach(li => {
      if (!renderedIndices.has(li.dataset.slotIdx)) {
        li.remove();
      }
    });
  }

  function openTodayPlannerAtSlot(slotIdx) {
    flushPendingDebouncedSave();
    const todayStr = getLocalDateKey(todayDate);
    selectedDateKey = todayStr;
    updateDateButtonsState();

    const dayData = getCurrentDayData();
    if (!dayData) return;

    currentSlotIndex = slotIdx;
    renderSlotPage();
    switchView('slot');
  }

  function checkDateRollover() {
    const currentRealToday = new Date();
    const currentTodayStr = getLocalDateKey(currentRealToday);
    const existingTodayStr = getLocalDateKey(todayDate);
    if (currentTodayStr !== existingTodayStr) {
      todayDate = currentRealToday;
      selectedDateKey = currentTodayStr;
      selectedPreviousWorkDateKey = getLocalDateKey(addDays(todayDate, -1));
      updateDateButtonsState();
    }
  }

  function updateHomeUnfinishedBanner() {
    if (!homeUnfinishedBanner || !homeUnfinishedDetails) return;

    const todayStr = getLocalDateKey(todayDate);
    const dayData = state.days[todayStr];

    if (!dayData || !Array.isArray(dayData.slots) || dayData.slots.length === 0) {
      homeUnfinishedBanner.style.display = 'none';
      return;
    }

    // Has at least one slot with non-empty typed text
    const hasTypedText = dayData.slots.some(s => s && ((s.taskText && s.taskText.trim().length > 0) || (s.text && s.text.trim().length > 0)));
    const finished = isScheduleFinished(dayData);
    const saved = Boolean(dayData.savedAt);

    if (hasTypedText && !finished && !saved) {
      // Find the last slot of today in time order
      const lastSlotIndex = dayData.slots.length - 1;
      const slot = dayData.slots[lastSlotIndex];
      const slotNumber = lastSlotIndex + 1;

      const startMin = typeof slot.start === 'number' ? slot.start : (typeof dayData.startMinutes === 'number' ? dayData.startMinutes : MIN_WORK_TIME);
      const startStr = formatMinutesTo12Hour(startMin);

      let timeText = '';
      if (typeof slot.end === 'number' && !isNaN(slot.end)) {
        timeText = `${startStr} - ${formatMinutesTo12Hour(slot.end)}`;
      } else {
        timeText = `${startStr} - (finish time not chosen)`;
      }

      const rawTask = (slot.taskText || slot.text || '').trim();
      let workText = rawTask || 'not typed yet';
      if (workText.length > 120) {
        workText = workText.slice(0, 120) + '…';
      }

      homeUnfinishedDetails.textContent = `You stopped at Slot ${slotNumber}: ${timeText}. Work: ${workText}.`;
      homeUnfinishedBanner.style.display = 'flex';
    } else {
      homeUnfinishedBanner.style.display = 'none';
    }
  }

  if (homeUnfinishedContinueBtn) {
    homeUnfinishedContinueBtn.addEventListener('click', () => {
      const todayStr = getLocalDateKey(todayDate);
      selectedDateKey = todayStr;
      updateDateButtonsState();

      const dayData = state.days[todayStr];
      if (!dayData || !Array.isArray(dayData.slots) || dayData.slots.length === 0) {
        initSettingsView();
        switchView('settings');
        return;
      }

      const lastSlotIndex = dayData.slots.length - 1;
      const lastSlot = dayData.slots[lastSlotIndex];

      // If the slot has no valid Finished By (end is null or NaN): open that slot's page
      if (typeof lastSlot.end !== 'number' || isNaN(lastSlot.end)) {
        openTodayPlannerAtSlot(lastSlotIndex);
        return;
      }

      // If the slot is complete and Finished By is earlier than the day's Ending Time: create and open the next slot
      if (lastSlot.end < dayData.endMinutes) {
        const nextIndex = lastSlotIndex + 1;
        if (dayData.slots.length >= 48) {
          openTodayPlannerAtSlot(lastSlotIndex);
          return;
        }

        const newSlot = {
          id: `slot-${nextIndex + 1}`,
          start: lastSlot.end,
          end: null,
          taskText: '',
          text: '',
          status: 'NONE',
          markedAt: null,
        };
        dayData.slots.push(newSlot);
        saveStorage(todayStr);

        currentSlotIndex = nextIndex;
        renderSlotPage();
        switchView('slot');
        return;
      }

      // Fallback: open the last slot
      openTodayPlannerAtSlot(lastSlotIndex);
    });
  }

  function startLiveTimers() {
    if (todayProgressTimer) clearInterval(todayProgressTimer);
    todayProgressTimer = setInterval(() => {
      checkDateRollover();
      checkInAppReminders();
      // If home view is active, update in place
      if (views.home && views.home.classList.contains('active')) {
        renderTodayWorkProgressInPlace();
        updateHomeUnfinishedBanner();
      }
      // If summary view is active, update muted status of buttons in place
      if (views.summary && views.summary.classList.contains('active')) {
        updateSummaryMarkingRulesInPlace();
      }
    }, 30000); // 30 seconds
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      checkDateRollover();
      checkInAppReminders();
      if (views.home && views.home.classList.contains('active')) {
        renderTodayWorkProgressInPlace();
        updateHomeUnfinishedBanner();
      }
      if (views.summary && views.summary.classList.contains('active')) {
        updateSummaryMarkingRulesInPlace();
      }
    }
  });

  function hasTodaySavedSlots(dayDataOverride = null) {
    const todayStr = getLocalDateKey(todayDate);
    const dayData = dayDataOverride || state.days[todayStr];
    if (!dayData || !Array.isArray(dayData.slots) || dayData.slots.length === 0) return false;
    return dayData.slots.some((s) => {
      if (!s) return false;
      const hasValidEnd = typeof s.end === 'number' && !isNaN(s.end);
      const text = (typeof s.taskText === 'string' ? s.taskText : (s.text || '')).trim();
      return hasValidEnd && text.length > 0;
    });
  }

  function syncTodayDayScheduleButtonFromState() {
    const hasSaved = hasTodaySavedSlots();
    const labelText = hasSaved ? 'View My Day' : 'Create Day Schedule';
    if (btnTopDaySchedule) {
      btnTopDaySchedule.textContent = labelText;
      btnTopDaySchedule.setAttribute('aria-label', labelText);
      btnTopDaySchedule.setAttribute('title', hasSaved ? 'View My Day on My Work Board' : 'Create Day Schedule');
      btnTopDaySchedule.dataset.mode = hasSaved ? 'view' : 'create';
      if (views.home && views.home.classList.contains('active')) {
        btnTopDaySchedule.style.display = 'none';
      }
    }
    if (btnDayScheduleCtaLabel) {
      btnDayScheduleCtaLabel.textContent = labelText;
    }
    if (btnDayScheduleCtaIcon) {
      btnDayScheduleCtaIcon.innerHTML = hasSaved
        ? '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path><circle cx="12" cy="12" r="3"></circle>'
        : '<rect x="3" y="4" width="18" height="18" rx="2" ry="2"></rect><line x1="16" y1="2" x2="16" y2="6"></line><line x1="8" y1="2" x2="8" y2="6"></line><line x1="3" y1="10" x2="21" y2="10"></line>';
    }
    if (btnDayScheduleCta) {
      btnDayScheduleCta.setAttribute('aria-label', labelText);
      btnDayScheduleCta.dataset.mode = hasSaved ? 'view' : 'create';
    }
    return hasSaved;
  }

  async function refreshDayScheduleButtonFromSource() {
    const todayStr = getLocalDateKey(todayDate);
    loadFromLocalStorage();
    syncTodayDayScheduleButtonFromState();

    if (supabaseClient && currentUserId && currentUserId !== 'anonymous') {
      if (activeDaySyncPromises[todayStr]) {
        try {
          await activeDaySyncPromises[todayStr];
        } catch (e) {}
      }
      try {
        const { data, error } = await supabaseClient
          .from('planner_days')
          .select('day, start_min, end_min, slots, saved_at')
          .eq('user_id', currentUserId)
          .eq('day', todayStr)
          .maybeSingle();

        if (!error) {
          if (!data) {
            if (state.days[todayStr] && !hasTodaySavedSlots(state.days[todayStr])) {
              // Draft only
            } else if (state.days[todayStr]) {
              delete state.days[todayStr];
              saveToLocalStorage();
            }
          } else {
            const dbStartMin = typeof data.start_min === 'number' ? data.start_min : MIN_WORK_TIME;
            const dbSlots = sanitizeSlots(data.slots || [], dbStartMin);
            if (!hasTodaySavedSlots({ slots: dbSlots })) {
              state.days[todayStr] = {
                startMinutes: dbStartMin,
                endMinutes: typeof data.end_min === 'number' ? data.end_min : MAX_WORK_TIME,
                slots: dbSlots,
                savedAt: typeof data.saved_at === 'string' ? data.saved_at : null,
              };
              saveToLocalStorage();
            } else {
              mergeDayData(todayStr, data.start_min, data.end_min, data.slots, data.saved_at);
              saveToLocalStorage();
            }
          }
          cachedTodaySlots = getTodayWorkProgressSlots();
          if (views.home && views.home.classList.contains('active')) {
            renderTodayWorkProgressInPlace();
            updateHomeUnfinishedBanner();
          }
        }
      } catch (err) {
        console.warn('Could not refresh today schedule state from Supabase:', err);
      }
    }
    return syncTodayDayScheduleButtonFromState();
  }

  if (btnDayScheduleCta) {
    btnDayScheduleCta.addEventListener('click', async () => {
      const todayStr = getLocalDateKey(todayDate);
      const hasSaved = await refreshDayScheduleButtonFromSource();
      if (hasSaved) {
        switchView('home');
        await loadAndRenderTodayWorkProgress();
        updateHomeUnfinishedBanner();
        if (homeTodayProgressCard && typeof homeTodayProgressCard.scrollIntoView === 'function') {
          homeTodayProgressCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      } else {
        selectedDateKey = todayStr;
        updateDateButtonsState();
        initSettingsView();
        switchView('settings');
        if (startInput) startInput.focus();
      }
    });
  }

  async function renderHomeView() {
    updateHomeProverb();
    syncTodayDayScheduleButtonFromState();
    checkInAppReminders();

    // Load today's progress & reconcile button state every time Home opens
    await refreshDayScheduleButtonFromSource();
    await loadAndRenderTodayWorkProgress();
    syncTodayDayScheduleButtonFromState();
    updateHomeUnfinishedBanner();
  }


  async function handleGoToHome(e) {
    if (e && typeof e.preventDefault === 'function') {
      e.preventDefault();
    }

    await proceedGoToHome();
  }

  async function proceedGoToHome() {
    flushPendingDebouncedSave();

    // Reset currentActivityTab so Home shows the default activity selection clean
    currentActivityTab = null;
    updateActivityNavButtonsState(null);

    // If leaving a slot page, perform the exact cleanup as slot back button (clean up new empty slot)
    const dayData = getCurrentDayData();
    if (dayData && Array.isArray(dayData.slots) && typeof currentSlotIndex === "number" && dayData.slots[currentSlotIndex]) {
      if (isSlotEmpty(dayData.slots[currentSlotIndex])) {
        dayData.slots.splice(currentSlotIndex, 1);
        if (dayData.slots.length === 0) {
          dayData.slots = [
            {
              id: "slot-1",
              start: dayData.startMinutes,
              end: null,
              taskText: "",
              status: "NONE",
              markedAt: null,
              alarmEnabled: false,
            },
          ];
        }
        saveStorage(selectedDateKey);
      }
    }

    switchView('home');
    await renderHomeView();
  }

  async function handleTopDayScheduleClick(e) {
    if (e && typeof e.preventDefault === 'function') {
      e.preventDefault();
    }
    const todayStr = getLocalDateKey(todayDate);
    flushPendingDebouncedSave();
    const hasSaved = await refreshDayScheduleButtonFromSource();
    if (hasSaved) {
      await proceedGoToHome();
    } else {
      currentActivityTab = 'today';
      updateActivityNavButtonsState('today');
      const dayData = getCurrentDayData();
      if (dayData && Array.isArray(dayData.slots) && typeof currentSlotIndex === "number" && dayData.slots[currentSlotIndex]) {
        if (isSlotEmpty(dayData.slots[currentSlotIndex])) {
          dayData.slots.splice(currentSlotIndex, 1);
          if (dayData.slots.length === 0) {
            delete state.days[selectedDateKey];
          }
          saveStorage(selectedDateKey);
        }
      }
      selectedDateKey = todayStr;
      updateDateButtonsState();
      initSettingsView();
      switchView('settings');
      if (startInput) startInput.focus();
    }
  }

  async function handleBrandLogoClick(e) {
    if (e && typeof e.preventDefault === 'function') {
      e.preventDefault();
    }
    await proceedGoToHome();
    if (homeTodayProgressCard && homeTodayProgressCard.style.display !== 'none' && typeof homeTodayProgressCard.scrollIntoView === 'function') {
      homeTodayProgressCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  if (btnTopDaySchedule) {
    btnTopDaySchedule.addEventListener('click', handleTopDayScheduleClick);
  }

  if (brandLogoBtn) {
    brandLogoBtn.addEventListener('click', handleBrandLogoClick);
  }

  if (prevSummaryNextBtn) {
    prevSummaryNextBtn.addEventListener('click', () => {
      selectedDateKey = getLocalDateKey(todayDate);
      initSettingsView();
      switchView('settings');
      if (startInput) startInput.focus();
    });
  }

  // Upcoming Work Date Summary Back button -> return to Upcoming Work page preserving calendar-week view & selection
  if (upcomingDateSummaryBackBtn) {
    upcomingDateSummaryBackBtn.addEventListener('click', () => {
      switchView('home');
      loadAndShowActivity('upcoming');
    });
  }

  // --- IN-APP REMINDER SYSTEM ---
  let dismissedReminderSlotIds = new Set();

  async function checkInAppReminders() {
    if (!appReminderBanner || !currentUserId || currentUserId === "anonymous") return;

    const todayStr = getLocalDateKey(todayDate);
    // Ensure today data is loaded
    if (!state.days[todayStr]) {
      try {
        await loadRange(todayStr, todayStr);
      } catch (e) {
        // Ignore
      }
    }

    const todayData = state.days[todayStr];
    if (!todayData || !Array.isArray(todayData.slots)) {
      appReminderBanner.style.display = "none";
      return;
    }

    const now = new Date();
    const currentMins = now.getHours() * 60 + now.getMinutes();

    let matchingSlot = null;
    for (let idx = 0; idx < todayData.slots.length; idx++) {
      const slot = todayData.slots[idx];
      const sStart = getEffectiveSlotStart(todayData, idx);
      const sEnd = typeof slot.end === "number" ? slot.end : null;
      const taskText = (typeof slot.taskText === "string" ? slot.taskText : (slot.text || "")).trim();
      const status = slot.status || "NONE";

      if (
        sEnd !== null &&
        sStart <= currentMins &&
        currentMins < sEnd &&
        taskText !== "" &&
        status !== "COMPLETED" &&
        status !== "CANCELLED"
      ) {
        const slotKey = todayStr + ":" + (slot.id || idx);
        if (!dismissedReminderSlotIds.has(slotKey)) {
          matchingSlot = {
            slot,
            slotKey,
            start: sStart,
            end: sEnd,
            taskText,
          };
          break; // earliest matching slot
        }
      }
    }

    if (matchingSlot) {
      if (reminderBannerTask) {
        reminderBannerTask.textContent = `You scheduled ${matchingSlot.taskText} for this time. It's time to start your work.`;
      }
      if (reminderBannerTiming) {
        reminderBannerTiming.textContent = `Scheduled: ${formatMinutesTo12Hour(matchingSlot.start)} - ${formatMinutesTo12Hour(matchingSlot.end)}`;
      }
      appReminderBanner.style.display = "flex";

      if (reminderDismissBtn) {
        reminderDismissBtn.onclick = () => {
          dismissedReminderSlotIds.add(matchingSlot.slotKey);
          appReminderBanner.style.display = "none";
        };
      }
    } else {
      appReminderBanner.style.display = "none";
    }
  }

  // Check reminders every 30 seconds & on visibilitychange
  setInterval(checkInAppReminders, 30000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      checkInAppReminders();
    }
  });

  // --- VIEW SWITCHING ---
  function clearSummarySaveMessage() {
    clearAllSummarySlotWarnings();
    if (summarySaveMessage) {
      summarySaveMessage.innerHTML = "";
      summarySaveMessage.className = "";
      summarySaveMessage.style.display = "none";
    }
    if (summaryFinishMessage) {
      summaryFinishMessage.innerHTML = "";
      summaryFinishMessage.className = "";
      summaryFinishMessage.style.display = "none";
    }
  }

  function switchView(viewName) {
    if (viewName !== 'summary') {
      clearSummarySaveMessage();
    }
    Object.keys(views).forEach((name) => {
      if (views[name]) {
        views[name].classList.toggle('active', name === viewName);
      }
    });

    // Toggle visibility of top bar controls depending on screen
    if (typeof syncTodayDayScheduleButtonFromState === 'function') {
      syncTodayDayScheduleButtonFromState();
    }
    if (btnTopDaySchedule) {
      // Remove duplicate TOP button on My Work Board (Home); show on all other pages
      btnTopDaySchedule.style.display = viewName === 'home' ? 'none' : 'inline-flex';
    }
    if (btnTopDailySummary) {
      // Hide Daily Work Summary button from all pages as requested
      btnTopDailySummary.style.display = 'none';
    }
    if (btnTopChangePassword) {
      // Show ONLY on Home (My Work Board) page, never on other pages
      btnTopChangePassword.style.display = viewName === 'home' ? 'inline-flex' : 'none';
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // --- DATE NAVIGATION & SELECTION ---
  function updateDateButtonsState() {
    const todayStr = getLocalDateKey(todayDate);
    const yesterdayStr = getLocalDateKey(addDays(todayDate, -1));
    const tomorrowStr = getLocalDateKey(addDays(todayDate, 1));

    btnYesterday.setAttribute('aria-pressed', String(selectedDateKey === yesterdayStr));
    btnToday.setAttribute('aria-pressed', String(selectedDateKey === todayStr));
    btnTomorrow.setAttribute('aria-pressed', String(selectedDateKey === tomorrowStr));

    const selectedObj = parseLocalDateKey(selectedDateKey);
    selectedDateText.textContent = formatFullDisplayDate(selectedObj);
  }

  function openSettingsForDate(dateKey) {
    selectedDateKey = dateKey;
    updateDateButtonsState();

    // Show the Starting Time and Ending Time selection page with microphone hidden until confirmed
    initSettingsView();
    switchView('settings');
    if (startInput) {
      startInput.focus();
    }
  }

  function handleSelectDate(dateKey) {
    flushPendingDebouncedSave();
    clearSummarySaveMessage();
    openSettingsForDate(dateKey);
  }

  btnYesterday.addEventListener('click', () => {
    handleSelectDate(getLocalDateKey(addDays(todayDate, -1)));
  });

  btnToday.addEventListener('click', () => {
    handleSelectDate(getLocalDateKey(todayDate));
  });

  btnTomorrow.addEventListener('click', () => {
    handleSelectDate(getLocalDateKey(addDays(todayDate, 1)));
  });

  // --- SETTINGS VIEW LOGIC ---
  let dateTimeMicConfirmedForSelection = false;
  let settingsStartEdited = false;
  let settingsEndEdited = false;

  function syncDateTimeVoiceMicVisibility() {
    if (!btnDateTimeVoiceMic) return;
    const startVal = startInput ? startInput.value.trim() : '';
    const endVal = endInput ? endInput.value.trim() : '';
    const startParsed = parseFlexibleTime(startVal);
    const endParsed = parseFlexibleTime(endVal);
    const bothValid = Boolean(
      dateTimeMicConfirmedForSelection &&
      startVal &&
      endVal &&
      !startParsed.error &&
      !endParsed.error &&
      startParsed.minutes !== null &&
      endParsed.minutes !== null &&
      endParsed.minutes > startParsed.minutes
    );
    btnDateTimeVoiceMic.style.display = bothValid ? 'inline-flex' : 'none';
  }

  function confirmSettingsTimesSelection(isLiveTyping = false) {
    if (!startInput || !endInput) return;
    const startVal = startInput.value.trim();
    const endVal = endInput.value.trim();
    const startParsed = parseFlexibleTime(startVal);
    const endParsed = parseFlexibleTime(endVal);
    const valid = Boolean(
      startVal &&
      endVal &&
      !startParsed.error &&
      !endParsed.error &&
      startParsed.minutes !== null &&
      endParsed.minutes !== null &&
      endParsed.minutes > startParsed.minutes
    );
    if (!valid) {
      dateTimeMicConfirmedForSelection = false;
      syncDateTimeVoiceMicVisibility();
      return;
    }
    if (isLiveTyping && !(settingsStartEdited || settingsEndEdited)) {
      return;
    }
    dateTimeMicConfirmedForSelection = true;
    persistSettingsTimesIfSafe(selectedDateKey, startParsed.minutes, endParsed.minutes);
    syncDateTimeVoiceMicVisibility();
  }

  function initSettingsView() {
    updateDateButtonsState();
    dateTimeMicConfirmedForSelection = false;
    settingsStartEdited = false;
    settingsEndEdited = false;

    const dayData = getCurrentDayData();
    const startMins = dayData && typeof dayData.startMinutes === "number" ? dayData.startMinutes : null;
    const endMins = dayData && typeof dayData.endMinutes === "number" ? dayData.endMinutes : null;

    startInput.value = startMins !== null ? formatMinutesTo12Hour(startMins) : "";
    endInput.value = endMins !== null ? formatMinutesTo12Hour(endMins) : "";

    clearSettingsErrors();
    syncDateTimeVoiceMicVisibility();

    // Auto-focus starting time input only if user hasn't already focused/edited ending time
    setTimeout(() => {
      if (
        views.settings &&
        views.settings.classList.contains('active') &&
        startInput &&
        !settingsStartEdited &&
        !settingsEndEdited &&
        document.activeElement !== endInput
      ) {
        startInput.focus();
      }
    }, 50);
  }

  function clearSettingsErrors() {
    errorStartTime.style.display = "none";
    errorEndTime.style.display = "none";
  }

  function handleTimeFieldBlur(inputEl) {
    if (!inputEl) return;
    const isSettingsInput = inputEl === startInput || inputEl === endInput;
    const val = inputEl.value.trim();
    if (!val) {
      if (isSettingsInput) {
        confirmSettingsTimesSelection(false);
      }
      return;
    }
    const parsed = parseFlexibleTime(val);
    if (!parsed.error && parsed.minutes !== null) {
      inputEl.value = formatMinutesTo12Hour(parsed.minutes);
    }
    if (!isSettingsInput) return;
    persistSettingsTimesFromInputs();
    if (inputEl === endInput || settingsStartEdited || settingsEndEdited) {
      confirmSettingsTimesSelection(false);
    }
  }

  function persistSettingsTimesIfSafe(dateKey, startMins, endMins) {
    if (!dateKey || typeof startMins !== 'number' || typeof endMins !== 'number' || endMins <= startMins) {
      return false;
    }
    state.lastTimes = { startMinutes: startMins, endMinutes: endMins };
    let dayData = state.days[dateKey];
    if (!dayData) {
      state.days[dateKey] = {
        startMinutes: startMins,
        endMinutes: endMins,
        slots: [],
        savedAt: null,
      };
      saveStorage(dateKey);
      return true;
    }

    const savedSlots = getSavedNonEmptySlotsWithRanges(dayData);
    const affected = findSlotsAffectedByDayRange(dayData, startMins, endMins);
    if (savedSlots.length === 0 || affected.length === 0) {
      dayData.startMinutes = startMins;
      dayData.endMinutes = endMins;
      saveStorage(dateKey);
      return true;
    }

    // Saved slots fall outside [startMins, endMins]; preserve them safely until user resolves Settings dialog
    saveToLocalStorage();
    return false;
  }

  function persistSettingsTimesFromInputs() {
    if (!views.settings || !views.settings.classList.contains('active')) return;
    if (!startInput || !endInput) return;
    const startVal = startInput.value.trim();
    const endVal = endInput.value.trim();
    if (!startVal || !endVal) return;
    const startParsed = parseFlexibleTime(startVal);
    const endParsed = parseFlexibleTime(endVal);
    if (startParsed.error || endParsed.error || startParsed.minutes === null || endParsed.minutes === null) return;
    if (endParsed.minutes <= startParsed.minutes) return;
    persistSettingsTimesIfSafe(selectedDateKey, startParsed.minutes, endParsed.minutes);
  }

  if (startInput) {
    startInput.addEventListener('input', () => {
      settingsStartEdited = true;
      confirmSettingsTimesSelection(true);
    });
    startInput.addEventListener('change', () => {
      settingsStartEdited = true;
      handleTimeFieldBlur(startInput);
    });
    startInput.addEventListener('blur', () => handleTimeFieldBlur(startInput));
    startInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        settingsStartEdited = true;
        handleTimeFieldBlur(startInput);
        if (endInput) {
          endInput.focus();
        }
      }
    });
  }

  if (endInput) {
    endInput.addEventListener('focus', () => {
      settingsEndEdited = true;
    });
    endInput.addEventListener('input', () => {
      settingsEndEdited = true;
      confirmSettingsTimesSelection(true);
    });
    endInput.addEventListener('change', () => {
      settingsEndEdited = true;
      handleTimeFieldBlur(endInput);
    });
    endInput.addEventListener('blur', () => {
      settingsEndEdited = true;
      handleTimeFieldBlur(endInput);
    });
    endInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        settingsEndEdited = true;
        handleTimeFieldBlur(endInput);
      }
    });
  }

  settingsNextBtn.addEventListener('click', () => {
    clearSettingsErrors();
    let hasError = false;

    const startVal = startInput.value.trim();
    const endVal = endInput.value.trim();

    if (!startVal) {
      errorStartTime.textContent = "Please select a Starting Time.";
      errorStartTime.style.display = "block";
      hasError = true;
    }

    if (!endVal) {
      errorEndTime.textContent = "Please select an Ending Time.";
      errorEndTime.style.display = "block";
      hasError = true;
    }

    const startParsed = parseFlexibleTime(startVal);
    const endParsed = parseFlexibleTime(endVal);

    let startMins = startParsed.minutes;
    let endMins = endParsed.minutes;

    if (startVal) {
      if (startParsed.error || startMins === null || isNaN(startMins)) {
        errorStartTime.textContent = "Type a time like 2:00 or 9:30 AM.";
        errorStartTime.style.display = "block";
        hasError = true;
      } else {
        startInput.value = formatMinutesTo12Hour(startMins);
      }
    }

    if (endVal) {
      if (endParsed.error || endMins === null || isNaN(endMins)) {
        errorEndTime.textContent = "Type a time like 2:00 or 9:30 AM.";
        errorEndTime.style.display = "block";
        hasError = true;
      } else {
        endInput.value = formatMinutesTo12Hour(endMins);
      }
    }

    if (!hasError && endMins !== null && startMins !== null && endMins <= startMins) {
      errorEndTime.textContent = "Ending Time must be after Starting Time.";
      errorEndTime.style.display = "block";
      hasError = true;
    }

    if (hasError) return;

    const dayData = getCurrentDayData();

    if (dayData) {
      const nonEmptySaved = getSavedNonEmptySlotsWithRanges(dayData);
      const origStart = typeof dayData.startMinutes === 'number' ? dayData.startMinutes : startMins;
      const origEnd = typeof dayData.endMinutes === 'number' ? dayData.endMinutes : endMins;

      if (nonEmptySaved.length > 0) {
        const affected = findSlotsAffectedByDayRange(dayData, startMins, endMins);
        if (affected.length > 0 && (startMins > origStart || endMins < origEnd)) {
          // If shrinking day range leaves saved slots outside [startMins, endMins], prompt Keep / Edit / Remove / Cancel
          openAffectedSlotsTimeChangeDialog({
            dateKey: selectedDateKey,
            mode: 'dayRange',
            newStart: startMins,
            newEnd: endMins,
            origStart,
            origEnd,
          });
          return;
        }

        // Preserve all saved slots intact and apply the latest selected Starting Time & Ending Time strictly
        openFirstSavedSlotOnDay(selectedDateKey, startMins, endMins);
        return;
      }
    }

    applyDaySettingsTimesAndOpenSlot(selectedDateKey, startMins, endMins);
  });

  function findAllConflictingSavedSlotsForInterval(dayData, startMin, endMin, excludeSlotIndex = -1) {
    if (!dayData || typeof startMin !== 'number' || typeof endMin !== 'number') return [];
    const saved = getSavedNonEmptySlotsWithRanges(dayData)
      .filter(item => item.index !== excludeSlotIndex && item.slot.status !== 'CANCELLED' && item.end > item.start);
    saved.sort((a, b) => a.start - b.start);
    return saved.filter(item => startMin < item.end && endMin > item.start);
  }

  function findConflictingSavedSlotAtPoint(dayData, timeMinutes, excludeSlotIndex = -1) {
    if (!dayData || typeof timeMinutes !== 'number' || isNaN(timeMinutes)) return null;
    const saved = getSavedNonEmptySlotsWithRanges(dayData)
      .filter(item => item.index !== excludeSlotIndex && item.slot.status !== 'CANCELLED' && item.end > item.start);
    saved.sort((a, b) => a.start - b.start);
    return saved.find(item => item.start <= timeMinutes && timeMinutes < item.end) || null;
  }

  function findConflictingSavedSlotForInterval(dayData, startMin, endMin, excludeSlotIndex = -1) {
    return findAllConflictingSavedSlotsForInterval(dayData, startMin, endMin, excludeSlotIndex)[0] || null;
  }

  function findNextAvailableStartAfter(dayData, preferredMin = null, excludeSlotIndex = -1) {
    const base = typeof preferredMin === 'number' && !isNaN(preferredMin)
      ? preferredMin
      : (dayData && typeof dayData.startMinutes === 'number' ? dayData.startMinutes : MIN_WORK_TIME);
    if (!dayData) return base;
    const saved = getSavedNonEmptySlotsWithRanges(dayData)
      .filter(item => item.index !== excludeSlotIndex && item.slot.status !== 'CANCELLED' && item.end > item.start)
      .sort((a, b) => a.start - b.start);

    let candidate = base;
    let moved = true;
    while (moved) {
      moved = false;
      for (const item of saved) {
        if (item.start <= candidate && candidate < item.end) {
          candidate = item.end;
          moved = true;
          break;
        }
      }
    }
    return Math.min(candidate, 1435);
  }

  function openNextSlotAtStartTime(dayData, dateKey, targetStartMin) {
    if (!dayData) return;
    if (typeof dayData.startMinutes === 'number' && targetStartMin < dayData.startMinutes) {
      targetStartMin = dayData.startMinutes;
    }
    if (typeof dayData.endMinutes === 'number' && (targetStartMin >= dayData.endMinutes || targetStartMin + MIN_SLOT_DURATION > dayData.endMinutes)) {
      cleanupTrailingEmptySlots(dayData);
      saveStorage(dateKey);
      renderSummaryView();
      switchView('summary');
      return;
    }

    const existingEmptyIdx = (dayData.slots || []).findIndex(s => isSlotEmpty(s) && s.start === targetStartMin);
    if (existingEmptyIdx !== -1) {
      const targetEmptySlot = dayData.slots[existingEmptyIdx];
      dayData.slots = dayData.slots.filter(s => s === targetEmptySlot || !isSlotEmpty(s));
      dayData.slots.forEach((s, idx) => { s.id = `slot-${idx + 1}`; });
      currentSlotIndex = dayData.slots.indexOf(targetEmptySlot);
      saveStorage(dateKey);
      renderSlotPage();
      switchView('slot');
      return;
    }

    // Remove stray empty drafts so duplicate empty slots are never accumulated
    dayData.slots = (dayData.slots || []).filter(s => !isSlotEmpty(s));

    if ((dayData.slots || []).length >= 48) {
      if (slotRulesMessage) {
        slotRulesMessage.textContent = "Maximum 48 slots reached for this day.";
        slotRulesMessage.style.display = "block";
      }
      return;
    }

    const newSlot = {
      id: `slot-${(dayData.slots || []).length + 1}`,
      start: targetStartMin,
      end: null,
      taskText: "",
      text: "",
      status: "NONE",
      markedAt: null,
      alarmEnabled: false,
    };

    // Insert chronologically without moving or modifying any existing saved slots
    let insertIdx = dayData.slots.findIndex((s, idx) => getEffectiveSlotStart(dayData, idx) > targetStartMin);
    if (insertIdx === -1) insertIdx = dayData.slots.length;
    dayData.slots.splice(insertIdx, 0, newSlot);
    dayData.slots.forEach((s, idx) => { s.id = `slot-${idx + 1}`; });
    currentSlotIndex = insertIdx;
    saveStorage(dateKey);
    renderSlotPage();
    switchView('slot');
  }

  function openFirstSavedSlotOnDay(dateKey, boundsStart, boundsEnd) {
    const dayData = state.days[dateKey];
    if (!dayData) {
      applyDaySettingsTimesAndOpenSlot(dateKey, boundsStart, boundsEnd);
      return;
    }
    const validSlots = (dayData.slots || []).filter(s => !isSlotEmpty(s)).map((s, idx) => ({
      ...s,
      start: typeof s.start === 'number' ? s.start : getExpectedSlotStart(dayData, idx),
      end: typeof s.end === 'number' ? s.end : null,
      taskText: s.taskText || s.text || '',
      text: s.taskText || s.text || '',
      status: s.status || 'NONE',
      markedAt: s.markedAt || null,
    }));

    if (validSlots.length === 0) {
      applyDaySettingsTimesAndOpenSlot(dateKey, boundsStart, boundsEnd);
      return;
    }

    dayData.startMinutes = boundsStart;
    dayData.endMinutes = boundsEnd;
    state.lastTimes = { startMinutes: boundsStart, endMinutes: boundsEnd };

    validSlots.sort((a, b) => (typeof a.start === 'number' ? a.start : 0) - (typeof b.start === 'number' ? b.start : 0));
    validSlots.forEach((s, idx) => { s.id = `slot-${idx + 1}`; });
    dayData.slots = validSlots;

    saveStorage(dateKey);
    currentSlotIndex = 0;
    renderSlotPage();
    switchView('slot');
  }

  function applyFreeWindowSlotOnDay(dateKey, boundsStart, boundsEnd, newSlotStart) {
    const dayData = state.days[dateKey];
    if (!dayData) {
      applyDaySettingsTimesAndOpenSlot(dateKey, boundsStart, boundsEnd);
      return;
    }
    dayData.startMinutes = boundsStart;
    dayData.endMinutes = boundsEnd;
    state.lastTimes = { startMinutes: boundsStart, endMinutes: boundsEnd };

    const validSlots = (dayData.slots || []).filter(s => !isSlotEmpty(s)).map((s, idx) => ({
      ...s,
      start: typeof s.start === 'number' ? s.start : getExpectedSlotStart(dayData, idx),
      end: typeof s.end === 'number' ? s.end : null,
      taskText: s.taskText || s.text || '',
      text: s.taskText || s.text || '',
      status: s.status || 'NONE',
      markedAt: s.markedAt || null,
    }));

    const existingOpenAtStart = validSlots.findIndex(s => s.start === newSlotStart && isSlotEmpty(s));
    if (existingOpenAtStart === -1) {
      validSlots.push({
        id: `slot-${validSlots.length + 1}`,
        start: newSlotStart,
        end: null,
        taskText: '',
        text: '',
        status: 'NONE',
        markedAt: null,
        alarmEnabled: false,
      });
    }
    validSlots.sort((a, b) => (typeof a.start === 'number' ? a.start : 0) - (typeof b.start === 'number' ? b.start : 0));
    validSlots.forEach((s, idx) => { s.id = `slot-${idx + 1}`; });
    dayData.slots = validSlots;

    saveStorage(dateKey);
    const targetIdx = dayData.slots.findIndex(s => s.start === newSlotStart && isSlotEmpty(s));
    currentSlotIndex = targetIdx !== -1 ? targetIdx : 0;
    renderSlotPage();
    switchView('slot');
  }

  function closeSlotOverlapWarningDialog() {
    if (slotOverlapWarningDialog) {
      if (typeof slotOverlapWarningDialog.close === 'function') {
        if (slotOverlapWarningDialog.open) slotOverlapWarningDialog.close();
      } else {
        slotOverlapWarningDialog.removeAttribute('open');
      }
    }
  }

  function openSlotOverlapWarningDialog(ctx) {
    if (!ctx || !Array.isArray(ctx.conflicts) || ctx.conflicts.length === 0) return;
    pendingSlotOverlapContext = ctx;
    const primary = ctx.conflicts[0];
    const timeRangeList = ctx.conflicts
      .map(c => `${formatMinutesTo12Hour(c.start)} – ${formatMinutesTo12Hour(c.end)}`)
      .join(', ');
    const existingNames = ctx.conflicts.map(c => c.taskText).join(', ');
    const newTimeStr = `${formatMinutesTo12Hour(ctx.slotStart)} – ${formatMinutesTo12Hour(ctx.slotEnd)}`;

    if (slotOverlapWarningMessage) {
      slotOverlapWarningMessage.textContent = ctx.conflicts.length === 1
        ? `A work is already scheduled at ${formatMinutesTo12Hour(primary.start)} – ${formatMinutesTo12Hour(primary.end)}.`
        : `Work is already scheduled at ${timeRangeList}.`;
    }
    if (slotOverlapExistingLine) {
      slotOverlapExistingLine.textContent = `Existing Work: ${existingNames}`;
    }
    if (slotOverlapNewLine) {
      slotOverlapNewLine.textContent = `New Work: ${ctx.newWorkName} (${newTimeStr})`;
    }
    if (slotOverlapWarningDialog) {
      if (typeof slotOverlapWarningDialog.showModal === 'function') {
        if (!slotOverlapWarningDialog.open) slotOverlapWarningDialog.showModal();
      } else {
        slotOverlapWarningDialog.setAttribute('open', '');
      }
    }
  }

  function handleSlotOverlapCancelExistingAndAddNew() {
    const ctx = pendingSlotOverlapContext;
    pendingSlotOverlapContext = null;
    closeSlotOverlapWarningDialog();
    if (!ctx) return;

    const dayData = state.days[ctx.dateKey];
    if (!dayData || !Array.isArray(dayData.slots)) return;

    // Option 1: Cancel ONLY the previously saved conflicting work(s); save new work; next slot follows new work's Finished By time
    const conflictIds = new Set(ctx.conflicts.map(c => c.slot));
    dayData.slots.forEach((s) => {
      if (conflictIds.has(s)) {
        s.status = 'CANCELLED';
        s.markedAt = Date.now();
      }
    });

    const newSlot = dayData.slots[ctx.slotIndex];
    if (newSlot) {
      newSlot.start = ctx.slotStart;
      newSlot.end = ctx.slotEnd;
    }

    // Remove empty trailing drafts so clean order is maintained, preserve all non-conflicting slots
    dayData.slots = dayData.slots.filter((s, idx) => idx === ctx.slotIndex || !isSlotEmpty(s));
    dayData.slots.sort((a, b) => (typeof a.start === 'number' ? a.start : 0) - (typeof b.start === 'number' ? b.start : 0));
    dayData.slots.forEach((s, idx) => { s.id = `slot-${idx + 1}`; });

    const newSlotIdx = dayData.slots.indexOf(newSlot);
    saveStorage(ctx.dateKey);

    if (ctx.slotEnd >= dayData.endMinutes) {
      renderSummaryView();
      switchView('summary');
      return;
    }

    const nextStart = findNextAvailableStartAfter(dayData, ctx.slotEnd, newSlotIdx);
    openNextSlotAtStartTime(dayData, ctx.dateKey, nextStart);
  }

  function handleSlotOverlapKeepBothAndAddNew() {
    const ctx = pendingSlotOverlapContext;
    pendingSlotOverlapContext = null;
    closeSlotOverlapWarningDialog();
    if (!ctx) return;

    const dayData = state.days[ctx.dateKey];
    if (!dayData || !Array.isArray(dayData.slots)) return;

    // Option 2: Keep previously saved work unchanged AND save new work at selected time; next slot follows remaining saved finish time
    const newSlot = dayData.slots[ctx.slotIndex];
    if (newSlot) {
      newSlot.start = ctx.slotStart;
      newSlot.end = ctx.slotEnd;
    }

    dayData.slots = dayData.slots.filter((s, idx) => idx === ctx.slotIndex || !isSlotEmpty(s));
    dayData.slots.sort((a, b) => (typeof a.start === 'number' ? a.start : 0) - (typeof b.start === 'number' ? b.start : 0));
    dayData.slots.forEach((s, idx) => { s.id = `slot-${idx + 1}`; });
    saveStorage(ctx.dateKey);

    const nextAvailable = findNextAvailableStartAfter(dayData, ctx.slotEnd);
    if (typeof dayData.endMinutes === 'number' && nextAvailable >= dayData.endMinutes) {
      renderSummaryView();
      switchView('summary');
      return;
    }
    openNextSlotAtStartTime(dayData, ctx.dateKey, nextAvailable);
  }

  function handleSlotOverlapCancelNewWork() {
    const ctx = pendingSlotOverlapContext;
    pendingSlotOverlapContext = null;
    closeSlotOverlapWarningDialog();
    if (!ctx) return;

    const dayData = state.days[ctx.dateKey];
    if (!dayData || !Array.isArray(dayData.slots)) return;

    // Option 3: Cancel ONLY the new work being created; keep existing saved work unchanged; next slot starts at existing work's Finished By time
    if (!ctx.wasEmpty && typeof ctx.origEnd === 'number' && dayData.slots[ctx.slotIndex]) {
      dayData.slots[ctx.slotIndex].start = ctx.origStart;
      dayData.slots[ctx.slotIndex].end = ctx.origEnd;
    } else if (dayData.slots[ctx.slotIndex]) {
      dayData.slots.splice(ctx.slotIndex, 1);
    }
    dayData.slots = dayData.slots.filter(s => !isSlotEmpty(s));
    dayData.slots.sort((a, b) => (typeof a.start === 'number' ? a.start : 0) - (typeof b.start === 'number' ? b.start : 0));
    dayData.slots.forEach((s, idx) => { s.id = `slot-${idx + 1}`; });
    saveStorage(ctx.dateKey);

    const maxConflictEnd = Math.max(...ctx.conflicts.map(c => c.end));
    const nextStartAfterExisting = findNextAvailableStartAfter(dayData, maxConflictEnd);

    if (typeof dayData.endMinutes === 'number' && nextStartAfterExisting >= dayData.endMinutes) {
      if (dayData.slots.length > 0) {
        renderSummaryView();
        switchView('summary');
      } else {
        initSettingsView();
        switchView('settings');
      }
      return;
    }

    openNextSlotAtStartTime(dayData, ctx.dateKey, nextStartAfterExisting);
  }

  if (slotOverlapOptCancelExistingBtn) {
    slotOverlapOptCancelExistingBtn.addEventListener('click', handleSlotOverlapCancelExistingAndAddNew);
  }
  if (slotOverlapOptKeepBothBtn) {
    slotOverlapOptKeepBothBtn.addEventListener('click', handleSlotOverlapKeepBothAndAddNew);
  }
  if (slotOverlapOptCancelNewBtn) {
    slotOverlapOptCancelNewBtn.addEventListener('click', handleSlotOverlapCancelNewWork);
  }
  if (slotOverlapWarningDialog) {
    slotOverlapWarningDialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      handleSlotOverlapCancelNewWork();
    });
  }

  function getSavedNonEmptySlotsWithRanges(dayData) {
    if (!dayData || !Array.isArray(dayData.slots)) return [];
    const list = [];
    dayData.slots.forEach((s, index) => {
      if (!s || isSlotEmpty(s)) return;
      const taskText = (typeof s.taskText === 'string' ? s.taskText : (s.text || '')).trim();
      const sStart = getEffectiveSlotStart(dayData, index);
      const sEnd = typeof s.end === 'number' && !isNaN(s.end) ? s.end : null;
      if (!taskText && sEnd === null) return;
      list.push({
        index,
        slot: s,
        start: sStart,
        end: sEnd !== null ? sEnd : sStart,
        taskText: taskText || '(Untitled work)',
      });
    });
    return list;
  }

  function findSlotsAffectedByDayRange(dayData, newStart, newEnd) {
    return getSavedNonEmptySlotsWithRanges(dayData).filter((item) => {
      return item.start < newStart || item.end > newEnd;
    });
  }

  function findSlotsAffectedBySlotEnd(dayData, slotIndex, newEnd) {
    if (!dayData || !Array.isArray(dayData.slots)) return [];
    return getSavedNonEmptySlotsWithRanges(dayData).filter((item) => {
      return item.index > slotIndex && item.start < newEnd;
    });
  }

  function applyDaySettingsTimesAndOpenSlot(dateKey, startMins, endMins) {
    state.lastTimes = { startMinutes: startMins, endMinutes: endMins };
    if (!state.days[dateKey]) {
      state.days[dateKey] = {
        startMinutes: startMins,
        endMinutes: endMins,
        slots: [
          {
            id: "slot-1",
            start: startMins,
            end: null,
            taskText: "",
            text: "",
            status: "NONE",
            markedAt: null,
          },
        ],
      };
    } else {
      state.days[dateKey].startMinutes = startMins;
      state.days[dateKey].endMinutes = endMins;

      const existingSlots = state.days[dateKey].slots || [];
      const validSlots = existingSlots.filter(s => !isSlotEmpty(s));

      if (validSlots.length === 0) {
        state.days[dateKey].slots = [
          {
            id: "slot-1",
            start: startMins,
            end: null,
            taskText: "",
            text: "",
            status: "NONE",
            markedAt: null,
          },
        ];
      } else {
        const preservedSlots = validSlots.map((s, idx) => ({
          ...s,
          start: typeof s.start === "number" ? s.start : getExpectedSlotStart(state.days[dateKey], idx),
          end: typeof s.end === "number" ? s.end : null,
          taskText: s.taskText || s.text || "",
          text: s.taskText || s.text || "",
          status: s.status || "NONE",
          markedAt: s.markedAt || null,
        }));

        preservedSlots.sort((a, b) => {
          const aStart = typeof a.start === "number" ? a.start : 0;
          const bStart = typeof b.start === "number" ? b.start : 0;
          return aStart - bStart;
        });

        const hasSlotAtNewStart = preservedSlots.some(s => s.start === startMins);
        if (!hasSlotAtNewStart) {
          preservedSlots.push({
            id: `slot-${preservedSlots.length + 1}`,
            start: startMins,
            end: null,
            taskText: "",
            text: "",
            status: "NONE",
            markedAt: null,
          });
          preservedSlots.sort((a, b) => {
            const aStart = typeof a.start === "number" ? a.start : 0;
            const bStart = typeof b.start === "number" ? b.start : 0;
            return aStart - bStart;
          });
        } else {
          // If all existing saved slots end before endMins and no open trailing slot exists yet, open the next available slot
          const lastSaved = preservedSlots[preservedSlots.length - 1];
          const lastEnd = lastSaved && typeof lastSaved.end === 'number' && !isNaN(lastSaved.end) ? lastSaved.end : null;
          const hasAnyOpenSlot = preservedSlots.some(s => isSlotEmpty(s));
          if (!hasAnyOpenSlot && lastEnd !== null && lastEnd + MIN_SLOT_DURATION <= endMins) {
            preservedSlots.push({
              id: `slot-${preservedSlots.length + 1}`,
              start: lastEnd,
              end: null,
              taskText: "",
              text: "",
              status: "NONE",
              markedAt: null,
            });
          }
        }

        preservedSlots.forEach((s, idx) => {
          s.id = `slot-${idx + 1}`;
        });

        state.days[dateKey].slots = preservedSlots;
      }
    }

    saveStorage(dateKey);

    const existingDay = state.days[dateKey];
    if (existingDay && Array.isArray(existingDay.slots) && existingDay.slots.length > 0) {
      const idxAtNewStart = existingDay.slots.findIndex(s => s.start === startMins && isSlotEmpty(s));
      const idxFirstOpen = existingDay.slots.findIndex(s => isSlotEmpty(s));
      if (idxAtNewStart !== -1) {
        currentSlotIndex = idxAtNewStart;
      } else if (idxFirstOpen !== -1) {
        currentSlotIndex = idxFirstOpen;
      } else {
        currentSlotIndex = getFirstUnfinishedSlotIndex(existingDay);
      }
    } else {
      currentSlotIndex = 0;
    }
    renderSlotPage();
    switchView('slot');
  }

  function closeAffectedSlotsTimeChangeDialog() {
    if (settingsRemoveConfirmBox) {
      settingsRemoveConfirmBox.style.display = 'none';
    }
    if (settingsConfirmDialog) {
      if (typeof settingsConfirmDialog.close === 'function') {
        if (settingsConfirmDialog.open) settingsConfirmDialog.close();
      } else {
        settingsConfirmDialog.removeAttribute('open');
      }
    }
  }

  function getCurrentAffectedListForPending(ctx) {
    if (!ctx) return [];
    const dayData = state.days[ctx.dateKey];
    if (!dayData) return [];
    if (ctx.mode === 'slotEnd') {
      return findSlotsAffectedBySlotEnd(dayData, ctx.slotIndex, ctx.newEnd);
    }
    return findSlotsAffectedByDayRange(dayData, ctx.newStart, ctx.newEnd);
  }

  function renderAffectedSlotsTimeChangeDialog() {
    if (!pendingTimeChangeAffected || !settingsAffectedSlotsList) return;
    const affected = getCurrentAffectedListForPending(pendingTimeChangeAffected);
    pendingTimeChangeAffected.affectedSlots = affected;

    if (affected.length === 0) {
      const resolved = pendingTimeChangeAffected;
      pendingTimeChangeAffected = null;
      closeAffectedSlotsTimeChangeDialog();
      if (resolved.mode === 'dayRange') {
        applyDaySettingsTimesAndOpenSlot(resolved.dateKey, resolved.newStart, resolved.newEnd);
      } else if (resolved.mode === 'slotEnd') {
        const dayData = state.days[resolved.dateKey];
        if (dayData && dayData.slots[resolved.slotIndex]) {
          dayData.slots[resolved.slotIndex].end = resolved.newEnd;
          saveStorage(resolved.dateKey);
          renderSlotPage();
        }
      }
      return;
    }

    const validSelected = affected.some(a => a.index === pendingTimeChangeAffected.selectedSlotIndex);
    if (!validSelected) {
      pendingTimeChangeAffected.selectedSlotIndex = affected[0].index;
    }

    if (settingsAffectedTitle) {
      settingsAffectedTitle.textContent = pendingTimeChangeAffected.mode === 'slotEnd'
        ? 'Existing Work Overlaps New End Time'
        : 'Existing Work Outside New Time Range';
    }
    if (settingsAffectedDesc) {
      settingsAffectedDesc.textContent = affected.length === 1
        ? 'This saved slot falls outside the newly selected time. Do you still want to keep this work, edit it, or remove it?'
        : `These ${affected.length} saved slots fall outside the newly selected time. Do you still want to keep this work, edit a slot, or remove a slot?`;
    }

    if (settingsRemoveConfirmBox) {
      settingsRemoveConfirmBox.style.display = 'none';
    }

    settingsAffectedSlotsList.innerHTML = '';
    affected.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isSelected = item.index === pendingTimeChangeAffected.selectedSlotIndex;
      btn.className = 'voice-slot-picker-btn';
      if (isSelected) {
        btn.style.borderColor = '#db2777';
        btn.style.boxShadow = '0 0 0 2px rgba(219, 39, 119, 0.2)';
      }

      const timeDiv = document.createElement('div');
      timeDiv.className = 'voice-slot-picker-time';
      timeDiv.textContent = `Slot ${item.index + 1}: ${formatMinutesTo12Hour(item.start)} – ${formatMinutesTo12Hour(item.end)}`;

      const taskDiv = document.createElement('div');
      taskDiv.className = 'voice-slot-picker-task';
      taskDiv.textContent = item.taskText;

      btn.appendChild(timeDiv);
      btn.appendChild(taskDiv);
      btn.addEventListener('click', () => {
        pendingTimeChangeAffected.selectedSlotIndex = item.index;
        renderAffectedSlotsTimeChangeDialog();
      });

      settingsAffectedSlotsList.appendChild(btn);
    });

    if (settingsConfirmDialog) {
      if (typeof settingsConfirmDialog.showModal === 'function') {
        if (!settingsConfirmDialog.open) settingsConfirmDialog.showModal();
      } else {
        settingsConfirmDialog.setAttribute('open', '');
      }
    }
  }

  function openAffectedSlotsTimeChangeDialog(ctx) {
    pendingTimeChangeAffected = {
      ...ctx,
      affectedSlots: [],
      selectedSlotIndex: null,
    };
    renderAffectedSlotsTimeChangeDialog();
  }

  if (settingsDialogCancel) {
    settingsDialogCancel.addEventListener('click', () => {
      const ctx = pendingTimeChangeAffected;
      pendingTimeChangeAffected = null;
      closeAffectedSlotsTimeChangeDialog();
      if (!ctx) return;
      const dayData = state.days[ctx.dateKey];
      if (!dayData) return;
      if (ctx.mode === 'dayRange') {
        startInput.value = formatMinutesTo12Hour(ctx.origStart);
        endInput.value = formatMinutesTo12Hour(ctx.origEnd);
      } else if (ctx.mode === 'slotEnd' && dayData.slots[ctx.slotIndex]) {
        dayData.slots[ctx.slotIndex].end = ctx.origEnd;
        if (slotEndSelect) {
          slotEndSelect.value = (typeof ctx.origEnd === 'number' && !isNaN(ctx.origEnd)) ? String(ctx.origEnd) : '';
        }
        updateSlotValidationUI();
      }
    });
  }

  if (settingsConfirmDialog) {
    settingsConfirmDialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      if (settingsDialogCancel) settingsDialogCancel.click();
    });
  }

  if (settingsAffectedKeepBtn) {
    settingsAffectedKeepBtn.addEventListener('click', () => {
      const ctx = pendingTimeChangeAffected;
      pendingTimeChangeAffected = null;
      closeAffectedSlotsTimeChangeDialog();
      if (!ctx) return;
      const dayData = state.days[ctx.dateKey];
      if (!dayData) return;

      if (ctx.mode === 'dayRange') {
        // Keep previously saved slots intact without restoring the old Ending Time limit
        if (startInput) startInput.value = formatMinutesTo12Hour(ctx.newStart);
        if (endInput) endInput.value = formatMinutesTo12Hour(ctx.newEnd);
        openFirstSavedSlotOnDay(ctx.dateKey, ctx.newStart, ctx.newEnd);
      } else if (ctx.mode === 'slotEnd' && dayData.slots[ctx.slotIndex]) {
        // Keep overlapped later existing slots untouched; restore current slot's non-conflicting end time
        dayData.slots[ctx.slotIndex].end = ctx.origEnd;
        saveStorage(ctx.dateKey);
        renderSlotPage();
      }
    });
  }

  if (settingsAffectedEditBtn) {
    settingsAffectedEditBtn.addEventListener('click', () => {
      if (!pendingTimeChangeAffected) return;
      const targetIdx = pendingTimeChangeAffected.selectedSlotIndex;
      if (typeof targetIdx !== 'number') return;
      pendingAffectedSlotEditContext = { ...pendingTimeChangeAffected };
      closeAffectedSlotsTimeChangeDialog();
      openEditSlotModal(targetIdx, pendingTimeChangeAffected.dateKey);
    });
  }

  if (settingsAffectedRemoveBtn) {
    settingsAffectedRemoveBtn.addEventListener('click', () => {
      if (!pendingTimeChangeAffected) return;
      const affected = getCurrentAffectedListForPending(pendingTimeChangeAffected);
      const selectedItem = affected.find(a => a.index === pendingTimeChangeAffected.selectedSlotIndex) || affected[0];
      if (!selectedItem || !settingsRemoveConfirmBox || !settingsRemoveConfirmText) return;
      pendingTimeChangeAffected.selectedSlotIndex = selectedItem.index;
      settingsRemoveConfirmText.textContent = `Delete "${selectedItem.taskText}" (${formatMinutesTo12Hour(selectedItem.start)} – ${formatMinutesTo12Hour(selectedItem.end)})? All other saved tasks will stay unchanged.`;
      settingsRemoveConfirmBox.style.display = 'block';
    });
  }

  if (settingsRemoveConfirmBackBtn) {
    settingsRemoveConfirmBackBtn.addEventListener('click', () => {
      if (settingsRemoveConfirmBox) {
        settingsRemoveConfirmBox.style.display = 'none';
      }
    });
  }

  if (settingsRemoveConfirmYesBtn) {
    settingsRemoveConfirmYesBtn.addEventListener('click', () => {
      if (!pendingTimeChangeAffected) return;
      const ctx = pendingTimeChangeAffected;
      const dayData = state.days[ctx.dateKey];
      const idxToRemove = ctx.selectedSlotIndex;
      if (dayData && Array.isArray(dayData.slots) && typeof idxToRemove === 'number' && dayData.slots[idxToRemove]) {
        dayData.slots.splice(idxToRemove, 1);
        dayData.slots.forEach((s, i) => {
          s.id = `slot-${i + 1}`;
        });
        saveStorage(ctx.dateKey);
      }
      if (settingsRemoveConfirmBox) {
        settingsRemoveConfirmBox.style.display = 'none';
      }
      renderAffectedSlotsTimeChangeDialog();
    });
  }

  // Conflict confirmation buttons logic
  if (conflictKeepBtn) {
    conflictKeepBtn.addEventListener('click', () => {
      conflictConfirmDialog.close();
      const dayData = getCurrentDayData();
      if (dayData) {
        startInput.value = formatMinutesTo12Hour(dayData.startMinutes);
        endInput.value = formatMinutesTo12Hour(dayData.endMinutes);
      }
      pendingConflictData = null;
    });
  }

  if (conflictCancelBtn) {
    conflictCancelBtn.addEventListener('click', () => {
      if (!pendingConflictData) {
        conflictConfirmDialog.close();
        return;
      }
      const { startMinutes: newStart, endMinutes: newEnd, conflictingSlots } = pendingConflictData;
      const dayData = getCurrentDayData();
      if (dayData) {
        // Mark only the affected conflicting slots as CANCELLED
        if (Array.isArray(conflictingSlots)) {
          conflictingSlots.forEach(cs => {
            cs.status = "CANCELLED";
            cs.markedAt = Date.now();
          });
        }
        dayData.startMinutes = newStart;
        dayData.endMinutes = newEnd;
        state.lastTimes = { startMinutes: newStart, endMinutes: newEnd };
      }
      saveStorage(selectedDateKey);
      conflictConfirmDialog.close();
      pendingConflictData = null;
      currentSlotIndex = 0;
      renderSlotPage();
      switchView('slot');
    });
  }

  // --- SLOT VIEW LOGIC ---
  function renderSlotPage() {
    const dayData = getCurrentDayData();
    if (!dayData) return;

    if (!Array.isArray(dayData.slots) || dayData.slots.length === 0) {
      dayData.slots = [
        {
          id: "slot-1",
          start: dayData.startMinutes,
          end: null,
          taskText: "",
          status: "NONE",
          markedAt: null,
        },
      ];
    }

    if (currentSlotIndex >= dayData.slots.length) {
      currentSlotIndex = Math.max(0, dayData.slots.length - 1);
    }

    const slot = dayData.slots[currentSlotIndex];
    if (!slot) return;

    const wasSlotEmptyOnLoad = isSlotEmpty(slot);

    // 1. "Slot N" and the selected date.
    slotBadge.textContent = `Slot ${currentSlotIndex + 1}`;
    const selectedObj = parseLocalDateKey(selectedDateKey);
    slotDateDisplay.textContent = formatFullDisplayDate(selectedObj);

    // Start time logic: If this slot already has a preserved start time, maintain it.
    // Otherwise, compute expectedStart: Slot 1 starts at dayData.startMinutes, subsequent slots start at previous slot end.
    let effectiveStart = (typeof slot.start === "number" && !isNaN(slot.start)) ? slot.start : null;
    if (effectiveStart === null) {
      effectiveStart = getExpectedSlotStart(dayData, currentSlotIndex);
      slot.start = effectiveStart;
    }

    renderedSlotSnapshot = {
      dateKey: selectedDateKey,
      slotIndex: currentSlotIndex,
      wasEmpty: wasSlotEmptyOnLoad,
      origStart: effectiveStart,
      origEnd: typeof slot.end === "number" && !isNaN(slot.end) ? slot.end : null,
    };
    if (slotLegacyNotice) {
      slotLegacyNotice.style.display = "none";
    }

    const startStr = formatMinutesTo12Hour(effectiveStart);
    if (slotStartDisplay) {
      slotStartDisplay.textContent = startStr;
      slotStartDisplay.setAttribute('aria-label', `Start time ${startStr}`);
    }

    if (slotStartHint) {
      if (currentSlotIndex === 0) {
        slotStartHint.textContent = `Starts at ${startStr}.`;
      } else {
        slotStartHint.textContent = `Starts when Slot ${currentSlotIndex} ends.`;
      }
    }

    // Populate Finished By dropdown options
    populateFinishedByDropdown(slot, effectiveStart, dayData.endMinutes);

    // 3. Work for this slot & per-task reminder bell status
    slotTaskInput.value = slot.taskText || slot.text || "";
    adjustSlotTaskInputHeight();
    if (typeof updateSlotReminderBellUI === 'function') {
      updateSlotReminderBellUI(slot);
    }

    // Update validation and buttons state
    updateSlotValidationUI();

    // Auto-focus first relevant field in slot view
    setTimeout(() => {
      if (views.slot && views.slot.classList.contains('active')) {
        if (slotEndSelect && !slotEndSelect.value) {
          slotEndSelect.focus();
        } else if (slotTaskInput) {
          slotTaskInput.focus();
        }
      }
    }, 50);
  }

  function adjustSlotTaskInputHeight() {
    if (!slotTaskInput) return;
    slotTaskInput.style.height = "auto";
    const newHeight = Math.max(48, slotTaskInput.scrollHeight);
    slotTaskInput.style.height = newHeight + "px";
  }

  function populateFinishedByDropdown(slot, startMinutes, dayEndMinutes) {
    if (!slotEndSelect) return;
    slotEndSelect.innerHTML = '<option value="">Select time</option>';

    const effectiveEnd = (typeof dayEndMinutes === "number" && !isNaN(dayEndMinutes)) ? dayEndMinutes : MAX_WORK_TIME;
    const minEnd = startMinutes + 5;

    // Generate 5-minute multiples from minEnd rounded up to nearest 5
    const firstOptionTime = Math.ceil(minEnd / 5) * 5;
    const standardTimes = new Set();

    for (let t = firstOptionTime; t <= effectiveEnd; t += 5) {
      standardTimes.add(t);
      const opt = document.createElement('option');
      opt.value = String(t);
      opt.textContent = formatMinutesTo12Hour(t);
      slotEndSelect.appendChild(opt);
    }

    // A saved Finished By that is not a multiple of 5 (older data) is added as an extra option and shown selected
    const savedEnd = (typeof slot.end === "number" && !isNaN(slot.end)) ? slot.end : null;
    if (savedEnd !== null) {
      if (!standardTimes.has(savedEnd)) {
        const extraOpt = document.createElement('option');
        extraOpt.value = String(savedEnd);
        extraOpt.textContent = formatMinutesTo12Hour(savedEnd);
        // Insert in chronological order or append
        let inserted = false;
        const opts = Array.from(slotEndSelect.options);
        for (let i = 1; i < opts.length; i++) {
          if (parseInt(opts[i].value, 10) > savedEnd) {
            slotEndSelect.insertBefore(extraOpt, opts[i]);
            inserted = true;
            break;
          }
        }
        if (!inserted) {
          slotEndSelect.appendChild(extraOpt);
        }
      }
      slotEndSelect.value = String(savedEnd);
    } else {
      slotEndSelect.value = "";
    }
  }

  function isLastSlotOfDay(slot, dayData) {
    if (!slot || !dayData) return false;
    const slotEnd = typeof slot.end === "number" ? slot.end : null;
    const dayEnd = typeof dayData.endMinutes === "number" ? dayData.endMinutes : null;
    return slotEnd !== null && dayEnd !== null && slotEnd === dayEnd;
  }

  function updateSlotValidationUI(showErrorAlways = false) {
    const dayData = getCurrentDayData();
    if (!dayData) return;

    const slot = dayData.slots[currentSlotIndex];
    if (!slot) return;

    const isUnchangedSavedSlot = Boolean(
      renderedSlotSnapshot
      && renderedSlotSnapshot.dateKey === selectedDateKey
      && renderedSlotSnapshot.slotIndex === currentSlotIndex
      && !renderedSlotSnapshot.wasEmpty
      && renderedSlotSnapshot.origEnd !== null
      && renderedSlotSnapshot.origEnd === slot.end
    );

    const error = getSlotValidationError(
      slot,
      currentSlotIndex,
      dayData.slots,
      dayData.startMinutes,
      dayData.endMinutes,
      isUnchangedSavedSlot
    );

    const hasChosenEnd = Boolean(slotEndSelect.value);
    const isEndValid = Boolean(hasChosenEnd && !error);
    const hasNextExistingSlot = Array.isArray(dayData.slots)
      && dayData.slots.slice(currentSlotIndex + 1).some(s => !isSlotEmpty(s));
    const slotEndNum = typeof slot.end === 'number' ? slot.end : null;
    const isAtOrPastDayEnd = slotEndNum !== null && typeof dayData.endMinutes === 'number' && slotEndNum >= dayData.endMinutes;
    const isLastSlot = isEndValid && (isLastSlotOfDay(slot, dayData) || isAtOrPastDayEnd) && !hasNextExistingSlot;

    // Forward button is disabled until the slot has a valid Finished By
    if (slotNextBtn) {
      slotNextBtn.disabled = !isEndValid;
      slotNextBtn.textContent = isLastSlot ? "Finish" : "Next \u2192";
    }

    if (slotEndLastHint) {
      slotEndLastHint.textContent = "This is the last slot. Finish opens your summary.";
      slotEndLastHint.style.display = isLastSlot ? "block" : "none";
    }

    if (error && (showErrorAlways || hasChosenEnd)) {
      slotRulesMessage.textContent = error;
      slotRulesMessage.style.display = "block";
    } else {
      slotRulesMessage.textContent = "";
      slotRulesMessage.style.display = "none";
    }
  }

  function handleSlotEndTimeChange(newEndMinutes) {
    const dayData = getCurrentDayData();
    if (!dayData || !dayData.slots[currentSlotIndex]) return;

    const slot = dayData.slots[currentSlotIndex];
    slot.end = newEndMinutes;
    const slotStart = getEffectiveSlotStart(dayData, currentSlotIndex);
    const overlapsSaved = newEndMinutes !== null
      && findAllConflictingSavedSlotsForInterval(dayData, slotStart, newEndMinutes, currentSlotIndex).length > 0;

    // If adjacent next slot is an empty draft and no overlap exists, keep its Start synced cleanly
    const nextSlot = dayData.slots[currentSlotIndex + 1];
    if (!overlapsSaved && nextSlot && isSlotEmpty(nextSlot)) {
      if (newEndMinutes !== null && newEndMinutes < dayData.endMinutes) {
        nextSlot.start = newEndMinutes;
      } else if (newEndMinutes !== null && newEndMinutes >= dayData.endMinutes) {
        cleanupTrailingEmptySlots(dayData);
      }
    }
    updateSlotValidationUI();
    if (textSaveDebounceTimer) {
      clearTimeout(textSaveDebounceTimer);
      textSaveDebounceTimer = null;
    }
    if (!overlapsSaved) {
      textSaveDebounceTimer = setTimeout(() => {
        textSaveDebounceTimer = null;
        saveStorage(selectedDateKey);
      }, 600);
    }
  }

  if (durationDialogCancel) {
    durationDialogCancel.addEventListener('click', () => {
      if (durationConfirmDialog) durationConfirmDialog.close();
      durationChangeConfirm = null;
    });
  }

  if (durationDialogContinue) {
    durationDialogContinue.addEventListener('click', () => {
      if (durationConfirmDialog) durationConfirmDialog.close();
      durationChangeConfirm = null;
    });
  }

  slotEndSelect.addEventListener('change', () => {
    const dayData = getCurrentDayData();
    if (!dayData || !dayData.slots[currentSlotIndex]) return;

    const val = slotEndSelect.value;
    const endMinutes = val ? parseInt(val, 10) : null;
    handleSlotEndTimeChange(endMinutes);
  });

  if (slotEndSelect) {
    slotEndSelect.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (slotTaskInput) {
          slotTaskInput.focus();
        }
      }
    });
  }

  if (slotTaskInput) {
    slotTaskInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey || !e.shiftKey)) {
        if (slotNextBtn && !slotNextBtn.disabled) {
          e.preventDefault();
          slotNextBtn.click();
        }
      }
    });
  }

  slotTaskInput.addEventListener('input', () => {
    adjustSlotTaskInputHeight();
    clearSummarySaveMessage();
    const dayData = getCurrentDayData();
    if (dayData && dayData.slots[currentSlotIndex]) {
      const curSlot = dayData.slots[currentSlotIndex];
      curSlot.taskText = slotTaskInput.value;
      curSlot.text = slotTaskInput.value;

      if (textSaveDebounceTimer) {
        clearTimeout(textSaveDebounceTimer);
        textSaveDebounceTimer = null;
      }
      const slotStart = getEffectiveSlotStart(dayData, currentSlotIndex);
      const isUnchangedSavedTime = Boolean(
        renderedSlotSnapshot
        && renderedSlotSnapshot.dateKey === selectedDateKey
        && renderedSlotSnapshot.slotIndex === currentSlotIndex
        && !renderedSlotSnapshot.wasEmpty
        && renderedSlotSnapshot.origStart === slotStart
        && renderedSlotSnapshot.origEnd === curSlot.end
      );
      const overlapsSaved = !isUnchangedSavedTime
        && typeof curSlot.end === 'number' && !isNaN(curSlot.end)
        && findAllConflictingSavedSlotsForInterval(dayData, slotStart, curSlot.end, currentSlotIndex).length > 0;
      if (!overlapsSaved) {
        textSaveDebounceTimer = setTimeout(() => {
          textSaveDebounceTimer = null;
          saveStorage(selectedDateKey);
        }, 600);
      }
    }
  });

  function updateSlotReminderBellUI(slot) {
    if (!slotReminderBellBtn) return;
    const isAlarmOn = Boolean(slot && slot.alarmEnabled === true);
    slotReminderBellBtn.classList.toggle('alarm-on', isAlarmOn);
    slotReminderBellBtn.setAttribute('aria-pressed', String(isAlarmOn));
    slotReminderBellBtn.setAttribute(
      'title',
      isAlarmOn
        ? 'Audible Alarm + Browser Notification enabled for this task. Click to switch to Notification Only.'
        : 'Notification Only enabled by default. Click to enable Audible Alarm + Notification for this task.'
    );
    if (slotReminderBellLabel) {
      slotReminderBellLabel.textContent = isAlarmOn ? 'Alarm + Notification ON' : 'Notification Only';
    }
  }

  if (slotReminderBellBtn) {
    slotReminderBellBtn.addEventListener('click', async () => {
      const dayData = getCurrentDayData();
      if (!dayData || !Array.isArray(dayData.slots) || !dayData.slots[currentSlotIndex]) return;

      const slot = dayData.slots[currentSlotIndex];
      const nextAlarmState = !Boolean(slot.alarmEnabled);
      slot.alarmEnabled = nextAlarmState;

      updateSlotReminderBellUI(slot);
      unlockTaskAlarmAudio();

      if (nextAlarmState && typeof Notification !== 'undefined' && Notification.permission === 'default') {
        try {
          await Notification.requestPermission();
          updateReminderSettingsUI();
        } catch (e) {}
      }

      saveStorage(selectedDateKey);
    });
  }

  function cleanupTrailingEmptySlots(dayData) {
    if (!dayData || !Array.isArray(dayData.slots)) return;
    // A new empty slot exists only while the user is on its page. If the user leaves it (Back or leaving the page)
    // with End and text empty, delete it. Never keep an empty slot.
    while (dayData.slots.length > 1 && isSlotEmpty(dayData.slots[dayData.slots.length - 1])) {
      dayData.slots.pop();
    }
  }

  slotBackBtn.addEventListener('click', () => {
    flushPendingDebouncedSave();
    const dayData = getCurrentDayData();
    if (dayData) {
      if (isSlotEmpty(dayData.slots[currentSlotIndex])) {
        dayData.slots.splice(currentSlotIndex, 1);
        if (dayData.slots.length === 0) {
          dayData.slots = [
            {
              id: "slot-1",
              start: dayData.startMinutes,
              end: null,
              taskText: "",
              status: "NONE",
              markedAt: null,
              alarmEnabled: false,
            },
          ];
        }
        saveStorage(selectedDateKey);
      }
    }

    if (currentSlotIndex === 0) {
      initSettingsView();
      switchView('settings');
    } else {
      currentSlotIndex--;
      renderSlotPage();
    }
  });

  slotNextBtn.addEventListener('click', () => {
    const dayData = getCurrentDayData();
    if (!dayData) return;

    if (textSaveDebounceTimer) {
      clearTimeout(textSaveDebounceTimer);
      textSaveDebounceTimer = null;
    }

    const slot = dayData.slots[currentSlotIndex];
    const isSameLoadedSlot = Boolean(
      renderedSlotSnapshot
      && renderedSlotSnapshot.dateKey === selectedDateKey
      && renderedSlotSnapshot.slotIndex === currentSlotIndex
    );
    const isUnchangedSavedSlotTime = Boolean(
      isSameLoadedSlot
      && !renderedSlotSnapshot.wasEmpty
      && renderedSlotSnapshot.origEnd !== null
      && renderedSlotSnapshot.origEnd === slot.end
    );
    const validationError = getSlotValidationError(slot, currentSlotIndex, dayData.slots, dayData.startMinutes, dayData.endMinutes, isUnchangedSavedSlotTime);
    if (validationError) {
      updateSlotValidationUI(true);
      return;
    }

    const slotStart = getEffectiveSlotStart(dayData, currentSlotIndex);
    const slotEnd = slot.end;
    const newWorkName = (slot.taskText || slot.text || '').trim() || '(Untitled work)';
    const isGenuinelyNewOrTimeEdited = !isSameLoadedSlot
      || renderedSlotSnapshot.wasEmpty
      || renderedSlotSnapshot.origEnd === null
      || renderedSlotSnapshot.origStart !== slotStart
      || renderedSlotSnapshot.origEnd !== slotEnd;

    if (isGenuinelyNewOrTimeEdited) {
      const conflicts = findAllConflictingSavedSlotsForInterval(dayData, slotStart, slotEnd, currentSlotIndex);

      // Show confirmation dialog ONLY when an actual overlap with previously saved active work occurs
      if (conflicts.length > 0) {
        openSlotOverlapWarningDialog({
          dateKey: selectedDateKey,
          slotIndex: currentSlotIndex,
          slotStart,
          slotEnd,
          newWorkName,
          conflicts,
          wasEmpty: !isSameLoadedSlot || renderedSlotSnapshot.wasEmpty,
          origStart: isSameLoadedSlot ? renderedSlotSnapshot.origStart : slotStart,
          origEnd: isSameLoadedSlot ? renderedSlotSnapshot.origEnd : null,
        });
        return;
      }
    }

    // No conflict: save current slot safely without moving or altering any existing saved slots
    saveStorage(selectedDateKey);

    // If there is another previously saved slot after the current slot, navigate directly to it in order
    // without creating any duplicate or empty slots.
    const nextSavedIdx = dayData.slots.findIndex((s, idx) => idx > currentSlotIndex && !isSlotEmpty(s));
    if (nextSavedIdx !== -1) {
      dayData.slots = dayData.slots.filter((s, idx) => idx <= currentSlotIndex || !isSlotEmpty(s));
      dayData.slots.forEach((s, idx) => { s.id = `slot-${idx + 1}`; });
      currentSlotIndex = currentSlotIndex + 1;
      saveStorage(selectedDateKey);
      renderSlotPage();
      return;
    }

    // If this slot's End time EQUALS the day's Ending Time: Finish saves and opens the SUMMARY page
    if (slotEnd >= dayData.endMinutes) {
      cleanupTrailingEmptySlots(dayData);
      saveStorage(selectedDateKey);
      renderSummaryView();
      switchView('summary');
      return;
    }

    // Genuinely new slot after all saved slots: next Starting Time follows Finished By time
    const nextStart = findNextAvailableStartAfter(dayData, slotEnd);
    openNextSlotAtStartTime(dayData, selectedDateKey, nextStart);
  });

  function formatMarkedAtMessage(status, markedAt, planDateKey) {
    if (!status || status === "NONE") {
      return { text: "Not marked yet", muted: true };
    }
    if (!markedAt) {
      if (status === "COMPLETED") {
        return { text: "Marked Completed (time not recorded)", muted: false };
      } else {
        return { text: "Marked Not Completed (time not recorded)", muted: false };
      }
    }

    const markDate = new Date(markedAt);
    if (isNaN(markDate.getTime())) {
      return {
        text: status === "COMPLETED" ? "Marked Completed (time not recorded)" : "Marked Not Completed (time not recorded)",
        muted: false
      };
    }

    const markDayKey = getLocalDateKey(markDate);
    const timePart = formatMinutesTo12Hour(markDate.getHours() * 60 + markDate.getMinutes());

    const isDifferentDay = markDayKey !== planDateKey;
    const prefix = status === "COMPLETED" ? "✓ Marked Completed" : "✗ Marked Not Completed";

    if (isDifferentDay) {
      const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      const datePart = `${days[markDate.getDay()]}, ${markDate.getDate()} ${months[markDate.getMonth()]}`;
      return { text: `${prefix} on ${datePart} at ${timePart}`, muted: false };
    }

    return { text: `${prefix} at ${timePart}`, muted: false };
  }

  // --- SUMMARY MARKING RULES LOGIC ---
  function canSlotBeMarkedNow(startMinutes) {
    const todayStr = getLocalDateKey(todayDate);
    if (selectedDateKey < todayStr) {
      // Past date: every slot can be marked
      return true;
    }
    if (selectedDateKey > todayStr) {
      // Future date: no slot can be marked
      return false;
    }
    // Summary of TODAY: can be marked only when its start time has arrived
    const currentMin = getDeviceCurrentMinutes();
    return startMinutes <= currentMin;
  }

  function getSlotMarkRestrictionMessage(startMinutes) {
    const todayStr = getLocalDateKey(todayDate);
    if (selectedDateKey > todayStr) {
      const selObj = parseLocalDateKey(selectedDateKey);
      const fullDateStr = formatFullDisplayDate(selObj); // e.g. "Thu, 12 Nov 2026"
      return `This date has not come yet. You can mark this work on ${fullDateStr}.`;
    }
    return `It is not time yet. You can mark this work after it starts at ${formatMinutesTo12Hour(startMinutes)}.`;
  }

  function clearAllSummarySlotWarnings() {
    if (!summarySlotsList) return;
    const groups = summarySlotsList.querySelectorAll('.slot-status-btn-group');
    groups.forEach((g) => {
      if (typeof g.clearSlotWarning === 'function') {
        g.clearSlotWarning();
      }
    });
  }

  function updateSummaryMarkingRulesInPlace() {
    if (!summarySlotsList || !views.summary || !views.summary.classList.contains('active')) return;
    const cards = summarySlotsList.querySelectorAll('.summary-slot-card');
    cards.forEach((card) => {
      const btnGroup = card.querySelector('.slot-status-btn-group');
      if (!btnGroup) return;

      const btnCompleted = btnGroup.querySelector('.slot-status-btn[aria-label*="Completed"]');
      const btnCancel = btnGroup.querySelector('.slot-status-btn[aria-label*="Cancel"]');
      const startMinVal = card.dataset.startMinutes ? parseInt(card.dataset.startMinutes, 10) : null;

      if (startMinVal !== null && !isNaN(startMinVal)) {
        const canMark = canSlotBeMarkedNow(startMinVal);
        const isCompActive = btnCompleted && btnCompleted.classList.contains('completed-active');
        const isCancelActive = btnCancel && btnCancel.classList.contains('cancelled-active');

        if (!canMark) {
          if (btnCompleted && !isCompActive) btnCompleted.setAttribute('aria-disabled', 'true');
          else if (btnCompleted) btnCompleted.removeAttribute('aria-disabled');

          if (btnCancel && !isCancelActive) btnCancel.setAttribute('aria-disabled', 'true');
          else if (btnCancel) btnCancel.removeAttribute('aria-disabled');
        } else {
          if (btnCompleted) btnCompleted.removeAttribute('aria-disabled');
          if (btnCancel) btnCancel.removeAttribute('aria-disabled');
        }
      }
    });
  }

  // --- SUMMARY VIEW LOGIC ---
  function renderSummaryView() {
    const dayData = getCurrentDayData();
    const selectedObj = parseLocalDateKey(selectedDateKey);
    const shortDateStr = formatShortDisplayDate(selectedObj);

    // Check if the selected date has no actual work (no slots or all slots empty/unwritten)
    cleanupTrailingEmptySlots(dayData);
    const slotsWithTimes = getSlotsWithTimes()
      .filter(item => !isSlotEmpty(item.slot))
      .sort((a, b) => a.startMinutes - b.startMinutes);
    const totalSlots = slotsWithTimes.length;

    // If there is no work on this date (or slots array is empty or has 0 valid/non-empty slots)
    if (!dayData || !Array.isArray(dayData.slots) || dayData.slots.length === 0 || totalSlots === 0) {
      summaryHeaderSubtitle.textContent = `${shortDateStr} - No slots planned`;
      if (summaryUnfinishedBanner) summaryUnfinishedBanner.style.display = "none";
      if (summaryEmptyState) {
        summaryEmptyState.style.display = "block";
        if (summaryEmptyMessage) {
          summaryEmptyMessage.textContent = "No work on this day.";
        }
        if (summaryPlanThisDayBtn) {
          const todayStr = getLocalDateKey(todayDate);
          // For past dates (such as viewing previous work), only show the simple message without the plan button
          summaryPlanThisDayBtn.style.display = selectedDateKey < todayStr ? "none" : "inline-flex";
        }
      }
      summarySlotsList.innerHTML = "";
      if (summaryResultArea) summaryResultArea.innerHTML = "";
      if (summarySaveSection) summarySaveSection.style.display = "none";
      return;
    }

    if (summaryEmptyState) summaryEmptyState.style.display = "none";
    if (summarySaveSection) summarySaveSection.style.display = "flex";

    const startStr = formatMinutesTo12Hour(dayData.startMinutes);
    const endStr = formatMinutesTo12Hour(dayData.endMinutes);

    // Cards are sorted by start time. Subtitle shows selected date and number of slots.
    summaryHeaderSubtitle.textContent = `${shortDateStr} - ${startStr} - ${endStr}, ${totalSlots} ${totalSlots === 1 ? "slot" : "slots"}`;

    // Handle Unfinished Plan Banner
    const isFinished = isScheduleFinished(dayData);
    if (!isFinished) {
      if (summaryUnfinishedBanner) summaryUnfinishedBanner.style.display = "flex";
    } else {
      if (summaryUnfinishedBanner) summaryUnfinishedBanner.style.display = "none";
    }

    // Render cards using textContent exclusively for user text
    summarySlotsList.innerHTML = "";
    slotsWithTimes.forEach(({ slot, slotNumber, startMinutes, endMinutes }, slotIndex) => {
      const card = document.createElement('div');
      card.className = "summary-slot-card";
      card.dataset.startMinutes = String(startMinutes);
      card.dataset.slotIndex = String(slotIndex);

      const slotStartStr = formatMinutesTo12Hour(startMinutes);
      const slotEndStr = formatMinutesTo12Hour(endMinutes);
      const durationMinutes = Math.max(0, endMinutes - startMinutes);

      // Row 1: Time row (Badge + Time text + Duration)
      const timeRow = document.createElement('div');
      timeRow.className = "summary-slot-time-row";

      const badgeSpan = document.createElement('span');
      badgeSpan.className = "summary-slot-badge";
      badgeSpan.textContent = `Slot ${slotNumber}`;

      const timeText = document.createElement('span');
      timeText.className = "summary-slot-time-text";
      timeText.textContent = `${slotStartStr} – ${slotEndStr}`;

      const durSpan = document.createElement('span');
      durSpan.className = "summary-slot-duration-pill";
      durSpan.textContent = `${durationMinutes}m`;

      timeRow.appendChild(badgeSpan);
      timeRow.appendChild(timeText);
      timeRow.appendChild(durSpan);
      card.appendChild(timeRow);

      // Row 2: Task Description Row (Next line after time)
      const taskRow = document.createElement('div');
      taskRow.className = "summary-slot-task-row";

      const taskTextEl = document.createElement('div');
      taskTextEl.className = "summary-slot-task-text";
      if (slot.taskText && slot.taskText.trim().length > 0) {
        taskTextEl.textContent = slot.taskText;
      } else {
        const emptySpan = document.createElement('span');
        emptySpan.style.cssText = "color: var(--slate-400); font-style: italic;";
        emptySpan.textContent = "No task written";
        taskTextEl.appendChild(emptySpan);
      }
      taskRow.appendChild(taskTextEl);
      card.appendChild(taskRow);

      // Row 3: Action Buttons Row (Below the task text: Edit, Completed, Not Completed)
      const buttonsRow = document.createElement('div');
      buttonsRow.className = "summary-slot-buttons-row";

      // 1. Edit Button
      const editBtn = document.createElement('button');
      editBtn.type = "button";
      editBtn.className = "btn-summary-slot-edit";
      editBtn.setAttribute('aria-label', `Edit Slot ${slotNumber}`);
      editBtn.innerHTML = `
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M12 20h9"></path>
          <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
        </svg>
        <span>Edit</span>
      `;
      editBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openEditSlotModal(slotNumber - 1);
      });

      // 2. Status Buttons: ✓ Completed and Cancel
      const btnGroup = document.createElement('div');
      btnGroup.className = "slot-status-btn-group";

      const btnCompleted = document.createElement('button');
      btnCompleted.type = "button";
      btnCompleted.className = "slot-status-btn";
      btnCompleted.innerHTML = `<span>✓ Completed</span>`;
      btnCompleted.setAttribute('aria-label', `Mark slot ${slotNumber} Completed`);

      const btnCancel = document.createElement('button');
      btnCancel.type = "button";
      btnCancel.className = "slot-status-btn";
      btnCancel.innerHTML = `<span>Cancel</span>`;
      btnCancel.setAttribute('aria-label', `Mark slot ${slotNumber} Cancel`);

      btnGroup.appendChild(btnCompleted);
      btnGroup.appendChild(btnCancel);

      buttonsRow.appendChild(editBtn);
      buttonsRow.appendChild(btnGroup);
      card.appendChild(buttonsRow);

      // Confirmation message: "This work has been cancelled."
      const cancelledMsgEl = document.createElement('div');
      cancelledMsgEl.className = 'slot-status-cancelled-msg';
      cancelledMsgEl.textContent = 'This work has been cancelled.';
      cancelledMsgEl.style.display = 'none';
      card.appendChild(cancelledMsgEl);

      // Warning message container (only for error/time restriction alerts, no status text)
      const markWarningEl = document.createElement('div');
      markWarningEl.className = 'slot-mark-time-warning';
      markWarningEl.setAttribute('role', 'status');
      markWarningEl.setAttribute('aria-live', 'polite');
      markWarningEl.style.display = 'none';

      card.appendChild(markWarningEl);

      let warningDismissTimer = null;

      function clearSlotWarning() {
        if (warningDismissTimer) {
          clearTimeout(warningDismissTimer);
          warningDismissTimer = null;
        }
        markWarningEl.textContent = '';
        markWarningEl.style.display = 'none';
      }

      function showSlotWarning(msgText) {
        clearAllSummarySlotWarnings();
        markWarningEl.textContent = msgText;
        markWarningEl.style.display = 'block';
        warningDismissTimer = setTimeout(() => {
          clearSlotWarning();
        }, 6000);
      }

      btnGroup.clearSlotWarning = clearSlotWarning;

      function updateSlotCardButtons() {
        const currentStatus = slot.status || "NONE";
        const isComp = currentStatus === "COMPLETED";
        const isCancel = currentStatus === "CANCELLED";
        const isNotComp = currentStatus === "NOT_COMPLETED";

        // Toggle card style class
        card.classList.toggle('status-not-completed', isNotComp);
        card.classList.toggle('status-cancelled', isCancel);
        card.classList.toggle('status-unmarked', !isComp && !isCancel && !isNotComp);

        btnCompleted.classList.toggle('completed-active', isComp);
        btnCompleted.setAttribute('aria-pressed', String(isComp));

        btnCancel.classList.toggle('cancelled-active', isCancel);
        btnCancel.setAttribute('aria-pressed', String(isCancel));

        // When user clicks Cancel button: display confirmation message "This work has been cancelled."
        cancelledMsgEl.style.display = isCancel ? 'flex' : 'none';

        // Evaluate whether this slot can be marked right now
        const canMark = canSlotBeMarkedNow(startMinutes);
        if (!canMark) {
          if (!isComp) btnCompleted.setAttribute('aria-disabled', 'true');
          else btnCompleted.removeAttribute('aria-disabled');

          if (!isCancel) btnCancel.setAttribute('aria-disabled', 'true');
          else btnCancel.removeAttribute('aria-disabled');
        } else {
          btnCompleted.removeAttribute('aria-disabled');
          btnCancel.removeAttribute('aria-disabled');
        }
      }

      btnCompleted.addEventListener('click', () => {
        clearSummarySaveMessage();
        const isCurrentlyActive = slot.status === "COMPLETED";

        if (!isCurrentlyActive) {
          const canMark = canSlotBeMarkedNow(startMinutes);
          if (!canMark) {
            const warningText = getSlotMarkRestrictionMessage(startMinutes);
            showSlotWarning(warningText);
            return;
          }
        }

        clearAllSummarySlotWarnings();

        if (isCurrentlyActive) {
          slot.status = "NONE";
          slot.markedAt = null;
        } else {
          slot.status = "COMPLETED";
          slot.markedAt = getIsoTimestamp();
        }
        saveStorage(selectedDateKey); // Immediate save
        updateSlotCardButtons();
        updateSummaryResult();
        updateSummarySaveState();
      });

      btnCancel.addEventListener('click', () => {
        clearSummarySaveMessage();
        const isCurrentlyActive = slot.status === "CANCELLED";

        if (!isCurrentlyActive) {
          const canMark = canSlotBeMarkedNow(startMinutes);
          if (!canMark) {
            const warningText = getSlotMarkRestrictionMessage(startMinutes);
            showSlotWarning(warningText);
            return;
          }
        }

        clearAllSummarySlotWarnings();

        if (isCurrentlyActive) {
          slot.status = "NONE";
          slot.markedAt = null;
        } else {
          slot.status = "CANCELLED";
          slot.markedAt = getIsoTimestamp();
        }
        saveStorage(selectedDateKey); // Immediate save
        updateSlotCardButtons();
        updateSummaryResult();
        updateSummarySaveState();
      });

      updateSlotCardButtons();
      summarySlotsList.appendChild(card);
    });

    updateSummaryResult();
    updateSummarySaveState();
  }

  // --- SLOT EDITING DIALOG LOGIC ---
  function openEditSlotModal(slotIndex, targetDateKey = null) {
    const editDateKey = targetDateKey || selectedDateKey;
    const dayData = state.days[editDateKey] || (editDateKey === selectedDateKey ? getCurrentDayData() : null);
    if (!dayData || !dayData.slots || !dayData.slots[slotIndex]) return;

    currentEditingSlotIndex = slotIndex;
    currentEditingDateKey = editDateKey;
    const slot = dayData.slots[slotIndex];
    const sStart = getEffectiveSlotStart(dayData, slotIndex);
    const sEnd = typeof slot.end === "number" ? slot.end : sStart;

    if (summaryEditDialogTitle) {
      summaryEditDialogTitle.textContent = `Edit Slot ${slotIndex + 1}`;
    }
    if (summaryEditStartInput) {
      summaryEditStartInput.value = formatMinutesTo12Hour(sStart);
    }
    if (summaryEditEndInput) {
      summaryEditEndInput.value = formatMinutesTo12Hour(sEnd);
    }
    if (summaryEditTaskInput) {
      summaryEditTaskInput.value = slot.taskText || slot.text || "";
    }
    if (summaryEditStartError) {
      summaryEditStartError.textContent = "";
      summaryEditStartError.style.display = "none";
    }
    if (summaryEditEndError) {
      summaryEditEndError.textContent = "";
      summaryEditEndError.style.display = "none";
    }

    if (summaryEditSlotDialog) {
      if (typeof summaryEditSlotDialog.showModal === "function") {
        summaryEditSlotDialog.showModal();
      } else {
        summaryEditSlotDialog.setAttribute("open", "");
      }
      summaryEditStartInput.focus();
    }
  }

  function closeEditSlotModal() {
    currentEditingSlotIndex = null;
    currentEditingDateKey = null;
    if (summaryEditSlotDialog) {
      if (typeof summaryEditSlotDialog.close === "function") {
        summaryEditSlotDialog.close();
      } else {
        summaryEditSlotDialog.removeAttribute("open");
      }
    }
    if (pendingAffectedSlotEditContext) {
      const pausedCtx = pendingAffectedSlotEditContext;
      pendingAffectedSlotEditContext = null;
      pendingTimeChangeAffected = pausedCtx;
      renderAffectedSlotsTimeChangeDialog();
    }
  }

  if (summaryEditSlotDialog) {
    if (summaryEditStartInput) {
      summaryEditStartInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handleTimeFieldBlur(summaryEditStartInput);
          if (summaryEditEndInput) summaryEditEndInput.focus();
        }
      });
      summaryEditStartInput.addEventListener('blur', () => handleTimeFieldBlur(summaryEditStartInput));
    }
    if (summaryEditEndInput) {
      summaryEditEndInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handleTimeFieldBlur(summaryEditEndInput);
          if (summaryEditTaskInput) summaryEditTaskInput.focus();
        }
      });
      summaryEditEndInput.addEventListener('blur', () => handleTimeFieldBlur(summaryEditEndInput));
    }
    if (summaryEditTaskInput) {
      summaryEditTaskInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          if (summaryEditDialogSaveBtn) summaryEditDialogSaveBtn.click();
        }
      });
    }
  }

  if (summaryEditDialogCloseBtn) {
    summaryEditDialogCloseBtn.addEventListener('click', closeEditSlotModal);
  }
  if (summaryEditDialogCancelBtn) {
    summaryEditDialogCancelBtn.addEventListener('click', closeEditSlotModal);
  }

  if (summaryEditDialogSaveBtn) {
    summaryEditDialogSaveBtn.addEventListener('click', () => {
      const editDateKey = currentEditingDateKey || selectedDateKey;
      const dayData = state.days[editDateKey] || (editDateKey === selectedDateKey ? getCurrentDayData() : null);
      if (!dayData || currentEditingSlotIndex === null) return;

      const idx = currentEditingSlotIndex;
      const startParsed = parseFlexibleTime(summaryEditStartInput.value);
      const endParsed = parseFlexibleTime(summaryEditEndInput.value);
      const newTaskText = (summaryEditTaskInput.value || "").trim();

      let hasError = false;

      if (startParsed.error || startParsed.minutes === null) {
        summaryEditStartError.textContent = "Please enter a valid time (e.g. 9:00 AM).";
        summaryEditStartError.style.display = "block";
        hasError = true;
      } else {
        summaryEditStartError.style.display = "none";
      }

      if (endParsed.error || endParsed.minutes === null) {
        summaryEditEndError.textContent = "Please enter a valid time (e.g. 10:30 AM).";
        summaryEditEndError.style.display = "block";
        hasError = true;
      } else if (startParsed.minutes !== null && endParsed.minutes <= startParsed.minutes) {
        summaryEditEndError.textContent = "Ending time must be after starting time.";
        summaryEditEndError.style.display = "block";
        hasError = true;
      } else {
        summaryEditEndError.style.display = "none";
      }

      if (hasError) return;

      const newStart = startParsed.minutes;
      const newEnd = endParsed.minutes;
      const targetSlot = dayData.slots[idx];
      const origSlotStart = getEffectiveSlotStart(dayData, idx);
      const origSlotEnd = typeof targetSlot.end === "number" ? targetSlot.end : null;
      const wasFromAffectedDialog = Boolean(pendingAffectedSlotEditContext);

      if (!wasFromAffectedDialog) {
        if (typeof dayData.startMinutes === "number" && newStart < dayData.startMinutes && newStart !== origSlotStart) {
          summaryEditStartError.textContent = `Starting time cannot be earlier than ${formatMinutesTo12Hour(dayData.startMinutes)}.`;
          summaryEditStartError.style.display = "block";
          return;
        }
        if (typeof dayData.endMinutes === "number" && newEnd > dayData.endMinutes && newEnd !== origSlotEnd) {
          summaryEditEndError.textContent = `Ending time cannot exceed the daily Ending Time (${formatMinutesTo12Hour(dayData.endMinutes)}).`;
          summaryEditEndError.style.display = "block";
          return;
        }
      }

      targetSlot.start = newStart;
      targetSlot.end = newEnd;
      targetSlot.taskText = newTaskText;
      targetSlot.text = newTaskText;

      if (wasFromAffectedDialog) {
        dayData.slots.sort((a, b) => {
          const aStart = typeof a.start === "number" ? a.start : 0;
          const bStart = typeof b.start === "number" ? b.start : 0;
          return aStart - bStart;
        });
        dayData.slots.forEach((s, sIdx) => {
          s.id = `slot-${sIdx + 1}`;
        });
        saveStorage(editDateKey);
        const resumedCtx = pendingAffectedSlotEditContext;
        pendingAffectedSlotEditContext = null;
        closeEditSlotModal();
        pendingTimeChangeAffected = resumedCtx;
        renderAffectedSlotsTimeChangeDialog();
        return;
      }

      dayData.slots.sort((a, b) => (typeof a.start === "number" ? a.start : 0) - (typeof b.start === "number" ? b.start : 0));
      dayData.slots.forEach((s, sIdx) => {
        s.id = `slot-${sIdx + 1}`;
      });

      // Save immediately to persistent storage
      saveStorage(editDateKey);
      closeEditSlotModal();

      if (views.upcomingEventDetails && views.upcomingEventDetails.classList.contains('active')) {
        openUpcomingEventDetailsPageC(editDateKey);
      } else {
        renderSummaryView();
        showSaveSuccessMessage();
      }
    });
  }

  summaryContinuePlanningBtn.addEventListener('click', () => {
    const dayData = getCurrentDayData();
    if (!dayData) return;
    currentSlotIndex = getFirstUnfinishedSlotIndex(dayData);
    renderSlotPage();
    switchView('slot');
  });

  if (summaryPlanThisDayBtn) {
    summaryPlanThisDayBtn.addEventListener('click', () => {
      initSettingsView();
      switchView('settings');
    });
  }

  function updateSummaryResult() {
    if (!summaryResultArea) return;
    summaryResultArea.innerHTML = "";

    const dayData = getCurrentDayData();
    if (!dayData || !dayData.slots) return;

    const validSlots = (dayData.slots || []).filter(s => !isSlotEmpty(s));
    const total = validSlots.length;
    const isFinished = areAllSlotsValid(dayData);
    const completedCount = validSlots.filter((s) => s.status === "COMPLETED").length;
    const notCompletedCount = validSlots.filter((s) => s.status === "NOT_COMPLETED").length;
    const allCompleted = total > 0 && completedCount === total;
    const allNotCompleted = total > 0 && notCompletedCount === total;
    const isHalfOrPartlyCompleted = total > 0 && ((completedCount > 0 && completedCount < total) || (notCompletedCount > 0 && notCompletedCount < total));

    function createResultCard(modifierClass, messageText, imgSrc, imgAlt) {
      const card = document.createElement('div');
      card.className = `result-card ${modifierClass}`.trim();

      const msg = document.createElement('h2');
      msg.className = "result-message";
      msg.textContent = messageText;

      const img = document.createElement('img');
      img.className = "result-image";
      img.alt = imgAlt;
      img.width = 440;
      img.height = 293;
      img.src = imgSrc;

      const imgWrapper = document.createElement('div');
      imgWrapper.className = "result-image-wrapper";
      imgWrapper.appendChild(img);

      card.appendChild(imgWrapper);
      card.appendChild(msg);
      return card;
    }

    // 1. Fully Completed: Smiley Emoji + "Work complete"
    if (allCompleted && isFinished) {
      const card = createResultCard(
        "",
        "Work complete! Excellent job!",
        "images/happy.png",
        "Happy smiley emoji: Work fully completed"
      );
      summaryResultArea.appendChild(card);
    }
    // 2. Half / Partly Completed: Encouraging Emoji + Encouraging Message
    else if (isHalfOrPartlyCompleted) {
      const card = createResultCard(
        "result-card-half-completed",
        `Great effort! ${completedCount} of ${total} slots completed. Keep going!`,
        "images/encouraging.png",
        "Encouraging emoji: Great progress made"
      );
      summaryResultArea.appendChild(card);
    }
    // 3. Not Full Completed / None Completed: Sad Emoji + Message
    else if (allNotCompleted) {
      const card = createResultCard(
        "result-card-not-completed",
        "Work not completed. Don't worry, tomorrow is a new day!",
        "images/sad.png",
        "Reflective sad emoji: Work not completed"
      );
      summaryResultArea.appendChild(card);
    }
    // 4. Any not completed (unmarked mix): Show Sad Emoji with supportive message
    else if (notCompletedCount > 0) {
      const card = createResultCard(
        "result-card-not-completed",
        "Some tasks were not completed. Stay positive and keep pushing!",
        "images/sad.png",
        "Reflective sad emoji: Work not fully completed"
      );
      summaryResultArea.appendChild(card);
    }
    // Neutral unmarked case: Prompt hint
    else {
      const hint = document.createElement('p');
      hint.className = "result-hint";
      hint.textContent = "Mark slots Completed or Not Completed to view your result.";
      summaryResultArea.appendChild(hint);
    }
  }

  summaryBackBtn.addEventListener('click', () => {
    const dayData = getCurrentDayData();
    if (dayData && dayData.slots.length > 0) {
      currentSlotIndex = dayData.slots.length - 1;
      renderSlotPage();
      switchView('slot');
    } else {
      initSettingsView();
      switchView('settings');
    }
  });

  if (summaryEditTimesBtn) {
    summaryEditTimesBtn.addEventListener('click', () => {
      initSettingsView();
      switchView('settings');
      if (startInput) startInput.focus();
    });
  }

  function updateSummarySaveState() {
    if (!summarySaveBtn || !summarySaveHint) return;
    const dayData = getCurrentDayData();
    const valid = areAllSlotsValid(dayData);

    if (valid) {
      summarySaveBtn.disabled = false;
      summarySaveBtn.textContent = "Save";
      summarySaveHint.textContent = "Press Save to store this day.";
    } else {
      summarySaveBtn.disabled = true;
      summarySaveBtn.textContent = "Save";
      summarySaveHint.textContent = "Finish the plan to save.";
    }
  }

  function showSaveSuccessMessage() {
    // Show ONE green message "Saved Successfully!" with a check mark above the Save button
    if (summaryFinishMessage) {
      summaryFinishMessage.innerHTML = "";
      summaryFinishMessage.className = "";
      summaryFinishMessage.style.display = "none";
    }

    if (summarySaveMessage) {
      summarySaveMessage.innerHTML = "";
      summarySaveMessage.className = "save-message-box save-message-success";
      summarySaveMessage.style.display = "flex";

      const checkIcon = document.createElement('span');
      checkIcon.setAttribute('aria-hidden', 'true');
      checkIcon.style.marginRight = "8px";
      checkIcon.textContent = "✓";

      const msgSpan = document.createElement('span');
      msgSpan.textContent = "Saved Successfully!";

      summarySaveMessage.appendChild(checkIcon);
      summarySaveMessage.appendChild(msgSpan);
    }
  }

  function showSaveErrorMessage() {
    if (!summarySaveMessage) return;
    summarySaveMessage.innerHTML = "";
    summarySaveMessage.className = "save-message-box save-message-error";
    summarySaveMessage.style.display = "flex";

    const errorSpan = document.createElement('span');
    errorSpan.textContent = "Could not save. Check your internet and try again.";

    const retryBtn = document.createElement('button');
    retryBtn.type = "button";
    retryBtn.className = "btn-save-retry";
    retryBtn.textContent = "Retry";
    retryBtn.setAttribute('aria-label', "Retry saving this day's work");
    retryBtn.addEventListener('click', () => {
      handleSaveDay();
    });

    summarySaveMessage.appendChild(errorSpan);
    summarySaveMessage.appendChild(retryBtn);
  }

  async function handleSaveDay() {
    const dayData = getCurrentDayData();
    if (!dayData || !areAllSlotsValid(dayData)) return;

    if (summarySaveBtn) {
      summarySaveBtn.disabled = true;
      summarySaveBtn.textContent = "Saving…";
    }

    try {
      const nowIso = getIsoTimestamp();
      dayData.savedAt = nowIso;

      // 1. Save to local storage under key including signed-in user id
      saveToLocalStorage();
      if (typeof syncTodayDayScheduleButtonFromState === 'function') {
        syncTodayDayScheduleButtonFromState();
      }

      const serializedSlots = (dayData.slots || []).map((s, idx) => {
        const item = {
          id: s.id || `slot-${idx + 1}`,
          start: typeof s.start === "number" ? s.start : null,
          end: typeof s.end === "number" ? s.end : null,
          text: typeof s.taskText === "string" ? s.taskText : (s.text || ""),
          taskText: typeof s.taskText === "string" ? s.taskText : (s.text || ""),
          status: s.status || "NONE",
          markedAt: s.markedAt || null,
        };
        if (s.isMeeting) item.isMeeting = true;
        if (s.activityType) item.activityType = s.activityType;
        if (s.clientName) item.clientName = s.clientName;
        if (s.details) item.details = s.details;
        if (s.reminderMessage) item.reminderMessage = s.reminderMessage;
        if (s.reminderLang) item.reminderLang = s.reminderLang;
        if (s.startedAt) item.startedAt = s.startedAt;
        if (s.alarmEnabled === true) item.alarmEnabled = true;
        return item;
      });

      // 2. Upsert to Supabase planner_days if signed in
      if (supabaseClient && currentUserId && currentUserId !== "anonymous") {
        try {
          await supabaseClient
            .from('planner_days')
            .upsert({
              user_id: currentUserId,
              day: selectedDateKey,
              start_min: dayData.startMinutes,
              end_min: dayData.endMinutes,
              slots: serializedSlots,
              saved_at: nowIso,
            }, { onConflict: 'user_id,day' });
        } catch (supaErr) {
          console.warn("Supabase background save warning (saved locally):", supaErr);
        }
      }

      showSaveSuccessMessage();
    } catch (err) {
      console.warn("Save day error:", err);
      showSaveErrorMessage();
    } finally {
      if (summarySaveBtn) {
        summarySaveBtn.disabled = false;
        summarySaveBtn.textContent = "Save";
      }
    }
  }

  if (summarySaveBtn) {
    summarySaveBtn.addEventListener('click', handleSaveDay);
  }

  if (summaryNextBtn) {
    summaryNextBtn.addEventListener('click', () => {
      openWeekReview();
    });
  }

  // --- MONTHLY CALENDAR DIALOG ---
  function renderCalendarGrid() {
    calendarMonthTitle.textContent = formatMonthTitle(calendarViewYear, calendarViewMonth);
    calendarDaysGrid.innerHTML = "";

    const firstDayIndex = new Date(calendarViewYear, calendarViewMonth, 1).getDay();
    const daysInMonth = new Date(calendarViewYear, calendarViewMonth + 1, 0).getDate();

    for (let i = 0; i < firstDayIndex; i++) {
      const emptyCell = document.createElement('div');
      emptyCell.className = "calendar-day-cell empty-slot";
      calendarDaysGrid.appendChild(emptyCell);
    }

    const todayStr = getLocalDateKey(todayDate);

    for (let dayNum = 1; dayNum <= daysInMonth; dayNum++) {
      const dateObj = new Date(calendarViewYear, calendarViewMonth, dayNum);
      const dateKey = getLocalDateKey(dateObj);

      const dayCell = document.createElement('button');
      dayCell.type = "button";
      dayCell.className = "calendar-day-cell";
      dayCell.setAttribute('data-date-key', dateKey);

      if (dateKey === selectedDateKey) {
        dayCell.classList.add('is-selected');
      }
      if (dateKey === todayStr) {
        dayCell.classList.add('is-today');
      }

      const numSpan = document.createElement('span');
      numSpan.className = "calendar-day-num";
      numSpan.textContent = String(dayNum);
      dayCell.appendChild(numSpan);

      const statusSpan = document.createElement('span');
      statusSpan.className = "calendar-status-indicator";

      const completion = getDayCompletionStatus(dateKey);
      if (completion === "FULLY_COMPLETED") {
        statusSpan.classList.add('cal-status-fully');
        statusSpan.textContent = "✓";
      } else if (completion === "PARTLY_COMPLETED") {
        statusSpan.classList.add('cal-status-partly');
        statusSpan.textContent = "–";
      } else if (completion === "NOT_COMPLETED") {
        statusSpan.classList.add('cal-status-not');
        statusSpan.textContent = "✗";
      } else if (completion === "PLANNED_UNMARKED") {
        const ring = document.createElement('span');
        ring.className = "cal-status-unmarked";
        statusSpan.appendChild(ring);
      }

      dayCell.appendChild(statusSpan);

      dayCell.addEventListener('click', () => {
        calendarDialog.close();
        handleSelectDate(dateKey);
      });

      calendarDaysGrid.appendChild(dayCell);
    }
  }

  function openCalendarDialog() {
    const selectedObj = parseLocalDateKey(selectedDateKey);
    calendarViewYear = selectedObj.getFullYear();
    calendarViewMonth = selectedObj.getMonth();
    renderCalendarGrid();
    calendarDialog.showModal();
  }

  calendarToggleBtn.addEventListener('click', openCalendarDialog);

  if (summaryCalendarToggleBtn) {
    summaryCalendarToggleBtn.addEventListener('click', openCalendarDialog);
  }

  calendarCloseBtn.addEventListener('click', () => {
    calendarDialog.close();
  });

  calendarPrevMonthBtn.addEventListener('click', () => {
    calendarViewMonth--;
    if (calendarViewMonth < 0) {
      calendarViewMonth = 11;
      calendarViewYear--;
    }
    renderCalendarGrid();
  });

  calendarNextMonthBtn.addEventListener('click', () => {
    calendarViewMonth++;
    if (calendarViewMonth > 11) {
      calendarViewMonth = 0;
      calendarViewYear++;
    }
    renderCalendarGrid();
  });

  // Keyboard Shortcuts Dialog & Search Elements
  const btnTopShortcutsHelp = document.getElementById('btn-top-shortcuts-help');
  const shortcutsHelpDialog = document.getElementById('shortcuts-help-dialog');
  const shortcutsDialogCloseBtn = document.getElementById('shortcuts-dialog-close-btn');
  const shortcutsDialogOkBtn = document.getElementById('shortcuts-dialog-ok-btn');

  const taskSearchDialog = document.getElementById('task-search-dialog');
  const taskSearchInput = document.getElementById('task-search-input');
  const taskSearchResults = document.getElementById('task-search-results');
  const taskSearchCloseBtn = document.getElementById('task-search-close-btn');

  function openShortcutsDialog() {
    if (shortcutsHelpDialog) {
      if (typeof shortcutsHelpDialog.showModal === 'function') {
        shortcutsHelpDialog.showModal();
      } else {
        shortcutsHelpDialog.setAttribute('open', '');
      }
    }
  }

  function closeShortcutsDialog() {
    if (shortcutsHelpDialog) {
      if (typeof shortcutsHelpDialog.close === 'function') {
        shortcutsHelpDialog.close();
      } else {
        shortcutsHelpDialog.removeAttribute('open');
      }
    }
  }

  if (btnTopShortcutsHelp) {
    btnTopShortcutsHelp.addEventListener('click', openShortcutsDialog);
  }
  if (shortcutsDialogCloseBtn) {
    shortcutsDialogCloseBtn.addEventListener('click', closeShortcutsDialog);
  }
  if (shortcutsDialogOkBtn) {
    shortcutsDialogOkBtn.addEventListener('click', closeShortcutsDialog);
  }

  // Task Search Dialog Functions (Ctrl + K)
  function openTaskSearchDialog() {
    if (taskSearchDialog) {
      if (typeof taskSearchDialog.showModal === 'function') {
        taskSearchDialog.showModal();
      } else {
        taskSearchDialog.setAttribute('open', '');
      }
      if (taskSearchInput) {
        taskSearchInput.value = '';
        taskSearchInput.focus();
      }
      renderTaskSearchResults('');
    }
  }

  function closeTaskSearchDialog() {
    if (taskSearchDialog) {
      if (typeof taskSearchDialog.close === 'function') {
        taskSearchDialog.close();
      } else {
        taskSearchDialog.removeAttribute('open');
      }
    }
  }

  if (taskSearchCloseBtn) {
    taskSearchCloseBtn.addEventListener('click', closeTaskSearchDialog);
  }

  function renderTaskSearchResults(query) {
    if (!taskSearchResults) return;
    const q = (query || '').toLowerCase().trim();
    if (!q) {
      taskSearchResults.innerHTML = '<p class="task-search-empty-hint">Type above to search through your tasks.</p>';
      return;
    }

    const matched = [];
    const daysKeys = Object.keys(state.days || {}).sort().reverse();
    daysKeys.forEach((dKey) => {
      const dayData = state.days[dKey];
      if (!dayData || !Array.isArray(dayData.slots)) return;
      dayData.slots.forEach((s, idx) => {
        const text = (s.taskText || s.text || '').trim();
        if (text && text.toLowerCase().includes(q)) {
          matched.push({
            dateKey: dKey,
            slotIndex: idx,
            slotNumber: idx + 1,
            start: s.start,
            end: s.end,
            taskText: text,
            status: s.status,
          });
        }
      });
    });

    if (matched.length === 0) {
      taskSearchResults.innerHTML = `<p class="task-search-empty-hint">No tasks found matching "${escapeHtml(q)}".</p>`;
      return;
    }

    taskSearchResults.innerHTML = '';
    matched.slice(0, 25).forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'task-search-item-btn';

      const taskP = document.createElement('span');
      taskP.className = 'task-search-item-task';
      taskP.textContent = item.taskText;

      const metaP = document.createElement('span');
      metaP.className = 'task-search-item-meta';
      const dObj = parseLocalDateKey(item.dateKey);
      const timeStr = typeof item.start === 'number' && typeof item.end === 'number'
        ? `${formatMinutesTo12Hour(item.start)} - ${formatMinutesTo12Hour(item.end)}`
        : '';
      metaP.textContent = `${formatFullDisplayDate(dObj)} • Slot ${item.slotNumber} ${timeStr ? '• ' + timeStr : ''}`;

      btn.appendChild(taskP);
      btn.appendChild(metaP);

      btn.addEventListener('click', () => {
        closeTaskSearchDialog();
        selectedDateKey = item.dateKey;
        currentSlotIndex = item.slotIndex;
        renderSlotPage();
        switchView('slot');
      });

      taskSearchResults.appendChild(btn);
    });
  }

  if (taskSearchInput) {
    taskSearchInput.addEventListener('input', () => {
      renderTaskSearchResults(taskSearchInput.value);
    });
  }

  // =========================================================================
  // SMART VOICE-TO-TEXT & VOICE-BASED TASK EDITING (STEP 1)
  // =========================================================================
  const slotVoiceMicBtn = document.getElementById('slot-voice-mic-btn');
  const summaryEditVoiceMicBtn = document.getElementById('summary-edit-voice-mic-btn');

  const voiceLangDialog = document.getElementById('voice-lang-dialog');
  const voiceLangCloseBtn = document.getElementById('voice-lang-close-btn');
  const voiceLangCancelBtn = document.getElementById('voice-lang-cancel-btn');
  const voiceLangTaBtn = document.getElementById('voice-lang-ta-btn');
  const voiceLangEnBtn = document.getElementById('voice-lang-en-btn');

  const voiceRecordingDialog = document.getElementById('voice-recording-dialog');
  const voiceDialogCloseBtn = document.getElementById('voice-dialog-close-btn');
  const voiceCancelBtn = document.getElementById('voice-cancel-btn');
  const voiceStopBtn = document.getElementById('voice-stop-btn');
  const voiceProceedBtn = document.getElementById('voice-proceed-btn');
  const voiceDialogTitle = document.getElementById('voice-dialog-title');
  const voiceDialogStatusIcon = document.getElementById('voice-dialog-status-icon');
  const voiceDialogLangIndicator = document.getElementById('voice-dialog-lang-indicator');
  const voiceLiveDot = document.getElementById('voice-live-dot');
  const voiceLiveText = document.getElementById('voice-live-text');
  const voiceLiveTranscript = document.getElementById('voice-live-transcript');
  const voiceErrorBanner = document.getElementById('voice-error-banner');

  const voiceActionDialog = document.getElementById('voice-action-dialog');
  const voiceActionCloseBtn = document.getElementById('voice-action-close-btn');
  const voiceActionCancelBtn = document.getElementById('voice-action-cancel-btn');
  const voiceExistingTaskDisplay = document.getElementById('voice-existing-task-display');
  const voiceDictatedTaskDisplay = document.getElementById('voice-dictated-task-display');
  const voiceChoiceAddBtn = document.getElementById('voice-choice-add-btn');
  const voiceChoiceReplaceBtn = document.getElementById('voice-choice-replace-btn');
  const voiceChoiceEditBtn = document.getElementById('voice-choice-edit-btn');

  const voiceReplaceConfirmDialog = document.getElementById('voice-replace-confirm-dialog');
  const voiceReplaceConfirmCloseBtn = document.getElementById('voice-replace-confirm-close-btn');
  const voiceReplaceCancelBtn = document.getElementById('voice-replace-cancel-btn');
  const voiceReplaceSlotTitle = document.getElementById('voice-replace-slot-title');
  const voiceReplaceExistingPreview = document.getElementById('voice-replace-existing-preview');
  const voiceReplaceNewPreview = document.getElementById('voice-replace-new-preview');
  const voiceReplaceOptMoveBtn = document.getElementById('voice-replace-opt-move-btn');
  const voiceReplaceOptLaterBtn = document.getElementById('voice-replace-opt-later-btn');
  const voiceReplaceOptDeleteBtn = document.getElementById('voice-replace-opt-delete-btn');

  const voiceMoveSelectDialog = document.getElementById('voice-move-select-dialog');
  const voiceMoveCloseBtn = document.getElementById('voice-move-close-btn');
  const voiceMoveCancelBtn = document.getElementById('voice-move-cancel-btn');
  const voiceMoveTaskPreview = document.getElementById('voice-move-task-preview');
  const voiceMoveSlotList = document.getElementById('voice-move-slot-list');
  const voiceMoveExtendDayBtn = document.getElementById('voice-move-extend-day-btn');

  const voiceMoveCombineDialog = document.getElementById('voice-move-combine-dialog');
  const voiceCombineCancelBtn = document.getElementById('voice-combine-cancel-btn');
  const voiceCombineConfirmBtn = document.getElementById('voice-combine-confirm-btn');
  const voiceCombineSlotTime = document.getElementById('voice-combine-slot-time');
  const voiceCombineExistingTask = document.getElementById('voice-combine-existing-task');
  const voiceCombineMovedTask = document.getElementById('voice-combine-moved-task');

  const voiceDeleteConfirmDialog = document.getElementById('voice-delete-confirm-dialog');
  const voiceDeleteCancelBtn = document.getElementById('voice-delete-cancel-btn');
  const voiceDeleteConfirmBtn = document.getElementById('voice-delete-confirm-btn');
  const voiceDeleteTaskPreview = document.getElementById('voice-delete-task-preview');
  const voiceDeleteNewTaskPreview = document.getElementById('voice-delete-new-task-preview');

  const voiceAddPreviewDialog = document.getElementById('voice-add-preview-dialog');
  const voiceAddOriginalPreview = document.getElementById('voice-add-original-preview');
  const voiceAddDictatedPreview = document.getElementById('voice-add-dictated-preview');
  const voiceAddCombinedInput = document.getElementById('voice-add-combined-input');
  const voiceAddCancelBtn = document.getElementById('voice-add-cancel-btn');
  const voiceAddConfirmBtn = document.getElementById('voice-add-confirm-btn');

  // Native Dialog: Voice New Slot Confirmation Modal
  const voiceNewSlotConfirmDialog = document.getElementById('voice-new-slot-confirm-dialog');
  const voiceNewSlotCloseBtn = document.getElementById('voice-new-slot-close-btn');
  const voiceNewSpokenCommand = document.getElementById('voice-new-spoken-command');
  const voiceNewTaskInput = document.getElementById('voice-new-task-input');
  const voiceNewFinishInput = document.getElementById('voice-new-finish-input');
  const voiceNewErrorBanner = document.getElementById('voice-new-error-banner');
  const voiceNewSlotCancelBtn = document.getElementById('voice-new-slot-cancel-btn');
  const voiceNewSlotConfirmBtn = document.getElementById('voice-new-slot-confirm-btn');

  // Cancel Old Task Button in Replace Confirm Modal
  const voiceReplaceOptCancelTaskBtn = document.getElementById('voice-replace-opt-cancel-task-btn');
  const voiceReplaceNewFinishLabel = document.getElementById('voice-replace-new-finish-label');
  const voiceReplaceNewFinishPreview = document.getElementById('voice-replace-new-finish-preview');

  const voiceReplaceSelectDialog = document.getElementById('voice-replace-select-dialog');
  const voiceReplaceSelectCloseBtn = document.getElementById('voice-replace-select-close-btn');
  const voiceReplaceSelectCancelBtn = document.getElementById('voice-replace-select-cancel-btn');
  const voiceReplaceSelectDictated = document.getElementById('voice-replace-select-dictated');
  const voiceSlotPickerContainer = document.getElementById('voice-slot-picker-container');

  const voiceEditPreviewDialog = document.getElementById('voice-edit-preview-dialog');
  const voiceEditOriginalPreview = document.getElementById('voice-edit-original-preview');
  const voiceEditDictatedInput = document.getElementById('voice-edit-dictated-input');
  const voiceEditFinalPreview = document.getElementById('voice-edit-final-preview');
  const voiceEditCancelBtn = document.getElementById('voice-edit-cancel-btn');
  const voiceEditConfirmBtn = document.getElementById('voice-edit-confirm-btn');

  const btnDateTimeVoiceMic = document.getElementById('btn-date-time-voice-mic');
  const voiceTimeReviewDialog = document.getElementById('voice-time-review-dialog');
  const voiceTimeReviewCloseBtn = document.getElementById('voice-time-review-close-btn');
  const voiceTimeSpokenText = document.getElementById('voice-time-spoken-text');
  const voiceTimeStartInput = document.getElementById('voice-time-start-input');
  const voiceTimeEndInput = document.getElementById('voice-time-end-input');
  const voiceTimeErrorBanner = document.getElementById('voice-time-error-banner');
  const voiceTimeCancelBtn = document.getElementById('voice-time-cancel-btn');
  const voiceTimeRetryBtn = document.getElementById('voice-time-retry-btn');
  const voiceTimeConfirmBtn = document.getElementById('voice-time-confirm-btn');
  const voiceTimeDateDisplay = document.getElementById('voice-time-date-display');

  const voiceSlotsPromptDialog = document.getElementById('voice-slots-prompt-dialog');
  const voiceSlotsPromptCloseBtn = document.getElementById('voice-slots-prompt-close-btn');
  const voiceSlotsPromptSummary = document.getElementById('voice-slots-prompt-summary');
  const voiceSlotsPromptQuestion = document.getElementById('voice-slots-prompt-question');
  const voiceSlotsPromptListening = document.getElementById('voice-slots-prompt-listening');
  const voiceSlotsPromptYesBtn = document.getElementById('voice-slots-prompt-yes-btn');
  const voiceSlotsPromptNoBtn = document.getElementById('voice-slots-prompt-no-btn');

  const voiceMultiSlotDialog = document.getElementById('voice-multi-slot-dialog');
  const voiceMultiSlotCloseBtn = document.getElementById('voice-multi-slot-close-btn');
  const voiceMultiLangEnPill = document.getElementById('voice-multi-lang-en-pill');
  const voiceMultiLangTaPill = document.getElementById('voice-multi-lang-ta-pill');
  const voiceMultiSlotDayInfo = document.getElementById('voice-multi-slot-day-info');
  const voiceMultiSlotPrompt = document.getElementById('voice-multi-slot-prompt');
  const voiceMultiSlotDot = document.getElementById('voice-multi-slot-dot');
  const voiceMultiSlotStatusText = document.getElementById('voice-multi-slot-status-text');
  const voiceMultiSlotTranscript = document.getElementById('voice-multi-slot-transcript');
  const voiceMultiSlotClarification = document.getElementById('voice-multi-slot-clarification');
  const voiceMultiSlotCount = document.getElementById('voice-multi-slot-count');
  const voiceMultiSlotAddRowBtn = document.getElementById('voice-multi-slot-add-row-btn');
  const voiceMultiSlotPreviewList = document.getElementById('voice-multi-slot-preview-list');
  const voiceMultiSlotEndConfirmBox = document.getElementById('voice-multi-slot-end-confirm-box');
  const voiceMultiSlotFinalConfirmPanel = document.getElementById('voice-multi-slot-final-confirm-panel');
  const voiceMultiSlotFinalConfirmText = document.getElementById('voice-multi-slot-final-confirm-text');
  const voiceMultiSlotFinalBackBtn = document.getElementById('voice-multi-slot-final-back-btn');
  const voiceMultiSlotFinalOkBtn = document.getElementById('voice-multi-slot-final-ok-btn');
  const voiceMultiSlotCancelBtn = document.getElementById('voice-multi-slot-cancel-btn');
  const voiceMultiSlotMicBtn = document.getElementById('voice-multi-slot-mic-btn');
  const voiceMultiSlotSaveBtn = document.getElementById('voice-multi-slot-save-btn');

  // Plan a Meeting (Feature 2) Elements
  const meetingStatusBanner = document.getElementById('meeting-status-banner');
  const meetingStatusBannerTitle = document.getElementById('meeting-status-banner-title');
  const meetingStatusBannerDetails = document.getElementById('meeting-status-banner-details');
  const meetingStatusDismissBtn = document.getElementById('meeting-status-dismiss-btn');

  const meetingAssistantDialog = document.getElementById('meeting-assistant-dialog');
  const meetingAssistantCloseBtn = document.getElementById('meeting-assistant-close-btn');
  const meetingLangEnPill = document.getElementById('meeting-lang-en-pill');
  const meetingLangTaPill = document.getElementById('meeting-lang-ta-pill');
  const meetingSpeechToggleBtn = document.getElementById('meeting-speech-toggle-btn');
  const meetingStepBadge = document.getElementById('meeting-step-badge');

  const meetingStep1 = document.getElementById('meeting-step-1');
  const meetingDateInput = document.getElementById('meeting-date-input');
  const meetingRequestInput = document.getElementById('meeting-request-input');
  const meetingRequestMicBtn = document.getElementById('meeting-request-mic-btn');
  const meetingDurationBox = document.getElementById('meeting-duration-box');
  const meetingDurationPromptTitle = document.getElementById('meeting-duration-prompt-title');
  const meetingDurationPromptSub = document.getElementById('meeting-duration-prompt-sub');
  const meetingDurationInput = document.getElementById('meeting-duration-input');
  const meetingDurationMicBtn = document.getElementById('meeting-duration-mic-btn');
  const meetingDurationChips = document.querySelectorAll('.meeting-duration-chip');
  const meetingStep1Error = document.getElementById('meeting-step1-error');
  const meetingStep1CancelBtn = document.getElementById('meeting-step1-cancel-btn');
  const meetingStep1NextBtn = document.getElementById('meeting-step1-next-btn');

  const meetingStep2 = document.getElementById('meeting-step-2');
  const meetingStep2SummaryText = document.getElementById('meeting-step2-summary-text');
  const meetingTitleInput = document.getElementById('meeting-title-input');
  const meetingClientInput = document.getElementById('meeting-client-input');
  const meetingDetailsInput = document.getElementById('meeting-details-input');
  const meetingDetailsMicBtn = document.getElementById('meeting-details-mic-btn');
  const meetingReminderMsgInput = document.getElementById('meeting-reminder-msg-input');
  const meetingReminderMsgMicBtn = document.getElementById('meeting-reminder-msg-mic-btn');
  const meetingStartTimeInput = document.getElementById('meeting-start-time-input');
  const meetingEndTimeInput = document.getElementById('meeting-end-time-input');
  const meetingStartMicBtn = document.getElementById('meeting-start-mic-btn');
  const meetingStartNowBtn = document.getElementById('meeting-start-now-btn');
  const meetingCalculatedBox = document.getElementById('meeting-calculated-box');
  const meetingStep2ConflictNotice = document.getElementById('meeting-step2-conflict-notice');
  const meetingStep2Error = document.getElementById('meeting-step2-error');
  const meetingStep2BackBtn = document.getElementById('meeting-step2-back-btn');
  const meetingStep2CancelBtn = document.getElementById('meeting-step2-cancel-btn');
  const meetingStep2NextBtn = document.getElementById('meeting-step2-next-btn');

  // Plan a Meeting Conflict Resolution Elements (Override / Cancel + Overflow Confirmation)
  const meetingStepConflict = document.getElementById('meeting-step-conflict');
  const meetingConflictChoosePanel = document.getElementById('meeting-conflict-choose-panel');
  const meetingConflictHeaderTitle = document.getElementById('meeting-conflict-header-title');
  const meetingConflictHeaderSub = document.getElementById('meeting-conflict-header-sub');
  const meetingConflictList = document.getElementById('meeting-conflict-list');
  const meetingConflictMeetingInfo = document.getElementById('meeting-conflict-meeting-info');
  const meetingConflictError = document.getElementById('meeting-conflict-error');
  const meetingConflictOverrideBtn = document.getElementById('meeting-conflict-override-btn');
  const meetingConflictCancelMeetingBtn = document.getElementById('meeting-conflict-cancel-meeting-btn');

  const meetingConflictOverflowPanel = document.getElementById('meeting-conflict-overflow-panel');
  const meetingOverflowWarningText = document.getElementById('meeting-overflow-warning-text');
  const meetingOverflowPreviewList = document.getElementById('meeting-overflow-preview-list');
  const meetingOverflowError = document.getElementById('meeting-overflow-error');
  const meetingOverflowExtendBtn = document.getElementById('meeting-overflow-extend-btn');
  const meetingOverflowFitBtn = document.getElementById('meeting-overflow-fit-btn');
  const meetingOverflowCancelBtn = document.getElementById('meeting-overflow-cancel-btn');

  const meetingStep3 = document.getElementById('meeting-step-3');
  const meetingConfirmPromptDesc = document.getElementById('meeting-confirm-prompt-desc');
  const meetingConfirmDate = document.getElementById('meeting-confirm-date');
  const meetingConfirmTitle = document.getElementById('meeting-confirm-title');
  const meetingConfirmRange = document.getElementById('meeting-confirm-range');
  const meetingConfirmStart = document.getElementById('meeting-confirm-start');
  const meetingConfirmEnd = document.getElementById('meeting-confirm-end');
  const meetingConfirmDuration = document.getElementById('meeting-confirm-duration');
  const meetingConfirmExtraBlock = document.getElementById('meeting-confirm-extra-block');
  const meetingConfirmClientLabel = document.getElementById('meeting-confirm-client-label');
  const meetingConfirmClient = document.getElementById('meeting-confirm-client');
  const meetingConfirmDetailsLabel = document.getElementById('meeting-confirm-details-label');
  const meetingConfirmDetails = document.getElementById('meeting-confirm-details');
  const meetingConfirmReminderInfo = document.getElementById('meeting-confirm-reminder-info');
  const meetingConfirmResolutionBlock = document.getElementById('meeting-confirm-resolution-block');
  const meetingConfirmConflictSummary = document.getElementById('meeting-confirm-conflict-summary');
  const meetingConfirmDestLabel = document.getElementById('meeting-confirm-dest-label');
  const meetingConfirmDestSlot = document.getElementById('meeting-confirm-dest-slot');
  const meetingStep3Error = document.getElementById('meeting-step3-error');
  const meetingConfirmBackBtn = document.getElementById('meeting-confirm-back-btn');
  const meetingConfirmCancelBtn = document.getElementById('meeting-confirm-cancel-btn');
  const meetingConfirmSaveBtn = document.getElementById('meeting-confirm-save-btn');

  // Voice State Management
  let activeVoiceTarget = null; // 'slot', 'summaryEdit', or 'dateTime'
  let activeSpeechRecognition = null;
  let voiceRecognitionActive = false;
  let voiceRecognizedText = '';
  let voiceInterimText = '';
  let selectedVoiceLang = 'en-US'; // 'en-US' or 'ta-IN'

  const SpeechRecognitionClass = window.SpeechRecognition || window.webkitSpeechRecognition || null;

  function isVoiceRecognitionSupported() {
    return Boolean(SpeechRecognitionClass);
  }

  function openVoiceLangDialog(target) {
    activeVoiceTarget = target;
    if (!isVoiceRecognitionSupported()) {
      alert('Voice Recognition is not supported in this browser. Please use Google Chrome, Edge, or a browser with Web Speech API support to dictate tasks.');
      return;
    }
    if (voiceLangDialog) {
      if (typeof voiceLangDialog.showModal === 'function') {
        voiceLangDialog.showModal();
      } else {
        voiceLangDialog.setAttribute('open', '');
      }
    }
  }

  function closeVoiceLangDialog() {
    if (voiceLangDialog) {
      if (typeof voiceLangDialog.close === 'function') {
        voiceLangDialog.close();
      } else {
        voiceLangDialog.removeAttribute('open');
      }
    }
  }

  function openVoiceRecordingDialog() {
    if (voiceRecordingDialog) {
      if (typeof voiceRecordingDialog.showModal === 'function') {
        voiceRecordingDialog.showModal();
      } else {
        voiceRecordingDialog.setAttribute('open', '');
      }
    }
  }

  function closeVoiceRecordingDialog() {
    stopVoiceRecognition();
    if (voiceRecordingDialog) {
      if (typeof voiceRecordingDialog.close === 'function') {
        voiceRecordingDialog.close();
      } else {
        voiceRecordingDialog.removeAttribute('open');
      }
    }
  }

  function startVoiceRecognition(langCode) {
    selectedVoiceLang = langCode;
    closeVoiceLangDialog();

    voiceRecognizedText = '';
    voiceInterimText = '';
    if (voiceLiveTranscript) {
      voiceLiveTranscript.innerText = '';
    }
    if (voiceErrorBanner) {
      voiceErrorBanner.style.display = 'none';
      voiceErrorBanner.textContent = '';
    }
    if (voiceProceedBtn) {
      voiceProceedBtn.disabled = true;
    }
    if (voiceStopBtn) {
      voiceStopBtn.style.display = 'inline-block';
    }
    if (voiceDialogStatusIcon) {
      voiceDialogStatusIcon.textContent = '🎙️';
    }
    if (voiceDialogTitle) {
      voiceDialogTitle.textContent = 'Listening…';
    }
    if (voiceLiveDot) {
      voiceLiveDot.style.display = 'inline-block';
    }
    if (voiceLiveText) {
      voiceLiveText.textContent = 'Speak now into your microphone…';
    }
    if (voiceDialogLangIndicator) {
      voiceDialogLangIndicator.textContent = langCode.startsWith('ta') ? 'Language: தமிழ் (Tamil)' : 'Language: English';
    }

    // Set mic button active visual
    if (activeVoiceTarget === 'slot' && slotVoiceMicBtn) {
      slotVoiceMicBtn.classList.add('listening');
    } else if (activeVoiceTarget === 'summaryEdit' && summaryEditVoiceMicBtn) {
      summaryEditVoiceMicBtn.classList.add('listening');
    } else if (activeVoiceTarget === 'dateTime' && btnDateTimeVoiceMic) {
      btnDateTimeVoiceMic.classList.add('listening');
    } else if (activeVoiceTarget === 'meetingRequest' && meetingRequestMicBtn) {
      meetingRequestMicBtn.classList.add('listening');
      if (typeof setMeetingAssistantLanguage === 'function') {
        setMeetingAssistantLanguage(langCode.startsWith('ta') ? 'ta' : 'en');
      }
    } else if (activeVoiceTarget === 'meetingDuration' && meetingDurationMicBtn) {
      meetingDurationMicBtn.classList.add('listening');
      if (typeof setMeetingAssistantLanguage === 'function') {
        setMeetingAssistantLanguage(langCode.startsWith('ta') ? 'ta' : 'en');
      }
    } else if (activeVoiceTarget === 'meetingStartTime' && meetingStartMicBtn) {
      meetingStartMicBtn.classList.add('listening');
      if (typeof setMeetingAssistantLanguage === 'function') {
        setMeetingAssistantLanguage(langCode.startsWith('ta') ? 'ta' : 'en');
      }
    } else if (activeVoiceTarget === 'meetingDetails' && meetingDetailsMicBtn) {
      meetingDetailsMicBtn.classList.add('listening');
    } else if (activeVoiceTarget === 'meetingReminderMsg' && meetingReminderMsgMicBtn) {
      meetingReminderMsgMicBtn.classList.add('listening');
    } else if (activeVoiceTarget === 'prTime' && typeof prTimeMicBtn !== 'undefined' && prTimeMicBtn) {
      prTimeMicBtn.classList.add('listening');
    } else if (activeVoiceTarget === 'prMessage' && typeof prMessageMicBtn !== 'undefined' && prMessageMicBtn) {
      prMessageMicBtn.classList.add('listening');
    }

    openVoiceRecordingDialog();

    try {
      if (activeSpeechRecognition) {
        try { activeSpeechRecognition.abort(); } catch (e) {}
      }
      activeSpeechRecognition = new SpeechRecognitionClass();
      activeSpeechRecognition.lang = langCode;
      activeSpeechRecognition.continuous = true;
      activeSpeechRecognition.interimResults = true;
      activeSpeechRecognition.maxAlternatives = 1;

      activeSpeechRecognition.onstart = () => {
        voiceRecognitionActive = true;
      };

      activeSpeechRecognition.onresult = (event) => {
        let interim = '';
        let finalStr = '';
        for (let i = 0; i < event.results.length; i++) {
          const res = event.results[i];
          if (res.isFinal) {
            finalStr += res[0].transcript + ' ';
          } else {
            interim += res[0].transcript;
          }
        }
        voiceRecognizedText = finalStr.trim();
        voiceInterimText = interim.trim();

        const displayText = (finalStr + (interim ? ' (' + interim + ')' : '')).trim();
        if (voiceLiveTranscript) {
          voiceLiveTranscript.innerText = displayText || '';
        }
        if (voiceProceedBtn && (voiceRecognizedText || voiceInterimText || (voiceLiveTranscript && voiceLiveTranscript.innerText.trim()))) {
          voiceProceedBtn.disabled = false;
        }
      };

      activeSpeechRecognition.onerror = (event) => {
        console.warn('Speech recognition error:', event.error);
        if (event.error === 'not-allowed') {
          showVoiceError('Microphone permission was denied. Please allow microphone access in your browser settings to use voice dictation.');
        } else if (event.error === 'no-speech') {
          // No speech detected, keep waiting
        } else {
          showVoiceError(`Voice recognition error: ${event.error}. You can type manually or try again.`);
        }
      };

      activeSpeechRecognition.onend = () => {
        voiceRecognitionActive = false;
        if (voiceLiveDot) voiceLiveDot.style.display = 'none';
        if (voiceDialogStatusIcon) voiceDialogStatusIcon.textContent = '⏹️';
        if (voiceDialogTitle) voiceDialogTitle.textContent = 'Dictation Finished';
        if (voiceLiveText) voiceLiveText.textContent = 'Review your recognized text above.';
        if (voiceStopBtn) voiceStopBtn.style.display = 'none';
        if (voiceLiveTranscript && voiceLiveTranscript.innerText.trim() && voiceProceedBtn) {
          voiceProceedBtn.disabled = false;
        }
      };

      activeSpeechRecognition.start();
    } catch (err) {
      console.error('Failed to start speech recognition:', err);
      showVoiceError('Could not start microphone. Please check your browser permissions.');
    }
  }

  function showVoiceError(msg) {
    if (voiceErrorBanner) {
      voiceErrorBanner.textContent = msg;
      voiceErrorBanner.style.display = 'block';
    }
    if (voiceStopBtn) voiceStopBtn.style.display = 'none';
  }

  function stopVoiceRecognition() {
    if (activeSpeechRecognition) {
      try {
        activeSpeechRecognition.stop();
      } catch (e) {
        try { activeSpeechRecognition.abort(); } catch (err) {}
      }
      activeSpeechRecognition = null;
    }
    voiceRecognitionActive = false;
    if (slotVoiceMicBtn) slotVoiceMicBtn.classList.remove('listening');
    if (summaryEditVoiceMicBtn) summaryEditVoiceMicBtn.classList.remove('listening');
    if (btnDateTimeVoiceMic) btnDateTimeVoiceMic.classList.remove('listening');
    if (meetingRequestMicBtn) meetingRequestMicBtn.classList.remove('listening');
    if (meetingDurationMicBtn) meetingDurationMicBtn.classList.remove('listening');
    if (meetingStartMicBtn) meetingStartMicBtn.classList.remove('listening');
    if (meetingDetailsMicBtn) meetingDetailsMicBtn.classList.remove('listening');
    if (meetingReminderMsgMicBtn) meetingReminderMsgMicBtn.classList.remove('listening');
    if (typeof prTimeMicBtn !== 'undefined' && prTimeMicBtn) prTimeMicBtn.classList.remove('listening');
    if (typeof prMessageMicBtn !== 'undefined' && prMessageMicBtn) prMessageMicBtn.classList.remove('listening');
  }

  // Handle Review & Apply after speech is dictated
  function handleVoiceProceed() {
    // Get text from editable preview container
    const finalText = voiceLiveTranscript ? voiceLiveTranscript.innerText.trim() : (voiceRecognizedText || voiceInterimText).trim();
    if (!finalText) {
      showVoiceError('Please dictate or type some text first.');
      return;
    }

    closeVoiceRecordingDialog();

    // Special flow for Voice Starting and Ending Time (Date Mic)
    if (activeVoiceTarget === 'dateTime') {
      handleVoiceTimeProceed(finalText);
      return;
    }

    // Special flows for Plan a Meeting (Feature 2)
    if (activeVoiceTarget === 'meetingRequest') {
      handleMeetingRequestVoiceInput(finalText);
      return;
    }
    if (activeVoiceTarget === 'meetingDuration') {
      handleMeetingDurationVoiceInput(finalText);
      return;
    }
    if (activeVoiceTarget === 'meetingStartTime') {
      handleMeetingStartVoiceInput(finalText);
      return;
    }
    if (activeVoiceTarget === 'meetingDetails') {
      if (meetingDetailsInput) {
        meetingDetailsInput.value = finalText.trim();
        meetingDetailsInput.focus();
      }
      return;
    }
    if (activeVoiceTarget === 'meetingReminderMsg') {
      if (meetingReminderMsgInput) {
        meetingReminderMsgInput.value = finalText.trim();
        meetingReminderMsgInput.focus();
      }
      return;
    }
    if (activeVoiceTarget === 'prTime') {
      if (typeof handlePersonalReminderTimeVoiceInput === 'function') {
        handlePersonalReminderTimeVoiceInput(finalText);
      }
      return;
    }
    if (activeVoiceTarget === 'prMessage') {
      if (typeof prMessageInput !== 'undefined' && prMessageInput) {
        prMessageInput.value = finalText.trim();
        prMessageInput.focus();
      }
      return;
    }

    // Parse task description and optional Finished By time from the voice input
    const parsedVoice = parseVoiceTaskAndFinishTime(finalText);
    const taskOnly = parsedVoice.taskText || finalText;
    const finishMins = parsedVoice.finishMinutes;
    const finishStr = parsedVoice.finishText;
    const explicitIntent = parsedVoice.intent;

    pendingVoiceFinishMinutes = finishMins;
    pendingVoiceFinishText = finishStr;

    // Check if target field currently has text
    let currentFieldText = '';
    if (activeVoiceTarget === 'slot') {
      currentFieldText = (slotTaskInput ? slotTaskInput.value : '').trim();
    } else if (activeVoiceTarget === 'summaryEdit') {
      currentFieldText = (summaryEditTaskInput ? summaryEditTaskInput.value : '').trim();
    }

    if (!currentFieldText) {
      // Empty task: Show confirmation for the new task and recognized Finished By time
      openVoiceNewSlotConfirmDialog(finalText, taskOnly, finishStr, finishMins);
    } else {
      // Existing task present:
      if (explicitIntent === 'replace') {
        // User explicitly stated "Replace this with..."
        pendingVoiceExisting = currentFieldText;
        pendingVoiceDictated = taskOnly;
        pendingVoiceTargetDateKey = selectedDateKey;
        pendingVoiceTargetSlotIndex = currentSlotIndex;
        selectSlotForReplacement(
          currentSlotIndex,
          selectedDateKey,
          `Slot ${currentSlotIndex + 1}`,
          currentFieldText
        );
      } else if (explicitIntent === 'add') {
        // User explicitly said "Add a new task..."
        pendingVoiceExisting = currentFieldText;
        pendingVoiceDictated = taskOnly;
        pendingVoiceTargetDateKey = selectedDateKey;
        pendingVoiceTargetSlotIndex = currentSlotIndex;
        openVoiceAddPreviewDialog();
      } else {
        // Intelligent determination: Show 3 functional actions (A. Add, B. Replace, C. Edit)
        openVoiceActionDialog(currentFieldText, taskOnly);
      }
    }
  }

  // Native Dialog: Confirm New Voice Task (for empty slot)
  function openVoiceNewSlotConfirmDialog(rawSpoken, taskText, finishText, finishMinutes) {
    if (voiceNewSpokenCommand) {
      voiceNewSpokenCommand.textContent = `"${rawSpoken}"`;
    }
    if (voiceNewTaskInput) {
      voiceNewTaskInput.value = taskText;
    }
    if (voiceNewFinishInput) {
      voiceNewFinishInput.value = finishText || '';
    }
    if (voiceNewErrorBanner) {
      voiceNewErrorBanner.textContent = '';
      voiceNewErrorBanner.style.display = 'none';
    }

    if (voiceNewSlotConfirmDialog) {
      if (typeof voiceNewSlotConfirmDialog.showModal === 'function') {
        voiceNewSlotConfirmDialog.showModal();
      } else {
        voiceNewSlotConfirmDialog.setAttribute('open', '');
      }
      if (voiceNewTaskInput) {
        voiceNewTaskInput.focus();
      }
    }
  }

  function closeVoiceNewSlotConfirmDialog() {
    if (voiceNewSlotConfirmDialog) {
      if (typeof voiceNewSlotConfirmDialog.close === 'function') {
        voiceNewSlotConfirmDialog.close();
      } else {
        voiceNewSlotConfirmDialog.removeAttribute('open');
      }
    }
  }

  function confirmVoiceNewSlot() {
    const finalTask = voiceNewTaskInput ? voiceNewTaskInput.value.trim() : '';
    const finishVal = voiceNewFinishInput ? voiceNewFinishInput.value.trim() : '';

    if (!finalTask) {
      if (voiceNewErrorBanner) {
        voiceNewErrorBanner.textContent = 'Please enter a task description.';
        voiceNewErrorBanner.style.display = 'block';
      }
      return;
    }

    let parsedFinishMin = null;
    if (finishVal) {
      const parsedTime = parseFlexibleTime(finishVal);
      if (parsedTime.error || parsedTime.minutes === null) {
        if (voiceNewErrorBanner) {
          voiceNewErrorBanner.textContent = 'Invalid Finished By time. Use a format like 11:30 AM.';
          voiceNewErrorBanner.style.display = 'block';
        }
        return;
      }
      parsedFinishMin = parsedTime.minutes;
    }

    closeVoiceNewSlotConfirmDialog();

    // 1. Populate task description
    applyDictatedTextDirectly(finalTask);

    // 2. Populate and validate Finished By time if supplied
    if (parsedFinishMin !== null) {
      applySlotFinishMinutes(parsedFinishMin);
    }
  }

  function applySlotFinishMinutes(finishMinutes) {
    if (activeVoiceTarget === 'slot') {
      const dayData = getCurrentDayData();
      if (!dayData || !dayData.slots || !dayData.slots[currentSlotIndex]) return;

      const slot = dayData.slots[currentSlotIndex];
      const slotStart = (typeof slot.start === 'number' && !isNaN(slot.start)) ? slot.start : (dayData.startMinutes || MIN_WORK_TIME);
      const dayEnd = (typeof dayData.endMinutes === 'number' && !isNaN(dayData.endMinutes)) ? dayData.endMinutes : MAX_WORK_TIME;

      // Snap to nearest 5-minute interval if not already on a multiple of 5
      let targetMinutes = Math.round(finishMinutes / 5) * 5;

      // Validate rule: minimum 5 minutes after slot start
      if (targetMinutes < slotStart + 5) {
        targetMinutes = slotStart + 5;
      }

      // Check against day end
      if (targetMinutes > dayEnd) {
        targetMinutes = dayEnd;
      }

      // Final validity check: must be strictly greater than slot start
      if (targetMinutes > slotStart) {
        slot.end = targetMinutes;
        if (slotEndSelect) {
          // Check if option exists in dropdown, else create option
          let optExists = Array.from(slotEndSelect.options).some(o => o.value === String(targetMinutes));
          if (!optExists) {
            const extraOpt = document.createElement('option');
            extraOpt.value = String(targetMinutes);
            extraOpt.textContent = formatMinutesTo12Hour(targetMinutes);
            slotEndSelect.appendChild(extraOpt);
          }
          slotEndSelect.value = String(targetMinutes);
        }
        updateSlotValidationUI();
        saveStorage(selectedDateKey);
      }
    } else if (activeVoiceTarget === 'summaryEdit') {
      if (summaryEditEndInput) {
        summaryEditEndInput.value = formatMinutesTo12Hour(finishMinutes);
      }
    }
  }

  function applyDictatedTextDirectly(text) {
    if (activeVoiceTarget === 'slot') {
      if (slotTaskInput) {
        slotTaskInput.value = text;
        adjustSlotTaskInputHeight();
        // Trigger input event to update model and auto-save
        slotTaskInput.dispatchEvent(new Event('input', { bubbles: true }));
        slotTaskInput.focus();
      }
    } else if (activeVoiceTarget === 'summaryEdit') {
      if (summaryEditTaskInput) {
        summaryEditTaskInput.value = text;
        summaryEditTaskInput.focus();
      }
    }
  }

  // --- 3 Functional Voice-Based Task Editing Actions ---
  let pendingVoiceExisting = '';
  let pendingVoiceDictated = '';
  let pendingVoiceFinishMinutes = null;
  let pendingVoiceFinishText = null;
  let pendingVoiceTargetDateKey = null;
  let pendingVoiceTargetSlotIndex = null;
  let pendingVoiceSelectedReplaceSlotIndex = null;
  let pendingVoiceSelectedReplaceDateKey = null;

  function openVoiceActionDialog(existingText, dictatedText) {
    pendingVoiceExisting = existingText;
    pendingVoiceDictated = dictatedText;

    if (activeVoiceTarget === 'summaryEdit') {
      pendingVoiceTargetDateKey = currentEditingDateKey || selectedDateKey;
      pendingVoiceTargetSlotIndex = currentEditingSlotIndex;
    } else {
      pendingVoiceTargetDateKey = selectedDateKey;
      pendingVoiceTargetSlotIndex = currentSlotIndex;
    }

    if (voiceExistingTaskDisplay) voiceExistingTaskDisplay.textContent = existingText;
    if (voiceDictatedTaskDisplay) voiceDictatedTaskDisplay.textContent = dictatedText;

    if (voiceActionDialog) {
      if (typeof voiceActionDialog.showModal === 'function') {
        voiceActionDialog.showModal();
      } else {
        voiceActionDialog.setAttribute('open', '');
      }
    }
  }

  function closeVoiceActionDialog() {
    if (voiceActionDialog) {
      if (typeof voiceActionDialog.close === 'function') {
        voiceActionDialog.close();
      } else {
        voiceActionDialog.removeAttribute('open');
      }
    }
  }

  // --- ACTION A: ADD (Append New Text) ---
  function openVoiceAddPreviewDialog() {
    closeVoiceActionDialog();

    // Preserve original text and cleanly append newly dictated text
    let original = pendingVoiceExisting.trim();
    let dictated = pendingVoiceDictated.trim();
    let combined = '';

    if (!original.endsWith('.') && !original.endsWith('!') && !original.endsWith('?') && !original.endsWith(',')) {
      combined = `${original}. ${dictated}`;
    } else {
      combined = `${original} ${dictated}`;
    }

    if (voiceAddOriginalPreview) voiceAddOriginalPreview.textContent = original;
    if (voiceAddDictatedPreview) voiceAddDictatedPreview.textContent = dictated;
    if (voiceAddCombinedInput) {
      voiceAddCombinedInput.value = combined;
    }

    if (voiceAddPreviewDialog) {
      if (typeof voiceAddPreviewDialog.showModal === 'function') {
        voiceAddPreviewDialog.showModal();
      } else {
        voiceAddPreviewDialog.setAttribute('open', '');
      }
      if (voiceAddCombinedInput) {
        voiceAddCombinedInput.focus();
      }
    }
  }

  function closeVoiceAddPreviewDialog() {
    if (voiceAddPreviewDialog) {
      if (typeof voiceAddPreviewDialog.close === 'function') {
        voiceAddPreviewDialog.close();
      } else {
        voiceAddPreviewDialog.removeAttribute('open');
      }
    }
  }

  function confirmVoiceActionAdd() {
    const textToSave = (voiceAddCombinedInput ? voiceAddCombinedInput.value : '').trim();
    closeVoiceAddPreviewDialog();
    if (textToSave) {
      applyDictatedTextDirectly(textToSave);
      if (pendingVoiceFinishMinutes !== null) {
        applySlotFinishMinutes(pendingVoiceFinishMinutes);
      }
    }
  }

  // --- ACTION B: REPLACE (Ask Which Time Slot to Replace + Ask What to Do with Old Task) ---
  let pendingVoiceOldTaskText = '';
  let pendingVoiceMoveDestinationSlotIndex = null;

  function openVoiceReplaceSelectDialog() {
    closeVoiceActionDialog();

    if (voiceReplaceSelectDictated) {
      voiceReplaceSelectDictated.textContent = pendingVoiceDictated;
    }

    if (!voiceSlotPickerContainer) return;
    voiceSlotPickerContainer.innerHTML = '';

    const dKey = pendingVoiceTargetDateKey || selectedDateKey;
    const dayData = state.days[dKey] || (dKey === selectedDateKey ? getCurrentDayData() : null);

    if (!dayData || !Array.isArray(dayData.slots) || dayData.slots.length === 0) {
      voiceSlotPickerContainer.innerHTML = '<p class="task-search-empty-hint">No existing time slots found for this day.</p>';
    } else {
      dayData.slots.forEach((s, idx) => {
        const sStart = getEffectiveSlotStart(dayData, idx);
        const sEnd = typeof s.end === 'number' ? s.end : null;
        const timeLabel = (sStart !== null && sEnd !== null)
          ? `${formatMinutesTo12Hour(sStart)} – ${formatMinutesTo12Hour(sEnd)}`
          : `Slot ${idx + 1}`;
        const taskText = (s.taskText || s.text || '').trim() || '(No task written)';

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'voice-slot-picker-btn';

        const timeSpan = document.createElement('span');
        timeSpan.className = 'voice-slot-picker-time';
        timeSpan.textContent = `Slot ${idx + 1}: ${timeLabel}`;

        const taskSpan = document.createElement('span');
        taskSpan.className = 'voice-slot-picker-task';
        taskSpan.textContent = taskText;

        btn.appendChild(timeSpan);
        btn.appendChild(taskSpan);

        btn.addEventListener('click', () => {
          selectSlotForReplacement(idx, dKey, timeLabel, taskText);
        });

        voiceSlotPickerContainer.appendChild(btn);
      });
    }

    if (voiceReplaceSelectDialog) {
      if (typeof voiceReplaceSelectDialog.showModal === 'function') {
        voiceReplaceSelectDialog.showModal();
      } else {
        voiceReplaceSelectDialog.setAttribute('open', '');
      }
    }
  }

  function closeVoiceReplaceSelectDialog() {
    if (voiceReplaceSelectDialog) {
      if (typeof voiceReplaceSelectDialog.close === 'function') {
        voiceReplaceSelectDialog.close();
      } else {
        voiceReplaceSelectDialog.removeAttribute('open');
      }
    }
  }

  function selectSlotForReplacement(slotIdx, dateKey, timeLabel, existingTask) {
    pendingVoiceSelectedReplaceSlotIndex = slotIdx;
    pendingVoiceSelectedReplaceDateKey = dateKey;
    pendingVoiceOldTaskText = (existingTask === '(No task written)' ? '' : existingTask).trim();

    closeVoiceReplaceSelectDialog();

    // If selected slot has no existing task, directly save the new task to it without old-task prompt
    if (!pendingVoiceOldTaskText) {
      executeReplaceSlotFinal(null);
      return;
    }

    if (voiceReplaceSlotTitle) {
      voiceReplaceSlotTitle.textContent = `${timeLabel} (Slot ${slotIdx + 1})`;
    }
    if (voiceReplaceExistingPreview) {
      voiceReplaceExistingPreview.textContent = pendingVoiceOldTaskText;
    }
    if (voiceReplaceNewPreview) {
      voiceReplaceNewPreview.textContent = pendingVoiceDictated;
    }

    if (pendingVoiceFinishText) {
      if (voiceReplaceNewFinishLabel) voiceReplaceNewFinishLabel.style.display = 'block';
      if (voiceReplaceNewFinishPreview) {
        voiceReplaceNewFinishPreview.textContent = pendingVoiceFinishText;
        voiceReplaceNewFinishPreview.style.display = 'block';
      }
    } else {
      if (voiceReplaceNewFinishLabel) voiceReplaceNewFinishLabel.style.display = 'none';
      if (voiceReplaceNewFinishPreview) voiceReplaceNewFinishPreview.style.display = 'none';
    }

    // Open "What would you like to do with the existing task?" dialog
    if (voiceReplaceConfirmDialog) {
      if (typeof voiceReplaceConfirmDialog.showModal === 'function') {
        voiceReplaceConfirmDialog.showModal();
      } else {
        voiceReplaceConfirmDialog.setAttribute('open', '');
      }
    }
  }

  function closeVoiceReplaceConfirmDialog() {
    if (voiceReplaceConfirmDialog) {
      if (typeof voiceReplaceConfirmDialog.close === 'function') {
        voiceReplaceConfirmDialog.close();
      } else {
        voiceReplaceConfirmDialog.removeAttribute('open');
      }
    }
  }

  // --- SUB-FLOW 1: MOVE OLD TASK TO ANOTHER TIME SLOT ---
  function openVoiceMoveSelectDialog() {
    closeVoiceReplaceConfirmDialog();

    if (voiceMoveTaskPreview) {
      voiceMoveTaskPreview.textContent = pendingVoiceOldTaskText;
    }

    if (!voiceMoveSlotList) return;
    voiceMoveSlotList.innerHTML = '';

    const dKey = pendingVoiceSelectedReplaceDateKey || selectedDateKey;
    const dayData = state.days[dKey] || (dKey === selectedDateKey ? getCurrentDayData() : null);

    if (!dayData || !Array.isArray(dayData.slots)) {
      voiceMoveSlotList.innerHTML = '<p class="task-search-empty-hint">No other slots available.</p>';
    } else {
      // Collect slots excluding the currently replaced slot
      const freeSlots = [];
      const occupiedSlots = [];

      dayData.slots.forEach((s, idx) => {
        if (idx === pendingVoiceSelectedReplaceSlotIndex) return; // Exclude original slot
        const sStart = getEffectiveSlotStart(dayData, idx);
        const sEnd = typeof s.end === 'number' ? s.end : null;
        const timeLabel = (sStart !== null && sEnd !== null)
          ? `${formatMinutesTo12Hour(sStart)} – ${formatMinutesTo12Hour(sEnd)}`
          : `Slot ${idx + 1}`;
        const rawTask = (s.taskText || s.text || '').trim();

        const slotInfo = {
          slotIndex: idx,
          timeLabel,
          existingTask: rawTask,
          isFree: !rawTask,
        };

        if (!rawTask) {
          freeSlots.push(slotInfo);
        } else {
          occupiedSlots.push(slotInfo);
        }
      });

      // Render Free Slots First
      if (freeSlots.length > 0) {
        const freeHeader = document.createElement('div');
        freeHeader.className = 'voice-comparison-label';
        freeHeader.style.marginTop = '4px';
        freeHeader.textContent = 'Free Time Slots:';
        voiceMoveSlotList.appendChild(freeHeader);

        freeSlots.forEach((slotInfo) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'voice-slot-picker-btn';

          const timeSpan = document.createElement('span');
          timeSpan.className = 'voice-slot-picker-time';
          timeSpan.textContent = `Slot ${slotInfo.slotIndex + 1}: ${slotInfo.timeLabel} (FREE)`;

          const descSpan = document.createElement('span');
          descSpan.className = 'voice-slot-picker-task';
          descSpan.style.color = '#16a34a';
          descSpan.textContent = 'Click to place old task in this empty slot';

          btn.appendChild(timeSpan);
          btn.appendChild(descSpan);

          btn.addEventListener('click', () => {
            selectFreeSlotForMove(slotInfo.slotIndex);
          });

          voiceMoveSlotList.appendChild(btn);
        });
      }

      // Render Occupied Slots
      if (occupiedSlots.length > 0) {
        const occHeader = document.createElement('div');
        occHeader.className = 'voice-comparison-label';
        occHeader.style.marginTop = freeSlots.length > 0 ? '12px' : '4px';
        occHeader.textContent = freeSlots.length === 0 ? 'All Slots Are Occupied (Select to Combine):' : 'Occupied Time Slots (Combine):';
        voiceMoveSlotList.appendChild(occHeader);

        occupiedSlots.forEach((slotInfo) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'voice-slot-picker-btn';

          const timeSpan = document.createElement('span');
          timeSpan.className = 'voice-slot-picker-time';
          timeSpan.textContent = `Slot ${slotInfo.slotIndex + 1}: ${slotInfo.timeLabel}`;

          const taskSpan = document.createElement('span');
          taskSpan.className = 'voice-slot-picker-task';
          taskSpan.textContent = slotInfo.existingTask;

          btn.appendChild(timeSpan);
          btn.appendChild(taskSpan);

          btn.addEventListener('click', () => {
            selectOccupiedSlotForCombine(slotInfo.slotIndex, slotInfo.timeLabel, slotInfo.existingTask);
          });

          voiceMoveSlotList.appendChild(btn);
        });
      }
    }

    if (voiceMoveSelectDialog) {
      if (typeof voiceMoveSelectDialog.showModal === 'function') {
        voiceMoveSelectDialog.showModal();
      } else {
        voiceMoveSelectDialog.setAttribute('open', '');
      }
    }
  }

  function closeVoiceMoveSelectDialog() {
    if (voiceMoveSelectDialog) {
      if (typeof voiceMoveSelectDialog.close === 'function') {
        voiceMoveSelectDialog.close();
      } else {
        voiceMoveSelectDialog.removeAttribute('open');
      }
    }
  }

  function selectFreeSlotForMove(destinationSlotIdx) {
    closeVoiceMoveSelectDialog();
    // Move old task into the empty destination slot and put new task into original slot
    executeReplaceSlotFinal({
      type: 'move_to_free',
      destIdx: destinationSlotIdx,
    });
  }

  function selectOccupiedSlotForCombine(destinationSlotIdx, timeLabel, targetExistingTask) {
    pendingVoiceMoveDestinationSlotIndex = destinationSlotIdx;
    closeVoiceMoveSelectDialog();

    if (voiceCombineSlotTime) voiceCombineSlotTime.textContent = timeLabel;
    if (voiceCombineExistingTask) voiceCombineExistingTask.textContent = targetExistingTask;
    if (voiceCombineMovedTask) voiceCombineMovedTask.textContent = pendingVoiceOldTaskText;

    if (voiceMoveCombineDialog) {
      if (typeof voiceMoveCombineDialog.showModal === 'function') {
        voiceMoveCombineDialog.showModal();
      } else {
        voiceMoveCombineDialog.setAttribute('open', '');
      }
    }
  }

  function closeVoiceMoveCombineDialog() {
    if (voiceMoveCombineDialog) {
      if (typeof voiceMoveCombineDialog.close === 'function') {
        voiceMoveCombineDialog.close();
      } else {
        voiceMoveCombineDialog.removeAttribute('open');
      }
    }
  }

  function confirmVoiceMoveCombine() {
    const destIdx = pendingVoiceMoveDestinationSlotIndex;
    closeVoiceMoveCombineDialog();
    executeReplaceSlotFinal({
      type: 'combine',
      destIdx,
    });
  }

  // Extend Day & Create New Time Slot for Old Task
  function handleVoiceMoveExtendDay() {
    closeVoiceMoveSelectDialog();
    executeReplaceSlotFinal({
      type: 'extend_day',
    });
  }

  // --- SUB-FLOW 2: KEEP OLD TASK (DECIDE TIMING LATER) ---
  function handleVoiceReplaceKeepLater() {
    closeVoiceReplaceConfirmDialog();
    executeReplaceSlotFinal({
      type: 'keep_later',
    });
  }

  // --- SUB-FLOW 3: DELETE OLD TASK WITH CONFIRMATION ---
  function openVoiceDeleteConfirmDialog() {
    closeVoiceReplaceConfirmDialog();

    if (voiceDeleteTaskPreview) voiceDeleteTaskPreview.textContent = pendingVoiceOldTaskText;
    if (voiceDeleteNewTaskPreview) voiceDeleteNewTaskPreview.textContent = pendingVoiceDictated;

    if (voiceDeleteConfirmDialog) {
      if (typeof voiceDeleteConfirmDialog.showModal === 'function') {
        voiceDeleteConfirmDialog.showModal();
      } else {
        voiceDeleteConfirmDialog.setAttribute('open', '');
      }
    }
  }

  function closeVoiceDeleteConfirmDialog() {
    if (voiceDeleteConfirmDialog) {
      if (typeof voiceDeleteConfirmDialog.close === 'function') {
        voiceDeleteConfirmDialog.close();
      } else {
        voiceDeleteConfirmDialog.removeAttribute('open');
      }
    }
  }

  function confirmVoiceDeleteOldTask() {
    closeVoiceDeleteConfirmDialog();
    executeReplaceSlotFinal({
      type: 'delete_old',
    });
  }

  // --- FINAL EXECUTION: REPLACE ORIGINAL SLOT & PERSIST OLD TASK DECISION ---
  function executeReplaceSlotFinal(oldTaskAction) {
    const targetIdx = pendingVoiceSelectedReplaceSlotIndex;
    const targetDate = pendingVoiceSelectedReplaceDateKey || selectedDateKey;
    const newText = pendingVoiceDictated.trim();
    const oldText = pendingVoiceOldTaskText;

    if (targetIdx === null || isNaN(targetIdx)) {
      applyDictatedTextDirectly(newText);
      return;
    }

    const dayData = state.days[targetDate] || (targetDate === selectedDateKey ? getCurrentDayData() : null);
    if (!dayData || !Array.isArray(dayData.slots) || !dayData.slots[targetIdx]) {
      applyDictatedTextDirectly(newText);
      return;
    }

    // 1. Handle Old Task according to user's decision
    if (oldTaskAction && oldText) {
      if (oldTaskAction.type === 'move_to_free' && typeof oldTaskAction.destIdx === 'number') {
        const destSlot = dayData.slots[oldTaskAction.destIdx];
        if (destSlot) {
          destSlot.taskText = oldText;
          destSlot.text = oldText;
        }
      } else if (oldTaskAction.type === 'combine' && typeof oldTaskAction.destIdx === 'number') {
        const destSlot = dayData.slots[oldTaskAction.destIdx];
        if (destSlot) {
          const existing = (destSlot.taskText || destSlot.text || '').trim();
          let combined = '';
          if (!existing.endsWith('.') && !existing.endsWith('!') && !existing.endsWith('?')) {
            combined = `${existing}. ${oldText}`;
          } else {
            combined = `${existing} ${oldText}`;
          }
          destSlot.taskText = combined;
          destSlot.text = combined;
        }
      } else if (oldTaskAction.type === 'extend_day' || oldTaskAction.type === 'keep_later') {
        // Create an extra slot at the end of the day preserving the old task
        const lastSlot = dayData.slots[dayData.slots.length - 1];
        const lastEnd = (lastSlot && typeof lastSlot.end === 'number') ? lastSlot.end : (dayData.endMinutes || 1080);
        const newSlotDuration = 60; // 1 hour for the new slot
        const newSlotEnd = lastEnd + newSlotDuration;

        const createdSlot = {
          id: `slot-${dayData.slots.length + 1}`,
          start: lastEnd,
          end: newSlotEnd,
          taskText: oldText,
          text: oldText,
          status: 'NONE',
          markedAt: null,
        };

        dayData.slots.push(createdSlot);

        // Extend planner ending time if needed
        if (typeof dayData.endMinutes !== 'number' || newSlotEnd > dayData.endMinutes) {
          dayData.endMinutes = newSlotEnd;
        }
      } else if (oldTaskAction.type === 'cancel_old') {
        // Mark old task as Cancelled and keep record in history
        const lastSlot = dayData.slots[dayData.slots.length - 1];
        const lastEnd = (lastSlot && typeof lastSlot.end === 'number') ? lastSlot.end : (dayData.endMinutes || 1080);
        const newSlotEnd = lastEnd + 60;
        const cancelledSlot = {
          id: `slot-${dayData.slots.length + 1}`,
          start: lastEnd,
          end: newSlotEnd,
          taskText: oldText,
          text: oldText,
          status: 'CANCELLED',
          markedAt: Date.now(),
        };
        dayData.slots.push(cancelledSlot);
        if (typeof dayData.endMinutes !== 'number' || newSlotEnd > dayData.endMinutes) {
          dayData.endMinutes = newSlotEnd;
        }
      }
      // If 'delete_old', old task is permanently removed without preservation
    }

    // 2. Put New Task into Original Slot
    dayData.slots[targetIdx].taskText = newText;
    dayData.slots[targetIdx].text = newText;

    // Apply new Finished By time if recognized and valid
    if (pendingVoiceFinishMinutes !== null) {
      const slotStart = getEffectiveSlotStart(dayData, targetIdx);
      if (pendingVoiceFinishMinutes > slotStart) {
        dayData.slots[targetIdx].end = pendingVoiceFinishMinutes;
        if (targetDate === selectedDateKey && currentSlotIndex === targetIdx && slotEndSelect) {
          let optExists = Array.from(slotEndSelect.options).some(o => o.value === String(pendingVoiceFinishMinutes));
          if (!optExists) {
            const extraOpt = document.createElement('option');
            extraOpt.value = String(pendingVoiceFinishMinutes);
            extraOpt.textContent = formatMinutesTo12Hour(pendingVoiceFinishMinutes);
            slotEndSelect.appendChild(extraOpt);
          }
          slotEndSelect.value = String(pendingVoiceFinishMinutes);
        }
      }
    }

    // 3. Save immediately to persistent storage
    saveStorage(targetDate);

    // 4. Update UI if currently on this slot or page
    if (targetDate === selectedDateKey && currentSlotIndex === targetIdx && slotTaskInput) {
      slotTaskInput.value = newText;
      adjustSlotTaskInputHeight();
    }
    if (currentEditingSlotIndex === targetIdx && summaryEditTaskInput) {
      summaryEditTaskInput.value = newText;
    }

    if (views.summary && views.summary.classList.contains('active')) {
      renderSummaryView();
    }
    if (views.home && views.home.classList.contains('active')) {
      renderHomeView();
    }
    if (views.upcomingEventDetails && views.upcomingEventDetails.classList.contains('active')) {
      openUpcomingEventDetailsPageC(targetDate);
    }
  }

  // --- ACTION C: EDIT (Modify Only Newly Added Text) ---
  function openVoiceEditPreviewDialog() {
    closeVoiceActionDialog();

    const original = pendingVoiceExisting.trim();
    const dictated = pendingVoiceDictated.trim();

    if (voiceEditOriginalPreview) {
      voiceEditOriginalPreview.textContent = original;
    }
    if (voiceEditDictatedInput) {
      voiceEditDictatedInput.value = dictated;
    }

    updateVoiceEditFinalPreview();

    if (voiceEditPreviewDialog) {
      if (typeof voiceEditPreviewDialog.showModal === 'function') {
        voiceEditPreviewDialog.showModal();
      } else {
        voiceEditPreviewDialog.setAttribute('open', '');
      }
      if (voiceEditDictatedInput) {
        voiceEditDictatedInput.focus();
      }
    }
  }

  function updateVoiceEditFinalPreview() {
    const original = pendingVoiceExisting.trim();
    const editedVoice = voiceEditDictatedInput ? voiceEditDictatedInput.value.trim() : '';
    let finalCombined = '';

    if (!editedVoice) {
      finalCombined = original;
    } else if (!original.endsWith('.') && !original.endsWith('!') && !original.endsWith('?') && !original.endsWith(',')) {
      finalCombined = `${original}. ${editedVoice}`;
    } else {
      finalCombined = `${original} ${editedVoice}`;
    }

    if (voiceEditFinalPreview) {
      voiceEditFinalPreview.textContent = finalCombined;
    }
  }

  function closeVoiceEditPreviewDialog() {
    if (voiceEditPreviewDialog) {
      if (typeof voiceEditPreviewDialog.close === 'function') {
        voiceEditPreviewDialog.close();
      } else {
        voiceEditPreviewDialog.removeAttribute('open');
      }
    }
  }

  function confirmVoiceActionEdit() {
    const finalTask = voiceEditFinalPreview ? voiceEditFinalPreview.textContent.trim() : '';
    closeVoiceEditPreviewDialog();
    if (finalTask) {
      applyDictatedTextDirectly(finalTask);
    }
  }

  // Event Listeners for Voice Mic buttons
  if (slotVoiceMicBtn) {
    slotVoiceMicBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openVoiceLangDialog('slot');
    });
  }

  if (summaryEditVoiceMicBtn) {
    summaryEditVoiceMicBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openVoiceLangDialog('summaryEdit');
    });
  }

  // Language Selection Listeners
  if (voiceLangTaBtn) {
    voiceLangTaBtn.addEventListener('click', () => startVoiceRecognition('ta-IN'));
  }
  if (voiceLangEnBtn) {
    voiceLangEnBtn.addEventListener('click', () => startVoiceRecognition('en-US'));
  }
  if (voiceLangCloseBtn) {
    voiceLangCloseBtn.addEventListener('click', closeVoiceLangDialog);
  }
  if (voiceLangCancelBtn) {
    voiceLangCancelBtn.addEventListener('click', closeVoiceLangDialog);
  }

  // Recording Modal Listeners
  if (voiceStopBtn) {
    voiceStopBtn.addEventListener('click', () => {
      stopVoiceRecognition();
      if (voiceProceedBtn) voiceProceedBtn.disabled = false;
    });
  }
  if (voiceCancelBtn) {
    voiceCancelBtn.addEventListener('click', closeVoiceRecordingDialog);
  }
  if (voiceDialogCloseBtn) {
    voiceDialogCloseBtn.addEventListener('click', closeVoiceRecordingDialog);
  }
  if (voiceProceedBtn) {
    voiceProceedBtn.addEventListener('click', handleVoiceProceed);
  }

  // Action Menu Listeners (Add, Replace, Edit)
  if (voiceChoiceAddBtn) {
    voiceChoiceAddBtn.addEventListener('click', openVoiceAddPreviewDialog);
  }
  if (voiceChoiceReplaceBtn) {
    voiceChoiceReplaceBtn.addEventListener('click', openVoiceReplaceSelectDialog);
  }
  if (voiceChoiceEditBtn) {
    voiceChoiceEditBtn.addEventListener('click', openVoiceEditPreviewDialog);
  }
  if (voiceActionCloseBtn) {
    voiceActionCloseBtn.addEventListener('click', closeVoiceActionDialog);
  }
  if (voiceActionCancelBtn) {
    voiceActionCancelBtn.addEventListener('click', closeVoiceActionDialog);
  }

  // Action A Listeners (Add Preview)
  if (voiceAddConfirmBtn) {
    voiceAddConfirmBtn.addEventListener('click', confirmVoiceActionAdd);
  }
  if (voiceAddCancelBtn) {
    voiceAddCancelBtn.addEventListener('click', closeVoiceAddPreviewDialog);
  }

  // Action B Listeners (Replace Workflow & What to do with Old Task)
  if (voiceReplaceSelectCloseBtn) {
    voiceReplaceSelectCloseBtn.addEventListener('click', closeVoiceReplaceSelectDialog);
  }
  if (voiceReplaceSelectCancelBtn) {
    voiceReplaceSelectCancelBtn.addEventListener('click', closeVoiceReplaceSelectDialog);
  }

  // Replace Confirmation Dialog Listeners
  if (voiceReplaceConfirmCloseBtn) {
    voiceReplaceConfirmCloseBtn.addEventListener('click', closeVoiceReplaceConfirmDialog);
  }
  if (voiceReplaceCancelBtn) {
    voiceReplaceCancelBtn.addEventListener('click', closeVoiceReplaceConfirmDialog);
  }
  if (voiceReplaceOptMoveBtn) {
    voiceReplaceOptMoveBtn.addEventListener('click', openVoiceMoveSelectDialog);
  }
  if (voiceReplaceOptLaterBtn) {
    voiceReplaceOptLaterBtn.addEventListener('click', handleVoiceReplaceKeepLater);
  }
  if (voiceReplaceOptCancelTaskBtn) {
    voiceReplaceOptCancelTaskBtn.addEventListener('click', () => {
      closeVoiceReplaceConfirmDialog();
      executeReplaceSlotFinal({
        type: 'cancel_old',
      });
    });
  }
  if (voiceReplaceOptDeleteBtn) {
    voiceReplaceOptDeleteBtn.addEventListener('click', openVoiceDeleteConfirmDialog);
  }

  // New Voice Slot Confirmation Listeners
  if (voiceNewSlotCloseBtn) {
    voiceNewSlotCloseBtn.addEventListener('click', closeVoiceNewSlotConfirmDialog);
  }
  if (voiceNewSlotCancelBtn) {
    voiceNewSlotCancelBtn.addEventListener('click', closeVoiceNewSlotConfirmDialog);
  }
  if (voiceNewSlotConfirmBtn) {
    voiceNewSlotConfirmBtn.addEventListener('click', confirmVoiceNewSlot);
  }

  // Move Destination Selection Listeners
  if (voiceMoveCloseBtn) {
    voiceMoveCloseBtn.addEventListener('click', closeVoiceMoveSelectDialog);
  }
  if (voiceMoveCancelBtn) {
    voiceMoveCancelBtn.addEventListener('click', closeVoiceMoveSelectDialog);
  }
  if (voiceMoveExtendDayBtn) {
    voiceMoveExtendDayBtn.addEventListener('click', handleVoiceMoveExtendDay);
  }

  // Combine Destination Listeners
  if (voiceCombineCancelBtn) {
    voiceCombineCancelBtn.addEventListener('click', closeVoiceMoveCombineDialog);
  }
  if (voiceCombineConfirmBtn) {
    voiceCombineConfirmBtn.addEventListener('click', confirmVoiceMoveCombine);
  }

  // Delete Confirmation Listeners
  if (voiceDeleteCancelBtn) {
    voiceDeleteCancelBtn.addEventListener('click', closeVoiceDeleteConfirmDialog);
  }
  if (voiceDeleteConfirmBtn) {
    voiceDeleteConfirmBtn.addEventListener('click', confirmVoiceDeleteOldTask);
  }

  // Action C Listeners (Edit Newly Added Text)
  if (voiceEditDictatedInput) {
    voiceEditDictatedInput.addEventListener('input', updateVoiceEditFinalPreview);
  }
  if (voiceEditConfirmBtn) {
    voiceEditConfirmBtn.addEventListener('click', confirmVoiceActionEdit);
  }
  if (voiceEditCancelBtn) {
    voiceEditCancelBtn.addEventListener('click', closeVoiceEditPreviewDialog);
  }

  // --- Voice Starting and Ending Time (Date Mic) Functions ---

  // Number words mapping for English and Tamil
  const ENG_WORDS_TO_NUM = {
    'one': 1, 'two': 2, 'three': 3, 'four': 4, 'five': 5,
    'six': 6, 'seven': 7, 'eight': 8, 'nine': 9, 'ten': 10,
    'eleven': 11, 'twelve': 12, 'thirteen': 13, 'fourteen': 14, 'fifteen': 15,
    'twenty': 20, 'thirty': 30, 'forty': 40, 'fifty': 50
  };

  const TAM_WORDS_TO_NUM = {
    'ஒன்று': 1, 'ஒன்னு': 1,
    'இரண்டு': 2, 'ரெண்டு': 2,
    'மூன்று': 3, 'மூணு': 3,
    'நான்கு': 4, 'நாலு': 4,
    'ஐந்து': 5, 'அஞ்சு': 5,
    'ஆறு': 6,
    'ஏழு': 7,
    'எட்டு': 8,
    'ஒன்பது': 9, 'ஒம்போது': 9,
    'பத்து': 10,
    'பதினொன்று': 11, 'பதினொன்னு': 11,
    'பன்னிரண்டு': 12, 'பன்னிரண்டு': 12, 'பன்னிரண்டு': 12, 'பன்னண்டு': 12
  };

  /**
   * Parse a single spoken time segment (e.g., "morning 9 o'clock", "10 AM", "காலை 9 மணி", "night 9")
   * into a formatted 12-hour string (e.g. "9:00 AM") and minute value.
   */
  function parseSingleSpokenTime(rawSegment, defaultPeriod = null) {
    if (!rawSegment || typeof rawSegment !== 'string') return null;
    let s = rawSegment.toLowerCase().trim();

    // Determine period (AM or PM)
    let period = null;
    if (s.includes('morning') || s.includes('am') || s.includes('a.m') || s.includes('காலை') || s.includes('விடியற்காலை')) {
      period = 'AM';
    } else if (
      s.includes('afternoon') || s.includes('evening') || s.includes('night') ||
      s.includes('pm') || s.includes('p.m') || s.includes('மதியம்') ||
      s.includes('நண்பகல்') || s.includes('மாலை') || s.includes('இரவு') ||
      s.includes('ராத்திரி') || s.includes('ராத்திரிக்கு')
    ) {
      period = 'PM';
    }

    // Clean spoken filler words
    s = s.replace(/o'clock|oclock|மணிக்கு|மணி|வரை|முதல்|இருந்து|from|to|around|sharp|at|about/gi, ' ');

    // Normalize Tamil words to digits
    Object.keys(TAM_WORDS_TO_NUM).forEach(w => {
      const regex = new RegExp(`(^|\\s)${w}(\\s|$)`, 'gi');
      s = s.replace(regex, ` ${TAM_WORDS_TO_NUM[w]} `);
    });

    // Normalize English number words
    Object.keys(ENG_WORDS_TO_NUM).forEach(w => {
      const regex = new RegExp(`(^|\\s)${w}(\\s|$)`, 'gi');
      s = s.replace(regex, ` ${ENG_WORDS_TO_NUM[w]} `);
    });

    // Handle half / quarter expressions:
    let addMinutes = 0;
    if (s.includes('half past') || s.includes('அரை')) {
      addMinutes = 30;
      s = s.replace(/half past|அரை/gi, ' ');
    } else if (s.includes('quarter past') || s.includes('கால்')) {
      addMinutes = 15;
      s = s.replace(/quarter past|கால்/gi, ' ');
    } else if (s.includes('quarter to') || s.includes('முக்கால்')) {
      s = s.replace(/quarter to|முக்கால்/gi, ' ');
      addMinutes = 45;
    }

    // Extract hour and minute numbers (also handle 10.30 style spoken/typed minutes when 2 digits)
    const timeMatch = s.match(/(\d{1,2})(?:[:.](\d{2})|\s+(\d{1,2}))?/);
    if (!timeMatch) return null;

    let hour = parseInt(timeMatch[1], 10);
    let minute = timeMatch[2] ? parseInt(timeMatch[2], 10) : (timeMatch[3] ? parseInt(timeMatch[3], 10) : 0);
    if (addMinutes > 0 && minute === 0) {
      minute = addMinutes;
    }

    if (isNaN(hour) || hour < 0 || hour > 24) return null;
    if (isNaN(minute) || minute < 0 || minute > 59) return null;

    // Handle 24-hour hour input
    if (hour > 12) {
      hour = hour - 12;
      period = 'PM';
    }

    // If no explicit period detected in segment, check defaultPeriod
    if (!period && defaultPeriod) {
      period = defaultPeriod;
    }

    // Heuristics if still no period:
    // 8..11 -> AM, 1..7 -> PM, 12 -> PM
    if (!period) {
      if (hour >= 8 && hour <= 11) {
        period = 'AM';
      } else if (hour === 12 || (hour >= 1 && hour <= 7)) {
        period = 'PM';
      } else {
        period = 'AM';
      }
    }

    let totalMinutes = (hour % 12) * 60 + minute;
    if (period === 'PM') {
      totalMinutes += 12 * 60;
    }

    const minStr = minute < 10 ? `0${minute}` : `${minute}`;
    return {
      hour,
      minute,
      period,
      totalMinutes,
      formatted: `${hour}:${minStr} ${period}`
    };
  }

  // --- Smart Voice Task & Finished By Parsing ---
  /**
   * Parse a dictated task string which may contain both task description and a finish-by time.
   * e.g. "Complete HTML project by 11:30 AM." -> task: "Complete HTML project", finishText: "11:30 AM"
   * e.g. "Add a new task: Study JavaScript by 2 PM." -> intent: "add", task: "Study JavaScript", finishText: "2:00 PM"
   * e.g. "Replace this with JavaScript practice by 11:30 AM." -> intent: "replace", task: "JavaScript practice"
   * Supports Tamil and English time expressions.
   */
  function parseVoiceTaskAndFinishTime(input) {
    if (!input || typeof input !== 'string') {
      return { taskText: '', finishMinutes: null, finishText: null, intent: 'auto' };
    }
    let s = input.trim().replace(/[\.\,\!]+$/, '');

    // Detect explicit intent
    let intent = 'auto'; // 'add', 'replace', or 'auto'
    if (/^(?:add\s+(?:a\s+)?(?:new\s+)?task\s*[:\-]?\s*|add\s*[:\-]?\s*)/i.test(s)) {
      intent = 'add';
      s = s.replace(/^(?:add\s+(?:a\s+)?(?:new\s+)?task\s*[:\-]?\s*|add\s*[:\-]?\s*)/i, '').trim();
    } else if (/^(?:replace\s+(?:this\s+)?(?:with\s+)?|replace\s*[:\-]?\s*)/i.test(s)) {
      intent = 'replace';
      s = s.replace(/^(?:replace\s+(?:this\s+)?(?:with\s+)?|replace\s*[:\-]?\s*)/i, '').trim();
    }

    let taskPart = s;
    let timePart = null;

    // 1. English trailing 'by / finished by / completed by / before / at / until / till'
    const engByMatch = s.match(/^(.*?)\s+(?:finished\s+by|finish\s+by|completed\s+by|complete\s+by|until|till|before|by|sharp\s+at|at)\s+([0-9a-zA-Z\:\.\s\u0B80-\u0BFa\']+)\s*$/i);
    if (engByMatch && engByMatch[1] && engByMatch[2]) {
      const pt = parseSingleSpokenTime(engByMatch[2]);
      if (pt) {
        taskPart = engByMatch[1].trim();
        timePart = pt;
      }
    }

    // 2. Tamil trailing time expression with 'மணிக்கு' / 'மணிக்குள்' / 'வரை'
    if (!timePart) {
      const tamTrailingMatch = s.match(/^(.*?)\s+((?:(?:காலை|மதியம்|நண்பகல்|மாலை|இரவு|ராத்திரி)\s+)?\d{1,2}(?::\d{1,2})?\s*(?:மணிக்கு|மணிக்குள்|மணி\s+வரை|வரை|மணி)\s*)$/i);
      if (tamTrailingMatch && tamTrailingMatch[1] && tamTrailingMatch[2]) {
        const pt = parseSingleSpokenTime(tamTrailingMatch[2]);
        if (pt) {
          taskPart = tamTrailingMatch[1].trim();
          timePart = pt;
        }
      }
    }

    // 3. Tamil leading time expression: 'காலை 11 மணிக்கு HTML project'
    if (!timePart) {
      const tamLeadingMatch = s.match(/^((?:(?:காலை|மதியம்|நண்பகல்|மாலை|இரவு|ராத்திரி)\s+)?\d{1,2}(?::\d{1,2})?\s*(?:மணிக்கு|மணிக்குள்|மணி\s+முதல்|மணி)\s*(?:வரை)?)\s+(.+)$/i);
      if (tamLeadingMatch && tamLeadingMatch[1] && tamLeadingMatch[2]) {
        const pt = parseSingleSpokenTime(tamLeadingMatch[1]);
        if (pt) {
          taskPart = tamLeadingMatch[2].trim().replace(/(?:முடிக்க|செய்ய)?$/i, '').trim();
          timePart = pt;
        }
      }
    }

    return {
      taskText: taskPart || s,
      finishMinutes: timePart ? timePart.totalMinutes : null,
      finishText: timePart ? timePart.formatted : null,
      intent
    };
  }

  /**
   * Parse a full spoken time range expression containing both starting and ending times.
   * Supports Tamil and English:
   * e.g. "Morning 9 o'clock to night 9 o'clock" -> 9:00 AM to 9:00 PM
   * e.g. "10 AM to 6 PM" -> 10:00 AM to 6:00 PM
   * e.g. "காலை 9 மணி முதல் இரவு 9 மணி வரை" -> 9:00 AM to 9:00 PM
   * e.g. "காலை 10 முதல் மாலை 6 மணி வரை" -> 10:00 AM to 6:00 PM
   */
  function parseSpokenTimeRange(spokenText) {
    if (!spokenText || typeof spokenText !== 'string') return null;
    const text = spokenText.trim();
    if (!text) return null;

    let startPart = '';
    let endPart = '';

    // Split patterns for Tamil and English
    const splitRegexes = [
      /\s+(?:முதல்|இருந்து)\s+(.+?)(?:\s+வரை)?$/i,
      /\s+(?:வரை)\s+/i,
      /\s+(?:to|till|until|through|up to|-)\s+/i
    ];

    let matchedSplit = false;
    // Check Tamil "முதல் ... வரை"
    const tamMuthalMatch = text.match(/(?:from\s+|முதல்\s+|இருந்து\s+)?(.+?)(?:\s+முதல்|\s+இருந்து)\s+(.+?)(?:\s+வரை)?$/i);
    if (tamMuthalMatch && tamMuthalMatch[1] && tamMuthalMatch[2]) {
      startPart = tamMuthalMatch[1].trim();
      endPart = tamMuthalMatch[2].trim();
      matchedSplit = true;
    }

    if (!matchedSplit) {
      // Split on standard separators: " to ", " till ", " until ", " - "
      const parts = text.split(/\s+(?:to|till|until|through|up to|-)\s+/i);
      if (parts.length >= 2) {
        startPart = parts[0].trim().replace(/^from\s+/i, '');
        endPart = parts.slice(1).join(' ').trim().replace(/\s+வரை$/i, '');
        matchedSplit = true;
      }
    }

    if (!matchedSplit) {
      // Split on Tamil "வரை"
      const parts = text.split(/\s+வரை\s*/i);
      if (parts.length >= 2 && parts[0].trim()) {
        const subParts = parts[0].trim().split(/\s+/);
        // Fallback or attempt to separate numbers if not matched
        if (subParts.length >= 2) {
          startPart = subParts.slice(0, Math.floor(subParts.length / 2)).join(' ');
          endPart = subParts.slice(Math.floor(subParts.length / 2)).join(' ');
          matchedSplit = true;
        }
      }
    }

    if (!matchedSplit) {
      // Fallback: look for 2 separate time numbers in the string
      const numbersFound = text.match(/(\d{1,2}(?::\d{1,2})?|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|ஒன்று|இரண்டு|மூன்று|நான்கு|ஐந்து|ஆறு|ஏழு|எட்டு|ஒன்பது|பத்து|பதினொன்று|பன்னிரண்டு)\b)/gi);
      if (numbersFound && numbersFound.length >= 2) {
        const firstIdx = text.indexOf(numbersFound[0]);
        const secondIdx = text.lastIndexOf(numbersFound[numbersFound.length - 1]);
        if (secondIdx > firstIdx) {
          startPart = text.substring(0, secondIdx).trim().replace(/^from\s+/i, '').replace(/\s+(?:to|till|until|-)$/i, '');
          endPart = text.substring(secondIdx).trim().replace(/\s+வரை$/i, '');
          matchedSplit = true;
        }
      }
    }

    if (!matchedSplit || !startPart || !endPart) {
      return null;
    }

    const startParsed = parseSingleSpokenTime(startPart);
    const endParsed = parseSingleSpokenTime(endPart);

    if (!startParsed || !endParsed) {
      return null;
    }

    let startMinutes = startParsed.totalMinutes;
    let endMinutes = endParsed.totalMinutes;

    // Edge-case adjustment: If start has no explicit AM/PM and end is PM, and start >= end
    // e.g., "10 to 6 PM" -> start should be 10:00 AM (600), end is 6:00 PM (1080)
    if (endMinutes <= startMinutes) {
      if (startParsed.period === 'PM' && startParsed.hour >= 8 && startParsed.hour <= 11) {
        // Switch start to AM
        startMinutes -= 12 * 60;
        startParsed.period = 'AM';
        startParsed.totalMinutes = startMinutes;
        const minStr = startParsed.minute < 10 ? `0${startParsed.minute}` : `${startParsed.minute}`;
        startParsed.formatted = `${startParsed.hour}:${minStr} AM`;
      } else if (endParsed.period === 'AM' && endParsed.hour >= 1 && endParsed.hour <= 11) {
        // Switch end to PM
        endMinutes += 12 * 60;
        endParsed.period = 'PM';
        endParsed.totalMinutes = endMinutes;
        const minStr = endParsed.minute < 10 ? `0${endParsed.minute}` : `${endParsed.minute}`;
        endParsed.formatted = `${endParsed.hour}:${minStr} PM`;
      }
    }

    return {
      startText: startParsed.formatted,
      endText: endParsed.formatted,
      startMinutes,
      endMinutes
    };
  }

  // Handle voice speech captured specifically for Date / Time range
  function handleVoiceTimeProceed(spokenText) {
    if (voiceTimeDateDisplay) {
      const dateDisplay = formatFullDisplayDate(parseLocalDateKey(selectedDateKey));
      voiceTimeDateDisplay.textContent = `Date: ${dateDisplay}`;
    }
    if (voiceTimeSpokenText) {
      voiceTimeSpokenText.textContent = `"${spokenText}"`;
    }

    if (voiceTimeErrorBanner) {
      voiceTimeErrorBanner.style.display = 'none';
      voiceTimeErrorBanner.textContent = '';
    }

    const parsedRange = parseSpokenTimeRange(spokenText);

    if (parsedRange) {
      if (voiceTimeStartInput) voiceTimeStartInput.value = parsedRange.startText;
      if (voiceTimeEndInput) voiceTimeEndInput.value = parsedRange.endText;

      if (parsedRange.endMinutes <= parsedRange.startMinutes) {
        if (voiceTimeErrorBanner) {
          voiceTimeErrorBanner.textContent = 'Ending Time must be later than Starting Time. You can manually adjust the times below or repeat.';
          voiceTimeErrorBanner.style.display = 'block';
        }
      }
    } else {
      // Could not parse both times cleanly
      if (voiceTimeStartInput) voiceTimeStartInput.value = '';
      if (voiceTimeEndInput) voiceTimeEndInput.value = '';
      if (voiceTimeErrorBanner) {
        voiceTimeErrorBanner.textContent = 'Could not clearly recognize both Starting and Ending Times. Please type the times or click Repeat / Retry.';
        voiceTimeErrorBanner.style.display = 'block';
      }
    }

    openVoiceTimeReviewDialog();
  }

  function openVoiceTimeReviewDialog() {
    if (voiceTimeReviewDialog) {
      if (typeof voiceTimeReviewDialog.showModal === 'function') {
        voiceTimeReviewDialog.showModal();
      } else {
        voiceTimeReviewDialog.setAttribute('open', '');
      }
    }
  }

  function closeVoiceTimeReviewDialog() {
    if (voiceTimeReviewDialog) {
      if (typeof voiceTimeReviewDialog.close === 'function') {
        voiceTimeReviewDialog.close();
      } else {
        voiceTimeReviewDialog.removeAttribute('open');
      }
    }
  }

  // Apply reviewed Starting and Ending Times to the existing planner fields
  function confirmVoiceTimeReview() {
    const startVal = voiceTimeStartInput ? voiceTimeStartInput.value.trim() : '';
    const endVal = voiceTimeEndInput ? voiceTimeEndInput.value.trim() : '';

    if (!startVal) {
      if (voiceTimeErrorBanner) {
        voiceTimeErrorBanner.textContent = 'Please enter or confirm a Starting Time.';
        voiceTimeErrorBanner.style.display = 'block';
      }
      return;
    }

    if (!endVal) {
      if (voiceTimeErrorBanner) {
        voiceTimeErrorBanner.textContent = 'Please enter or confirm an Ending Time.';
        voiceTimeErrorBanner.style.display = 'block';
      }
      return;
    }

    const startParsed = parseFlexibleTime(startVal);
    const endParsed = parseFlexibleTime(endVal);

    if (startParsed.error || startParsed.minutes === null) {
      if (voiceTimeErrorBanner) {
        voiceTimeErrorBanner.textContent = 'Invalid Starting Time. Please use format like 9:00 AM.';
        voiceTimeErrorBanner.style.display = 'block';
      }
      return;
    }

    if (endParsed.error || endParsed.minutes === null) {
      if (voiceTimeErrorBanner) {
        voiceTimeErrorBanner.textContent = 'Invalid Ending Time. Please use format like 6:00 PM.';
        voiceTimeErrorBanner.style.display = 'block';
      }
      return;
    }

    if (endParsed.minutes <= startParsed.minutes) {
      if (voiceTimeErrorBanner) {
        voiceTimeErrorBanner.textContent = 'Ending Time must be after Starting Time.';
        voiceTimeErrorBanner.style.display = 'block';
      }
      return;
    }

    // Populate existing Starting Time and Ending Time fields
    if (startInput) {
      startInput.value = formatMinutesTo12Hour(startParsed.minutes);
      startInput.dispatchEvent(new Event('input', { bubbles: true }));
    }
    if (endInput) {
      endInput.value = formatMinutesTo12Hour(endParsed.minutes);
      endInput.dispatchEvent(new Event('input', { bubbles: true }));
    }

    closeVoiceTimeReviewDialog();

    // Trigger settings validation check to clear any stale field errors
    if (typeof clearSettingsErrors === 'function') {
      clearSettingsErrors();
    }

    // Persist voice-selected Starting & Ending Time limits immediately when safe
    persistSettingsTimesIfSafe(selectedDateKey, startParsed.minutes, endParsed.minutes);

    // Ask user whether they want to create all daily slots by voice
    openVoiceSlotsPromptDialog(selectedDateKey, startParsed.minutes, endParsed.minutes);
  }

  // --- VOICE-BASED MULTIPLE DAILY SLOT CREATION ---
  let voiceMultiSlotContext = null; // { dateKey, dayStartMin, dayEndMin }
  let voiceSlotsPromptRecognition = null;
  let voiceMultiSlotRecognition = null;
  let voiceMultiSlotWantListening = false;
  let voiceMultiSlotBaseTranscript = '';
  let voiceMultiSlotPendingDrafts = []; // Completed pending slots waiting for Finish Creating Slots
  let voiceMultiSlotCurrentDrafts = []; // Live parsed draft(s) for current spoken/typed slot
  let voiceMultiSlotDrafts = []; // Combined view: [...voiceMultiSlotPendingDrafts, ...voiceMultiSlotCurrentDrafts]
  let voiceMultiSlotPromptFallbackTimer = null;
  let voiceMultiSlotSaving = false;
  let voiceMultiSlotLang = 'en-US';
  let voiceMultiSlotRestartTimer = null;
  let voiceMultiSlotNetworkErrors = 0;
  let voiceMultiSlotDialogPromptTimer = null;
  let voiceMultiSlotPromptSeq = 0;
  let voiceMultiSlotAwaitingFinalOk = false;
  let voiceMultiSlotEndingAnnouncedKey = null;
  let voiceMultiSlotSuppressResultsUntil = 0;

  function hideVoiceMultiSlotFinalConfirm() {
    voiceMultiSlotAwaitingFinalOk = false;
    if (voiceMultiSlotFinalConfirmPanel) {
      voiceMultiSlotFinalConfirmPanel.style.display = 'none';
    }
    if (voiceMultiSlotFinalConfirmText) {
      voiceMultiSlotFinalConfirmText.textContent = '';
    }
  }

  function speakMultiSlotDialogPrompt(textEn, textTa, onDone) {
    const myPromptSeq = ++voiceMultiSlotPromptSeq;
    if (voiceMultiSlotDialogPromptTimer) {
      clearTimeout(voiceMultiSlotDialogPromptTimer);
      voiceMultiSlotDialogPromptTimer = null;
    }

    let finished = false;
    const finishOnce = () => {
      if (finished || myPromptSeq !== voiceMultiSlotPromptSeq) return;
      finished = true;
      if (voiceMultiSlotDialogPromptTimer) {
        clearTimeout(voiceMultiSlotDialogPromptTimer);
        voiceMultiSlotDialogPromptTimer = null;
      }
      if (typeof onDone === 'function') onDone();
    };

    const isTa = Boolean(voiceMultiSlotLang && voiceMultiSlotLang.startsWith('ta'));
    const text = isTa && textTa ? textTa : textEn;

    if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text) {
      voiceMultiSlotDialogPromptTimer = setTimeout(finishOnce, 30);
      return;
    }

    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = isTa ? 'ta-IN' : 'en-US';
      utter.rate = 0.98;
      utter.onend = finishOnce;
      utter.onerror = finishOnce;
      voiceMultiSlotDialogPromptTimer = setTimeout(
        finishOnce,
        Math.min(4500, Math.max(1200, text.length * 65))
      );
      window.speechSynthesis.speak(utter);
    } catch (e) {
      finishOnce();
    }
  }

  function speakVoiceAssistantPromptText(textEn, textTa, onDone) {
    let finished = false;
    const finishOnce = () => {
      if (finished) return;
      finished = true;
      if (voiceMultiSlotPromptFallbackTimer) {
        clearTimeout(voiceMultiSlotPromptFallbackTimer);
        voiceMultiSlotPromptFallbackTimer = null;
      }
      if (typeof onDone === 'function') onDone();
    };

    const isTa = selectedVoiceLang && selectedVoiceLang.startsWith('ta');
    const text = isTa && textTa ? textTa : textEn;

    if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text) {
      setTimeout(finishOnce, 30);
      return;
    }

    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = isTa ? 'ta-IN' : 'en-US';
      utter.rate = 0.98;
      utter.onend = finishOnce;
      utter.onerror = finishOnce;
      voiceMultiSlotPromptFallbackTimer = setTimeout(finishOnce, Math.min(4500, Math.max(1200, text.length * 65)));
      window.speechSynthesis.speak(utter);
    } catch (e) {
      finishOnce();
    }
  }

  function stopVoiceSlotsPromptListening() {
    if (voiceSlotsPromptRecognition) {
      try { voiceSlotsPromptRecognition.onend = null; voiceSlotsPromptRecognition.stop(); } catch (e) {
        try { voiceSlotsPromptRecognition.abort(); } catch (err) {}
      }
      voiceSlotsPromptRecognition = null;
    }
    if (voiceSlotsPromptListening) {
      voiceSlotsPromptListening.style.display = 'none';
    }
  }

  function closeVoiceSlotsPromptDialog() {
    stopVoiceSlotsPromptListening();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (e) {}
    }
    if (voiceSlotsPromptDialog) {
      if (typeof voiceSlotsPromptDialog.close === 'function') {
        if (voiceSlotsPromptDialog.open) voiceSlotsPromptDialog.close();
      } else {
        voiceSlotsPromptDialog.removeAttribute('open');
      }
    }
  }

  function startVoiceSlotsPromptYesNoListener() {
    if (!SpeechRecognitionClass || !voiceSlotsPromptDialog) return;
    const isDialogOpen = voiceSlotsPromptDialog.open || voiceSlotsPromptDialog.hasAttribute('open');
    if (!isDialogOpen) return;

    stopVoiceSlotsPromptListening();
    try {
      const rec = new SpeechRecognitionClass();
      voiceSlotsPromptRecognition = rec;
      rec.lang = selectedVoiceLang || 'en-US';
      rec.continuous = false;
      rec.interimResults = false;
      rec.maxAlternatives = 1;

      if (voiceSlotsPromptListening) {
        voiceSlotsPromptListening.style.display = 'flex';
      }

      rec.onresult = (event) => {
        let spoken = '';
        for (let i = 0; i < event.results.length; i++) {
          spoken += ' ' + event.results[i][0].transcript;
        }
        const norm = spoken.trim().toLowerCase();
        if (/\b(?:yes|yeah|yep|sure|okay|ok|create|start|speak)\b|ஆமாம்|ஆம்|சரி|ஓகே/i.test(norm)) {
          const ctx = voiceMultiSlotContext;
          closeVoiceSlotsPromptDialog();
          if (ctx) {
            openVoiceMultiSlotDialog(ctx.dateKey, ctx.dayStartMin, ctx.dayEndMin);
          }
        } else if (/\b(?:no|nope|nah|cancel|manual|later)\b|இல்லை|வேண்டாம்/i.test(norm)) {
          closeVoiceSlotsPromptDialog();
        }
      };

      rec.onerror = () => {
        if (voiceSlotsPromptListening) voiceSlotsPromptListening.style.display = 'none';
      };
      rec.onend = () => {
        voiceSlotsPromptRecognition = null;
        if (voiceSlotsPromptListening) voiceSlotsPromptListening.style.display = 'none';
      };
      rec.start();
    } catch (e) {
      if (voiceSlotsPromptListening) voiceSlotsPromptListening.style.display = 'none';
    }
  }

  function openVoiceSlotsPromptDialog(dateKey, dayStartMin, dayEndMin) {
    voiceMultiSlotContext = { dateKey, dayStartMin, dayEndMin };
    const dateDisplay = formatFullDisplayDate(parseLocalDateKey(dateKey));
    const startStr = formatMinutesTo12Hour(dayStartMin);
    const endStr = formatMinutesTo12Hour(dayEndMin);

    if (voiceSlotsPromptSummary) {
      voiceSlotsPromptSummary.textContent = `${dateDisplay} · ${startStr} – ${endStr}`;
    }
    if (voiceSlotsPromptQuestion) {
      voiceSlotsPromptQuestion.textContent = 'Would you like to create all your slots for this day?';
    }
    if (voiceSlotsPromptListening) {
      voiceSlotsPromptListening.style.display = 'none';
    }
    if (voiceSlotsPromptDialog) {
      if (typeof voiceSlotsPromptDialog.showModal === 'function') {
        voiceSlotsPromptDialog.showModal();
      } else {
        voiceSlotsPromptDialog.setAttribute('open', '');
      }
      if (voiceSlotsPromptYesBtn) voiceSlotsPromptYesBtn.focus();
    }

    speakVoiceAssistantPromptText(
      'Would you like to create all your slots for this day?',
      'இந்த நாளுக்கான அனைத்து நேரங்களையும் குரல் மூலம் உருவாக்க விரும்புகிறீர்களா?',
      () => {
        startVoiceSlotsPromptYesNoListener();
      }
    );
  }

  function hasExplicitSpokenPeriod(seg) {
    if (!seg || typeof seg !== 'string') return false;
    return /\b(?:a\.?\s*m\.?|p\.?\s*m\.?|am|pm|morning|afternoon|evening|night|noon)\b|காலை|விடியற்காலை|மதியம்|நண்பகல்|மாலை|இரவு|ராத்திரி/i.test(seg);
  }

  function toggleHalfDayMinutes(mins) {
    if (typeof mins !== 'number' || isNaN(mins)) return mins;
    if (mins >= 720 && mins < 780) return mins; // keep 12:xx PM unless explicit AM
    return mins >= 720 ? mins - 720 : mins + 720;
  }

  function resolveSpokenRangeInDayWindow(startPart, endPart, dayStartMin, dayEndMin, minCursor = null) {
    const startParsed = parseSingleSpokenTime(startPart);
    const endParsed = parseSingleSpokenTime(endPart);
    if (!startParsed || !endParsed) return null;

    const startExplicit = hasExplicitSpokenPeriod(startPart);
    const endExplicit = hasExplicitSpokenPeriod(endPart);

    const startCandidates = [startParsed.totalMinutes];
    if (!startExplicit) {
      const toggled = toggleHalfDayMinutes(startParsed.totalMinutes);
      if (toggled !== startParsed.totalMinutes) startCandidates.push(toggled);
    }

    const endCandidates = [endParsed.totalMinutes];
    if (!endExplicit) {
      const toggled = toggleHalfDayMinutes(endParsed.totalMinutes);
      if (toggled !== endParsed.totalMinutes) endCandidates.push(toggled);
    }

    const validPairs = [];
    for (const sMin of startCandidates) {
      for (const eMin of endCandidates) {
        const normalizedEnd = (eMin === 0 && sMin > 0 && dayEndMin === 1440) ? 1440 : eMin;
        if (normalizedEnd > sMin && (normalizedEnd - sMin) <= 720) {
          validPairs.push({ start: sMin, end: normalizedEnd });
        }
      }
    }

    if (validPairs.length === 0) {
      return { start: startParsed.totalMinutes, end: endParsed.totalMinutes };
    }

    // Prefer pairs inside [dayStartMin, dayEndMin], then closest sequential fit after minCursor
    const insideDay = validPairs.filter(p => p.start >= dayStartMin && p.end <= dayEndMin);
    const pool = insideDay.length > 0 ? insideDay : validPairs;
    if (typeof minCursor === 'number') {
      const sequential = pool.find(p => p.start >= minCursor);
      if (sequential) return sequential;
    }
    return pool[0];
  }

  function cleanSpokenSlotTaskText(raw) {
    if (!raw || typeof raw !== 'string') return '';
    let s = raw.trim();
    const corrMatch = s.match(/(?:^|[\s,.;])(?:no[,\s]+wait|no[,\s]+sorry|sorry[,\s]+i\s+mean|i\s+mean|actually|change\s+(?:it|that)\s+to|replace\s+(?:it|that)?\s*with)\b[\s,:-]*(.+)$/i);
    if (corrMatch && corrMatch[1] && corrMatch[1].trim()) {
      s = corrMatch[1].trim();
    }
    s = s.replace(/\b(?:(?:move\s+to|go\s+to|for|in|on)\s+)?(?:the\s+)?(?:first|second|third|fourth|fifth|next|\d+(?:st|nd|rd|th)?)\s+slot\b/gi, ' ');
    s = s.replace(/\bslot\s*\d+\b|\bcreate\s+this\s+slot\b/gi, ' ');
    s = s.replace(/^[\s\-–—:.,;]+/, '').replace(/[\s\-–—:.,;]+$/, '');
    let prev;
    do {
      prev = s;
      s = s.replace(/^(?:is|are|for\s+another|for|will\s+be|continu(?:e|ing)\s+for|another|plus|from\s+now|after\s+that|same\s+time|and\s+then|then|and|next|start(?:ing)?\s+time(?:\s+(?:is|at|from))?|start(?:ing)?\s+(?:at|from)|starts?\s+(?:at|from)|end(?:ing)?\s+time(?:\s+(?:is|at))?|end(?:ing)?\s+at|ends?\s+at|till|until|up\s+to|to|by)\b[\s\-–—:,]*/i, '');
      s = s.replace(/^(?:அடுத்த|இப்போதிலிருந்து|இப்போதிருந்து|அதன்\s*பிறகு|அதற்குப்\s*பிறகு|பிறகு|வரை)[\s\-–—:,]*/i, '');
    } while (s !== prev);
    s = s.replace(/\s+(?:from\s+now|after\s+that|same\s+time|and\s+then|and|then|next|for\s+another|for|continu(?:e|ing)\s+for|start(?:ing)?\s+time(?:\s+(?:is|at|from))?|start(?:ing)?\s+(?:at|from)|starts?\s+(?:at|from)|end(?:ing)?\s+time(?:\s+(?:is|at))?|end(?:ing)?\s+at|ends?\s+at|till|until|up\s+to|to|by)\s*$/i, '');
    s = s.replace(/(?:^|\s)(?:அடுத்த|அதன்\s*பிறகு|பிறகு|வரை)\s*$/i, '');
    s = s.replace(/^[\s\-–—:.,;]+/, '').replace(/[\s\-–—:.,;]+$/, '');
    s = s.replace(/\s+/g, ' ').trim();
    if (!s) return '';
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  function matchMultiSlotTrailingCommand(rawText) {
    if (!rawText || typeof rawText !== 'string') return null;
    const s = rawText.replace(/\s+/g, ' ').trim();
    if (!s) return null;

    const finishStandaloneRe = /^(?:(?:ok(?:ay)?|please|now|yes)[,\s]+)?(?:(?:i\s+have|i've|we\s+have|we've)\s+finished\s+my\s+slots|finish(?:ed)?\s+my\s+slots|my\s+slots\s+(?:are|is)\s+finished|முடிந்தது|முடிச்சிட்டேன்|போதும்)[.!?\s]*$/i;
    const finishTailRe = /(?:^|[.!?;,\s])(?:(?:ok(?:ay)?|please|now|yes)[,\s]+)?(?:(?:i\s+have|i've|we\s+have|we've)\s+finished\s+my\s+slots|finish(?:ed)?\s+my\s+slots|my\s+slots\s+(?:are|is)\s+finished|create\s+this\s+slot|(?:என்\s+நேரங்கள்\s+|அனைத்து\s+பணிகளும்\s+)?(?:முடிந்தது|முடிச்சிட்டேன்|போதும்))[.!?\s]*$/i;

    const immediateExplicitTailRe = /(?:^|[.!?;,\s])(?:(?:ok(?:ay)?|please|now|yes)[,\s]+)?i(?:\s+am|'m|m)\s+done[.!?\s]*$/i;
    const immediatePunctOrStartDoneRe = /(?:^|[.!?;,\n]\s*)(?:(?:ok(?:ay)?|please|now|yes)[,\s]+)?done[.!?\s]*$/i;
    const immediateTimeOrCueDoneRe = /(?:\b(?:a\.?\s*m\.?|p\.?\s*m\.?|am|pm|o'?clock|hours?|hrs?|hr|minutes?|mins?|min|noon|morning|afternoon|evening|night)|\d)[.,!?\s]+(?:(?:ok(?:ay)?|please|now|yes)[,\s]+)?done[.!?\s]*$/i;
    const immediateCuePrefixDoneRe = /(?:^|\s)(?:ok(?:ay)?|please|now)[,\s]+done[.!?\s]*$/i;
    const contextualDoneTailRe = /\sdone[.!?\s]*$/i;
    const contextualDoneExcludePrevRe = /\b(?:is|was|are|were|am|be|been|being|not|n't|never|already|almost|nearly|half|partially|fully|completely|mostly|still|yet|well|properly|get|gets|got|getting|have|has|had|do|does|did|all|everything|something|anything|nothing|it|this|that|to)\s*$/i;

    let m = s.match(finishStandaloneRe) || s.match(finishTailRe);
    if (m) {
      return { type: 'finish_slots', cutIndex: typeof m.index === 'number' ? m.index : 0 };
    }

    m = s.match(immediateExplicitTailRe) || s.match(immediatePunctOrStartDoneRe) || s.match(immediateCuePrefixDoneRe);
    if (m) {
      return { type: 'immediate_slot', cutIndex: typeof m.index === 'number' ? m.index : 0 };
    }

    const bareDoneMatch = s.match(contextualDoneTailRe);
    if (bareDoneMatch) {
      const beforeDone = s.slice(0, bareDoneMatch.index);
      const isAfterTimeOrCue = immediateTimeOrCueDoneRe.test(s);
      if (isAfterTimeOrCue || !contextualDoneExcludePrevRe.test(beforeDone)) {
        return { type: 'immediate_slot', cutIndex: bareDoneMatch.index };
      }
    }

    return null;
  }

  function stripMultiSlotDoneCommand(rawText) {
    if (!rawText || typeof rawText !== 'string') return '';
    let s = rawText.trim();
    let match;
    while ((match = matchMultiSlotTrailingCommand(s)) !== null) {
      const next = s.slice(0, match.cutIndex).trim();
      if (next === s) break;
      s = next;
    }
    return s;
  }

  function getMultiSlotCompletionType(finalSeg, latestFinalSegment) {
    const normalize = (val) => (typeof val === 'string' ? val.replace(/\s+/g, ' ').trim() : '');
    const finalTrimmed = normalize(finalSeg);
    const latestTrimmed = normalize(latestFinalSegment);

    if (latestTrimmed) {
      const mLatest = matchMultiSlotTrailingCommand(latestTrimmed);
      if (mLatest) return mLatest.type;
    }
    if (finalTrimmed) {
      const mFinal = matchMultiSlotTrailingCommand(finalTrimmed);
      if (mFinal) return mFinal.type;
    }
    return null;
  }

  function isMultiSlotCompletionCommand(finalSeg, latestFinalSegment) {
    return Boolean(getMultiSlotCompletionType(finalSeg, latestFinalSegment));
  }

  function getVoiceMultiSlotMissingClarification(drafts) {
    if (!Array.isArray(drafts) || drafts.length === 0) {
      return {
        en: 'Please speak or enter a task description with its starting and ending time.',
        ta: 'தயவுசெய்து பணி விவரத்தையும் தொடங்கும் மற்றும் முடியும் நேரத்தையும் சொல்லுங்கள்.',
      };
    }
    const issueItem = drafts.find(it => Boolean(it && it.issue));
    if (!issueItem) return null;

    const hasStart = typeof issueItem.start === 'number' && !isNaN(issueItem.start);
    const hasEnd = typeof issueItem.end === 'number' && !isNaN(issueItem.end);
    const hasTask = Boolean((issueItem.taskText || '').trim());

    if (hasStart && hasEnd && !hasTask) {
      return {
        en: 'Task description is missing. Please speak or enter the task description for this slot.',
        ta: 'பணி விவரம் இல்லை. தயவுசெய்து இந்த நேரத்திற்கான பணி விவரத்தைச் சொல்லுங்கள்.',
      };
    }
    if (hasStart && !hasEnd && hasTask) {
      return {
        en: 'Ending time is missing. Please speak or enter the ending time for this slot.',
        ta: 'முடியும் நேரம் இல்லை. தயவுசெய்து முடியும் நேரத்தைச் சொல்லுங்கள்.',
      };
    }
    if (!hasStart && hasEnd && hasTask) {
      return {
        en: 'Starting time is missing. Please speak or enter the starting time for this slot.',
        ta: 'தொடங்கும் நேரம் இல்லை. தயவுசெய்து தொடங்கும் நேரத்தைச் சொல்லுங்கள்.',
      };
    }
    if (!hasStart && !hasEnd) {
      return {
        en: 'Starting and ending times are missing. Please speak or enter the times for this slot.',
        ta: 'தொடங்கும் மற்றும் முடியும் நேரங்கள் இல்லை. தயவுசெய்து நேரங்களைச் சொல்லுங்கள்.',
      };
    }
    return {
      en: issueItem.issue,
      ta: 'சில நேரங்கள் அல்லது பணிகள் தெளிவாக இல்லை. திருத்தி சேமிக்கவும்.',
    };
  }

  function validateParsedVoiceSlotItem(item, dayStartMin, dayEndMin) {
    const start = typeof item.start === 'number' && !isNaN(item.start) ? item.start : null;
    const end = typeof item.end === 'number' && !isNaN(item.end) ? item.end : null;
    const taskText = (item.taskText || '').trim();

    if (start === null && end === null) {
      return `Could not understand timing for "${taskText || 'this entry'}". Please enter Starting and Ending Time.`;
    }
    if (start === null) {
      return `Starting time is unclear for "${taskText || 'slot'}".`;
    }
    if (end === null) {
      return `Ending time is unclear for "${taskText || formatMinutesTo12Hour(start)}".`;
    }
    if (end <= start) {
      return `Ending time (${formatMinutesTo12Hour(end)}) must be after Starting time (${formatMinutesTo12Hour(start)}).`;
    }
    if ((end - start) < MIN_SLOT_DURATION) {
      return `Slot duration (${formatMinutesTo12Hour(start)} – ${formatMinutesTo12Hour(end)}) must be at least ${MIN_SLOT_DURATION} minutes.`;
    }
    if (typeof dayStartMin === 'number' && typeof dayEndMin === 'number' && (start < dayStartMin || end > dayEndMin)) {
      return `${formatMinutesTo12Hour(start)} – ${formatMinutesTo12Hour(end)} is outside daily hours (${formatMinutesTo12Hour(dayStartMin)} – ${formatMinutesTo12Hour(dayEndMin)}).`;
    }
    if (!taskText) {
      return `Work description is missing for ${formatMinutesTo12Hour(start)} – ${formatMinutesTo12Hour(end)}.`;
    }
    return null;
  }

  function getCanonicalVoiceSlotSignature(startMin, endMin, rawTaskText) {
    const cleanStart = typeof startMin === 'number' && !isNaN(startMin) ? startMin : null;
    const cleanEnd = typeof endMin === 'number' && !isNaN(endMin) ? endMin : null;
    const normTask = (typeof rawTaskText === 'string' ? rawTaskText : '').trim().toLowerCase();
    return `${cleanStart}|${cleanEnd}|${normTask}`;
  }

  function getExistingActiveVoiceSlotRanges(dateKey) {
    if (!dateKey || !state.days || !state.days[dateKey]) return [];
    const dayData = state.days[dateKey];
    const ranges = [];
    (dayData.slots || []).forEach((s, idx) => {
      if (!s || isSlotEmpty(s) || s.status === 'CANCELLED') return;
      const effStart = getEffectiveSlotStart(dayData, idx);
      const sStart = typeof effStart === 'number' && !isNaN(effStart) ? effStart : null;
      const sEnd = typeof s.end === 'number' && !isNaN(s.end) ? s.end : null;
      if (sStart !== null && sEnd !== null && sEnd > sStart) {
        const rawTask = (s.taskText || s.text || '').trim();
        ranges.push({
          start: sStart,
          end: sEnd,
          label: rawTask || `Slot ${idx + 1}`,
          sig: getCanonicalVoiceSlotSignature(sStart, sEnd, rawTask),
        });
      }
    });
    return ranges;
  }

  function revalidateVoiceMultiSlotDrafts(drafts, ctx) {
    if (!Array.isArray(drafts)) return;
    const safeCtx = ctx || { dayStartMin: MIN_WORK_TIME, dayEndMin: MAX_WORK_TIME, dateKey: null };
    const existingRanges = getExistingActiveVoiceSlotRanges(safeCtx.dateKey);
    const acceptedTimed = [];

    drafts.forEach((item) => {
      item.issue = validateParsedVoiceSlotItem(item, safeCtx.dayStartMin, safeCtx.dayEndMin);
      if (item.issue) return;

      const batchConflict = acceptedTimed.find((prev) => item.start < prev.end && item.end > prev.start);
      if (batchConflict) {
        item.issue = `${formatMinutesTo12Hour(item.start)} – ${formatMinutesTo12Hour(item.end)} overlaps with ${formatMinutesTo12Hour(batchConflict.start)} – ${formatMinutesTo12Hour(batchConflict.end)}.`;
        return;
      }

      const itemSig = getCanonicalVoiceSlotSignature(item.start, item.end, item.taskText);
      const savedConflict = existingRanges.find(
        (ex) => item.start < ex.end && item.end > ex.start && ex.sig !== itemSig
      );
      if (savedConflict) {
        item.issue = `${formatMinutesTo12Hour(item.start)} – ${formatMinutesTo12Hour(item.end)} overlaps existing saved slot "${savedConflict.label}" (${formatMinutesTo12Hour(savedConflict.start)} – ${formatMinutesTo12Hour(savedConflict.end)}).`;
        return;
      }

      acceptedTimed.push(item);
    });
  }

  function parseSpokenMultiSlots(rawText, dayStartMin, dayEndMin, targetDateKey = null, continuationStartMin = null) {
    const cleanedInput = stripMultiSlotDoneCommand(rawText || '');
    if (!cleanedInput) return [];

    // Preserve line breaks for manual multiline edits while normalizing inline whitespace and Chrome a.m./p.m. periods
    const normalized = cleanedInput
      .replace(/\r\n?/g, '\n')
      .replace(/\b([ap])\.\s*m\.?(?=$|[\s,.;:!?])/gi, '$1m')
      .replace(/[ \t]+/g, ' ')
      .trim();
    const TIME_PART = '(?:(?:early\\s+morning|morning|afternoon|evening|night|noon|காலை|விடியற்காலை|மதியம்|நண்பகல்|மாலை|இரவு|ராத்திரி)\\s+)?(?:\\d{1,2}(?:[:.]\\d{2})?|\\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\\b|(?:^|(?<=\\s))(?:ஒன்று|ஒன்னு|இரண்டு|ரெண்டு|மூன்று|மூணு|நான்கு|நாலு|ஐந்து|அஞ்சு|ஆறு|ஏழு|எட்டு|ஒன்பது|பத்து|பதினொன்று|பன்னிரண்டு)(?=$|\\s))(?:\\s*(?:o\'?clock|oclock|a\\.?\\s*m\\.?|p\\.?\\s*m\\.?|am|pm|மணிக்கு|மணி))?(?!\\s*(?:hours?|hrs?|hr|minutes?|mins?|min|மணி\\s*நேரம்|மணிநேரம்|நிமிடங்கள்?|நிமிடம்|நிமிஷம்)(?=$|[\\s,.;!?\\-]))';
    const START_PREFIX_PART = '(?:\\bfrom\\s+|\\bstart(?:ing)?(?:\\s+time)?(?:\\s+(?:is|at|from))?\\s+|\\bstarts?\\s+(?:at|from)\\s+|முதல்\\s+|இருந்து\\s+)';
    const CONN_PART = '(?:\\s+(?:to|till|until|through|up\\s+to|முதல்|இருந்து)(?:\\s+end(?:ing)?(?:\\s+time)?(?:\\s+(?:at|is))?)?\\s+|[,\\s]+(?:and\\s+)?end(?:ing)?(?:\\s+time)?(?:\\s+(?:at|is))?\\s+|\\s*[-–—]\\s*)';
    const RANGE_RE = new RegExp(`(?:${START_PREFIX_PART})?(${TIME_PART})${CONN_PART}(${TIME_PART})(?:\\s*வரை)?`, 'gi');
    const SINGLE_TIME_START_RE = new RegExp(`^(${TIME_PART})(?:\\s|$)`, 'i');

    const DUR_WORDS_NUM = {
      one: 1, a: 1, an: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
      seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
      fifteen: 15, twenty: 20, thirty: 30, forty: 40, 'forty-five': 45, fifty: 50, sixty: 60, ninety: 90,
      'ஒரு': 1, 'ஒன்று': 1, 'ஒன்னு': 1, 'இரண்டு': 2, 'ரெண்டு': 2, 'மூன்று': 3, 'மூணு': 3,
      'நான்கு': 4, 'நாலு': 4, 'ஐந்து': 5, 'அஞ்சு': 5, 'பத்து': 10, 'பதினைந்து': 15, 'இருபது': 20, 'முப்பது': 30,
    };
    const DUR_NUM_TOKEN = `(?:\\d+(?:\\.\\d+)?|forty-five|${Object.keys(DUR_WORDS_NUM).join('|')})`;
    const DUR_UNIT_TOKEN = '(?:hours?|hrs?|hr|minutes?|mins?|min|மணி\\s*நேரம்|மணிநேரம்|நிமிடங்கள்?|நிமிடம்|நிமிஷம்)';
    const REL_LEAD_RE = '(?:(?:\\b(?:next|after\\s+that|from\\s+now|same\\s+time|then|and\\s+then|for\\s+another|another|continu(?:e|ing)\\s+for|plus|for)\\b|அடுத்த|இப்போதிலிருந்து|இப்போதிருந்து|அதன்\\s*பிறகு|அதற்குப்\\s*பிறகு|பிறகு)[\\s,:-]*)*';
    const REL_COMPOUND_RE = new RegExp(
      `(?:^|[\\s,;:-])${REL_LEAD_RE}(?:` +
        `(ஒன்றரை\\s*மணி(?:\\s*நேரம்)?|இரண்டரை\\s*மணி(?:\\s*நேரம்)?|முக்கால்\\s*மணி(?:\\s*நேரம்)?|அரை\\s*மணி(?:\\s*நேரம்)?|கால்\\s*மணி(?:\\s*நேரம்)?|half\\s*(?:an?\\s*)?(?:hour|hr)|quarter\\s*(?:of\\s*an?\\s*)?(?:hour|hr)|one\\s+and\\s+a\\s+half\\s*(?:hours?|hrs?))` +
        `|(${DUR_NUM_TOKEN})\\s*(?:hours?|hrs?|hr|மணி\\s*நேரம்|மணிநேரம்)(?:\\s*(?:and\\s*)?(${DUR_NUM_TOKEN})\\s*(?:minutes?|mins?|min|நிமிடங்கள்?|நிமிடம்|நிமிஷம்))?` +
        `|(${DUR_NUM_TOKEN})\\s*(minutes?|mins?|min|நிமிடங்கள்?|நிமிடம்|நிமிஷம்)` +
      `)(?=$|[\\s,.;!?\\-])`,
      'i'
    );

    const parseDurNum = (tok) => {
      if (!tok || typeof tok !== 'string') return NaN;
      const t = tok.toLowerCase().trim();
      if (Object.prototype.hasOwnProperty.call(DUR_WORDS_NUM, t)) return DUR_WORDS_NUM[t];
      return parseFloat(t);
    };

    const isSchedulePreambleText = (txt) => {
      const cleaned = cleanSpokenSlotTaskText(txt);
      if (!cleaned) return true;
      return /^(?:my\s+(?:work|day|schedule|plan|shift)\s+starts?\s*(?:at|from)?|today\s+(?:my\s+(?:work|day)\s+)?starts?\s*(?:at|from)?|i\s+(?:will\s+)?start(?:\s+my\s+work)?\s*(?:at|from)?|let'?s\s+start\s*(?:at|from)?)$/i.test(cleaned);
    };

    const extractRelativeDuration = (seg) => {
      const m = seg.match(REL_COMPOUND_RE);
      if (!m) return null;

      let mins = 0;
      if (m[1]) {
        const phr = m[1].toLowerCase();
        if (/ஒன்றரை|one\s+and\s+a\s+half/.test(phr)) mins = 90;
        else if (/இரண்டரை/.test(phr)) mins = 150;
        else if (/முக்கால்/.test(phr)) mins = 45;
        else if (/half|அரை/.test(phr)) mins = 30;
        else if (/quarter|கால்/.test(phr)) mins = 15;
      } else if (m[2]) {
        const hrs = parseDurNum(m[2]);
        const extraMins = m[3] ? parseDurNum(m[3]) : 0;
        if (Number.isFinite(hrs) && hrs > 0) {
          mins = Math.round(hrs * 60) + (Number.isFinite(extraMins) && extraMins > 0 ? Math.round(extraMins) : 0);
        }
      } else if (m[4]) {
        const val = parseDurNum(m[4]);
        if (Number.isFinite(val) && val > 0) mins = Math.round(val);
      }

      if (!mins || mins <= 0 || mins > 720) return null;
      const before = seg.slice(0, m.index).trim();
      const after = seg.slice(m.index + m[0].length).trim();
      let remainder = '';
      let trailingClauses = [];

      // Preserve "<dur> break and my work is continue" as one task when duration leads;
      // split "<task> <dur> and <follow-up>" into separate task clauses when task precedes duration.
      if (before && after && /^(?:and|&)\s+(.+)$/i.test(after)) {
        const followText = after.replace(/^(?:and|&)\s+/i, '').trim();
        remainder = before;
        if (followText) trailingClauses.push(followText);
      } else {
        remainder = [before, after].filter(Boolean).join(' ');
      }
      return { durationMinutes: mins, remainder, trailingClauses };
    };

    const splitIntoSlotClauses = (text) => {
      const prepared = text
        .replace(/[\r\n;]+/g, '\n')
        .replace(/(?<!\d)\.(?=\s|$)|(?<=\d)\.(?=\s+(?![0-5]\d\b))/g, '\n')
        .replace(/(?:[,\s]*)\bcreate\s+this\s+slot\b(?:[,\s]*)/gi, '\n')
        .replace(/(?:[,\s]*)\b(?:(?:move\s+to|go\s+to|for|in|on)\s+)?(?:the\s+)?(?:first|second|third|fourth|fifth|next|\d+(?:st|nd|rd|th)?)\s+slot\b(?:[,\s:]*)/gi, '\n')
        .replace(/(?:[,\s]*)\bslot\s*\d+\b(?:[,\s:]*)/gi, '\n')
        // Keep compound cues together ("Then next...", "And then...", "After that...") on a single clause line
        .replace(/(?:,|\s)+\b((?:and\s+)?then\s+(?:next|after\s+that|from\s+now|same\s+time)|after\s+that(?:\s+next)?|and\s+then|from\s+now|same\s+time)\b/gi, '\n$1')
        .replace(/(?:,|\s)+(அதன்\s*பிறகு|அதற்குப்\s*பிறகு|இப்போதிலிருந்து|இப்போதிருந்து|பிறகு)/gi, '\n$1')
        // Split standalone "then" (not already at line start or before "next")
        .replace(/(?:,|\s)+\bthen\b(?!\s+(?:next|after\s+that|from\s+now|same\s+time)\b)/gi, '\nthen')
        // Split "next <duration>" only when not preceded by "then"/"after that"/"from now"/"same time"
        .replace(new RegExp(`(?<!\\bthen\\s+)(?<!\\bfrom\\s+now[,\\s]*)(?<!\\bsame\\s+time[,\\s]*)(?<!\\bafter\\s+that[,\\s]*)(?:,|\\s)+(?:\\bnext|அடுத்த)(?=\\s+(?:another\\s+)?${DUR_NUM_TOKEN}\\s*${DUR_UNIT_TOKEN}(?=$|[\\s,.;!?\\-])|\\s+(?:half|quarter|அரை|கால்|முக்கால்|ஒன்றரை))`, 'gi'), '\nnext');

      const rawLines = prepared
        .split('\n')
        .map((c) => c.trim())
        .filter(Boolean);

      // Expand comma-separated sub-clauses when the trailing side introduces another timed/duration slot or distinct follow-up
      const out = [];
      rawLines.forEach((line) => {
        const commaParts = line.split(/\s*,\s*/).map(p => p.trim()).filter(Boolean);
        if (commaParts.length <= 1) {
          out.push(line);
          return;
        }
        let acc = commaParts[0];
        for (let i = 1; i < commaParts.length; i++) {
          const part = commaParts[i];
          const accHasExplicitRange = Boolean(acc.match(RANGE_RE));
          const partHasExplicitRange = Boolean(part.match(RANGE_RE));
          const partStartsSeqCue = /^(?:next|then|and\s+then|after\s+that|from\s+now|same\s+time)\b|அடுத்த|அதன்\s*பிறகு|அதற்குப்\s*பிறகு|பிறகு/i.test(part);
          const partRelDur = extractRelativeDuration(part);
          const partIsBareDurationModifier = Boolean(
            partRelDur &&
            !partHasExplicitRange &&
            !partStartsSeqCue &&
            accHasExplicitRange &&
            !cleanSpokenSlotTaskText(partRelDur.remainder)
          );
          const prevHasTimeOrDur = Boolean(accHasExplicitRange || extractRelativeDuration(acc) || (effectiveContStart !== null && hasSingleExplicitClockToken(acc)));
          const partHasTimeOrDur = Boolean(partHasExplicitRange || (partRelDur && !partIsBareDurationModifier) || partStartsSeqCue || (effectiveContStart !== null && hasSingleExplicitClockToken(part)));
          if (prevHasTimeOrDur && partHasTimeOrDur) {
            out.push(acc);
            acc = part;
          } else {
            acc = `${acc}, ${part}`;
          }
        }
        if (acc) out.push(acc);
      });
      return out;
    };

    const resolvedDateKey = targetDateKey || (typeof voiceMultiSlotContext !== 'undefined' && voiceMultiSlotContext ? voiceMultiSlotContext.dateKey : null);
    const todayKey = getLocalDateKey(new Date());
    const isTodayTarget = !resolvedDateKey || resolvedDateKey === todayKey;
    const defaultDayStart = typeof dayStartMin === 'number' && !isNaN(dayStartMin) ? dayStartMin : 540;
    const defaultDayEnd = typeof dayEndMin === 'number' && !isNaN(dayEndMin) ? dayEndMin : 1440;
    const effectiveContStart = (typeof continuationStartMin === 'number' && !isNaN(continuationStartMin))
      ? continuationStartMin
      : (typeof voiceMultiSlotContext !== 'undefined' &&
         voiceMultiSlotContext &&
         (!resolvedDateKey || voiceMultiSlotContext.dateKey === resolvedDateKey) &&
         typeof voiceMultiSlotContext.continuationStartMin === 'number' &&
         !isNaN(voiceMultiSlotContext.continuationStartMin)
        ? voiceMultiSlotContext.continuationStartMin
        : null);
    const dateAwareBaseAnchor = () => (
      effectiveContStart !== null
        ? effectiveContStart
        : (typeof dayStartMin === 'number' && !isNaN(dayStartMin)
            ? dayStartMin
            : (isTodayTarget ? getDeviceCurrentMinutes() : defaultDayStart))
    );
    const findAvailableVoiceGapForDuration = (durationMinutes, extraOccupied = []) => {
      const savedRanges = resolvedDateKey && typeof getExistingActiveVoiceSlotRanges === 'function'
        ? getExistingActiveVoiceSlotRanges(resolvedDateKey)
        : [];
      const occupied = [...savedRanges, ...extraOccupied]
        .filter((r) => r && typeof r.start === 'number' && typeof r.end === 'number' && r.end > r.start)
        .map((r) => ({ start: r.start, end: r.end }))
        .sort((a, b) => a.start - b.start || a.end - b.end);
      let scanCursor = defaultDayStart;
      for (const r of occupied) {
        if (r.end <= scanCursor) continue;
        if (r.start - scanCursor >= durationMinutes) {
          return scanCursor;
        }
        if (r.end > scanCursor) {
          scanCursor = r.end;
        }
      }
      if (defaultDayEnd - scanCursor >= durationMinutes) {
        return scanCursor;
      }
      return scanCursor;
    };

    const hasSingleExplicitClockToken = (chunk) => {
      if (!chunk || typeof chunk !== 'string') return false;
      const re = new RegExp(`(?:\\b(?:from|at|till|until|to|by|start(?:ing)?(?:\\s+time)?(?:\\s+(?:is|at|from))?|end(?:ing)?(?:\\s+time)?(?:\\s+(?:is|at))?)\\s+)?(${TIME_PART})`, 'gi');
      for (const m of chunk.matchAll(re)) {
        const hasCue = /[:.]|\b(?:am|pm|a\.?\s*m\.?|p\.?\s*m\.?|o'?clock|oclock|morning|afternoon|evening|night|noon|from|at|till|until|to|by|start|end)\b|காலை|விடியற்காலை|மதியம்|நண்பகல்|மாலை|இரவு|ராத்திரி|மணி|வரை/i.test(m[0]);
        if (hasCue && parseSingleSpokenTime((m[1] || '').trim())) return true;
      }
      return false;
    };

    const items = [];
    let relCursorMin = effectiveContStart;
    let pendingAnchorCurrent = false;

    const parseSingleClauseSegment = (seg) => {
      const isFromNow = /\bfrom\s+now\b|இப்போதிலிருந்து|இப்போதிருந்து/i.test(seg) || pendingAnchorCurrent;
      const isSameTime = /\bsame\s+time\b/i.test(seg);
      const isSequentialCue = /\b(?:after\s+that|then|and\s+then)\b|அதன்\s*பிறகு|அதற்குப்\s*பிறகு|பிறகு/i.test(seg);

      const relDur = extractRelativeDuration(seg);
      if (relDur) {
        pendingAnchorCurrent = false;
        const baseNowOrDay = dateAwareBaseAnchor();
        let startMin;
        if (isSameTime || isFromNow) {
          const nowOrDay = isTodayTarget ? getDeviceCurrentMinutes() : baseNowOrDay;
          startMin = relCursorMin !== null ? Math.max(nowOrDay, relCursorMin) : nowOrDay;
        } else if (isSequentialCue && items.length > 0 && relCursorMin !== null) {
          startMin = relCursorMin;
        } else if (items.length === 0 && effectiveContStart !== null) {
          startMin = findAvailableVoiceGapForDuration(relDur.durationMinutes, items);
        } else if (isSequentialCue || relCursorMin !== null) {
          startMin = relCursorMin !== null ? relCursorMin : baseNowOrDay;
        } else {
          startMin = baseNowOrDay;
        }
        const endMin = startMin + relDur.durationMinutes;
        relCursorMin = endMin;

        const taskText = cleanSpokenSlotTaskText(relDur.remainder);
        const item = { start: startMin, end: endMin, taskText, issue: null };
        item.issue = validateParsedVoiceSlotItem(item, dayStartMin, dayEndMin);
        const list = [item];
        if (Array.isArray(relDur.trailingClauses)) {
          relDur.trailingClauses.forEach((extraSeg) => {
            const subItems = parseSingleClauseSegment(extraSeg);
            if (Array.isArray(subItems)) {
              subItems.forEach((si) => list.push(si));
            }
          });
        }
        return list;
      }

      if ((isFromNow || isSameTime) && !cleanSpokenSlotTaskText(seg)) {
        pendingAnchorCurrent = true;
        return [];
      }
      pendingAnchorCurrent = false;

      const explicitClockTokenRe = new RegExp(
        `(?:\\b(?:from|at|till|until|to|by|start(?:ing)?(?:\\s+time)?(?:\\s+(?:is|at|from))?|end(?:ing)?(?:\\s+time)?(?:\\s+(?:is|at))?)\\s+)?(${TIME_PART})`,
        'gi'
      );
      const clockHits = [];
      for (const cm of seg.matchAll(explicitClockTokenRe)) {
        const rawTok = (cm[1] || '').trim();
        const hasTimeCue = /[:.]|\b(?:am|pm|a\.?\s*m\.?|p\.?\s*m\.?|o'?clock|oclock|morning|afternoon|evening|night|noon|from|at|till|until|to|by|start|end)\b|காலை|விடியற்காலை|மதியம்|நண்பகல்|மாலை|இரவு|ராத்திரி|மணி|வரை/i.test(cm[0]);
        if (hasTimeCue && parseSingleSpokenTime(rawTok)) {
          clockHits.push({ full: cm[0], raw: rawTok, index: cm.index, endIndex: cm.index + cm[0].length });
        }
      }
      if (clockHits.length >= 2) {
        const hintCursor = relCursorMin !== null ? relCursorMin : defaultDayStart;
        const resolved = resolveSpokenRangeInDayWindow(clockHits[0].raw, clockHits[1].raw, dayStartMin, dayEndMin, hintCursor);
        if (resolved && resolved.end > resolved.start) {
          relCursorMin = resolved.end;
          const remainderTask = `${seg.slice(0, clockHits[0].index)} ${seg.slice(clockHits[0].endIndex, clockHits[1].index)} ${seg.slice(clockHits[1].endIndex)}`;
          const taskText = cleanSpokenSlotTaskText(remainderTask);
          const item = { start: resolved.start, end: resolved.end, taskText, issue: null };
          item.issue = validateParsedVoiceSlotItem(item, dayStartMin, dayEndMin);
          return [item];
        }
      }

      const preferredHit = clockHits.length === 1
        ? clockHits[0]
        : (() => {
            const mSingle = seg.match(new RegExp(`(${TIME_PART})`, 'i'));
            return mSingle
              ? { full: mSingle[0], raw: mSingle[1], index: mSingle.index, endIndex: mSingle.index + mSingle[0].length }
              : null;
          })();

      let startMin = null;
      let endMin = null;
      let remainder = seg;
      if (preferredHit) {
        const parsedSingle = parseSingleSpokenTime(preferredHit.raw);
        if (parsedSingle) {
          const prefixBeforeHit = `${seg.slice(0, preferredHit.index)} ${preferredHit.full.slice(0, Math.max(0, preferredHit.full.toLowerCase().indexOf(preferredHit.raw.toLowerCase())))}`;
          const isExplicitStartOnly = /\b(?:from|start(?:ing)?(?:\s+time)?(?:\s+(?:is|at|from))?|starts?\s+(?:at|from))\s*$/i.test(prefixBeforeHit) || /(?:^|\s)(?:முதல்|இருந்து)\s*$/i.test(prefixBeforeHit);

          if (relCursorMin !== null && !isExplicitStartOnly) {
            let endCandidate = parsedSingle.totalMinutes;
            if (!hasExplicitSpokenPeriod(preferredHit.raw) && endCandidate <= relCursorMin) {
              const toggled = toggleHalfDayMinutes(endCandidate);
              if (toggled > relCursorMin && toggled <= 1439) {
                endCandidate = toggled;
              }
            }
            startMin = relCursorMin;
            endMin = endCandidate;
            if (endMin > startMin) {
              relCursorMin = endMin;
            }
          } else {
            startMin = parsedSingle.totalMinutes;
          }
          remainder = `${seg.slice(0, preferredHit.index)} ${seg.slice(preferredHit.endIndex)}`;
        }
      }
      const taskText = cleanSpokenSlotTaskText(remainder);
      if (startMin === null && endMin === null && !taskText) {
        return [];
      }
      const item = { start: startMin, end: endMin, taskText, issue: null };
      item.issue = validateParsedVoiceSlotItem(item, dayStartMin, dayEndMin);
      return [item];
    };

    const assignGapSidesForClause = (gapHasText, rangeCount) => {
      // Exact 2-state DP over i = 0..rangeCount-1 choosing Left (gap i) or Right (gap i+1)
      // without adjacent ranges colliding on the same gap.
      let dp = [
        { score: 0, rightBias: 0, choices: [] },
        null,
      ];
      for (let i = 0; i < rangeCount; i++) {
        const nextDp = [null, null];
        const tryTransition = (fromState, chooseRight) => {
          const cur = dp[fromState];
          if (!cur) return;
          const gapIdx = chooseRight ? i + 1 : i;
          const gain = gapHasText[gapIdx] ? 1 : 0;
          const cand = {
            score: cur.score + gain,
            rightBias: cur.rightBias + (chooseRight ? 1 : 0),
            choices: cur.choices.concat(chooseRight ? 'R' : 'L'),
          };
          const toState = chooseRight ? 1 : 0;
          const prevBest = nextDp[toState];
          if (
            !prevBest ||
            cand.score > prevBest.score ||
            (cand.score === prevBest.score && cand.rightBias > prevBest.rightBias)
          ) {
            nextDp[toState] = cand;
          }
        };
        tryTransition(0, false);
        tryTransition(0, true);
        tryTransition(1, true);
        dp = nextDp;
      }
      if (!dp[0] && !dp[1]) return new Array(rangeCount).fill('R');
      if (!dp[0]) return dp[1].choices;
      if (!dp[1]) return dp[0].choices;
      if (dp[1].score > dp[0].score || (dp[1].score === dp[0].score && dp[1].rightBias > dp[0].rightBias)) {
        return dp[1].choices;
      }
      return dp[0].choices;
    };

    const clauses = splitIntoSlotClauses(normalized);
    clauses.forEach((clause) => {
      const matches = [];
      for (const m of clause.matchAll(RANGE_RE)) {
        const sPart = (m[1] || '').trim();
        const ePart = (m[2] || '').trim();
        if (parseSingleSpokenTime(sPart) && parseSingleSpokenTime(ePart)) {
          matches.push({
            index: m.index,
            length: m[0].length,
            endIndex: m.index + m[0].length,
            startRaw: sPart,
            endRaw: ePart,
          });
        }
      }

      if (matches.length > 0) {
        pendingAnchorCurrent = false;
        const rawGaps = [];
        for (let g = 0; g <= matches.length; g++) {
          const gStart = g === 0 ? 0 : matches[g - 1].endIndex;
          const gEnd = g < matches.length ? matches[g].index : clause.length;
          rawGaps.push(clause.slice(gStart, gEnd));
        }
        const gapHasText = rawGaps.map((g, gIdx) => {
          if (gIdx === 0 && isSchedulePreambleText(g)) return false;
          return Boolean(cleanSpokenSlotTaskText(g));
        });
        const sideChoices = assignGapSidesForClause(gapHasText, matches.length);

        const resolvedRanges = matches.map((m) => {
          const hintCursor = relCursorMin !== null ? relCursorMin : defaultDayStart;
          const resolved = resolveSpokenRangeInDayWindow(m.startRaw, m.endRaw, dayStartMin, dayEndMin, hintCursor);
          const startMin = resolved ? resolved.start : null;
          const endMin = resolved ? resolved.end : null;
          if (endMin !== null) {
            relCursorMin = endMin;
          }
          return { startMin, endMin };
        });

        matches.forEach((m, idx) => {
          const takeRight = sideChoices[idx] === 'R';
          let taskRaw = '';
          let extraClauses = [];

          if (!takeRight) {
            taskRaw = rawGaps[idx];
          } else {
            const fullSlice = rawGaps[idx + 1];
            const parts = fullSlice.split(/\n/);
            const firstSentenceHasRange = cleanSpokenSlotTaskText(parts[0] || '') === '';
            const splitAt = parts.findIndex((p, pIdx) => {
              const cleanedP = (p || '').trim();
              if (!cleanedP) return false;
              if (pIdx === 0 && !firstSentenceHasRange && !fullSlice.trim().startsWith('.')) return false;
              const stm = cleanedP.match(SINGLE_TIME_START_RE);
              return Boolean((stm && parseSingleSpokenTime(stm[1])) || extractRelativeDuration(cleanedP));
            });
            if (splitAt !== -1) {
              taskRaw = parts.slice(0, splitAt).join(' ');
              extraClauses = parts.slice(splitAt).map((p) => p.trim()).filter(Boolean);
            } else {
              taskRaw = fullSlice;
            }
          }

          let taskText = cleanSpokenSlotTaskText(taskRaw);
          if (taskText && /\bbreak\b|\blunch\b|\brest\b|இடைவேளை|உணவு/i.test(taskText)) {
            const embeddedBreakDur = extractRelativeDuration(taskText);
            if (embeddedBreakDur && embeddedBreakDur.durationMinutes && !new RegExp(`\\b${embeddedBreakDur.durationMinutes}\\b`).test(taskText)) {
              taskText = `${taskText} (${embeddedBreakDur.durationMinutes} min)`;
            }
          }
          const item = {
            start: resolvedRanges[idx].startMin,
            end: resolvedRanges[idx].endMin,
            taskText,
            issue: null,
          };
          item.issue = validateParsedVoiceSlotItem(item, dayStartMin, dayEndMin);
          items.push(item);

          extraClauses.forEach((cl) => {
            const extraItems = parseSingleClauseSegment(cl);
            if (Array.isArray(extraItems)) extraItems.forEach(ei => items.push(ei));
          });
        });
        return;
      }

      const parsedSingles = parseSingleClauseSegment(clause);
      if (Array.isArray(parsedSingles)) parsedSingles.forEach(ps => items.push(ps));
    });

    // Deduplicate exact identical slots within the spoken batch
    const seen = new Set();
    const unique = [];
    items.forEach((it) => {
      const key = `${it.start}|${it.end}|${(it.taskText || '').toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      unique.push(it);
    });

    // Display timed slots in chronological order while preserving relative order of untimed clarification items
    unique.sort((a, b) => {
      const aHasStart = typeof a.start === 'number' && !isNaN(a.start);
      const bHasStart = typeof b.start === 'number' && !isNaN(b.start);
      if (aHasStart && bHasStart) {
        if (a.start !== b.start) return a.start - b.start;
        const aEnd = typeof a.end === 'number' && !isNaN(a.end) ? a.end : a.start;
        const bEnd = typeof b.end === 'number' && !isNaN(b.end) ? b.end : b.start;
        return aEnd - bEnd;
      }
      if (aHasStart !== bHasStart) return aHasStart ? -1 : 1;
      return 0;
    });

    // Flag overlaps within the parsed batch and against existing saved slots for resolvedDateKey
    revalidateVoiceMultiSlotDrafts(unique, {
      dayStartMin,
      dayEndMin,
      dateKey: resolvedDateKey,
    });

    return unique;
  }

  function getActiveVoiceSlotAnchor(ctxOverride = null) {
    const ctx = ctxOverride || voiceMultiSlotContext;
    let maxPendingEnd = null;
    if (Array.isArray(voiceMultiSlotPendingDrafts)) {
      voiceMultiSlotPendingDrafts.forEach((it) => {
        if (it && typeof it.end === 'number' && !isNaN(it.end)) {
          if (maxPendingEnd === null || it.end > maxPendingEnd) {
            maxPendingEnd = it.end;
          }
        }
      });
    }
    if (maxPendingEnd !== null) return maxPendingEnd;
    if (ctx && typeof ctx.continuationStartMin === 'number' && !isNaN(ctx.continuationStartMin)) {
      return ctx.continuationStartMin;
    }
    return null;
  }

  function syncVoiceMultiSlotDrafts() {
    voiceMultiSlotDrafts = [...voiceMultiSlotPendingDrafts, ...voiceMultiSlotCurrentDrafts].sort(
      (a, b) => (typeof a.start === 'number' ? a.start : Infinity) - (typeof b.start === 'number' ? b.start : Infinity)
    );
  }

  function updateVoiceMultiSlotHeaderInfo() {
    const ctx = voiceMultiSlotContext;
    if (!ctx) return;
    const dateDisplay = formatFullDisplayDate(parseLocalDateKey(ctx.dateKey));
    const startStr = formatMinutesTo12Hour(ctx.dayStartMin);
    const endStr = formatMinutesTo12Hour(ctx.dayEndMin);
    const nextAnchor = getActiveVoiceSlotAnchor(ctx);
    const hasAnchor = typeof nextAnchor === 'number' && !isNaN(nextAnchor);
    const anchorStr = hasAnchor ? formatMinutesTo12Hour(nextAnchor) : startStr;

    if (voiceMultiSlotDayInfo) {
      voiceMultiSlotDayInfo.textContent = hasAnchor
        ? `${dateDisplay} · Next Slot Starts: ${anchorStr} (Daily Window: ${startStr} – ${endStr})`
        : `${dateDisplay} · Daily Window: ${startStr} – ${endStr}`;
    }
    if (voiceMultiSlotPrompt) {
      if (hasAnchor && nextAnchor < ctx.dayEndMin) {
        const prefix = voiceMultiSlotPendingDrafts.length > 0
          ? `${voiceMultiSlotPendingDrafts.length} pending slot${voiceMultiSlotPendingDrafts.length === 1 ? '' : 's'} ready. Continuing from ${anchorStr}.`
          : `Continuing from ${anchorStr}.`;
        voiceMultiSlotPrompt.textContent = `${prefix} Speak your next task and ending time (or speak multiple slots continuously). Say "Done" or click Finish Creating Slots.`;
      } else if (hasAnchor && nextAnchor >= ctx.dayEndMin) {
        voiceMultiSlotPrompt.textContent = voiceMultiSlotPendingDrafts.length > 0
          ? `Your ending time is ${endStr}. Say "Done" to create all slots.`
          : `Schedule has reached the daily ending time (${endStr}). You can still review or enter a valid slot within ${startStr} – ${endStr}.`;
      } else {
        voiceMultiSlotPrompt.textContent = 'Speak your daily tasks continuously with starting and ending times (or one slot at a time and say "Done"). When ending time is reached, say "Done" to create all slots.';
      }
    }
  }

  function updateCreateAllSlotsButtonState() {
    const ctx = voiceMultiSlotContext || { dayStartMin: MIN_WORK_TIME, dayEndMin: MAX_WORK_TIME };
    revalidateVoiceMultiSlotDrafts(voiceMultiSlotDrafts, ctx);

    if (voiceMultiSlotCount) {
      voiceMultiSlotCount.textContent = String(voiceMultiSlotDrafts.length);
    }

    const issueItems = voiceMultiSlotDrafts.filter(it => Boolean(it.issue));
    if (voiceMultiSlotClarification) {
      if (issueItems.length > 0) {
        voiceMultiSlotClarification.textContent = `Clarification needed: ${issueItems[0].issue} You can speak the details or type directly below.`;
        voiceMultiSlotClarification.style.display = 'block';
      } else {
        voiceMultiSlotClarification.textContent = '';
        voiceMultiSlotClarification.style.display = 'none';
      }
    }

    const orderedValidDrafts = (issueItems.length === 0 && voiceMultiSlotDrafts.length > 0)
      ? [...voiceMultiSlotDrafts].sort((a, b) => a.start - b.start)
      : [];
    const finalValidSlot = orderedValidDrafts.length > 0 ? orderedValidDrafts[orderedValidDrafts.length - 1] : null;
    const reachedDailyEndTime = Boolean(
      finalValidSlot &&
      typeof ctx.dayEndMin === 'number' &&
      finalValidSlot.end === ctx.dayEndMin &&
      !voiceMultiSlotSaving
    );

    if (voiceMultiSlotEndConfirmBox) {
      if (reachedDailyEndTime) {
        const formattedEnd = escapeHtml(formatMinutesTo12Hour(ctx.dayEndMin));
        voiceMultiSlotEndConfirmBox.innerHTML = `
          <div style="font-weight: 800; margin-bottom: 4px;">Daily ending time reached</div>
          <div style="font-weight: 500; margin-bottom: 6px;">Your ending time is ${formattedEnd}. Say "Done" to create all slots.</div>
          <div style="font-weight: 800; margin-bottom: 2px;">Ready to create all your slots?</div>
          <div style="font-weight: 500; font-size: 0.85rem;">Say "Done" or click Finish Creating Slots to save.</div>
        `;
        voiceMultiSlotEndConfirmBox.style.display = 'block';
      } else {
        voiceMultiSlotEndingAnnouncedKey = null;
        voiceMultiSlotEndConfirmBox.innerHTML = '';
        voiceMultiSlotEndConfirmBox.style.display = 'none';
      }
    } else if (!reachedDailyEndTime) {
      voiceMultiSlotEndingAnnouncedKey = null;
    }

    const hasCompletedInput = voiceMultiSlotDrafts.length > 0 && issueItems.length === 0;

    if (!hasCompletedInput || voiceMultiSlotSaving) {
      hideVoiceMultiSlotFinalConfirm();
    }

    if (voiceMultiSlotSaveBtn) {
      voiceMultiSlotSaveBtn.style.display = voiceMultiSlotDrafts.length > 0 ? 'inline-flex' : 'none';
      voiceMultiSlotSaveBtn.disabled = !hasCompletedInput || voiceMultiSlotSaving || voiceMultiSlotAwaitingFinalOk;
      voiceMultiSlotSaveBtn.textContent = voiceMultiSlotSaving ? 'Saving Slots…' : 'Finish Creating Slots';
    }
  }

  function refreshVoiceMultiSlotRowVisualsInPlace() {
    hideVoiceMultiSlotFinalConfirm();
    updateCreateAllSlotsButtonState();
    if (!voiceMultiSlotPreviewList) return;
    Array.from(voiceMultiSlotPreviewList.children).forEach((childRow) => {
      if (typeof childRow._syncIssueVisual === 'function') {
        childRow._syncIssueVisual();
      }
    });
  }

  function renderVoiceMultiSlotPreview() {
    if (!voiceMultiSlotPreviewList) return;
    const ctx = voiceMultiSlotContext || { dayStartMin: MIN_WORK_TIME, dayEndMin: MAX_WORK_TIME };

    updateCreateAllSlotsButtonState();

    voiceMultiSlotPreviewList.innerHTML = '';
    if (voiceMultiSlotDrafts.length === 0) {
      const emptyHint = document.createElement('p');
      emptyHint.className = 'task-search-empty-hint';
      emptyHint.textContent = 'Spoken or typed slots will appear here for review before saving.';
      voiceMultiSlotPreviewList.appendChild(emptyHint);
      return;
    }

    voiceMultiSlotDrafts.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = 'voice-slot-picker-btn';
      row.style.cursor = 'default';
      if (item.issue) {
        row.style.borderColor = '#ef4444';
        row.style.background = '#fef2f2';
      }

      const topBar = document.createElement('div');
      topBar.style.cssText = 'display: grid; grid-template-columns: 1fr 1fr auto; gap: 8px; width: 100%; align-items: center;';

      const startField = document.createElement('input');
      startField.type = 'text';
      startField.className = 'time-input';
      startField.style.cssText = 'padding: 6px 8px; min-height: 34px; font-size: 0.85rem; margin: 0;';
      startField.placeholder = 'Start (e.g. 10:00 AM)';
      startField.value = item.start !== null ? formatMinutesTo12Hour(item.start) : '';
      startField.setAttribute('aria-label', `Slot ${idx + 1} Starting Time`);
      startField.addEventListener('change', () => {
        const parsed = parseFlexibleTime(startField.value);
        if (!parsed.error && parsed.minutes !== null) {
          item.start = parsed.minutes;
          startField.value = formatMinutesTo12Hour(parsed.minutes);
        } else {
          const sp = parseSingleSpokenTime(startField.value);
          item.start = sp ? sp.totalMinutes : null;
        }
        refreshVoiceMultiSlotRowVisualsInPlace();
      });

      const endField = document.createElement('input');
      endField.type = 'text';
      endField.className = 'time-input';
      endField.style.cssText = 'padding: 6px 8px; min-height: 34px; font-size: 0.85rem; margin: 0;';
      endField.placeholder = 'End (e.g. 11:00 AM)';
      endField.value = item.end !== null ? formatMinutesTo12Hour(item.end) : '';
      endField.setAttribute('aria-label', `Slot ${idx + 1} Ending Time`);
      endField.addEventListener('change', () => {
        const parsed = parseFlexibleTime(endField.value);
        if (!parsed.error && parsed.minutes !== null) {
          item.end = parsed.minutes;
          endField.value = formatMinutesTo12Hour(parsed.minutes);
        } else {
          const sp = parseSingleSpokenTime(endField.value);
          item.end = sp ? sp.totalMinutes : null;
        }
        refreshVoiceMultiSlotRowVisualsInPlace();
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'calendar-close-btn';
      removeBtn.textContent = '×';
      removeBtn.setAttribute('aria-label', `Remove slot ${idx + 1}`);
      removeBtn.style.cssText = 'padding: 2px 8px; font-size: 1.1rem;';
      removeBtn.addEventListener('click', () => {
        hideVoiceMultiSlotFinalConfirm();
        if (idx < voiceMultiSlotPendingDrafts.length) {
          voiceMultiSlotPendingDrafts.splice(idx, 1);
        } else {
          voiceMultiSlotCurrentDrafts.splice(idx - voiceMultiSlotPendingDrafts.length, 1);
          if (voiceMultiSlotCurrentDrafts.length === 0) {
            voiceMultiSlotBaseTranscript = '';
            if (voiceMultiSlotTranscript) voiceMultiSlotTranscript.value = '';
          }
        }
        syncVoiceMultiSlotDrafts();
        updateVoiceMultiSlotHeaderInfo();
        renderVoiceMultiSlotPreview();
      });

      topBar.appendChild(startField);
      topBar.appendChild(endField);
      topBar.appendChild(removeBtn);

      const taskField = document.createElement('input');
      taskField.type = 'text';
      taskField.className = 'time-input';
      taskField.style.cssText = 'padding: 6px 8px; min-height: 36px; font-size: 0.9rem; width: 100%; box-sizing: border-box; margin-top: 6px;';
      taskField.placeholder = 'Enter work description…';
      taskField.value = item.taskText || '';
      taskField.setAttribute('aria-label', `Slot ${idx + 1} Work Description`);
      let errP = null;
      row._syncIssueVisual = () => {
        if (item.issue) {
          row.style.borderColor = '#ef4444';
          row.style.background = '#fef2f2';
          if (errP) {
            errP.textContent = item.issue;
            errP.style.display = 'block';
          }
        } else {
          row.style.borderColor = '';
          row.style.background = '';
          if (errP) {
            errP.textContent = '';
            errP.style.display = 'none';
          }
        }
      };

      taskField.addEventListener('input', () => {
        item.taskText = taskField.value;
        refreshVoiceMultiSlotRowVisualsInPlace();
      });

      row.appendChild(topBar);
      row.appendChild(taskField);

      errP = document.createElement('div');
      errP.style.cssText = 'font-size: 0.78rem; color: #dc2626; font-weight: 600; margin-top: 4px;';
      if (item.issue) {
        errP.textContent = item.issue;
      } else {
        errP.style.display = 'none';
      }
      row.appendChild(errP);

      voiceMultiSlotPreviewList.appendChild(row);
    });
  }

  function updateVoiceMultiSlotListeningUI(isListening) {
    if (voiceMultiSlotDot) {
      voiceMultiSlotDot.style.display = isListening ? 'inline-block' : 'none';
    }
    if (voiceMultiSlotStatusText) {
      const nextAnchor = getActiveVoiceSlotAnchor();
      const contStart = typeof nextAnchor === 'number' ? formatMinutesTo12Hour(nextAnchor) : null;
      voiceMultiSlotStatusText.textContent = voiceMultiSlotSaving
        ? 'Saving your slots…'
        : (isListening
          ? (contStart
            ? `Listening… Next slot starts at ${contStart}. Speak task & ending time, say "Done" to add, or click Finish Creating Slots.`
            : 'Listening… Speak task, starting & ending time, say "Done" to add, or click Finish Creating Slots.')
          : 'Ready. Speak More to add another slot, or click Finish Creating Slots.');
    }
    if (voiceMultiSlotMicBtn) {
      voiceMultiSlotMicBtn.textContent = isListening ? 'Stop Listening' : 'Speak More';
    }
    updateCreateAllSlotsButtonState();
  }

  function stopVoiceMultiSlotRecognition() {
    voiceMultiSlotWantListening = false;
    if (voiceMultiSlotRestartTimer) {
      clearTimeout(voiceMultiSlotRestartTimer);
      voiceMultiSlotRestartTimer = null;
    }
    if (voiceMultiSlotRecognition) {
      const prevRec = voiceMultiSlotRecognition;
      voiceMultiSlotRecognition = null;
      try {
        prevRec.onresult = null;
        prevRec.onerror = null;
        prevRec.onend = null;
        prevRec.stop();
      } catch (e) {
        try { prevRec.abort(); } catch (err) {}
      }
    }
    updateVoiceMultiSlotListeningUI(false);
  }

  function startVoiceMultiSlotRecognition(isAutoRestart = false) {
    if (!SpeechRecognitionClass) {
      updateVoiceMultiSlotListeningUI(false);
      if (voiceMultiSlotClarification) {
        voiceMultiSlotClarification.textContent = 'Voice recognition is unavailable in this browser. You can type your slots directly above.';
        voiceMultiSlotClarification.style.display = 'block';
      }
      return;
    }

    if (!isAutoRestart) {
      voiceMultiSlotNetworkErrors = 0;
    }
    stopVoiceMultiSlotRecognition();
    voiceMultiSlotWantListening = true;
    voiceMultiSlotBaseTranscript = voiceMultiSlotTranscript ? voiceMultiSlotTranscript.value.trim() : '';
    updateVoiceMultiSlotListeningUI(true);

    try {
      const rec = new SpeechRecognitionClass();
      voiceMultiSlotRecognition = rec;
      let sessionCompleted = false;
      let lastInterimSegment = '';
      let consumedResultsCount = 0;
      rec.lang = voiceMultiSlotLang || selectedVoiceLang || 'en-US';
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;

      const commitParsedItemsToPending = (items, ctx) => {
        const existingPendingSigs = new Set(
          voiceMultiSlotPendingDrafts.map(it => getCanonicalVoiceSlotSignature(it.start, it.end, it.taskText))
        );
        let addedPending = 0;
        items.forEach((it) => {
          const cleanItem = {
            start: it.start,
            end: it.end,
            taskText: (it.taskText || '').trim(),
            issue: null,
          };
          const sig = getCanonicalVoiceSlotSignature(cleanItem.start, cleanItem.end, cleanItem.taskText);
          if (existingPendingSigs.has(sig)) return;
          existingPendingSigs.add(sig);
          voiceMultiSlotPendingDrafts.push(cleanItem);
          addedPending++;
        });
        return addedPending;
      };

      const handleCompletionCommand = (completionType, committedRaw, totalResultsCount = 0, fromOnEnd = false) => {
        if (sessionCompleted) return;
        lastInterimSegment = '';
        hideVoiceMultiSlotFinalConfirm();
        const ctx = voiceMultiSlotContext || { dayStartMin: MIN_WORK_TIME, dayEndMin: MAX_WORK_TIME };
        const committedWithoutCommand = stripMultiSlotDoneCommand(committedRaw);
        const currentAnchor = getActiveVoiceSlotAnchor(ctx);

        if (completionType === 'immediate_slot') {
          if (typeof totalResultsCount === 'number' && totalResultsCount > 0) {
            consumedResultsCount = totalResultsCount;
          }

          if (!committedWithoutCommand) {
            if (voiceMultiSlotPendingDrafts.length > 0 && voiceMultiSlotCurrentDrafts.length === 0) {
              revalidateVoiceMultiSlotDrafts(voiceMultiSlotPendingDrafts, ctx);
              const pendingValid = voiceMultiSlotPendingDrafts.every(it => !it.issue);
              const pendingMaxEnd = voiceMultiSlotPendingDrafts.reduce((mx, it) => (typeof it.end === 'number' && it.end > mx ? it.end : mx), -1);
              if (pendingValid && typeof ctx.dayEndMin === 'number' && pendingMaxEnd === ctx.dayEndMin) {
                sessionCompleted = true;
                voiceMultiSlotDrafts = [...voiceMultiSlotPendingDrafts];
                stopVoiceMultiSlotRecognition();
                if (voiceMultiSlotStatusText) {
                  voiceMultiSlotStatusText.textContent = 'Saving all slots…';
                }
                saveVoiceMultiSlots();
                return;
              }
              const nextAnchor = getActiveVoiceSlotAnchor(ctx);
              const nextStr = typeof nextAnchor === 'number' ? formatMinutesTo12Hour(nextAnchor) : formatMinutesTo12Hour(ctx.dayStartMin);
              if (voiceMultiSlotStatusText) {
                voiceMultiSlotStatusText.textContent = `Listening… Next slot starts at ${nextStr}. Speak next task or click Finish Creating Slots.`;
              }
              return;
            }

            if (voiceMultiSlotCurrentDrafts.length > 0) {
              revalidateVoiceMultiSlotDrafts([...voiceMultiSlotPendingDrafts, ...voiceMultiSlotCurrentDrafts], ctx);
              const curValid = voiceMultiSlotCurrentDrafts.every(it => !it.issue);
              const combinedMaxEnd = [...voiceMultiSlotPendingDrafts, ...voiceMultiSlotCurrentDrafts]
                .reduce((mx, it) => (typeof it.end === 'number' && it.end > mx ? it.end : mx), -1);
              if (curValid) {
                commitParsedItemsToPending(voiceMultiSlotCurrentDrafts, ctx);
                voiceMultiSlotBaseTranscript = '';
                voiceMultiSlotCurrentDrafts = [];
                if (voiceMultiSlotTranscript) voiceMultiSlotTranscript.value = '';
                syncVoiceMultiSlotDrafts();
                updateVoiceMultiSlotHeaderInfo();
                renderVoiceMultiSlotPreview();
                if (typeof ctx.dayEndMin === 'number' && combinedMaxEnd === ctx.dayEndMin) {
                  sessionCompleted = true;
                  stopVoiceMultiSlotRecognition();
                  if (voiceMultiSlotStatusText) {
                    voiceMultiSlotStatusText.textContent = 'Saving all slots…';
                  }
                  saveVoiceMultiSlots();
                  return;
                }
                const nextAnchor = getActiveVoiceSlotAnchor(ctx);
                const nextStr = typeof nextAnchor === 'number' ? formatMinutesTo12Hour(nextAnchor) : formatMinutesTo12Hour(ctx.dayStartMin);
                if (voiceMultiSlotStatusText) {
                  voiceMultiSlotStatusText.textContent = `Listening… Next slot starts at ${nextStr}. Speak next task or click Finish Creating Slots.`;
                }
                return;
              }
            }

            voiceMultiSlotBaseTranscript = '';
            voiceMultiSlotCurrentDrafts = [];
            if (voiceMultiSlotTranscript) voiceMultiSlotTranscript.value = '';
            syncVoiceMultiSlotDrafts();
            updateVoiceMultiSlotHeaderInfo();
            renderVoiceMultiSlotPreview();
            const missingMsg = getVoiceMultiSlotMissingClarification([]);
            if (missingMsg && voiceMultiSlotClarification) {
              voiceMultiSlotClarification.textContent = missingMsg.en;
              voiceMultiSlotClarification.style.display = 'block';
            }
            return;
          }

          const parsedCurrent = parseSpokenMultiSlots(
            committedWithoutCommand,
            ctx.dayStartMin,
            ctx.dayEndMin,
            ctx.dateKey,
            currentAnchor
          );
          const candidateBatch = [...voiceMultiSlotPendingDrafts, ...parsedCurrent];
          revalidateVoiceMultiSlotDrafts(candidateBatch, ctx);
          const currentIssues = parsedCurrent.filter(it => Boolean(it.issue));

          if (parsedCurrent.length === 0 || currentIssues.length > 0) {
            voiceMultiSlotBaseTranscript = committedWithoutCommand;
            voiceMultiSlotCurrentDrafts = parsedCurrent;
            if (voiceMultiSlotTranscript) {
              voiceMultiSlotTranscript.value = committedWithoutCommand;
            }
            syncVoiceMultiSlotDrafts();
            renderVoiceMultiSlotPreview();

            const missingMsg = getVoiceMultiSlotMissingClarification(parsedCurrent);
            if (missingMsg && voiceMultiSlotClarification) {
              voiceMultiSlotClarification.textContent = missingMsg.en;
              voiceMultiSlotClarification.style.display = 'block';
            }
            return;
          }

          commitParsedItemsToPending(parsedCurrent, ctx);
          voiceMultiSlotBaseTranscript = '';
          voiceMultiSlotCurrentDrafts = [];
          if (voiceMultiSlotTranscript) {
            voiceMultiSlotTranscript.value = '';
          }
          syncVoiceMultiSlotDrafts();
          updateVoiceMultiSlotHeaderInfo();
          renderVoiceMultiSlotPreview();

          const allPendingValid = voiceMultiSlotPendingDrafts.length > 0 && voiceMultiSlotPendingDrafts.every(it => !it.issue);
          const pendingMaxEnd = voiceMultiSlotPendingDrafts.reduce((mx, it) => (typeof it.end === 'number' && it.end > mx ? it.end : mx), -1);
          const shouldFinalSaveNow = Boolean(
            allPendingValid &&
            typeof ctx.dayEndMin === 'number' &&
            pendingMaxEnd === ctx.dayEndMin
          );
          if (shouldFinalSaveNow) {
            sessionCompleted = true;
            stopVoiceMultiSlotRecognition();
            if (voiceMultiSlotStatusText) {
              voiceMultiSlotStatusText.textContent = 'Saving all slots…';
            }
            saveVoiceMultiSlots();
            return;
          }

          const nextAnchor = getActiveVoiceSlotAnchor(ctx);
          const nextAnchorStr = typeof nextAnchor === 'number' ? formatMinutesTo12Hour(nextAnchor) : formatMinutesTo12Hour(ctx.dayStartMin);
          if (voiceMultiSlotStatusText) {
            voiceMultiSlotStatusText.textContent = `Added slot (${voiceMultiSlotPendingDrafts.length} pending). Listening for next slot starting at ${nextAnchorStr} — or click Finish Creating Slots.`;
          }
          return;
        }

        // 'finish_slots' ("Finished my slots") stops listening cleanly and shows pending slots for Finish Creating Slots
        sessionCompleted = true;
        stopVoiceMultiSlotRecognition();
        if (committedWithoutCommand) {
          const parsedTail = parseSpokenMultiSlots(
            committedWithoutCommand,
            ctx.dayStartMin,
            ctx.dayEndMin,
            ctx.dateKey,
            currentAnchor
          );
          const tailCandidate = [...voiceMultiSlotPendingDrafts, ...parsedTail];
          revalidateVoiceMultiSlotDrafts(tailCandidate, ctx);
          if (parsedTail.length > 0 && parsedTail.every(it => !it.issue)) {
            commitParsedItemsToPending(parsedTail, ctx);
            voiceMultiSlotBaseTranscript = '';
            voiceMultiSlotCurrentDrafts = [];
            if (voiceMultiSlotTranscript) voiceMultiSlotTranscript.value = '';
          } else {
            voiceMultiSlotBaseTranscript = committedWithoutCommand;
            voiceMultiSlotCurrentDrafts = parsedTail;
            if (voiceMultiSlotTranscript) voiceMultiSlotTranscript.value = committedWithoutCommand;
          }
        }
        syncVoiceMultiSlotDrafts();
        updateVoiceMultiSlotHeaderInfo();
        renderVoiceMultiSlotPreview();

        const issueItems = voiceMultiSlotDrafts.filter(it => Boolean(it.issue));
        if (issueItems.length > 0) {
          speakMultiSlotDialogPrompt(
            'Some slots need clarification. Please check the highlighted fields or click Speak More.',
            'சில நேரங்கள் அல்லது பணிகள் தெளிவாக இல்லை. திருத்தி சேமிக்கவும்.'
          );
        } else if (voiceMultiSlotDrafts.length > 0) {
          speakMultiSlotDialogPrompt(
            `Ready to save ${voiceMultiSlotDrafts.length} work slots. Click Finish Creating Slots.`,
            `${voiceMultiSlotDrafts.length} பணிகள் தயாராக உள்ளன. Finish Creating Slots பொத்தானை அழுத்தவும்.`
          );
        }
      };

      rec.onresult = (event) => {
        if (voiceMultiSlotRecognition !== rec || sessionCompleted) return;
        voiceMultiSlotNetworkErrors = 0;
        const resultsLen = event && event.results ? event.results.length : 0;
        if (resultsLen < consumedResultsCount) {
          consumedResultsCount = 0;
        }
        const finalSegsList = [];
        let interimSeg = '';
        let latestFinalSegment = '';
        for (let i = consumedResultsCount; i < resultsLen; i++) {
          const r = event.results[i];
          if (r.isFinal) {
            const segText = r[0].transcript.trim();
            if (segText) {
              latestFinalSegment = segText;
              finalSegsList.push(segText);
            }
          } else {
            interimSeg += r[0].transcript;
          }
        }
        lastInterimSegment = interimSeg.trim();
        const finalSeg = finalSegsList.join(' ').trim();
        const ctx = voiceMultiSlotContext || { dayStartMin: MIN_WORK_TIME, dayEndMin: MAX_WORK_TIME };
        const completionType = getMultiSlotCompletionType(finalSeg, latestFinalSegment);
        if (typeof Date !== 'undefined' && Date.now() < voiceMultiSlotSuppressResultsUntil && !completionType) {
          consumedResultsCount = resultsLen;
          return;
        }
        if (completionType) {
          const lastSegMatch = latestFinalSegment ? matchMultiSlotTrailingCommand(latestFinalSegment) : null;
          const finalWithoutTrailingStandalone = (lastSegMatch && lastSegMatch.cutIndex === 0)
            ? finalSegsList.slice(0, -1).join(' ').trim()
            : finalSeg;
          const committedRaw = [voiceMultiSlotBaseTranscript, finalWithoutTrailingStandalone]
            .filter(Boolean)
            .join(' ')
            .trim();
          handleCompletionCommand(completionType, committedRaw, resultsLen, false);
          return;
        }

        if (finalSeg) {
          voiceMultiSlotBaseTranscript = [voiceMultiSlotBaseTranscript, finalSeg]
            .filter(Boolean)
            .join(' ')
            .trim();
          consumedResultsCount = resultsLen;
        }

        const displayTranscript = [voiceMultiSlotBaseTranscript, lastInterimSegment]
          .filter(Boolean)
          .join(' ')
          .trim();

        if (voiceMultiSlotTranscript) {
          voiceMultiSlotTranscript.value = displayTranscript;
        }

        if (!finalSeg) {
          return;
        }

        voiceMultiSlotCurrentDrafts = parseSpokenMultiSlots(
          voiceMultiSlotBaseTranscript,
          ctx.dayStartMin,
          ctx.dayEndMin,
          ctx.dateKey,
          getActiveVoiceSlotAnchor(ctx)
        );
        syncVoiceMultiSlotDrafts();
        renderVoiceMultiSlotPreview();

        if (!lastInterimSegment && voiceMultiSlotDrafts.length > 0 && voiceMultiSlotDrafts.every(it => !it.issue)) {
          const orderedValid = [...voiceMultiSlotDrafts].sort((a, b) => a.start - b.start);
          const finalSlot = orderedValid[orderedValid.length - 1];
          if (finalSlot && typeof ctx.dayEndMin === 'number' && finalSlot.end === ctx.dayEndMin) {
            const sig = `${orderedValid.length}|${ctx.dayEndMin}`;
            if (voiceMultiSlotEndingAnnouncedKey !== sig) {
              voiceMultiSlotEndingAnnouncedKey = sig;
              consumedResultsCount = resultsLen;
              if (voiceMultiSlotCurrentDrafts.length > 0) {
                commitParsedItemsToPending(voiceMultiSlotCurrentDrafts, ctx);
                voiceMultiSlotBaseTranscript = '';
                voiceMultiSlotCurrentDrafts = [];
                if (voiceMultiSlotTranscript) voiceMultiSlotTranscript.value = '';
                syncVoiceMultiSlotDrafts();
                renderVoiceMultiSlotPreview();
              }
              const formattedEnd = formatMinutesTo12Hour(ctx.dayEndMin);
              const promptMsgEn = `Your ending time is ${formattedEnd}. Say Done to create all slots.`;
              const promptMsgTa = `உங்கள் முடியும் நேரம் ${formattedEnd}. அனைத்து பணிகளையும் உருவாக்க முடிந்தது என்று சொல்லுங்கள்.`;
              if (voiceMultiSlotPrompt) {
                voiceMultiSlotPrompt.textContent = `Your ending time is ${formattedEnd}. Say "Done" to create all slots.`;
              }
              if (voiceMultiSlotStatusText) {
                voiceMultiSlotStatusText.textContent = `Your ending time is ${formattedEnd}. Say "Done" to create all slots.`;
              }
              voiceMultiSlotSuppressResultsUntil = Date.now() + 4500;
              speakMultiSlotDialogPrompt(promptMsgEn, promptMsgTa, () => {
                voiceMultiSlotSuppressResultsUntil = 0;
              });
            }
          }
        }
      };

      rec.onerror = (event) => {
        if (voiceMultiSlotRecognition !== rec) return;
        const errCode = event && event.error ? String(event.error) : '';
        const showMultiSlotSpeechError = (msg) => {
          stopVoiceMultiSlotRecognition();
          if (voiceMultiSlotClarification) {
            voiceMultiSlotClarification.textContent = msg;
            voiceMultiSlotClarification.style.display = 'block';
          }
        };

        if (errCode === 'not-allowed') {
          showMultiSlotSpeechError('Microphone permission was denied. Allow mic access or type your slots directly above.');
        } else if (errCode === 'service-not-allowed') {
          showMultiSlotSpeechError('Speech recognition service is blocked by browser or OS settings. Please type your slots above.');
        } else if (errCode === 'audio-capture') {
          showMultiSlotSpeechError('No microphone was detected or audio capture failed. Check your mic or type your slots above.');
        } else if (errCode === 'language-not-supported') {
          showMultiSlotSpeechError('Selected voice language is not supported by this browser. Switch language or type your slots above.');
        } else if (errCode === 'network') {
          voiceMultiSlotNetworkErrors++;
          const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
          if (isOffline || voiceMultiSlotNetworkErrors >= 2) {
            showMultiSlotSpeechError('Speech recognition network error. Check your internet connection or type your slots above.');
          } else if (voiceMultiSlotStatusText) {
            voiceMultiSlotStatusText.textContent = 'Connection hiccup — retrying speech recognition…';
          }
        }
      };

      rec.onend = () => {
        if (voiceMultiSlotRecognition !== rec) return;
        const pendingInterim = !sessionCompleted ? lastInterimSegment : '';
        const pendingCompletion = pendingInterim ? getMultiSlotCompletionType(pendingInterim, pendingInterim) : null;
        if (pendingCompletion) {
          const currentTranscriptVal = voiceMultiSlotTranscript ? voiceMultiSlotTranscript.value.trim() : '';
          handleCompletionCommand(pendingCompletion, currentTranscriptVal, 0, true);
          if (pendingCompletion === 'finish_slots') {
            return;
          }
        }
        voiceMultiSlotRecognition = null;
        if (voiceMultiSlotWantListening && voiceMultiSlotDialog && (voiceMultiSlotDialog.open || voiceMultiSlotDialog.hasAttribute('open'))) {
          // Keep continuous conversation listening active across browser pause timeouts until finished
          if (voiceMultiSlotRestartTimer) clearTimeout(voiceMultiSlotRestartTimer);
          voiceMultiSlotRestartTimer = setTimeout(() => {
            voiceMultiSlotRestartTimer = null;
            if (
              voiceMultiSlotWantListening &&
              voiceMultiSlotRecognition === null &&
              voiceMultiSlotDialog &&
              (voiceMultiSlotDialog.open || voiceMultiSlotDialog.hasAttribute('open'))
            ) {
              startVoiceMultiSlotRecognition(true);
            }
          }, 120);
        } else {
          updateVoiceMultiSlotListeningUI(false);
        }
      };

      rec.start();
    } catch (e) {
      stopVoiceMultiSlotRecognition();
      if (voiceMultiSlotClarification) {
        voiceMultiSlotClarification.textContent = 'Could not start voice recognition. Check your microphone or type your slots directly above.';
        voiceMultiSlotClarification.style.display = 'block';
      }
    }
  }

  function closeVoiceMultiSlotDialog() {
    voiceMultiSlotPromptSeq++;
    if (voiceMultiSlotDialogPromptTimer) {
      clearTimeout(voiceMultiSlotDialogPromptTimer);
      voiceMultiSlotDialogPromptTimer = null;
    }
    hideVoiceMultiSlotFinalConfirm();
    stopVoiceMultiSlotRecognition();
    voiceMultiSlotPendingDrafts = [];
    voiceMultiSlotCurrentDrafts = [];
    voiceMultiSlotDrafts = [];
    voiceMultiSlotBaseTranscript = '';
    voiceMultiSlotEndingAnnouncedKey = null;
    voiceMultiSlotSuppressResultsUntil = 0;
    if (voiceMultiSlotTranscript) {
      voiceMultiSlotTranscript.value = '';
    }
    if (voiceMultiSlotEndConfirmBox) {
      voiceMultiSlotEndConfirmBox.innerHTML = '';
      voiceMultiSlotEndConfirmBox.style.display = 'none';
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (e) {}
    }
    if (voiceMultiSlotDialog) {
      if (typeof voiceMultiSlotDialog.close === 'function') {
        if (voiceMultiSlotDialog.open) voiceMultiSlotDialog.close();
      } else {
        voiceMultiSlotDialog.removeAttribute('open');
      }
    }
  }

  function syncVoiceMultiSlotLangUI() {
    const isTa = Boolean(voiceMultiSlotLang && voiceMultiSlotLang.startsWith('ta'));
    if (voiceMultiLangEnPill) {
      voiceMultiLangEnPill.classList.toggle('active', !isTa);
      voiceMultiLangEnPill.setAttribute('aria-pressed', String(!isTa));
    }
    if (voiceMultiLangTaPill) {
      voiceMultiLangTaPill.classList.toggle('active', isTa);
      voiceMultiLangTaPill.setAttribute('aria-pressed', String(isTa));
    }
  }

  function setVoiceMultiSlotLanguage(langCode) {
    const nextLang = langCode === 'ta-IN' || langCode === 'ta' ? 'ta-IN' : 'en-US';
    const changed = voiceMultiSlotLang !== nextLang;
    voiceMultiSlotLang = nextLang;
    syncVoiceMultiSlotLangUI();
    if (changed && voiceMultiSlotWantListening) {
      stopVoiceMultiSlotRecognition();
      startVoiceMultiSlotRecognition(false);
    } else if (changed) {
      updateCreateAllSlotsButtonState();
    }
  }

  function getVoiceMultiSlotContinuationInfo(dateKey, overrideDayStartMin = null, overrideDayEndMin = null) {
    const resolvedKey = dateKey || selectedDateKey || getLocalDateKey(todayDate);
    const dayData = state && state.days && state.days[resolvedKey] ? state.days[resolvedKey] : null;
    const fallbackStart = state && state.lastTimes && typeof state.lastTimes.startMinutes === 'number'
      ? state.lastTimes.startMinutes
      : MIN_WORK_TIME;
    const fallbackEnd = state && state.lastTimes && typeof state.lastTimes.endMinutes === 'number'
      ? state.lastTimes.endMinutes
      : MAX_WORK_TIME;

    const dayStartMin = (typeof overrideDayStartMin === 'number' && !isNaN(overrideDayStartMin))
      ? overrideDayStartMin
      : (dayData && typeof dayData.startMinutes === 'number' && !isNaN(dayData.startMinutes) ? dayData.startMinutes : fallbackStart);
    const dayEndMin = (typeof overrideDayEndMin === 'number' && !isNaN(overrideDayEndMin))
      ? overrideDayEndMin
      : (dayData && typeof dayData.endMinutes === 'number' && !isNaN(dayData.endMinutes) ? dayData.endMinutes : fallbackEnd);

    const activeRanges = getExistingActiveVoiceSlotRanges(resolvedKey);
    const hasSavedSlots = activeRanges.length > 0;
    const lastSlotEndMin = hasSavedSlots
      ? Math.max(...activeRanges.map(r => r.end))
      : null;

    return {
      dateKey: resolvedKey,
      dayStartMin,
      dayEndMin,
      hasSavedSlots,
      continuationStartMin: lastSlotEndMin,
      canContinue: Boolean(hasSavedSlots && lastSlotEndMin !== null && lastSlotEndMin < dayEndMin),
    };
  }

  function openVoiceMultiSlotDialog(dateKey, dayStartMin, dayEndMin) {
    hideVoiceMultiSlotFinalConfirm();
    stopVoiceMultiSlotRecognition();
    voiceMultiSlotNetworkErrors = 0;
    voiceMultiSlotLang = selectedVoiceLang && selectedVoiceLang.startsWith('ta') ? 'ta-IN' : 'en-US';
    syncVoiceMultiSlotLangUI();

    const contInfo = getVoiceMultiSlotContinuationInfo(dateKey, dayStartMin, dayEndMin);
    const effectiveDayStart = contInfo.dayStartMin;
    const effectiveDayEnd = contInfo.dayEndMin;
    const contStartMin = contInfo.hasSavedSlots ? contInfo.continuationStartMin : null;

    voiceMultiSlotContext = {
      dateKey: contInfo.dateKey,
      dayStartMin: effectiveDayStart,
      dayEndMin: effectiveDayEnd,
      continuationStartMin: contStartMin,
    };
    voiceMultiSlotPendingDrafts = [];
    voiceMultiSlotCurrentDrafts = [];
    voiceMultiSlotDrafts = [];
    voiceMultiSlotBaseTranscript = '';
    voiceMultiSlotEndingAnnouncedKey = null;
    voiceMultiSlotSuppressResultsUntil = 0;

    const dateDisplay = formatFullDisplayDate(parseLocalDateKey(contInfo.dateKey));
    const startStr = formatMinutesTo12Hour(effectiveDayStart);
    const endStr = formatMinutesTo12Hour(effectiveDayEnd);
    const isContinuation = contStartMin !== null;
    const contStr = isContinuation ? formatMinutesTo12Hour(contStartMin) : startStr;

    updateVoiceMultiSlotHeaderInfo();
    if (voiceMultiSlotTranscript) {
      voiceMultiSlotTranscript.value = '';
    }
    if (voiceMultiSlotClarification) {
      if (isContinuation && contStartMin >= effectiveDayEnd) {
        voiceMultiSlotClarification.textContent = `Your last saved slot ends at ${contStr}, which has reached the daily ending time (${endStr}).`;
        voiceMultiSlotClarification.style.display = 'block';
      } else {
        voiceMultiSlotClarification.textContent = '';
        voiceMultiSlotClarification.style.display = 'none';
      }
    }
    if (voiceMultiSlotEndConfirmBox) {
      voiceMultiSlotEndConfirmBox.innerHTML = '';
      voiceMultiSlotEndConfirmBox.style.display = 'none';
    }
    renderVoiceMultiSlotPreview();

    if (voiceMultiSlotDialog) {
      if (typeof voiceMultiSlotDialog.showModal === 'function') {
        voiceMultiSlotDialog.showModal();
      } else {
        voiceMultiSlotDialog.setAttribute('open', '');
      }
    }

    const promptEn = isContinuation
      ? (contStartMin < effectiveDayEnd
        ? `Continuing from ${contStr}. Please speak your next task and its ending time. Say Done or Finished my slots when finished.`
        : `Your schedule has already reached the daily ending time of ${endStr}.`)
      : 'Please describe all your work slots one by one with starting time, ending time, and work details. Say Done or Finished my slots when finished.';
    const promptTa = isContinuation
      ? (contStartMin < effectiveDayEnd
        ? `${contStr} முதல் தொடர்கிறது. அடுத்த பணி மற்றும் முடியும் நேரத்தைச் சொல்லுங்கள். முடிந்ததும் முடிந்தது என்று சொல்லுங்கள்.`
        : `இன்றைய முடியும் நேரமான ${endStr} வரை நேரங்கள் நிரம்பிவிட்டன.`)
      : 'உங்கள் அனைத்து பணிகளையும் தொடங்கும் நேரம், முடியும் நேரம் மற்றும் விவரங்களுடன் சொல்லுங்கள். முடிந்ததும் முடிந்தது என்று சொல்லுங்கள்.';

    speakMultiSlotDialogPrompt(
      promptEn,
      promptTa,
      () => {
        if (voiceMultiSlotDialog && (voiceMultiSlotDialog.open || voiceMultiSlotDialog.hasAttribute('open'))) {
          startVoiceMultiSlotRecognition(false);
        }
      }
    );
  }

  async function saveVoiceMultiSlots() {
    if (voiceMultiSlotSaving) return;
    const ctx = voiceMultiSlotContext;
    if (!ctx) return;

    stopVoiceMultiSlotRecognition();

    const dateKey = ctx.dateKey;
    const dayStartMin = ctx.dayStartMin;
    const dayEndMin = ctx.dayEndMin;

    const validated = voiceMultiSlotDrafts
      .map(it => ({
        start: typeof it.start === 'number' && !isNaN(it.start) ? it.start : null,
        end: typeof it.end === 'number' && !isNaN(it.end) ? it.end : null,
        taskText: (it.taskText || '').trim(),
      }));

    if (validated.length === 0) {
      renderVoiceMultiSlotPreview();
      return;
    }

    revalidateVoiceMultiSlotDrafts(voiceMultiSlotDrafts, ctx);
    revalidateVoiceMultiSlotDrafts(validated, ctx);
    const firstInvalid = validated.find(it => Boolean(it.issue));
    if (firstInvalid) {
      renderVoiceMultiSlotPreview();
      return;
    }

    voiceMultiSlotSaving = true;
    if (voiceMultiSlotStatusText) {
      voiceMultiSlotStatusText.textContent = 'Creating and saving your slot…';
    }
    updateCreateAllSlotsButtonState();
    const hadDayPreviously = Boolean(state.days && state.days[dateKey]);
    let prevDaySnapshot = null;
    try {
      prevDaySnapshot = hadDayPreviously ? JSON.parse(JSON.stringify(state.days[dateKey])) : null;
    } catch (e) {
      prevDaySnapshot = null;
    }
    const prevLastTimes = state && state.lastTimes ? { ...state.lastTimes } : { startMinutes: MIN_WORK_TIME, endMinutes: MAX_WORK_TIME };
    const prevSelectedDateKey = selectedDateKey;
    let persisted = false;

    try {
      // 1. Capture existing active slot ranges & canonical signatures BEFORE mutating dayData
      const existingActiveRanges = getExistingActiveVoiceSlotRanges(dateKey);
      const existingSignatures = new Set(existingActiveRanges.map(r => r.sig));

      // 2. Ensure day record exists and preserve existing non-empty saved slots while enforcing latest Starting/Ending Time limits
      let dayData = state.days[dateKey];
      if (!dayData) {
        dayData = {
          startMinutes: dayStartMin,
          endMinutes: dayEndMin,
          slots: [],
          savedAt: getIsoTimestamp(),
        };
        state.days[dateKey] = dayData;
      } else {
        dayData.startMinutes = dayStartMin;
        dayData.endMinutes = dayEndMin;
        dayData.slots = (dayData.slots || []).filter(s => !isSlotEmpty(s));
        if (!dayData.savedAt) dayData.savedAt = getIsoTimestamp();
      }

      // 3. Insert only non-duplicate validated slots using canonical signature helper
      let addedCount = 0;
      validated.forEach((item) => {
        const sig = getCanonicalVoiceSlotSignature(item.start, item.end, item.taskText);
        if (existingSignatures.has(sig)) return;
        existingSignatures.add(sig);
        dayData.slots.push({
          id: `slot-${dayData.slots.length + 1}`,
          start: item.start,
          end: item.end,
          taskText: item.taskText,
          text: item.taskText,
          status: 'NONE',
          markedAt: null,
          alarmEnabled: false,
        });
        addedCount++;
      });

      dayData.slots.sort((a, b) => (typeof a.start === 'number' ? a.start : 0) - (typeof b.start === 'number' ? b.start : 0));
      dayData.slots.forEach((s, idx) => { s.id = `slot-${idx + 1}`; });

      selectedDateKey = dateKey;
      state.lastTimes = { startMinutes: dayData.startMinutes, endMinutes: dayData.endMinutes };
      if (startInput) startInput.value = formatMinutesTo12Hour(dayData.startMinutes);
      if (endInput) endInput.value = formatMinutesTo12Hour(dayData.endMinutes);

      persisted = true;
      saveToLocalStorage();
      await syncDayToSupabase(dateKey, false);

      if (typeof syncTodayDayScheduleButtonFromState === 'function') {
        syncTodayDayScheduleButtonFromState();
      }

      const todayStr = getLocalDateKey(todayDate);
      closeVoiceMultiSlotDialog();

      const dateDisplay = formatFullDisplayDate(parseLocalDateKey(dateKey));
      const totalSavedCount = dayData.slots.filter(s => !isSlotEmpty(s)).length;
      const summaryMsg = addedCount > 0
        ? `${addedCount} slot${addedCount === 1 ? '' : 's'} created and saved for ${dateDisplay}!`
        : `All ${totalSavedCount} slot${totalSavedCount === 1 ? '' : 's'} verified (no duplicates added).`;

      if (dateKey === todayStr) {
        cachedTodaySlots = getTodayWorkProgressSlots();
        switchView('home');
        renderTodayWorkProgressInPlace();
        updateHomeUnfinishedBanner();
        syncTodayDayScheduleButtonFromState();
        if (typeof showMeetingStatusBanner === 'function') {
          showMeetingStatusBanner('Daily Slots Created!', summaryMsg, false);
        }
        if (homeTodayProgressCard && typeof homeTodayProgressCard.scrollIntoView === 'function') {
          homeTodayProgressCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      } else {
        renderSummaryView();
        switchView('summary');
        showSaveSuccessMessage();
      }

      speakMultiSlotDialogPrompt(
        `All ${totalSavedCount} slots have been saved to your schedule.`,
        `உங்கள் ${totalSavedCount} பணிகளும் சேமிக்கப்பட்டுவிட்டன.`
      );
    } catch (saveErr) {
      console.warn('Voice Multi-Slot save error:', saveErr);
      if (!persisted) {
        if (hadDayPreviously && prevDaySnapshot) {
          state.days[dateKey] = prevDaySnapshot;
        } else if (!hadDayPreviously) {
          delete state.days[dateKey];
        }
        state.lastTimes = prevLastTimes;
        selectedDateKey = prevSelectedDateKey;
      }
      if (voiceMultiSlotClarification && (!voiceMultiSlotDialog || voiceMultiSlotDialog.open || voiceMultiSlotDialog.hasAttribute('open'))) {
        voiceMultiSlotClarification.textContent = persisted
          ? 'Slots were saved, but refreshing the screen encountered an issue. Close and check your daily summary.'
          : 'Could not prepare slots for saving. Your previous schedule was preserved.';
        voiceMultiSlotClarification.style.display = 'block';
      }
    } finally {
      voiceMultiSlotSaving = false;
      updateCreateAllSlotsButtonState();
    }
  }

  if (voiceSlotsPromptYesBtn) {
    voiceSlotsPromptYesBtn.addEventListener('click', () => {
      const ctx = voiceMultiSlotContext;
      closeVoiceSlotsPromptDialog();
      if (ctx) {
        openVoiceMultiSlotDialog(ctx.dateKey, ctx.dayStartMin, ctx.dayEndMin);
      }
    });
  }
  if (voiceSlotsPromptNoBtn) {
    voiceSlotsPromptNoBtn.addEventListener('click', closeVoiceSlotsPromptDialog);
  }
  if (voiceSlotsPromptCloseBtn) {
    voiceSlotsPromptCloseBtn.addEventListener('click', closeVoiceSlotsPromptDialog);
  }
  if (voiceSlotsPromptDialog) {
    voiceSlotsPromptDialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      closeVoiceSlotsPromptDialog();
    });
  }

  if (voiceMultiSlotTranscript) {
    voiceMultiSlotTranscript.addEventListener('input', () => {
      hideVoiceMultiSlotFinalConfirm();
      const ctx = voiceMultiSlotContext || { dayStartMin: MIN_WORK_TIME, dayEndMin: MAX_WORK_TIME };
      voiceMultiSlotCurrentDrafts = parseSpokenMultiSlots(
        voiceMultiSlotTranscript.value,
        ctx.dayStartMin,
        ctx.dayEndMin,
        ctx.dateKey,
        getActiveVoiceSlotAnchor(ctx)
      );
      syncVoiceMultiSlotDrafts();
      renderVoiceMultiSlotPreview();
    });
  }
  if (voiceMultiSlotAddRowBtn) {
    voiceMultiSlotAddRowBtn.addEventListener('click', () => {
      hideVoiceMultiSlotFinalConfirm();
      const ctx = voiceMultiSlotContext || { dayStartMin: MIN_WORK_TIME, dayEndMin: MAX_WORK_TIME };
      const activeAnchor = getActiveVoiceSlotAnchor(ctx);
      const initialAnchor = typeof activeAnchor === 'number' ? activeAnchor : ctx.dayStartMin;
      const lastEnd = voiceMultiSlotDrafts.length > 0 && typeof voiceMultiSlotDrafts[voiceMultiSlotDrafts.length - 1].end === 'number'
        ? voiceMultiSlotDrafts[voiceMultiSlotDrafts.length - 1].end
        : initialAnchor;
      const defaultEnd = Math.min(lastEnd + 60, ctx.dayEndMin);
      voiceMultiSlotPendingDrafts.push({
        start: lastEnd < ctx.dayEndMin ? lastEnd : initialAnchor,
        end: defaultEnd > lastEnd ? defaultEnd : ctx.dayEndMin,
        taskText: '',
        issue: null,
      });
      syncVoiceMultiSlotDrafts();
      renderVoiceMultiSlotPreview();
    });
  }
  if (voiceMultiSlotMicBtn) {
    voiceMultiSlotMicBtn.addEventListener('click', () => {
      if (voiceMultiSlotWantListening) {
        stopVoiceMultiSlotRecognition();
        if (voiceMultiSlotTranscript) {
          const stripped = stripMultiSlotDoneCommand(voiceMultiSlotTranscript.value);
          if (stripped !== voiceMultiSlotTranscript.value.trim()) {
            voiceMultiSlotTranscript.value = stripped;
            const ctx = voiceMultiSlotContext || { dayStartMin: MIN_WORK_TIME, dayEndMin: MAX_WORK_TIME };
            voiceMultiSlotCurrentDrafts = parseSpokenMultiSlots(stripped, ctx.dayStartMin, ctx.dayEndMin, ctx.dateKey, getActiveVoiceSlotAnchor(ctx));
            syncVoiceMultiSlotDrafts();
            renderVoiceMultiSlotPreview();
          }
        }
      } else {
        hideVoiceMultiSlotFinalConfirm();
        startVoiceMultiSlotRecognition(false);
      }
    });
  }
  if (voiceMultiLangEnPill) {
    voiceMultiLangEnPill.addEventListener('click', () => setVoiceMultiSlotLanguage('en-US'));
  }
  if (voiceMultiLangTaPill) {
    voiceMultiLangTaPill.addEventListener('click', () => setVoiceMultiSlotLanguage('ta-IN'));
  }
  if (voiceMultiSlotSaveBtn) {
    voiceMultiSlotSaveBtn.addEventListener('click', () => {
      if (voiceMultiSlotSaving) return;
      stopVoiceMultiSlotRecognition();
      const ctx = voiceMultiSlotContext || { dayStartMin: MIN_WORK_TIME, dayEndMin: MAX_WORK_TIME };
      syncVoiceMultiSlotDrafts();
      revalidateVoiceMultiSlotDrafts(voiceMultiSlotDrafts, ctx);
      if (voiceMultiSlotDrafts.length === 0 || voiceMultiSlotDrafts.some(it => Boolean(it.issue))) {
        hideVoiceMultiSlotFinalConfirm();
        renderVoiceMultiSlotPreview();
        return;
      }
      if (voiceMultiSlotCurrentDrafts.length > 0 && voiceMultiSlotCurrentDrafts.every(it => !it.issue)) {
        const existingPendingSigs = new Set(
          voiceMultiSlotPendingDrafts.map(it => getCanonicalVoiceSlotSignature(it.start, it.end, it.taskText))
        );
        voiceMultiSlotCurrentDrafts.forEach((it) => {
          const sig = getCanonicalVoiceSlotSignature(it.start, it.end, it.taskText);
          if (!existingPendingSigs.has(sig)) {
            existingPendingSigs.add(sig);
            voiceMultiSlotPendingDrafts.push({
              start: it.start,
              end: it.end,
              taskText: (it.taskText || '').trim(),
              issue: null,
            });
          }
        });
        voiceMultiSlotCurrentDrafts = [];
        voiceMultiSlotBaseTranscript = '';
        if (voiceMultiSlotTranscript) voiceMultiSlotTranscript.value = '';
        syncVoiceMultiSlotDrafts();
        renderVoiceMultiSlotPreview();
      }
      voiceMultiSlotAwaitingFinalOk = true;
      if (voiceMultiSlotFinalConfirmText) {
        const cnt = voiceMultiSlotDrafts.length;
        voiceMultiSlotFinalConfirmText.textContent = `Save ${cnt} validated work slot${cnt === 1 ? '' : 's'} to your schedule for ${ctx.dateKey || selectedDateKey}?`;
      }
      if (voiceMultiSlotFinalConfirmPanel) {
        voiceMultiSlotFinalConfirmPanel.style.display = 'block';
      }
      updateCreateAllSlotsButtonState();
      if (voiceMultiSlotFinalOkBtn && typeof voiceMultiSlotFinalOkBtn.focus === 'function') {
        voiceMultiSlotFinalOkBtn.focus();
      }
    });
  }
  if (voiceMultiSlotFinalBackBtn) {
    voiceMultiSlotFinalBackBtn.addEventListener('click', () => {
      hideVoiceMultiSlotFinalConfirm();
      updateCreateAllSlotsButtonState();
    });
  }
  if (voiceMultiSlotFinalOkBtn) {
    voiceMultiSlotFinalOkBtn.addEventListener('click', () => {
      if (voiceMultiSlotSaving || !voiceMultiSlotAwaitingFinalOk) return;
      hideVoiceMultiSlotFinalConfirm();
      saveVoiceMultiSlots();
    });
  }
  if (voiceMultiSlotCancelBtn) {
    voiceMultiSlotCancelBtn.addEventListener('click', closeVoiceMultiSlotDialog);
  }
  if (voiceMultiSlotCloseBtn) {
    voiceMultiSlotCloseBtn.addEventListener('click', closeVoiceMultiSlotDialog);
  }
  if (voiceMultiSlotDialog) {
    voiceMultiSlotDialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      closeVoiceMultiSlotDialog();
    });
  }

  // --- Date Voice Mic and Voice Time Review Listeners ---
  if (btnDateTimeVoiceMic) {
    btnDateTimeVoiceMic.addEventListener('click', () => {
      const targetKey = selectedDateKey || getLocalDateKey(todayDate);
      if ((!state || !state.days || !state.days[targetKey]) && typeof loadFromLocalStorage === 'function') {
        loadFromLocalStorage();
      }
      const startVal = startInput ? startInput.value.trim() : '';
      const endVal = endInput ? endInput.value.trim() : '';
      const startParsed = parseFlexibleTime(startVal);
      const endParsed = parseFlexibleTime(endVal);
      const hasConfirmedInputs = Boolean(
        dateTimeMicConfirmedForSelection &&
        startVal &&
        endVal &&
        !startParsed.error &&
        !endParsed.error &&
        startParsed.minutes !== null &&
        endParsed.minutes !== null &&
        endParsed.minutes > startParsed.minutes
      );
      if (!hasConfirmedInputs) {
        syncDateTimeVoiceMicVisibility();
        return;
      }

      const appliedTimes = persistSettingsTimesIfSafe(targetKey, startParsed.minutes, endParsed.minutes);
      const contInfo = getVoiceMultiSlotContinuationInfo(
        targetKey,
        appliedTimes ? startParsed.minutes : null,
        appliedTimes ? endParsed.minutes : null
      );
      openVoiceMultiSlotDialog(contInfo.dateKey, contInfo.dayStartMin, contInfo.dayEndMin);
    });
  }

  if (voiceTimeReviewCloseBtn) {
    voiceTimeReviewCloseBtn.addEventListener('click', closeVoiceTimeReviewDialog);
  }

  if (voiceTimeCancelBtn) {
    voiceTimeCancelBtn.addEventListener('click', closeVoiceTimeReviewDialog);
  }

  if (voiceTimeRetryBtn) {
    voiceTimeRetryBtn.addEventListener('click', () => {
      closeVoiceTimeReviewDialog();
      startVoiceRecognition(selectedVoiceLang);
    });
  }

  if (voiceTimeConfirmBtn) {
    voiceTimeConfirmBtn.addEventListener('click', confirmVoiceTimeReview);
  }

  // =========================================================================
  // FEATURE 2: PLAN A MEETING (MEETING ASSISTANT - TAMIL & ENGLISH)
  // =========================================================================
  let meetingAssistantLang = 'en'; // 'en' or 'ta'
  let meetingSpeechEnabled = true;
  let meetingTitleManuallyEdited = false;
  let meetingDraft = {
    dateKey: getLocalDateKey(todayDate),
    requestRaw: '',
    title: 'Meeting',
    clientName: '',
    details: '',
    reminderMessage: '',
    reminderLang: 'en',
    durationMinutes: null,
    startMinutes: null,
    endMinutes: null,
    currentStep: 1,
    conflicts: [],
    conflictIndex: 0,
    resolutions: [],
  };

  function setMeetingAssistantLanguage(lang) {
    meetingAssistantLang = lang === 'ta' ? 'ta' : 'en';
    if (meetingLangEnPill) {
      meetingLangEnPill.classList.toggle('active', meetingAssistantLang === 'en');
      meetingLangEnPill.setAttribute('aria-pressed', String(meetingAssistantLang === 'en'));
    }
    if (meetingLangTaPill) {
      meetingLangTaPill.classList.toggle('active', meetingAssistantLang === 'ta');
      meetingLangTaPill.setAttribute('aria-pressed', String(meetingAssistantLang === 'ta'));
    }
    updateMeetingLocalizedPrompts();
  }

  function updateMeetingLocalizedPrompts() {
    const isTa = meetingAssistantLang === 'ta';
    if (meetingDurationPromptTitle) {
      meetingDurationPromptTitle.textContent = isTa
        ? 'How long is your meeting? (உங்கள் மீட்டிங் எவ்வளவு நேரம்?)'
        : 'How long is your meeting?';
    }
    if (meetingDurationPromptSub) {
      meetingDurationPromptSub.textContent = isTa
        ? 'நிமிடங்கள் அல்லது மணி நேரத்தைத் தேர்வு செய்யவும், தட்டச்சு செய்யவும், அல்லது பேசவும்.'
        : 'Select, type, or speak your meeting duration in minutes or hours.';
    }
    if (meetingConfirmPromptDesc) {
      meetingConfirmPromptDesc.textContent = isTa
        ? 'சேமிக்கும் முன் உங்கள் மீட்டிங் விவரங்களைச் சரிபார்த்து உறுதி செய்யவும்:'
        : 'Please review and confirm your meeting details before saving:';
    }
  }

  function speakMeetingAssistant(textEn, textTa) {
    if (!meetingSpeechEnabled) return;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    try {
      window.speechSynthesis.cancel();
      const isTa = meetingAssistantLang === 'ta';
      const utter = new SpeechSynthesisUtterance(isTa && textTa ? textTa : textEn);
      utter.lang = isTa ? 'ta-IN' : 'en-US';
      utter.rate = 1.0;
      window.speechSynthesis.speak(utter);
    } catch (e) {
      // Ignore if speechSynthesis is blocked or unsupported
    }
  }

  function formatMeetingDurationLabel(minutes) {
    if (!minutes || isNaN(minutes)) return '';
    if (minutes === 60) return '60 minutes (1 hour)';
    return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
  }

  const MEETING_ENG_DUR_WORDS = {
    'five': 5, 'ten': 10, 'fifteen': 15, 'twenty': 20, 'twenty five': 25, 'twenty-five': 25,
    'thirty': 30, 'forty': 40, 'forty five': 45, 'forty-five': 45, 'fifty': 50, 'sixty': 60,
    'ninety': 90, 'one': 1, 'two': 2, 'three': 3, 'four': 4, 'a': 1, 'an': 1
  };
  const MEETING_TAM_DUR_WORDS = {
    'ஐந்து': 5, 'அஞ்சு': 5, 'பத்து': 10, 'பதினைந்து': 15, 'பதினஞ்சு': 15,
    'இருபது': 20, 'முப்பது': 30, 'நாற்பது': 40, 'நாற்பத்தைந்து': 45, 'ஐம்பது': 50, 'அறுபது': 60,
    'ஒன்று': 1, 'ஒரு': 1, 'இரண்டு': 2, 'ரெண்டு': 2, 'மூன்று': 3, 'மூணு': 3
  };

  function parseMeetingDuration(raw, isDurationOnly = false) {
    if (!raw || typeof raw !== 'string') return null;
    let s = raw.toLowerCase().trim();
    if (!s) return null;

    if (/ஒன்றரை\s*மணி/.test(s)) return 90;
    if (/இரண்டரை\s*மணி/.test(s)) return 150;
    if (/அரை\s*மணி/.test(s) || /half\s*(?:an\s*)?(?:hour|hr)/.test(s)) return 30;
    if (/கால்\s*மணி/.test(s) || /quarter\s*(?:of\s*an\s*)?(?:hour|hr)/.test(s)) return 15;
    if (/முக்கால்\s*மணி/.test(s) || /three[\s-]?quarters?\s*(?:of\s*an\s*)?(?:hour|hr)/.test(s)) return 45;

    Object.keys(MEETING_ENG_DUR_WORDS).forEach((w) => {
      const reg = new RegExp(`(^|\\s)${w}(?=\\s|$)`, 'gi');
      s = s.replace(reg, ` ${MEETING_ENG_DUR_WORDS[w]} `);
    });
    Object.keys(MEETING_TAM_DUR_WORDS).forEach((w) => {
      const reg = new RegExp(`(^|\\s)${w}(?=\\s|$)`, 'gi');
      s = s.replace(reg, ` ${MEETING_TAM_DUR_WORDS[w]} `);
    });

    let total = 0;
    let matchedAny = false;

    // Require மணி நேரம் / மணிநேரம் in general sentences so clock times like "10 மணிக்கு" are not parsed as 10 hours
    const tamHrPattern = isDurationOnly ? 'மணி\\s*நேரம்|மணிநேரம்|மணி' : 'மணி\\s*நேரம்|மணிநேரம்';
    const hrRegex = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(?:hours?|hrs?|hr|${tamHrPattern})`, 'i');
    const hrMatch = s.match(hrRegex);
    if (hrMatch) {
      const hrs = parseFloat(hrMatch[1]);
      if (!isNaN(hrs) && hrs > 0) {
        total += Math.round(hrs * 60);
        matchedAny = true;
      }
    }

    const minMatch = s.match(/(\d+)\s*(?:minutes?|mins?|min|m\b|நிமிடங்கள்|நிமிடம்|நிமிஷம்)/i);
    if (minMatch) {
      const mins = parseInt(minMatch[1], 10);
      if (!isNaN(mins) && mins > 0) {
        total += mins;
        matchedAny = true;
      }
    }

    if (isDurationOnly && !matchedAny && /^\s*(\d{1,3})\s*$/.test(s)) {
      const mins = parseInt(s.trim(), 10);
      if (!isNaN(mins) && mins > 0) {
        total = mins;
        matchedAny = true;
      }
    }

    return matchedAny && total > 0 ? total : null;
  }

  function parseMeetingStartTime(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const s = raw.trim();
    if (!s) return null;

    if (/^(?:right\s+)?now$|^current\s+time$|இப்போது|இப்போ|உடனே/i.test(s)) {
      const d = new Date();
      return {
        isNow: true,
        minutes: d.getHours() * 60 + d.getMinutes(),
      };
    }

    const flex = parseFlexibleTime(s);
    if (!flex.error && flex.minutes !== null && !isNaN(flex.minutes)) {
      return { isNow: false, minutes: flex.minutes };
    }

    const spoken = parseSingleSpokenTime(s);
    if (spoken && typeof spoken.totalMinutes === 'number' && !isNaN(spoken.totalMinutes)) {
      return { isNow: false, minutes: spoken.totalMinutes };
    }

    return null;
  }

  function parseMeetingRequest(raw) {
    if (!raw || typeof raw !== 'string') {
      return { title: 'Meeting', durationMinutes: null, startMinutes: null };
    }
    const s = raw.trim().replace(/[\.\!\?]+$/, '');
    const durationMinutes = parseMeetingDuration(s, false);

    let startMinutes = null;
    if (/\b(?:starting\s+now|right\s+now)\b|இப்போது|இப்போ/i.test(s)) {
      const d = new Date();
      startMinutes = d.getHours() * 60 + d.getMinutes();
    } else {
      const atMatch = s.match(/(?:starting\s+at|start\s+at|at|from)\s+([0-9a-zA-Z:\.\s]+?)(?:\s+for\s+.*)?$/i);
      if (atMatch && atMatch[1]) {
        const pt = parseSingleSpokenTime(atMatch[1]);
        if (pt) startMinutes = pt.totalMinutes;
      } else {
        const tamTimeMatch = s.match(/((?:(?:காலை|மதியம்|நண்பகல்|மாலை|இரவு)\s+)?\d{1,2}(?::\d{1,2})?\s*மணிக்கு)/i);
        if (tamTimeMatch && tamTimeMatch[1]) {
          const pt = parseSingleSpokenTime(tamTimeMatch[1]);
          if (pt) startMinutes = pt.totalMinutes;
        }
      }
    }

    let title = s
      .replace(/\b(?:for\s+)?(?:\d+(?:\.\d+)?\s*(?:hours?|hrs?|hr|minutes?|mins?|min)|half\s*(?:an\s*)?hour|quarter\s*(?:of\s*an\s*)?hour|one\s+hour|two\s+hours|thirty\s+minutes|forty[\s-]five\s+minutes|fifteen\s+minutes)\b/gi, ' ')
      .replace(/(?:\d+(?:\.\d+)?\s*(?:மணி\s*நேரம்|மணிநேரம்|நிமிடங்கள்|நிமிடம்|நிமிஷம்)|அரை\s*மணி(?:\s*நேரம்)?|கால்\s*மணி(?:\s*நேரம்)?|முக்கால்\s*மணி(?:\s*நேரம்)?|ஒரு\s*மணி(?:\s*நேரம்)?)/gi, ' ')
      .replace(/(?:(?:காலை|மதியம்|நண்பகல்|மாலை|இரவு)\s+)?\d{1,2}(?::\d{1,2})?\s*மணிக்கு/gi, ' ')
      .replace(/\b(?:starting\s+at|start\s+at|at|from)\s+\d{1,2}(?::\d{1,2})?\s*(?:am|pm|a\.m\.|p\.m\.|o'clock)?/gi, ' ')
      .replace(/\b(?:starting\s+now|right\s+now|now)\b|இப்போது|இப்போ/gi, ' ')
      .replace(/^(?:please\s+)?(?:can\s+you\s+)?(?:schedule|plan|book|set\s+up|setup|create|add|arrange)\s+(?:a\s+|an\s+|new\s+)?/i, '')
      .replace(/\s*(?:ஏற்பாடு\s*செய்|போடு|வை|திட்டமிடு|schedule\s*பண்ணு)\s*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (!title || /^(?:a|an|new|for)$/i.test(title)) {
      title = 'Meeting';
    } else {
      title = title.charAt(0).toUpperCase() + title.slice(1);
    }

    return { title, durationMinutes, startMinutes };
  }

  function getMeetingConflicts(dateKey, mStart, mEnd) {
    const dayData = state.days[dateKey];
    if (!dayData || !Array.isArray(dayData.slots)) return [];

    const conflicts = [];
    for (let idx = 0; idx < dayData.slots.length; idx++) {
      const slot = dayData.slots[idx];
      if (!slot || isSlotEmpty(slot)) continue;
      if (slot.status === 'CANCELLED') continue;

      const sStart = getEffectiveSlotStart(dayData, idx);
      const sEnd = typeof slot.end === 'number' && !isNaN(slot.end) ? slot.end : null;
      const sText = (typeof slot.taskText === 'string' ? slot.taskText : (slot.text || '')).trim() || `Slot ${idx + 1}`;

      const isSameWindow = sStart === mStart && sEnd === mEnd;
      const isOverlapping = sEnd !== null ? (mStart < sEnd && mEnd > sStart) : (sStart >= mStart && sStart < mEnd);

      if (isSameWindow || isOverlapping) {
        conflicts.push({
          slotIndex: idx,
          slotNumber: idx + 1,
          start: sStart,
          end: sEnd !== null ? sEnd : Math.min(1440, sStart + 30),
          hasExplicitEnd: sEnd !== null,
          title: sText,
          status: slot.status || 'NONE',
          markedAt: slot.markedAt || null,
          isExactSame: isSameWindow,
        });
      }
    }
    return conflicts;
  }

  function getOccupiedRangesForMeeting(dateKey, excludeIndicesSet, mStart, mEnd, resolvedSoFar = []) {
    const occupied = [];
    // 1. Requested meeting time takes priority
    if (typeof mStart === 'number' && typeof mEnd === 'number') {
      occupied.push({ start: mStart, end: mEnd, label: 'Meeting' });
    }
    // 2. Active non-excluded existing slots
    const dayData = state.days[dateKey];
    if (dayData && Array.isArray(dayData.slots)) {
      dayData.slots.forEach((slot, idx) => {
        if (!slot || isSlotEmpty(slot)) return;
        if (slot.status === 'CANCELLED') return;
        if (excludeIndicesSet && excludeIndicesSet.has(idx)) return;
        const sStart = getEffectiveSlotStart(dayData, idx);
        const sEnd = typeof slot.end === 'number' && !isNaN(slot.end) ? slot.end : null;
        if (sEnd !== null && sEnd > sStart) {
          occupied.push({
            start: sStart,
            end: sEnd,
            label: (slot.taskText || slot.text || `Slot ${idx + 1}`).trim(),
          });
        }
      });
    }
    // 3. Previously resolved destination intervals
    (resolvedSoFar || []).forEach((res) => {
      if ((res.action === 'move' || res.action === 'new_slot') && typeof res.destStart === 'number' && typeof res.destEnd === 'number') {
        occupied.push({
          start: res.destStart,
          end: res.destEnd,
          label: res.title,
        });
      }
    });
    occupied.sort((a, b) => a.start - b.start);
    return occupied;
  }

  function checkIntervalHasOverlap(occupiedRanges, startMin, endMin) {
    for (const r of occupiedRanges) {
      if (startMin < r.end && endMin > r.start) {
        return r;
      }
    }
    return null;
  }

  function getAvailableMeetingMoveSlots(dateKey, conflict, mStart, mEnd, resolvedSoFar = []) {
    const origDur = Math.max(15, (conflict.end - conflict.start) || 30);
    const excludeSet = new Set(
      (meetingDraft.conflicts || []).map((c) => c.slotIndex)
    );
    const occupied = getOccupiedRangesForMeeting(dateKey, excludeSet, mStart, mEnd, resolvedSoFar);

    const dayData = state.days[dateKey];
    const options = [];
    const seenKeys = new Set();

    function addOption(start, end, label, existingEmptyIdx = null) {
      if (start < 0 || end > 1440 || end - start < 5) return;
      if (checkIntervalHasOverlap(occupied, start, end)) return;
      const key = `${start}-${end}-${existingEmptyIdx ?? 'new'}`;
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      options.push({ start, end, label, existingEmptyIdx });
    }

    // 1. Existing empty/free slots on dayData (if they have valid start/end outside meeting)
    if (dayData && Array.isArray(dayData.slots)) {
      dayData.slots.forEach((s, idx) => {
        if (!s || !isSlotEmpty(s)) return;
        const sStart = getEffectiveSlotStart(dayData, idx);
        const sEnd = typeof s.end === 'number' && !isNaN(s.end) ? s.end : Math.min(1440, sStart + origDur);
        addOption(sStart, sEnd, `Slot ${idx + 1} (Existing Free Slot)`, idx);
      });
    }

    // 2. Compute free non-conflicting gaps between 6:00 AM (or earliest) and midnight
    const dayStartBound = Math.min(MIN_WORK_TIME, dayData && typeof dayData.startMinutes === 'number' ? dayData.startMinutes : MIN_WORK_TIME, mStart);
    const dayEndBound = 1440; // Midnight

    // Merge occupied intervals to find exact clean gaps
    const merged = [];
    occupied.forEach((r) => {
      if (merged.length === 0 || r.start > merged[merged.length - 1].end) {
        merged.push({ start: r.start, end: r.end });
      } else {
        merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, r.end);
      }
    });

    let cursor = dayStartBound;
    merged.forEach((block) => {
      if (block.start > cursor) {
        const gap = block.start - cursor;
        if (gap >= 10) {
          const suggestedEnd = Math.min(block.start, cursor + origDur);
          const tag = block.start === mStart ? 'Before Meeting' : 'Available Free Slot';
          addOption(cursor, suggestedEnd, tag);
        }
      }
      cursor = Math.max(cursor, block.end);
    });

    // After the last scheduled block (e.g., right after meeting or end of day)
    if (dayEndBound - cursor >= Math.min(origDur, 15)) {
      const suggestedEnd = Math.min(dayEndBound, cursor + origDur);
      const tag = cursor === mEnd ? 'Right After Meeting (Available Slot)' : 'Available Slot (After Schedule)';
      addOption(cursor, suggestedEnd, tag);

      // Also offer one extra slot shifted later if plenty of room remains
      if (dayEndBound - (cursor + origDur) >= origDur) {
        const laterStart = cursor + origDur;
        addOption(laterStart, Math.min(dayEndBound, laterStart + origDur), 'Later Available Slot');
      }
    }

    // Always prioritize putting the slot right after the meeting near the top if valid
    options.sort((a, b) => {
      const aAfterMeet = a.start === mEnd ? 0 : 1;
      const bAfterMeet = b.start === mEnd ? 0 : 1;
      if (aAfterMeet !== bAfterMeet) return aAfterMeet - bAfterMeet;
      return a.start - b.start;
    });

    return options;
  }

  function suggestNewSlotTiming(dateKey, conflict, mStart, mEnd, resolvedSoFar = []) {
    const origDur = Math.max(15, (conflict.end - conflict.start) || 30);
    const excludeSet = new Set((meetingDraft.conflicts || []).map((c) => c.slotIndex));
    const occupied = getOccupiedRangesForMeeting(dateKey, excludeSet, mStart, mEnd, resolvedSoFar);

    // Prefer right after the meeting if [mEnd, mEnd + origDur] is completely free
    if (mEnd + origDur <= 1440 && !checkIntervalHasOverlap(occupied, mEnd, mEnd + origDur)) {
      return { start: mEnd, end: mEnd + origDur };
    }

    // Otherwise scan after the last occupied interval or first gap >= origDur
    const available = getAvailableMeetingMoveSlots(dateKey, conflict, mStart, mEnd, resolvedSoFar);
    const fullFit = available.find((opt) => (opt.end - opt.start) >= origDur);
    if (fullFit) return { start: fullFit.start, end: fullFit.end };
    if (available.length > 0) return { start: available[0].start, end: available[0].end };

    // Fallback end of day
    const lastEnd = occupied.length > 0 ? Math.max(...occupied.map((o) => o.end)) : mEnd;
    const safeStart = Math.min(1440 - 15, lastEnd);
    return { start: safeStart, end: Math.min(1440, safeStart + origDur) };
  }

  function showMeetingStatusBanner(title, details, isError = false) {
    if (!meetingStatusBanner) return;
    meetingStatusBanner.classList.toggle('is-error', Boolean(isError));
    if (meetingStatusBannerTitle) meetingStatusBannerTitle.textContent = title;
    if (meetingStatusBannerDetails) meetingStatusBannerDetails.textContent = details;
    meetingStatusBanner.style.display = 'flex';
  }

  function hideMeetingStatusBanner() {
    if (meetingStatusBanner) {
      meetingStatusBanner.style.display = 'none';
    }
  }

  function setMeetingError(el, msg) {
    if (!el) return;
    if (msg) {
      el.textContent = msg;
      el.style.display = 'block';
    } else {
      el.textContent = '';
      el.style.display = 'none';
    }
  }

  function setMeetingAssistantStep(step) {
    meetingDraft.currentStep = step;
    if (meetingStep1) meetingStep1.style.display = step === 1 ? 'block' : 'none';
    if (meetingStep2) meetingStep2.style.display = step === 2 ? 'block' : 'none';
    if (meetingStepConflict) meetingStepConflict.style.display = step === 'conflict' ? 'block' : 'none';
    if (meetingStep3) meetingStep3.style.display = step === 3 ? 'block' : 'none';

    if (meetingStepBadge) {
      if (step === 1) meetingStepBadge.textContent = 'Step 1 of 3 · Meeting Request';
      else if (step === 2) meetingStepBadge.textContent = 'Step 2 of 3 · Select Start Time';
      else if (step === 'conflict') meetingStepBadge.textContent = 'Conflict Resolution · Existing Work';
      else meetingStepBadge.textContent = 'Step 3 of 3 · Confirm Meeting';
    }
  }

  function setConflictSubPanel(panelName) {
    if (meetingConflictChoosePanel) meetingConflictChoosePanel.style.display = panelName === 'choose' ? 'block' : 'none';
    if (meetingConflictOverflowPanel) meetingConflictOverflowPanel.style.display = panelName === 'overflow' ? 'block' : 'none';
  }

  function updateMeetingStep2Calculation(sourceField = 'start') {
    setMeetingError(meetingStep2Error, '');
    if (meetingStep2ConflictNotice) {
      meetingStep2ConflictNotice.style.display = 'none';
      meetingStep2ConflictNotice.textContent = '';
    }

    const rawStart = meetingStartTimeInput ? meetingStartTimeInput.value.trim() : '';
    const rawEnd = meetingEndTimeInput ? meetingEndTimeInput.value.trim() : '';
    if (!rawStart) {
      if (meetingCalculatedBox) meetingCalculatedBox.style.display = 'none';
      if (sourceField === 'start' && meetingEndTimeInput && !rawEnd) {
        meetingEndTimeInput.value = '';
      }
      meetingDraft.startMinutes = null;
      meetingDraft.endMinutes = null;
      return false;
    }

    const parsedStart = parseMeetingStartTime(rawStart);
    if (!parsedStart) {
      if (meetingCalculatedBox) meetingCalculatedBox.style.display = 'none';
      meetingDraft.startMinutes = null;
      meetingDraft.endMinutes = null;
      return false;
    }

    const startMins = parsedStart.minutes;
    let endMins = null;
    let durMins = meetingDraft.durationMinutes;

    if (sourceField === 'end') {
      const parsedEnd = parseMeetingStartTime(rawEnd);
      if (!parsedEnd) {
        if (meetingCalculatedBox) meetingCalculatedBox.style.display = 'none';
        meetingDraft.startMinutes = startMins;
        meetingDraft.endMinutes = null;
        return false;
      }
      endMins = parsedEnd.minutes;
      if (endMins <= startMins || (endMins - startMins) < 5) {
        if (meetingCalculatedBox) meetingCalculatedBox.style.display = 'none';
        meetingDraft.startMinutes = startMins;
        meetingDraft.endMinutes = null;
        setMeetingError(
          meetingStep2Error,
          meetingAssistantLang === 'ta'
            ? 'முடியும் நேரம் தொடங்கும் நேரத்தை விட குறைந்தது 5 நிமிடங்கள் அதிகமாக இருக்க வேண்டும்.'
            : 'Ending time must be at least 5 minutes after starting time.'
        );
        return false;
      }
      durMins = endMins - startMins;
      meetingDraft.durationMinutes = durMins;
    } else {
      if (typeof durMins !== 'number' || durMins < 5) {
        const parsedEnd = rawEnd ? parseMeetingStartTime(rawEnd) : null;
        if (parsedEnd && parsedEnd.minutes > startMins) {
          endMins = parsedEnd.minutes;
          durMins = endMins - startMins;
          meetingDraft.durationMinutes = durMins;
        } else {
          durMins = 30;
          meetingDraft.durationMinutes = 30;
          endMins = startMins + durMins;
        }
      } else {
        endMins = startMins + durMins;
      }
      if (meetingEndTimeInput && endMins <= 1440) {
        meetingEndTimeInput.value = formatMinutesTo12Hour(endMins);
      }
    }

    if (endMins > 1440) {
      if (meetingCalculatedBox) meetingCalculatedBox.style.display = 'none';
      meetingDraft.startMinutes = startMins;
      meetingDraft.endMinutes = null;
      setMeetingError(
        meetingStep2Error,
        meetingAssistantLang === 'ta'
          ? 'மீட்டிங் முடியும் நேரம் நள்ளிரவு 12:00 AM-ஐத் தாண்டக்கூடாது.'
          : 'Meeting end time cannot extend past midnight (12:00 AM). Choose an earlier start time or shorter duration.'
      );
      return false;
    }

    meetingDraft.startMinutes = startMins;
    meetingDraft.endMinutes = endMins;

    if (meetingCalculatedBox) {
      const sStr = formatMinutesTo12Hour(startMins);
      const eStr = formatMinutesTo12Hour(endMins);
      meetingCalculatedBox.textContent = `Calculated Time: ${sStr} – ${eStr} (${formatMeetingDurationLabel(durMins)})`;
      meetingCalculatedBox.style.display = 'block';
    }

    // Inform user live in Step 2 if overlap exists with existing work on the selected date
    const conflicts = getMeetingConflicts(meetingDraft.dateKey, startMins, endMins);
    if (conflicts.length > 0 && meetingStep2ConflictNotice) {
      const c = conflicts[0];
      const cRange = `${formatMinutesTo12Hour(c.start)} – ${formatMinutesTo12Hour(c.end)}`;
      meetingStep2ConflictNotice.innerHTML = '';
      const p1 = document.createElement('p');
      p1.className = 'meeting-assistant-prompt-title';
      p1.style.color = 'inherit';
      p1.textContent = conflicts.length === 1
        ? `Overlaps with Slot ${c.slotNumber} (${cRange}: "${c.title}")`
        : `Overlaps with ${conflicts.length} existing work slots (starting with Slot ${c.slotNumber})`;
      const p2 = document.createElement('p');
      p2.className = 'meeting-assistant-prompt-sub';
      p2.style.color = 'inherit';
      p2.textContent = 'Clicking Book Meeting will let you choose Override or Cancel.';
      meetingStep2ConflictNotice.appendChild(p1);
      meetingStep2ConflictNotice.appendChild(p2);
      meetingStep2ConflictNotice.style.display = 'block';
    }

    return true;
  }

  function openMeetingAssistantDialog(initialDateKey = null) {
    meetingTitleManuallyEdited = false;
    hideMeetingStatusBanner();
    const validDateKey = (typeof initialDateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(initialDateKey))
      ? initialDateKey
      : null;
    const defaultDateKey = validDateKey || selectedDateKey || getLocalDateKey(todayDate);
    const defaultLang = (typeof reminderSettings !== 'undefined' && reminderSettings && reminderSettings.defaultLang)
      ? reminderSettings.defaultLang
      : meetingAssistantLang;

    meetingDraft = {
      dateKey: defaultDateKey,
      requestRaw: '',
      title: 'Meeting',
      clientName: '',
      details: '',
      reminderMessage: '',
      reminderLang: defaultLang === 'ta' ? 'ta' : 'en',
      durationMinutes: null,
      startMinutes: null,
      endMinutes: null,
      currentStep: 1,
      conflicts: [],
      conflictIndex: 0,
      resolutions: [],
      overridePlan: null,
    };
    setMeetingAssistantLanguage(meetingDraft.reminderLang);

    if (meetingDateInput) meetingDateInput.value = defaultDateKey;
    if (meetingRequestInput) meetingRequestInput.value = '';
    if (meetingDurationInput) meetingDurationInput.value = '';
    if (meetingDurationBox) meetingDurationBox.style.display = 'none';
    if (meetingTitleInput) meetingTitleInput.value = 'Meeting';
    if (meetingClientInput) meetingClientInput.value = '';
    if (meetingDetailsInput) meetingDetailsInput.value = '';
    if (meetingReminderMsgInput) meetingReminderMsgInput.value = '';
    if (meetingStartTimeInput) meetingStartTimeInput.value = '';
    if (meetingEndTimeInput) meetingEndTimeInput.value = '';
    if (meetingCalculatedBox) meetingCalculatedBox.style.display = 'none';
    if (meetingStep2ConflictNotice) meetingStep2ConflictNotice.style.display = 'none';

    meetingDurationChips.forEach((chip) => chip.classList.remove('active'));
    setMeetingError(meetingStep1Error, '');
    setMeetingError(meetingStep2Error, '');
    setMeetingError(meetingConflictError, '');
    setMeetingError(meetingOverflowError, '');
    setMeetingError(meetingStep3Error, '');

    updateMeetingLocalizedPrompts();
    setMeetingAssistantStep(1);

    if (meetingAssistantDialog) {
      if (typeof meetingAssistantDialog.showModal === 'function') {
        meetingAssistantDialog.showModal();
      } else {
        meetingAssistantDialog.setAttribute('open', '');
      }
      if (meetingRequestInput) {
        setTimeout(() => meetingRequestInput.focus(), 40);
      }
    }
  }

  function closeMeetingAssistantDialog() {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (e) {}
    }
    if (meetingAssistantDialog) {
      if (typeof meetingAssistantDialog.close === 'function') {
        meetingAssistantDialog.close();
      } else {
        meetingAssistantDialog.removeAttribute('open');
      }
    }
  }

  function handleMeetingStep1Next() {
    setMeetingError(meetingStep1Error, '');
    const chosenDate = meetingDateInput && meetingDateInput.value ? meetingDateInput.value.trim() : getLocalDateKey(todayDate);
    meetingDraft.dateKey = chosenDate;

    const reqText = meetingRequestInput ? meetingRequestInput.value.trim() : '';
    const durInputVal = meetingDurationInput ? meetingDurationInput.value.trim() : '';

    // Parse request text (if entered)
    const parsedReq = parseMeetingRequest(reqText);
    meetingDraft.requestRaw = reqText;
    if (meetingTitleManuallyEdited) {
      const manualTitle = meetingTitleInput ? meetingTitleInput.value.trim() : '';
      meetingDraft.title = manualTitle || 'Meeting';
    } else if (parsedReq.title) {
      meetingDraft.title = parsedReq.title;
    }

    // Determine duration from either explicit duration follow-up input OR parsed from request
    let duration = null;
    if (durInputVal) {
      duration = parseMeetingDuration(durInputVal, true);
    }
    if (duration === null && parsedReq.durationMinutes !== null) {
      duration = parsedReq.durationMinutes;
    }

    if (duration === null) {
      if (meetingDurationBox) {
        meetingDurationBox.style.display = 'block';
      }
      speakMeetingAssistant('How long is your meeting?', 'உங்கள் மீட்டிங் எவ்வளவு நேரம்?');
      if (durInputVal) {
        setMeetingError(
          meetingStep1Error,
          meetingAssistantLang === 'ta'
            ? 'சரியான நேர அளவை உள்ளிடவும் (உதாரணம்: 30 minutes அல்லது 1 hour).'
            : 'Please enter a valid duration (e.g. 30 minutes or 1 hour).'
        );
      } else if (meetingDurationInput) {
        meetingDurationInput.focus();
      }
      return;
    }

    if (duration < 5 || duration > 720) {
      setMeetingError(
        meetingStep1Error,
        meetingAssistantLang === 'ta'
          ? 'மீட்டிங் நேரம் குறைந்தது 5 நிமிடம் முதல் 12 மணி நேரத்திற்குள் இருக்க வேண்டும்.'
          : 'Meeting duration must be between 5 minutes and 12 hours (720 minutes).'
      );
      if (meetingDurationBox) meetingDurationBox.style.display = 'block';
      return;
    }

    meetingDraft.durationMinutes = duration;
    if (!meetingTitleManuallyEdited && meetingTitleInput) {
      meetingTitleInput.value = meetingDraft.title || 'Meeting';
    }
    if (meetingStartTimeInput && !meetingStartTimeInput.value.trim() && parsedReq.startMinutes !== null) {
      meetingStartTimeInput.value = formatMinutesTo12Hour(parsedReq.startMinutes);
    }

    // Move to Step 2: Select Start Time
    if (meetingStep2SummaryText) {
      const dateDisplay = formatFullDisplayDate(parseLocalDateKey(meetingDraft.dateKey));
      meetingStep2SummaryText.textContent = `${dateDisplay} · ${meetingDraft.title} · Duration: ${formatMeetingDurationLabel(duration)}`;
    }
    setMeetingAssistantStep(2);
    updateMeetingStep2Calculation();

    speakMeetingAssistant(
      `Duration set to ${duration} minutes. Please select your meeting start time.`,
      `மீட்டிங் நேரம் ${duration} நிமிடங்கள். தொடங்கும் நேரத்தைத் தேர்வு செய்யவும்.`
    );
    if (meetingStartTimeInput) {
      setTimeout(() => meetingStartTimeInput.focus(), 40);
    }
  }

  function buildFreeIntervals(rangeStart, rangeEnd, occupiedList) {
    if (rangeEnd <= rangeStart) return [];
    const clipped = (occupiedList || [])
      .map((o) => ({ start: Math.max(rangeStart, o.start), end: Math.min(rangeEnd, o.end) }))
      .filter((o) => o.end > o.start)
      .sort((a, b) => a.start - b.start);

    const merged = [];
    clipped.forEach((o) => {
      if (merged.length === 0 || o.start > merged[merged.length - 1].end) {
        merged.push({ start: o.start, end: o.end });
      } else {
        merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, o.end);
      }
    });

    const gaps = [];
    let cursor = rangeStart;
    merged.forEach((b) => {
      if (b.start > cursor) gaps.push({ start: cursor, end: b.start });
      cursor = Math.max(cursor, b.end);
    });
    if (cursor < rangeEnd) gaps.push({ start: cursor, end: rangeEnd });
    return gaps;
  }

  /**
   * Computes non-overlapping schedule rearrangement when a new meeting [mStart, mEnd) overrides existing work.
   * Respects day boundaries [workDayStart, workDayEnd], preserves COMPLETED/CANCELLED history & task order,
   * and returns either a clean fit or explicit overflow plans requiring user confirmation (never silent drops).
   */
  function computeOverrideRearrangement(dayData, mStart, mEnd) {
    const rawSlots = dayData && Array.isArray(dayData.slots) ? dayData.slots : [];
    const cancelledSlots = [];
    const activeItems = [];

    rawSlots.forEach((s, idx) => {
      if (!s || isSlotEmpty(s)) return;
      if (s.status === 'CANCELLED') {
        cancelledSlots.push({ ...s });
        return;
      }
      const sStart = getEffectiveSlotStart(dayData, idx);
      const sEnd = typeof s.end === 'number' && !isNaN(s.end) && s.end > sStart
        ? s.end
        : Math.min(1440, sStart + 30);
      activeItems.push({
        origIndex: idx,
        slot: { ...s },
        sStart,
        sEnd,
        origDur: Math.max(5, sEnd - sStart),
        overlapsMeeting: mStart < sEnd && mEnd > sStart,
      });
    });

    activeItems.sort((a, b) => (a.sStart !== b.sStart ? a.sStart - b.sStart : a.origIndex - b.origIndex));

    const rawDayStart = dayData && typeof dayData.startMinutes === 'number' ? dayData.startMinutes : MIN_WORK_TIME;
    const rawDayEnd = dayData && typeof dayData.endMinutes === 'number' ? dayData.endMinutes : MAX_WORK_TIME;
    const minActiveStart = activeItems.length > 0 ? Math.min(...activeItems.map((a) => a.sStart)) : rawDayStart;
    const workDayStart = Math.min(rawDayStart, minActiveStart);
    const workDayEnd = rawDayEnd;

    // Keep COMPLETED slots fixed unless they directly collide with the priority meeting itself
    const fixedCompleted = activeItems.filter((a) => a.slot.status === 'COMPLETED' && !a.overlapsMeeting);
    const movableAll = activeItems.filter((a) => !(a.slot.status === 'COMPLETED' && !a.overlapsMeeting));

    // Helper: greedily pack an ordered list of tasks across free intervals [start, end] keeping full durations
    function packOrderedIntoGaps(tasks, baseGaps) {
      const pool = baseGaps.map((g) => ({ start: g.start, end: g.end }));
      const placed = [];
      for (const item of tasks) {
        let fitted = false;
        for (let gi = 0; gi < pool.length; gi++) {
          const g = pool[gi];
          if (g.end - g.start >= item.origDur) {
            const pStart = g.start;
            const pEnd = g.start + item.origDur;
            placed.push({
              ...item.slot,
              start: pStart,
              end: pEnd,
              origStart: item.sStart,
              origEnd: item.sEnd,
            });
            g.start = pEnd;
            fitted = true;
            break;
          }
        }
        if (!fitted) return null;
      }
      return placed;
    }

    // Strategy A: Keep pre-meeting non-conflicting movable items anchored in place; pack conflicting & subsequent items into [mEnd, workDayEnd]
    const preAnchorItems = movableAll.filter((a) => !a.overlapsMeeting && a.sEnd <= mStart);
    const postOrConflictingItems = movableAll.filter((a) => a.overlapsMeeting || a.sEnd > mStart);

    const occupiedAfterMeetFixed = [
      { start: mStart, end: mEnd },
      ...fixedCompleted.map((c) => ({ start: c.sStart, end: c.sEnd })),
    ];
    const gapsAfterMeetWithinDay = buildFreeIntervals(mEnd, workDayEnd, occupiedAfterMeetFixed);
    const packedA = packOrderedIntoGaps(postOrConflictingItems, gapsAfterMeetWithinDay);

    if (packedA) {
      const resultSlots = [
        ...cancelledSlots,
        ...fixedCompleted.map((c) => ({ ...c.slot, start: c.sStart, end: c.sEnd, origStart: c.sStart, origEnd: c.sEnd })),
        ...preAnchorItems.map((p) => ({ ...p.slot, start: p.sStart, end: p.sEnd, origStart: p.sStart, origEnd: p.sEnd })),
        ...packedA,
      ];
      return {
        fitsWithinWorkingHours: true,
        workDayStart,
        workDayEnd,
        slots: resultSlots,
      };
    }

    // Strategy B: Use ALL available free slots across [workDayStart, workDayEnd] around meeting + fixed COMPLETED slots
    const fixedOccupiedFullDay = [
      { start: mStart, end: mEnd },
      ...fixedCompleted.map((c) => ({ start: c.sStart, end: c.sEnd })),
    ];
    const fullDayFreeGaps = buildFreeIntervals(workDayStart, workDayEnd, fixedOccupiedFullDay);
    const packedB = packOrderedIntoGaps(movableAll, fullDayFreeGaps);

    if (packedB) {
      const resultSlots = [
        ...cancelledSlots,
        ...fixedCompleted.map((c) => ({ ...c.slot, start: c.sStart, end: c.sEnd, origStart: c.sStart, origEnd: c.sEnd })),
        ...packedB,
      ];
      return {
        fitsWithinWorkingHours: true,
        workDayStart,
        workDayEnd,
        slots: resultSlots,
      };
    }

    // Overflow detected: cannot fit all displaced tasks at full durations inside [workDayStart, workDayEnd].
    // Compute non-destructive confirmation options: (1) Extend working hours up to midnight, (2) Fit proportionally within [workDayStart, workDayEnd].
    const extendGapsA = buildFreeIntervals(mEnd, 1440, occupiedAfterMeetFixed);
    const packedExtA = packOrderedIntoGaps(postOrConflictingItems, extendGapsA);
    let extendPlan = null;
    if (packedExtA) {
      const allExtSlots = [
        ...cancelledSlots,
        ...fixedCompleted.map((c) => ({ ...c.slot, start: c.sStart, end: c.sEnd, origStart: c.sStart, origEnd: c.sEnd })),
        ...preAnchorItems.map((p) => ({ ...p.slot, start: p.sStart, end: p.sEnd, origStart: p.sStart, origEnd: p.sEnd })),
        ...packedExtA,
      ];
      const maxExtEnd = Math.max(workDayEnd, mEnd, ...allExtSlots.map((s) => (typeof s.end === 'number' ? s.end : 0)));
      extendPlan = { slots: allExtSlots, newDayStart: workDayStart, newDayEnd: maxExtEnd };
    } else {
      const extendGapsB = buildFreeIntervals(workDayStart, 1440, fixedOccupiedFullDay);
      const packedExtB = packOrderedIntoGaps(movableAll, extendGapsB);
      if (packedExtB) {
        const allExtSlots = [
          ...cancelledSlots,
          ...fixedCompleted.map((c) => ({ ...c.slot, start: c.sStart, end: c.sEnd, origStart: c.sStart, origEnd: c.sEnd })),
          ...packedExtB,
        ];
        const maxExtEnd = Math.max(workDayEnd, mEnd, ...allExtSlots.map((s) => (typeof s.end === 'number' ? s.end : 0)));
        extendPlan = { slots: allExtSlots, newDayStart: workDayStart, newDayEnd: maxExtEnd };
      }
    }

    // Fit plan: keep 100% of movable tasks inside [workDayStart, workDayEnd] by scaling durations proportionally (>= 5 min each)
    let fitPlan = null;
    const totalFreeWithinDay = fullDayFreeGaps.reduce((acc, g) => acc + (g.end - g.start), 0);
    if (movableAll.length > 0 && totalFreeWithinDay >= movableAll.length * 5) {
      const usableGaps = fullDayFreeGaps.filter((g) => g.end - g.start >= 5);
      const usableFree = usableGaps.reduce((acc, g) => acc + (g.end - g.start), 0);
      if (usableGaps.length > 0 && usableFree >= movableAll.length * 5) {
        // Assign tasks sequentially to usableGaps proportional to gap size
        const buckets = usableGaps.map((g) => ({ gap: g, tasks: [] }));
        const totalOrig = movableAll.reduce((acc, m) => acc + m.origDur, 0) || movableAll.length;
        let gIdx = 0;
        let cumFreeBefore = usableGaps[0].end - usableGaps[0].start;
        let cumOrig = 0;

        movableAll.forEach((item, tIdx) => {
          const remainingTasks = movableAll.length - tIdx;
          const remainingOrigRatio = (cumOrig + item.origDur * 0.5) / totalOrig;
          const targetFreeMark = remainingOrigRatio * usableFree;

          while (gIdx < buckets.length - 1 && targetFreeMark > cumFreeBefore) {
            const laterFree = usableGaps.slice(gIdx + 1).reduce((acc, g) => acc + (g.end - g.start), 0);
            if (laterFree >= remainingTasks * 5) {
              gIdx++;
              cumFreeBefore += usableGaps[gIdx].end - usableGaps[gIdx].start;
            } else {
              break;
            }
          }
          // Ensure current bucket doesn't starve if earlier bucket exceeded capacity
          const curCap = usableGaps[gIdx].end - usableGaps[gIdx].start;
          if ((buckets[gIdx].tasks.length + 1) * 5 > curCap && gIdx < buckets.length - 1) {
            gIdx++;
            cumFreeBefore += usableGaps[gIdx].end - usableGaps[gIdx].start;
          }
          buckets[gIdx].tasks.push(item);
          cumOrig += item.origDur;
        });

        const fitMovable = [];
        let fitValid = true;
        buckets.forEach((b) => {
          if (b.tasks.length === 0) return;
          const gLen = b.gap.end - b.gap.start;
          if (gLen < b.tasks.length * 5) {
            fitValid = false;
            return;
          }
          const bOrigSum = b.tasks.reduce((acc, t) => acc + t.origDur, 0) || b.tasks.length;
          let allocated = 0;
          const durs = b.tasks.map((t, idx) => {
            const minReserveAfter = (b.tasks.length - idx - 1) * 5;
            if (idx === b.tasks.length - 1) {
              return gLen - allocated;
            }
            const rawShare = Math.floor((t.origDur / bOrigSum) * gLen);
            const clamped = Math.max(5, Math.min(gLen - allocated - minReserveAfter, rawShare));
            allocated += clamped;
            return clamped;
          });
          let tCursor = b.gap.start;
          b.tasks.forEach((t, idx) => {
            fitMovable.push({
              ...t.slot,
              start: tCursor,
              end: tCursor + durs[idx],
              origStart: t.sStart,
              origEnd: t.sEnd,
            });
            tCursor += durs[idx];
          });
        });

        if (fitValid && fitMovable.length === movableAll.length) {
          fitPlan = {
            slots: [
              ...cancelledSlots,
              ...fixedCompleted.map((c) => ({ ...c.slot, start: c.sStart, end: c.sEnd, origStart: c.sStart, origEnd: c.sEnd })),
              ...fitMovable,
            ],
            newDayStart: workDayStart,
            newDayEnd: Math.max(workDayEnd, mEnd),
          };
        }
      }
    }

    const totalNeededMins = movableAll.reduce((acc, m) => acc + m.origDur, 0);
    return {
      fitsWithinWorkingHours: false,
      workDayStart,
      workDayEnd,
      totalNeededMins,
      totalFreeWithinDay,
      extendPlan,
      fitPlan,
    };
  }

  function renderCurrentConflictScreen() {
    const conflicts = meetingDraft.conflicts || [];
    if (conflicts.length === 0) {
      executeMeetingBookingAndSave(null, 'Meeting booked successfully!');
      return;
    }

    const mRange = `${formatMinutesTo12Hour(meetingDraft.startMinutes)} – ${formatMinutesTo12Hour(meetingDraft.endMinutes)}`;
    setMeetingError(meetingConflictError, '');
    setMeetingError(meetingOverflowError, '');

    if (meetingConflictHeaderTitle) {
      meetingConflictHeaderTitle.textContent = conflicts.length > 1
        ? `⚠️ Scheduling Conflict (${conflicts.length} Overlapping Tasks)`
        : '⚠️ Scheduling Conflict Detected';
    }
    if (meetingConflictHeaderSub) {
      meetingConflictHeaderSub.textContent = '⚠️ This time is already occupied by another task. There is a scheduling conflict. Would you like to override the existing schedule or cancel this meeting?';
    }

    if (meetingConflictList) {
      meetingConflictList.innerHTML = '';
      conflicts.forEach((c) => {
        const line = document.createElement('div');
        line.style.marginBottom = '4px';
        const cRange = `${formatMinutesTo12Hour(c.start)} – ${formatMinutesTo12Hour(c.end)}`;
        line.textContent = `• Slot ${c.slotNumber}: "${c.title}" (${cRange})`;
        meetingConflictList.appendChild(line);
      });
    }

    if (meetingConflictMeetingInfo) {
      const clientSuffix = meetingDraft.clientName ? ` · With ${meetingDraft.clientName}` : '';
      meetingConflictMeetingInfo.textContent = `${meetingDraft.title} (${mRange})${clientSuffix}`;
    }

    setConflictSubPanel('choose');
    setMeetingAssistantStep('conflict');

    speakMeetingAssistant(
      `This time is already occupied by ${conflicts[0].title}. Would you like to override the existing schedule or cancel this meeting?`,
      `இந்த நேரம் ஏற்கனவே ${conflicts[0].title} வேலையால் நிரம்பியுள்ளது. அட்டவணையை மாற்றி மீட்டிங் சேர்க்கவா அல்லது ரத்து செய்யவா?`
    );
  }

  function openMeetingOverflowConfirmationPanel(plan) {
    meetingDraft.overridePlan = plan;
    setMeetingError(meetingOverflowError, '');
    const startLabel = formatMinutesTo12Hour(plan.workDayStart);
    const endLabel = formatMinutesTo12Hour(plan.workDayEnd);

    if (meetingOverflowWarningText) {
      const deficit = Math.max(0, plan.totalNeededMins - plan.totalFreeWithinDay);
      meetingOverflowWarningText.textContent =
        `Displaced tasks require ${plan.totalNeededMins} minutes, which exceeds the ${plan.totalFreeWithinDay} minutes available within your existing working hours (${startLabel} – ${endLabel}) by ${deficit} minutes. Please choose how to proceed without dropping any task:`;
    }

    const previewSource = plan.extendPlan || plan.fitPlan;
    if (meetingOverflowPreviewList) {
      meetingOverflowPreviewList.innerHTML = '';
      if (previewSource && Array.isArray(previewSource.slots)) {
        const activePreview = [
          ...previewSource.slots.filter((s) => s.status !== 'CANCELLED'),
          { start: meetingDraft.startMinutes, end: meetingDraft.endMinutes, taskText: `${meetingDraft.title} (New Meeting)`, isNewMeeting: true },
        ].sort((a, b) => (a.start || 0) - (b.start || 0));

        activePreview.forEach((item) => {
          const row = document.createElement('div');
          row.className = 'overrun-preview-item';
          const rangeStr = `${formatMinutesTo12Hour(item.start)} – ${formatMinutesTo12Hour(item.end)}`;
          const titleStrong = document.createElement('strong');
          titleStrong.textContent = item.taskText || item.text || 'Task';
          row.appendChild(titleStrong);
          const timeDiv = document.createElement('div');
          if (item.isNewMeeting) {
            timeDiv.textContent = `${rangeStr} · Reserved Meeting`;
            timeDiv.style.color = '#16a34a';
          } else if (typeof item.origStart === 'number' && (item.origStart !== item.start || item.origEnd !== item.end)) {
            timeDiv.textContent = `${formatMinutesTo12Hour(item.origStart)} – ${formatMinutesTo12Hour(item.origEnd)}  →  ${rangeStr}`;
          } else {
            timeDiv.textContent = `${rangeStr} · Unchanged`;
          }
          row.appendChild(timeDiv);
          meetingOverflowPreviewList.appendChild(row);
        });
      }
    }

    if (meetingOverflowExtendBtn) {
      meetingOverflowExtendBtn.style.display = plan.extendPlan ? 'inline-flex' : 'none';
    }
    if (meetingOverflowFitBtn) {
      meetingOverflowFitBtn.style.display = plan.fitPlan ? 'inline-flex' : 'none';
    }

    setConflictSubPanel('overflow');
  }

  async function handleMeetingOverrideClick() {
    setMeetingError(meetingConflictError, '');
    const dateKey = meetingDraft.dateKey;
    loadFromLocalStorage();
    const existingDay = state.days[dateKey] || null;
    const plan = computeOverrideRearrangement(existingDay, meetingDraft.startMinutes, meetingDraft.endMinutes);

    if (plan.fitsWithinWorkingHours) {
      await executeMeetingBookingAndSave(
        plan.slots,
        'Meeting booked successfully! Your existing work schedule has been automatically adjusted.',
        plan.workDayStart,
        plan.workDayEnd,
        meetingConflictError
      );
      return;
    }

    // Cannot fit all displaced tasks cleanly within existing [Starting Time, Ending Time] -> ask confirmation explicitly
    if (!plan.extendPlan && !plan.fitPlan) {
      setMeetingError(
        meetingConflictError,
        'Could not rearrange all existing tasks within today before midnight (12:00 AM). Please choose another meeting time or shorter duration.'
      );
      return;
    }

    openMeetingOverflowConfirmationPanel(plan);
  }

  function openFinalMeetingConfirmScreen() {
    const sStr = formatMinutesTo12Hour(meetingDraft.startMinutes);
    const eStr = formatMinutesTo12Hour(meetingDraft.endMinutes);
    const durLabel = formatMeetingDurationLabel(meetingDraft.durationMinutes);
    const dateDisplay = formatFullDisplayDate(parseLocalDateKey(meetingDraft.dateKey));

    if (meetingConfirmDate) meetingConfirmDate.textContent = dateDisplay;
    if (meetingConfirmTitle) meetingConfirmTitle.textContent = meetingDraft.title;
    if (meetingConfirmRange) meetingConfirmRange.textContent = `${sStr} – ${eStr}`;
    if (meetingConfirmStart) meetingConfirmStart.textContent = sStr;
    if (meetingConfirmEnd) meetingConfirmEnd.textContent = eStr;
    if (meetingConfirmDuration) meetingConfirmDuration.textContent = durLabel;

    // Show optional client, details, reminder language & custom reminder message
    if (meetingConfirmExtraBlock) {
      const hasClient = Boolean(meetingDraft.clientName);
      const hasDetails = Boolean(meetingDraft.details);
      const langName = (meetingDraft.reminderLang === 'ta') ? 'தமிழ் (Tamil)' : 'English';
      const msgPreview = meetingDraft.reminderMessage
        ? `"${meetingDraft.reminderMessage}" (${langName})`
        : `Auto voice reminder (${langName})`;

      if (meetingConfirmClientLabel) meetingConfirmClientLabel.style.display = hasClient ? 'block' : 'none';
      if (meetingConfirmClient) {
        meetingConfirmClient.style.display = hasClient ? 'block' : 'none';
        meetingConfirmClient.textContent = meetingDraft.clientName || '';
      }
      if (meetingConfirmDetailsLabel) meetingConfirmDetailsLabel.style.display = hasDetails ? 'block' : 'none';
      if (meetingConfirmDetails) {
        meetingConfirmDetails.style.display = hasDetails ? 'block' : 'none';
        meetingConfirmDetails.textContent = meetingDraft.details || '';
      }
      if (meetingConfirmReminderInfo) {
        meetingConfirmReminderInfo.textContent = msgPreview;
      }
      meetingConfirmExtraBlock.style.display = 'block';
    }

    // Show conflict resolution details if conflicts existed
    const resolutions = meetingDraft.resolutions || [];
    if (meetingConfirmResolutionBlock) {
      if (resolutions.length > 0) {
        const actionSummaries = [];
        const destSummaries = [];

        resolutions.forEach((r) => {
          const oldRange = `${formatMinutesTo12Hour(r.oldStart)} – ${formatMinutesTo12Hour(r.oldEnd)}`;
          if (r.action === 'move') {
            actionSummaries.push(`Moved Slot ${r.slotNumber} ("${r.title}", was ${oldRange})`);
            destSummaries.push(r.destSlotLabel || `${formatMinutesTo12Hour(r.destStart)} – ${formatMinutesTo12Hour(r.destEnd)}`);
          } else if (r.action === 'new_slot') {
            actionSummaries.push(`Added Slot ${r.slotNumber} ("${r.title}", was ${oldRange}) to a new slot`);
            destSummaries.push(r.destSlotLabel || `${formatMinutesTo12Hour(r.destStart)} – ${formatMinutesTo12Hour(r.destEnd)}`);
          } else if (r.action === 'cancel') {
            actionSummaries.push(`Cancelled Slot ${r.slotNumber} ("${r.title}", ${oldRange}) — marked Cancelled in red`);
          }
        });

        if (meetingConfirmConflictSummary) {
          meetingConfirmConflictSummary.textContent = actionSummaries.join(' | ');
        }
        if (destSummaries.length > 0) {
          if (meetingConfirmDestLabel) meetingConfirmDestLabel.style.display = 'block';
          if (meetingConfirmDestSlot) {
            meetingConfirmDestSlot.textContent = destSummaries.join(' | ');
            meetingConfirmDestSlot.style.display = 'block';
          }
        } else {
          if (meetingConfirmDestLabel) meetingConfirmDestLabel.style.display = 'none';
          if (meetingConfirmDestSlot) meetingConfirmDestSlot.style.display = 'none';
        }
        meetingConfirmResolutionBlock.style.display = 'block';
      } else {
        meetingConfirmResolutionBlock.style.display = 'none';
      }
    }

    setMeetingError(meetingStep3Error, '');
    setMeetingAssistantStep(3);

    speakMeetingAssistant(
      `Confirm meeting from ${sStr} to ${eStr}, duration ${durLabel}.`,
      `${sStr} முதல் ${eStr} வரை, ${meetingDraft.durationMinutes} நிமிட மீட்டிங்கை உறுதி செய்யவும்.`
    );
  }

  async function handleMeetingStep2Next() {
    setMeetingError(meetingStep2Error, '');
    const customTitle = meetingTitleInput ? meetingTitleInput.value.trim() : '';
    meetingDraft.title = customTitle || meetingDraft.title || 'Meeting';
    meetingDraft.clientName = meetingClientInput ? meetingClientInput.value.trim() : '';
    meetingDraft.details = meetingDetailsInput ? meetingDetailsInput.value.trim() : '';
    meetingDraft.reminderMessage = meetingReminderMsgInput ? meetingReminderMsgInput.value.trim() : '';
    meetingDraft.reminderLang = meetingAssistantLang === 'ta' ? 'ta' : 'en';

    const rawStart = meetingStartTimeInput ? meetingStartTimeInput.value.trim() : '';
    if (!rawStart) {
      setMeetingError(
        meetingStep2Error,
        meetingAssistantLang === 'ta'
          ? 'மீட்டிங் தொடங்கும் நேரத்தைத் தேர்வு செய்யவும் அல்லது "Now" பொத்தானை அழுத்தவும்.'
          : 'Please enter a starting time, speak it, or click "Now".'
      );
      return;
    }

    const parsedStart = parseMeetingStartTime(rawStart);
    if (!parsedStart) {
      setMeetingError(
        meetingStep2Error,
        meetingAssistantLang === 'ta'
          ? 'தவறான நேரம். உதாரணம்: 10:00 AM அல்லது "Now".'
          : 'Could not recognize start time. Enter a time like 10:00 AM or click "Now".'
      );
      return;
    }

    if (meetingStartTimeInput) {
      meetingStartTimeInput.value = formatMinutesTo12Hour(parsedStart.minutes);
    }

    const rawEnd = meetingEndTimeInput ? meetingEndTimeInput.value.trim() : '';
    const ok = updateMeetingStep2Calculation(rawEnd ? 'end' : 'start');
    if (!ok) return;

    const dateKey = meetingDraft.dateKey;
    const mStart = meetingDraft.startMinutes;
    const mEnd = meetingDraft.endMinutes;

    // Ensure latest saved schedule for selected date is loaded before conflict/duplicate check
    loadFromLocalStorage();
    if (supabaseClient && currentUserId && currentUserId !== 'anonymous' && !state.days[dateKey]) {
      try {
        await loadRange(dateKey, dateKey);
      } catch (e) {
        // Proceed with local data if offline
      }
    }

    // Prevent duplicate meeting bookings on the same date/time/title
    const existingDay = state.days[dateKey];
    if (existingDay && Array.isArray(existingDay.slots)) {
      const mTitleLower = (meetingDraft.title || 'Meeting').trim().toLowerCase();
      const dupMeeting = existingDay.slots.find((s, idx) => {
        if (!s || isSlotEmpty(s) || s.status === 'CANCELLED') return false;
        const sStart = getEffectiveSlotStart(existingDay, idx);
        const sEnd = typeof s.end === 'number' && !isNaN(s.end) ? s.end : null;
        const tText = (s.taskText || s.text || '').trim().toLowerCase();
        return sStart === mStart && sEnd === mEnd && tText === mTitleLower;
      });
      if (dupMeeting) {
        setMeetingError(meetingStep2Error, 'A duplicate meeting with the same title and time is already scheduled on this date.');
        return;
      }
    }

    // Check for any partial or complete overlaps with existing work slots or meetings
    const conflicts = getMeetingConflicts(dateKey, mStart, mEnd);
    meetingDraft.conflicts = conflicts;
    meetingDraft.conflictIndex = 0;
    meetingDraft.resolutions = [];
    meetingDraft.overridePlan = null;

    if (conflicts.length > 0) {
      // Occupied: DO NOT save automatically — display conflict warning with Override & Cancel only
      renderCurrentConflictScreen();
    } else {
      // Selected meeting time is free: book and save immediately
      await executeMeetingBookingAndSave(null, 'Meeting booked successfully!', null, null, meetingStep2Error);
    }
  }

  async function executeMeetingBookingAndSave(
    rearrangedSlotsOrNull,
    successBannerTitle,
    overrideDayStart = null,
    overrideDayEnd = null,
    targetErrorEl = meetingStep3Error
  ) {
    setMeetingError(targetErrorEl, '');
    const dateKey = meetingDraft.dateKey;
    const mStart = meetingDraft.startMinutes;
    const mEnd = meetingDraft.endMinutes;
    const mDur = meetingDraft.durationMinutes;
    const mTitle = (meetingDraft.title || 'Meeting').trim();

    if (!dateKey || mStart === null || mEnd === null || mEnd <= mStart || mDur < 5) {
      setMeetingError(targetErrorEl, 'Invalid meeting details. Please check your date, start time, and end time.');
      return false;
    }

    const actionButtons = [
      meetingStep2NextBtn,
      meetingConflictOverrideBtn,
      meetingOverflowExtendBtn,
      meetingOverflowFitBtn,
      meetingConfirmSaveBtn,
    ].filter(Boolean);
    actionButtons.forEach((btn) => { btn.disabled = true; });

    const prevDaySnapshot = state.days[dateKey] ? JSON.parse(JSON.stringify(state.days[dateKey])) : null;
    const hadDayPreviously = Boolean(state.days[dateKey]);

    try {
      loadFromLocalStorage();
      const postLoadSnapshot = state.days[dateKey] ? JSON.parse(JSON.stringify(state.days[dateKey])) : prevDaySnapshot;
      const existingDay = state.days[dateKey];

      let baseSlots;
      if (Array.isArray(rearrangedSlotsOrNull)) {
        // Use rearranged slots & strip temporary preview markers (`origStart`/`origEnd`)
        baseSlots = rearrangedSlotsOrNull
          .filter((s) => s && !isSlotEmpty(s))
          .map((s) => {
            const copy = { ...s };
            delete copy.origStart;
            delete copy.origEnd;
            return copy;
          });
      } else {
        baseSlots = existingDay && Array.isArray(existingDay.slots)
          ? existingDay.slots.filter((s) => s && !isSlotEmpty(s)).map((s) => ({ ...s }))
          : [];
      }

      // Final safeguard: never save duplicate or unresolved active overlaps
      const dupMeeting = baseSlots.find((s) => {
        if (s.status === 'CANCELLED') return false;
        const tText = (s.taskText || s.text || '').trim().toLowerCase();
        return s.start === mStart && s.end === mEnd && tText === mTitle.toLowerCase();
      });
      if (dupMeeting) {
        setMeetingError(targetErrorEl, 'A duplicate meeting with the same title and timing already exists.');
        return false;
      }

      // Clear stale triggered reminder keys for any slots whose time changed during rearrangement
      if (typeof reminderRuntime !== 'undefined' && reminderRuntime && reminderRuntime.triggeredKeys && Array.isArray(rearrangedSlotsOrNull)) {
        rearrangedSlotsOrNull.forEach((s) => {
          if (s && typeof s.origStart === 'number' && (s.origStart !== s.start || s.origEnd !== s.end) && s.id) {
            const prefix = `${dateKey}:${s.id}:`;
            Object.keys(reminderRuntime.triggeredKeys).forEach((k) => {
              if (k.startsWith(prefix)) delete reminderRuntime.triggeredKeys[k];
            });
          }
        });
        saveReminderRuntimeToLocalStorage();
      }

      const meetingSlot = {
        id: `meeting-${dateKey}-${mStart}-${mEnd}`,
        start: mStart,
        end: mEnd,
        taskText: mTitle,
        text: mTitle,
        status: 'NONE',
        markedAt: null,
        isMeeting: true,
        activityType: 'meeting',
        clientName: meetingDraft.clientName || null,
        details: meetingDraft.details || null,
        reminderMessage: meetingDraft.reminderMessage || null,
        reminderLang: meetingDraft.reminderLang || meetingAssistantLang || 'en',
        startedAt: null,
      };
      baseSlots.push(meetingSlot);

      baseSlots.sort((a, b) => {
        const aS = typeof a.start === 'number' ? a.start : 0;
        const bS = typeof b.start === 'number' ? b.start : 0;
        if (aS !== bS) return aS - bS;
        const aCan = a.status === 'CANCELLED' ? 1 : 0;
        const bCan = b.status === 'CANCELLED' ? 1 : 0;
        return aCan - bCan;
      });

      let minStart = typeof overrideDayStart === 'number'
        ? overrideDayStart
        : (existingDay && typeof existingDay.startMinutes === 'number' ? existingDay.startMinutes : mStart);
      let maxEnd = typeof overrideDayEnd === 'number'
        ? overrideDayEnd
        : (existingDay && typeof existingDay.endMinutes === 'number' ? existingDay.endMinutes : mEnd);
      baseSlots.forEach((s) => {
        if (typeof s.start === 'number' && s.start < minStart) minStart = s.start;
        if (typeof s.end === 'number' && s.end > maxEnd) maxEnd = s.end;
      });

      const nextDayData = {
        startMinutes: minStart,
        endMinutes: maxEnd,
        slots: baseSlots,
        savedAt: getIsoTimestamp(),
      };

      state.days[dateKey] = nextDayData;
      saveToLocalStorage();

      let remoteSyncError = null;
      if (supabaseClient && currentUserId && currentUserId !== 'anonymous') {
        try {
          await syncDayToSupabase(dateKey, true);
        } catch (supaErr) {
          const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
          if (!isOffline) {
            if (postLoadSnapshot) state.days[dateKey] = postLoadSnapshot;
            else if (!hadDayPreviously) delete state.days[dateKey];
            saveToLocalStorage();
            setMeetingError(targetErrorEl, 'Could not save changes to Supabase. No existing work was modified.');
            return false;
          }
          remoteSyncError = supaErr;
          console.warn('Offline Supabase save deferred (saved locally):', supaErr);
        }
      }

      // Refresh planner UI views & reminder checks immediately
      const todayStr = getLocalDateKey(todayDate);
      if (dateKey === todayStr) {
        cachedTodaySlots = getTodayWorkProgressSlots();
        if (typeof syncTodayDayScheduleButtonFromState === 'function') {
          syncTodayDayScheduleButtonFromState();
        }
        if (views.home && views.home.classList.contains('active')) {
          renderTodayWorkProgressInPlace();
          updateHomeUnfinishedBanner();
        }
        checkInAppReminders();
      }
      if (typeof runReminderAndOverrunEngine === 'function') {
        runReminderAndOverrunEngine();
      }
      if (views.summary && views.summary.classList.contains('active') && selectedDateKey === dateKey) {
        renderSummaryView();
      }
      if (views.upcomingSchedule && views.upcomingSchedule.classList.contains('active')) {
        loadAndRenderPageASavedDates();
      }
      if (views.upcomingEventDetails && views.upcomingEventDetails.classList.contains('active') && pageCSelectedDateKey === dateKey) {
        openUpcomingEventDetailsPageC(dateKey);
      }
      if (calendarDialog && calendarDialog.open) {
        renderCalendarGrid();
      }

      const sStr = formatMinutesTo12Hour(mStart);
      const eStr = formatMinutesTo12Hour(mEnd);
      const dateDisplay = formatFullDisplayDate(parseLocalDateKey(dateKey));
      const durLabel = formatMeetingDurationLabel(mDur);

      closeMeetingAssistantDialog();

      if (remoteSyncError) {
        showMeetingStatusBanner(
          'Meeting saved locally (offline mode)',
          `${mTitle}: ${sStr} – ${eStr} (${durLabel}) on ${dateDisplay}`,
          false
        );
      } else {
        showMeetingStatusBanner(
          successBannerTitle || 'Meeting booked successfully!',
          `${mTitle} · ${sStr} – ${eStr} (${durLabel}) · ${dateDisplay}`,
          false
        );
      }

      speakMeetingAssistant(
        successBannerTitle || `Meeting confirmed from ${sStr} to ${eStr}.`,
        `${sStr} முதல் ${eStr} வரை மீட்டிங் சேமிக்கப்பட்டது.`
      );
      return true;
    } catch (err) {
      console.error('Meeting save error (rolling back):', err);
      if (prevDaySnapshot) {
        state.days[dateKey] = prevDaySnapshot;
      } else if (!hadDayPreviously) {
        delete state.days[dateKey];
      }
      saveToLocalStorage();
      setMeetingError(targetErrorEl, 'Could not save meeting. All existing work has been preserved.');
      return false;
    } finally {
      actionButtons.forEach((btn) => { btn.disabled = false; });
    }
  }

  async function confirmAndSaveMeeting() {
    await executeMeetingBookingAndSave(null, 'Meeting booked successfully!', null, null, meetingStep3Error);
  }

  function handleMeetingRequestVoiceInput(spokenText) {
    if (meetingRequestInput) {
      meetingRequestInput.value = spokenText;
    }
    const parsed = parseMeetingRequest(spokenText);
    if (parsed.durationMinutes !== null) {
      if (meetingDurationInput) meetingDurationInput.value = `${parsed.durationMinutes} minutes`;
      if (meetingDurationBox) meetingDurationBox.style.display = 'none';
      handleMeetingStep1Next();
    } else {
      if (meetingDurationBox) meetingDurationBox.style.display = 'block';
      speakMeetingAssistant('How long is your meeting?', 'உங்கள் மீட்டிங் எவ்வளவு நேரம்?');
      if (meetingDurationInput) meetingDurationInput.focus();
    }
  }

  function handleMeetingDurationVoiceInput(spokenText) {
    if (meetingDurationInput) {
      meetingDurationInput.value = spokenText;
    }
    const parsedDur = parseMeetingDuration(spokenText, true);
    if (parsedDur !== null) {
      setMeetingError(meetingStep1Error, '');
      handleMeetingStep1Next();
    } else {
      setMeetingError(
        meetingStep1Error,
        meetingAssistantLang === 'ta'
          ? 'நேர அளவு புரியவில்லை. உதாரணம்: "30 நிமிடம்" அல்லது "1 மணி நேரம்".'
          : 'Could not recognize duration. Say e.g. "30 minutes" or "1 hour".'
      );
    }
  }

  function handleMeetingStartVoiceInput(spokenText) {
    const parsedStart = parseMeetingStartTime(spokenText);
    if (parsedStart && meetingStartTimeInput) {
      meetingStartTimeInput.value = formatMinutesTo12Hour(parsedStart.minutes);
      updateMeetingStep2Calculation();
    } else {
      if (meetingStartTimeInput) meetingStartTimeInput.value = spokenText;
      setMeetingError(
        meetingStep2Error,
        meetingAssistantLang === 'ta'
          ? 'தொடங்கும் நேரம் புரியவில்லை. உதாரணம்: "காலை 10 மணி" அல்லது "இப்போது".'
          : 'Could not recognize start time. Say e.g. "10 AM" or "Now".'
      );
    }
  }

  // Meeting Assistant Event Listeners
  if (meetingAssistantCloseBtn) {
    meetingAssistantCloseBtn.addEventListener('click', closeMeetingAssistantDialog);
  }
  if (meetingStatusDismissBtn) {
    meetingStatusDismissBtn.addEventListener('click', hideMeetingStatusBanner);
  }
  if (meetingLangEnPill) {
    meetingLangEnPill.addEventListener('click', () => setMeetingAssistantLanguage('en'));
  }
  if (meetingLangTaPill) {
    meetingLangTaPill.addEventListener('click', () => setMeetingAssistantLanguage('ta'));
  }
  if (meetingSpeechToggleBtn) {
    meetingSpeechToggleBtn.addEventListener('click', () => {
      meetingSpeechEnabled = !meetingSpeechEnabled;
      meetingSpeechToggleBtn.classList.toggle('active', meetingSpeechEnabled);
      meetingSpeechToggleBtn.setAttribute('aria-pressed', String(meetingSpeechEnabled));
      meetingSpeechToggleBtn.textContent = meetingSpeechEnabled ? '🔊' : '🔇';
      if (!meetingSpeechEnabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try { window.speechSynthesis.cancel(); } catch (e) {}
      }
    });
  }
  if (meetingRequestMicBtn) {
    meetingRequestMicBtn.addEventListener('click', () => openVoiceLangDialog('meetingRequest'));
  }
  if (meetingDurationMicBtn) {
    meetingDurationMicBtn.addEventListener('click', () => openVoiceLangDialog('meetingDuration'));
  }
  if (meetingStartMicBtn) {
    meetingStartMicBtn.addEventListener('click', () => openVoiceLangDialog('meetingStartTime'));
  }
  if (meetingDurationChips && meetingDurationChips.length > 0) {
    meetingDurationChips.forEach((chip) => {
      chip.addEventListener('click', () => {
        meetingDurationChips.forEach((c) => c.classList.remove('active'));
        chip.classList.add('active');
        const mins = chip.getAttribute('data-mins');
        if (meetingDurationInput && mins) {
          meetingDurationInput.value = `${mins} minutes`;
        }
        setMeetingError(meetingStep1Error, '');
      });
    });
  }
  if (meetingStep1CancelBtn) {
    meetingStep1CancelBtn.addEventListener('click', closeMeetingAssistantDialog);
  }
  if (meetingStep1NextBtn) {
    meetingStep1NextBtn.addEventListener('click', handleMeetingStep1Next);
  }
  if (meetingRequestInput) {
    meetingRequestInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        handleMeetingStep1Next();
      }
    });
  }
  if (meetingDurationInput) {
    meetingDurationInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleMeetingStep1Next();
      }
    });
  }
  if (meetingTitleInput) {
    meetingTitleInput.addEventListener('input', () => {
      meetingTitleManuallyEdited = true;
    });
  }
  if (meetingStartNowBtn) {
    meetingStartNowBtn.addEventListener('click', () => {
      const now = new Date();
      const nowMins = now.getHours() * 60 + now.getMinutes();
      if (meetingStartTimeInput) {
        meetingStartTimeInput.value = formatMinutesTo12Hour(nowMins);
      }
      updateMeetingStep2Calculation('start');
    });
  }
  if (meetingStartTimeInput) {
    meetingStartTimeInput.addEventListener('input', () => updateMeetingStep2Calculation('start'));
    meetingStartTimeInput.addEventListener('blur', () => {
      const val = meetingStartTimeInput.value.trim();
      const parsed = parseMeetingStartTime(val);
      if (parsed) {
        meetingStartTimeInput.value = formatMinutesTo12Hour(parsed.minutes);
        updateMeetingStep2Calculation('start');
      }
    });
    meetingStartTimeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleMeetingStep2Next();
      }
    });
  }
  if (meetingEndTimeInput) {
    meetingEndTimeInput.addEventListener('input', () => updateMeetingStep2Calculation('end'));
    meetingEndTimeInput.addEventListener('blur', () => {
      const val = meetingEndTimeInput.value.trim();
      const parsed = parseMeetingStartTime(val);
      if (parsed) {
        meetingEndTimeInput.value = formatMinutesTo12Hour(parsed.minutes);
        updateMeetingStep2Calculation('end');
      }
    });
    meetingEndTimeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleMeetingStep2Next();
      }
    });
  }
  if (meetingStep2BackBtn) {
    meetingStep2BackBtn.addEventListener('click', () => {
      setMeetingError(meetingStep2Error, '');
      setMeetingAssistantStep(1);
    });
  }
  if (meetingStep2CancelBtn) {
    meetingStep2CancelBtn.addEventListener('click', closeMeetingAssistantDialog);
  }
  if (meetingStep2NextBtn) {
    meetingStep2NextBtn.addEventListener('click', handleMeetingStep2Next);
  }
  if (meetingConfirmBackBtn) {
    meetingConfirmBackBtn.addEventListener('click', () => {
      setMeetingError(meetingStep3Error, '');
      if (meetingDraft.conflicts && meetingDraft.conflicts.length > 0) {
        renderCurrentConflictScreen();
      } else {
        setMeetingAssistantStep(2);
      }
    });
  }
  if (meetingConfirmCancelBtn) {
    meetingConfirmCancelBtn.addEventListener('click', closeMeetingAssistantDialog);
  }
  if (meetingConfirmSaveBtn) {
    meetingConfirmSaveBtn.addEventListener('click', confirmAndSaveMeeting);
  }
  if (meetingDetailsMicBtn) {
    meetingDetailsMicBtn.addEventListener('click', () => {
      openVoiceLangDialog('meetingDetails');
    });
  }
  if (meetingReminderMsgMicBtn) {
    meetingReminderMsgMicBtn.addEventListener('click', () => {
      openVoiceLangDialog('meetingReminderMsg');
    });
  }

  // Conflict Resolution Listeners (Override vs Cancel + Overflow Confirmation)
  if (meetingConflictOverrideBtn) {
    meetingConflictOverrideBtn.addEventListener('click', handleMeetingOverrideClick);
  }
  if (meetingConflictCancelMeetingBtn) {
    meetingConflictCancelMeetingBtn.addEventListener('click', () => {
      meetingDraft.overridePlan = null;
      meetingDraft.conflicts = [];
      closeMeetingAssistantDialog();
    });
  }
  if (meetingOverflowExtendBtn) {
    meetingOverflowExtendBtn.addEventListener('click', async () => {
      const plan = meetingDraft.overridePlan;
      if (!plan || !plan.extendPlan) return;
      await executeMeetingBookingAndSave(
        plan.extendPlan.slots,
        'Meeting booked successfully! Your existing work schedule has been automatically adjusted.',
        plan.extendPlan.newDayStart,
        plan.extendPlan.newDayEnd,
        meetingOverflowError
      );
    });
  }
  if (meetingOverflowFitBtn) {
    meetingOverflowFitBtn.addEventListener('click', async () => {
      const plan = meetingDraft.overridePlan;
      if (!plan || !plan.fitPlan) return;
      await executeMeetingBookingAndSave(
        plan.fitPlan.slots,
        'Meeting booked successfully! Your existing work schedule has been automatically adjusted.',
        plan.fitPlan.newDayStart,
        plan.fitPlan.newDayEnd,
        meetingOverflowError
      );
    });
  }
  if (meetingOverflowCancelBtn) {
    meetingOverflowCancelBtn.addEventListener('click', () => {
      meetingDraft.overridePlan = null;
      meetingDraft.conflicts = [];
      closeMeetingAssistantDialog();
    });
  }

  // =========================================================================
  // FEATURE: AI PERSONAL VOICE REMINDER ASSISTANT, MEETING OVERRUN MANAGEMENT,
  // NEXT WORK VOICE REMINDER & WEBSITE-CLOSED WEB PUSH NOTIFICATIONS
  // =========================================================================

  // --- DOM Elements: Reminders Button & Active / Next Work Banners ---
  const btnTopReminders = document.getElementById('btn-top-reminders');
  const voiceActiveReminderCard = document.getElementById('voice-active-reminder-card');
  const voiceActiveReminderType = document.getElementById('voice-active-reminder-type');
  const voiceActiveReminderTime = document.getElementById('voice-active-reminder-time');
  const voiceActiveReminderTitle = document.getElementById('voice-active-reminder-title');
  const voiceActiveReminderClient = document.getElementById('voice-active-reminder-client');
  const voiceActiveReminderMessage = document.getElementById('voice-active-reminder-message');
  const vrStartWorkBtn = document.getElementById('vr-start-work-btn');
  const vrStopVoiceBtn = document.getElementById('vr-stop-voice-btn');
  const vrSnoozeBtn = document.getElementById('vr-snooze-btn');
  const vrCompleteBtn = document.getElementById('vr-complete-btn');
  const vrDismissBtn = document.getElementById('vr-dismiss-btn');

  const nextWorkBanner = document.getElementById('next-work-banner');
  const nextWorkBannerTime = document.getElementById('next-work-banner-time');
  const nextWorkBannerTitle = document.getElementById('next-work-banner-title');
  const nextWorkBannerDetails = document.getElementById('next-work-banner-details');
  const nwStartWorkBtn = document.getElementById('nw-start-work-btn');
  const nwSnoozeBtn = document.getElementById('nw-snooze-btn');
  const nwCompleteBtn = document.getElementById('nw-complete-btn');
  const nwDismissBtn = document.getElementById('nw-dismiss-btn');

  // --- DOM Elements: Meeting Overrun Management Modal ---
  const meetingOverrunDialog = document.getElementById('meeting-overrun-dialog');
  const overrunCloseBtn = document.getElementById('overrun-close-btn');
  const overrunMeetingTitle = document.getElementById('overrun-meeting-title');
  const overrunMeetingRange = document.getElementById('overrun-meeting-range');
  const overrunChoicePanel = document.getElementById('overrun-choice-panel');
  const overrunYesBtn = document.getElementById('overrun-yes-btn');
  const overrunNoBtn = document.getElementById('overrun-no-btn');
  const overrunYesPanel = document.getElementById('overrun-yes-panel');
  const overrunActualEndInput = document.getElementById('overrun-actual-end-input');
  const overrunNowBtn = document.getElementById('overrun-now-btn');
  const overrunPreviewContainer = document.getElementById('overrun-preview-container');
  const overrunPreviewList = document.getElementById('overrun-preview-list');
  const overrunErrorBanner = document.getElementById('overrun-error-banner');
  const overrunBackBtn = document.getElementById('overrun-back-btn');
  const overrunCancelBtn = document.getElementById('overrun-cancel-btn');
  const overrunConfirmRevisedBtn = document.getElementById('overrun-confirm-revised-btn');

  // --- DOM Elements: AI Voice Reminders & Settings Dialog ---
  const voiceRemindersDialog = document.getElementById('voice-reminders-dialog');
  const vrEnableAudioTopBtn = document.getElementById('vr-enable-audio-top-btn');
  const voiceRemindersCloseBtn = document.getElementById('voice-reminders-close-btn');
  const vrTabBtnPersonal = document.getElementById('vr-tab-btn-personal');
  const vrTabBtnSettings = document.getElementById('vr-tab-btn-settings');
  const vrTabPanelPersonal = document.getElementById('vr-tab-panel-personal');
  const vrTabPanelSettings = document.getElementById('vr-tab-panel-settings');

  const prTypeSelect = document.getElementById('pr-type-select');
  const prLangSelect = document.getElementById('pr-lang-select');
  const prTitleInput = document.getElementById('pr-title-input');
  const prDateInput = document.getElementById('pr-date-input');
  const prTimeInput = document.getElementById('pr-time-input');
  const prTimeNowBtn = document.getElementById('pr-time-now-btn');
  const prTimeMicBtn = document.getElementById('pr-time-mic-btn');
  const prClientInput = document.getElementById('pr-client-input');
  const prDetailsInput = document.getElementById('pr-details-input');
  const prMessageInput = document.getElementById('pr-message-input');
  const prMessageMicBtn = document.getElementById('pr-message-mic-btn');
  const prFormError = document.getElementById('pr-form-error');
  const prFormSuccess = document.getElementById('pr-form-success');
  const prSaveBtn = document.getElementById('pr-save-btn');
  const personalRemindersList = document.getElementById('personal-reminders-list');

  const settingVoiceToggle = document.getElementById('setting-voice-toggle');
  const settingPushToggle = document.getElementById('setting-push-toggle');
  const settingDefaultLang = document.getElementById('setting-default-lang');
  const settingPermissionStatus = document.getElementById('setting-permission-status');
  const settingTimezoneInfo = document.getElementById('setting-timezone-info');
  const settingPushFeedback = document.getElementById('setting-push-feedback');
  const settingBlockedInstructions = document.getElementById('setting-blocked-instructions');
  const settingTestVoiceBtn = document.getElementById('setting-test-voice-btn');
  const settingTestPushBtn = document.getElementById('setting-test-push-btn');
  const settingDoneBtn = document.getElementById('setting-done-btn');

  // Home Push Notifications Card DOM Elements
  const homePushToggle = document.getElementById('home-push-toggle');
  const homePushStatusText = document.getElementById('home-push-status-text');
  const homePushBlockedHelp = document.getElementById('home-push-blocked-help');
  const homePushFeedback = document.getElementById('home-push-feedback');
  const homePushTestBtn = document.getElementById('home-push-test-btn');
  const homePushOpenSettingsBtn = document.getElementById('home-push-open-settings-btn');

  // --- Reminder Engine State & User-Scoped Storage Helpers ---
  function getDetectedTimezone() {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch (e) {
      return 'UTC';
    }
  }

  function createDefaultReminderSettings() {
    return {
      voiceEnabled: true,
      pushEnabled: false,
      defaultLang: 'en',
      timezone: getDetectedTimezone(),
      updatedAt: getIsoTimestamp(),
    };
  }

  function createDefaultReminderRuntime() {
    return {
      dateKey: getLocalDateKey(todayDate),
      triggeredKeys: {},       // triggerKey -> timestamp
      dismissedKeys: {},       // triggerKey -> timestamp
      startedKeys: {},         // triggerKey -> timestamp
      snoozedUntil: {},        // triggerKey -> ms timestamp
      overrunHandledKeys: {},  // overrunKey -> timestamp
      overrunSnoozedUntil: {}, // overrunKey -> ms timestamp
      nextWorkAnnouncedKeys: {}, // nextWorkKey -> timestamp
    };
  }

  let reminderSettings = createDefaultReminderSettings();
  let personalReminders = [];
  let reminderRuntime = createDefaultReminderRuntime();
  let swRegistration = null;
  let audioUnlocked = false;
  let lastAudioBlocked = false;
  let activeReminderContext = null; // currently shown card in #voice-active-reminder-card
  let activeVoiceRepeatTimer = null;
  let activeNextWorkContext = null; // currently shown item in #next-work-banner
  let overrunDraft = null;          // currently open meeting overrun state
  let reminderEngineIntervalId = null;

  function getReminderSettingsStorageKey() {
    return `dailyPlanner:reminderSettings:${currentUserId || 'anonymous'}`;
  }

  function getPersonalRemindersStorageKey() {
    return `dailyPlanner:reminders:${currentUserId || 'anonymous'}`;
  }

  function getReminderRuntimeStorageKey() {
    return `dailyPlanner:reminderRuntime:${currentUserId || 'anonymous'}`;
  }

  function loadReminderStateFromLocalStorage() {
    const todayStr = getLocalDateKey(todayDate);
    try {
      const rawSettings = localStorage.getItem(getReminderSettingsStorageKey());
      if (rawSettings) {
        const parsed = JSON.parse(rawSettings);
        reminderSettings = {
          ...createDefaultReminderSettings(),
          ...(parsed && typeof parsed === 'object' ? parsed : {}),
          timezone: (parsed && parsed.timezone) || getDetectedTimezone(),
        };
      } else {
        reminderSettings = createDefaultReminderSettings();
      }
    } catch (e) {
      reminderSettings = createDefaultReminderSettings();
    }

    try {
      const rawPr = localStorage.getItem(getPersonalRemindersStorageKey());
      if (rawPr) {
        const parsed = JSON.parse(rawPr);
        personalReminders = Array.isArray(parsed) ? parsed : [];
      } else {
        personalReminders = [];
      }
    } catch (e) {
      personalReminders = [];
    }

    try {
      const rawRuntime = localStorage.getItem(getReminderRuntimeStorageKey());
      if (rawRuntime) {
        const parsed = JSON.parse(rawRuntime);
        if (parsed && parsed.dateKey === todayStr) {
          reminderRuntime = {
            ...createDefaultReminderRuntime(),
            ...parsed,
            triggeredKeys: parsed.triggeredKeys || {},
            dismissedKeys: parsed.dismissedKeys || {},
            startedKeys: parsed.startedKeys || {},
            snoozedUntil: parsed.snoozedUntil || {},
            overrunHandledKeys: parsed.overrunHandledKeys || {},
            overrunSnoozedUntil: parsed.overrunSnoozedUntil || {},
            nextWorkAnnouncedKeys: parsed.nextWorkAnnouncedKeys || {},
          };
        } else {
          reminderRuntime = createDefaultReminderRuntime();
          saveReminderRuntimeToLocalStorage();
        }
      } else {
        reminderRuntime = createDefaultReminderRuntime();
      }
    } catch (e) {
      reminderRuntime = createDefaultReminderRuntime();
    }
  }

  function saveReminderSettingsToLocalStorage() {
    try {
      localStorage.setItem(getReminderSettingsStorageKey(), JSON.stringify(reminderSettings));
    } catch (e) {}
  }

  function savePersonalRemindersToLocalStorage() {
    try {
      localStorage.setItem(getPersonalRemindersStorageKey(), JSON.stringify(personalReminders));
    } catch (e) {}
  }

  function saveReminderRuntimeToLocalStorage() {
    try {
      localStorage.setItem(getReminderRuntimeStorageKey(), JSON.stringify(reminderRuntime));
    } catch (e) {}
  }

  function isSlotMeetingType(slot) {
    if (!slot) return false;
    if (slot.isMeeting === true || slot.activityType === 'meeting') return true;
    if (typeof slot.id === 'string' && slot.id.startsWith('meeting-')) return true;
    const text = (slot.taskText || slot.text || '').trim();
    return /\bmeeting\b/i.test(text);
  }

  function parseHmTimeStrToMinutes(timeStr) {
    if (!timeStr || typeof timeStr !== 'string') return null;
    const m = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    const hh = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    if (isNaN(hh) || isNaN(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
    return hh * 60 + mm;
  }

  function formatMinutesToHm24(totalMinutes) {
    const clamped = Math.max(0, Math.min(1439, Math.round(totalMinutes)));
    const hh = Math.floor(clamped / 60);
    const mm = clamped % 60;
    return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }

  // --- Bilingual Voice Message Builder & Speech Engine ---
  function buildBilingualReminderSpeechText({
    kind = 'task', // 'meeting' | 'task' | 'personal' | 'next' | 'overrun'
    title = '',
    clientName = '',
    details = '',
    customMessage = '',
    startMin = null,
    endMin = null,
    lang = 'en',
  }) {
    const isTa = lang === 'ta';
    if (customMessage && customMessage.trim()) {
      const cleanCustom = customMessage.trim();
      if (clientName && !cleanCustom.toLowerCase().includes(clientName.toLowerCase())) {
        return isTa
          ? `${cleanCustom}. நபர்: ${clientName}.`
          : `${cleanCustom}. With ${clientName}.`;
      }
      return cleanCustom;
    }

    const startStr = typeof startMin === 'number' ? formatMinutesTo12Hour(startMin) : '';
    const endStr = typeof endMin === 'number' ? formatMinutesTo12Hour(endMin) : '';

    if (kind === 'next') {
      if (isTa) {
        return startStr && endStr
          ? `அடுத்து ${startStr} முதல் ${endStr} வரை ${title || 'அடுத்த வேலை'} உள்ளது.`
          : `அடுத்த வேலை: ${title || 'திட்டமிடப்பட்ட வேலை'}.`;
      }
      return startStr && endStr
        ? `Next, you have ${title || 'your next task'} from ${startStr} to ${endStr}.`
        : `Up next: ${title || 'your next scheduled task'}.`;
    }

    if (kind === 'overrun') {
      if (isTa) {
        return `${endStr || 'இப்போது'} ${title || 'மீட்டிங்'} முடிவடைய வேண்டிய நேரம். மீட்டிங் முடிந்துவிட்டதா?`;
      }
      return `Your scheduled ${title || 'meeting'} ended at ${endStr || 'this time'}. Has the meeting ended yet?`;
    }

    if (kind === 'meeting') {
      if (isTa) {
        const who = clientName ? ` ${clientName} உடன்` : '';
        const what = details ? ` விவரம்: ${details}.` : '';
        return `வணக்கம், இப்போது உங்களுக்கு${who} ${title || 'மீட்டிங்'} உள்ளது.${what}`;
      }
      const who = clientName ? ` with ${clientName}` : '';
      const what = details ? `. Details: ${details}` : '';
      return `Hi, you have a meeting now: ${title || 'Meeting'}${who}${what}.`;
    }

    // task or personal
    if (isTa) {
      const who = clientName ? ` (${clientName})` : '';
      return `இந்த நேரத்திற்கு நீங்கள் ${title || 'உங்கள் வேலை'}${who} திட்டமிட்டுள்ளீர்கள். உங்கள் வேலையைத் தொடங்க வேண்டிய நேரம்.`;
    }
    const who = clientName ? ` with ${clientName}` : '';
    return `You scheduled ${title || 'your scheduled task'}${who} for this time. It's time to start your work.`;
  }

  function updateVoiceAudioUnlockUI() {
    if (!vrEnableAudioTopBtn) return;
    if (lastAudioBlocked && reminderSettings.voiceEnabled) {
      vrEnableAudioTopBtn.style.display = 'inline-flex';
      vrEnableAudioTopBtn.textContent = '🔇 Tap to Enable Voice Audio';
    } else if (!audioUnlocked && reminderSettings.voiceEnabled) {
      vrEnableAudioTopBtn.style.display = 'inline-flex';
      vrEnableAudioTopBtn.textContent = '🔊 Unlock Voice Audio';
    } else {
      vrEnableAudioTopBtn.style.display = 'none';
    }
  }

  function speakVoiceReminderText(text, lang = 'en') {
    if (!reminderSettings.voiceEnabled) return false;
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
    try {
      window.speechSynthesis.cancel();
      const utter = new SpeechSynthesisUtterance(text);
      const targetLang = lang === 'ta' ? 'ta-IN' : 'en-US';
      utter.lang = targetLang;
      utter.rate = 0.98;

      const voices = typeof window.speechSynthesis.getVoices === 'function'
        ? window.speechSynthesis.getVoices()
        : [];
      if (voices && voices.length > 0) {
        const prefix = lang === 'ta' ? 'ta' : 'en';
        const match = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith(prefix));
        if (match) utter.voice = match;
      }

      utter.onstart = () => {
        audioUnlocked = true;
        lastAudioBlocked = false;
        updateVoiceAudioUnlockUI();
      };
      utter.onerror = (ev) => {
        if (ev && (ev.error === 'not-allowed' || ev.error === 'interrupted')) {
          if (ev.error === 'not-allowed') {
            lastAudioBlocked = true;
            updateVoiceAudioUnlockUI();
          }
        }
      };

      window.speechSynthesis.speak(utter);
      audioUnlocked = true;
      return true;
    } catch (err) {
      console.warn('Voice synthesis playback failed or blocked by browser:', err);
      lastAudioBlocked = true;
      updateVoiceAudioUnlockUI();
      return false;
    }
  }

  function unlockVoiceAudio(playSample = false) {
    audioUnlocked = true;
    lastAudioBlocked = false;
    updateVoiceAudioUnlockUI();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.resume();
        if (playSample) {
          const sampleText = reminderSettings.defaultLang === 'ta'
            ? 'வணக்கம்! குரல் நினைவூட்டல் இப்போது தயாராக உள்ளது.'
            : 'Voice reminders are active and ready.';
          speakVoiceReminderText(sampleText, reminderSettings.defaultLang);
        } else {
          const silentUtter = new SpeechSynthesisUtterance(' ');
          silentUtter.volume = 0;
          window.speechSynthesis.speak(silentUtter);
        }
      } catch (e) {}
    }
  }

  // --- Per-Task Web Audio Alarm Engine & Browser Notification Helper ---
  let taskAlarmAudioCtx = null;
  let activeTaskAlarmTimer = null;

  function unlockTaskAlarmAudio() {
    if (typeof window === 'undefined') return null;
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      if (!taskAlarmAudioCtx) {
        taskAlarmAudioCtx = new AudioCtx();
      }
      if (taskAlarmAudioCtx.state === 'suspended') {
        taskAlarmAudioCtx.resume().catch(() => {});
      }
      return taskAlarmAudioCtx;
    } catch (e) {
      return null;
    }
  }

  // Passively unlock Web Audio on first user interaction so scheduled alarms work smoothly
  if (typeof window !== 'undefined') {
    const unlockOnce = () => { unlockTaskAlarmAudio(); };
    window.addEventListener('pointerdown', unlockOnce, { once: true, passive: true });
    window.addEventListener('keydown', unlockOnce, { once: true, passive: true });
  }

  function playTaskAlarmChimeOnce() {
    const ctx = unlockTaskAlarmAudio();
    if (!ctx) return false;
    try {
      const notes = [880, 1174.66, 880, 1174.66];
      const nowT = ctx.currentTime;
      notes.forEach((freq, i) => {
        const startT = nowT + i * 0.22;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, startT);

        gain.gain.setValueAtTime(0.0001, startT);
        gain.gain.exponentialRampToValueAtTime(0.28, startT + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, startT + 0.2);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(startT);
        osc.stop(startT + 0.21);
      });
      return true;
    } catch (e) {
      return false;
    }
  }

  function stopTaskAlarmLoop() {
    if (activeTaskAlarmTimer) {
      clearInterval(activeTaskAlarmTimer);
      activeTaskAlarmTimer = null;
    }
  }

  function startTaskAlarmLoop(triggerKey) {
    stopTaskAlarmLoop();
    playTaskAlarmChimeOnce();
    activeTaskAlarmTimer = setInterval(() => {
      if (!activeReminderContext || activeReminderContext.triggerKey !== triggerKey) {
        stopTaskAlarmLoop();
        return;
      }
      const nowMs = Date.now();
      if (
        (reminderRuntime.snoozedUntil[triggerKey] && nowMs < reminderRuntime.snoozedUntil[triggerKey]) ||
        reminderRuntime.startedKeys[triggerKey] ||
        reminderRuntime.dismissedKeys[triggerKey]
      ) {
        stopTaskAlarmLoop();
        return;
      }
      playTaskAlarmChimeOnce();
    }, 10000);
  }

  function stopActiveReminderVoice() {
    stopTaskAlarmLoop();
    if (activeVoiceRepeatTimer) {
      clearInterval(activeVoiceRepeatTimer);
      activeVoiceRepeatTimer = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (e) {}
    }
  }

  function hideActiveReminderCard() {
    stopActiveReminderVoice();
    activeReminderContext = null;
    if (voiceActiveReminderCard) {
      voiceActiveReminderCard.style.display = 'none';
    }
  }

  // Display browser / Service Worker Notification for scheduled tasks regardless of tab focus
  async function showTaskBrowserNotification(title, body, dataPayload = {}) {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    try {
      const reg = swRegistration || (navigator.serviceWorker ? await navigator.serviceWorker.getRegistration('./sw.js') : null);
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, {
          body,
          tag: dataPayload.tag || 'daily-planner-reminder',
          renotify: Boolean(dataPayload.silent === false),
          silent: Boolean(dataPayload.silent),
          requireInteraction: Boolean(!dataPayload.silent),
          data: {
            url: window.location.pathname || './index.html',
            ...dataPayload,
          },
        });
        return;
      }
      new Notification(title, {
        body,
        tag: dataPayload.tag || 'daily-planner-reminder',
        silent: Boolean(dataPayload.silent),
      });
    } catch (e) {
      console.warn('Browser notification display failed:', e);
    }
  }

  // Trigger desktop / OS notification through active Service Worker when Push is enabled & permitted
  async function showLocalPushNotificationViaSw(title, body, dataPayload = {}) {
    if (!reminderSettings.pushEnabled) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    await showTaskBrowserNotification(title, body, dataPayload);
  }

  function showActiveReminderCard(ctx) {
    activeReminderContext = ctx;
    if (!voiceActiveReminderCard) return;

    const isTaskAlarm = ctx.kind === 'task' && ctx.alarmEnabled === true;
    const isTaskNotifyOnly = ctx.kind === 'task' && ctx.alarmEnabled !== true;

    if (voiceActiveReminderType) {
      if (ctx.kind === 'meeting') voiceActiveReminderType.textContent = '📅 Meeting Reminder';
      else if (ctx.kind === 'personal') voiceActiveReminderType.textContent = '⏰ Personal Voice Reminder';
      else if (isTaskAlarm) voiceActiveReminderType.textContent = '🔔 Task Alarm + Notification';
      else voiceActiveReminderType.textContent = '📌 Task Notification';
    }
    if (voiceActiveReminderTime) {
      voiceActiveReminderTime.textContent = ctx.timeDisplay || '';
    }
    if (voiceActiveReminderTitle) {
      voiceActiveReminderTitle.textContent = ctx.title || 'Scheduled Activity';
    }
    if (voiceActiveReminderClient) {
      const extraParts = [];
      if (ctx.clientName) extraParts.push(`With: ${ctx.clientName}`);
      if (ctx.details) extraParts.push(ctx.details);
      if (extraParts.length > 0) {
        voiceActiveReminderClient.textContent = extraParts.join(' · ');
        voiceActiveReminderClient.style.display = 'block';
      } else {
        voiceActiveReminderClient.textContent = '';
        voiceActiveReminderClient.style.display = 'none';
      }
    }
    const scheduledTaskMessage = `You scheduled ${ctx.title || 'this work'} for this time. It's time to start your work.`;
    if (voiceActiveReminderMessage) {
      voiceActiveReminderMessage.textContent = (isTaskNotifyOnly || ctx.kind === 'task')
        ? scheduledTaskMessage
        : (ctx.spokenText || scheduledTaskMessage);
    }

    if (vrStartWorkBtn) {
      vrStartWorkBtn.textContent = ctx.kind === 'meeting' ? '▶ Join / Start Meeting' : '▶ Start Work';
    }
    if (vrStopVoiceBtn) {
      if (isTaskNotifyOnly) {
        vrStopVoiceBtn.style.display = 'none';
      } else if (isTaskAlarm) {
        vrStopVoiceBtn.style.display = 'inline-flex';
        vrStopVoiceBtn.textContent = '🔕 Stop Alarm';
      } else {
        vrStopVoiceBtn.style.display = reminderSettings.voiceEnabled ? 'inline-flex' : 'none';
        vrStopVoiceBtn.textContent = '🔇 Stop Voice';
      }
    }

    voiceActiveReminderCard.style.display = 'flex';
    stopActiveReminderVoice();

    if (isTaskNotifyOnly) {
      // Bell NOT clicked: Notification Only — NO alarm sound, NO voice alert
      showTaskBrowserNotification(
        `Scheduled Work: ${ctx.title}`,
        scheduledTaskMessage,
        { tag: ctx.triggerKey, type: 'task', dateKey: ctx.dateKey, silent: true }
      );
      return;
    }

    if (isTaskAlarm) {
      // Bell clicked: Notification + Audible Alarm sound
      showTaskBrowserNotification(
        `🔔 Scheduled Work Alarm: ${ctx.title}`,
        scheduledTaskMessage,
        { tag: ctx.triggerKey, type: 'task-alarm', dateKey: ctx.dateKey, silent: false }
      );
      startTaskAlarmLoop(ctx.triggerKey);
      return;
    }

    // Meeting & Personal Voice Reminders (unchanged)
    if (reminderSettings.voiceEnabled) {
      speakVoiceReminderText(ctx.spokenText, ctx.lang || reminderSettings.defaultLang);
      activeVoiceRepeatTimer = setInterval(() => {
        if (!activeReminderContext || activeReminderContext.triggerKey !== ctx.triggerKey) {
          stopActiveReminderVoice();
          return;
        }
        const nowMs = Date.now();
        if (reminderRuntime.snoozedUntil[ctx.triggerKey] && nowMs < reminderRuntime.snoozedUntil[ctx.triggerKey]) {
          return;
        }
        if (reminderRuntime.startedKeys[ctx.triggerKey] || reminderRuntime.dismissedKeys[ctx.triggerKey]) {
          stopActiveReminderVoice();
          return;
        }
        speakVoiceReminderText(ctx.spokenText, ctx.lang || reminderSettings.defaultLang);
      }, 5 * 60 * 1000);
    }

    // Show Web Push / desktop notification if tab is in background
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      showLocalPushNotificationViaSw(
        ctx.kind === 'meeting' ? `Meeting Now: ${ctx.title}` : `Reminder: ${ctx.title}`,
        ctx.spokenText,
        { tag: ctx.triggerKey, type: ctx.kind, reminderId: ctx.personalReminderId || null, dateKey: ctx.dateKey }
      );
    }
  }

  // --- Supabase Sync & Fallback for New Tables (user_reminder_settings, personal_reminders, push_subscriptions) ---
  async function loadPersonalRemindersAndSettings() {
    loadReminderStateFromLocalStorage();
    updateVoiceAudioUnlockUI();

    if (!supabaseClient || !currentUserId || currentUserId === 'anonymous') {
      return;
    }

    // 1. Fetch user_reminder_settings
    try {
      const { data, error } = await supabaseClient
        .from('user_reminder_settings')
        .select('*')
        .eq('user_id', currentUserId)
        .maybeSingle();

      if (!error && data) {
        reminderSettings = {
          voiceEnabled: data.voice_enabled !== false,
          pushEnabled: Boolean(data.push_enabled),
          defaultLang: data.preferred_lang === 'ta' ? 'ta' : 'en',
          timezone: data.timezone || getDetectedTimezone(),
          updatedAt: data.updated_at || getIsoTimestamp(),
        };
        saveReminderSettingsToLocalStorage();
      }
    } catch (e) {
      console.warn('user_reminder_settings fetch fallback to localStorage:', e);
    }

    // 2. Fetch personal_reminders
    try {
      const { data, error } = await supabaseClient
        .from('personal_reminders')
        .select('*')
        .eq('user_id', currentUserId)
        .order('reminder_date', { ascending: true })
        .order('time_minutes', { ascending: true });

      if (!error && Array.isArray(data)) {
        const remoteMapped = data.map((row) => ({
          id: row.id,
          type: row.activity_type || 'personal',
          title: row.title || '',
          reminderDate: row.reminder_date,
          reminderTime: typeof row.time_minutes === 'number' ? formatMinutesToHm24(row.time_minutes) : '09:00',
          clientName: row.client_name || '',
          details: row.details || '',
          customMessage: row.custom_message || '',
          language: row.lang === 'ta' ? 'ta' : 'en',
          status: row.status === 'COMPLETED' ? 'completed' : row.status === 'CANCELLED' ? 'cancelled' : 'pending',
          snoozedUntil: typeof row.snoozed_until === 'number' ? row.snoozed_until : null,
          lastTriggeredAt: row.notified_at || null,
          updatedAt: row.updated_at || row.created_at || getIsoTimestamp(),
        }));
        const byId = new Map();
        remoteMapped.forEach((r) => byId.set(r.id, r));
        personalReminders.forEach((l) => { if (!byId.has(l.id)) byId.set(l.id, l); });
        personalReminders = Array.from(byId.values());
        savePersonalRemindersToLocalStorage();
      }
    } catch (e) {
      console.warn('personal_reminders fetch fallback to localStorage:', e);
    }
  }

  async function syncReminderSettingsToSupabase() {
    reminderSettings.timezone = getDetectedTimezone();
    reminderSettings.updatedAt = getIsoTimestamp();
    saveReminderSettingsToLocalStorage();

    if (!supabaseClient || !currentUserId || currentUserId === 'anonymous') return;
    try {
      await supabaseClient
        .from('user_reminder_settings')
        .upsert({
          user_id: currentUserId,
          voice_enabled: Boolean(reminderSettings.voiceEnabled),
          push_enabled: Boolean(reminderSettings.pushEnabled),
          preferred_lang: reminderSettings.defaultLang === 'ta' ? 'ta' : 'en',
          timezone: reminderSettings.timezone,
          updated_at: reminderSettings.updatedAt,
        }, { onConflict: 'user_id' });
    } catch (e) {
      console.warn('Could not sync user_reminder_settings to Supabase (saved locally):', e);
    }
  }

  async function syncPersonalReminderToSupabase(item) {
    if (!supabaseClient || !currentUserId || currentUserId === 'anonymous' || !item) return false;
    try {
      const timeMins = parseHmTimeStrToMinutes(item.reminderTime);
      const dbStatus = (item.status === 'completed' || item.status === 'COMPLETED')
        ? 'COMPLETED'
        : (item.status === 'cancelled' || item.status === 'CANCELLED')
          ? 'CANCELLED'
          : 'NONE';
      const snoozeMs = typeof item.snoozedUntil === 'number'
        ? item.snoozedUntil
        : (item.snoozedUntil ? Date.parse(item.snoozedUntil) || null : null);

      const payload = {
        id: String(item.id),
        user_id: currentUserId,
        activity_type: item.type || 'personal',
        title: item.title,
        reminder_date: item.reminderDate,
        time_minutes: timeMins !== null ? timeMins : 540,
        client_name: item.clientName || '',
        details: item.details || '',
        custom_message: item.customMessage || '',
        lang: item.language === 'ta' ? 'ta' : 'en',
        status: dbStatus,
        snoozed_until: snoozeMs,
        notified_at: item.lastTriggeredAt || null,
        updated_at: getIsoTimestamp(),
      };

      await supabaseClient
        .from('personal_reminders')
        .upsert(payload, { onConflict: 'user_id,id' });
      return true;
    } catch (e) {
      console.warn('Could not sync personal_reminder to Supabase (saved locally):', e);
    }
    return false;
  }

  async function deletePersonalReminderFromSupabase(id) {
    if (!supabaseClient || !currentUserId || currentUserId === 'anonymous') return;
    try {
      await supabaseClient
        .from('personal_reminders')
        .delete()
        .eq('id', String(id))
        .eq('user_id', currentUserId);
    } catch (e) {
      console.warn('Could not delete personal_reminder from Supabase:', e);
    }
  }

  // --- Service Worker & Web Push Subscription ---
  let cachedRemoteVapidPublicKey = '';
  let lastPushSubscribeResult = null;

  function urlBase64ToUint8Array(base64String) {
    if (!base64String || typeof base64String !== 'string') {
      throw new Error('Invalid VAPID public key: expected a non-empty base64url string.');
    }
    const clean = base64String.trim();
    const padding = '='.repeat((4 - (clean.length % 4)) % 4);
    const base64 = (clean + padding).replace(/-/g, '+').replace(/_/g, '/');
    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);
    for (let i = 0; i < rawData.length; ++i) {
      outputArray[i] = rawData.charCodeAt(i);
    }
    if (outputArray.length !== 65 || outputArray[0] !== 0x04) {
      throw new Error(
        `Invalid VAPID public key format: expected 65-byte uncompressed P-256 key starting with 0x04 (got ${outputArray.length} bytes).`
      );
    }
    return outputArray;
  }

  function uint8ArraysEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) return false;
    }
    return true;
  }

  function getConfiguredVapidPublicKey() {
    if (typeof VAPID_PUBLIC_KEY !== 'undefined' && VAPID_PUBLIC_KEY) return String(VAPID_PUBLIC_KEY).trim();
    if (typeof window !== 'undefined' && window.DAILY_PLANNER_VAPID_PUBLIC_KEY) {
      return String(window.DAILY_PLANNER_VAPID_PUBLIC_KEY).trim();
    }
    return cachedRemoteVapidPublicKey || '';
  }

  async function getConfiguredVapidPublicKeyAsync() {
    const localKey = getConfiguredVapidPublicKey();
    if (localKey) return localKey;

    if (typeof SUPABASE_URL === 'undefined' || !SUPABASE_URL || areKeysPlaceholder()) return '';
    try {
      const endpointUrl = `${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/send-scheduled-push?action=vapid-public-key`;
      const headers = {};
      if (typeof SUPABASE_ANON_KEY !== 'undefined' && SUPABASE_ANON_KEY) {
        headers.apikey = SUPABASE_ANON_KEY;
      }
      // Prefer authenticated user's JWT over publishable key so JWT gateway checks pass cleanly too
      if (supabaseClient && supabaseClient.auth && typeof supabaseClient.auth.getSession === 'function') {
        try {
          const { data: sessData } = await supabaseClient.auth.getSession();
          const accessToken = sessData && sessData.session ? sessData.session.access_token : '';
          if (accessToken) {
            headers.Authorization = `Bearer ${accessToken}`;
          }
        } catch (e) {}
      }
      const resp = await fetch(endpointUrl, { method: 'GET', headers });
      if (!resp.ok) return '';
      const json = await resp.json();
      if (json && typeof json.publicKey === 'string' && json.publicKey.trim()) {
        cachedRemoteVapidPublicKey = json.publicKey.trim();
        return cachedRemoteVapidPublicKey;
      }
    } catch (e) {
      console.warn('Could not fetch VAPID public key from Edge Function:', e);
    }
    return '';
  }

  function setPushFeedbackMessage(msg, isError = false) {
    [homePushFeedback, settingPushFeedback].forEach((el) => {
      if (!el) return;
      if (!msg) {
        el.textContent = '';
        el.style.display = 'none';
        el.style.color = '';
        return;
      }
      el.textContent = msg;
      el.style.display = 'block';
      el.style.color = isError ? '#dc2626' : '#16a34a';
    });
  }

  async function savePushSubscriptionToSupabase(subJson, oldEndpointToDelete = null) {
    if (!supabaseClient || !currentUserId || currentUserId === 'anonymous' || !subJson || !subJson.endpoint) {
      return { ok: false, reason: 'User session unavailable.' };
    }
    if (oldEndpointToDelete && oldEndpointToDelete !== subJson.endpoint) {
      try {
        await supabaseClient
          .from('push_subscriptions')
          .delete()
          .eq('user_id', currentUserId)
          .eq('endpoint', oldEndpointToDelete);
      } catch (e) {}
    }

    const { error: upsertErr } = await supabaseClient
      .from('push_subscriptions')
      .upsert({
        user_id: currentUserId,
        endpoint: subJson.endpoint,
        subscription: subJson,
        timezone: getDetectedTimezone(),
        enabled: true,
        updated_at: getIsoTimestamp(),
      }, { onConflict: 'user_id,endpoint' });

    if (upsertErr) {
      return { ok: false, reason: upsertErr.message || 'Could not save push subscription to Supabase.' };
    }
    return { ok: true };
  }

  async function registerServiceWorkerForPush() {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
    if (window.location.protocol !== 'https:' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
      return null;
    }
    try {
      swRegistration = await navigator.serviceWorker.register('./sw.js');
      // Listen for notification clicks or subscription rotation from sw.js
      navigator.serviceWorker.addEventListener('message', async (event) => {
        if (!event || !event.data) return;
        if (event.data.type === 'PUSH_NOTIFICATION_ACTION') {
          runReminderAndOverrunEngine();
        } else if (event.data.type === 'PUSH_SUBSCRIPTION_CHANGED' && event.data.subscription) {
          await savePushSubscriptionToSupabase(event.data.subscription, event.data.oldEndpoint || null);
          updateReminderSettingsUI();
        }
      });
      return swRegistration;
    } catch (e) {
      console.warn('Service worker registration failed:', e);
      return null;
    }
  }

  async function subscribeUserToWebPush() {
    setPushFeedbackMessage('');
    if (typeof Notification === 'undefined') {
      return { ok: false, errorCode: 'unsupported', reason: 'Push notifications are not supported in this browser.' };
    }

    const isSecure = window.location.protocol === 'https:' || window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    if (!isSecure || !('serviceWorker' in navigator) || !('PushManager' in window)) {
      return {
        ok: false,
        errorCode: 'unsupported_env',
        reason: 'Web Push requires HTTPS (or localhost) with Service Worker & PushManager support.'
      };
    }

    let perm = Notification.permission;
    if (perm === 'default') {
      perm = await Notification.requestPermission();
    }
    updateReminderSettingsUI();

    if (perm === 'denied') {
      return {
        ok: false,
        errorCode: 'permission_denied',
        reason: 'Notification permission is blocked in your browser. Please allow Notifications in Site Settings.'
      };
    }
    if (perm !== 'granted') {
      return {
        ok: false,
        errorCode: 'permission_dismissed',
        reason: 'Notification permission prompt was dismissed. Please click Allow when prompted.'
      };
    }

    let reg = swRegistration || (await registerServiceWorkerForPush());
    if (navigator.serviceWorker && navigator.serviceWorker.ready) {
      try { reg = await navigator.serviceWorker.ready; swRegistration = reg; } catch (e) {}
    }
    if (!reg || !reg.pushManager) {
      return { ok: false, errorCode: 'sw_unavailable', reason: 'Service Worker could not be activated for Web Push.' };
    }

    const vapidKey = await getConfiguredVapidPublicKeyAsync();
    if (!vapidKey) {
      return {
        ok: false,
        errorCode: 'missing_vapid_key',
        reason: 'VAPID public key not found. Deploy the send-scheduled-push Edge Function with VAPID_PUBLIC_KEY secret (or set VAPID_PUBLIC_KEY in supabase-config.js).'
      };
    }

    let appServerKeyBytes;
    try {
      appServerKeyBytes = urlBase64ToUint8Array(vapidKey);
    } catch (keyErr) {
      return {
        ok: false,
        errorCode: 'invalid_vapid_key',
        reason: keyErr && keyErr.message ? keyErr.message : 'Configured VAPID public key is invalid.'
      };
    }

    try {
      let sub = await reg.pushManager.getSubscription();
      let oldEndpoint = null;

      // Handle expired/mismatched applicationServerKey cleanly by replacing old subscription
      if (sub && sub.options && sub.options.applicationServerKey) {
        const existingKeyBytes = new Uint8Array(sub.options.applicationServerKey);
        if (!uint8ArraysEqual(existingKeyBytes, appServerKeyBytes)) {
          oldEndpoint = sub.endpoint;
          await sub.unsubscribe();
          sub = null;
        }
      }

      if (!sub) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: appServerKeyBytes,
        });
      }

      const subJson = sub.toJSON ? sub.toJSON() : JSON.parse(JSON.stringify(sub));
      const saveRes = await savePushSubscriptionToSupabase(subJson, oldEndpoint);
      if (!saveRes.ok) {
        return {
          ok: false,
          errorCode: 'db_save_failed',
          reason: `Push subscribed in browser, but failed saving to Supabase: ${saveRes.reason}`
        };
      }

      lastPushSubscribeResult = { ok: true, subscribed: true };
      return lastPushSubscribeResult;
    } catch (err) {
      console.warn('Web Push subscription error:', err);
      return {
        ok: false,
        errorCode: 'subscribe_failed',
        reason: err && err.message ? err.message : 'Browser push subscription failed.'
      };
    }
  }

  async function unsubscribeUserFromWebPush() {
    try {
      const reg = swRegistration || (navigator.serviceWorker ? await navigator.serviceWorker.getRegistration('./sw.js') : null);
      let endpoint = null;
      if (reg && reg.pushManager) {
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          endpoint = sub.endpoint;
          await sub.unsubscribe();
        }
      }
      if (supabaseClient && currentUserId && currentUserId !== 'anonymous') {
        if (endpoint) {
          await supabaseClient.from('push_subscriptions').delete().eq('endpoint', endpoint).eq('user_id', currentUserId);
        } else {
          await supabaseClient.from('push_subscriptions').update({ enabled: false, updated_at: getIsoTimestamp() }).eq('user_id', currentUserId);
        }
      }
    } catch (e) {
      console.warn('Unsubscribe error:', e);
    }
  }

  async function reconcilePushSubscriptionOnLoad() {
    if (!currentUserId || currentUserId === 'anonymous') return;
    const perm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';

    if (perm === 'denied' && reminderSettings.pushEnabled) {
      reminderSettings.pushEnabled = false;
      saveReminderSettingsToLocalStorage();
      updateReminderSettingsUI();
      return;
    }

    if (reminderSettings.pushEnabled && perm === 'granted') {
      let reg = swRegistration || (await registerServiceWorkerForPush());
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        try { reg = await navigator.serviceWorker.ready; swRegistration = reg; } catch (e) {}
      }
      if (reg && reg.pushManager) {
        try {
          const existing = await reg.pushManager.getSubscription();
          if (existing) {
            const currentVapidKey = await getConfiguredVapidPublicKeyAsync();
            if (currentVapidKey) {
              let expectedKeyBytes = null;
              try {
                expectedKeyBytes = urlBase64ToUint8Array(currentVapidKey);
              } catch (keyErr) {
                setPushFeedbackMessage(
                  keyErr && keyErr.message ? keyErr.message : 'Configured VAPID public key is invalid.',
                  true
                );
                updateReminderSettingsUI();
                return;
              }

              const existingKeyBytes = existing.options && existing.options.applicationServerKey
                ? new Uint8Array(existing.options.applicationServerKey)
                : null;

              if (!existingKeyBytes || !uint8ArraysEqual(existingKeyBytes, expectedKeyBytes)) {
                const res = await subscribeUserToWebPush();
                if (!res.ok) {
                  setPushFeedbackMessage(res.reason || 'Could not update stale push subscription.', true);
                }
                updateReminderSettingsUI();
                return;
              }
            }

            const subJson = existing.toJSON ? existing.toJSON() : JSON.parse(JSON.stringify(existing));
            await savePushSubscriptionToSupabase(subJson);
          } else {
            const res = await subscribeUserToWebPush();
            if (!res.ok) {
              setPushFeedbackMessage(res.reason || 'Could not renew push subscription.', true);
            }
          }
        } catch (e) {
          console.warn('Reconcile push subscription warning:', e);
        }
      }
    }
    updateReminderSettingsUI();
  }

  async function sendTestPushNotification() {
    setPushFeedbackMessage('');
    if (!supabaseClient || !currentUserId || currentUserId === 'anonymous') {
      setPushFeedbackMessage('Please sign in to test server push notifications.', true);
      return;
    }

    // Always ensure an active, valid, and up-to-date push subscription exists before dispatching test push
    const subRes = await subscribeUserToWebPush();
    if (!subRes.ok) {
      setPushFeedbackMessage(subRes.reason || 'Enable Push Notifications first.', true);
      return;
    }
    if (!reminderSettings.pushEnabled) {
      reminderSettings.pushEnabled = true;
      await syncReminderSettingsToSupabase();
      updateReminderSettingsUI();
    }

    try {
      const { data: sessData } = await supabaseClient.auth.getSession();
      const accessToken = sessData && sessData.session ? sessData.session.access_token : '';
      if (!accessToken) {
        setPushFeedbackMessage('Session expired. Please reload and try again.', true);
        return;
      }

      const fnUrl = `${SUPABASE_URL.replace(/\/+$/, '')}/functions/v1/send-scheduled-push`;
      const resp = await fetch(fnUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_ANON_KEY,
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ mode: 'test' }),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok || !json.ok) {
        if (json && typeof json.removedExpired === 'number' && json.removedExpired > 0 && (!json.sent || json.sent === 0)) {
          setPushFeedbackMessage(
            'Your previous push subscription expired and was removed from the server. Click Test Push once more to send to the refreshed browser subscription.',
            true
          );
          return;
        }
        setPushFeedbackMessage(
          (json && json.error) || `Server test push returned status ${resp.status}. Verify Edge Function deployment & secrets.`,
          true
        );
        return;
      }
      setPushFeedbackMessage('Test push notification sent! Check your browser/OS notifications.', false);
    } catch (err) {
      setPushFeedbackMessage('Could not reach push server. Make sure send-scheduled-push Edge Function is deployed.', true);
    }
  }

  async function handlePushToggleChange(wantOn) {
    if (wantOn) {
      const res = await subscribeUserToWebPush();
      if (!res.ok) {
        reminderSettings.pushEnabled = false;
        updateReminderSettingsUI();
        setPushFeedbackMessage(res.reason || 'Could not enable push notifications.', true);
        await syncReminderSettingsToSupabase();
        return;
      }
      reminderSettings.pushEnabled = true;
      setPushFeedbackMessage('Push notifications enabled for your account!', false);
    } else {
      reminderSettings.pushEnabled = false;
      await unsubscribeUserFromWebPush();
      setPushFeedbackMessage('Push notifications disabled.', false);
    }
    updateReminderSettingsUI();
    await syncReminderSettingsToSupabase();
  }

  function updateReminderSettingsUI() {
    const isPushOn = Boolean(reminderSettings.pushEnabled);
    if (settingVoiceToggle) settingVoiceToggle.checked = Boolean(reminderSettings.voiceEnabled);
    if (settingPushToggle) settingPushToggle.checked = isPushOn;
    if (homePushToggle) homePushToggle.checked = isPushOn;
    if (settingDefaultLang) settingDefaultLang.value = reminderSettings.defaultLang === 'ta' ? 'ta' : 'en';
    if (settingTimezoneInfo) settingTimezoneInfo.textContent = getDetectedTimezone();

    const perm = typeof Notification !== 'undefined' ? Notification.permission : 'unsupported';
    const vapidKey = getConfiguredVapidPublicKey();

    if (homePushStatusText) {
      if (perm === 'denied') {
        homePushStatusText.textContent = 'Blocked in browser settings · Allow notifications to receive reminders';
        homePushStatusText.style.color = '#dc2626';
      } else if (perm === 'unsupported') {
        homePushStatusText.textContent = 'Web Push not supported in this browser';
        homePushStatusText.style.color = '#d97706';
      } else if (isPushOn && perm === 'granted') {
        homePushStatusText.textContent = 'Enabled · Alerts arrive even when tab is closed (when browser supports push)';
        homePushStatusText.style.color = '#16a34a';
      } else {
        homePushStatusText.textContent = 'Disabled · Turn ON to receive task reminders even when tab is closed';
        homePushStatusText.style.color = '';
      }
    }
    if (homePushBlockedHelp) {
      homePushBlockedHelp.style.display = perm === 'denied' ? 'block' : 'none';
    }
    if (homePushTestBtn) {
      homePushTestBtn.style.display = isPushOn && perm === 'granted' ? 'inline-flex' : 'none';
    }

    if (settingPermissionStatus) {
      if (perm === 'granted') {
        settingPermissionStatus.textContent = isPushOn
          ? 'Allowed & Subscribed (Push Notifications Active)'
          : (vapidKey ? 'Allowed (Toggle ON to subscribe this browser)' : 'Allowed (Toggle ON to connect Web Push)');
        settingPermissionStatus.style.color = '#16a34a';
      } else if (perm === 'denied') {
        settingPermissionStatus.textContent = 'Blocked in Browser Settings';
        settingPermissionStatus.style.color = '#dc2626';
      } else if (perm === 'default') {
        settingPermissionStatus.textContent = 'Not Requested Yet';
        settingPermissionStatus.style.color = 'var(--slate-600)';
      } else {
        settingPermissionStatus.textContent = 'Not Supported in This Browser';
        settingPermissionStatus.style.color = '#d97706';
      }
    }
    if (settingBlockedInstructions) {
      settingBlockedInstructions.style.display = perm === 'denied' ? 'block' : 'none';
    }
  }

  // --- Helper: Save Slot Update Back to Planner & Views ---
  async function persistTodaySlotsAndRefreshViews(dateKey) {
    saveToLocalStorage();
    if (dateKey === getLocalDateKey(todayDate)) {
      cachedTodaySlots = getTodayWorkProgressSlots();
      if (typeof syncTodayDayScheduleButtonFromState === 'function') {
        syncTodayDayScheduleButtonFromState();
      }
      if (views.home && views.home.classList.contains('active')) {
        renderTodayWorkProgressInPlace();
        updateHomeUnfinishedBanner();
      }
    }
    if (views.summary && views.summary.classList.contains('active') && selectedDateKey === dateKey) {
      renderSummaryView();
    }
    if (views.upcomingSchedule && views.upcomingSchedule.classList.contains('active')) {
      loadAndRenderPageASavedDates();
    }
    if (views.upcomingEventDetails && views.upcomingEventDetails.classList.contains('active') && pageCSelectedDateKey === dateKey) {
      openUpcomingEventDetailsPageC(dateKey);
    }
    if (supabaseClient && currentUserId && currentUserId !== 'anonymous') {
      try {
        await syncDayToSupabase(dateKey, true);
      } catch (e) {
        console.warn('Background reminder slot Supabase sync deferred:', e);
      }
    }
  }

  // --- Next Work Voice Reminder Engine ---
  function findNextUpcomingSlotForToday(excludeSlotId = null, excludeSlotIdx = -1) {
    const todayStr = getLocalDateKey(todayDate);
    const dayData = state.days[todayStr];
    if (!dayData || !Array.isArray(dayData.slots)) return null;

    const now = new Date();
    const currentMins = now.getHours() * 60 + now.getMinutes();

    let best = null;
    dayData.slots.forEach((slot, idx) => {
      if (!slot || isSlotEmpty(slot)) return;
      if (slot.status === 'COMPLETED' || slot.status === 'CANCELLED') return;
      if (excludeSlotId && slot.id && slot.id === excludeSlotId) return;
      if (excludeSlotIdx !== -1 && idx === excludeSlotIdx) return;

      const sStart = getEffectiveSlotStart(dayData, idx);
      const sEnd = typeof slot.end === 'number' && !isNaN(slot.end) ? slot.end : (sStart + 30);
      // Must start around now or later (not already well past without active window)
      if (sEnd <= currentMins) return;

      const taskText = (slot.taskText || slot.text || '').trim();
      if (!taskText) return;

      if (!best || sStart < best.start) {
        best = {
          dateKey: todayStr,
          slotIndex: idx,
          slotId: slot.id || `slot-${idx}`,
          start: sStart,
          end: sEnd,
          title: taskText,
          clientName: slot.clientName || '',
          details: slot.details || '',
          lang: slot.reminderLang || reminderSettings.defaultLang || 'en',
          isMeeting: isSlotMeetingType(slot),
        };
      }
    });
    return best;
  }

  function showNextWorkReminderBanner(nextItem, shouldSpeak = true) {
    if (!nextItem || !nextWorkBanner) return;
    const nwKey = `${nextItem.dateKey}:next:${nextItem.slotId}:${nextItem.start}:${nextItem.end}`;
    if (reminderRuntime.dismissedKeys[nwKey]) return;
    if (reminderRuntime.snoozedUntil[nwKey] && Date.now() < reminderRuntime.snoozedUntil[nwKey]) return;

    activeNextWorkContext = { ...nextItem, nwKey };
    const rangeStr = `${formatMinutesTo12Hour(nextItem.start)} – ${formatMinutesTo12Hour(nextItem.end)}`;
    if (nextWorkBannerTime) nextWorkBannerTime.textContent = rangeStr;
    if (nextWorkBannerTitle) nextWorkBannerTitle.textContent = nextItem.title;
    if (nextWorkBannerDetails) {
      const extra = [];
      if (nextItem.clientName) extra.push(`With: ${nextItem.clientName}`);
      if (nextItem.details) extra.push(nextItem.details);
      nextWorkBannerDetails.textContent = extra.join(' · ') || 'Scheduled upcoming work';
    }
    nextWorkBanner.style.display = 'flex';

    if (shouldSpeak && !reminderRuntime.nextWorkAnnouncedKeys[nwKey]) {
      reminderRuntime.nextWorkAnnouncedKeys[nwKey] = Date.now();
      saveReminderRuntimeToLocalStorage();
      const spoken = buildBilingualReminderSpeechText({
        kind: 'next',
        title: nextItem.title,
        startMin: nextItem.start,
        endMin: nextItem.end,
        lang: nextItem.lang || reminderSettings.defaultLang || 'en',
      });
      speakVoiceReminderText(spoken, nextItem.lang || reminderSettings.defaultLang || 'en');
    }
  }

  function triggerNextWorkReminderAfterCompletion(excludeSlotId = null, excludeSlotIdx = -1) {
    const nextItem = findNextUpcomingSlotForToday(excludeSlotId, excludeSlotIdx);
    if (nextItem) {
      showNextWorkReminderBanner(nextItem, true);
    }
  }

  // --- Meeting Overrun Management ---
  function computeRevisedOverrunSchedule(todayData, meetingIdx, actualEndMin) {
    if (!todayData || !Array.isArray(todayData.slots)) {
      return { ok: false, error: 'Schedule data unavailable.' };
    }
    const meetingSlot = todayData.slots[meetingIdx];
    if (!meetingSlot) return { ok: false, error: 'Meeting slot not found.' };

    const mStart = getEffectiveSlotStart(todayData, meetingIdx);
    const mOrigEnd = typeof meetingSlot.end === 'number' && !isNaN(meetingSlot.end) ? meetingSlot.end : (mStart + 30);

    if (typeof actualEndMin !== 'number' || isNaN(actualEndMin) || actualEndMin <= mStart) {
      return { ok: false, error: 'Actual end time must be after the meeting start time.' };
    }
    if (actualEndMin > 1440) {
      return { ok: false, error: 'Actual end time cannot extend past midnight (12:00 AM).' };
    }

    // Build chronological indices of active (non-empty, non-cancelled, non-completed) slots AFTER this meeting
    const pendingCandidates = [];
    todayData.slots.forEach((s, idx) => {
      if (idx === meetingIdx || !s || isSlotEmpty(s)) return;
      if (s.status === 'COMPLETED' || s.status === 'CANCELLED') return;
      const sStart = getEffectiveSlotStart(todayData, idx);
      const sEnd = typeof s.end === 'number' && !isNaN(s.end) ? s.end : (sStart + 30);
      // Consider any slot that started at/after meeting start or overlaps [mStart, actualEndMin)
      if (sStart >= mOrigEnd || (sStart < actualEndMin && sEnd > mStart)) {
        pendingCandidates.push({
          slotIndex: idx,
          title: (s.taskText || s.text || '').trim(),
          oldStart: sStart,
          oldEnd: sEnd,
          duration: Math.max(5, sEnd - sStart),
        });
      }
    });
    pendingCandidates.sort((a, b) => a.oldStart - b.oldStart);

    // Completed slots that must NEVER be touched (keep occupied windows fixed)
    const fixedWindows = [];
    todayData.slots.forEach((s, idx) => {
      if (idx === meetingIdx || !s || isSlotEmpty(s)) return;
      if (s.status === 'COMPLETED') {
        const sStart = getEffectiveSlotStart(todayData, idx);
        const sEnd = typeof s.end === 'number' && !isNaN(s.end) ? s.end : (sStart + 30);
        fixedWindows.push({ start: sStart, end: sEnd });
      }
    });

    const shifts = [];
    let cursor = actualEndMin;
    let impossible = false;

    for (const item of pendingCandidates) {
      if (item.oldStart >= cursor) {
        // Check if it overlaps any previous shifted/fixed interval; if not, keep untouched
        cursor = Math.max(cursor, item.oldEnd);
        continue;
      }
      // This task overlaps extended meeting or cascaded previous task -> shift forward preserving duration
      let candidateStart = cursor;
      // Avoid fixed COMPLETED slots if possible
      let safety = 0;
      while (safety < 20) {
        safety++;
        const blockingFixed = fixedWindows.find((fw) => candidateStart < fw.end && (candidateStart + item.duration) > fw.start);
        if (!blockingFixed) break;
        candidateStart = blockingFixed.end;
      }
      const candidateEnd = candidateStart + item.duration;
      if (candidateEnd > 1440) {
        impossible = true;
        break;
      }
      shifts.push({
        slotIndex: item.slotIndex,
        title: item.title,
        oldStart: item.oldStart,
        oldEnd: item.oldEnd,
        newStart: candidateStart,
        newEnd: candidateEnd,
      });
      cursor = candidateEnd;
    }

    if (impossible) {
      return {
        ok: false,
        error: 'Shifting subsequent tasks at that end time would push work past midnight (12:00 AM). Choose an earlier end time or adjust tasks manually.',
      };
    }

    return {
      ok: true,
      meetingIdx,
      meetingStart: mStart,
      meetingOrigEnd: mOrigEnd,
      actualEndMin,
      shifts,
    };
  }

  function renderOverrunPreview() {
    if (!overrunDraft || !overrunPreviewList || !overrunActualEndInput) return;
    if (overrunErrorBanner) {
      overrunErrorBanner.style.display = 'none';
      overrunErrorBanner.textContent = '';
    }

    const rawEnd = overrunActualEndInput.value.trim();
    const parsedEnd = parseMeetingStartTime(rawEnd);
    if (!parsedEnd) {
      if (overrunPreviewContainer) overrunPreviewContainer.style.display = 'none';
      overrunDraft.computedPlan = null;
      return;
    }

    const todayData = state.days[overrunDraft.dateKey];
    const plan = computeRevisedOverrunSchedule(todayData, overrunDraft.slotIndex, parsedEnd.minutes);
    if (!plan.ok) {
      overrunDraft.computedPlan = null;
      if (overrunPreviewContainer) overrunPreviewContainer.style.display = 'none';
      if (overrunErrorBanner) {
        overrunErrorBanner.textContent = plan.error;
        overrunErrorBanner.style.display = 'block';
      }
      return;
    }

    overrunDraft.computedPlan = plan;
    overrunPreviewList.innerHTML = '';

    // Show meeting row update first
    const meetingPreviewRow = document.createElement('div');
    meetingPreviewRow.className = 'overrun-preview-item';
    meetingPreviewRow.innerHTML = `<strong>Meeting:</strong> ${overrunDraft.title} <br/><span>${formatMinutesTo12Hour(plan.meetingStart)} – ${formatMinutesTo12Hour(plan.meetingOrigEnd)}</span> → <strong>${formatMinutesTo12Hour(plan.meetingStart)} – ${formatMinutesTo12Hour(plan.actualEndMin)}</strong> (Marked Completed)`;
    overrunPreviewList.appendChild(meetingPreviewRow);

    if (plan.shifts.length === 0) {
      const noShiftRow = document.createElement('div');
      noShiftRow.className = 'overrun-preview-item';
      noShiftRow.textContent = 'No upcoming tasks overlap this ending time — existing tasks remain untouched.';
      overrunPreviewList.appendChild(noShiftRow);
    } else {
      plan.shifts.forEach((sh) => {
        const row = document.createElement('div');
        row.className = 'overrun-preview-item';
        const oldR = `${formatMinutesTo12Hour(sh.oldStart)} – ${formatMinutesTo12Hour(sh.oldEnd)}`;
        const newR = `${formatMinutesTo12Hour(sh.newStart)} – ${formatMinutesTo12Hour(sh.newEnd)}`;
        const titleNode = document.createElement('strong');
        titleNode.textContent = sh.title;
        row.appendChild(titleNode);
        const span = document.createElement('div');
        span.textContent = `${oldR}  →  ${newR} (shifted safely)`;
        row.appendChild(span);
        overrunPreviewList.appendChild(row);
      });
    }

    if (overrunPreviewContainer) overrunPreviewContainer.style.display = 'block';
  }

  function openMeetingOverrunDialog(overrunCtx) {
    overrunDraft = {
      ...overrunCtx,
      computedPlan: null,
    };

    if (overrunMeetingTitle) overrunMeetingTitle.textContent = overrunCtx.title;
    if (overrunMeetingRange) {
      overrunMeetingRange.textContent = `Scheduled: ${formatMinutesTo12Hour(overrunCtx.start)} – ${formatMinutesTo12Hour(overrunCtx.end)}`;
    }
    if (overrunChoicePanel) overrunChoicePanel.style.display = 'block';
    if (overrunYesPanel) overrunYesPanel.style.display = 'none';
    if (overrunErrorBanner) overrunErrorBanner.style.display = 'none';
    if (overrunPreviewContainer) overrunPreviewContainer.style.display = 'none';

    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();
    if (overrunActualEndInput) {
      overrunActualEndInput.value = formatMinutesTo12Hour(Math.max(overrunCtx.end, nowMins));
    }

    if (meetingOverrunDialog) {
      if (typeof meetingOverrunDialog.showModal === 'function') {
        if (!meetingOverrunDialog.open) meetingOverrunDialog.showModal();
      } else {
        meetingOverrunDialog.setAttribute('open', '');
      }
    }

    // Voice announcement of overrun check
    const spoken = buildBilingualReminderSpeechText({
      kind: 'overrun',
      title: overrunCtx.title,
      endMin: overrunCtx.end,
      lang: overrunCtx.lang || reminderSettings.defaultLang || 'en',
    });
    speakVoiceReminderText(spoken, overrunCtx.lang || reminderSettings.defaultLang || 'en');

    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      showLocalPushNotificationViaSw(
        `Meeting Ended? ${overrunCtx.title}`,
        `Scheduled end was ${formatMinutesTo12Hour(overrunCtx.end)}. Confirm if ended or still in progress.`,
        { tag: overrunCtx.overrunKey, type: 'overrun', dateKey: overrunCtx.dateKey }
      );
    }
  }

  function closeMeetingOverrunDialog() {
    stopActiveReminderVoice();
    if (meetingOverrunDialog) {
      if (typeof meetingOverrunDialog.close === 'function') {
        if (meetingOverrunDialog.open) meetingOverrunDialog.close();
      } else {
        meetingOverrunDialog.removeAttribute('open');
      }
    }
  }

  async function confirmOverrunRevisedSchedule() {
    if (!overrunDraft || !overrunActualEndInput) return;
    if (!overrunDraft.computedPlan) {
      renderOverrunPreview();
    }
    const plan = overrunDraft.computedPlan;
    if (!plan || !plan.ok) {
      if (overrunErrorBanner && !overrunErrorBanner.textContent) {
        overrunErrorBanner.textContent = 'Please enter a valid actual end time (e.g. 11:15 AM) or click Now.';
        overrunErrorBanner.style.display = 'block';
      }
      return;
    }

    const dateKey = overrunDraft.dateKey;
    const prevSnapshot = state.days[dateKey] ? JSON.parse(JSON.stringify(state.days[dateKey])) : null;
    try {
      const dayData = state.days[dateKey];
      if (!dayData || !Array.isArray(dayData.slots)) return;

      const mSlot = dayData.slots[plan.meetingIdx];
      if (mSlot) {
        mSlot.end = plan.actualEndMin;
        mSlot.status = 'COMPLETED';
        mSlot.markedAt = getIsoTimestamp();
      }

      plan.shifts.forEach((sh) => {
        const targetSlot = dayData.slots[sh.slotIndex];
        if (!targetSlot) return;
        // Clear old reminder trigger keys for this slot since timing changed
        const oldKeyPrefix = `${dateKey}:${targetSlot.id || sh.slotIndex}:`;
        Object.keys(reminderRuntime.triggeredKeys).forEach((k) => {
          if (k.startsWith(oldKeyPrefix)) delete reminderRuntime.triggeredKeys[k];
        });
        targetSlot.start = sh.newStart;
        targetSlot.end = sh.newEnd;
      });

      if (typeof dayData.endMinutes === 'number') {
        dayData.slots.forEach((s) => {
          if (s && typeof s.end === 'number' && s.end > dayData.endMinutes) {
            dayData.endMinutes = s.end;
          }
        });
      }

      reminderRuntime.overrunHandledKeys[overrunDraft.overrunKey] = Date.now();
      delete reminderRuntime.overrunSnoozedUntil[overrunDraft.overrunKey];
      saveReminderRuntimeToLocalStorage();

      await persistTodaySlotsAndRefreshViews(dateKey);

      const finishedId = mSlot ? mSlot.id : null;
      const finishedIdx = plan.meetingIdx;
      const overrunTitle = overrunDraft.title;
      closeMeetingOverrunDialog();
      overrunDraft = null;

      showMeetingStatusBanner(
        plan.shifts.length > 0 ? 'Schedule updated after meeting overrun' : 'Meeting marked completed',
        plan.shifts.length > 0
          ? `${overrunTitle} ended at ${formatMinutesTo12Hour(plan.actualEndMin)}. ${plan.shifts.length} upcoming task(s) safely shifted.`
          : `${overrunTitle} ended at ${formatMinutesTo12Hour(plan.actualEndMin)}.`,
        false
      );

      triggerNextWorkReminderAfterCompletion(finishedId, finishedIdx);
    } catch (err) {
      console.error('Failed to apply overrun schedule update:', err);
      if (prevSnapshot) {
        state.days[dateKey] = prevSnapshot;
        saveToLocalStorage();
      }
      if (overrunErrorBanner) {
        overrunErrorBanner.textContent = 'Could not update schedule. Existing work has been preserved.';
        overrunErrorBanner.style.display = 'block';
      }
    }
  }

  // --- AI Personal Voice Reminders Dialog & CRUD ---
  function setPersonalReminderMessage(errText, okText) {
    if (prFormError) {
      prFormError.textContent = errText || '';
      prFormError.style.display = errText ? 'block' : 'none';
    }
    if (prFormSuccess) {
      prFormSuccess.textContent = okText || '';
      prFormSuccess.style.display = okText ? 'block' : 'none';
    }
  }

  function renderPersonalRemindersList() {
    if (!personalRemindersList) return;
    personalRemindersList.innerHTML = '';

    if (!personalReminders || personalReminders.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'modal-desc';
      empty.style.margin = '0';
      empty.textContent = 'No personal voice reminders saved yet. Add one above!';
      personalRemindersList.appendChild(empty);
      return;
    }

    const sorted = [...personalReminders].sort((a, b) => {
      const da = `${a.reminderDate || ''}T${a.reminderTime || '00:00'}`;
      const db = `${b.reminderDate || ''}T${b.reminderTime || '00:00'}`;
      return da.localeCompare(db);
    });

    sorted.forEach((item) => {
      const card = document.createElement('div');
      const isDone = item.status === 'completed';
      card.className = `personal-reminder-card${isDone ? ' is-completed' : ''}`;

      const info = document.createElement('div');
      info.className = 'personal-reminder-info';

      const titleLine = document.createElement('p');
      titleLine.className = 'personal-reminder-title';
      const typeEmoji = item.type === 'meeting' ? '📅' : item.type === 'task' ? '📌' : '🔔';
      titleLine.textContent = `${typeEmoji} ${item.title}`;

      const mins = parseHmTimeStrToMinutes(item.reminderTime);
      const timeLabel = mins !== null ? formatMinutesTo12Hour(mins) : (item.reminderTime || '');
      const metaLine = document.createElement('p');
      metaLine.className = 'personal-reminder-meta';
      const langBadge = item.language === 'ta' ? 'தமிழ்' : 'English';
      const parts = [item.reminderDate, timeLabel, langBadge];
      if (item.clientName) parts.push(`With: ${item.clientName}`);
      if (isDone) parts.push('Completed');
      metaLine.textContent = parts.filter(Boolean).join(' · ');

      info.appendChild(titleLine);
      info.appendChild(metaLine);

      if (item.customMessage || item.details) {
        const msgLine = document.createElement('p');
        msgLine.className = 'personal-reminder-meta';
        msgLine.style.fontStyle = 'italic';
        msgLine.textContent = item.customMessage ? `"${item.customMessage}"` : item.details;
        info.appendChild(msgLine);
      }

      const actions = document.createElement('div');
      actions.className = 'personal-reminder-actions';

      const testBtn = document.createElement('button');
      testBtn.type = 'button';
      testBtn.className = 'btn btn-secondary';
      testBtn.textContent = '🔊 Play';
      testBtn.addEventListener('click', () => {
        unlockVoiceAudio(false);
        const text = buildBilingualReminderSpeechText({
          kind: item.type || 'personal',
          title: item.title,
          clientName: item.clientName,
          details: item.details,
          customMessage: item.customMessage,
          lang: item.language || 'en',
        });
        speakVoiceReminderText(text, item.language || 'en');
      });

      const doneBtn = document.createElement('button');
      doneBtn.type = 'button';
      doneBtn.className = 'btn btn-secondary';
      doneBtn.textContent = isDone ? '↩ Reopen' : '✓ Complete';
      doneBtn.addEventListener('click', async () => {
        item.status = isDone ? 'pending' : 'completed';
        item.updatedAt = getIsoTimestamp();
        savePersonalRemindersToLocalStorage();
        renderPersonalRemindersList();
        await syncPersonalReminderToSupabase(item);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn btn-secondary';
      delBtn.style.color = '#dc2626';
      delBtn.textContent = '🗑 Delete';
      delBtn.addEventListener('click', async () => {
        personalReminders = personalReminders.filter((p) => p.id !== item.id);
        savePersonalRemindersToLocalStorage();
        renderPersonalRemindersList();
        await deletePersonalReminderFromSupabase(item.id);
      });

      actions.appendChild(testBtn);
      actions.appendChild(doneBtn);
      actions.appendChild(delBtn);

      card.appendChild(info);
      card.appendChild(actions);
      personalRemindersList.appendChild(card);
    });
  }

  function switchVoiceReminderDialogTab(tabName) {
    const isPersonal = tabName !== 'settings';
    if (vrTabBtnPersonal) {
      vrTabBtnPersonal.classList.toggle('active', isPersonal);
      vrTabBtnPersonal.setAttribute('aria-selected', String(isPersonal));
    }
    if (vrTabBtnSettings) {
      vrTabBtnSettings.classList.toggle('active', !isPersonal);
      vrTabBtnSettings.setAttribute('aria-selected', String(!isPersonal));
    }
    if (vrTabPanelPersonal) vrTabPanelPersonal.style.display = isPersonal ? 'block' : 'none';
    if (vrTabPanelSettings) vrTabPanelSettings.style.display = !isPersonal ? 'block' : 'none';
    if (!isPersonal) {
      updateReminderSettingsUI();
    }
  }

  function openVoiceRemindersDialog(initialTab = 'personal') {
    setPersonalReminderMessage('', '');
    if (prDateInput && !prDateInput.value) {
      prDateInput.value = getLocalDateKey(todayDate);
    }
    if (prLangSelect) {
      prLangSelect.value = reminderSettings.defaultLang === 'ta' ? 'ta' : 'en';
    }
    if (prTimeInput && !prTimeInput.value) {
      const now = new Date();
      prTimeInput.value = formatMinutesTo12Hour(now.getHours() * 60 + now.getMinutes());
    }
    renderPersonalRemindersList();
    updateReminderSettingsUI();
    switchVoiceReminderDialogTab(initialTab);

    if (voiceRemindersDialog) {
      if (typeof voiceRemindersDialog.showModal === 'function') {
        if (!voiceRemindersDialog.open) voiceRemindersDialog.showModal();
      } else {
        voiceRemindersDialog.setAttribute('open', '');
      }
    }
  }

  function closeVoiceRemindersDialog() {
    if (voiceRemindersDialog) {
      if (typeof voiceRemindersDialog.close === 'function') {
        if (voiceRemindersDialog.open) voiceRemindersDialog.close();
      } else {
        voiceRemindersDialog.removeAttribute('open');
      }
    }
  }

  function handlePersonalReminderTimeVoiceInput(rawText) {
    const clean = (rawText || '').trim();
    if (!clean) return;
    if (prTimeInput) {
      const parsed = parseMeetingStartTime(clean);
      if (parsed) {
        prTimeInput.value = formatMinutesTo12Hour(parsed.minutes);
      } else {
        prTimeInput.value = clean;
      }
      prTimeInput.focus();
    }
  }

  async function handleSavePersonalReminder() {
    setPersonalReminderMessage('', '');
    const title = prTitleInput ? prTitleInput.value.trim() : '';
    const dateVal = prDateInput ? prDateInput.value.trim() : getLocalDateKey(todayDate);
    const rawTime = prTimeInput ? prTimeInput.value.trim() : '';
    const parsedTime = parseMeetingStartTime(rawTime);

    if (!title) {
      setPersonalReminderMessage('Please enter a Reminder Title.', '');
      if (prTitleInput) prTitleInput.focus();
      return;
    }
    if (!dateVal || !/^\d{4}-\d{2}-\d{2}$/.test(dateVal)) {
      setPersonalReminderMessage('Please select a valid date.', '');
      return;
    }
    if (!parsedTime) {
      setPersonalReminderMessage('Please enter a valid time (e.g. 4:00 PM) or click Now.', '');
      if (prTimeInput) prTimeInput.focus();
      return;
    }

    const newItem = {
      id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      type: prTypeSelect ? prTypeSelect.value : 'personal',
      title,
      reminderDate: dateVal,
      reminderTime: formatMinutesToHm24(parsedTime.minutes),
      clientName: prClientInput ? prClientInput.value.trim() : '',
      details: prDetailsInput ? prDetailsInput.value.trim() : '',
      customMessage: prMessageInput ? prMessageInput.value.trim() : '',
      language: prLangSelect && prLangSelect.value === 'ta' ? 'ta' : 'en',
      status: 'pending',
      snoozedUntil: null,
      lastTriggeredAt: null,
      updatedAt: getIsoTimestamp(),
    };

    if (prSaveBtn) {
      prSaveBtn.disabled = true;
      prSaveBtn.textContent = 'Saving…';
    }
    try {
      personalReminders.push(newItem);
      savePersonalRemindersToLocalStorage();
      renderPersonalRemindersList();

      await syncPersonalReminderToSupabase(newItem);

      if (prTitleInput) prTitleInput.value = '';
      if (prClientInput) prClientInput.value = '';
      if (prDetailsInput) prDetailsInput.value = '';
      if (prMessageInput) prMessageInput.value = '';

      setPersonalReminderMessage('', `Saved reminder "${title}" for ${dateVal} at ${formatMinutesTo12Hour(parsedTime.minutes)}.`);
      runReminderAndOverrunEngine();
    } finally {
      if (prSaveBtn) {
        prSaveBtn.disabled = false;
        prSaveBtn.textContent = 'Save Reminder';
      }
    }
  }

  // --- Unified 15-Second + Focus/Visibility Background Reminder & Overrun Engine ---
  function checkScheduledSlotRemindersAndOverruns(todayStr, currentMins, nowMs) {
    const dayData = state.days[todayStr];
    if (!dayData || !Array.isArray(dayData.slots)) return;

    for (let idx = 0; idx < dayData.slots.length; idx++) {
      const slot = dayData.slots[idx];
      if (!slot || isSlotEmpty(slot)) continue;
      if (slot.status === 'COMPLETED' || slot.status === 'CANCELLED') continue;

      const sStart = getEffectiveSlotStart(dayData, idx);
      if (typeof slot.end !== 'number' || isNaN(slot.end)) continue;
      const sEnd = slot.end;
      const taskText = (slot.taskText || slot.text || '').trim();
      if (!taskText) continue;

      const isMeeting = isSlotMeetingType(slot);
      const triggerKey = `${todayStr}:${slot.id || idx}:${sStart}:${sEnd}`;
      const snoozeUntil = reminderRuntime.snoozedUntil[triggerKey] || 0;

      // 1. Overrun check for Meetings whose scheduled end has arrived
      if (isMeeting && currentMins >= sEnd) {
        const overrunKey = `overrun:${todayStr}:${slot.id || idx}:${sStart}:${sEnd}`;
        const overrunSnooze = reminderRuntime.overrunSnoozedUntil[overrunKey] || 0;
        if (
          !reminderRuntime.overrunHandledKeys[overrunKey] &&
          nowMs >= overrunSnooze &&
          (!overrunDraft || overrunDraft.overrunKey !== overrunKey || !(meetingOverrunDialog && meetingOverrunDialog.open))
        ) {
          // Only open automatically if no modal is currently blocking the user
          const anyDialogOpen = document.querySelector('dialog[open]');
          if (!anyDialogOpen) {
            reminderRuntime.overrunSnoozedUntil[overrunKey] = nowMs + 60 * 1000; // avoid instant re-open while dialog open
            saveReminderRuntimeToLocalStorage();
            openMeetingOverrunDialog({
              overrunKey,
              dateKey: todayStr,
              slotIndex: idx,
              slotId: slot.id || `slot-${idx}`,
              title: taskText,
              start: sStart,
              end: sEnd,
              lang: slot.reminderLang || reminderSettings.defaultLang || 'en',
            });
            return;
          }
        }
      }

      // 2. Start-time Voice & Card Reminder (within active window [sStart, sEnd))
      const withinWindow = currentMins >= sStart && currentMins < sEnd;
      if (
        withinWindow &&
        !slot.startedAt &&
        !reminderRuntime.startedKeys[triggerKey] &&
        !reminderRuntime.dismissedKeys[triggerKey] &&
        nowMs >= snoozeUntil
      ) {
        // Trigger if never triggered for this key OR snooze just expired
        const alreadyShown = activeReminderContext && activeReminderContext.triggerKey === triggerKey;
        const neverTriggered = !reminderRuntime.triggeredKeys[triggerKey];
        const snoozeExpired = Boolean(reminderRuntime.snoozedUntil[triggerKey] && nowMs >= reminderRuntime.snoozedUntil[triggerKey]);
        if (!alreadyShown && (neverTriggered || snoozeExpired)) {
          delete reminderRuntime.snoozedUntil[triggerKey];
          reminderRuntime.triggeredKeys[triggerKey] = nowMs;
          saveReminderRuntimeToLocalStorage();

          const lang = slot.reminderLang || reminderSettings.defaultLang || 'en';
          const spokenText = buildBilingualReminderSpeechText({
            kind: isMeeting ? 'meeting' : 'task',
            title: taskText,
            clientName: slot.clientName || '',
            details: slot.details || '',
            customMessage: slot.reminderMessage || '',
            startMin: sStart,
            endMin: sEnd,
            lang,
          });
          showActiveReminderCard({
            triggerKey,
            kind: isMeeting ? 'meeting' : 'task',
            dateKey: todayStr,
            slotIndex: idx,
            slotId: slot.id || `slot-${idx}`,
            title: taskText,
            clientName: slot.clientName || '',
            details: slot.details || '',
            timeDisplay: `${formatMinutesTo12Hour(sStart)} – ${formatMinutesTo12Hour(sEnd)}`,
            lang,
            spokenText,
            alarmEnabled: Boolean(slot.alarmEnabled),
          });
          return;
        }
      }
    }
  }

  function checkPersonalVoiceReminders(todayStr, currentMins, nowMs) {
    if (!Array.isArray(personalReminders) || personalReminders.length === 0) return;

    for (const item of personalReminders) {
      if (!item || item.status === 'completed' || item.status === 'cancelled') continue;
      if (item.reminderDate !== todayStr) continue;

      const timeMins = parseHmTimeStrToMinutes(item.reminderTime);
      if (timeMins === null) continue;

      // Active if within [timeMins, timeMins + 30) or matches snoozed reminder expiration
      const triggerKey = `${todayStr}:pr:${item.id}:${timeMins}`;
      const snoozeUntil = reminderRuntime.snoozedUntil[triggerKey] || 0;
      const snoozeExpired = Boolean(snoozeUntil && nowMs >= snoozeUntil && currentMins < timeMins + 120);
      const withinWindow = currentMins >= timeMins && currentMins < timeMins + 30;

      if (
        (withinWindow || snoozeExpired) &&
        !reminderRuntime.startedKeys[triggerKey] &&
        !reminderRuntime.dismissedKeys[triggerKey] &&
        nowMs >= snoozeUntil
      ) {
        const alreadyShown = activeReminderContext && activeReminderContext.triggerKey === triggerKey;
        const neverTriggered = !reminderRuntime.triggeredKeys[triggerKey];
        if (!alreadyShown && (neverTriggered || snoozeExpired)) {
          delete reminderRuntime.snoozedUntil[triggerKey];
          reminderRuntime.triggeredKeys[triggerKey] = nowMs;
          saveReminderRuntimeToLocalStorage();

          item.lastTriggeredAt = getIsoTimestamp();
          item.snoozedUntil = null;
          savePersonalRemindersToLocalStorage();
          syncPersonalReminderToSupabase(item);

          const lang = item.language || reminderSettings.defaultLang || 'en';
          const spokenText = buildBilingualReminderSpeechText({
            kind: item.type || 'personal',
            title: item.title,
            clientName: item.clientName || '',
            details: item.details || '',
            customMessage: item.customMessage || '',
            startMin: timeMins,
            lang,
          });
          showActiveReminderCard({
            triggerKey,
            kind: 'personal',
            personalReminderId: item.id,
            dateKey: todayStr,
            title: item.title,
            clientName: item.clientName || '',
            details: item.details || '',
            timeDisplay: `${formatFullDisplayDate(parseLocalDateKey(todayStr))} · ${formatMinutesTo12Hour(timeMins)}`,
            lang,
            spokenText,
          });
          return;
        }
      }
    }
  }

  function runReminderAndOverrunEngine() {
    if (!currentUserId || currentUserId === 'anonymous') return;
    if (typeof checkDateRollover === 'function') {
      checkDateRollover();
    }
    const todayStr = getLocalDateKey(todayDate);
    if (reminderRuntime.dateKey !== todayStr) {
      reminderRuntime = createDefaultReminderRuntime();
      saveReminderRuntimeToLocalStorage();
    }

    const now = new Date();
    const currentMins = now.getHours() * 60 + now.getMinutes();
    const nowMs = now.getTime();

    checkScheduledSlotRemindersAndOverruns(todayStr, currentMins, nowMs);
    checkPersonalVoiceReminders(todayStr, currentMins, nowMs);
  }

  function startReminderAndOverrunTimers() {
    if (reminderEngineIntervalId) {
      clearInterval(reminderEngineIntervalId);
    }
    reminderEngineIntervalId = setInterval(runReminderAndOverrunEngine, 15000);
    runReminderAndOverrunEngine();
  }

  function resetReminderEngineStateOnLogout() {
    if (reminderEngineIntervalId) {
      clearInterval(reminderEngineIntervalId);
      reminderEngineIntervalId = null;
    }
    hideActiveReminderCard();
    if (nextWorkBanner) nextWorkBanner.style.display = 'none';
    activeNextWorkContext = null;
    overrunDraft = null;
    reminderSettings = createDefaultReminderSettings();
    personalReminders = [];
    reminderRuntime = createDefaultReminderRuntime();
  }

  // --- Wire Event Listeners for Reminders, Overrun & Next Work ---
  if (btnTopReminders) {
    btnTopReminders.addEventListener('click', () => {
      unlockVoiceAudio(false);
      openVoiceRemindersDialog('personal');
    });
  }
  if (vrEnableAudioTopBtn) {
    vrEnableAudioTopBtn.addEventListener('click', () => unlockVoiceAudio(true));
  }
  if (voiceRemindersCloseBtn) {
    voiceRemindersCloseBtn.addEventListener('click', closeVoiceRemindersDialog);
  }
  if (settingDoneBtn) {
    settingDoneBtn.addEventListener('click', closeVoiceRemindersDialog);
  }
  if (vrTabBtnPersonal) {
    vrTabBtnPersonal.addEventListener('click', () => switchVoiceReminderDialogTab('personal'));
  }
  if (vrTabBtnSettings) {
    vrTabBtnSettings.addEventListener('click', () => switchVoiceReminderDialogTab('settings'));
  }
  if (prTimeNowBtn) {
    prTimeNowBtn.addEventListener('click', () => {
      const now = new Date();
      if (prTimeInput) prTimeInput.value = formatMinutesTo12Hour(now.getHours() * 60 + now.getMinutes());
    });
  }
  if (prTimeMicBtn) {
    prTimeMicBtn.addEventListener('click', () => openVoiceLangDialog('prTime'));
  }
  if (prMessageMicBtn) {
    prMessageMicBtn.addEventListener('click', () => openVoiceLangDialog('prMessage'));
  }
  if (prSaveBtn) {
    prSaveBtn.addEventListener('click', handleSavePersonalReminder);
  }

  // Settings Toggles & Audio Test
  if (settingVoiceToggle) {
    settingVoiceToggle.addEventListener('change', () => {
      reminderSettings.voiceEnabled = Boolean(settingVoiceToggle.checked);
      if (!reminderSettings.voiceEnabled) {
        stopActiveReminderVoice();
      } else {
        unlockVoiceAudio(false);
      }
      updateVoiceAudioUnlockUI();
      syncReminderSettingsToSupabase();
    });
  }
  if (settingPushToggle) {
    settingPushToggle.addEventListener('change', async () => {
      await handlePushToggleChange(Boolean(settingPushToggle.checked));
    });
  }
  if (homePushToggle) {
    homePushToggle.addEventListener('change', async () => {
      await handlePushToggleChange(Boolean(homePushToggle.checked));
    });
  }
  if (homePushTestBtn) {
    homePushTestBtn.addEventListener('click', sendTestPushNotification);
  }
  if (settingTestPushBtn) {
    settingTestPushBtn.addEventListener('click', sendTestPushNotification);
  }
  if (homePushOpenSettingsBtn) {
    homePushOpenSettingsBtn.addEventListener('click', () => {
      unlockVoiceAudio(false);
      openVoiceRemindersDialog('settings');
    });
  }
  if (settingDefaultLang) {
    settingDefaultLang.addEventListener('change', () => {
      reminderSettings.defaultLang = settingDefaultLang.value === 'ta' ? 'ta' : 'en';
      syncReminderSettingsToSupabase();
    });
  }
  if (settingTestVoiceBtn) {
    settingTestVoiceBtn.addEventListener('click', () => {
      const wasOff = !reminderSettings.voiceEnabled;
      reminderSettings.voiceEnabled = true;
      if (settingVoiceToggle) settingVoiceToggle.checked = true;
      unlockVoiceAudio(true);
      if (wasOff) syncReminderSettingsToSupabase();
    });
  }

  // Active Reminder Card Action Buttons
  if (vrStartWorkBtn) {
    vrStartWorkBtn.addEventListener('click', async () => {
      unlockVoiceAudio(false);
      if (!activeReminderContext) return;
      const ctx = activeReminderContext;
      reminderRuntime.startedKeys[ctx.triggerKey] = Date.now();
      delete reminderRuntime.snoozedUntil[ctx.triggerKey];
      saveReminderRuntimeToLocalStorage();

      if (ctx.kind !== 'personal' && state.days[ctx.dateKey] && state.days[ctx.dateKey].slots[ctx.slotIndex]) {
        state.days[ctx.dateKey].slots[ctx.slotIndex].startedAt = getIsoTimestamp();
        await persistTodaySlotsAndRefreshViews(ctx.dateKey);
      }
      hideActiveReminderCard();
    });
  }
  if (vrStopVoiceBtn) {
    vrStopVoiceBtn.addEventListener('click', () => {
      stopActiveReminderVoice();
    });
  }
  if (vrSnoozeBtn) {
    vrSnoozeBtn.addEventListener('click', () => {
      if (!activeReminderContext) return;
      const ctx = activeReminderContext;
      const untilMs = Date.now() + 5 * 60 * 1000;
      reminderRuntime.snoozedUntil[ctx.triggerKey] = untilMs;
      saveReminderRuntimeToLocalStorage();
      if (ctx.kind === 'personal' && ctx.personalReminderId) {
        const pr = personalReminders.find((p) => p.id === ctx.personalReminderId);
        if (pr) {
          pr.snoozedUntil = new Date(untilMs).toISOString();
          savePersonalRemindersToLocalStorage();
          syncPersonalReminderToSupabase(pr);
        }
      }
      hideActiveReminderCard();
    });
  }
  if (vrCompleteBtn) {
    vrCompleteBtn.addEventListener('click', async () => {
      unlockVoiceAudio(false);
      if (!activeReminderContext) return;
      const ctx = activeReminderContext;
      reminderRuntime.dismissedKeys[ctx.triggerKey] = Date.now();
      delete reminderRuntime.snoozedUntil[ctx.triggerKey];
      saveReminderRuntimeToLocalStorage();

      if (ctx.kind === 'personal' && ctx.personalReminderId) {
        const pr = personalReminders.find((p) => p.id === ctx.personalReminderId);
        if (pr) {
          pr.status = 'completed';
          pr.updatedAt = getIsoTimestamp();
          savePersonalRemindersToLocalStorage();
          await syncPersonalReminderToSupabase(pr);
        }
        hideActiveReminderCard();
      } else if (state.days[ctx.dateKey] && state.days[ctx.dateKey].slots[ctx.slotIndex]) {
        const slot = state.days[ctx.dateKey].slots[ctx.slotIndex];
        slot.status = 'COMPLETED';
        slot.markedAt = getIsoTimestamp();
        await persistTodaySlotsAndRefreshViews(ctx.dateKey);
        hideActiveReminderCard();
        triggerNextWorkReminderAfterCompletion(slot.id, ctx.slotIndex);
      } else {
        hideActiveReminderCard();
      }
    });
  }
  if (vrDismissBtn) {
    vrDismissBtn.addEventListener('click', () => {
      if (activeReminderContext) {
        reminderRuntime.dismissedKeys[activeReminderContext.triggerKey] = Date.now();
        saveReminderRuntimeToLocalStorage();
      }
      hideActiveReminderCard();
    });
  }

  // Next Work Banner Action Buttons
  if (nwStartWorkBtn) {
    nwStartWorkBtn.addEventListener('click', async () => {
      unlockVoiceAudio(false);
      if (!activeNextWorkContext) return;
      const ctx = activeNextWorkContext;
      reminderRuntime.dismissedKeys[ctx.nwKey] = Date.now();
      saveReminderRuntimeToLocalStorage();
      if (state.days[ctx.dateKey] && state.days[ctx.dateKey].slots[ctx.slotIndex]) {
        state.days[ctx.dateKey].slots[ctx.slotIndex].startedAt = getIsoTimestamp();
        await persistTodaySlotsAndRefreshViews(ctx.dateKey);
      }
      if (nextWorkBanner) nextWorkBanner.style.display = 'none';
      activeNextWorkContext = null;
    });
  }
  if (nwSnoozeBtn) {
    nwSnoozeBtn.addEventListener('click', () => {
      if (activeNextWorkContext) {
        reminderRuntime.snoozedUntil[activeNextWorkContext.nwKey] = Date.now() + 5 * 60 * 1000;
        saveReminderRuntimeToLocalStorage();
      }
      if (nextWorkBanner) nextWorkBanner.style.display = 'none';
    });
  }
  if (nwCompleteBtn) {
    nwCompleteBtn.addEventListener('click', async () => {
      unlockVoiceAudio(false);
      if (!activeNextWorkContext) return;
      const ctx = activeNextWorkContext;
      reminderRuntime.dismissedKeys[ctx.nwKey] = Date.now();
      saveReminderRuntimeToLocalStorage();
      if (state.days[ctx.dateKey] && state.days[ctx.dateKey].slots[ctx.slotIndex]) {
        const slot = state.days[ctx.dateKey].slots[ctx.slotIndex];
        slot.status = 'COMPLETED';
        slot.markedAt = getIsoTimestamp();
        await persistTodaySlotsAndRefreshViews(ctx.dateKey);
        if (nextWorkBanner) nextWorkBanner.style.display = 'none';
        activeNextWorkContext = null;
        triggerNextWorkReminderAfterCompletion(slot.id, ctx.slotIndex);
      } else {
        if (nextWorkBanner) nextWorkBanner.style.display = 'none';
        activeNextWorkContext = null;
      }
    });
  }
  if (nwDismissBtn) {
    nwDismissBtn.addEventListener('click', () => {
      if (activeNextWorkContext) {
        reminderRuntime.dismissedKeys[activeNextWorkContext.nwKey] = Date.now();
        saveReminderRuntimeToLocalStorage();
      }
      if (nextWorkBanner) nextWorkBanner.style.display = 'none';
      activeNextWorkContext = null;
    });
  }

  // Meeting Overrun Modal Listeners
  if (overrunYesBtn) {
    overrunYesBtn.addEventListener('click', () => {
      if (overrunChoicePanel) overrunChoicePanel.style.display = 'none';
      if (overrunYesPanel) overrunYesPanel.style.display = 'block';
      renderOverrunPreview();
    });
  }
  if (overrunNoBtn) {
    overrunNoBtn.addEventListener('click', () => {
      if (overrunDraft) {
        reminderRuntime.overrunSnoozedUntil[overrunDraft.overrunKey] = Date.now() + 5 * 60 * 1000;
        saveReminderRuntimeToLocalStorage();
        showMeetingStatusBanner(
          'Meeting in progress — check-in snoozed 5 minutes',
          `Will check again in 5 minutes for "${overrunDraft.title}".`,
          false
        );
      }
      closeMeetingOverrunDialog();
      overrunDraft = null;
    });
  }
  if (overrunBackBtn) {
    overrunBackBtn.addEventListener('click', () => {
      if (overrunYesPanel) overrunYesPanel.style.display = 'none';
      if (overrunChoicePanel) overrunChoicePanel.style.display = 'block';
    });
  }
  if (overrunCloseBtn) {
    overrunCloseBtn.addEventListener('click', () => {
      if (overrunDraft) {
        reminderRuntime.overrunSnoozedUntil[overrunDraft.overrunKey] = Date.now() + 5 * 60 * 1000;
        saveReminderRuntimeToLocalStorage();
      }
      closeMeetingOverrunDialog();
      overrunDraft = null;
    });
  }
  if (overrunCancelBtn) {
    overrunCancelBtn.addEventListener('click', () => {
      if (overrunDraft) {
        reminderRuntime.overrunSnoozedUntil[overrunDraft.overrunKey] = Date.now() + 5 * 60 * 1000;
        saveReminderRuntimeToLocalStorage();
      }
      closeMeetingOverrunDialog();
      overrunDraft = null;
    });
  }
  if (overrunNowBtn) {
    overrunNowBtn.addEventListener('click', () => {
      const now = new Date();
      if (overrunActualEndInput) {
        overrunActualEndInput.value = formatMinutesTo12Hour(now.getHours() * 60 + now.getMinutes());
      }
      renderOverrunPreview();
    });
  }
  if (overrunActualEndInput) {
    overrunActualEndInput.addEventListener('input', renderOverrunPreview);
    overrunActualEndInput.addEventListener('blur', () => {
      const p = parseMeetingStartTime(overrunActualEndInput.value.trim());
      if (p) {
        overrunActualEndInput.value = formatMinutesTo12Hour(p.minutes);
        renderOverrunPreview();
      }
    });
  }
  if (overrunConfirmRevisedBtn) {
    overrunConfirmRevisedBtn.addEventListener('click', confirmOverrunRevisedSchedule);
  }

  // Trigger reminder & overrun check whenever user focuses/returns to tab
  window.addEventListener('focus', () => {
    runReminderAndOverrunEngine();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      runReminderAndOverrunEngine();
    }
  });

  // Helper to close currently open native modal/dialog (Esc handler)
  function closeAnyOpenDialog() {
    // If child voice dialogs are open on top of Meeting Assistant or Voice Reminders, close only the topmost child first
    if (
      (meetingAssistantDialog && (meetingAssistantDialog.open || meetingAssistantDialog.hasAttribute('open'))) ||
      (voiceRemindersDialog && (voiceRemindersDialog.open || voiceRemindersDialog.hasAttribute('open')))
    ) {
      if (voiceRecordingDialog && (voiceRecordingDialog.open || voiceRecordingDialog.hasAttribute('open'))) {
        closeVoiceRecordingDialog();
        return true;
      }
      if (voiceLangDialog && (voiceLangDialog.open || voiceLangDialog.hasAttribute('open'))) {
        closeVoiceLangDialog();
        return true;
      }
    }
    const dialogs = [
      shortcutsHelpDialog,
      taskSearchDialog,
      summaryEditSlotDialog,
      calendarDialog,
      workDetailDialog,
      changePasswordDialog,
      conflictConfirmDialog,
      slotOverlapWarningDialog,
      settingsConfirmDialog,
      durationConfirmDialog,
      voiceLangDialog,
      voiceRecordingDialog,
      voiceActionDialog,
      voiceAddPreviewDialog,
      voiceReplaceSelectDialog,
      voiceReplaceConfirmDialog,
      voiceMoveSelectDialog,
      voiceMoveCombineDialog,
      voiceDeleteConfirmDialog,
      voiceEditPreviewDialog,
      voiceTimeReviewDialog,
      voiceSlotsPromptDialog,
      voiceMultiSlotDialog,
      voiceNewSlotConfirmDialog,
      meetingAssistantDialog,
      meetingOverrunDialog,
      voiceRemindersDialog,
    ];
    let closedAny = false;
    for (const d of dialogs) {
      if (d && (d.open || d.hasAttribute('open'))) {
        if (d === voiceSlotsPromptDialog) {
          closeVoiceSlotsPromptDialog();
          closedAny = true;
          continue;
        }
        if (d === voiceMultiSlotDialog) {
          closeVoiceMultiSlotDialog();
          closedAny = true;
          continue;
        }
        if (d === meetingOverrunDialog) {
          closeMeetingOverrunDialog();
          closedAny = true;
          continue;
        }
        if (typeof d.close === 'function') {
          d.close();
        } else {
          d.removeAttribute('open');
        }
        closedAny = true;
      }
    }
    return closedAny;
  }

  // Helper to trigger Save action (Ctrl + S)
  function triggerSaveAction() {
    // 1. If inside Edit Slot Modal, trigger modal save
    if (summaryEditSlotDialog && (summaryEditSlotDialog.open || summaryEditSlotDialog.hasAttribute('open'))) {
      if (summaryEditDialogSaveBtn && !summaryEditDialogSaveBtn.disabled) {
        summaryEditDialogSaveBtn.click();
        return;
      }
    }
    // 2. If inside Change Password Modal, trigger submit
    if (changePasswordDialog && (changePasswordDialog.open || changePasswordDialog.hasAttribute('open'))) {
      if (changePasswordForm) {
        if (typeof changePasswordForm.requestSubmit === 'function') {
          changePasswordForm.requestSubmit();
        } else if (changePwdSubmitBtn) {
          changePwdSubmitBtn.click();
        }
        return;
      }
    }
    // 3. If in Summary View, click Save Day
    if (views.summary && views.summary.classList.contains('active')) {
      if (summarySaveBtn && !summarySaveBtn.disabled) {
        summarySaveBtn.click();
        return;
      }
    }
    // 4. If in Slot View, advance/save current slot
    if (views.slot && views.slot.classList.contains('active')) {
      if (slotNextBtn && !slotNextBtn.disabled) {
        slotNextBtn.click();
        return;
      }
    }
    // 5. If in Settings View, advance
    if (views.settings && views.settings.classList.contains('active')) {
      if (settingsNextBtn && !settingsNextBtn.disabled) {
        settingsNextBtn.click();
        return;
      }
    }
    // Fallback: flush pending debounced save
    flushPendingDebouncedSave();
  }

  // Helper to trigger New Task (Alt + N)
  function triggerNewTaskAction() {
    // Directly starts planning/adding task for Today
    const todayStr = getLocalDateKey(todayDate);
    selectedDateKey = todayStr;
    updateDateButtonsState();
    initSettingsView();
    switchView('settings');
    if (startInput) startInput.focus();
  }

  // Global Keyboard Shortcuts Handler
  window.addEventListener('keydown', (e) => {
    const activeEl = document.activeElement;
    const isEditingText = activeEl && (
      activeEl.tagName === 'INPUT' ||
      activeEl.tagName === 'TEXTAREA' ||
      activeEl.isContentEditable
    );

    // 1. Ctrl + S / Cmd + S – Save the current work or form (allowed inside textboxes)
    if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      triggerSaveAction();
      return;
    }

    // 2. Ctrl + K / Cmd + K – Focus task search field / open search dialog
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      openTaskSearchDialog();
      return;
    }

    // 3. Alt + H – Navigate to My Work Board
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'h' || e.key === 'H')) {
      e.preventDefault();
      handleGoToHome(e);
      return;
    }

    // 4. Alt + N – Open New Task form
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === 'n' || e.key === 'N')) {
      e.preventDefault();
      triggerNewTaskAction();
      return;
    }

    // 5. Esc – Close open modal/popup
    if (e.key === 'Escape') {
      const closed = closeAnyOpenDialog();
      if (closed) {
        e.preventDefault();
        return;
      }
    }
  });

  // Dialog backdrop close listeners
  [
    settingsConfirmDialog,
    durationConfirmDialog,
    calendarDialog,
    workDetailDialog,
    changePasswordDialog,
    shortcutsHelpDialog,
    taskSearchDialog,
    voiceLangDialog,
    voiceRecordingDialog,
    voiceActionDialog,
    voiceAddPreviewDialog,
    voiceReplaceSelectDialog,
    voiceReplaceConfirmDialog,
    voiceMoveSelectDialog,
    voiceMoveCombineDialog,
    voiceDeleteConfirmDialog,
    voiceEditPreviewDialog,
    voiceTimeReviewDialog,
    voiceSlotsPromptDialog,
    voiceMultiSlotDialog,
    voiceNewSlotConfirmDialog,
    meetingAssistantDialog,
    meetingOverrunDialog,
    voiceRemindersDialog,
  ].filter(Boolean).forEach((diag) => {
    diag.addEventListener('click', (e) => {
      const rect = diag.getBoundingClientRect();
      const isInDialog =
        rect.top <= e.clientY &&
        e.clientY <= rect.top + rect.height &&
        rect.left <= e.clientX &&
        e.clientX <= rect.left + rect.width;
      if (!isInDialog) {
        if (diag === voiceSlotsPromptDialog) closeVoiceSlotsPromptDialog();
        else if (diag === voiceMultiSlotDialog) closeVoiceMultiSlotDialog();
        else diag.close();
      }
    });
  });

  // Change Password Dialog functionality
  function clearChangePwdMessage() {
    if (!changePwdMessage) return;
    changePwdMessage.textContent = '';
    changePwdMessage.className = 'change-pwd-message';
    changePwdMessage.style.display = 'none';
  }

  function showChangePwdError(msg) {
    if (!changePwdMessage) return;
    changePwdMessage.textContent = msg;
    changePwdMessage.className = 'change-pwd-message error';
    changePwdMessage.style.display = 'block';
  }

  function showChangePwdSuccess(msg) {
    if (!changePwdMessage) return;
    changePwdMessage.textContent = msg;
    changePwdMessage.className = 'change-pwd-message success';
    changePwdMessage.style.display = 'block';
  }

  function resetChangePasswordDialogUI() {
    clearChangePwdMessage();
    if (changePwdPrevInput) {
      changePwdPrevInput.value = '';
      if (changePwdPrevInput.parentElement) changePwdPrevInput.parentElement.style.display = 'block';
    }
    if (changePwdNewInput) {
      changePwdNewInput.value = '';
      if (changePwdNewInput.parentElement) changePwdNewInput.parentElement.style.display = 'block';
    }
    if (changePwdConfirmInput) {
      changePwdConfirmInput.value = '';
      if (changePwdConfirmInput.parentElement) changePwdConfirmInput.parentElement.style.display = 'block';
    }
    if (changePwdShowToggle) {
      changePwdShowToggle.checked = false;
      if (changePwdPrevInput) changePwdPrevInput.type = 'password';
      if (changePwdNewInput) changePwdNewInput.type = 'password';
      if (changePwdConfirmInput) changePwdConfirmInput.type = 'password';
    }
    if (changePwdShowRow) changePwdShowRow.style.display = 'flex';
    if (changePwdDesc) changePwdDesc.style.display = 'block';
    if (changePwdActions) changePwdActions.style.display = 'flex';
    if (changePwdOkActions) changePwdOkActions.style.display = 'none';
    if (changePwdSubmitBtn) {
      changePwdSubmitBtn.disabled = false;
      changePwdSubmitBtn.textContent = 'Save Password';
    }
  }

  if (btnTopDailySummary) {
    btnTopDailySummary.addEventListener('click', () => {
      renderSummaryView();
      switchView('summary');
      if (summaryHeaderTitle) {
        summaryHeaderTitle.focus();
      }
    });
  }

  if (btnTopChangePassword && changePasswordDialog) {
    btnTopChangePassword.addEventListener('click', () => {
      resetChangePasswordDialogUI();
      changePasswordDialog.showModal();
      if (changePwdPrevInput) changePwdPrevInput.focus();
    });
  }

  if (changePwdCancelBtn && changePasswordDialog) {
    changePwdCancelBtn.addEventListener('click', () => {
      changePasswordDialog.close();
    });
  }

  if (changePwdPrevInput) {
    changePwdPrevInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (changePwdNewInput) changePwdNewInput.focus();
      }
    });
  }
  if (changePwdNewInput) {
    changePwdNewInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (changePwdConfirmInput) changePwdConfirmInput.focus();
      }
    });
  }
  if (changePwdConfirmInput) {
    changePwdConfirmInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        if (changePasswordForm) {
          if (typeof changePasswordForm.requestSubmit === 'function') {
            changePasswordForm.requestSubmit();
          } else if (changePwdSubmitBtn) {
            changePwdSubmitBtn.click();
          }
        }
      }
    });
  }

  if (changePwdShowToggle) {
    changePwdShowToggle.addEventListener('change', () => {
      const type = changePwdShowToggle.checked ? 'text' : 'password';
      if (changePwdPrevInput) changePwdPrevInput.type = type;
      if (changePwdNewInput) changePwdNewInput.type = type;
      if (changePwdConfirmInput) changePwdConfirmInput.type = type;
    });
  }

  if (changePasswordForm) {
    changePasswordForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearChangePwdMessage();

      const prevPwd = changePwdPrevInput ? changePwdPrevInput.value : '';
      const newPwd = changePwdNewInput ? changePwdNewInput.value : '';
      const confirmPwd = changePwdConfirmInput ? changePwdConfirmInput.value : '';

      if (!prevPwd) {
        showChangePwdError('Please enter your previous password.');
        if (changePwdPrevInput) changePwdPrevInput.focus();
        return;
      }

      if (!newPwd) {
        showChangePwdError('Please enter a new password.');
        if (changePwdNewInput) changePwdNewInput.focus();
        return;
      }

      if (newPwd.length < 8) {
        showChangePwdError('Password must be at least 8 characters.');
        if (changePwdNewInput) changePwdNewInput.focus();
        return;
      }

      if (!confirmPwd) {
        showChangePwdError('Please confirm your new password.');
        if (changePwdConfirmInput) changePwdConfirmInput.focus();
        return;
      }

      if (newPwd !== confirmPwd) {
        showChangePwdError('New password and confirm password do not match.');
        if (changePwdConfirmInput) changePwdConfirmInput.focus();
        return;
      }

      if (!supabaseClient) {
        showChangePwdError('Authentication is not available.');
        return;
      }

      if (changePwdSubmitBtn) {
        changePwdSubmitBtn.disabled = true;
        changePwdSubmitBtn.textContent = 'Validating…';
      }

      try {
        // Re-authenticate user to validate previous password
        let emailToVerify = currentUserEmail;
        if (!emailToVerify) {
          const { data: userData } = await supabaseClient.auth.getUser();
          if (userData && userData.user) {
            emailToVerify = userData.user.email || '';
            currentUserEmail = emailToVerify;
          }
        }

        if (!emailToVerify) {
          showChangePwdError('Could not verify user account. Please log in again.');
          return;
        }

        const { error: signInError } = await supabaseClient.auth.signInWithPassword({
          email: emailToVerify,
          password: prevPwd,
        });

        if (signInError) {
          showChangePwdError('Incorrect previous password.');
          if (changePwdPrevInput) changePwdPrevInput.focus();
          return;
        }

        // Previous password is valid, now securely update password
        changePwdSubmitBtn.textContent = 'Saving…';
        const { error: updateError } = await supabaseClient.auth.updateUser({
          password: newPwd,
        });

        if (updateError) {
          showChangePwdError(updateError.message || 'Could not update password. Please try again.');
          return;
        }

        // On successful update, hide input fields and show success message with OK button
        if (changePwdPrevInput && changePwdPrevInput.parentElement) changePwdPrevInput.parentElement.style.display = 'none';
        if (changePwdNewInput && changePwdNewInput.parentElement) changePwdNewInput.parentElement.style.display = 'none';
        if (changePwdConfirmInput && changePwdConfirmInput.parentElement) changePwdConfirmInput.parentElement.style.display = 'none';
        if (changePwdShowRow) changePwdShowRow.style.display = 'none';
        if (changePwdDesc) changePwdDesc.style.display = 'none';
        if (changePwdActions) changePwdActions.style.display = 'none';

        showChangePwdSuccess('Your password has been changed successfully!');
        if (changePwdOkActions) changePwdOkActions.style.display = 'flex';
        if (changePwdOkBtn) changePwdOkBtn.focus();
      } catch (err) {
        showChangePwdError('An unexpected error occurred. Please try again.');
      } finally {
        if (changePwdSubmitBtn) {
          changePwdSubmitBtn.disabled = false;
          changePwdSubmitBtn.textContent = 'Save';
        }
      }
    });
  }

  // Handle OK button click after password change: log out and redirect to login
  if (changePwdOkBtn) {
    changePwdOkBtn.addEventListener('click', async () => {
      flushPendingDebouncedSave();
      if (supabaseClient) {
        try {
          await supabaseClient.auth.signOut();
        } catch (e) {
          console.warn('SignOut error:', e);
        }
      }
      try {
        Object.keys(localStorage).forEach((key) => {
          if (key.startsWith('sb-')) {
            localStorage.removeItem(key);
          }
        });
        sessionStorage.clear();
      } catch (e) {
        console.warn('Clear auth storage error:', e);
      }
      state = { lastTimes: { startMinutes: MIN_WORK_TIME, endMinutes: MAX_WORK_TIME }, days: {} };
      resetReminderEngineStateOnLogout();
      window.location.replace('login.html?fresh=true');
    });
  }

  // Log out button: signs out and clears in-memory state; NEVER deletes stored plans
  if (btnLogout) {
    btnLogout.addEventListener('click', async () => {
      flushPendingDebouncedSave();
      if (supabaseClient) {
        try {
          await supabaseClient.auth.signOut();
        } catch (e) {
          console.warn('SignOut error:', e);
        }
      }
      // Clear Supabase session auth tokens and user caches from localStorage and sessionStorage
      // Note: Preserve cached planner data for offline/safety if needed, or clear only the active session tokens
      try {
        Object.keys(localStorage).forEach((key) => {
          if (key.startsWith('sb-')) {
            localStorage.removeItem(key);
          }
        });
        sessionStorage.clear();
      } catch (e) {
        console.warn('Clear auth storage error:', e);
      }
      // Reset in-memory copy only
      state = { lastTimes: { startMinutes: MIN_WORK_TIME, endMinutes: MAX_WORK_TIME }, days: {} };
      resetReminderEngineStateOnLogout();
      window.location.replace('login.html?fresh=true');
    });
  }

  // Save when page is hidden or closed
  window.addEventListener('pagehide', flushPendingDebouncedSave);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushPendingDebouncedSave();
    }
  });

  // --- INITIALIZE PLANNER CODE ONLY IF SESSION EXISTS ---
  async function checkAuthAndStart() {
    if (areKeysPlaceholder() || !supabaseClient) {
      window.location.replace('login.html');
      return;
    }

    try {
      const { data, error } = await supabaseClient.auth.getSession();
      if (error || !data || !data.session || !data.session.user) {
        window.location.replace('login.html');
        return;
      }

      currentUserId = data.session.user.id;
      currentUserEmail = data.session.user.email || "";
      storageKey = `dailyPlanner:${currentUserId}`;

      // Load user's saved plans BEFORE revealing view
      await loadPlans();
      syncTodayDayScheduleButtonFromState();
      await loadPersonalRemindersAndSettings();
      updateReminderSettingsUI();

      document.documentElement.classList.add('auth-ready');

      // Open the Starting Time and Ending Time selection page first with microphone hidden until confirmed
      selectedDateKey = getLocalDateKey(todayDate);
      startLiveTimers();
      await registerServiceWorkerForPush();
      await reconcilePushSubscriptionOnLoad();
      startReminderAndOverrunTimers();
      initSettingsView();
      switchView('settings');
      await renderHomeView();
    } catch (e) {
      console.error('Auth verification error:', e);
      window.location.replace('login.html');
    }
  }

  checkAuthAndStart();
})();
