import { ApiThreadRunnerPlatform } from './apiPlatform'
import { createLocalPlatform } from './localPlatform'
import type { ThreadRunnerPlatform } from './types'

export type RuntimePlatformMode = 'local' | 'api'

export interface RuntimePlatformSelection {
  mode: RuntimePlatformMode
  platform: ThreadRunnerPlatform
}

export function selectRuntimePlatformMode(
  hostname: string,
  isDevelopment: boolean,
  forceApi = false,
): RuntimePlatformMode {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '')
  const loopback = normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1'
  return isDevelopment && loopback && !forceApi ? 'local' : 'api'
}

export function createRuntimePlatform(): RuntimePlatformSelection {
  const params = new URLSearchParams(window.location.search)
  const mode = selectRuntimePlatformMode(window.location.hostname, import.meta.env.DEV, params.has('api'))
  return {
    mode,
    platform: mode === 'local' ? createLocalPlatform() : new ApiThreadRunnerPlatform('/api'),
  }
}
