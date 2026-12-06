import * as React from 'react'
import {render, fireEvent, fireEventAsync, getConfig, configure} from '../'

test('flushes state updates from async listeners before resolving', async () => {
  function Fixture() {
    const [clicks, setClicks] = React.useState(0)
    return (
      <button
        onClick={() => {
          // updates state after the dispatch has returned
          Promise.resolve().then(() => setClicks(n => n + 1))
        }}
      >
        {`clicks:${clicks}`}
      </button>
    )
  }

  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
  const {container} = render(<Fixture />)
  const button = container.querySelector('button')

  await fireEventAsync.click(button)

  expect(button).toHaveTextContent('clicks:1')
  const actWarnings = errorSpy.mock.calls
    .map(args => String(args[0]))
    .filter(message => message.includes('not wrapped in act'))
  expect(actWarnings).toEqual([])
  errorSpy.mockRestore()
})

test('resolves with the dispatch result', async () => {
  const {container} = render(<button>ok</button>)
  const button = container.querySelector('button')

  await expect(
    fireEventAsync(
      button,
      new MouseEvent('click', {bubbles: true, cancelable: true}),
    ),
  ).resolves.toBe(true)

  const {container: preventedContainer} = render(
    <button onClick={event => event.preventDefault()}>nope</button>,
  )
  await expect(
    fireEventAsync(
      preventedContainer.querySelector('button'),
      new MouseEvent('click', {bubbles: true, cancelable: true}),
    ),
  ).resolves.toBe(false)
})

test('keeps default behavior and bubbling order', async () => {
  const calls = []
  const {container} = render(
    <div onClick={() => calls.push('parent')} onKeyDown={() => {}}>
      <button onClick={() => calls.push('child')}>click</button>
    </div>,
  )

  await fireEventAsync.click(container.querySelector('button'))

  expect(calls).toEqual(['child', 'parent'])
})

test('composite events dispatch the same sequence as the sync variants', async () => {
  const syncCalls = []
  const {container: syncContainer} = render(
    <button
      onFocus={() => {}}
      onMouseEnter={() => syncCalls.push('enter')}
      onMouseOver={() => syncCalls.push('over')}
    >
      hover
    </button>,
  )
  fireEvent.mouseEnter(syncContainer.querySelector('button'))

  const asyncCalls = []
  const {container} = render(
    <button
      onFocus={() => {}}
      onMouseEnter={() => asyncCalls.push('enter')}
      onMouseOver={() => asyncCalls.push('over')}
    >
      hover
    </button>,
  )
  await fireEventAsync.mouseEnter(container.querySelector('button'))

  expect(asyncCalls).toHaveLength(2)
  expect(asyncCalls).toEqual(syncCalls)
})

test('async focus/blur mirror the sync focus/blur event pairs', async () => {
  const calls = []
  const {container} = render(
    <input
      onFocus={() => calls.push('focus')}
      onBlur={() => calls.push('blur')}
    />,
  )
  const input = container.querySelector('input')

  await fireEventAsync.focus(input)
  await fireEventAsync.blur(input)

  expect(calls).toEqual(['focus', 'blur'])
})

test('async select focuses the node and matches the sync variant', async () => {
  const syncCalls = []
  const {container: syncContainer} = render(
    <input
      onSelect={() => syncCalls.push('select')}
      onKeyUp={() => syncCalls.push('keyUp')}
    />,
  )
  fireEvent.select(syncContainer.querySelector('input'))

  const asyncCalls = []
  const {container} = render(
    <input
      onSelect={() => asyncCalls.push('select')}
      onKeyUp={() => asyncCalls.push('keyUp')}
    />,
  )
  const input = container.querySelector('input')

  await fireEventAsync.select(input)

  expect(asyncCalls).toEqual(syncCalls)
  expect(asyncCalls).toContain('select')
  expect(asyncCalls).toContain('keyUp')
  expect(input).toHaveFocus()
})

test('rejects on invalid input and still completes cleanup', async () => {
  const {container} = render(<button>ok</button>)
  const button = container.querySelector('button')

  await expect(fireEventAsync(button)).rejects.toThrow(
    'Unable to fire an event - please provide an event object.',
  )
  await expect(fireEventAsync(null, new Event('click'))).rejects.toThrow(
    'Unable to fire a "click" event - please provide a DOM element.',
  )

  // internal bookkeeping was reset: sync and async dispatch still work
  const handler = jest.fn()
  button.addEventListener('click', handler)
  fireEvent.click(button)
  await fireEventAsync.click(button)
  expect(handler).toHaveBeenCalledTimes(2)
})

test('rejects when dispatch throws and leaves no stuck state behind', async () => {
  const {container} = render(<button>ok</button>)
  const button = container.querySelector('button')
  const failure = new Error('dispatch failure')
  const dispatchEvent = button.dispatchEvent
  button.dispatchEvent = () => {
    throw failure
  }

  await expect(fireEventAsync.click(button)).rejects.toBe(failure)

  button.dispatchEvent = dispatchEvent
  await expect(fireEventAsync.click(button)).resolves.toBe(true)
})

test('rejects without dispatching when the signal is already aborted', async () => {
  const handler = jest.fn()
  const {container} = render(<button onClick={handler}>ok</button>)
  const button = container.querySelector('button')
  const controller = new AbortController()
  controller.abort()

  await expect(
    fireEventAsync.click(button, undefined, {signal: controller.signal}),
  ).rejects.toMatchObject({name: 'AbortError'})
  expect(handler).not.toHaveBeenCalled()
})

test('rejects when aborted during dispatch and skips the flush', async () => {
  const controller = new AbortController()
  const {container} = render(
    <button onClick={() => controller.abort()}>ok</button>,
  )
  const button = container.querySelector('button')

  await expect(
    fireEventAsync.click(button, undefined, {signal: controller.signal}),
  ).rejects.toMatchObject({name: 'AbortError'})

  // cancellation left nothing behind: a subsequent run completes normally
  await expect(fireEventAsync.click(button)).resolves.toBe(true)
})

test('event aliases like doubleClick delegate to dom-testing-library', async () => {
  const handler = jest.fn()
  const {container} = render(<button onDoubleClick={handler}>ok</button>)

  await expect(
    fireEventAsync.doubleClick(container.querySelector('button')),
  ).resolves.toBe(true)
  expect(handler).toHaveBeenCalledTimes(1)
})

test('uses the configured eventWrapper and asyncWrapper', async () => {
  const {eventWrapper, asyncWrapper} = getConfig()
  const seen = []
  configure({
    eventWrapper: cb => {
      seen.push('eventWrapper')
      return eventWrapper(cb)
    },
    asyncWrapper: async cb => {
      seen.push('asyncWrapper')
      return asyncWrapper(cb)
    },
  })

  try {
    const {container} = render(<button>ok</button>)
    await fireEventAsync.click(container.querySelector('button'))
    expect(seen).toEqual(['asyncWrapper', 'eventWrapper'])
  } finally {
    configure({eventWrapper, asyncWrapper})
  }
})

test('repeated execution does not accumulate state or warnings', async () => {
  function Fixture() {
    const [clicks, setClicks] = React.useState(0)
    return (
      <button
        onClick={() => {
          Promise.resolve().then(() => setClicks(n => n + 1))
        }}
      >
        {`clicks:${clicks}`}
      </button>
    )
  }

  const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {})
  const {container} = render(<Fixture />)
  const button = container.querySelector('button')

  const runs = 25
  for (let i = 0; i < runs; i++) {
    // eslint-disable-next-line no-await-in-loop
    await fireEventAsync.click(button)
  }

  expect(button).toHaveTextContent(`clicks:${runs}`)
  const actWarnings = errorSpy.mock.calls
    .map(args => String(args[0]))
    .filter(message => message.includes('not wrapped in act'))
  expect(actWarnings).toEqual([])
  errorSpy.mockRestore()
})

test('resolves when fake timers are enabled', async () => {
  jest.useFakeTimers()
  try {
    const {container} = render(<button>ok</button>)
    await expect(
      fireEventAsync.click(container.querySelector('button')),
    ).resolves.toBe(true)
  } finally {
    jest.useRealTimers()
  }
})
