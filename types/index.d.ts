// TypeScript Version: 3.8
import * as ReactDOMClient from 'react-dom/client'
import {
  queries,
  Queries,
  BoundFunction,
  prettyFormat,
  Config as ConfigDTL,
} from '@testing-library/dom'
import {act as reactDeprecatedAct} from 'react-dom/test-utils'
//@ts-ignore
import {act as reactAct} from 'react'

export * from '@testing-library/dom'

export interface Config extends ConfigDTL {
  reactStrictMode: boolean
}

export interface ConfigFn {
  (existingConfig: Config): Partial<Config>
}

export function configure(configDelta: ConfigFn | Partial<Config>): void

export function getConfig(): Config

export type RenderResult<
  Q extends Queries = typeof queries,
  Container extends RendererableContainer | HydrateableContainer = HTMLElement,
  BaseElement extends RendererableContainer | HydrateableContainer = Container,
> = {
  container: Container
  baseElement: BaseElement
  debug: (
    baseElement?:
      | RendererableContainer
      | HydrateableContainer
      | Array<RendererableContainer | HydrateableContainer>
      | undefined,
    maxLength?: number | undefined,
    options?: prettyFormat.OptionsReceived | undefined,
  ) => void
  rerender: (ui: React.ReactNode) => void
  unmount: () => void
  asFragment: () => DocumentFragment
} & {[P in keyof Q]: BoundFunction<Q[P]>}

/** @deprecated */
export type BaseRenderOptions<
  Q extends Queries,
  Container extends RendererableContainer | HydrateableContainer,
  BaseElement extends RendererableContainer | HydrateableContainer,
> = RenderOptions<Q, Container, BaseElement>

type RendererableContainer = ReactDOMClient.Container
type HydrateableContainer = Parameters<typeof ReactDOMClient['hydrateRoot']>[0]
/** @deprecated */
export interface ClientRenderOptions<
  Q extends Queries,
  Container extends RendererableContainer,
  BaseElement extends RendererableContainer = Container,
> extends BaseRenderOptions<Q, Container, BaseElement> {
  /**
   * If `hydrate` is set to `true`, then it will render with `ReactDOM.hydrate`. This may be useful if you are using server-side
   *  rendering and use ReactDOM.hydrate to mount your components.
   *
   *  @see https://testing-library.com/docs/react-testing-library/api/#hydrate)
   */
  hydrate?: false | undefined
}
/** @deprecated */
export interface HydrateOptions<
  Q extends Queries,
  Container extends HydrateableContainer,
  BaseElement extends HydrateableContainer = Container,
> extends BaseRenderOptions<Q, Container, BaseElement> {
  /**
   * If `hydrate` is set to `true`, then it will render with `ReactDOM.hydrate`. This may be useful if you are using server-side
   *  rendering and use ReactDOM.hydrate to mount your components.
   *
   *  @see https://testing-library.com/docs/react-testing-library/api/#hydrate)
   */
  hydrate: true
}

export interface RenderOptions<
  Q extends Queries = typeof queries,
  Container extends RendererableContainer | HydrateableContainer = HTMLElement,
  BaseElement extends RendererableContainer | HydrateableContainer = Container,
> {
  /**
   * By default, React Testing Library will create a div and append that div to the document.body. Your React component will be rendered in the created div. If you provide your own HTMLElement container via this option,
   *  it will not be appended to the document.body automatically.
   *
   *  For example: If you are unit testing a `<tbody>` element, it cannot be a child of a div. In this case, you can
   *  specify a table as the render container.
   *
   *  @see https://testing-library.com/docs/react-testing-library/api/#container
   */
  container?: Container | undefined
  /**
   * Defaults to the container if the container is specified. Otherwise `document.body` is used for the default. This is used as
   *  the base element for the queries as well as what is printed when you use `debug()`.
   *
   *  @see https://testing-library.com/docs/react-testing-library/api/#baseelement
   */
  baseElement?: BaseElement | undefined
  /**
   * If `hydrate` is set to `true`, then it will render with `ReactDOM.hydrate`. This may be useful if you are using server-side
   *  rendering and use ReactDOM.hydrate to mount your components.
   *
   *  @see https://testing-library.com/docs/react-testing-library/api/#hydrate)
   */
  hydrate?: boolean | undefined
  /**
   * Only works if used with React 18.
   * Set to `true` if you want to force synchronous `ReactDOM.render`.
   * Otherwise `render` will default to concurrent React if available.
   */
  legacyRoot?: boolean | undefined
  /**
   * Only supported in React 19.
   * Callback called when React catches an error in an Error Boundary.
   * Called with the error caught by the Error Boundary, and an `errorInfo` object containing the `componentStack`.
   *
   * @see {@link https://react.dev/reference/react-dom/client/createRoot#parameters createRoot#options}
   */
  onCaughtError?: ReactDOMClient.RootOptions extends {
    onCaughtError?: infer OnCaughtError
  }
    ? OnCaughtError
    : never
  /**
   * Callback called when React automatically recovers from errors.
   * Called with an error React throws, and an `errorInfo` object containing the `componentStack`.
   * Some recoverable errors may include the original error cause as `error.cause`.
   *
   * @see {@link https://react.dev/reference/react-dom/client/createRoot#parameters createRoot#options}
   */
  onRecoverableError?: ReactDOMClient.RootOptions['onRecoverableError']
  /**
   * Not supported at the moment
   */
  onUncaughtError?: never
  /**
   * Queries to bind. Overrides the default set from DOM Testing Library unless merged.
   *
   *  @see https://testing-library.com/docs/react-testing-library/api/#queries
   */
  queries?: Q | undefined
  /**
   * Pass a React Component as the wrapper option to have it rendered around the inner element. This is most useful for creating
   *  reusable custom render functions for common data providers. See setup for examples.
   *
   *  @see https://testing-library.com/docs/react-testing-library/api/#wrapper
   */
  wrapper?: React.JSXElementConstructor<{children: React.ReactNode}> | undefined
  /**
   * When enabled, <StrictMode> is rendered around the inner element.
   * If defined, overrides the value of `reactStrictMode` set in `configure`.
   */
  reactStrictMode?: boolean
}

type Omit<T, K extends keyof T> = Pick<T, Exclude<keyof T, K>>

/**
 * Render into a container which is appended to document.body. It should be used with cleanup.
 */
export function render<
  Q extends Queries = typeof queries,
  Container extends RendererableContainer | HydrateableContainer = HTMLElement,
  BaseElement extends RendererableContainer | HydrateableContainer = Container,
>(
  ui: React.ReactNode,
  options: RenderOptions<Q, Container, BaseElement>,
): RenderResult<Q, Container, BaseElement>
export function render(
  ui: React.ReactNode,
  options?: Omit<RenderOptions, 'queries'> | undefined,
): RenderResult

export interface RenderHookResult<Result, Props> {
  /**
   * Triggers a re-render. The props will be passed to your renderHook callback.
   */
  rerender: (props?: Props) => void
  /**
   * This is a stable reference to the latest value returned by your renderHook
   * callback
   */
  result: {
    /**
     * The value returned by your renderHook callback
     */
    current: Result
  }
  /**
   * Unmounts the test component. This is useful for when you need to test
   * any cleanup your useEffects have.
   */
  unmount: () => void
}

/** @deprecated */
export type BaseRenderHookOptions<
  Props,
  Q extends Queries,
  Container extends RendererableContainer | HydrateableContainer,
  BaseElement extends Element | DocumentFragment,
> = RenderHookOptions<Props, Q, Container, BaseElement>

/** @deprecated */
export interface ClientRenderHookOptions<
  Props,
  Q extends Queries,
  Container extends Element | DocumentFragment,
  BaseElement extends Element | DocumentFragment = Container,
> extends BaseRenderHookOptions<Props, Q, Container, BaseElement> {
  /**
   * If `hydrate` is set to `true`, then it will render with `ReactDOM.hydrate`. This may be useful if you are using server-side
   *  rendering and use ReactDOM.hydrate to mount your components.
   *
   *  @see https://testing-library.com/docs/react-testing-library/api/#hydrate)
   */
  hydrate?: false | undefined
}

/** @deprecated */
export interface HydrateHookOptions<
  Props,
  Q extends Queries,
  Container extends Element | DocumentFragment,
  BaseElement extends Element | DocumentFragment = Container,
> extends BaseRenderHookOptions<Props, Q, Container, BaseElement> {
  /**
   * If `hydrate` is set to `true`, then it will render with `ReactDOM.hydrate`. This may be useful if you are using server-side
   *  rendering and use ReactDOM.hydrate to mount your components.
   *
   *  @see https://testing-library.com/docs/react-testing-library/api/#hydrate)
   */
  hydrate: true
}

export interface RenderHookOptions<
  Props,
  Q extends Queries = typeof queries,
  Container extends RendererableContainer | HydrateableContainer = HTMLElement,
  BaseElement extends RendererableContainer | HydrateableContainer = Container,
> extends BaseRenderOptions<Q, Container, BaseElement> {
  /**
   * The argument passed to the renderHook callback. Can be useful if you plan
   * to use the rerender utility to change the values passed to your hook.
   */
  initialProps?: Props | undefined
}

/**
 * Allows you to render a hook within a test React component without having to
 * create that component yourself.
 */
export function renderHook<
  Result,
  Props,
  Q extends Queries = typeof queries,
  Container extends RendererableContainer | HydrateableContainer = HTMLElement,
  BaseElement extends RendererableContainer | HydrateableContainer = Container,
>(
  render: (initialProps: Props) => Result,
  options?: RenderHookOptions<Props, Q, Container, BaseElement> | undefined,
): RenderHookResult<Result, Props>

/**
 * Unmounts React trees that were mounted with render.
 *
 * The synchronous teardown (unmount + container removal) happens before the
 * returned promise settles. The returned promise additionally waits for any
 * in-flight async wrapper chain and restores the global configuration to the
 * RTL defaults. If the awaited chain rejects, the promise rejects with the
 * original error.
 */
export function cleanup(): Promise<void>

/**
 * Restore the global RTL/DOM Testing Library configuration to the defaults
 * captured when RTL was initialized (including the built-in wrappers). Also
 * clears registered config clients and the async-chain tracker.
 */
export function resetConfig(): Config

/**
 * Restore the global configuration to the captured RTL baseline without
 * resetting the async-chain tracker.
 */
export function restoreConfigBaseline(): Config

/**
 * Capture the current effective configuration as the restore baseline.
 * Intended for framework wiring; `cleanup` already restores the baseline
 * captured at module initialization.
 */
export function captureConfigBaseline(): {
  dtl: Record<string, unknown>
  rtl: {reactStrictMode: boolean}
}

/**
 * Simply calls React.act(cb)
 * If that's not available (older version of react) then it
 * simply calls the deprecated version which is ReactTestUtils.act(cb)
 */
// IfAny<typeof reactAct, reactDeprecatedAct, reactAct> from https://stackoverflow.com/a/61626123/3406963
export const act: 0 extends 1 & typeof reactAct
  ? typeof reactDeprecatedAct
  : typeof reactAct

/* -------------------------------------------------------------------------- */
/* Configuration snapshots, async-chain tracking and migration                 */
/* -------------------------------------------------------------------------- */

export const CONFIG_SCHEMA_VERSION: 2
export const LEGACY_CONFIG_SCHEMA_VERSION: 1
export const SUPPORTED_CONFIG_VERSIONS: readonly number[]

export const CONFIG_PATH: {
  readonly LEGACY_ACT: 'sync-act'
  readonly ASYNC_WRAPPER: 'async-wrapper'
}

export const DEGRADATION_REASON: {
  readonly UNKNOWN_CONFIG_VERSION: 'unknown-config-version'
  readonly UNKNOWN_CLIENT_VERSION: 'unknown-client-version'
  readonly INVALID_SNAPSHOT: 'invalid-snapshot'
  readonly UNSAFE_CONVERSION: 'unsafe-conversion'
  readonly INVALID_CLIENT: 'invalid-client'
}

export class ConfigMigrationError extends Error {
  code?: string
  version?: number
  constructor(
    message: string,
    options?: {code?: string; version?: number; cause?: unknown},
  )
}

export interface ConfigClientEntry {
  key: string
  kind: string
  version: number
  client: unknown
  id?: string
  supported?: boolean
}

export interface ConfigSnapshot {
  schemaVersion: number
  version: number
  id: string
  createdAt: number
  source: string
  path: string
  config: Readonly<Partial<Config>>
  clients: readonly ConfigClientEntry[]
  renderSequence?: number
}

export interface ConfigValidationError {
  code: string
  message: string
  path?: string
  version?: number
}

export interface ConfigValidationResult {
  valid: boolean
  errors: ConfigValidationError[]
}

export type ConfigMigrationInputResult =
  | {status: 'ready'; snapshot: ConfigSnapshot}
  | {status: 'degraded'; reason: string; errors: ConfigValidationError[]}

export interface ConfigCommitResult {
  status: 'committed' | 'degraded'
  snapshot: ConfigSnapshot | null
  reason?: string
  errors?: ConfigValidationError[]
}

export interface ConfigMigrationState {
  mode: 'idle' | 'committed' | 'degraded'
  defaultPath: string | null
  schemaVersion: number | null
  degradation: {
    reason: string
    at: number
    errors: ConfigValidationError[]
  } | null
  canRollback: boolean
  historySize: number
  clients: ConfigClientEntry[]
}

export function trackAsyncWork<T>(work: T): T | Promise<T>

export function createTrackedWrapper<T extends (...args: any[]) => unknown>(
  wrapper: T,
): T

export function getPendingAsyncWorkCount(): number
export function consumeAsyncChain(): Promise<unknown>
export function waitForAsyncChain(): Promise<unknown>
export function resetAsyncChain(): void

export function registerConfigClient(
  key: string,
  descriptorOrClient: unknown,
): ConfigClientEntry
export function getConfigClient(key: string): ConfigClientEntry | undefined
export function listConfigClients(): ConfigClientEntry[]
export function getConfigClients(): ConfigClientEntry[]
export function unregisterConfigClient(key: string): boolean
export function clearConfigClients(): void
export function convertConfigClient(
  entry: ConfigClientEntry,
  targetVersion?: number,
): ConfigClientEntry

export function createConfigSnapshot(
  config?: Partial<Config>,
  options?: {
    source?: string
    path?: string
    now?: number
    clients?: ConfigClientEntry[]
  },
): ConfigSnapshot

export function validateConfigSnapshot(
  snapshot: unknown,
): ConfigValidationResult
export function migrateConfigInput(input: unknown): ConfigMigrationInputResult

export function recordRenderSnapshot(snapshot: ConfigSnapshot): ConfigSnapshot
export function getRenderSnapshots(): ConfigSnapshot[]
export function getLatestRenderSnapshot(): ConfigSnapshot | undefined
export function clearRenderSnapshots(): void

export interface ConfigMigrationManagerOptions {
  fallbackSnapshot?: ConfigSnapshot | null
  publisher?: (snapshot: ConfigSnapshot) => void
  getConfig?: () => Config
}

export class ConfigMigrationManager {
  constructor(options?: ConfigMigrationManagerOptions)
  setFallbackSnapshot(snapshot: ConfigSnapshot): this
  setPublisher(publisher: (snapshot: ConfigSnapshot) => void): this
  setConfigGetter(getConfig: () => Config): this
  subscribe(
    listener: (event: {
      type: string
      snapshot?: ConfigSnapshot
      reason?: string
      errors?: ConfigValidationError[]
    }) => void,
  ): () => void
  getActiveSnapshot(): ConfigSnapshot | null
  getState(): ConfigMigrationState
  validate(snapshot: unknown): ConfigValidationResult
  migrate(input: unknown): ConfigMigrationInputResult
  commit(snapshot: ConfigSnapshot): ConfigCommitResult
  migrateAndCommit(input: unknown): ConfigCommitResult
  rollback():
    | {status: 'rolled-back'; snapshot: ConfigSnapshot}
    | {status: 'no-rollback'}
    | ConfigCommitResult
  switchPath(path: string, config?: Partial<Config>): ConfigCommitResult
  reset(): void
}

export function createConfigMigrationManager(
  options?: ConfigMigrationManagerOptions,
): ConfigMigrationManager

export const configMigration: ConfigMigrationManager

export function migrateConfig(input: unknown): ConfigMigrationInputResult
export function commitConfigSnapshot(
  snapshot: ConfigSnapshot,
): ConfigCommitResult
export function migrateAndCommitConfig(input: unknown): ConfigCommitResult
export function rollbackConfig():
  | {status: 'rolled-back'; snapshot: ConfigSnapshot}
  | {status: 'no-rollback'}
  | ConfigCommitResult
export function switchConfigPath(
  path: string,
  config?: Partial<Config>,
): ConfigCommitResult
export function getConfigMigrationState(): ConfigMigrationState
