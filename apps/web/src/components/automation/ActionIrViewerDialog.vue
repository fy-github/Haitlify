<script setup lang="ts">
import ActionIrContent from './ActionIrContent.vue'
import type { WebAutomationActionIR, WebAutomationStep } from '../../domain/webAutomationCase'

defineProps<{
  visible: boolean
  title?: string
  actions?: WebAutomationActionIR[]
  steps?: WebAutomationStep[]
}>()
const emit = defineEmits<{ 'update:visible': [boolean] }>()

</script>

<template>
  <el-dialog
    :model-value="visible"
    :title="title || 'Action IR / 用例步骤'"
    width="min(920px, 94vw)"
    :close-on-click-modal="false"
    :teleported="false"
    @update:model-value="(value: boolean) => emit('update:visible', value)"
  >
    <ActionIrContent :actions="actions" :steps="steps" />
  </el-dialog>
</template>
