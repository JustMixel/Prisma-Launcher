import styles from "./ProjectCard.module.css";

const DEFAULT_THUMBNAIL = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 160 96'%3E%3Crect width='160' height='96' fill='%23121211'/%3E%3Cpath d='M32 68h96' stroke='%23d9cd00' stroke-width='4'/%3E%3C/svg%3E";

const UPDATE_ICON = (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <ellipse cx="12" cy="6" rx="8" ry="3" />
        <path d="M4 6v12c0 1.66 3.58 3 8 3s8-1.34 8-3V6" />
        <path d="M4 12c0 1.66 3.58 3 8 3s8-1.34 8-3" />
        <path d="M12 12v7" />
        <path d="M9.5 16.5 12 19l2.5-2.5" />
    </svg>
);

const TEST_ICON = (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="4" width="18" height="16" />
        <path d="M3 9h18" />
        <circle cx="7" cy="6.5" r="0.9" fill="currentColor" stroke="none" />
        <circle cx="10" cy="6.5" r="0.9" fill="currentColor" stroke="none" />
        <path d="M7.5 13 5.5 15l2 2" />
        <path d="M11 17h5" />
    </svg>
);

function ProjectCard({
    projectName = "Proyecto Prisma",
    developer = "Prisma Dev",
    currentVersion = "1.0.0",
    thumbnail = DEFAULT_THUMBNAIL,
    showActions = false,
    onUpdate,
    onTesting
})
{
    return (
        <article className={styles["projectCard"]}>
            <div className={styles["cardInner"]}>
                {showActions && (
                    <div className={styles["cardActions"]}>
                        <button className={styles["iconButton"]} type="button" aria-label="Actualizar" title="Actualizar" onClick={onUpdate}>
                            {UPDATE_ICON}
                        </button>
                        <button className={styles["iconButton"]} type="button" aria-label="Testing" title="Testing" onClick={onTesting}>
                            {TEST_ICON}
                        </button>
                    </div>
                )}

                <img className={styles["thumbnail"]} src={thumbnail || DEFAULT_THUMBNAIL} alt="" />

                <div className={styles["info"]}>
                    <h3 className={styles["name"]} title={projectName}>{projectName}</h3>
                    <p className={styles["meta"]}>
                        <span className={styles["developer"]}>{developer}</span>
                        <span className={styles["version"]}>{currentVersion}</span>
                    </p>
                </div>
            </div>
        </article>
    );
}

export default ProjectCard;
