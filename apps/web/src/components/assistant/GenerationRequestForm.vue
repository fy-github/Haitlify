<script setup lang="ts">
import type { GenerationRequestForm } from '../../ui/useGenerationRequest'

defineProps<{ form: GenerationRequestForm }>()
</script>

<template>
  <section class="generation" data-testid="generation-request-form" aria-label="生成 Web 用例">
    <form @submit.prevent="form.submit">
      <label>需求引用 <input v-model="form.fields.requirementRef" name="requirementRef" required maxlength="512" :disabled="form.busy.value || form.unknown.value" /></label>
      <label>需求原文 <textarea v-model="form.fields.requirementText" name="requirementText" rows="4" required maxlength="65536" :disabled="form.busy.value || form.unknown.value" /></label>
      <label>目标 URL <input v-model="form.fields.targetUrl" name="targetUrl" type="url" required maxlength="2048" placeholder="https://example.com/" :disabled="form.busy.value || form.unknown.value" /></label>
      <label>目标版本 <input v-model="form.fields.targetRevision" name="targetRevision" required maxlength="128" :disabled="form.busy.value || form.unknown.value" /></label>
      <div class="actions">
        <button type="submit" :disabled="!form.canSubmit.value">
          {{ form.receipt.value ? '已受理' : form.busy.value ? '正在核对…' : '提交需求' }}
        </button>
        <button v-if="form.unknown.value" type="button" :disabled="form.busy.value" @click="form.refresh">回读核对</button>
        <button v-else-if="form.receipt.value" type="button" :disabled="form.busy.value" @click="form.refresh">刷新进度</button>
        <button v-if="form.receipt.value" type="button" :disabled="form.busy.value" @click="form.clearDisplay">清除回执，另建需求</button>
      </div>
    </form>
    <p v-if="form.contextError.value" class="error" role="alert">{{ form.contextError.value }}</p>
    <p v-if="form.error.value" class="error" role="alert">{{ form.error.value }}</p>
    <p v-if="form.receipt.value" role="status" data-testid="generation-receipt">
      <span>{{ form.receipt.value.state }}</span>
      <small>{{ form.receipt.value.generationId }} · {{ form.receipt.value.targetRevision }}</small>
    </p>
  </section>
</template>

<style scoped>
.generation { min-width: 0; padding: 10px 0 0; color: var(--text-primary); }
.generation *, .generation *::before { box-sizing: border-box; }
label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; margin-bottom: 8px; min-width: 0; }
input, textarea { min-width: 0; width: 100%; font: inherit; padding: 8px 10px; border: 1px solid var(--border-default); border-radius: 8px; background: var(--surface-raised); color: var(--text-primary); }
textarea { resize: vertical; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 4px 0 8px; }
button { font: inherit; font-size: 13px; padding: 7px 12px; border: 1px solid var(--border-default); border-radius: 10px; background: var(--surface-raised); color: inherit; cursor: pointer; }
button:disabled { opacity: .5; cursor: not-allowed; }
p { font-size: 12px; margin: 4px 0; overflow-wrap: anywhere; }
.error { color: var(--color-danger, #bd3947); }
small { display: block; color: var(--text-secondary); margin-top: 2px; }
</style>
