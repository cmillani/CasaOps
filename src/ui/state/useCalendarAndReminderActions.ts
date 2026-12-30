import type React from "react";
import { useCallback } from "react";
import {
  addIsoDays,
  type CalendarCard,
  type CasaOpsGraph,
  type DomainError,
  type EntityId,
  getEntityTitle,
  type IsoDate,
  type ReminderPreferences,
  type Result,
  type UpdateGatePatch,
  type UpdateTaskPatch,
  updateGate,
  updateTask,
} from "../../domain";
import {
  type ReminderDailyLedger,
  writeReminderLedger,
  writeReminderPreferences,
} from "../../storage";
import type { CalendarRescheduleRequest } from "../calendar/CalendarReschedulePopover";
import { formatShortDate } from "../format/dates";
import type { CasaOpsProviderRuntime } from "./appProviderRuntime";
import type { RefinementPromotionAction } from "./context";

export function useCalendarAndReminderActions(runtime: CasaOpsProviderRuntime) {
  const {
    router,
    effectiveGraphRef,
    todayRef,
    routeCalendarStartRef,
    reminderSettingsOpenRef,
    reminderSettingsTriggerRefCurrent,
    fallbackReminderTriggerRef,
    setReminderPrefs,
    setReminderLedger,
    setReminderSettingsOpen,
    setReminderSettingsTriggerRef,
    commitGraphMutation,
  } = runtime;

  const updateReminderPrefs = useCallback((patch: Partial<ReminderPreferences>) => {
    setReminderPrefs((prev) => {
      const next: ReminderPreferences = { ...prev, ...patch };
      writeReminderPreferences(next);
      return next;
    });
  }, []);

  const updateReminderLedger = useCallback((next: ReminderDailyLedger) => {
    writeReminderLedger(next);
    setReminderLedger(next);
  }, []);

  const dismissDailyReminderBanner = useCallback(() => {
    setReminderLedger((prev) => {
      const base: ReminderDailyLedger =
        prev.date === todayRef.current
          ? prev
          : { date: todayRef.current, notified_keys: [], banner_dismissed: false };
      const next: ReminderDailyLedger = { ...base, banner_dismissed: true };
      writeReminderLedger(next);
      return next;
    });
  }, []);

  const openReminderSettings = useCallback((triggerRef?: React.RefObject<HTMLElement | null>) => {
    const nextTrigger = triggerRef ?? fallbackReminderTriggerRef;
    if (
      reminderSettingsOpenRef.current &&
      reminderSettingsTriggerRefCurrent.current === nextTrigger
    ) {
      setReminderSettingsOpen(false);
      return;
    }
    setReminderSettingsTriggerRef(nextTrigger);
    setReminderSettingsOpen(true);
  }, []);

  const closeReminderSettings = useCallback(() => {
    setReminderSettingsOpen(false);
  }, []);

  const navigateToCalendarFromReminder = useCallback(
    (inspectEntityId?: EntityId) => {
      router.navigateFocusCalendar({
        start: null,
        inspectId: inspectEntityId ?? null,
      });
    },
    [router.navigateFocusCalendar],
  );

  const rescheduleCalendarCard = useCallback(
    async (request: CalendarRescheduleRequest): Promise<boolean> => {
      const { card, target, nextDate } = request;
      const currentGraph = effectiveGraphRef.current;
      const title = getEntityTitle(currentGraph, card.entity_id) ?? card.title;

      const result = await commitGraphMutation(
        (g, ctx): Result<{ readonly graph: CasaOpsGraph }, DomainError> => {
          if (card.entity_type === "task") {
            const patch: UpdateTaskPatch =
              target === "both"
                ? { scheduled_date: nextDate, follow_up_date: nextDate }
                : target === "follow_up"
                  ? { follow_up_date: nextDate }
                  : { scheduled_date: nextDate };
            return updateTask(g, card.entity_id, patch, ctx);
          }

          const patch: UpdateGatePatch =
            target === "both"
              ? { unlock_date: nextDate, follow_up_date: nextDate }
              : target === "follow_up"
                ? { follow_up_date: nextDate }
                : { unlock_date: nextDate };
          return updateGate(g, card.entity_id, patch, ctx);
        },
        (output) => {
          const currentToday = todayRef.current;
          const visibleStart = routeCalendarStartRef.current ?? currentToday;
          const visibleEnd = addIsoDays(visibleStart, 6);
          const formattedDate = nextDate !== null ? formatShortDate(nextDate, currentToday) : null;
          const isOffWeek = nextDate !== null && (nextDate < visibleStart || nextDate > visibleEnd);

          const promotions: RefinementPromotionAction[] = [];
          if (isOffWeek && nextDate !== null && formattedDate !== null) {
            promotions.push({
              label: `View ${formattedDate}`,
              kind: "jump_calendar_date",
              calendarDate: nextDate,
            });
          }

          if (
            nextDate === null &&
            card.entity_type === "gate" &&
            (target === "primary" || target === "both")
          ) {
            const updatedGate = output.graph.gates[card.entity_id];
            if (
              updatedGate !== undefined &&
              updatedGate.status === "locked" &&
              updatedGate.ball_in_court === "none" &&
              updatedGate.unlock_date === null
            ) {
              return {
                undoLabel: `Clear unlock date for ${title}`,
                refinement: {
                  summary: `Cleared unlock date for "${title}" — gate stays locked in Passive Watch`,
                  targetEntityId: card.entity_id,
                  targetEntityType: "gate",
                  showDatePresets: false,
                  showNoteAction: false,
                  promotions,
                },
              };
            }
          }

          const summary =
            formattedDate !== null
              ? `Moved "${title}" to ${formattedDate}`
              : target === "follow_up"
                ? `Cleared check-in for "${title}"`
                : `Cleared date for "${title}"`;

          return {
            undoLabel:
              formattedDate !== null
                ? `Move ${title} to ${formattedDate}`
                : `Clear date for ${title}`,
            refinement: {
              summary,
              targetEntityId: card.entity_id,
              targetEntityType: card.entity_type,
              showDatePresets: false,
              showNoteAction: false,
              promotions,
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const scheduleExistingTask = useCallback(
    async (taskId: EntityId, date: IsoDate): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, taskId) ?? taskId;
      const result = await commitGraphMutation(
        (g, ctx) => updateTask(g, taskId, { scheduled_date: date }, ctx),
        () => {
          const currentToday = todayRef.current;
          const visibleStart = routeCalendarStartRef.current ?? currentToday;
          const visibleEnd = addIsoDays(visibleStart, 6);
          const formattedDate = formatShortDate(date, currentToday);
          const isOffWeek = date < visibleStart || date > visibleEnd;
          const promotions: RefinementPromotionAction[] = isOffWeek
            ? [
                {
                  label: `View ${formattedDate}`,
                  kind: "jump_calendar_date",
                  calendarDate: date,
                },
              ]
            : [];
          return {
            undoLabel: `Schedule ${title}`,
            refinement: {
              summary: `Scheduled "${title}" for ${formattedDate}`,
              targetEntityId: taskId,
              targetEntityType: "task",
              showDatePresets: false,
              showNoteAction: false,
              promotions,
            },
          };
        },
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  const clearCalendarCheckIn = useCallback(
    async (card: CalendarCard): Promise<boolean> => {
      const title = getEntityTitle(effectiveGraphRef.current, card.entity_id) ?? card.title;
      const result = await commitGraphMutation(
        (g, ctx): Result<{ readonly graph: CasaOpsGraph }, DomainError> =>
          card.entity_type === "task"
            ? updateTask(g, card.entity_id, { follow_up_date: null }, ctx)
            : updateGate(g, card.entity_id, { follow_up_date: null }, ctx),
        () => ({
          undoLabel: `Clear check-in for ${title}`,
          refinement: {
            summary: `Cleared check-in date for "${title}" — item stays open`,
            targetEntityId: card.entity_id,
            targetEntityType: card.entity_type,
            showDatePresets: false,
            showNoteAction: false,
            promotions: [],
          },
        }),
      );
      return result.ok;
    },
    [commitGraphMutation],
  );

  return {
    updateReminderPrefs,
    updateReminderLedger,
    dismissDailyReminderBanner,
    openReminderSettings,
    closeReminderSettings,
    navigateToCalendarFromReminder,
    rescheduleCalendarCard,
    scheduleExistingTask,
    clearCalendarCheckIn,
  };
}
