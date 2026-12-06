/* eslint-disable testing-library/render-result-naming-convention, testing-library/prefer-screen-queries, jest-dom/prefer-in-document --
   This regression suite deliberately keeps multiple named render handles so
   each instance's lifecycle can be asserted, and asserts the empty-scope
   contract with `queryBy*(...).toBeNull()`. */
import * as React from 'react'
import {createPortal} from 'react-dom'
import {render, cleanup, screen, within, fireEvent} from '../'

// Unique ledger event so the listener-duplication assertions below are
// isolated from anything else on the page.
const LIFECYCLE_EVENT = 'zz-uid1230-lifecycle'

const trackedNodes = []

function trackNode(node) {
  trackedNodes.push(node)
  return node
}

afterEach(() => {
  // RTL registers its own `afterEach(cleanup)` from `src/index.js`; remove the
  // user-created base/host nodes this file introduced.
  while (trackedNodes.length > 0) {
    const node = trackedNodes.pop()
    if (node.parentNode != null) {
      node.parentNode.removeChild(node)
    }
  }
})

function BodyPortal({text, testid = 'body-portal'}) {
  return createPortal(
    <div data-testid={testid}>{text}</div>,
    document.body,
  )
}

function LifecycleButton({label, ledger}) {
  React.useEffect(() => {
    const handleLifecycle = () => ledger.push(`window:${label}`)
    window.addEventListener(LIFECYCLE_EVENT, handleLifecycle)
    return () => {
      window.removeEventListener(LIFECYCLE_EVENT, handleLifecycle)
    }
  }, [label, ledger])

  return (
    <button
      data-testid={`lifecycle-button-${label}`}
      onClick={() => ledger.push(`click:${label}`)}
    >
      {label}
    </button>
  )
}

function createBaseElement(attribute) {
  const base = document.createElement('div')
  if (attribute) {
    base.setAttribute('data-scope-base', attribute)
  }
  document.body.appendChild(base)
  return trackNode(base)
}

test('explicit portal scope binds instance queries to baseElement plus declared roots', () => {
  const baseA = createBaseElement('a')
  const baseB = createBaseElement('b')

  const viewA = render(
    <div>
      <span>main-alpha</span>
      <BodyPortal text="portal-alpha" testid="portal-alpha" />
    </div>,
    {baseElement: baseA, portalContainer: document.body},
  )
  const viewB = render(
    <div>
      <span>main-beta</span>
      <BodyPortal text="portal-beta" testid="portal-beta" />
    </div>,
    {baseElement: baseB, portalContainer: document.body},
  )

  // Main content is reachable through each render's own scope. Base-only
  // isolation (no portal declaration) is covered by the dedicated opt-in
  // test below and the official `multi-base` suite; here both instances
  // explicitly share document.body as a portal root, so the union covers the
  // whole body and the lifecycle invalidation below is the isolation boundary.
  expect(viewA.getByText('main-alpha')).toBeInTheDocument()
  expect(viewB.getByText('main-beta')).toBeInTheDocument()

  // Portal nodes are visible to instance queries only because body was
  // explicitly declared as a portal root.
  expect(viewA.getByText('portal-alpha')).toBeInTheDocument()
  expect(viewB.getByText('portal-beta')).toBeInTheDocument()
  expect(viewA.getByTestId('portal-alpha')).toBeInTheDocument()
  expect(viewB.getByTestId('portal-beta')).toBeInTheDocument()

  // Ancestor/overlapping roots must not produce duplicate matches.
  expect(viewA.getAllByText('main-alpha')).toHaveLength(1)

  // `screen` keeps its global document.body scope and sees both portals.
  expect(screen.getByText('portal-alpha')).toBeInTheDocument()
  expect(screen.getByText('portal-beta')).toBeInTheDocument()

  // Destroying instance A invalidates ALL of its queries, even though B and
  // B's portal still live in the shared declared root (document.body).
  viewA.unmount()
  expect(viewA.queryByText('main-alpha')).toBeNull()
  expect(viewA.queryByText('portal-alpha')).toBeNull()
  expect(viewA.queryAllByText('portal-alpha')).toEqual([])
  expect(viewA.queryByText('portal-beta')).toBeNull()
  expect(() => viewA.getByText('portal-alpha')).toThrow(
    'Unable to find an element with the text: portal-alpha.',
  )
  expect(screen.queryByText('portal-alpha')).toBeNull()

  // Instance B is unaffected by A's destruction.
  expect(viewB.getByText('main-beta')).toBeInTheDocument()
  expect(viewB.getByText('portal-beta')).toBeInTheDocument()

  viewB.unmount()
  expect(viewB.queryByText('portal-beta')).toBeNull()
  expect(screen.queryByText('portal-beta')).toBeNull()
})

test('portal roots are opt-in: without declaration instance queries stay base-scoped', () => {
  const base = createBaseElement('opt-in')
  const view = render(
    <div>
      <span>scoped-main-text</span>
      <BodyPortal text="undeclared-portal-text" />
    </div>,
    {baseElement: base},
  )

  expect(view.getByText('scoped-main-text')).toBeInTheDocument()
  // The portal hangs on document.body, which is NOT part of this instance's
  // scope because no portal root was declared.
  expect(view.queryByText('undeclared-portal-text')).toBeNull()
  expect(() => view.getByText('undeclared-portal-text')).toThrow(
    'Unable to find an element with the text: undeclared-portal-text.',
  )

  // The global `screen` API is unchanged and still covers document.body.
  expect(screen.getByText('undeclared-portal-text')).toBeInTheDocument()

  cleanup()
  expect(screen.queryByText('undeclared-portal-text')).toBeNull()
  // The wrapper RTL created inside the custom baseElement is released.
  expect(base).toBeEmptyDOMElement()
})

test('cleanup invalidates every old query handle and repeated cleanup is idempotent', () => {
  const base = createBaseElement('cleanup')
  const view = render(
    <div>
      cleanup-main-text
      <BodyPortal text="cleanup-portal-text" />
    </div>,
    {baseElement: base, portalContainer: document.body},
  )

  expect(view.getByText('cleanup-portal-text')).toBeInTheDocument()

  cleanup()

  // Every query on the destroyed handle behaves like an empty scope.
  expect(view.queryByText('cleanup-main-text')).toBeNull()
  expect(view.queryByText('cleanup-portal-text')).toBeNull()
  expect(view.queryAllByText(/cleanup-/)).toEqual([])
  expect(() => view.getByText('cleanup-main-text')).toThrow(
    'Unable to find an element with the text: cleanup-main-text.',
  )
  expect(() => view.getAllByText('cleanup-portal-text')).toThrow(
    'Unable to find an element with the text: cleanup-portal-text.',
  )

  expect(base).toBeEmptyDOMElement()
  expect(screen.queryByText('cleanup-portal-text')).toBeNull()
  expect(() => cleanup()).not.toThrow()
  expect(() => cleanup()).not.toThrow()
})

test('array and alias portal declarations both extend the query scope', () => {
  const portalHost = document.createElement('div')
  portalHost.setAttribute('data-testid', 'portal-host')
  document.body.appendChild(portalHost)
  trackNode(portalHost)

  function HostPortal({text}) {
    return createPortal(<div>{text}</div>, portalHost)
  }

  const arrayView = render(
    <div>
      <HostPortal text="array-portal-text" />
    </div>,
    {portalContainers: [portalHost]},
  )
  expect(arrayView.getByText('array-portal-text')).toBeInTheDocument()
  expect(arrayView.getByTestId('portal-host')).toBeInTheDocument()
  cleanup()
  expect(portalHost).toBeEmptyDOMElement()

  const portalTarget = document.createElement('div')
  document.body.appendChild(portalTarget)
  trackNode(portalTarget)

  function TargetPortal({text}) {
    return createPortal(<div>{text}</div>, portalTarget)
  }

  const aliasView = render(
    <TargetPortal text="alias-portal-text" />,
    {portalTarget},
  )
  expect(aliasView.getByText('alias-portal-text')).toBeInTheDocument()
  cleanup()
})

test('remounting the same node creates a fresh root and does not duplicate listeners', () => {
  const ledger = []
  const node = document.createElement('div')
  document.body.appendChild(node)
  trackNode(node)

  const first = render(<LifecycleButton label="first" ledger={ledger} />, {
    container: node,
  })
  fireEvent.click(first.getByTestId('lifecycle-button-first'))
  window.dispatchEvent(new Event(LIFECYCLE_EVENT))
  expect(ledger).toEqual(['click:first', 'window:first'])

  // Repeated unmount through the same handle is a no-op and does not throw.
  first.unmount()
  expect(() => first.unmount()).not.toThrow()
  // The caller-owned node stays attached and is emptied by React.
  expect(node).toBeEmptyDOMElement()
  expect(node.parentNode).toBe(document.body)

  // Mount again into the exact same node: the closed root must be replaced by
  // a fresh root instead of reusing the dead one.
  const second = render(<LifecycleButton label="second" ledger={ledger} />, {
    container: node,
  })
  expect(second.getByTestId('lifecycle-button-second')).toBeInTheDocument()
  fireEvent.click(second.getByTestId('lifecycle-button-second'))
  window.dispatchEvent(new Event(LIFECYCLE_EVENT))

  // The first component's window listener was removed on unmount, so only
  // the live second instance records the dispatched event.
  expect(ledger).toEqual([
    'click:first',
    'window:first',
    'click:second',
    'window:second',
  ])

  cleanup()
  expect(() => cleanup()).not.toThrow()

  // After cleanup the second listener is gone too; no duplicate handlers.
  const before = ledger.length
  window.dispatchEvent(new Event(LIFECYCLE_EVENT))
  expect(ledger).toHaveLength(before)
})

test('async find queries span declared roots and reject on a destroyed instance', async () => {
  const base = createBaseElement('async')
  const view = render(
    <div>
      <BodyPortal text="async-portal-text" />
    </div>,
    {baseElement: base, portalContainer: document.body},
  )

  await expect(
    view.findByText('async-portal-text', undefined, {timeout: 200}),
  ).resolves.toBeInTheDocument()

  view.unmount()

  // A destroyed instance's async queries must not resolve to later nodes.
  await expect(
    view.findByText('async-portal-text', undefined, {timeout: 50}),
  ).rejects.toThrow(/Unable to find an element/)

  cleanup()
})

test('composite all/findAll queries merge and dedupe declared roots', async () => {
  const base = createBaseElement('composite')
  const host = document.createElement('div')
  document.body.appendChild(host)
  trackNode(host)

  function MultiPortal() {
    return (
      <>
        {createPortal(<div className="dup-text">shared-portal-text</div>, host)}
        {createPortal(<div className="dup-text">shared-portal-text</div>, host)}
      </>
    )
  }

  const view = render(
    <div>
      <span>composite-main</span>
      <MultiPortal />
    </div>,
    {baseElement: base, portalContainer: host},
  )

  // Two distinct portal nodes with the same text inside the declared host.
  expect(view.getAllByText('shared-portal-text')).toHaveLength(2)
  // Overlapping roots must dedupe the same node (base is not an ancestor of
  // the dedicated host here, but the union merge is identity-based regardless).
  expect(view.queryAllByText('composite-main')).toHaveLength(1)

  // An alive multi-root scope with no match keeps the standard error category.
  expect(() => view.getByText('definitely-missing-text')).toThrow(
    'Unable to find an element with the text: definitely-missing-text.',
  )
  expect(() => view.getAllByText('definitely-missing-text')).toThrow(
    'Unable to find an element with the text: definitely-missing-text.',
  )
  expect(view.queryByText('definitely-missing-text')).toBeNull()
  expect(view.queryAllByText('definitely-missing-text')).toEqual([])

  const all = await view.findAllByText('shared-portal-text', undefined, {
    timeout: 200,
  })
  expect(all).toHaveLength(2)

  cleanup()
})

test('boolean portal shorthand declares document.body as the portal root', () => {
  const base = createBaseElement('bool-portal')
  const view = render(
    <BodyPortal text="boolean-portal-text" />,
    {baseElement: base, portals: true},
  )
  expect(view.getByText('boolean-portal-text')).toBeInTheDocument()
  cleanup()
  expect(screen.queryByText('boolean-portal-text')).toBeNull()
})

test('ordinary within, screen and single-base renders keep working', () => {
  const view = render(
    <div>
      <section data-testid="scope-section">
        <span>within-text</span>
      </section>
      <BodyPortal text="compat-screen-portal" />
    </div>,
  )

  const section = view.getByTestId('scope-section')
  expect(within(section).getByText('within-text')).toBeInTheDocument()
  expect(view.getByText('within-text')).toBeInTheDocument()
  // Default render uses document.body as baseElement, so instance queries see
  // the body portal exactly like `screen`.
  expect(view.getByText('compat-screen-portal')).toBeInTheDocument()
  expect(screen.getByText('within-text')).toBeInTheDocument()
  expect(screen.getByText('compat-screen-portal')).toBeInTheDocument()

  cleanup()
  expect(document.body).toBeEmptyDOMElement()
})

test('a failing initial render preserves the original error and releases its root', () => {
  const consoleErrorSpy = jest
    .spyOn(console, 'error')
    .mockImplementation(() => {})

  const healthyLedger = []
  render(<LifecycleButton label="healthy" ledger={healthyLedger} />)
  expect(screen.getByTestId('lifecycle-button-healthy')).toBeInTheDocument()

  function Boom() {
    throw new Error('zz-uid1230-render-failure')
  }

  expect(() => render(<Boom />)).toThrow('zz-uid1230-render-failure')

  consoleErrorSpy.mockRestore()

  // The healthy root is untouched by the failed render and still works.
  expect(screen.getByTestId('lifecycle-button-healthy')).toBeInTheDocument()
  fireEvent.click(screen.getByTestId('lifecycle-button-healthy'))
  expect(healthyLedger).toEqual(['click:healthy'])

  cleanup()
  expect(() => cleanup()).not.toThrow()
  expect(document.body).toBeEmptyDOMElement()

  // A fresh render/cleanup cycle after the failure leaves no state behind.
  render(<LifecycleButton label="after-failure" ledger={[]} />)
  expect(screen.getByTestId('lifecycle-button-after-failure')).toBeInTheDocument()
  cleanup()
  expect(() => cleanup()).not.toThrow()
  expect(document.body).toBeEmptyDOMElement()
})
