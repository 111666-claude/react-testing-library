import {createEvent, fireEvent as dtlFireEvent} from '@testing-library/dom'
import act from './act-compat'
import {getConfig} from './config'

// react-testing-library's version of fireEvent will call
// dom-testing-library's version of fireEvent. The reason
// we make this distinction however is because we have
// a few extra events that work a bit differently
const fireEvent = (...args) => dtlFireEvent(...args)

Object.keys(dtlFireEvent).forEach(key => {
  fireEvent[key] = (...args) => dtlFireEvent[key](...args)
})

// React event system tracks native mouseOver/mouseOut events for
// running onMouseEnter/onMouseLeave handlers
// @link https://github.com/facebook/react/blob/b87aabdfe1b7461e7331abb3601d9e6bb27544bc/packages/react-dom/src/events/EnterLeaveEventPlugin.js#L24-L31
const mouseEnter = fireEvent.mouseEnter
const mouseLeave = fireEvent.mouseLeave
fireEvent.mouseEnter = (...args) => {
  mouseEnter(...args)
  return fireEvent.mouseOver(...args)
}
fireEvent.mouseLeave = (...args) => {
  mouseLeave(...args)
  return fireEvent.mouseOut(...args)
}

const pointerEnter = fireEvent.pointerEnter
const pointerLeave = fireEvent.pointerLeave
fireEvent.pointerEnter = (...args) => {
  pointerEnter(...args)
  return fireEvent.pointerOver(...args)
}
fireEvent.pointerLeave = (...args) => {
  pointerLeave(...args)
  return fireEvent.pointerOut(...args)
}

const select = fireEvent.select
fireEvent.select = (node, init) => {
  select(node, init)
  // React tracks this event only on focused inputs
  node.focus()

  // React creates this event when one of the following native events happens
  // - contextMenu
  // - mouseUp
  // - dragEnd
  // - keyUp
  // - keyDown
  // so we can use any here
  // @link https://github.com/facebook/react/blob/b87aabdfe1b7461e7331abb3601d9e6bb27544bc/packages/react-dom/src/events/SelectEventPlugin.js#L203-L224
  fireEvent.keyUp(node, init)
}

// React event system tracks native focusout/focusin events for
// running blur/focus handlers
// @link https://github.com/facebook/react/pull/19186
const blur = fireEvent.blur
const focus = fireEvent.focus
fireEvent.blur = (...args) => {
  fireEvent.focusOut(...args)
  return blur(...args)
}
fireEvent.focus = (...args) => {
  fireEvent.focusIn(...args)
  return focus(...args)
}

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

// Resolves once the microtask queue has fully drained. Async event listeners
// that update React state after `fireEvent` returns schedule their
// continuations as microtasks, so a single macrotask turn is enough to let
// them run to completion. The turn is bounded: no polling, no retries.
function drainMicrotaskQueue() {
  return new Promise(resolve => {
    setTimeout(() => {
      resolve()
    }, 0)

    if (jestFakeTimersAreEnabled()) {
      jest.advanceTimersByTime(0)
    }
  })
}

function getAbortReason(signal) {
  /* istanbul ignore else -- `reason` is available in all supported environments */
  if (signal.reason !== undefined) {
    return signal.reason
  }
  /* istanbul ignore next -- fallback for environments without AbortSignal.prototype.reason */
  return Object.assign(new Error('The operation was aborted.'), {
    name: 'AbortError',
  })
}

function throwIfAborted(signal) {
  if (signal !== undefined && signal !== null && signal.aborted) {
    throw getAbortReason(signal)
  }
}

function validateEventTarget(element, event) {
  if (!event) {
    throw new Error('Unable to fire an event - please provide an event object.')
  }

  if (!element) {
    throw new Error(
      `Unable to fire a "${event.type}" event - please provide a DOM element.`,
    )
  }
}

// Binds event dispatch, the configured async wrapper and the React flush
// into a single awaitable unit:
// 1. every step is dispatched inside one `eventWrapper` call, so a composite
//    user action (e.g. mouseEnter + mouseOver) is a single `act` commit
//    instead of being split into several,
// 2. the configured `asyncWrapper` wraps the whole operation,
// 3. an async `act` flush lets async listeners run their continuations and
//    commits the React state they produce before the returned promise
//    resolves.
// Cancellation skips any work that has not started yet: once aborted, no
// further dispatch or flush happens and the promise rejects. Whatever the
// outcome, the configured wrappers' own `finally` blocks restore their
// state, so repeated calls never accumulate internal bookkeeping.
async function fireEventAsyncCore(steps, options) {
  const {signal} = options ?? {}
  throwIfAborted(signal)

  const {asyncWrapper, eventWrapper} = getConfig()

  return asyncWrapper(async () => {
    throwIfAborted(signal)

    const dispatchResult = eventWrapper(() => {
      let result
      for (const step of steps) {
        // Side-effect steps (e.g. `node.focus()` for `select`) run between
        // dispatches, preserving the order of the sync `fireEvent` variants.
        if (typeof step === 'function') {
          const stepResult = step()
          if (stepResult !== undefined) {
            result = stepResult
          }
          continue
        }
        const {element, event} = step
        validateEventTarget(element, event)
        result = element.dispatchEvent(event)
      }
      return result
    })

    // A cancellation during dispatch must not leave a flush running behind
    // the caller's back.
    throwIfAborted(signal)

    await act(async () => {
      await drainMicrotaskQueue()
    })

    throwIfAborted(signal)

    return dispatchResult
  })
}

const fireEventAsync = (element, event, options) =>
  fireEventAsyncCore([{element, event}], options)

Object.keys(dtlFireEvent).forEach(key => {
  if (typeof createEvent[key] === 'function') {
    fireEventAsync[key] = (element, init, options) =>
      fireEventAsync(element, createEvent[key](element, init), options)
  } else {
    // Aliases like `doubleClick` only exist on `fireEvent`, not on
    // `createEvent`. Delegate those to dom-testing-library; its nested
    // `eventWrapper` call passes through the outer one.
    fireEventAsync[key] = (element, init, options) =>
      fireEventAsyncCore([() => dtlFireEvent[key](element, init)], options)
  }
})

// Composite events dispatch several native events for a single user action.
// The async variants dispatch them inside one `eventWrapper` call so the
// whole action is committed once, then flushed once.
const compositeEventSequences = {
  mouseEnter: ['mouseEnter', 'mouseOver'],
  mouseLeave: ['mouseLeave', 'mouseOut'],
  pointerEnter: ['pointerEnter', 'pointerOver'],
  pointerLeave: ['pointerLeave', 'pointerOut'],
  focus: ['focusIn', 'focus'],
  blur: ['focusOut', 'blur'],
}
Object.keys(compositeEventSequences).forEach(key => {
  fireEventAsync[key] = (element, init, options) =>
    fireEventAsyncCore(
      compositeEventSequences[key].map(eventKey => ({
        element,
        event: createEvent[eventKey](element, init),
      })),
      options,
    )
})

fireEventAsync.select = (node, init, options) =>
  fireEventAsyncCore(
    [
      {element: node, event: createEvent.select(node, init)},
      // React tracks this event only on focused inputs
      () => node.focus(),
      {element: node, event: createEvent.keyUp(node, init)},
    ],
    options,
  )

export {fireEvent, fireEventAsync}
