import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EMPTY_STATE = {
    posts: [],
    postComments: [],
    reactions: [],
    reports: [],
    blocks: [],
    rateEvents: [],
    notifications: [],
    badges: [],
    activity: []
};

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_FILE = process.env.SOCIAL_STORE_PATH
    || path.resolve(MODULE_DIR, '..', 'data', 'social-store.json');

function emptyState() {
    return Object.fromEntries(
        Object.entries(EMPTY_STATE).map(([key, value]) => [key, [...value]])
    );
}

function normalizeState(value) {
    const state = emptyState();
    if (!value || typeof value !== 'object') {
        return state;
    }
    for (const key of Object.keys(state)) {
        if (Array.isArray(value[key])) {
            state[key] = value[key];
        }
    }
    return state;
}

function loadFile(file) {
    if (!existsSync(file)) {
        return emptyState();
    }
    try {
        return normalizeState(JSON.parse(readFileSync(file, 'utf8')));
    } catch {
        return emptyState();
    }
}

export function createSocialStore(file = DEFAULT_FILE) {
    let state = loadFile(file);

    return {
        file,
        load() {
            return state;
        },
        save(snapshot) {
            state = normalizeState(snapshot);
            const directory = path.dirname(file);
            mkdirSync(directory, { recursive: true });
            const temporary = `${file}.tmp`;
            writeFileSync(temporary, JSON.stringify(state, null, 2), 'utf8');
            renameSync(temporary, file);
        }
    };
}
