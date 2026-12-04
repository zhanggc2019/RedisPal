import assert from 'node:assert/strict'
import test from 'node:test'
import { restoreBackup } from '../src/backup.js'

test('restores bounded batches and stops after reporting the completed batch', async () => {
  const seen = []
  let stop = false
  const result = await restoreBackup([1, 2, 3, 4, 5], async rows => {
    seen.push(rows)
    return rows.includes(4) ? { imported: 1, errors: ['row 2: conflict'] } : { imported: 2, errors: [] }
  }, () => stop, progress => { stop = progress.processed === 4 }, 2)
  assert.deepEqual(seen, [[1, 2], [3, 4]])
  assert.deepEqual(result, { imported: 3, processed: 4, failed: 1, errors: ['row 4: conflict'] })
})
