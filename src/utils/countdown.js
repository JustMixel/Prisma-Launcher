import { useEffect, useState } from "react";

export const COUNTDOWN_REFRESH_MS = 30000;

export function formatCountdown(releasedate)
{
    if (!releasedate) {
        return null;
    }

    const target = new Date(releasedate).getTime();
    if (!Number.isFinite(target)) {
        return null;
    }

    const diff = target - Date.now();
    if (diff <= 0) {
        return null;
    }

    const days = Math.floor(diff / 86400000);
    const hours = Math.floor((diff % 86400000) / 3600000);
    const minutes = Math.floor((diff % 3600000) / 60000);
    return `${days}d ${String(hours).padStart(2, "0")}h ${String(minutes).padStart(2, "0")}m`;
}

export function countdownLabel(releasedate, countdownBadge)
{
    if (countdownBadge === false) {
        return null;
    }
    return formatCountdown(releasedate);
}

export function useCountdown(releasedate, countdownBadge)
{
    const [countdown, setCountdown] = useState(() => countdownLabel(releasedate, countdownBadge));

    useEffect(() => {
        const update = () => setCountdown(countdownLabel(releasedate, countdownBadge));
        update();
        const intervalId = setInterval(update, COUNTDOWN_REFRESH_MS);
        return () => clearInterval(intervalId);
    }, [releasedate, countdownBadge]);

    return countdown;
}
