import * as React from 'react'
import {act, cleanup, renderHook} from '../'

// These tests pin the renderHook lifecycle contract introduced for the
// rerender / unmount / effect-cleanup interleaving:
//   - every render generation has its own result and error terminal;
//   - unmount is idempotent and rejects later results;
//   - errors are delivered to the test that triggered them and never leak
//     into a later test through the global error/act environment;
//   - plain renderHook, initialProps and synchronous hooks keep working.

function suppressReactErrorLogging() {
  return jest.spyOn(console, 'error').mockImplementation(() => {})
}

afterEach(() => {
  jest.restoreAllMocks()
  cleanup()
})

test('a synchronous hook exposes its result and a success terminal', () => {
  const {result} = renderHook(() => 42)

  expect(result.current).toBe(42)
  expect(result.status).toBe('success')
  expect(result.generation).toBe(0)
  expect(result.error).toBeUndefined()
})

test('initialProps are passed to the hook and rerender moves to a new generation', () => {
  const renderCallback = jest.fn(({value}) => `value:${value}`)

  const {result, rerender} = renderHook(renderCallback, {
    initialProps: {value: 'one'},
  })

  expect(renderCallback).toHaveBeenLastCalledWith({value: 'one'})
  expect(result.current).toBe('value:one')
  expect(result.status).toBe('success')
  expect(result.generation).toBe(0)

  rerender({value: 'two'})

  expect(renderCallback).toHaveBeenLastCalledWith({value: 'two'})
  expect(result.current).toBe('value:two')
  expect(result.status).toBe('success')
  expect(result.generation).toBe(1)
  expect(result.error).toBeUndefined()
})

test('each rerender keeps an independent terminal; a failed render throws to the caller and a later render recovers', () => {
  const consoleError = suppressReactErrorLogging()
  const boom = new Error('render-boom-on-rerender')

  const {result, rerender} = renderHook(
    ({step}) => {
      // eslint-disable-next-line jest/no-if, jest/no-conditional-in-test -- intentional failure injection
      if (step === 2) {
        throw boom
      }
      return `step-${step}`
    },
    {initialProps: {step: 1}},
  )

  expect(result.current).toBe('step-1')
  expect(result.status).toBe('success')

  // The error belongs to THIS rerender call and is thrown to the current test.
  expect(() => rerender({step: 2})).toThrow(boom)

  // The failed generation has an error terminal carrying the original error,
  // while `current` keeps the last committed good value.
  expect(result.status).toBe('error')
  expect(result.error).toBe(boom)
  expect(result.generation).toBe(1)
  expect(result.current).toBe('step-1')

  // A subsequent successful render is a fresh, recoverable terminal.
  rerender({step: 3})

  expect(result.current).toBe('step-3')
  expect(result.status).toBe('success')
  expect(result.error).toBeUndefined()
  expect(result.generation).toBe(2)

  consoleError.mockRestore()
})

test('an error from the initial render is thrown to renderHook and cleanup releases the root', () => {
  const consoleError = suppressReactErrorLogging()
  const boom = new Error('initial-render-boom')

  expect(() => {
    renderHook(() => {
      throw boom
    })
  }).toThrow(boom)

  // The failed root is still registered; the afterEach cleanup must release
  // it without throwing and leave the document clean.
  expect(() => cleanup()).not.toThrow()
  expect(document.body).toBeEmptyDOMElement()

  consoleError.mockRestore()
})

test('unmount is idempotent, runs effect cleanups exactly once and terminates the instance as cancelled', () => {
  const cleanupFn = jest.fn()
  const effectFn = jest.fn(() => cleanupFn)

  const {result, unmount} = renderHook(() => {
    React.useEffect(effectFn, [])
    return 'mounted'
  })

  expect(result.current).toBe('mounted')
  expect(effectFn).toHaveBeenCalledTimes(1)
  expect(cleanupFn).not.toHaveBeenCalled()

  expect(() => unmount()).not.toThrow()
  expect(cleanupFn).toHaveBeenCalledTimes(1)
  expect(result.status).toBe('cancelled')
  expect(result.generation).toBe(0)

  // Repeated unmount is a no-op: no second cleanup, no throw.
  expect(() => unmount()).not.toThrow()
  expect(cleanupFn).toHaveBeenCalledTimes(1)
  expect(result.status).toBe('cancelled')
})

test('rerender after unmount is rejected and cannot submit a new render', () => {
  const renderCallback = jest.fn(({step}) => `step-${step}`)

  const {result, rerender, unmount} = renderHook(renderCallback, {
    initialProps: {step: 1},
  })

  const callsAfterMount = renderCallback.mock.calls.length
  expect(result.current).toBe('step-1')

  unmount()

  expect(result.status).toBe('cancelled')
  expect(result.current).toBe('step-1')

  // The closed instance refuses new results instead of touching the dead root.
  expect(() => rerender({step: 2})).toThrow(
    /Cannot rerender a renderHook result after it has been unmounted/,
  )
  expect(result.current).toBe('step-1')
  expect(result.status).toBe('cancelled')

  // The hook callback must not run for the rejected duplicate trigger.
  expect(renderCallback.mock.calls).toHaveLength(callsAfterMount)

  // Repeated rejected triggers stay rejected and never double-invoke.
  expect(() => rerender({step: 3})).toThrow(/unmounted/)
  expect(renderCallback.mock.calls).toHaveLength(callsAfterMount)
})

test('a throwing effect cleanup during a direct unmount is thrown to the caller and recorded', () => {
  const consoleError = suppressReactErrorLogging()
  const boom = new Error('direct-unmount-cleanup-boom')

  const {result, unmount} = renderHook(() => {
    React.useEffect(
      () => () => {
        throw boom
      },
      [],
    )
    return 'a'
  })

  expect(() => unmount()).toThrow(boom)
  expect(result.status).toBe('error')
  expect(result.error).toBe(boom)

  // A second unmount is safe because the root is already closed.
  expect(() => unmount()).not.toThrow()

  consoleError.mockRestore()
})

test('cleanup isolates throwing unmounts across roots and releases every root', () => {
  const consoleError = suppressReactErrorLogging()
  const cleanupA = jest.fn(() => {
    throw new Error('cleanup-A-boom')
  })
  const cleanupB = jest.fn(() => {
    throw new Error('cleanup-B-boom')
  })

  renderHook(() => {
    React.useEffect(() => cleanupA, [])
    return 'A'
  })
  renderHook(() => {
    React.useEffect(() => cleanupB, [])
    return 'B'
  })

  // cleanup must unmount both roots even though the first cleanup throws, and
  // re-throw the collected failures to the current test.
  expect(() => cleanup()).toThrow(
    /Errors occurred while cleaning up React roots/,
  )
  expect(cleanupA).toHaveBeenCalledTimes(1)
  expect(cleanupB).toHaveBeenCalledTimes(1)
  expect(document.body).toBeEmptyDOMElement()

  // Registries were cleared up front; a second cleanup is a safe no-op.
  expect(() => cleanup()).not.toThrow()

  consoleError.mockRestore()
})

test('cleanup with a single throwing root re-throws that original error', () => {
  const consoleError = suppressReactErrorLogging()
  const boom = new Error('single-cleanup-boom')
  const cleanupFn = jest.fn(() => {
    throw boom
  })

  renderHook(() => {
    React.useEffect(() => cleanupFn, [])
    return 'A'
  })

  expect(() => cleanup()).toThrow(boom)
  expect(cleanupFn).toHaveBeenCalledTimes(1)
  expect(document.body).toBeEmptyDOMElement()

  consoleError.mockRestore()
})

test('a cleanup throwing during a rerender is attributed to that rerender generation', () => {
  const consoleError = suppressReactErrorLogging()
  const boom = new Error('rerender-layout-cleanup-boom')

  const {result, rerender} = renderHook(
    ({step}) => {
      // Layout effect cleanups flush synchronously during the commit, so the
      // failure is delivered through the rerender call rather than deferred.
      React.useLayoutEffect(
        () => () => {
          throw boom
        },
        [step],
      )
      return step
    },
    {initialProps: {step: 1}},
  )

  expect(result.current).toBe(1)
  expect(result.status).toBe('success')

  expect(() => rerender({step: 2})).toThrow(boom)
  expect(result.status).toBe('error')
  expect(result.error).toBe(boom)
  expect(result.generation).toBe(1)

  consoleError.mockRestore()
})

test('multiple hook instances keep independent terminals and results', () => {
  const consoleError = suppressReactErrorLogging()

  const {result: resultA, unmount: unmountA} = renderHook(() => 'A')
  const {
    result: resultB,
    rerender: rerenderB,
    unmount: unmountB,
  } = renderHook(
    ({fail}) => {
      // eslint-disable-next-line jest/no-if, jest/no-conditional-in-test -- intentional failure injection
      if (fail) {
        throw new Error('B-boom')
      }
      return 'B'
    },
    {initialProps: {fail: false}},
  )

  expect(resultA.current).toBe('A')
  expect(resultA.status).toBe('success')
  expect(resultB.current).toBe('B')
  expect(resultB.status).toBe('success')

  expect(() => rerenderB({fail: true})).toThrow('B-boom')
  expect(resultB.status).toBe('error')
  expect(resultB.error?.message).toBe('B-boom')

  // Instance A is untouched by B's failure.
  expect(resultA.current).toBe('A')
  expect(resultA.status).toBe('success')

  unmountA()
  unmountB()
  consoleError.mockRestore()
})

test('state updates performed by an unmount cleanup do not pollute the act environment', () => {
  const consoleError = suppressReactErrorLogging()

  const {unmount} = renderHook(() => {
    const [, setState] = React.useState(0)
    React.useEffect(
      () => () => {
        // A state update issued from the cleanup of the same unmounting tree.
        setState(value => value + 1)
      },
      [],
    )
    return 'with-cleanup-state'
  })

  expect(() => unmount()).not.toThrow()
  expect(globalThis.IS_REACT_ACT_ENVIRONMENT).toBe(true)

  const actWarningCalls = consoleError.mock.calls.filter(([firstArgument]) =>
    /not wrapped in act|overlapping act/.test(String(firstArgument)),
  )
  expect(actWarningCalls).toEqual([])

  // The global act environment remains usable by a fresh hook afterwards.
  const {result} = renderHook(() => 'after-cleanup-state-update')
  expect(result.current).toBe('after-cleanup-state-update')
  expect(globalThis.IS_REACT_ACT_ENVIRONMENT).toBe(true)

  consoleError.mockRestore()
})

test('re-entrant unmount from another hook effect: the deferred cleanup error stays on its own terminal and never reaches the global error handler', async () => {
  const consoleError = suppressReactErrorLogging()
  const windowErrors = []
  const onWindowError = event => {
    windowErrors.push(event.error)
  }
  window.addEventListener('error', onWindowError)

  const cleanupBoom = new Error('reentrant-cleanup-boom-A')

  const {result: resultA, unmount: unmountA} = renderHook(() => {
    React.useEffect(
      () => () => {
        throw cleanupBoom
      },
      [],
    )
    return 'A'
  })

  const {
    result: resultB,
    rerender: rerenderB,
    unmount: unmountB,
  } = renderHook(
    ({step}) => {
      React.useEffect(() => {
        // eslint-disable-next-line jest/no-if, jest/no-conditional-in-test -- intentional interleaving
        if (step === 2) {
          // Unmount the other hook from inside this effect, interleaving
          // rerender commit, passive cleanup and unmount.
          unmountA()
        }
      }, [step])
      return step
    },
    {initialProps: {step: 1}},
  )

  // The interleaving call must not leave a half-updated B terminal.
  expect(() => rerenderB({step: 2})).not.toThrow()
  expect(resultB.status).toBe('success')
  expect(resultB.current).toBe(2)

  // Flush React's deferred passive-effect wave. With the per-root uncaught
  // error capture the original cleanup error is attached to A's terminal
  // instead of being reported through window.onerror / a later test.
  await act(async () => {})

  expect(resultA.status).toBe('error')
  expect(resultA.error).toBe(cleanupBoom)
  expect(windowErrors).toEqual([])

  unmountB()
  window.removeEventListener('error', onWindowError)
  consoleError.mockRestore()
})

test('the test after the interleaving one starts from a clean environment', () => {
  // The previous test triggered a re-entrant throwing cleanup. The automatic
  // afterEach cleanup plus the per-instance capture must leave no error and no
  // mounted nodes behind.
  expect(document.body).toBeEmptyDOMElement()
  expect(globalThis.IS_REACT_ACT_ENVIRONMENT).toBe(true)

  const {result} = renderHook(() => 'sentinel-next-test')
  expect(result.current).toBe('sentinel-next-test')
  expect(result.status).toBe('success')
})
