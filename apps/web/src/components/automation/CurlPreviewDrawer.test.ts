// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import ElementPlus from 'element-plus'
import CurlPreviewDrawer from './CurlPreviewDrawer.vue'

it('switches between request fields without changing the text sent to copy', async () => {
  const copyCurl = vi.fn(async () => {})
  const model = {
    curlVisible: true, copyCurl, curlText: 'curl https://example.test/orders',
    executableRequest: {
      url: 'https://example.test/orders', method: 'GET',
      expectedStatus: 200, assertions: [], headers: { Accept: 'application/json' }
    }
  }
  const wrapper = mount(CurlPreviewDrawer, { props: { model }, global: { plugins: [ElementPlus] } })
  try {
    await flushPromises()
    const tabs = wrapper.findAll('.xp-sections button')
    expect(wrapper.get('pre').text()).toBe(model.curlText)
    await tabs[1].trigger('click')
    expect(wrapper.get('pre').text()).toContain('application/json')
    await tabs[2].trigger('click')
    expect(wrapper.get('.xp-empty').text()).toContain('没有请求体')
    await wrapper.get('.xp-footer button').trigger('click')
    expect(copyCurl).toHaveBeenCalledOnce()
    await tabs[0].trigger('click')
    expect(wrapper.get('pre').text()).toBe(model.curlText)
  } finally {
    wrapper.unmount()
  }
})
