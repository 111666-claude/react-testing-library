import * as React from 'react'
import {render, cleanup, fireEvent, screen} from '../'

// Shared ledger for this file. Every root registers a native window listener
// that records its label when `rtl-root-lifecycle` is dispatched. A root that
// survives cleanup would keep its listener and append to this ledger in a
// later test.
const events = []

function RootButton({label}) {
  React.useEffect(() => {
    const handleWindowEvent = () => events.push(`window:${label}`)
    window.addEventListener('rtl-root-lifecycle', handleWindowEvent)
    return () => {
      window.removeEventListener('rtl-root-lifecycle', handleWindowEvent)
    }
  }, [label])

  return (
    <button
      data-testid={`root-button-${label}`}
      onClick={() => events.push(`click:${label}`)}
    >
      {label}
    </button>
  )
}

function renderRootButton(label, options) {
  return render(<RootButton label={label} />, options)
}

function dispatchLifecycleEvent() {
  window.dispatchEvent(new Event('rtl-root-lifecycle'))
}

test('multiple renders with manual and repeated cleanup stay isolated', () => {
  renderRootButton('multi-a')
  renderRootButton('multi-b')

  fireEvent.click(screen.getByTestId('root-button-multi-a'))
  fireEvent.click(screen.getByTestId('root-button-multi-b'))
  expect(events).toEqual(['click:multi-a', 'click:multi-b'])

  // Manual cleanup removes every root currently registered.
  cleanup()
  expect(document.body).toBeEmptyDOMElement()

  // Repeated cleanup is idempotent and does not throw.
  expect(() => cleanup()).not.toThrow()
  expect(() => cleanup()).not.toThrow()

  // A render after cleanup gets a fresh root whose listeners are the only
  // ones still active.
  renderRootButton('multi-c')
  fireEvent.click(screen.getByTestId('root-button-multi-c'))
  dispatchLifecycleEvent()

  expect(events).toEqual([
    'click:multi-a',
    'click:multi-b',
    'click:multi-c',
    'window:multi-c',
  ])

  const beforeSecondDispatch = events.length
  dispatchLifecycleEvent()
  expect(events.slice(beforeSecondDispatch)).toEqual(['window:multi-c'])

  // Intentionally do not call cleanup here: the automatic afterEach cleanup
  // registered by the library must release `multi-c`.
})

test('listeners from the previous test do not fire in later tests', () => {
  // The previous test ended with a mounted root and relied on automatic cleanup.
  expect(document.body).toBeEmptyDOMElement()

  const before = events.length
  dispatchLifecycleEvent()
  expect(events).toHaveLength(before)

  // A fresh render in this test works on the clean document.
  renderRootButton('cross-test')
  expect(screen.getByTestId('root-button-cross-test')).toBeInTheDocument()
  cleanup()
})

test('returned unmount interleaved with cleanup is idempotent', () => {
  const {unmount: unmountA} = renderRootButton('mix-a')
  renderRootButton('mix-b')

  // Unmount the first root through the handle returned by render.
  unmountA()
  // Repeated unmount through the same handle is a no-op.
  expect(() => unmountA()).not.toThrow()

  // cleanup must skip the already-closed `mix-a` root, still unmount `mix-b`,
  // and detach both containers.
  cleanup()
  expect(() => cleanup()).not.toThrow()
  expect(document.body).toBeEmptyDOMElement()
})

test('rendering into a container after its root was unmounted creates a fresh root', () => {
  const container = document.createElement('div')
  document.body.appendChild(container)

  const {unmount: unmountFirst} = renderRootButton('reuse-a', {container})
  fireEvent.click(screen.getByTestId('root-button-reuse-a'))
  expect(events).toContain('click:reuse-a')

  unmountFirst()
  expect(container).toBeEmptyDOMElement()

  // The container is still in the registry, but its root is closed. The next
  // render must create a new root (with a new id) instead of reusing the dead
  // root, which React 19 rejects with "Cannot update an unmounted root.".
  renderRootButton('reuse-b', {container})
  expect(screen.getByTestId('root-button-reuse-b')).toBeInTheDocument()
  fireEvent.click(screen.getByTestId('root-button-reuse-b'))

  const beforeDispatch = events.length
  dispatchLifecycleEvent()
  expect(events.slice(beforeDispatch)).toEqual(['window:reuse-b'])

  cleanup()
  expect(() => cleanup()).not.toThrow()
  expect(document.body).toBeEmptyDOMElement()
})

test('a failing initial render releases the created root and preserves the error', () => {
  const consoleErrorSpy = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {})

  // A healthy root that stays mounted while the failing render happens.
  renderRootButton('healthy-before-failure')

  function Boom() {
    throw new Error('root-lifecycle-render-failure')
  }

  expect(() => render(<Boom />)).toThrow('root-lifecycle-render-failure')

  consoleErrorSpy.mockRestore()

  // The failed root was released during the failed render without touching
  // the healthy root: its UI is still present and its listener still works.
  expect(
    screen.getByTestId('root-button-healthy-before-failure'),
  ).toBeInTheDocument()
  const beforeDispatch = events.length
  dispatchLifecycleEvent()
  expect(events.slice(beforeDispatch)).toEqual([
    'window:healthy-before-failure',
  ])

  // cleanup unmounts the remaining healthy root and is idempotent afterwards.
  cleanup()
  expect(() => cleanup()).not.toThrow()
  expect(document.body).toBeEmptyDOMElement()

  // A fresh render/cleanup cycle after the failure leaves no state behind.
  renderRootButton('after-failure')
  expect(screen.getByTestId('root-button-after-failure')).toBeInTheDocument()
  cleanup()
  expect(() => cleanup()).not.toThrow()
  expect(document.body).toBeEmptyDOMElement()
})

test('a failed render into an existing live root keeps that entry registered', () => {
  const consoleErrorSpy = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {})

  const container = document.createElement('div')
  document.body.appendChild(container)
  renderRootButton('live-reuse-ok', {container})
  expect(screen.getByTestId('root-button-live-reuse-ok')).toBeInTheDocument()

  function Boom() {
    throw new Error('live-reuse-render-boom')
  }

  // Same container -> the live entry is reused (no new root is created).
  expect(() => render(<Boom />, {container})).toThrow('live-reuse-render-boom')

  // The pre-existing entry is still owned by the registry and cleanup releases
  // it instead of the failed render tearing down bookkeeping it did not create.
  expect(() => cleanup()).not.toThrow()
  consoleErrorSpy.mockRestore()
  expect(document.body).toBeEmptyDOMElement()
})

test('a failed recreation on a container with a closed entry stays consistent', () => {
  const consoleErrorSpy = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {})

  const container = document.createElement('div')
  document.body.appendChild(container)
  const {unmount: unmountClosed} = renderRootButton('closed-old', {container})
  unmountClosed()

  function Boom() {
    throw new Error('closed-recreate-boom')
  }

  // Only the closed entry matches the container, so render creates a fresh
  // entry whose initial render fails and must be released.
  expect(() => render(<Boom />, {container})).toThrow('closed-recreate-boom')

  // The stale closed entry is still drained by cleanup without a double unmount.
  expect(() => cleanup()).not.toThrow()
  consoleErrorSpy.mockRestore()
  expect(document.body).toBeEmptyDOMElement()

  // The registry is reset, so a subsequent render gets a clean root.
  renderRootButton('after-closed-recreate')
  expect(
    screen.getByTestId('root-button-after-closed-recreate'),
  ).toBeInTheDocument()
  cleanup()
  expect(() => cleanup()).not.toThrow()
  expect(document.body).toBeEmptyDOMElement()
})
