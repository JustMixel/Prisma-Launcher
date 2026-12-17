import { buildProjectStats, NO_DATA } from "../utils/projectStats.js";
import styles from "./ProjectStats.module.css";

function ProjectStats({ project })
{
    const sections = buildProjectStats(project);

    return (
        <section className={styles["statsView"]} aria-label="Estadísticas del proyecto">
            <header className={styles["statsHead"]}>
                <h1 className={styles["statsTitle"]}>{project.name}</h1>
                <p className={styles["statsSubtitle"]}>Estadísticas de tu proyecto.</p>
            </header>

            <div className={styles["statsPanel"]}>
                {sections.map((section) => (
                    <section key={section.id} className={styles["statsGroup"]} aria-labelledby={`stats-title-${section.id}`}>
                        <h2 id={`stats-title-${section.id}`} className={styles["statsGroupTitle"]}>{section.title}</h2>
                        <dl className={styles["statsList"]}>
                            {section.metrics.map((metric) => (
                                <div key={metric.id} className={styles["statsRow"]}>
                                    <dt className={styles["statsLabel"]}>{metric.label}</dt>
                                    <dd className={`${styles["statsValue"]} ${metric.value === NO_DATA ? styles["statsEmpty"] : ""}`}>
                                        {metric.value}
                                    </dd>
                                </div>
                            ))}
                        </dl>
                    </section>
                ))}
            </div>
        </section>
    );
}

export default ProjectStats;
