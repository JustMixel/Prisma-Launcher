// Medidor de contraseña compartido (registro y cambio de contraseña):
// barra de cinco criterios + nivel coloreado + lista de reglas.
import { useLanguage } from "../hooks/useLanguage.js";
import { passwordStrength } from "../utils/passwordStrength.js";
import styles from "./PasswordStrength.module.css";

export default function PasswordStrength({ value = "" }) {
    const { t } = useLanguage();
    if (!value) {
        return null;
    }
    const strength = passwordStrength(value);
    return (
        <div className={styles.meter} aria-live="polite">
            <div className={styles.head}>
                <span>{t("account.passwordStrength")}</span>
                <span className={styles.level} data-level={strength.level}>
                    {t(strength.labelKey)}
                </span>
            </div>
            <div className={styles.bar}>
                {[0, 1, 2, 3, 4].map((index) => (
                    <span
                        key={index}
                        className={`${styles.seg} ${index < strength.score ? styles.segOn : ""}`}
                        data-level={strength.level}
                    />
                ))}
            </div>
            <ul className={styles.rules}>
                {strength.checks.map((check) => (
                    <li key={check.key} className={check.ok ? styles.ruleOk : undefined}>
                        {check.ok ? "✓" : "•"} {t(`account.passwordRule${check.key}`)}
                    </li>
                ))}
            </ul>
        </div>
    );
}
