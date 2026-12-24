<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { AuthUser } from '../../domain/authRepository'
import type { AssistantWorkspace } from '../../ui/useAssistantWorkspace'
import AssistantChatView from '../views/AssistantChatView.vue'

const props = withDefaults(defineProps<{
  user?: AuthUser | null
  workspace: AssistantWorkspace
  width?: number
  minWidth?: number
  maxWidth?: number
  resizable?: boolean
}>(), { width: 400, minWidth: 320, maxWidth: 560, resizable: false })
const emit = defineEmits<{ close: []; 'update:width': [value: number] }>()

const clampWidth = (value: number) => Math.min(props.maxWidth, Math.max(props.minWidth, Math.round(value)))
const resizeTo = (value: number) => emit('update:width', clampWidth(value))

let stopDrag: (() => void) | null = null
const stopResize = () => { stopDrag?.(); stopDrag = null }
const startResize = (event: PointerEvent) => {
  if (!props.resizable || (typeof event.button === 'number' && event.button !== 0)) return
  event.preventDefault()
  stopResize()
  const startX = event.clientX
  const startWidth = props.width
  const target = event.currentTarget as HTMLElement | null
  const drawer = target?.closest?.('.el-drawer') as HTMLElement | null
  drawer?.classList.add('is-resizing')
  try { target?.setPointerCapture?.(event.pointerId) } catch { /* synthetic pointer events have no capture */ }
  const move = (moveEvent: PointerEvent) => resizeTo(startWidth + (startX - moveEvent.clientX))
  const up = () => stopResize()
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
  stopDrag = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    drawer?.classList.remove('is-resizing')
  }
}
const onResizeKeydown = (event: KeyboardEvent) => {
  const step = event.shiftKey ? 48 : 16
  if (event.key === 'ArrowLeft') { event.preventDefault(); resizeTo(props.width + step) }
  else if (event.key === 'ArrowRight') { event.preventDefault(); resizeTo(props.width - step) }
  else if (event.key === 'Home') { event.preventDefault(); resizeTo(props.minWidth) }
  else if (event.key === 'End') { event.preventDefault(); resizeTo(props.maxWidth) }
  else if (event.key === 'Enter') { event.preventDefault(); resizeTo(400) }
}
const resetWidth = () => { if (props.resizable) resizeTo(400) }
const panel = ref<HTMLElement>()
const expanded = ref(false)
let observer: ResizeObserver | undefined
onMounted(() => {
  const drawer = panel.value?.closest<HTMLElement>('.studio-assistant-drawer')
  const canvas = document.querySelector('.studio-app-shell__canvas')
  if (!drawer || !canvas || typeof ResizeObserver === 'undefined') return
  const align = () => {
    const bounds = canvas.getBoundingClientRect()
    drawer.style.top = bounds.top + 'px'
    drawer.style.height = bounds.height + 'px'
  }
  observer = new ResizeObserver(align)
  observer.observe(canvas)
  align()
})
onBeforeUnmount(() => { stopResize(); observer?.disconnect() })
</script>

<template>
  <aside ref="panel" class="assistant-panel" :class="{ expanded }" data-testid="assistant-panel" role="complementary" aria-label="AI 助手面板">
    <div
      v-if="resizable && !expanded"
      class="assistant-panel__resizer"
      role="separator"
      aria-orientation="vertical"
      aria-label="调整AI 助手宽度"
      :aria-valuemin="minWidth"
      :aria-valuemax="maxWidth"
      :aria-valuenow="width"
      :aria-valuetext="`${width} 像素`"
      tabindex="0"
      title="拖动或使用左右方向键调整宽度（Shift 加速，Home/End 到边界）"
      @pointerdown="startResize"
      @keydown="onResizeKeydown"
      @dblclick="resetWidth"
    >
      <span class="assistant-panel__grip" aria-hidden="true" />
    </div>
    <AssistantChatView :user="user" :workspace="workspace" variant="panel" :expanded="expanded" closable @expand="expanded = !expanded" @close="emit('close')" />
  </aside>
</template>

<style scoped>
.assistant-panel {
  box-sizing: border-box;
  border-top: 1px solid #e9edf2;
  border-left: 1px solid #e6ebee;
  position: relative;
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

/* The separator sits inside the left edge so the docked grid can resize without clipping the hit area. */
.assistant-panel__resizer {
  position: absolute;
  z-index: 3;
  top: 0;
  bottom: 0;
  left: 0;
  width: 10px;
  cursor: col-resize;
  touch-action: none;
  outline: none;
}

.assistant-panel__resizer::before {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 2px;
  content: '';
  background: transparent;
  transition: background-color var(--motion-fast) var(--ease-standard);
}

.assistant-panel__grip {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 4px;
  height: 34px;
  transform: translate(-50%, -50%);
  border-radius: 999px;
  background: var(--border-strong);
  opacity: .65;
  pointer-events: none;
  transition: background-color var(--motion-fast) var(--ease-standard), opacity var(--motion-fast) var(--ease-standard);
}

.assistant-panel__resizer:hover::before,
.assistant-panel__resizer:focus-visible::before {
  background: var(--brand-primary);
}

.assistant-panel__resizer:hover .assistant-panel__grip,
.assistant-panel__resizer:focus-visible .assistant-panel__grip {
  background: var(--brand-primary);
  opacity: 1;
}

.assistant-panel__resizer:focus-visible {
  box-shadow: inset 2px 0 0 var(--brand-primary);
}

@media (pointer: coarse) {
  .assistant-panel__resizer { width: 16px; }
}

:global(.studio-assistant-drawer.is-resizing) {
  transition: none !important;
}
@media (prefers-reduced-motion: no-preference) {
  .assistant-panel { animation: reveal-panel .18s ease-out; }
}
@keyframes reveal-panel { from { transform: translateX(16px); opacity: 0; } }
</style>
