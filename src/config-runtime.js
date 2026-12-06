/**
 * Configuration runtime for React Testing Library.
 *
 * This module owns the pieces that make configuration migration safe across
 * tests:
 *
 * - {@link createConfigSnapshot} captures an immutable, versioned picture of
 *   the effective config (including the active wrappers and registered
 *   clients). `render` takes one snapshot per render so switching a wrapper or
 *   the default migration path only affects subsequent renders.
 * - {@link trackAsyncWork} / {@link consumeAsyncChain} bookkeep the async
 *   chains started by wrappers so `cleanup` can wait for them.
 * - The client registry keeps legacy (schema version 1) and new (schema
 *   version 2) clients side by side during a migration window.
 * - {@link ConfigMigrationManager} implements the validate -> commit gate,
 *   runtime rollback and explicit degradation for versions that cannot be
 *   converted safely.
 *
 * The module is intentionally framework agnostic: it never imports React or
 * the DOM. `config.js` and `pure.js` wire it into the public API.
 */

/* eslint-disable prefer-object-has-own -- Object.hasOwn is not available in every runtime RTL supports; Object.prototype.hasOwnProperty.call is the compatible form (same convention as src/pure.js). */

export const CONFIG_SCHEMA_VERSION = 2
export const LEGACY_CONFIG_SCHEMA_VERSION = 1

/**
 * The two runtime paths a configuration snapshot can describe.
 *
 * - `sync-act`: the legacy path where test configuration is driven by the
 *   synchronous `act` wrapper. Kept as the known-good degradation/rollback
 *   target.
 * - `async-wrapper`: the migrated path where wrapper work is tracked as an
 *   async chain and `cleanup` waits for it.
 */
export const CONFIG_PATH = Object.freeze({
  LEGACY_ACT: 'sync-act',
  ASYNC_WRAPPER: 'async-wrapper',
})

export const SUPPORTED_CONFIG_VERSIONS = Object.freeze([
  LEGACY_CONFIG_SCHEMA_VERSION,
  CONFIG_SCHEMA_VERSION,
])

/**
 * Machine-readable degradation reasons. Tests and tooling can branch on
 * these instead of matching error messages.
 */
export const DEGRADATION_REASON = Object.freeze({
  UNKNOWN_CONFIG_VERSION: 'unknown-config-version',
  UNKNOWN_CLIENT_VERSION: 'unknown-client-version',
  INVALID_SNAPSHOT: 'invalid-snapshot',
  UNSAFE_CONVERSION: 'unsafe-conversion',
  INVALID_CLIENT: 'invalid-client',
})

const TRACKED_WRAPPER = Symbol('rtl.trackedWrapper')

let snapshotSequence = 0
let renderSnapshotSequence = 0

/**
 * Error raised when a configuration or client cannot be validated or
 * converted. The original cause is preserved on `cause` so callers never lose
 * the underlying failure.
 */
export class ConfigMigrationError extends Error {
  constructor(message, {code, version, cause} = {}) {
    super(message, cause === undefined ? undefined : {cause})
    this.name = 'ConfigMigrationError'
    if (code !== undefined) {
      this.code = code
    }
    if (version !== undefined) {
      this.version = version
    }
  }
}

function isThenable(value) {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    typeof value.then === 'function'
  )
}

function isNonNullClient(value) {
  return (
    value !== null && (typeof value === 'object' || typeof value === 'function')
  )
}

function firstErrorCode(errors) {
  /* istanbul ignore next -- callers only invoke this with non-empty error lists */
  return errors.length > 0
    ? errors[0].code
    : DEGRADATION_REASON.INVALID_SNAPSHOT
}

/* -------------------------------------------------------------------------- */
/* Async chain tracking                                                       */
/* -------------------------------------------------------------------------- */

// The current chain. Every tracked wrapper result is appended to it. The
// promise is replaced (not mutated) on each track so `consumeAsyncChain` can
// hand a stable chain to `cleanup`.
let asyncChain = Promise.resolve()
const pendingAsyncWork = new Set()

/**
 * Track a promise-like returned by a configuration wrapper.
 *
 * Returns an observed native promise that settles with the same value/error as
 * `work`. The wrapper boundary returns this observed promise to its caller, so
 * the original thenable is consumed exactly once by the tracker's assimilation.
 * That matters for thenables whose `then` has side effects — notably the
 * act-compat thenable, whose `then` drives React's act scope bookkeeping and
 * must not be subscribed to twice.
 *
 * Non-thenable results are returned untouched so synchronous wrappers (the
 * default `eventWrapper` returns the dispatch result synchronously) keep their
 * exact contract.
 *
 * @template T
 * @param {T} work
 * @returns {T|Promise<T>}
 */
export function trackAsyncWork(work) {
  if (!isThenable(work)) {
    return work
  }

  const observed = Promise.resolve(work).then(
    value => {
      pendingAsyncWork.delete(observed)
      return value
    },
    error => {
      pendingAsyncWork.delete(observed)
      throw error
    },
  )
  pendingAsyncWork.add(observed)

  // Continue the chain from either settlement state of the previous link so a
  // single rejected wrapper cannot poison tracking of later work.
  asyncChain = asyncChain.then(
    () => observed,
    () => observed,
  )
  // Attach a no-op handler immediately: the chain may reject before `cleanup`
  // consumes it, and we do not want an unhandled rejection in the meantime.
  asyncChain.catch(() => {})

  return observed
}

/**
 * Wrap a configuration wrapper so every invocation contributes its async
 * result to the tracked chain. The wrapped function returns the observed
 * promise (or the raw synchronous result). Already-tracked wrappers are
 * returned as-is, which makes snapshot replay idempotent.
 *
 * @param {Function} wrapper
 * @returns {Function}
 */
export function createTrackedWrapper(wrapper) {
  if (typeof wrapper !== 'function') {
    return wrapper
  }
  if (wrapper[TRACKED_WRAPPER] === true) {
    return wrapper
  }

  const trackedWrapper = (...args) => {
    const result = wrapper(...args)
    return trackAsyncWork(result)
  }
  Object.defineProperty(trackedWrapper, TRACKED_WRAPPER, {
    value: true,
    configurable: true,
  })
  trackedWrapper.__rtlOriginalWrapper = wrapper
  return trackedWrapper
}

/**
 * Number of tracked wrapper promises that have not settled yet.
 *
 * @returns {number}
 */
export function getPendingAsyncWorkCount() {
  return pendingAsyncWork.size
}

/**
 * Return the current async chain and reset the tracker to a fresh resolved
 * chain. `cleanup` awaits the returned chain; its rejection is the original
 * error from the failing wrapper work.
 *
 * @returns {Promise<unknown>}
 */
export function consumeAsyncChain() {
  const chain = asyncChain
  asyncChain = Promise.resolve()
  pendingAsyncWork.clear()
  return chain
}

/**
 * Promise that settles when the chain tracked so far settles. Prefer
 * {@link consumeAsyncChain} from `cleanup` so each teardown owns its chain.
 *
 * @returns {Promise<unknown>}
 */
export function waitForAsyncChain() {
  return asyncChain
}

/**
 * Drop all tracked chain state. Primarily useful for tests and the migration
 * reset path.
 */
export function resetAsyncChain() {
  asyncChain = Promise.resolve()
  pendingAsyncWork.clear()
}

/* -------------------------------------------------------------------------- */
/* Versioned client registry (old + new clients coexist)                      */
/* -------------------------------------------------------------------------- */

/**
 * @typedef {Object} ConfigClientEntry
 * @property {string} key        Registry key (e.g. `'query'`).
 * @property {string} kind       Client kind (e.g. `'query-client'`).
 * @property {number} version   Schema version of the client descriptor.
 * @property {*} client          The live client object (carried by reference).
 * @property {string} [id]       Stable identifier for v2 descriptors.
 * @property {boolean} [supported] Whether the descriptor version is known.
 */

const clientRegistry = new Map()

function cloneClientEntry(entry) {
  return {...entry}
}

function normalizeClientEntry(key, input) {
  if (typeof key !== 'string' || key.length === 0) {
    throw new ConfigMigrationError(
      'A config client must be registered with a non-empty string key.',
      {code: DEGRADATION_REASON.INVALID_CLIENT},
    )
  }
  if (input === undefined || input === null) {
    throw new ConfigMigrationError(
      `Cannot register client "${key}": missing client.`,
      {code: DEGRADATION_REASON.INVALID_CLIENT},
    )
  }

  // Canonical descriptor form: { version, client, kind?, id? }.
  const isDescriptor =
    typeof input === 'object' &&
    (Object.prototype.hasOwnProperty.call(input, 'client') ||
      Object.prototype.hasOwnProperty.call(input, 'version') ||
      Object.prototype.hasOwnProperty.call(input, 'schemaVersion'))

  let version, client, id
  let kind = 'query-client'

  if (isDescriptor) {
    version = input.version ?? input.schemaVersion
    client = Object.prototype.hasOwnProperty.call(input, 'client')
      ? input.client
      : input
    kind = input.kind ?? kind
    id = input.id
  } else {
    // A bare client object/function may carry its own version marker.
    version =
      input.version ?? input.clientVersion ?? input.__configSchemaVersion
    client = input
  }
  if (version === undefined) {
    // Unversioned clients are treated as legacy (v1) descriptors: the original
    // sync-act configuration shape had no schema version.
    version = LEGACY_CONFIG_SCHEMA_VERSION
  }
  if (typeof version !== 'number' || Number.isNaN(version)) {
    throw new ConfigMigrationError(
      `Client "${key}" has an unknown version: ${String(version)}.`,
      {code: DEGRADATION_REASON.UNKNOWN_CLIENT_VERSION, version},
    )
  }
  if (!isNonNullClient(client)) {
    throw new ConfigMigrationError(
      `Client "${key}" must be an object or function, got ${typeof client}.`,
      {code: DEGRADATION_REASON.INVALID_CLIENT, version},
    )
  }

  return {
    key,
    kind: typeof kind === 'string' ? kind : 'query-client',
    version,
    client,
    ...(id === undefined ? {} : {id}),
    supported: SUPPORTED_CONFIG_VERSIONS.includes(version),
  }
}

/**
 * Register a data/query client for the migration window. Both legacy (v1) and
 * new (v2) clients can be registered at the same time; an unknown version is
 * stored but flagged `supported: false` and triggers explicit degradation when
 * a snapshot is validated or migrated.
 *
 * Accepted shapes:
 *
 * - `registerConfigClient('query', {version: 1, client: legacyQueryClient})`
 * - `registerConfigClient('query', {version: 2, client: queryClient, id: 'q'})`
 * - `registerConfigClient('query', queryClient)` where the client carries a
 *   `version`/`clientVersion` marker.
 *
 * @param {string} key
 * @param {*} descriptorOrClient
 * @returns {ConfigClientEntry} A copy of the normalized entry.
 */
export function registerConfigClient(key, descriptorOrClient) {
  const entry = normalizeClientEntry(key, descriptorOrClient)
  clientRegistry.set(key, entry)
  return cloneClientEntry(entry)
}

/**
 * @param {string} key
 * @returns {ConfigClientEntry|undefined}
 */
export function getConfigClient(key) {
  const entry = clientRegistry.get(key)
  return entry === undefined ? undefined : cloneClientEntry(entry)
}

/**
 * @returns {ConfigClientEntry[]}
 */
export function listConfigClients() {
  return Array.from(clientRegistry.values(), cloneClientEntry)
}

/**
 * Alias for {@link listConfigClients}.
 *
 * @returns {ConfigClientEntry[]}
 */
export function getConfigClients() {
  return listConfigClients()
}

/**
 * @param {string} key
 * @returns {boolean}
 */
export function unregisterConfigClient(key) {
  return clientRegistry.delete(key)
}

/**
 * Remove every registered client. Called by `cleanup` so a query client from
 * one test cannot carry into the next.
 */
export function clearConfigClients() {
  clientRegistry.clear()
}

/**
 * Convert a client entry to another schema version. The live client is always
 * carried by reference; conversion only normalizes descriptor metadata, so it
 * is safe for every supported version.
 *
 * @param {ConfigClientEntry} entry
 * @param {number} [targetVersion=CONFIG_SCHEMA_VERSION]
 * @returns {ConfigClientEntry}
 */
export function convertConfigClient(
  entry,
  targetVersion = CONFIG_SCHEMA_VERSION,
) {
  if (!entry || typeof entry !== 'object') {
    throw new ConfigMigrationError('Cannot convert a missing client entry.', {
      code: DEGRADATION_REASON.INVALID_CLIENT,
    })
  }
  if (!SUPPORTED_CONFIG_VERSIONS.includes(entry.version)) {
    throw new ConfigMigrationError(
      `Unknown client version ${entry.version} for client "${entry.key}".`,
      {code: DEGRADATION_REASON.UNKNOWN_CLIENT_VERSION, version: entry.version},
    )
  }
  if (!isNonNullClient(entry.client)) {
    throw new ConfigMigrationError(
      `Client "${entry.key}" cannot be converted: missing client object.`,
      {code: DEGRADATION_REASON.UNSAFE_CONVERSION, version: entry.version},
    )
  }
  if (!SUPPORTED_CONFIG_VERSIONS.includes(targetVersion)) {
    throw new ConfigMigrationError(
      `Cannot convert client "${entry.key}" to unknown version ${targetVersion}.`,
      {code: DEGRADATION_REASON.UNKNOWN_CLIENT_VERSION, version: targetVersion},
    )
  }
  if (entry.version === targetVersion) {
    return cloneClientEntry(entry)
  }

  if (targetVersion === CONFIG_SCHEMA_VERSION) {
    return {
      key: entry.key,
      kind: entry.kind ?? 'query-client',
      version: CONFIG_SCHEMA_VERSION,
      client: entry.client,
      id: entry.id ?? entry.key,
      supported: true,
    }
  }

  // Downgrade to the legacy descriptor shape (v1 has no stable `id` field).
  return {
    key: entry.key,
    kind: entry.kind ?? 'query-client',
    version: LEGACY_CONFIG_SCHEMA_VERSION,
    client: entry.client,
    supported: true,
  }
}

/* -------------------------------------------------------------------------- */
/* Configuration snapshots                                                    */
/* -------------------------------------------------------------------------- */

const WRAPPER_KEYS = [
  'asyncWrapper',
  'eventWrapper',
  'unstable_advanceTimersWrapper',
]

function shallowFreeze(object) {
  return Object.freeze({...object})
}

/**
 * Create an immutable, versioned snapshot of an effective RTL/DTL config.
 *
 * The snapshot is a point-in-time binding: wrapper function references and
 * client entries captured here are not affected by later `configure` calls or
 * migration commits. New renders create new snapshots and therefore pick up
 * the switched wrappers/path ("wrapper switching only affects subsequent
 * operations").
 *
 * @param {object} [config] Effective config from `getConfig()`. Defaults to `{}`.
 * @param {object} [options]
 * @param {string} [options.source] Where the snapshot was taken (`render`, ...).
 * @param {string} [options.path] Config path label.
 * @param {number} [options.now] Clock override for deterministic tests.
 * @param {Array<ConfigClientEntry>} [options.clients] Client entries to bind.
 * @returns {Readonly<object>}
 */
export function createConfigSnapshot(config = {}, options = {}) {
  const clients = (options.clients ?? listConfigClients()).map(cloneClientEntry)
  const snapshot = {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    // `version` is a convenience alias used by tooling that speaks the
    // generic migration vocabulary.
    version: CONFIG_SCHEMA_VERSION,
    id: `rtl-config-snapshot-${++snapshotSequence}`,
    renderSequence:
      options.source === 'render' ? ++renderSnapshotSequence : undefined,
    createdAt: options.now ?? Date.now(),
    source: options.source ?? 'manual',
    path: options.path ?? CONFIG_PATH.ASYNC_WRAPPER,
    config: shallowFreeze(config),
    clients: Object.freeze(clients),
  }
  return Object.freeze(snapshot)
}

/**
 * Validate a snapshot before it is allowed to become the active default
 * path. Validation is complete (all problems are collected) so a commit never
 * switches on a partially valid configuration.
 *
 * @param {object} snapshot
 * @returns {{valid: boolean, errors: Array<{code:string,message:string,path?:string}>}}
 */
export function validateConfigSnapshot(snapshot) {
  const errors = []

  if (!snapshot || typeof snapshot !== 'object') {
    return {
      valid: false,
      errors: [
        {
          code: DEGRADATION_REASON.INVALID_SNAPSHOT,
          message: 'A configuration snapshot must be an object.',
        },
      ],
    }
  }

  const version = snapshot.schemaVersion ?? snapshot.version
  if (!SUPPORTED_CONFIG_VERSIONS.includes(version)) {
    errors.push({
      code: DEGRADATION_REASON.UNKNOWN_CONFIG_VERSION,
      path: 'schemaVersion',
      message: `Unsupported configuration schema version: ${String(
        version,
      )}. Supported: ${SUPPORTED_CONFIG_VERSIONS.join(', ')}.`,
    })
  }

  if (
    snapshot.config !== undefined &&
    (typeof snapshot.config !== 'object' || snapshot.config === null)
  ) {
    errors.push({
      code: DEGRADATION_REASON.INVALID_SNAPSHOT,
      path: 'config',
      message: 'Snapshot `config` must be an object.',
    })
  } else if (snapshot.config && typeof snapshot.config === 'object') {
    for (const key of WRAPPER_KEYS) {
      const wrapper = snapshot.config[key]
      if (wrapper !== undefined && typeof wrapper !== 'function') {
        errors.push({
          code: DEGRADATION_REASON.INVALID_SNAPSHOT,
          path: `config.${key}`,
          message: `Config wrapper "${key}" must be a function, got ${typeof wrapper}.`,
        })
      }
    }
  }

  if (snapshot.clients !== undefined) {
    if (Array.isArray(snapshot.clients)) {
      snapshot.clients.forEach((entry, index) => {
        if (!entry || typeof entry !== 'object') {
          errors.push({
            code: DEGRADATION_REASON.INVALID_CLIENT,
            path: `clients[${index}]`,
            message: `Client entry at index ${index} must be an object.`,
          })
          return
        }
        if (!SUPPORTED_CONFIG_VERSIONS.includes(entry.version)) {
          errors.push({
            code: DEGRADATION_REASON.UNKNOWN_CLIENT_VERSION,
            path: `clients[${index}].version`,
            message: `Client "${
              entry.key ?? index
            }" uses unknown version ${String(entry.version)}.`,
          })
        }
        if (!isNonNullClient(entry.client)) {
          errors.push({
            code: DEGRADATION_REASON.INVALID_CLIENT,
            path: `clients[${index}].client`,
            message: `Client "${
              entry.key ?? index
            }" is missing a usable client object.`,
          })
        }
      })
    } else {
      errors.push({
        code: DEGRADATION_REASON.INVALID_SNAPSHOT,
        path: 'clients',
        message: 'Snapshot `clients` must be an array.',
      })
    }
  }

  return {valid: errors.length === 0, errors}
}

/**
 * Convert a mixed list of client descriptors (legacy and new) to the current
 * schema. Failures are collected as validation errors rather than thrown so the
 * caller can enter explicit degradation.
 *
 * @param {Array<*>} sourceClients
 * @returns {{clients: ConfigClientEntry[], errors: Array<ConfigValidationError>}}
 */
function convertMigrationClients(sourceClients) {
  const clients = []
  const errors = []

  sourceClients.forEach((rawEntry, index) => {
    try {
      const entry = normalizeClientEntry(
        rawEntry && rawEntry.key ? rawEntry.key : `client-${index}`,
        rawEntry,
      )
      clients.push(convertConfigClient(entry, CONFIG_SCHEMA_VERSION))
    } catch (error) {
      // Conversion always raises a typed ConfigMigrationError with a code; the
      // fallback keeps the mapping safe for unexpected errors too.
      /* istanbul ignore next -- the `??` fallback is defensive for non-typed errors */
      const code = error.code ?? DEGRADATION_REASON.UNSAFE_CONVERSION
      const {version} = error
      errors.push({
        code,
        message: error.message,
        ...(version === undefined ? {} : {version}),
      })
    }
  })

  return {clients, errors}
}

/**
 * Normalize any supported input (a v1 config object, a versioned snapshot or
 * a snapshot-like migration payload) into a current v2 snapshot.
 *
 * Conversion is purely metadata normalization; live clients and wrappers are
 * carried by reference. When anything cannot be converted safely the result is
 * an explicit `degraded` outcome with a machine-readable reason instead of
 * throwing or silently switching paths.
 *
 * @param {object} input
 * @returns {{status:'ready', snapshot:object} | {status:'degraded', reason:string, errors:Array<object>}}
 */
export function migrateConfigInput(input) {
  if (!input || typeof input !== 'object') {
    return {
      status: 'degraded',
      reason: DEGRADATION_REASON.INVALID_SNAPSHOT,
      errors: [
        {
          code: DEGRADATION_REASON.INVALID_SNAPSHOT,
          message: 'Migration input must be a config object or snapshot.',
        },
      ],
    }
  }

  const looksLikeSnapshot =
    Object.prototype.hasOwnProperty.call(input, 'config') ||
    Object.prototype.hasOwnProperty.call(input, 'schemaVersion') ||
    Object.prototype.hasOwnProperty.call(input, 'version')

  const sourceVersion = looksLikeSnapshot
    ? input.schemaVersion ?? input.version ?? LEGACY_CONFIG_SCHEMA_VERSION
    : LEGACY_CONFIG_SCHEMA_VERSION
  const config = looksLikeSnapshot && input.config ? input.config : input

  if (!SUPPORTED_CONFIG_VERSIONS.includes(sourceVersion)) {
    return {
      status: 'degraded',
      reason: DEGRADATION_REASON.UNKNOWN_CONFIG_VERSION,
      errors: [
        {
          code: DEGRADATION_REASON.UNKNOWN_CONFIG_VERSION,
          path: 'schemaVersion',
          message: `Cannot migrate config version ${String(
            sourceVersion,
          )}: unknown version.`,
        },
      ],
    }
  }

  const sourceClients = Array.isArray(input.clients)
    ? input.clients
    : listConfigClients()
  const {clients: convertedClients, errors} =
    convertMigrationClients(sourceClients)

  if (errors.length > 0) {
    return {status: 'degraded', reason: firstErrorCode(errors), errors}
  }

  const snapshot = createConfigSnapshot(config, {
    source: 'migration',
    path:
      sourceVersion === LEGACY_CONFIG_SCHEMA_VERSION
        ? CONFIG_PATH.ASYNC_WRAPPER
        : input.path ?? CONFIG_PATH.ASYNC_WRAPPER,
    clients: convertedClients,
  })

  const validation = validateConfigSnapshot(snapshot)
  if (!validation.valid) {
    return {
      status: 'degraded',
      reason: firstErrorCode(validation.errors),
      errors: validation.errors,
    }
  }

  return {status: 'ready', snapshot}
}

/* -------------------------------------------------------------------------- */
/* Render snapshot registry (observable per-render snapshots)                 */
/* -------------------------------------------------------------------------- */

const renderSnapshots = []

/**
 * Record the snapshot created for a `render` call.
 *
 * @param {object} snapshot
 * @returns {object} the same snapshot
 */
export function recordRenderSnapshot(snapshot) {
  renderSnapshots.push(snapshot)
  return snapshot
}

/**
 * All snapshots created by `render` since the last cleanup, oldest first.
 *
 * @returns {object[]}
 */
export function getRenderSnapshots() {
  return renderSnapshots.map(snapshot => snapshot)
}

/**
 * Latest render snapshot, or `undefined` when no render has happened.
 *
 * @returns {object|undefined}
 */
export function getLatestRenderSnapshot() {
  return renderSnapshots[renderSnapshots.length - 1]
}

/**
 * Clear recorded render snapshots. Called by `cleanup`.
 */
export function clearRenderSnapshots() {
  renderSnapshots.length = 0
}

/* -------------------------------------------------------------------------- */
/* Migration manager: validate -> commit gate, rollback, degradation         */
/* -------------------------------------------------------------------------- */

/**
 * Stateful migration coordinator. The default singleton {@link configMigration}
 * is wired to the live RTL config by `config.js`/`pure.js`; tests can create
 * isolated instances with {@link createConfigMigrationManager}.
 */
export class ConfigMigrationManager {
  /**
   * @param {object} [options]
   * @param {object} [options.fallbackSnapshot] Known-good snapshot used when a
   * candidate cannot be validated/converted (explicit degradation target).
   * @param {(snapshot: object) => void} [options.publisher] Publishes a
   * committed snapshot to the live global configuration.
   * @param {() => object} [options.getConfig] Returns the current effective
   * config, used by `switchPath`.
   */
  constructor({
    fallbackSnapshot = null,
    publisher = null,
    getConfig = null,
  } = {}) {
    this._fallbackSnapshot = fallbackSnapshot
    this._publisher = publisher
    this._getConfig = getConfig
    this._activeSnapshot = null
    this._history = []
    this._degradation = null
    this._listeners = new Set()
  }

  setFallbackSnapshot(snapshot) {
    this._fallbackSnapshot = snapshot
    return this
  }

  setPublisher(publisher) {
    this._publisher = publisher
    return this
  }

  setConfigGetter(getConfig) {
    this._getConfig = getConfig
    return this
  }

  /**
   * Subscribe to commit/rollback/degradation events.
   *
   * @param {(event: {type:string, snapshot?:object, reason?:string}) => void} listener
   * @returns {() => void} Unsubscribe function.
   */
  subscribe(listener) {
    this._listeners.add(listener)
    return () => this._listeners.delete(listener)
  }

  _emit(type, payload = {}) {
    for (const listener of this._listeners) {
      try {
        listener({type, ...payload})
      } catch {
        // A broken listener must not block a config commit.
      }
    }
  }

  getActiveSnapshot() {
    return this._activeSnapshot
  }

  /**
   * @returns {{mode:string, defaultPath:string|null, schemaVersion:number|null, degradation:object|null, canRollback:boolean, historySize:number, clients:ConfigClientEntry[]}}
   */
  getState() {
    return {
      mode: this._degradation
        ? 'degraded'
        : this._activeSnapshot
        ? 'committed'
        : 'idle',
      defaultPath: this._activeSnapshot?.path ?? null,
      schemaVersion: this._activeSnapshot?.schemaVersion ?? null,
      degradation: this._degradation
        ? {...this._degradation, errors: [...this._degradation.errors]}
        : null,
      canRollback: this._history.length > 0,
      historySize: this._history.length,
      clients: listConfigClients(),
    }
  }

  validate(snapshot) {
    return validateConfigSnapshot(snapshot)
  }

  /**
   * Pure migration/normalization pass. Never switches the active path.
   *
   * @param {object} input
   */
  migrate(input) {
    return migrateConfigInput(input)
  }

  _activate(snapshot, {degraded = false, reason = undefined} = {}) {
    if (this._activeSnapshot !== null) {
      this._history.push(this._activeSnapshot)
    }
    this._activeSnapshot = snapshot
    this._degradation = degraded ? {reason, at: Date.now(), errors: []} : null
    if (typeof this._publisher === 'function') {
      this._publisher(snapshot)
    }
    this._emit(degraded ? 'degrade' : 'commit', {
      snapshot,
      ...(reason === undefined ? {} : {reason}),
    })
  }

  /**
   * Validate a candidate snapshot completely and only then atomically switch
   * the default path. Invalid candidates never become active; when a fallback
   * snapshot is configured the manager explicitly degrades to it (and that
   * fallback is itself validated before activation).
   *
   * @param {object} snapshot
   * @returns {{status:'committed', snapshot:object} | {status:'degraded', reason:string, errors:Array<object>, snapshot:object|null}}
   */
  commit(snapshot) {
    const validation = validateConfigSnapshot(snapshot)
    if (validation.valid) {
      this._activate(snapshot)
      return {status: 'committed', snapshot}
    }

    const reason = firstErrorCode(validation.errors)
    this._degradation = {reason, at: Date.now(), errors: validation.errors}
    this._emit('degrade', {reason, errors: validation.errors, snapshot: null})

    if (this._fallbackSnapshot) {
      const fallbackValidation = validateConfigSnapshot(this._fallbackSnapshot)
      if (fallbackValidation.valid) {
        this._activate(this._fallbackSnapshot, {degraded: true, reason})
        return {
          status: 'degraded',
          reason,
          errors: validation.errors,
          snapshot: this._fallbackSnapshot,
        }
      }
    }

    return {
      status: 'degraded',
      reason,
      errors: validation.errors,
      snapshot: null,
    }
  }

  /**
   * Migrate an input and, if conversion succeeds, commit the resulting
   * snapshot. If conversion is unsafe this commits the known-good fallback so
   * the old behavior keeps working (explicit degradation).
   *
   * @param {object} input
   */
  migrateAndCommit(input) {
    const migrated = migrateConfigInput(input)
    if (migrated.status === 'ready') {
      return this.commit(migrated.snapshot)
    }

    if (this._fallbackSnapshot) {
      // Explicit degradation: validate the known-good fallback and activate it
      // with the degradation marker retained so callers can observe the mode.
      const fallbackValidation = validateConfigSnapshot(this._fallbackSnapshot)
      if (fallbackValidation.valid) {
        this._activate(this._fallbackSnapshot, {
          degraded: true,
          reason: migrated.reason,
        })
        return {
          status: 'degraded',
          reason: migrated.reason,
          errors: migrated.errors,
          snapshot: this._fallbackSnapshot,
        }
      }
    }

    this._degradation = {
      reason: migrated.reason,
      at: Date.now(),
      errors: migrated.errors,
    }
    this._emit('degrade', {
      reason: migrated.reason,
      errors: migrated.errors,
      snapshot: null,
    })
    return migrated
  }

  /**
   * Restore the previously committed snapshot at runtime. No restart is
   * required and the legacy path remains fully usable after rollback.
   *
   * @returns {{status:'rolled-back', snapshot:object} | {status:'no-rollback'}}
   */
  rollback() {
    const previous = this._history.pop()
    if (previous === undefined) {
      return {status: 'no-rollback'}
    }

    const validation = validateConfigSnapshot(previous)
    if (!validation.valid) {
      // The history entry was valid when committed; if it is not now, degrade
      // to the fallback rather than activating an unknown configuration.
      if (this._fallbackSnapshot) {
        this._activate(this._fallbackSnapshot, {
          degraded: true,
          reason: DEGRADATION_REASON.INVALID_SNAPSHOT,
        })
        return {
          status: 'degraded',
          reason: DEGRADATION_REASON.INVALID_SNAPSHOT,
          snapshot: this._fallbackSnapshot,
        }
      }
      return {
        status: 'degraded',
        reason: DEGRADATION_REASON.INVALID_SNAPSHOT,
        errors: validation.errors,
        snapshot: null,
      }
    }

    this._activeSnapshot = previous
    this._degradation = null
    if (typeof this._publisher === 'function') {
      this._publisher(previous)
    }
    this._emit('rollback', {snapshot: previous})
    return {status: 'rolled-back', snapshot: previous}
  }

  /**
   * Switch the default path label for the current effective config and commit
   * a fresh snapshot.
   *
   * @param {string} path One of {@link CONFIG_PATH}.
   * @param {object} [config] Config to snapshot; defaults to the bound getter.
   */
  switchPath(path, config) {
    const effectiveConfig = config ?? (this._getConfig ? this._getConfig() : {})
    const snapshot = createConfigSnapshot(effectiveConfig, {
      source: 'switch-path',
      path,
    })
    return this.commit(snapshot)
  }

  /**
   * Clear coordinator state (active snapshot and rollback history). Bindings
   * and the fallback snapshot are retained so the manager stays usable.
   */
  reset() {
    this._activeSnapshot = null
    this._history.length = 0
    this._degradation = null
  }
}

/**
 * Isolated factory for tests and embedders that need their own coordinator.
 *
 * @param {object} [options]
 * @returns {ConfigMigrationManager}
 */
export function createConfigMigrationManager(options) {
  return new ConfigMigrationManager(options)
}

/**
 * Process-wide singleton wired to RTL's global config.
 */
export const configMigration = new ConfigMigrationManager()

/* -------------------------------------------------------------------------- */
/* Singleton convenience functions                                            */
/* -------------------------------------------------------------------------- */

/**
 * @param {object} input
 */
export function migrateConfig(input) {
  return configMigration.migrate(input)
}

/**
 * @param {object} snapshot
 */
export function commitConfigSnapshot(snapshot) {
  return configMigration.commit(snapshot)
}

/**
 * @param {object} input
 */
export function migrateAndCommitConfig(input) {
  return configMigration.migrateAndCommit(input)
}

export function rollbackConfig() {
  return configMigration.rollback()
}

/**
 * @param {string} path
 * @param {object} [config]
 */
export function switchConfigPath(path, config) {
  return configMigration.switchPath(path, config)
}

export function getConfigMigrationState() {
  return configMigration.getState()
}
