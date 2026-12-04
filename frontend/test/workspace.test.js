import assert from 'node:assert/strict'
import test from 'node:test'
import {
  loadWorkspace, migrateProfiles, profileForStorage, saveWorkspace, withoutProfileSecrets,
} from '../src/workspace.js'

test('migrates legacy profiles and keeps native references out of exports', async () => {
  const profile = { id: 'old', addr: '127.0.0.1:6379', password: 'redis-secret', sentinelPassword: 'sentinel-secret', sshKey: 'ssh-key', tlsKey: 'tls-key' }
  const captured = []
  const migrated = await migrateProfiles([profile], async secrets => {
    captured.push(secrets)
    return 'protected-ref'
  }, async () => assert.fail('successful migrations keep the reference'))
  assert.deepEqual(captured, [{ password: 'redis-secret', sentinelPassword: 'sentinel-secret', sshKey: 'ssh-key', tlsKey: 'tls-key' }])
  assert.deepEqual(migrated, [{ id: 'old', addr: profile.addr, secretRef: 'protected-ref' }])
  assert.deepEqual(withoutProfileSecrets(migrated[0]), { id: 'old', addr: profile.addr })
  assert.equal(profile.password, 'redis-secret')
  assert.deepEqual(await profileForStorage({ ...migrated[0], password: '' }, async () => assert.fail('cleared credentials are not saved')), [{ id: 'old', addr: profile.addr }, ''])
})

test('rolls back protected files if a later legacy profile fails to migrate', async () => {
  const profiles = [{ id: 'first', password: 'a' }, { id: 'second', sshPassphrase: 'b' }]
  const removed = []
  await assert.rejects(migrateProfiles(profiles, async ({ password }) => {
    if (password) return 'temporary-ref'
    throw new Error('store unavailable')
  }, async ref => { removed.push(ref) }), /store unavailable/)
  assert.deepEqual(removed, ['temporary-ref'])
  assert.equal(profiles[1].sshPassphrase, 'b')
})

test('reads legacy data and refuses to overwrite corrupt or newer workspaces', () => {
  const storage = new Map()
  const adapter = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) }
  const key = 'test'
  storage.set(key, JSON.stringify({ connections: [], settings: { scanCount: 400 } }))
  assert.equal(loadWorkspace(adapter, key).workspace.settings.scanCount, 400)
  saveWorkspace(adapter, key, [{ id: 'saved', password: 'secret', secretRef: 'ref' }, { id: 'temporary', temporary: true }], [], {})
  assert.deepEqual(loadWorkspace(adapter, key).workspace.connections, [{ id: 'saved', secretRef: 'ref' }])
  for (const raw of ['{invalid', '{"version":999}', '{"connections":{}}']) {
    storage.set(key, raw)
    assert.ok(loadWorkspace(adapter, key).error)
    assert.throws(() => saveWorkspace(adapter, key, [], [], {}))
    assert.equal(storage.get(key), raw)
  }
})
