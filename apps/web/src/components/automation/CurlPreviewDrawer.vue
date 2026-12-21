<script setup lang="ts">
import ExecutionPanel from './ExecutionPanel.vue'
import ExecutionSections from './ExecutionSections.vue'
import { Terminal } from '@lucide/vue'
import { toRefs } from 'vue'
import type { CurlPreviewDrawerModel } from '../../ui/curlPreviewModel'
import { Copy } from '@lucide/vue'
import type { ExecutableRequest } from '../../domain/apiExecution'
const props = defineProps<{ model: CurlPreviewDrawerModel }>()
const { curlVisible, copyCurl, executableRequest, curlText } = toRefs(props.model)

</script>

<template>
  <el-drawer v-model="curlVisible" class="curl-preview-drawer xp-drawer" :with-header="false" size="min(650px, 100vw)" title="可执行请求">
    <ExecutionPanel title="可执行请求" :icon="Terminal" @close="curlVisible = false">
      <template v-if="executableRequest">
        <div class="xp-meta">
          <strong>{{ executableRequest.method }}</strong>
          <span>预期 HTTP {{ executableRequest.expectedStatus }}</span>
        </div>
        <code class="xp-url">{{ executableRequest.url }}</code>
        <ExecutionSections v-if="curlVisible" v-slot="{ active }" :labels="['cURL', '请求头', '请求体']">
          <pre v-if="active === 'cURL'">{{ curlText }}</pre>
          <pre v-else-if="active === '请求头'">{{ JSON.stringify(executableRequest.headers, null, 2) }}</pre>
          <p v-else-if="executableRequest.body === undefined" class="xp-empty">该请求没有请求体。</p>
          <pre v-else>{{ JSON.stringify(executableRequest.body, null, 2) }}</pre>
        </ExecutionSections>
      </template>
      <p v-else class="xp-empty">暂无可执行请求。</p>
      <template #footer>
        <button type="button" class="xp-button primary" :disabled="!curlText" @click="copyCurl">
          <Copy :size="15" />复制 cURL
        </button>
      </template>
    </ExecutionPanel>
  </el-drawer>
</template>
