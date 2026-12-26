import { useEffect, useRef, useState } from "react";
import type { IsoDate } from "../../domain";

function getDefaultLocalDate(): IsoDate {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function msUntilNextLocalMidnight(): number {
  const now = new Date();
  const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1, 0);
  return Math.max(1000, nextMidnight.getTime() - now.getTime());
}

export function useTodayDate(localDateClock?: () => IsoDate): IsoDate {
  const clockRef = useRef<() => IsoDate>(localDateClock ?? getDefaultLocalDate);
  clockRef.current = localDateClock ?? getDefaultLocalDate;

  const [today, setToday] = useState<IsoDate>(() => clockRef.current());

  useEffect(() => {
    const syncToday = () => {
      const next = clockRef.current();
      setToday((prev) => (prev === next ? prev : next));
    };

    syncToday();

    if (typeof window === "undefined") {
      return undefined;
    }

    let timeoutId: ReturnType<typeof setTimeout> | null = null;

    const scheduleMidnightCheck = () => {
      timeoutId = setTimeout(() => {
        syncToday();
        scheduleMidnightCheck();
      }, msUntilNextLocalMidnight());
    };

    scheduleMidnightCheck();

    const handleVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        syncToday();
      }
    };

    const handleFocus = () => {
      syncToday();
    };

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    window.addEventListener("focus", handleFocus);

    return () => {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      window.removeEventListener("focus", handleFocus);
    };
  }, []);

  return today;
}
