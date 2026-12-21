<script setup lang="ts">
defineProps<{ visible: boolean; inline?: boolean }>()
defineEmits<{ 'update:visible': [boolean] }>()
</script>

<template>
  <template v-if="inline">
    <slot v-if="visible" />
  </template>
  <el-dialog
    v-else
    :model-value="visible"
    title="Session 状态"
    width="min(720px, calc(100vw - 24px))"
    :close-on-click-modal="false"
    :teleported="false"
    @update:model-value="$emit('update:visible', $event)"
  >
    <slot />
  </el-dialog>
</template>
