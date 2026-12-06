import * as React from 'react'
import ReactDOM from 'react-dom'
import * as ReactDOMClient from 'react-dom/client'
import {
  getQueriesForElement,
  prettyDOM,
  configure as configureDTL,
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
 * Every root is tracked as an entry with a stable `id` and a `closed` flag.
 * `closed` is set as soon as the root is unmounted (either through the
 * `unmount` returned by `render` or through `cleanup`), so cleanup only
 * unmounts roots that are still mounted and repeated cleanup is idempotent.
 * The `id` keeps roots distinguishable when a container is rendered into
 * again after its previous root was closed.
 * @typedef {Object} MountedRootEntry
 * @property {number} id
 * @property {import('react-dom').Container} container
 * @property {ReturnType<typeof createConcurrentRoot>} root
 * @property {boolean} closed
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

function removeContainerFromDocument(container) {
  // `document.body` can be `null` when rendering into `document` on React 18,
  // since unmounting that root removes the `<html>` element.
  if (document.body != null && container.parentNode === document.body) {
    document.body.removeChild(container)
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
    removeContainerFromDocument(rootEntry.container)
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

function renderRoot(
  ui,
  {
    baseElement,
    container,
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
    },
    rerender: rerenderUi => {
      renderRoot(rerenderUi, {
        container,
        baseElement,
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
    ...getQueriesForElement(baseElement, queries),
  }
}

function render(
  ui,
  {
    container,
    baseElement = container,
    legacyRoot = false,
    onCaughtError,
    onUncaughtError,
    onRecoverableError,
    queries,
    hydrate = false,
    wrapper,
    reactStrictMode,
  } = {},
) {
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

  if (!baseElement) {
    // default to document.body instead of documentElement to avoid output of potentially-large
    // head elements (such as JSS style blocks) in debug output
    baseElement = document.body
  }
  if (!container) {
    container = baseElement.appendChild(document.createElement('div'))
  }

  let rootEntry
  let createdRootEntry = false
  // eslint-disable-next-line no-negated-condition -- we want to map the evolution of this over time. The root is created first. Only later is it reused so we don't want to read the case that happens later first.
  if (!mountedContainers.has(container)) {
    rootEntry = createRootEntry(container, {
      legacyRoot,
      hydrate,
      onCaughtError,
      onRecoverableError,
      ui,
      wrapper,
      reactStrictMode,
    })
    createdRootEntry = true
  } else {
    rootEntry = mountedRootEntries.find(
      entry => entry.container === container && !entry.closed,
    )
    if (rootEntry === undefined) {
      // The container is known to the registry but its root was already closed
      // (for example via the `unmount` returned by a previous `render`).
      // Create a fresh root for it instead of reusing the closed one.
      rootEntry = createRootEntry(container, {
        legacyRoot,
        hydrate,
        onCaughtError,
        onRecoverableError,
        ui,
        wrapper,
        reactStrictMode,
      })
      createdRootEntry = true
    }
  }

  try {
    return renderRoot(ui, {
      container,
      baseElement,
      queries,
      hydrate,
      wrapper,
      rootEntry,
      reactStrictMode,
    })
  } catch (error) {
    // The root has already been created and registered at this point. If the
    // initial render fails, release that root so a failed render never leaves a
    // registered, half-mounted root that later cleanup or the next test would
    // touch. Re-throw the original error to keep the public error contract.
    if (createdRootEntry) {
      releaseRootEntry(rootEntry)
    }
    throw error
  }
}

function cleanup() {
  // Unmount every root that is still open first. Entries already closed through
  // the `unmount` returned by `render` are skipped, so cleanup only removes
  // instances that are still mounted.
  mountedRootEntries.forEach(rootEntry => {
    if (!rootEntry.closed) {
      closeRootEntry(rootEntry)
    }
  })

  // Detach the containers after all roots have been unmounted.
  mountedRootEntries.forEach(rootEntry => {
    removeContainerFromDocument(rootEntry.container)
  })

  // Reset the registry. Calling cleanup again is therefore a no-op, and roots
  // from a previous cleanup can never be picked up by a later one.
  mountedRootEntries.length = 0
  mountedContainers.clear()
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
