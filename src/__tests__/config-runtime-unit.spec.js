import {
  CONFIG_PATH,
  CONFIG_SCHEMA_VERSION,
  DEGRADATION_REASON,
  LEGACY_CONFIG_SCHEMA_VERSION,
  ConfigMigrationError,
  ConfigMigrationManager,
  clearConfigClients,
  clearRenderSnapshots,
  consumeAsyncChain,
  convertConfigClient,
  createConfigMigrationManager,
  createConfigSnapshot,
  createTrackedWrapper,
  getConfigClient,
  getConfigClients,
  getLatestRenderSnapshot,
  getPendingAsyncWorkCount,
  getRenderSnapshots,
  migrateConfig,
  migrateConfigInput,
  commitConfigSnapshot,
  rollbackConfig,
  switchConfigPath,
  getConfigMigrationState,
  registerConfigClient,
  recordRenderSnapshot,
  resetAsyncChain,
  unregisterConfigClient,
  validateConfigSnapshot,
  waitForAsyncChain,
  trackAsyncWork,
  configMigration,
} from '../config-runtime'

beforeEach(() => {
  clearConfigClients()
  // The helper name contains "Render"; this is snapshot-registry cleanup, not
  // the testing-library `render` util.
  // eslint-disable-next-line testing-library/no-render-in-setup
  clearRenderSnapshots()
  resetAsyncChain()
  configMigration.reset()
})

describe('async chain tracking', () => {
  test('non-thenable work is returned untouched and not tracked', () => {
    expect(trackAsyncWork(42)).toBe(42)
    expect(trackAsyncWork('sync')).toBe('sync')
    expect(getPendingAsyncWorkCount()).toBe(0)
  })

  test('tracks thenable work and the consumed chain settles with its value', async () => {
    const work = Promise.resolve('done')
    const observed = trackAsyncWork(work)
    expect(observed).toBeInstanceOf(Promise)
    expect(getPendingAsyncWorkCount()).toBe(1)

    const chain = consumeAsyncChain()
    await expect(chain).resolves.toBe('done')
    // Give the settlement reactions time to remove the pending entry.
    await Promise.resolve()
    await Promise.resolve()
    expect(getPendingAsyncWorkCount()).toBe(0)
  })

  test('the consumed chain rejects with the original error', async () => {
    const original = new Error('chain boom')
    trackAsyncWork(Promise.reject(original))
    const chain = consumeAsyncChain()
    await expect(chain).rejects.toBe(original)
  })

  test('waitForAsyncChain reflects the current chain and reset clears it', async () => {
    trackAsyncWork(Promise.resolve('x'))
    await waitForAsyncChain()
    resetAsyncChain()
    await expect(waitForAsyncChain()).resolves.toBeUndefined()
  })

  test('createTrackedWrapper passes through non-functions and is idempotent', () => {
    expect(createTrackedWrapper(null)).toBeNull()
    const raw = jest.fn(() => 'sync-result')
    const tracked = createTrackedWrapper(raw)
    expect(tracked).not.toBe(raw)
    expect(createTrackedWrapper(tracked)).toBe(tracked)
    expect(tracked('a', 'b')).toBe('sync-result')
    expect(raw).toHaveBeenCalledWith('a', 'b')
    // A synchronous result is not chain-tracked.
    expect(getPendingAsyncWorkCount()).toBe(0)
  })

  test('a tracked async wrapper returns an observed promise resolving to the result', async () => {
    const wrapper = createTrackedWrapper(async cb => cb())
    const result = wrapper(async () => 'async-result')
    await expect(result).resolves.toBe('async-result')
    await consumeAsyncChain()
  })
})

describe('versioned client registry', () => {
  test('registers canonical v1 and v2 descriptors and returns copies', () => {
    const legacyClient = {kind: 'legacy'}
    const newClient = {kind: 'new'}
    const legacy = registerConfigClient('legacy', {
      version: 1,
      client: legacyClient,
    })
    const next = registerConfigClient('new', {
      version: 2,
      client: newClient,
      id: 'new-id',
    })

    expect(legacy).toMatchObject({key: 'legacy', version: 1, supported: true})
    expect(next).toMatchObject({key: 'new', version: 2, id: 'new-id'})
    expect(getConfigClient('legacy').client).toBe(legacyClient)
    expect(getConfigClients()).toHaveLength(2)

    // Mutating a returned copy does not touch the registry.
    const fetched = getConfigClient('new')
    fetched.version = 999
    expect(getConfigClient('new').version).toBe(2)

    expect(unregisterConfigClient('legacy')).toBe(true)
    expect(unregisterConfigClient('legacy')).toBe(false)
    expect(getConfigClient('legacy')).toBeUndefined()
  })

  test('accepts a bare client carrying a version marker and defaults unversioned to v1', () => {
    const marked = {version: 3, run: () => {}}
    const entry = registerConfigClient('marked', marked)
    expect(entry.version).toBe(3)
    expect(entry.supported).toBe(false)

    const plain = {run: () => {}}
    const unversioned = registerConfigClient('plain', plain)
    expect(unversioned.version).toBe(LEGACY_CONFIG_SCHEMA_VERSION)
    expect(unversioned.supported).toBe(true)
  })

  test('rejects invalid client registrations with typed migration errors', () => {
    expect(() => registerConfigClient('', {version: 1, client: {}})).toThrow(
      ConfigMigrationError,
    )
    expect(() => registerConfigClient('missing', null)).toThrow(
      /missing client/,
    )
    expect(() =>
      registerConfigClient('bad-version', {version: 'two', client: {}}),
    ).toThrow(ConfigMigrationError)
    expect(() =>
      registerConfigClient('bad-client', {version: 2, client: 'nope'}),
    ).toThrow(/object or function/)

    let caught
    try {
      registerConfigClient('bad-version', {version: 'two', client: {}})
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(ConfigMigrationError)
    expect(caught.code).toBe(DEGRADATION_REASON.UNKNOWN_CLIENT_VERSION)
  })

  test('converts client entries between supported schema versions', () => {
    const client = {}
    const v1 = {
      key: 'q',
      kind: 'query-client',
      version: 1,
      client,
      supported: true,
    }
    const asV2 = convertConfigClient(v1)
    expect(asV2.version).toBe(2)
    expect(asV2.id).toBe('q')
    expect(asV2.client).toBe(client)
    // Same version returns a copy.
    expect(convertConfigClient(asV2)).not.toBe(asV2)
    expect(convertConfigClient(asV2, 1).version).toBe(1)
    expect(convertConfigClient(asV2, 1).id).toBeUndefined()
  })

  test('conversion refuses unknown versions, missing clients and bad targets', () => {
    expect(() => convertConfigClient(null)).toThrow(ConfigMigrationError)
    expect(() =>
      convertConfigClient({key: 'x', version: 7, client: {}}),
    ).toThrow(/Unknown client version 7/)
    expect(() =>
      convertConfigClient({key: 'x', version: 1, client: null}),
    ).toThrow(/cannot be converted/)
    expect(() =>
      convertConfigClient({key: 'x', version: 1, client: {}}, 9),
    ).toThrow(/unknown version 9/)
  })
})

describe('snapshots and validation', () => {
  test('createConfigSnapshot builds a frozen v2 snapshot with options', () => {
    registerConfigClient('q', {version: 2, client: {}})
    const snapshot = createConfigSnapshot(
      {testIdAttribute: 'x'},
      {
        source: 'unit',
        path: CONFIG_PATH.ASYNC_WRAPPER,
        now: 1234,
      },
    )
    expect(snapshot.schemaVersion).toBe(CONFIG_SCHEMA_VERSION)
    expect(snapshot.version).toBe(CONFIG_SCHEMA_VERSION)
    expect(snapshot.source).toBe('unit')
    expect(snapshot.path).toBe(CONFIG_PATH.ASYNC_WRAPPER)
    expect(snapshot.createdAt).toBe(1234)
    expect(snapshot.config.testIdAttribute).toBe('x')
    expect(snapshot.clients).toHaveLength(1)
    expect(Object.isFrozen(snapshot)).toBe(true)
    expect(Object.isFrozen(snapshot.config)).toBe(true)
    expect(Object.isFrozen(snapshot.clients)).toBe(true)
  })

  test('validateConfigSnapshot collects every problem', () => {
    expect(validateConfigSnapshot(null).valid).toBe(false)
    expect(validateConfigSnapshot({}).errors[0].code).toBe(
      DEGRADATION_REASON.UNKNOWN_CONFIG_VERSION,
    )
    expect(
      validateConfigSnapshot({schemaVersion: 9, config: {}}).errors.some(
        e => e.code === DEGRADATION_REASON.UNKNOWN_CONFIG_VERSION,
      ),
    ).toBe(true)
    expect(
      validateConfigSnapshot({schemaVersion: 2, config: 'nope'}).errors.some(
        e => e.path === 'config',
      ),
    ).toBe(true)
    expect(
      validateConfigSnapshot({
        schemaVersion: 2,
        config: {eventWrapper: 'not-fn'},
      }).errors.some(e => e.path === 'config.eventWrapper'),
    ).toBe(true)
    expect(
      validateConfigSnapshot({schemaVersion: 2, clients: 'nope'}).errors.some(
        e => e.path === 'clients',
      ),
    ).toBe(true)
    expect(
      validateConfigSnapshot({
        schemaVersion: 2,
        clients: [null, {key: 'x', version: 5, client: {}}, {version: 2}],
      }).valid,
    ).toBe(false)
    expect(
      validateConfigSnapshot({
        schemaVersion: 2,
        config: {},
        clients: [{key: 'ok', version: 2, client: {}}],
      }).valid,
    ).toBe(true)
  })

  test('migrateConfigInput handles raw legacy config and explicit clients', () => {
    const raw = {testIdAttribute: 'data-testid', eventWrapper: cb => cb()}
    const ready = migrateConfigInput(raw)
    expect(ready.status).toBe('ready')
    expect(ready.snapshot.schemaVersion).toBe(2)
    expect(ready.snapshot.source).toBe('migration')

    expect(migrateConfigInput(null).status).toBe('degraded')
    const unknownVersion = migrateConfigInput({schemaVersion: 42, config: {}})
    expect(unknownVersion.status).toBe('degraded')
    expect(unknownVersion.reason).toBe(
      DEGRADATION_REASON.UNKNOWN_CONFIG_VERSION,
    )

    const badClients = migrateConfigInput({
      config: {},
      clients: [{key: 'bad', version: 13, client: {}}],
    })
    expect(badClients.status).toBe('degraded')
    expect(badClients.reason).toBe(DEGRADATION_REASON.UNKNOWN_CLIENT_VERSION)

    // Non-array clients fall back to the global registry.
    registerConfigClient('registered', {version: 1, client: {}})
    const fromRegistry = migrateConfigInput({config: {}, clients: undefined})
    expect(fromRegistry.status).toBe('ready')
    expect(
      fromRegistry.snapshot.clients.some(client => client.key === 'registered'),
    ).toBe(true)
  })
})

describe('render snapshot registry', () => {
  test('records, returns and clears render snapshots', () => {
    const first = createConfigSnapshot({}, {source: 'render'})
    const second = createConfigSnapshot({}, {source: 'render'})
    recordRenderSnapshot(first)
    recordRenderSnapshot(second)
    expect(getRenderSnapshots()).toEqual([first, second])
    expect(getLatestRenderSnapshot()).toBe(second)
    clearRenderSnapshots()
    expect(getRenderSnapshots()).toEqual([])
    expect(getLatestRenderSnapshot()).toBeUndefined()
  })
})

describe('ConfigMigrationManager', () => {
  test('starts idle and tracks state through commit and rollback', () => {
    const publisher = jest.fn()
    const manager = createConfigMigrationManager({publisher})
    const events = []
    const unsubscribe = manager.subscribe(event => events.push(event.type))

    expect(manager.getState().mode).toBe('idle')
    const legacy = createConfigSnapshot(
      {marker: 'legacy'},
      {path: CONFIG_PATH.LEGACY_ACT, clients: []},
    )
    const asyncPath = createConfigSnapshot(
      {marker: 'async'},
      {path: CONFIG_PATH.ASYNC_WRAPPER, clients: []},
    )

    expect(manager.validate(asyncPath).valid).toBe(true)
    expect(manager.migrate({config: {}}).status).toBe('ready')

    expect(manager.commit(legacy).status).toBe('committed')
    expect(manager.commit(asyncPath).status).toBe('committed')
    expect(manager.getState()).toMatchObject({
      mode: 'committed',
      defaultPath: CONFIG_PATH.ASYNC_WRAPPER,
      canRollback: true,
      historySize: 1,
    })
    expect(publisher).toHaveBeenLastCalledWith(asyncPath)
    expect(events).toContain('commit')

    const rolledBack = manager.rollback()
    expect(rolledBack.status).toBe('rolled-back')
    expect(manager.getState().defaultPath).toBe(CONFIG_PATH.LEGACY_ACT)
    expect(publisher).toHaveBeenLastCalledWith(legacy)
    expect(events).toContain('rollback')
    expect(manager.rollback().status).toBe('no-rollback')

    unsubscribe()
    manager.reset()
    expect(manager.getState().mode).toBe('idle')
    expect(manager.getState().canRollback).toBe(false)
  })

  test('a throwing listener does not block commits', () => {
    const manager = createConfigMigrationManager()
    manager.subscribe(() => {
      throw new Error('listener failure')
    })
    const snapshot = createConfigSnapshot({}, {clients: []})
    expect(manager.commit(snapshot).status).toBe('committed')
  })

  test('invalid commit without fallback degrades without publishing', () => {
    const publisher = jest.fn()
    const manager = new ConfigMigrationManager({publisher})
    const bad = createConfigSnapshot({eventWrapper: 123}, {clients: []})
    const result = manager.commit(bad)
    expect(result.status).toBe('degraded')
    expect(result.snapshot).toBeNull()
    expect(publisher).not.toHaveBeenCalled()
    expect(manager.getActiveSnapshot()).toBeNull()
    expect(manager.getState().mode).toBe('degraded')
  })

  test('invalid commit with an invalid fallback still reports degradation', () => {
    const manager = createConfigMigrationManager({
      fallbackSnapshot: createConfigSnapshot(
        {eventWrapper: 'bad'},
        {clients: []},
      ),
    })
    const invalidCandidate = createConfigSnapshot(
      {asyncWrapper: 1},
      {clients: []},
    )
    const degraded = manager.commit(invalidCandidate)
    expect(degraded.status).toBe('degraded')
    expect(degraded.snapshot).toBeNull()
  })

  test('migrateAndCommit degrades to a valid fallback and retains the reason', () => {
    const fallback = createConfigSnapshot(
      {},
      {path: CONFIG_PATH.LEGACY_ACT, clients: []},
    )
    const publisher = jest.fn()
    const manager = createConfigMigrationManager({
      fallbackSnapshot: fallback,
      publisher,
    })
    registerConfigClient('unknown', {version: 999, client: {}})

    const result = manager.migrateAndCommit({config: {}})
    expect(result.status).toBe('degraded')
    expect(result.reason).toBe(DEGRADATION_REASON.UNKNOWN_CLIENT_VERSION)
    expect(manager.getState().mode).toBe('degraded')
    expect(manager.getActiveSnapshot()).toBe(fallback)
    expect(publisher).toHaveBeenCalledWith(fallback)
  })

  test('migrateAndCommit without fallback returns the degraded migration result', () => {
    const manager = createConfigMigrationManager()
    const result = manager.migrateAndCommit({schemaVersion: 7, config: {}})
    expect(result.status).toBe('degraded')
    expect(manager.getState().mode).toBe('degraded')
  })

  test('rollback to an invalid history entry degrades to the fallback', () => {
    const fallback = createConfigSnapshot({}, {clients: []})
    const manager = createConfigMigrationManager({fallbackSnapshot: fallback})
    const good = createConfigSnapshot({}, {clients: []})
    manager.commit(good)
    // Corrupt the rollback history to simulate an unconvertible stored snapshot.
    manager._history.push({schemaVersion: 123})
    const result = manager.rollback()
    expect(result.status).toBe('degraded')
    expect(manager.getActiveSnapshot()).toBe(fallback)
  })

  test('switchPath uses the bound config getter or an explicit config', () => {
    const manager = createConfigMigrationManager()
    manager.setConfigGetter(() => ({testIdAttribute: 'from-getter'}))
    expect(manager.switchPath(CONFIG_PATH.ASYNC_WRAPPER).status).toBe(
      'committed',
    )
    expect(manager.getActiveSnapshot().config.testIdAttribute).toBe(
      'from-getter',
    )

    const explicit = manager.switchPath(CONFIG_PATH.LEGACY_ACT, {
      testIdAttribute: 'explicit',
    })
    expect(explicit.status).toBe('committed')
    expect(manager.getActiveSnapshot().path).toBe(CONFIG_PATH.LEGACY_ACT)
    expect(manager.getActiveSnapshot().config.testIdAttribute).toBe('explicit')
  })
})

describe('process-wide singleton convenience API', () => {
  test('singleton functions drive the shared manager', () => {
    const snapshot = createConfigSnapshot({}, {clients: []})
    expect(migrateConfig({config: {}}).status).toBe('ready')
    expect(commitConfigSnapshot(snapshot).status).toBe('committed')
    expect(getConfigMigrationState().mode).toBe('committed')
    expect(switchConfigPath(CONFIG_PATH.LEGACY_ACT, {}).status).toBe(
      'committed',
    )
    const rollback = rollbackConfig()
    expect(['rolled-back', 'no-rollback']).toContain(rollback.status)
  })
})

describe('defensive edge branches', () => {
  test('ConfigMigrationError preserves code, version and cause', () => {
    const cause = new Error('root cause')
    const error = new ConfigMigrationError('bad', {
      code: 'X_CODE',
      version: 5,
      cause,
    })
    expect(error).toBeInstanceOf(Error)
    expect(error.name).toBe('ConfigMigrationError')
    expect(error.code).toBe('X_CODE')
    expect(error.version).toBe(5)
    expect(error.cause).toBe(cause)
    expect(new ConfigMigrationError('plain').code).toBeUndefined()
  })

  test('trackAsyncWork accepts null and function values', () => {
    expect(trackAsyncWork(null)).toBeNull()
    const fn = () => {}
    expect(trackAsyncWork(fn)).toBe(fn)
  })

  test('a rejected chain link is recovered by the next tracked work', async () => {
    trackAsyncWork(Promise.reject(new Error('first failure')))
    trackAsyncWork(Promise.resolve('second success'))
    const chain = consumeAsyncChain()
    await expect(chain).resolves.toBe('second success')
  })

  test('migrateConfigInput degrades when normalized config has invalid wrappers', () => {
    const result = migrateConfigInput({eventWrapper: 123})
    expect(result.status).toBe('degraded')
    expect(result.reason).toBe(DEGRADATION_REASON.INVALID_SNAPSHOT)
  })

  test('commit with an invalid candidate and valid fallback activates degradation', () => {
    const fallback = createConfigSnapshot(
      {},
      {path: CONFIG_PATH.LEGACY_ACT, clients: []},
    )
    const manager = createConfigMigrationManager({fallbackSnapshot: fallback})
    const result = manager.commit(
      createConfigSnapshot({asyncWrapper: 1}, {clients: []}),
    )
    expect(result.status).toBe('degraded')
    expect(result.snapshot).toBe(fallback)
    expect(manager.getState().mode).toBe('degraded')
  })

  test('migrateAndCommit commits a ready migration', () => {
    const manager = createConfigMigrationManager()
    const result = manager.migrateAndCommit({config: {testIdAttribute: 'x'}})
    expect(result.status).toBe('committed')
  })

  test('rollback of an invalid history entry without fallback reports degradation', () => {
    const manager = createConfigMigrationManager()
    manager.commit(createConfigSnapshot({}, {clients: []}))
    manager._history.push({schemaVersion: 999})
    const result = manager.rollback()
    expect(result.status).toBe('degraded')
    expect(result.snapshot).toBeNull()
  })

  test('subscribe returns an unsubscribe function that removes the listener', () => {
    const manager = createConfigMigrationManager()
    const listener = jest.fn()
    const unsubscribe = manager.subscribe(listener)
    expect(typeof unsubscribe).toBe('function')
    unsubscribe()
    manager.commit(createConfigSnapshot({}, {clients: []}))
    expect(listener).not.toHaveBeenCalled()
  })

  test('client normalization accepts schemaVersion markers and non-string kinds', () => {
    const bySchema = registerConfigClient('schema', {
      schemaVersion: 2,
      client: {via: 'schemaVersion'},
    })
    expect(bySchema.version).toBe(2)
    expect(bySchema.client.via).toBe('schemaVersion')

    const weirdKind = registerConfigClient('weird-kind', {
      version: 1,
      client: {},
      kind: 42,
    })
    expect(weirdKind.kind).toBe('query-client')
  })

  test('client conversion defaults missing kinds on both upgrade and downgrade', () => {
    const upgraded = convertConfigClient({key: 'q', version: 1, client: {}})
    expect(upgraded.kind).toBe('query-client')
    expect(upgraded.version).toBe(2)

    const downgraded = convertConfigClient(
      {key: 'q', version: 2, client: {}},
      1,
    )
    expect(downgraded.kind).toBe('query-client')
    expect(downgraded.version).toBe(1)
  })

  test('createConfigSnapshot works with no arguments', () => {
    const snapshot = createConfigSnapshot()
    expect(snapshot.schemaVersion).toBe(CONFIG_SCHEMA_VERSION)
    expect(snapshot.config).toEqual({})
    expect(Object.isFrozen(snapshot.config)).toBe(true)
  })

  test('validation reports unknown versions for keyless client entries', () => {
    const result = validateConfigSnapshot({
      schemaVersion: 2,
      clients: [{version: 8, client: {}}],
    })
    expect(result.valid).toBe(false)
    expect(result.errors[0].message).toMatch(
      /Client "0" uses unknown version 8/,
    )
  })

  test('migration tolerates null client entries and keyless clients', () => {
    const result = migrateConfigInput({
      config: {},
      clients: [null, {version: 1, client: {}}],
    })
    expect(result.status).toBe('degraded')
  })

  test('migration of a known v2 snapshot without a path defaults to async-wrapper', () => {
    const result = migrateConfigInput({schemaVersion: 2, config: {}})
    expect(result.status).toBe('ready')
    expect(result.snapshot.path).toBe(CONFIG_PATH.ASYNC_WRAPPER)
  })

  test('migrateAndCommit with an invalid fallback reports degradation without activating', () => {
    const manager = createConfigMigrationManager({
      fallbackSnapshot: createConfigSnapshot(
        {eventWrapper: 'bad'},
        {clients: []},
      ),
    })
    const result = manager.migrateAndCommit({schemaVersion: 7, config: {}})
    expect(result.status).toBe('degraded')
    expect(manager.getActiveSnapshot()).toBeNull()
  })

  test('switchPath without a getter or explicit config snapshots an empty config', () => {
    const manager = createConfigMigrationManager()
    const result = manager.switchPath(CONFIG_PATH.ASYNC_WRAPPER)
    expect(result.status).toBe('committed')
    expect(manager.getActiveSnapshot().config).toEqual({})
  })

  test('_emit defaults the payload and delivers events', () => {
    const manager = createConfigMigrationManager()
    const listener = jest.fn()
    manager.subscribe(listener)
    manager._emit('custom-event')
    expect(listener).toHaveBeenCalledWith({type: 'custom-event'})
  })
})
