export const MAX_BACKUP_BYTES = 128 * 1024 * 1024
export const MAX_BACKUP_ROWS = 100000

/** Decode the current JSON format or Electron hexadecimal CSV with bounded rows. */
export function decodeBackup(text, now = Date.now(), limits = {}) {
  const maxBytes = limits.bytes ?? MAX_BACKUP_BYTES
  const maxRows = limits.rows ?? MAX_BACKUP_ROWS
  if (typeof text !== 'string') throw new Error('备份内容不是文本 / backup content must be text')
  if (text.length > maxBytes) {
    throw new Error('备份超过大小限制（最多 ' + maxBytes + ' 字节）/ backup exceeds size limit of ' + maxBytes + ' bytes')
  }
  const clean = text.replace(/^\uFEFF/, '').trim()
  if (clean.startsWith('[') || clean.startsWith('{')) {
    const data = JSON.parse(clean)
    const rows = Array.isArray(data) ? data : data.keys
    if (!Array.isArray(rows)) throw new Error('备份缺少键列表 / invalid backup')
    if (rows.length > maxRows) throw rowLimitError(maxRows)
    return rows
  }
  const rows = []
  // Count as we parse so a newline-heavy backup cannot allocate a second array of lines.
  for (const match of clean.matchAll(/[^\r\n]+/g)) {
    if (rows.length >= maxRows) throw rowLimitError(maxRows)
    const [key, dump, rawTTL, extra] = match[0].split(',')
    const ttl = Number(rawTTL)
    if (extra !== undefined || !/^(?:[a-f0-9]{2})*$/i.test(key) || !/^(?:[a-f0-9]{2})+$/i.test(dump ?? '') || !Number.isSafeInteger(ttl)) {
      throw new Error('无效的 CSV 行 / invalid CSV row ' + (rows.length + 1))
    }
    rows.push({ key: { hex: key }, dump, expiresAt: ttl > 0 ? now + ttl : 0 })
  }
  return rows
}

/** Share the row-limit error between current and legacy formats. */
function rowLimitError(maxRows) {
  return new Error('备份超过 ' + maxRows + ' 行 / backup is over the limit of ' + maxRows + ' rows')
}

/** Restore bounded IPC batches with progress and stop before dispatching the next batch. */
export async function restoreBackup(entries, restore, shouldStop, update, batchSize = 500) {
  const result = { imported: 0, processed: 0, failed: 0, errors: [] }
  for (let start = 0; start < entries.length && !shouldStop(); start += batchSize) {
    const rows = entries.slice(start, start + batchSize)
    const batch = await restore(rows)
    result.imported += batch.imported
    result.processed += rows.length
    result.failed += batch.errors.length
    result.errors.push(...batch.errors.slice(0, 3 - result.errors.length)
      .map(error => error.replace(/^row (\d+):/, (_, index) => 'row ' + (start + Number(index)) + ':')))
    update(result)
  }
  return result
}
