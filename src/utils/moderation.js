// Acciones sancionables de la PCN: cada una se restringe de forma
// independiente (checkbox + duración propia) y vence por su cuenta.
export const SANCTION_ACTIONS = [
    { key: "create_post", labelKey: "moderation.action.create_post", hintKey: "moderation.action.create_post.hint" },
    { key: "comment", labelKey: "moderation.action.comment", hintKey: "moderation.action.comment.hint" },
    { key: "reply", labelKey: "moderation.action.reply", hintKey: "moderation.action.reply.hint" },
    { key: "send_invitation", labelKey: "moderation.action.send_invitation", hintKey: "moderation.action.send_invitation.hint" },
    { key: "create_group", labelKey: "moderation.action.create_group", hintKey: "moderation.action.create_group.hint" },
    { key: "publish_as_group", labelKey: "moderation.action.publish_as_group", hintKey: "moderation.action.publish_as_group.hint" },
    { key: "create_project", labelKey: "moderation.action.create_project", hintKey: "moderation.action.create_project.hint" }
];

export const DURATION_PRESETS = [
    { key: "1d", labelKey: "duration.1d", days: 1 },
    { key: "7d", labelKey: "duration.7d", days: 7 },
    { key: "30d", labelKey: "duration.30d", days: 30 },
    { key: "permanent", labelKey: "duration.permanent", days: null }
];

export function presetToUntil(preset, now = Date.now()) {
    if (!preset || preset.days == null) {
        return null;
    }
    return new Date(now + preset.days * 86400000).toISOString();
}

export function formatRemaining(until, now = Date.now()) {
    if (!until) {
        return "moderation.remainingPermanent";
    }
    const diff = Date.parse(until) - now;
    if (!Number.isFinite(diff) || diff <= 0) {
        return "moderation.remainingExpired";
    }
    const days = Math.floor(diff / 86400000);
    const hours = Math.floor((diff % 86400000) / 3600000);
    const minutes = Math.floor((diff % 3600000) / 60000);
    if (days > 0) {
        return `${days}d ${hours}h`;
    }
    if (hours > 0) {
        return `${hours}h ${minutes}m`;
    }
    return `${minutes}m`;
}

export function formatUntil(until, language = "es") {
    if (!until) {
        return "moderation.remainingPermanent";
    }
    const time = Date.parse(until);
    if (!Number.isFinite(time)) {
        return "—";
    }
    return new Date(time).toLocaleString(language, {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
    });
}
