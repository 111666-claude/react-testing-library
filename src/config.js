import {
  getConfig as getConfigDTL,
  configure as configureDTL,
} from '@testing-library/dom'
import {
  clearConfigClients,
  configMigration,
  createTrackedWrapper,
  resetAsyncChain,
} from './config-runtime'

let configForRTL = {
  reactStrictMode: false,
}

// The pristine configuration captured immediately after RTL installs its
// default wrappers. `cleanup` restores this so wrappers, scalar options and
// any keys added by a test cannot leak into the next test.
let configBaseline = null

function getConfig() {
  return {
    ...getConfigDTL(),
    ...configForRTL,
  }
}

function configure(newConfig) {
  if (typeof newConfig === 'function') {
    // Pass the existing config out to the provided function
    // and accept a delta in return
    newConfig = newConfig(getConfig())
  }

  const {
    reactStrictMode,
    asyncWrapper,
    eventWrapper,
    unstable_advanceTimersWrapper,
    ...configForDTL
  } = newConfig

  // Route wrapper overrides through the chain tracker so `cleanup` can wait
  // for async wrapper work. Already-tracked wrappers (e.g. replaying a
  // snapshot) are left untouched, which keeps snapshot restore idempotent.
  if (asyncWrapper !== undefined) {
    configForDTL.asyncWrapper = createTrackedWrapper(asyncWrapper)
  }
  if (eventWrapper !== undefined) {
    configForDTL.eventWrapper = createTrackedWrapper(eventWrapper)
  }
  if (unstable_advanceTimersWrapper !== undefined) {
    configForDTL.unstable_advanceTimersWrapper = createTrackedWrapper(
      unstable_advanceTimersWrapper,
    )
  }

  configureDTL(configForDTL)

  configForRTL = {
    ...configForRTL,
    reactStrictMode,
  }
}

/**
 * Capture the current effective configuration as the global default baseline.
 * Called once by `pure.js` right after the built-in wrappers are installed.
 *
 * @returns {{dtl: object, rtl: object}}
 */
function captureConfigBaseline() {
  configBaseline = {
    dtl: {...getConfigDTL()},
    rtl: {...configForRTL},
  }
  return configBaseline
}

/**
 * Restore the global configuration to the captured RTL defaults.
 *
 * Unlike a merge, this replaces the live DTL config in place so keys added by
 * tests (for example a custom `queryClient` config entry) are removed as well.
 *
 * @returns {object} The restored effective config.
 */
function restoreConfigBaseline() {
  /* istanbul ignore next -- baseline is captured at RTL module initialization before cleanup can run */
  if (configBaseline === null) {
    captureConfigBaseline()
  }

  const dtlConfig = getConfigDTL()
  for (const key of Object.keys(dtlConfig)) {
    delete dtlConfig[key]
  }
  Object.assign(dtlConfig, configBaseline.dtl)

  configForRTL = {...configBaseline.rtl}

  return getConfig()
}

/**
 * Full isolation reset: restore defaults and clear migration chain state.
 * Useful for test setup/teardown; `cleanup` performs the baseline restore as
 * part of its async teardown.
 */
function resetConfig() {
  resetAsyncChain()
  clearConfigClients()
  return restoreConfigBaseline()
}

// Wire the process-wide migration manager to the live config so committing a
// validated snapshot switches the global path at runtime and rollback can
// restore the previous one without a restart.
configMigration.setConfigGetter(getConfig)
configMigration.setPublisher(snapshot => {
  if (snapshot.config) {
    configure(snapshot.config)
  }
})

export {
  getConfig,
  configure,
  captureConfigBaseline,
  restoreConfigBaseline,
  resetConfig,
}
