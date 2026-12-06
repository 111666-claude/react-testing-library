import * as React from 'react'
import * as DeprecatedReactTestUtils from 'react-dom/test-utils'

const reactAct =
  typeof React.act === 'function' ? React.act : DeprecatedReactTestUtils.act

function getGlobalThis() {
  /* istanbul ignore else */
  if (typeof globalThis !== 'undefined') {
    return globalThis
  }
  /* istanbul ignore next */
  if (typeof self !== 'undefined') {
    return self
  }
  /* istanbul ignore next */
  if (typeof window !== 'undefined') {
    return window
  }
  /* istanbul ignore next */
  if (typeof global !== 'undefined') {
    return global
  }
  /* istanbul ignore next */
  throw new Error('unable to locate global object')
}

function setIsReactActEnvironment(isReactActEnvironment) {
  getGlobalThis().IS_REACT_ACT_ENVIRONMENT = isReactActEnvironment
}

function getIsReactActEnvironment() {
  return getGlobalThis().IS_REACT_ACT_ENVIRONMENT
}

// React's `act` aggregates every error parked in its internal queue into an
// `AggregateError` (with an empty message) once more than one error is queued.
// A single failure (for example a throwing effect cleanup during a re-entrant
// unmount) can be queued more than once through React's commit/error-reporting
// paths, so the aggregate may contain the exact same error object several
// times. Collapse duplicate entries and, when there is a single distinct
// original error, re-throw that error itself so callers keep the original
// message, identity and stack. Genuinely distinct failures are preserved.
function normalizeActError(error) {
  if (
    error !== null &&
    typeof error === 'object' &&
    Array.isArray(error.errors) &&
    error.errors.length > 0
  ) {
    const distinctErrors = []
    for (const queuedError of error.errors) {
      if (!distinctErrors.includes(queuedError)) {
        distinctErrors.push(queuedError)
      }
    }
    if (distinctErrors.length === 1) {
      return distinctErrors[0]
    }
  }
  return error
}

function withGlobalActEnvironment(actImplementation) {
  return callback => {
    const previousActEnvironment = getIsReactActEnvironment()
    setIsReactActEnvironment(true)
    try {
      // The return value of `act` is always a thenable.
      let callbackNeedsToBeAwaited = false
      const actResult = actImplementation(() => {
        const result = callback()
        if (
          result !== null &&
          typeof result === 'object' &&
          typeof result.then === 'function'
        ) {
          callbackNeedsToBeAwaited = true
        }
        return result
      })
      if (callbackNeedsToBeAwaited) {
        const thenable = actResult
        return {
          then: (resolve, reject) => {
            thenable.then(
              returnValue => {
                setIsReactActEnvironment(previousActEnvironment)
                resolve(returnValue)
              },
              error => {
                setIsReactActEnvironment(previousActEnvironment)
                reject(normalizeActError(error))
              },
            )
          },
        }
      } else {
        setIsReactActEnvironment(previousActEnvironment)
        return actResult
      }
    } catch (error) {
      // Can't be a `finally {}` block since we don't know if we have to immediately restore IS_REACT_ACT_ENVIRONMENT
      // or if we have to await the callback first.
      setIsReactActEnvironment(previousActEnvironment)
      throw normalizeActError(error)
    }
  }
}

const act = withGlobalActEnvironment(reactAct)

export default act
export {
  setIsReactActEnvironment as setReactActEnvironment,
  getIsReactActEnvironment,
}

/* eslint no-console:0 */
