<script setup lang="ts">
import type { Component } from 'vue'
import { X } from '@lucide/vue'
import './execution-panel.css'

defineProps<{ title: string; icon: Component; closeTestId?: string }>()
defineEmits<{ close: [] }>()
</script>

<template>
  <div class="xp-shell">
    <header class="xp-heading">
      <span class="xp-mark"><component :is="icon" :size="18" aria-hidden="true" /></span>
      <h2>{{ title }}</h2>
      <button class="xp-close el-drawer__close-btn" type="button" :data-testid="closeTestId" :aria-label="`关闭${title}`" @click="$emit('close')">
        <X :size="18" aria-hidden="true" />
      </button>
    </header>
    <div class="xp-body"><slot /></div>
    <footer v-if="$slots.footer" class="xp-footer"><slot name="footer" /></footer>
  </div>
</template>
