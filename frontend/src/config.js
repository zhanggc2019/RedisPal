import { MAX_BACKUP_BYTES } from './backup.js'

// Shared key scanning and workspace limits used by the desktop shell.
export const KEY_PAGE_SIZES = [100, 400, 1000, 5000, 10000]
export const DEFAULT_KEY_PAGE_SIZE = 10000
export const DEFAULT_KEY_LOAD_LIMIT = 200000
export const WORKSPACE_STORAGE_KEY = 'ardm-workspace-v1'
export const MAX_BACKUP_MB = Math.round(MAX_BACKUP_BYTES / 1048576)
