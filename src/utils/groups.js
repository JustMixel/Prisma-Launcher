export const GROUP_NAME_MAX = 50;
export const GROUP_DESCRIPTION_MAX = 500;

export function normalizeId(value)
{
    if (value === null || value === undefined || value === "") {
        return "";
    }
    return String(value);
}

export function isActiveUser(user)
{
    if (!user || typeof user !== "object") {
        return false;
    }
    if (user.activated === false || user.active === false || user.isActive === false) {
        return false;
    }
    const status = String(user.status || user.estado || "").toLowerCase();
    if (["suspended", "suspendido", "deleted", "eliminado", "banned", "inactive", "inactivo"].includes(status)) {
        return false;
    }
    return user.deleted !== true && user.isDeleted !== true;
}

export function eligibleGroupInvitees(users, creator)
{
    const source = Array.isArray(users) ? users : [];
    const creatorId = normalizeId(creator?.id);
    const creatorUsername = String(creator?.username || "").toLowerCase();

    return source.filter((user) => {
        if (!isActiveUser(user)) {
            return false;
        }
        if (creatorId && normalizeId(user.id) === creatorId) {
            return false;
        }
        if (creatorUsername && String(user.username || "").toLowerCase() === creatorUsername) {
            return false;
        }
        return true;
    });
}

export function searchGroupInvitees(users, query)
{
    const term = String(query || "").trim().replace(/^@+/, "").toLowerCase();
    if (!term) {
        return users;
    }

    return users.filter((user) => {
        const alias = String(user.alias ?? "").replace(/^@+/, "");
        const fields = [
            user.displayName,
            user.username,
            user.publicId,
            user.handle,
            alias,
            user.id
        ];
        return fields.some((field) => String(field ?? "").toLowerCase().includes(term));
    });
}

export function addInviteSelection(selectedIds, userId)
{
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) {
        return selectedIds;
    }
    return selectedIds.includes(id) ? selectedIds : [...selectedIds, id];
}

export function toggleInviteSelection(selectedIds, userId)
{
    const id = Number(userId);
    if (!Number.isInteger(id) || id <= 0) {
        return selectedIds;
    }
    return selectedIds.includes(id)
        ? selectedIds.filter((entry) => entry !== id)
        : addInviteSelection(selectedIds, id);
}

export function buildCreateGroupPayload({ creator, name, description, logo, banner, selectedUserIds })
{
    const invitedUserIds = [...new Set(
        (Array.isArray(selectedUserIds) ? selectedUserIds : [])
            .map((id) => Number(id))
            .filter((id) => Number.isInteger(id) && id > 0)
    )];

    return {
        creator: String(creator || ""),
        name: String(name || "").trim().slice(0, GROUP_NAME_MAX),
        description: String(description || "").trim().slice(0, GROUP_DESCRIPTION_MAX),
        logo: logo || null,
        banner: banner || null,
        invitedUserIds
    };
}

export function memberId(member)
{
    if (member && typeof member === "object") {
        return normalizeId(member.id);
    }
    return normalizeId(member);
}
