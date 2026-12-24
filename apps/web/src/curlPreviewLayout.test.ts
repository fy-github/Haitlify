// @ts-expect-error Test-only Node API is outside the browser type set.
import { readFileSync } from 'node:fs'
import { parse } from '@vue/compiler-sfc'
import { describe, expect, it } from 'vitest'
declare const process: { cwd: () => string }

// Source contract supplements (does not replace) real-App browser geometry.
const source = readFileSync(`${process.cwd()}/src/components/automation/CurlPreviewDrawer.vue`, 'utf8')
const template = parse(source).descriptor.template!.content

describe('cURL preview drawer responsive width', () => {
  it('keeps a single viewport-bounded dialog, keyboard resizer and mobile full width', () => {
    expect(template.match(/class="curl-preview-drawer"/g)).toHaveLength(1)
    expect(template).toContain('v-if="model.curlVisible"')
    expect(template).toContain('role="separator"')
    expect(template).toContain('@keydown.left.prevent')
    expect(source).toContain('max-width: 100vw')
    expect(source).toMatch(/@media \(max-width:720px\)[\s\S]*width: 100vw/)
  })
})
