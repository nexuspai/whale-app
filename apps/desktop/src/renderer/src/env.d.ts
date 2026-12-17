import type { WhaleBridge } from '../../preload/index'

declare global {
  interface Window {
    whale: WhaleBridge
  }
}

export {}
