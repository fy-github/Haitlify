// Node 26 exposes an unbacked localStorage slot. Vitest's jsdom adapter can
// consequently leave Web Storage undefined. Create a real jsdom Storage object
// when that happens so Storage.prototype spies and the app use the same contract.
import { JSDOM } from 'jsdom'

if (typeof globalThis.localStorage === 'undefined' || typeof globalThis.sessionStorage === 'undefined') {
  const storageWindow = new JSDOM('', { url: 'http://localhost/' }).window
  Object.defineProperty(globalThis, 'Storage', { configurable: true, value: storageWindow.Storage })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storageWindow.localStorage })
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storageWindow.sessionStorage })
}
