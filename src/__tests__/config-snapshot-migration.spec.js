import * as React from 'react'
import {
  render,
  cleanup,
  configure,
  getConfig,
  fireEvent,
  resetConfig,
  createConfigSnapshot,
  validateConfigSnapshot,
  migrateConfigInput,
  createConfigMigrationManager,
  configMigration,
  migrateAndCommitConfig,
  commitConfigSnapshot,
  rollbackConfig,
  getConfigMigrationState,
  registerConfigClient,
  clearConfigClients,
  getRenderSnapshots,
  getLatestRenderSnapshot,
  CONFIG_PATH,
  DEGRADATION_REASON,
  CONFIG_SCHEMA_VERSION,
} from '../'

const flushMicrotasks = () =>
  new Promise(resolve => {
    setTimeout(resolve, 0)
  })

beforeEach(() => {
  resetConfig()
  clearConfigClients()
})

afterEach(async () => {
  // Belt and braces: the index entry already auto-cleans after each test.
  await cleanup()
  clearConfigClients()
})

describe('per-render configuration snapshots', () => {
  test('each render records an immutable versioned snapshot of the current config', () => {
    const defaultEventWrapper = getConfig().eventWrapper

    render(<div data-testid="first">first</div>)

    // These are snapshot-registry handles, not `render` results.
    // eslint-disable-next-line testing-library/render-result-naming-convention
    const snapshots = getRenderSnapshots()
    expect(snapshots).toHaveLength(1)
    // eslint-disable-next-line testing-library/render-result-naming-convention
    const snapshot = getLatestRenderSnapshot()
    expect(snapshot.schemaVersion).toBe(CONFIG_SCHEMA_VERSION)
    expect(snapshot.version).toBe(CONFIG_SCHEMA_VERSION)
    expect(snapshot.source).toBe('render')
    expect(Object.isFrozen(snapshot)).toBe(true)
    expect(Object.isFrozen(snapshot.config)).toBe(true)
    // The snapshot binds the wrappers exactly as configured at render time.
    expect(snapshot.config.eventWrapper).toBe(defaultEventWrapper)
    expect(typeof snapshot.config.asyncWrapper).toBe('function')
    expect(snapshot.clients).toEqual([])
  })

  test('switching a wrapper after a render only affects later renders', () => {
    const previousEventWrapper = getConfig().eventWrapper

    render(<div data-testid="before-switch">before</div>)
    // eslint-disable-next-line testing-library/render-result-naming-convention
    const firstSnapshot = getLatestRenderSnapshot()
    expect(firstSnapshot.config.eventWrapper).toBe(previousEventWrapper)

    const replacementEventWrapper = jest.fn(cb => cb())
    configure({eventWrapper: replacementEventWrapper})

    // The already-taken snapshot is unchanged even though global config moved.
    expect(firstSnapshot.config.eventWrapper).toBe(previousEventWrapper)
    expect(getConfig().eventWrapper).not.toBe(previousEventWrapper)
    expect(getConfig().eventWrapper.__rtlOriginalWrapper).toBe(
      replacementEventWrapper,
    )

    // The switched wrapper is in effect for subsequent operations.
    const dispatch = jest.fn(() => 'dispatch-result')
    expect(getConfig().eventWrapper(dispatch)).toBe('dispatch-result')
    expect(replacementEventWrapper).toHaveBeenCalledTimes(1)

    render(<div data-testid="after-switch">after</div>)
    // eslint-disable-next-line testing-library/render-result-naming-convention
    const secondSnapshot = getLatestRenderSnapshot()
    expect(secondSnapshot).not.toBe(firstSnapshot)
    expect(secondSnapshot.config.eventWrapper).toBe(getConfig().eventWrapper)
    expect(secondSnapshot.config.eventWrapper).not.toBe(previousEventWrapper)
  })

  test('snapshots capture legacy and new clients registered at render time', () => {
    const legacyClient = {name: 'legacy-query-client'}
    const newClient = {name: 'new-query-client'}
    registerConfigClient('legacy', {version: 1, client: legacyClient})
    registerConfigClient('new', {version: 2, client: newClient, id: 'new-id'})

    render(<div />)
    // eslint-disable-next-line testing-library/render-result-naming-convention
    const snapshot = getLatestRenderSnapshot()

    expect(snapshot.clients).toHaveLength(2)
    expect(snapshot.clients.map(client => client.version).sort()).toEqual([
      1, 2,
    ])
    const legacyEntry = snapshot.clients.find(client => client.key === 'legacy')
    const newEntry = snapshot.clients.find(client => client.key === 'new')
    // Live clients are carried by reference (coexistence, no unsafe copy).
    expect(legacyEntry.client).toBe(legacyClient)
    expect(newEntry.client).toBe(newClient)
  })
})

describe('cleanup async chain and global default restoration', () => {
  test('cleanup unmounts synchronously and waits for the current async wrapper chain', async () => {
    let resolveWrapperChain
    const wrapperCalls = []
    configure({
      asyncWrapper: cb => {
        wrapperCalls.push(cb)
        return new Promise(resolve => {
          resolveWrapperChain = () => resolve(cb())
        })
      },
    })

    render(<div data-testid="pending" />)

    // Start an async wrapper chain that is still in flight.
    const chainResult = getConfig().asyncWrapper(async () => 'chain-done')

    const cleanupPromise = cleanup()
    expect(cleanupPromise).toBeInstanceOf(Promise)

    // The DOM teardown is synchronous even though the chain is pending.
    expect(document.body).toBeEmptyDOMElement()

    let cleanupSettled = false
    cleanupPromise.then(() => {
      cleanupSettled = true
    })
    await flushMicrotasks()
    await flushMicrotasks()
    expect(cleanupSettled).toBe(false)

    resolveWrapperChain()
    await chainResult.catch(() => {})
    await cleanupPromise
    expect(cleanupSettled).toBe(true)
    expect(wrapperCalls).toHaveLength(1)
  })

  test('cleanup rejects with the original chain error and still restores defaults', async () => {
    const originalError = new Error('original async chain failure')
    configure({asyncWrapper: () => Promise.reject(originalError)})
    configure({testIdAttribute: 'custom-testid'})

    render(<div />)
    expect(getConfig().testIdAttribute).toBe('custom-testid')

    // Drive the failing chain and let the caller observe the same original error.
    const chainResult = getConfig().asyncWrapper(() => undefined)
    await expect(chainResult).rejects.toBe(originalError)

    await expect(cleanup()).rejects.toBe(originalError)

    // Restoration ran in the finally block despite the failure.
    expect(getConfig().testIdAttribute).toBe('data-testid')
    expect(getConfig().asyncWrapper).toBeInstanceOf(Function)
    expect(getConfig().eventWrapper).toBeInstanceOf(Function)
  })

  test('cleanup restores global defaults and drops config-added clients', async () => {
    const defaultEventWrapper = getConfig().eventWrapper
    configure({
      testIdAttribute: 'leaked-testid',
      queryClient: {version: 2, clients: []},
    })
    expect(getConfig().testIdAttribute).toBe('leaked-testid')
    expect(getConfig().queryClient).toEqual({version: 2, clients: []})

    render(<div />)
    await cleanup()

    expect(getConfig().testIdAttribute).toBe('data-testid')
    expect(getConfig().queryClient).toBeUndefined()
    expect(getConfig().eventWrapper).toBe(defaultEventWrapper)
    expect(getRenderSnapshots()).toEqual([])
  })
})

describe('versioned migration: coexistence, validation, commit and rollback', () => {
  test('v1 and v2 clients coexist and migrate to the current schema safely', () => {
    const legacyClient = {id: 'legacy'}
    const newClient = {id: 'new'}
    registerConfigClient('legacy-q', {version: 1, client: legacyClient})
    registerConfigClient('new-q', {version: 2, client: newClient})

    const snapshot = createConfigSnapshot(getConfig())
    const result = migrateConfigInput(snapshot)

    expect(result.status).toBe('ready')
    expect(result.snapshot.schemaVersion).toBe(CONFIG_SCHEMA_VERSION)
    expect(result.snapshot.clients.every(client => client.version === 2)).toBe(
      true,
    )
    expect(
      result.snapshot.clients.find(client => client.key === 'legacy-q').client,
    ).toBe(legacyClient)
    expect(
      result.snapshot.clients.find(client => client.key === 'new-q').client,
    ).toBe(newClient)
  })

  test('unknown client version enters explicit degradation with a reason and fallback path', () => {
    const fallback = createConfigSnapshot(
      {testIdAttribute: 'data-testid'},
      {path: CONFIG_PATH.LEGACY_ACT, clients: []},
    )
    const publisher = jest.fn()
    const manager = createConfigMigrationManager({
      fallbackSnapshot: fallback,
      publisher,
    })

    registerConfigClient('unknown-q', {version: 99, client: {}})

    const result = manager.migrateAndCommit({config: getConfig()})

    expect(result.status).toBe('degraded')
    expect(result.reason).toBe(DEGRADATION_REASON.UNKNOWN_CLIENT_VERSION)
    expect(manager.getState().mode).toBe('degraded')
    expect(manager.getState().defaultPath).toBe(CONFIG_PATH.LEGACY_ACT)
    expect(manager.getActiveSnapshot()).toBe(fallback)
    // The known-good fallback is published through the same commit gate.
    expect(publisher).toHaveBeenCalledWith(fallback)
  })

  test('a snapshot that fails complete validation is never committed as the default path', () => {
    const publisher = jest.fn()
    const manager = createConfigMigrationManager({publisher})

    const invalidSnapshot = createConfigSnapshot(
      {eventWrapper: 'not-a-function'},
      {clients: []},
    )
    const validation = validateConfigSnapshot(invalidSnapshot)
    expect(validation.valid).toBe(false)
    expect(validation.errors[0].path).toBe('config.eventWrapper')

    const result = manager.commit(invalidSnapshot)
    expect(result.status).toBe('degraded')
    expect(publisher).not.toHaveBeenCalled()
    expect(manager.getActiveSnapshot()).toBeNull()
    expect(manager.getState().mode).toBe('degraded')
  })

  test('commit switches the default path atomically and rollback restores the previous one at runtime', () => {
    const publisher = jest.fn()
    const manager = createConfigMigrationManager({
      publisher,
      getConfig: () => getConfig(),
    })

    const legacySnapshot = createConfigSnapshot(
      {marker: 'legacy'},
      {path: CONFIG_PATH.LEGACY_ACT, clients: []},
    )
    const asyncSnapshot = createConfigSnapshot(
      {marker: 'async'},
      {path: CONFIG_PATH.ASYNC_WRAPPER, clients: []},
    )

    manager.commit(legacySnapshot)
    manager.commit(asyncSnapshot)
    expect(manager.getState().defaultPath).toBe(CONFIG_PATH.ASYNC_WRAPPER)
    expect(publisher).toHaveBeenLastCalledWith(asyncSnapshot)
    expect(manager.getState().canRollback).toBe(true)

    const rollbackResult = manager.rollback()
    expect(rollbackResult.status).toBe('rolled-back')
    expect(manager.getState().defaultPath).toBe(CONFIG_PATH.LEGACY_ACT)
    expect(publisher).toHaveBeenLastCalledWith(legacySnapshot)

    // Rolling back again has nothing to restore and does not throw.
    expect(manager.rollback().status).toBe('no-rollback')
  })

  test('switchPath validates and commits a new path for the current config', () => {
    const manager = createConfigMigrationManager()
    manager.setConfigGetter(() => ({testIdAttribute: 'data-testid'}))

    const result = manager.switchPath(CONFIG_PATH.ASYNC_WRAPPER)
    expect(result.status).toBe('committed')
    expect(manager.getState().defaultPath).toBe(CONFIG_PATH.ASYNC_WRAPPER)
  })
})

describe('process-wide migration wiring', () => {
  test('singleton commit/rollback drives the shared migration state', () => {
    const first = createConfigSnapshot(getConfig(), {
      path: CONFIG_PATH.LEGACY_ACT,
      clients: [],
    })
    const second = createConfigSnapshot(getConfig(), {
      path: CONFIG_PATH.ASYNC_WRAPPER,
      clients: [],
    })

    expect(commitConfigSnapshot(first).status).toBe('committed')
    expect(commitConfigSnapshot(second).status).toBe('committed')
    expect(getConfigMigrationState().defaultPath).toBe(
      CONFIG_PATH.ASYNC_WRAPPER,
    )

    const rollbackResult = rollbackConfig()
    expect(rollbackResult.status).toBe('rolled-back')
    expect(getConfigMigrationState().defaultPath).toBe(CONFIG_PATH.LEGACY_ACT)
    expect(configMigration.getActiveSnapshot()).toBe(first)

    // A snapshot without a `config` payload is committed by the manager while
    // the wired publisher skips applying undefined config.
    expect(
      commitConfigSnapshot({schemaVersion: CONFIG_SCHEMA_VERSION, clients: []})
        .status,
    ).toBe('committed')
  })

  test('unknown version degrades through the singleton and the legacy render/event path keeps working', async () => {
    registerConfigClient('future-client', {version: 2026, client: {}})

    const result = migrateAndCommitConfig({config: getConfig()})
    expect(result.status).toBe('degraded')
    expect(result.reason).toBe(DEGRADATION_REASON.UNKNOWN_CLIENT_VERSION)
    expect(getConfigMigrationState().mode).toBe('degraded')

    // After explicit degradation/rollback the old synchronous act + event
    // wrapper behavior is still fully usable.
    function Counter() {
      const [count, setCount] = React.useState(0)
      return (
        <button type="button" onClick={() => setCount(current => current + 1)}>
          {`count:${count}`}
        </button>
      )
    }

    const {container} = render(<Counter />)
    const button = container.querySelector('button')
    fireEvent.click(button)
    expect(button).toHaveTextContent('count:1')
    fireEvent.click(button)
    expect(button).toHaveTextContent('count:2')

    await cleanup()
  })
})
