import PrismaStorageManager from "../PrismaStorageManager.jsx";

export default function WorkerTab({
    onNotice,
    onDataChanged,
    config,
    onConfigChange,
    onConfigHydrated
}) {
    return (
        <PrismaStorageManager
            onNotice={onNotice}
            onDataChanged={onDataChanged}
            config={config}
            onConfigChange={onConfigChange}
            onConfigHydrated={onConfigHydrated}
        />
    );
}
