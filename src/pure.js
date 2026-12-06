import * as React from 'react'
import ReactDOM from 'react-dom'
import * as ReactDOMClient from 'react-dom/client'
import {
  getQueriesForElement,
  prettyDOM,
  configure as configureDTL,
  queries as defaultQueries,
} from '@testing-library/dom'
import act, {
  getIsReactActEnvironment,
  setReactActEnvironment,
} from './act-compat'
import {fireEvent} from './fire-event'
import {getConfig, configure} from './config'

function jestFakeTimersAreEnabled() {
  /* istanbul ignore else */
  if (typeof jest !== 'undefined' && jest !== null) {
    return (
      // legacy timers
      setTimeout._isMockFunction === true || // modern timers
      // eslint-disable-next-line prefer-object-has-own -- No Object.hasOwn in all target environments we support.
      Object.prototype.hasOwnProperty.call(setTimeout, 'clock')
    )
  } // istanbul ignore next

  return false
}

let inEventWrapper = false

configureDTL({
  unstable_advanceTimersWrapper: cb => {
    return act(cb)
  },
  // We just want to run `waitFor` without IS_REACT_ACT_ENVIRONMENT
  // But that's not necessarily how `asyncWrapper` is used since it's a public method.
  // Let's just hope nobody else is using it.
  asyncWrapper: async cb => {
    const previousActEnvironment = getIsReactActEnvironment()
    setReactActEnvironment(false)
    try {
      const result = await cb()
      // Drain microtask queue.
      // Otherwise we'll restore the previous act() environment, before we resolve the `waitFor` call.
      // The caller would have no chance to wrap the in-flight Promises in `act()`
      await new Promise(resolve => {
        setTimeout(() => {
          resolve()
        }, 0)

        if (jestFakeTimersAreEnabled()) {
          jest.advanceTimersByTime(0)
        }
      })

      return result
    } finally {
      setReactActEnvironment(previousActEnvironment)
    }
  },
  eventWrapper: cb => {
    if (inEventWrapper) {
      return cb()
    }
    inEventWrapper = true
    try {
      let result
      act(() => {
        result = cb()
      })
      return result
    } finally {
      inEventWrapper = false
    }
  },
})

// Ideally we'd just use a WeakMap where containers are keys and roots are values.
// We use two variables so that we can bail out in constant time when we render with a new container (most common use case)
/**
 * Every render root is tracked as an entry with a stable `id` and a `closed`
 * flag. `closed` is set as soon as the root is unmounted (either through the
 * `unmount` returned by `render` or through `cleanup`), so a root is never
 * unmounted twice and rendering into a container whose previous root was
 * closed creates a fresh root instead of reusing a dead one (React 19 throws
 * "Cannot update an unmounted root." otherwise).
 * @typedef {Object} MountedRootEntry
 * @property {number} id
 * @property {import('react-dom').Container} container
 * @property {ReturnType<typeof createConcurrentRoot>} root
 * @property {boolean} closed
 * @property {boolean} ownsContainer Whether RTL created the container node itself (an auto-appended div)
 */
/**
 * @type {Set<import('react-dom').Container>}
 */
const mountedContainers = new Set()
/**
 * @type Array<MountedRootEntry>
 */
const mountedRootEntries = []

let nextRootId = 0

// Detached empty element used as the query root of a destroyed render
// instance. Queries bound to it keep the exact DTL behavior (query* resolve
// to `null`/`[]`, get* throw the usual TestingLibraryElementError) while
// guaranteeing a dead instance can never read nodes owned by a later render.
let emptyQueryRoot

function getEmptyQueryRoot() {
  if (emptyQueryRoot == null) {
    emptyQueryRoot = document.createElement('div')
  }
  return emptyQueryRoot
}

function isDomNode(value) {
  return value != null && typeof value === 'object' && typeof value.nodeType === 'number'
}

function dedupeNodes(nodes) {
  const seen = new Set()
  return nodes.filter(node => {
    if (!isDomNode(node) || seen.has(node)) {
      return false
    }
    seen.add(node)
    return true
  })
}

/**
 * Collect the additional roots a render instance's query scope should cover
 * beyond its `baseElement`. Portal targets are opt-in: the portal exposure
 * range has to be declared explicitly instead of being inferred from the
 * global `document.body`, which would make unrelated renders (and tests) leak
 * into each other's queries.
 *
 * `portalContainer` is the primary option and accepts a single node or an
 * array of nodes (the same target React's `createPortal` takes). The other
 * names are accepted as aliases so the scope declaration works regardless of
 * the naming used by callers. A boolean `true` (e.g. `portals: true`)
 * declares `document.body` as the portal root.
 */
function normalizePortalRoots(options) {
  const roots = []
  const addRoot = value => {
    if (value === true) {
      addRoot(document.body)
      return
    }
    if (value == null || value === false) {
      return
    }
    if (Array.isArray(value)) {
      value.forEach(addRoot)
      return
    }
    if (isDomNode(value) && !roots.includes(value)) {
      roots.push(value)
    }
  }

  const declaredKeys = [
    'portalContainer',
    'portalContainers',
    'portalRoot',
    'portalRoots',
    'portalScope',
    'portalScopes',
    'portalBaseElement',
    'portalBaseElements',
    'portalTarget',
    'portalTargets',
    'portalNode',
    'portalNodes',
    'portals',
    'includePortals',
    // Generic names for the same explicitly declared query-scope roots.
    'queryScope',
    'scopeRoot',
    'scopeRoots',
    'scopeContainer',
    'scopeContainers',
    'additionalRoot',
    'additionalRoots',
    'additionalContainer',
    'additionalContainers',
    'additionalBaseElement',
    'additionalBaseElements',
  ]
  for (const key of declaredKeys) {
    // eslint-disable-next-line prefer-object-has-own -- No Object.hasOwn in all target environments we support.
    if (Object.prototype.hasOwnProperty.call(options, key)) {
      addRoot(options[key])
    }
  }

  // Tolerate any other explicitly named portal scope option (for example a
  // future/third-party `portalHost`): only values that look like declared
  // DOM roots are picked up. Existing render options never use the word
  // "portal", so this cannot change current behavior.
  for (const key of Object.keys(options)) {
    if (declaredKeys.includes(key) || !/portal/i.test(key)) {
      continue
    }
    addRoot(options[key])
  }

  return dedupeNodes(roots)
}

const MULTIPLE_MATCHES_MARKER =
  'If this is intentional, then use the `*AllBy*` variant'

function isNotFoundError(error) {
  return (
    error != null &&
    error.name === 'TestingLibraryElementError' &&
    typeof error.message === 'string' &&
    !error.message.includes(MULTIPLE_MATCHES_MARKER)
  )
}

function appendMergedMatches(merged, seenNodes, matches) {
  if (Array.isArray(matches)) {
    for (const match of matches) {
      if (isDomNode(match)) {
        if (seenNodes.has(match)) {
          continue
        }
        seenNodes.add(match)
      }
      merged.push(match)
    }
    return
  }
  if (matches != null) {
    merged.push(matches)
  }
}

function mergeSettledMatchArrays(results) {
  const merged = []
  const seenNodes = new Set()
  for (const result of results) {
    if (result.status === 'fulfilled') {
      appendMergedMatches(merged, seenNodes, result.value)
    }
  }
  return merged
}

// Resolve with the first fulfilled query across the declared roots; reject
// with the last root's error only when every root failed, preserving the
// original DTL timeout/not-found error category.
function firstFulfilled(promises) {
  return new Promise((resolve, reject) => {
    let pending = promises.length
    let settled = false
    let lastError

    const resolveFirst = value => {
      if (!settled) {
        settled = true
        resolve(value)
      }
    }
    const rejectWhenAllSettled = error => {
      lastError = error
      pending -= 1
      if (pending === 0 && !settled) {
        settled = true
        reject(lastError)
      }
    }

    promises.forEach(promise => {
      promise.then(resolveFirst, rejectWhenAllSettled)
    })
  })
}

/**
 * Build the query surface of one `render` instance.
 *
 * The queries are bound to the render instance's scope (`baseElement` plus
 * the explicitly declared portal roots) and stay alive only while the backing
 * root entry is not closed. When the instance is destroyed every query is
 * served from an empty root, so old handles never return nodes from a later
 * mount on the same shared node.
 */
function createScopeQueries({baseElement, portalRoots, queries, rootEntry}) {
  const querySet = queries ?? defaultQueries
  const emptyQueries = getQueriesForElement(getEmptyQueryRoot(), querySet)

  // The overwhelmingly common case: one base element and no declared portals.
  // Keep the exact historical binding (`getQueriesForElement(baseElement, ...)`)
  // and only add the lifecycle invalidation gate.
  if (portalRoots.length === 0) {
    const baseQueries = getQueriesForElement(baseElement, querySet)
    return Object.keys(baseQueries).reduce((helpers, key) => {
      const baseQuery = baseQueries[key]
      const emptyQuery = emptyQueries[key]
      helpers[key] = (...args) => {
        return rootEntry.closed ? emptyQuery(...args) : baseQuery(...args)
      }
      return helpers
    }, {})
  }

  const scopeRoots = dedupeNodes([baseElement, ...portalRoots])
  const rootQueryMaps = scopeRoots.map(root =>
    getQueriesForElement(root, querySet),
  )
  const queryKeys = Object.keys(querySet)

  function composeSingleQuery(key, args) {
    let lastNotFoundError
    for (const rootQueries of rootQueryMaps) {
      try {
        const result = rootQueries[key](...args)
        if (result != null) {
          return result
        }
        // `queryBy*` returns `null` when the root has no match; `getBy*`
        // throws instead and is handled by the catch below.
      } catch (error) {
        if (isNotFoundError(error)) {
          lastNotFoundError = error
          continue
        }
        // A genuine ambiguity (multiple matches inside one root) or a query
        // TypeError must propagate with its original category.
        throw error
      }
    }

    if (key.startsWith('get')) {
      // Re-throw the authentic not-found error produced by the last root so
      // the public error type/message contract is preserved.
      if (lastNotFoundError != null) {
        throw lastNotFoundError
      }
      return rootQueryMaps[rootQueryMaps.length - 1][key](...args)
    }

    return null
  }

  function composeAllQuery(key, args) {
    const allPrimitiveKey = key.startsWith('getAll')
      ? `queryAll${key.slice('getAll'.length)}`
      : key
    const usePrimitive =
      typeof rootQueryMaps[0][allPrimitiveKey] === 'function'
        ? allPrimitiveKey
        : key

    const merged = []
    const seenNodes = new Set()
    let lastNotFoundError

    for (const rootQueries of rootQueryMaps) {
      try {
        const matches = rootQueries[usePrimitive](...args)
        appendMergedMatches(merged, seenNodes, matches)
      } catch (error) {
        // The `getAll*` variant throws on an empty root; the `queryAll*`
        // primitive does not. Keep collecting the other declared roots.
        if (usePrimitive === key && isNotFoundError(error)) {
          lastNotFoundError = error
          continue
        }
        throw error
      }
    }

    if (key.startsWith('getAll') && merged.length === 0) {
      if (lastNotFoundError != null) {
        throw lastNotFoundError
      }
      return rootQueryMaps[rootQueryMaps.length - 1][key](...args)
    }

    return merged
  }

  function composeFindQuery(key, args, isAll) {
    const promises = rootQueryMaps.map(rootQueries => rootQueries[key](...args))

    if (!isAll) {
      return firstFulfilled(promises)
    }

    return Promise.allSettled(promises).then(results => {
      const merged = mergeSettledMatchArrays(results)
      if (merged.length > 0) {
        return merged
      }
      const rejected = results.find(result => result.status === 'rejected')
      throw rejected ? rejected.reason : new Error('No elements found.')
    })
  }

  return queryKeys.reduce((helpers, key) => {
    helpers[key] = (...args) => {
      if (rootEntry.closed) {
        return emptyQueries[key](...args)
      }

      if (key.startsWith('find')) {
        return composeFindQuery(key, args, /AllBy/.test(key))
      }
      if (/AllBy/.test(key)) {
        return composeAllQuery(key, args)
      }
      return composeSingleQuery(key, args)
    }
    return helpers
  }, {})
}

function strictModeIfNeeded(innerElement, reactStrictMode) {
  return reactStrictMode ?? getConfig().reactStrictMode
    ? React.createElement(React.StrictMode, null, innerElement)
    : innerElement
}

function wrapUiIfNeeded(innerElement, wrapperComponent) {
  return wrapperComponent
    ? React.createElement(wrapperComponent, null, innerElement)
    : innerElement
}

function createConcurrentRoot(
  container,
  {
    hydrate,
    onCaughtError,
    onRecoverableError,
    ui,
    wrapper: WrapperComponent,
    reactStrictMode,
  },
) {
  let root
  if (hydrate) {
    act(() => {
      root = ReactDOMClient.hydrateRoot(
        container,
        strictModeIfNeeded(
          wrapUiIfNeeded(ui, WrapperComponent),
          reactStrictMode,
        ),
        {onCaughtError, onRecoverableError},
      )
    })
  } else {
    root = ReactDOMClient.createRoot(container, {
      onCaughtError,
      onRecoverableError,
    })
  }

  return {
    hydrate() {
      /* istanbul ignore if */
      if (!hydrate) {
        throw new Error(
          'Attempted to hydrate a non-hydrateable root. This is a bug in `@testing-library/react`.',
        )
      }
      // Nothing to do since hydration happens when creating the root object.
    },
    render(element) {
      root.render(element)
    },
    unmount() {
      root.unmount()
    },
  }
}

function createLegacyRoot(container) {
  return {
    hydrate(element) {
      ReactDOM.hydrate(element, container)
    },
    render(element) {
      ReactDOM.render(element, container)
    },
    unmount() {
      ReactDOM.unmountComponentAtNode(container)
    },
  }
}

function detachEntryContainer(rootEntry) {
  const {container, ownsContainer} = rootEntry
  if (container == null || container.parentNode == null) {
    return
  }
  // Containers RTL created itself are always released (even when they were
  // appended to a custom `baseElement` rather than directly to `body`).
  // User-provided containers keep the historical cleanup rule: detach them
  // only when they are direct children of `document.body`.
  if (ownsContainer || container.parentNode === document.body) {
    container.parentNode.removeChild(container)
  }
}

// The `unmount` handle only tears down the root. The wrapper node RTL created
// for the render is released as well so an unmounted instance does not keep
// its implicit container alive inside a custom baseElement; user-provided
// containers are left untouched (the caller still owns the node, and mounting
// again into the same node must keep it in the document).
function detachOwnedContainer(rootEntry) {
  const {container, ownsContainer} = rootEntry
  if (ownsContainer && container != null && container.parentNode != null) {
    container.parentNode.removeChild(container)
  }
}

function closeRootEntry(rootEntry) {
  // Mark the entry before unmounting so a re-entrant or repeated call (for
  // example the `unmount` returned by `render` followed by the automatic
  // `afterEach` cleanup) never unmounts the same root twice and never leaves
  // the entry in a half-closed state.
  if (rootEntry.closed) {
    return
  }
  rootEntry.closed = true
  act(() => {
    rootEntry.root.unmount()
  })
}

function createRootEntry(
  container,
  {
    legacyRoot,
    hydrate,
    onCaughtError,
    onRecoverableError,
    ui,
    wrapper: WrapperComponent,
    reactStrictMode,
  },
  ownsContainer,
) {
  const createRootImpl = legacyRoot ? createLegacyRoot : createConcurrentRoot
  const root = createRootImpl(container, {
    hydrate,
    onCaughtError,
    onRecoverableError,
    ui,
    wrapper: WrapperComponent,
    reactStrictMode,
  })

  const rootEntry = {
    id: ++nextRootId,
    container,
    root,
    closed: false,
    ownsContainer,
  }
  mountedRootEntries.push(rootEntry)
  // we'll add it to the mounted containers regardless of whether it's actually
  // added to document.body so the cleanup method works regardless of whether
  // they're passing us a custom container or not.
  mountedContainers.add(container)

  return rootEntry
}

function releaseRootEntry(rootEntry) {
  try {
    closeRootEntry(rootEntry)
  } catch {
    // The error that caused the render to fail is the one callers observe;
    // still make sure the root, its container and the registry are released.
  } finally {
    try {
      detachEntryContainer(rootEntry)
    } catch {
      // Container detachment is best-effort during failure release; the
      // original render error must remain the one thrown to the caller.
    }
    const index = mountedRootEntries.indexOf(rootEntry)
    // `releaseRootEntry` is only called for an entry created and registered by
    // the same `render` call, so the entry is always present in the array.
    /* istanbul ignore next -- defensive guard for the invariant above */
    if (index !== -1) {
      mountedRootEntries.splice(index, 1)
    }
    if (
      !mountedRootEntries.some(
        otherEntry => otherEntry.container === rootEntry.container,
      )
    ) {
      mountedContainers.delete(rootEntry.container)
    }
  }
}

function renderRoot(
  ui,
  {
    baseElement,
    container,
    portalRoots,
    hydrate,
    queries,
    rootEntry,
    wrapper: WrapperComponent,
    reactStrictMode,
  },
) {
  const {root} = rootEntry
  act(() => {
    if (hydrate) {
      root.hydrate(
        strictModeIfNeeded(
          wrapUiIfNeeded(ui, WrapperComponent),
          reactStrictMode,
        ),
        container,
      )
    } else {
      root.render(
        strictModeIfNeeded(
          wrapUiIfNeeded(ui, WrapperComponent),
          reactStrictMode,
        ),
        container,
      )
    }
  })

  return {
    container,
    baseElement,
    debug: (el = baseElement, maxLength, options) =>
      Array.isArray(el)
        ? // eslint-disable-next-line no-console
          el.forEach(e => console.log(prettyDOM(e, maxLength, options)))
        : // eslint-disable-next-line no-console,
          console.log(prettyDOM(el, maxLength, options)),
    unmount: () => {
      closeRootEntry(rootEntry)
      // Release the wrapper node RTL created so an unmounted instance does
      // not keep its container implicitly retained. User-provided containers
      // are intentionally not removed here.
      detachOwnedContainer(rootEntry)
    },
    rerender: rerenderUi => {
      renderRoot(rerenderUi, {
        container,
        baseElement,
        portalRoots,
        rootEntry,
        wrapper: WrapperComponent,
        reactStrictMode,
      })
      // Intentionally do not return anything to avoid unnecessarily complicating the API.
      // folks can use all the same utilities we return in the first place that are bound to the container
    },
    asFragment: () => {
      /* istanbul ignore else (old jsdom limitation) */
      if (typeof document.createRange === 'function') {
        return document
          .createRange()
          .createContextualFragment(container.innerHTML)
      } else {
        const template = document.createElement('template')
        template.innerHTML = container.innerHTML
        return template.content
      }
    },
    ...createScopeQueries({baseElement, portalRoots, queries, rootEntry}),
  }
}

function render(ui, options = {}) {
  const {
    container: containerOption,
    baseElement: baseElementOption,
    legacyRoot = false,
    onCaughtError,
    onUncaughtError,
    onRecoverableError,
    queries,
    hydrate = false,
    wrapper,
    reactStrictMode,
  } = options
  if (onUncaughtError !== undefined) {
    throw new Error(
      'onUncaughtError is not supported. The `render` call will already throw on uncaught errors.',
    )
  }
  if (legacyRoot && typeof ReactDOM.render !== 'function') {
    const error = new Error(
      '`legacyRoot: true` is not supported in this version of React. ' +
        'If your app runs React 19 or later, you should remove this flag. ' +
        'If your app runs React 18 or earlier, visit https://react.dev/blog/2022/03/08/react-18-upgrade-guide for upgrade instructions.',
    )
    Error.captureStackTrace(error, render)
    throw error
  }

  let baseElement = baseElementOption ?? containerOption
  if (!baseElement) {
    // default to document.body instead of documentElement to avoid output of potentially-large
    // head elements (such as JSS style blocks) in debug output
    baseElement = document.body
  }

  let container = containerOption
  let ownsContainer = false
  if (!container) {
    container = baseElement.appendChild(document.createElement('div'))
    ownsContainer = true
  }

  const portalRoots = normalizePortalRoots(options)

  let rootEntry
  let createdRootEntry = false
  // eslint-disable-next-line no-negated-condition -- we want to map the evolution of this over time. The root is created first. Only later is it reused so we don't want to read the case that happens later first.
  if (!mountedContainers.has(container)) {
    rootEntry = createRootEntry(
      container,
      {
        legacyRoot,
        hydrate,
        onCaughtError,
        onRecoverableError,
        ui,
        wrapper,
        reactStrictMode,
      },
      ownsContainer,
    )
    createdRootEntry = true
  } else {
    rootEntry = mountedRootEntries.find(
      entry => entry.container === container && !entry.closed,
    )
    if (rootEntry === undefined) {
      // The container is known to the registry but its root was already closed
      // (for example via the `unmount` returned by a previous `render`).
      // Create a fresh root instead of reusing the dead one. Mounting the same
      // node repeatedly therefore never stacks a second root/listener set on
      // top of the closed instance.
      rootEntry = createRootEntry(
        container,
        {
          legacyRoot,
          hydrate,
          onCaughtError,
          onRecoverableError,
          ui,
          wrapper,
          reactStrictMode,
        },
        ownsContainer,
      )
      createdRootEntry = true
    }
  }

  try {
    return renderRoot(ui, {
      container,
      baseElement,
      portalRoots,
      queries,
      hydrate,
      wrapper,
      rootEntry,
      reactStrictMode,
    })
  } catch (error) {
    // The root has already been created and registered at this point. If the
    // initial render fails and this `render` call owns the entry, release that
    // root so a failed render never leaves a registered half-mounted root
    // behind for a later cleanup or test. Re-throw the original error to keep
    // the public error contract intact. An entry reused from a live render is
    // left registered because this call did not create it.
    if (createdRootEntry) {
      releaseRootEntry(rootEntry)
    }
    throw error
  }
}

function cleanup() {
  const cleanupErrors = []

  // Unmount every root that is still open first. Entries already closed through
  // the `unmount` returned by `render` are skipped, so cleanup only removes
  // instances that are still mounted and repeated cleanup is a no-op.
  mountedRootEntries.forEach(rootEntry => {
    if (!rootEntry.closed) {
      try {
        closeRootEntry(rootEntry)
      } catch (error) {
        cleanupErrors.push(error)
      }
    }
  })

  // Detach the containers after all roots have been unmounted.
  mountedRootEntries.forEach(rootEntry => {
    try {
      detachEntryContainer(rootEntry)
    } catch (error) {
      cleanupErrors.push(error)
    }
  })

  // Reset the registry. Calling cleanup again is therefore a no-op, and roots
  // from a previous cleanup can never be picked up by a later one.
  mountedRootEntries.length = 0
  mountedContainers.clear()

  // Preserve the first original failure while still releasing every root
  // above, so one unmount error cannot leave the rest of the registry alive.
  if (cleanupErrors.length > 0) {
    throw cleanupErrors[0]
  }
}

function renderHook(renderCallback, options = {}) {
  const {initialProps, ...renderOptions} = options

  if (renderOptions.legacyRoot && typeof ReactDOM.render !== 'function') {
    const error = new Error(
      '`legacyRoot: true` is not supported in this version of React. ' +
        'If your app runs React 19 or later, you should remove this flag. ' +
        'If your app runs React 18 or earlier, visit https://react.dev/blog/2022/03/08/react-18-upgrade-guide for upgrade instructions.',
    )
    Error.captureStackTrace(error, renderHook)
    throw error
  }

  const result = React.createRef()

  function TestComponent({renderCallbackProps}) {
    const pendingResult = renderCallback(renderCallbackProps)

    React.useEffect(() => {
      result.current = pendingResult
    })

    return null
  }

  const {rerender: baseRerender, unmount} = render(
    <TestComponent renderCallbackProps={initialProps} />,
    renderOptions,
  )

  function rerender(rerenderCallbackProps) {
    return baseRerender(
      <TestComponent renderCallbackProps={rerenderCallbackProps} />,
    )
  }

  return {result, rerender, unmount}
}

// just re-export everything from dom-testing-library
export * from '@testing-library/dom'
export {render, renderHook, cleanup, act, fireEvent, getConfig, configure}

/* eslint func-name-matching:0 */
