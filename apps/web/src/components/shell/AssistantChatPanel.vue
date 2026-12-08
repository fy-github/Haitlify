<script setup lang="ts">
import { X } from '@lucide/vue'
import type { AuthUser } from '../../domain/authRepository'
import type { AssistantWorkspace } from '../../ui/useAssistantWorkspace'
import AssistantChatView from '../views/AssistantChatView.vue'

defineProps<{ user?: AuthUser | null; workspace: AssistantWorkspace }>()
const emit = defineEmits<{ close: [] }>()
</script>

<template>
  <aside class="assistant-panel" data-testid="assistant-panel" role="complementary" aria-label="项目助手面板">
    <header class="assistant-panel__header">
      <div class="assistant-panel__heading">
        <span class="assistant-panel__eyebrow">HAITLIFY · ASSISTANT</span>
        <strong>项目助手</strong>
      </div>
      <button type="button" class="assistant-panel__close" aria-label="收起项目助手" title="收起项目助手" @click="emit('close')">
        <X :size="16" aria-hidden="true" />
      </button>
    </header>
    <p class="assistant-panel__note" role="note">收起面板只会隐藏界面，不会取消已提交的后端处理。</p>
    <AssistantChatView :user="user" :workspace="workspace" variant="panel" />
  </aside>
</template>

<style scoped>
.assistant-panel {
  display: flex;
  height: 100%;
  min-width: 0;
  min-height: 0;
  flex-direction: column;
  overflow: hidden;
  color: var(--text-primary);
  background: var(--surface-panel);
}

.assistant-panel *,
.assistant-panel *::before {
  box-sizing: border-box;
}

.assistant-panel__header {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 14px 8px;
}

.assistant-panel__heading {
  display: grid;
  min-width: 0;
  gap: 3px;
}

.assistant-panel__eyebrow {
  color: var(--text-secondary);
  font-size: 10px;
  letter-spacing: .12em;
}

.assistant-panel__heading strong {
  font-size: 15px;
  font-weight: 650;
}

.assistant-panel__close {
  display: inline-grid;
  width: 30px;
  height: 30px;
  flex: 0 0 30px;
  padding: 0;
  place-items: center;
  color: var(--text-secondary);
  background: transparent;
  border: 1px solid var(--border-default);
  border-radius: 50%;
  cursor: pointer;
}

.assistant-panel__close:hover {
  color: var(--brand-primary);
  background: var(--surface-subtle);
}

.assistant-panel__close:focus-visible {
  outline: 2px solid var(--brand-primary-focus, #5965da);
  outline-offset: 2px;
}

.assistant-panel__note {
  flex: 0 0 auto;
  margin: 0 14px 8px;
  padding: 7px 9px;
  color: var(--text-secondary);
  background: var(--surface-subtle);
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  font-size: 11px;
  line-height: 1.5;
}
</style>
