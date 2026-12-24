// @vitest-environment jsdom
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { buildCurlCommand, type ExecutableRequest } from '../../domain/apiExecution'
import CurlPreviewDrawer from './CurlPreviewDrawer.vue'

function render() {
  const executableRequest: ExecutableRequest = {
    url: 'https://example.test/orders?token=sample-query&tag=one&tag=two', method: 'GET',
    expectedStatus: 200, assertions: [], headers: { Accept: 'application/json', Authorization: 'Bearer sample-auth' }
  }
  const copyCurl = vi.fn(async (_value: string) => {})
  const model = reactive({ curlVisible: true, copyCurl, curlText: buildCurlCommand(executableRequest), executableRequest })
  const wrapper = mount(CurlPreviewDrawer, { props: { model }, global: { stubs: { teleport: true } } })
  return { wrapper, model, copyCurl }
}

describe('request preview drawer', () => {
  it('keeps the primary action redacted across all tabs, even after revealing the original', async () => {
    const { wrapper, copyCurl, model } = render()
    try {
      await flushPromises()
      const tabs = wrapper.findAll('nav button')
      expect(wrapper.html()).not.toContain('sample-')
      await tabs[1].trigger('click')
      expect(wrapper.get('.pairs').text()).toContain('application/json')
      await tabs[2].trigger('click')
      expect(wrapper.findAll('.pair:not(.head)')).toHaveLength(3)
      await tabs[3].trigger('click')
      expect(wrapper.get('.empty').text()).toContain('没有请求体')
      await wrapper.get('.privacy').trigger('click')
      await wrapper.get('.confirm .primary').trigger('click')
      await tabs[0].trigger('click')
      expect(wrapper.get('.lines').text()).toContain('sample-auth')
      await wrapper.get('.split button').trigger('click')
      expect(copyCurl.mock.calls[0][0]).not.toContain('sample-')
      model.curlVisible = false
      await flushPromises()
      model.curlVisible = true
      await flushPromises()
      expect(wrapper.html()).not.toContain('sample-auth')
    } finally { wrapper.unmount() }
  })
  it('only copies the original command when explicitly confirmed', async () => {
    const { wrapper, model, copyCurl } = render()
    try {
      await flushPromises()
      for (const confirm of [false, true]) {
        await wrapper.get('[aria-label="更多复制方式"]').trigger('click')
        await wrapper.findAll('.menu button')[1].trigger('click')
        expect(copyCurl).not.toHaveBeenCalled()
        await wrapper.get(confirm ? '.confirm .primary' : '.confirm .border').trigger('click')
      }
      expect(copyCurl).toHaveBeenCalledWith(model.curlText)
      expect(copyCurl).toHaveBeenCalledTimes(1)
    } finally { wrapper.unmount() }
  })
  it('offers a masked fallback on clipboard rejection', async () => {
    const { wrapper, copyCurl } = render()
    try {
      copyCurl.mockRejectedValueOnce(new Error('blocked'))
      await wrapper.get('.split button').trigger('click')
      await flushPromises()
      expect(wrapper.get<HTMLTextAreaElement>('.fallback').element.value).toContain('curl -X GET')
      expect(wrapper.get<HTMLTextAreaElement>('.fallback').element.value).not.toContain('sample-')
    } finally { wrapper.unmount() }
  })
})
