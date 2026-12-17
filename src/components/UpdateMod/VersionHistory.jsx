import { useState } from "react";
import { useLanguage } from "../../hooks/useLanguage.js";
import { formatTimeLeft } from "../../utils/mediaPublishing.js";
import {
    isEditableVersion,
    latestVersionId,
    resolveVersionStatus,
    sortVersions
} from "../../utils/versionHistory.js";
import styles from "./VersionHistory.module.css";

const DEFAULT_THUMBNAIL = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 160 96'%3E%3Crect width='160' height='96' fill='%23121211'/%3E%3Cpath d='M32 68h96' stroke='%23d9cd00' stroke-width='4'/%3E%3C/svg%3E";

function formatDate(value, language = "es")
{
    const time = new Date(value ?? "").getTime();
    if (!Number.isFinite(time)) {
        return "";
    }
    return new Date(time).toLocaleString(language, {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit"
    });
}

const STATUS_LABELS = {
    published: "versions.statusPublished",
    scheduled: "versions.statusScheduled",
    draft: "versions.statusDraft"
};

function VersionHistory({
    projectName = "Proyecto",
    thumbnail = DEFAULT_THUMBNAIL,
    versions = [],
    busy = false,
    onEditVersion = () => {},
    onDeleteVersion = () => {}
})
{
    const { t, language } = useLanguage();
    const [confirmId, setConfirmId] = useState(null);
    const ordered = sortVersions(versions);
    const latestId = latestVersionId(versions);

    if (ordered.length === 0) {
        return (
            <p className={styles["empty"]}>
                {t("versions.empty", { name: projectName })}
            </p>
        );
    }

    return (
        <div className={styles["history"]}>
            <p className={styles["lead"]}>
                {t("versions.hint")}
            </p>

            <ul className={styles["list"]}>
                {ordered.map((version) => {
                    const status = resolveVersionStatus(version);
                    const editable = isEditableVersion(versions, version.id);
                    const isLatest = String(version.id) === String(latestId);
                    return (
                        <li
                            key={version.id}
                            className={`${styles["card"]} ${status === "scheduled" ? styles["card-pending"] : ""}`}
                        >
                            <img className={styles["thumb"]} src={thumbnail || DEFAULT_THUMBNAIL} alt="" />

                            <div className={styles["info"]}>
                                <div className={styles["titleRow"]}>
                                    <strong className={styles["name"]} title={version.name || version.version}>
                                        {version.name || t("versions.versionLabel", { version: version.version || t("versions.noNumber") })}
                                    </strong>
                                    <span className={styles["version"]}>{version.version || "—"}</span>
                                    <span className={`${styles["badge"]} ${styles[`badge-${status}`]}`}>
                                        {t(STATUS_LABELS[status])}
                                    </span>
                                </div>

                                <span className={styles["meta"]}>
                                    {t("versions.createdOn", { date: formatDate(version.createdAt, language) || "—" })}
                                    {isLatest ? t("versions.latestSuffix") : ""}
                                    {status === "scheduled" && version.releaseAt
                                        ? t("versions.releasesIn", { when: formatTimeLeft(version.releaseAt) || t("versions.soon") })
                                        : ""}
                                    {status === "published" && version.releaseAt
                                        ? t("versions.publishedOn", { date: formatDate(version.releaseAt, language) })
                                        : ""}
                                </span>

                                {version.changelog && (
                                    <p className={styles["changelog"]}>{version.changelog.split(/\r?\n/)[0]}</p>
                                )}
                            </div>

                            {editable && (
                                <div className={styles["actions"]}>
                                    <button
                                        className={styles["action"]}
                                        type="button"
                                        onClick={() => onEditVersion(version)}
                                        disabled={busy}
                                        title={status === "scheduled" ? t("versions.editScheduled") : t("versions.editLatest")}
                                    >
                                        {t("versions.edit")}
                                    </button>
                                    {confirmId === version.id ? (
                                        <span className={styles["confirm"]}>
                                            {t("versions.deleteConfirm")}
                                            <button
                                                className={styles["danger"]}
                                                type="button"
                                                disabled={busy}
                                                onClick={async () => {
                                                    setConfirmId(null);
                                                    await onDeleteVersion(version.id);
                                                }}
                                            >
                                                {t("versions.yes")}
                                            </button>
                                            <button
                                                className={styles["action"]}
                                                type="button"
                                                onClick={() => setConfirmId(null)}
                                            >
                                                {t("versions.no")}
                                            </button>
                                        </span>
                                    ) : (
                                        <button
                                            className={styles["danger"]}
                                            type="button"
                                            disabled={busy}
                                            onClick={() => setConfirmId(version.id)}
                                        >
                                            {t("common.delete")}
                                        </button>
                                    )}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
        </div>
    );
}

export default VersionHistory;
