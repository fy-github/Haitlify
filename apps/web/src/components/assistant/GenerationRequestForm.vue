<script setup lang="ts">
import type { GenerationRequestForm } from '../../ui/useGenerationRequest'

defineProps<{ form: GenerationRequestForm }>()
</script>

<template>
  <section class="generation" data-testid="generation-request-form" aria-label="生成 Web 用例">
    <form @submit.prevent="form.submit">
      <label>需求引用 <input v-model="form.fields.requirementRef" name="requirementRef" required maxlength="512" :disabled="form.working.value || form.unknown.value" /></label>
      <label>需求原文 <textarea v-model="form.fields.requirementText" name="requirementText" rows="4" required maxlength="65536" :disabled="form.working.value || form.unknown.value" /></label>
      <label>目标 URL <input v-model="form.fields.targetUrl" name="targetUrl" type="url" required maxlength="2048" placeholder="https://example.com/" :disabled="form.working.value || form.unknown.value" /></label>
      <label>目标版本 <input v-model="form.fields.targetRevision" name="targetRevision" required maxlength="128" :disabled="form.working.value || form.unknown.value" /></label>
      <div class="actions">
        <button type="submit" :disabled="!form.canSubmit.value">
          {{ form.receipt.value ? '已受理' : form.busy.value ? '正在核对…' : '提交需求' }}
        </button>
        <button v-if="form.unknown.value" type="button" :disabled="form.working.value" @click="form.refresh">回读核对</button>
        <button v-else-if="form.receipt.value" type="button" :disabled="form.working.value" @click="form.refresh">刷新进度</button>
        <button v-if="form.receipt.value" type="button" :disabled="form.working.value" @click="form.clearDisplay">清除回执，另建需求</button>
      </div>
    </form>
    <p v-if="form.contextError.value" class="error" role="alert">{{ form.contextError.value }}</p>
    <p v-if="form.error.value" class="error" role="alert">{{ form.error.value }}</p>
    <p v-if="form.actionError.value" class="error" role="alert" data-testid="generation-action-error">{{ form.actionError.value }}</p>
    <p v-if="form.receipt.value" role="status" data-testid="generation-receipt">
      <span>{{ form.receipt.value.state }}</span>
      <small>{{ form.receipt.value.generationId }} · {{ form.receipt.value.targetRevision }}</small>
    </p>
    <div v-if="form.receipt.value?.state === 'READY'" class="draft-load">
      <button type="button" :disabled="form.working.value" @click="form.loadDraft">
        {{ form.draftBusy.value ? '正在读取草稿…' : '查看草稿' }}
      </button>
    </div>
    <section v-if="form.draft.value" class="draft" data-testid="generation-draft" aria-label="生成草稿">
      <header class="draft__header">
        <strong>{{ form.draft.value.spec.name }}</strong>
        <small>{{ form.draft.value.draftId }} · {{ form.draft.value.state }} · 修订 {{ form.draft.value.revision }}</small>
        <small>{{ form.draft.value.spec.id }} · {{ form.draft.value.spec.startUrl }}</small>
        <small>specDigest: {{ form.draft.value.specDigest }}</small>
      </header>
      <ol class="draft__steps">
        <li v-for="step in form.draft.value.spec.steps" :key="step.id">
          <code>{{ step.id }}</code>
          <strong>{{ step.action }}</strong>
          <span>{{ step.target }}</span>
          <span v-if="step.value">{{ step.value }}</span>
        </li>
      </ol>
      <div v-if="form.draft.value.state === 'DRAFT'" class="draft__actions">
        <label class="confirm-check">
          <input v-model="form.confirmationChecked.value" type="checkbox" data-testid="draft-confirm-checkbox" :disabled="form.working.value" />
          我已人工核对草稿步骤，确认用于生成 Runner JSON
        </label>
        <button type="button" :disabled="!form.canConfirm.value" @click="form.confirmDraft">
          {{ form.confirmBusy.value ? '正在确认…' : '确认草稿' }}
        </button>
      </div>
      <div v-else-if="form.draft.value.state === 'CONFIRMED'" class="draft__actions">
        <p role="status">已人工确认（确认人 {{ form.draft.value.confirmedBy }}）</p>
        <button type="button" :disabled="!form.canCompile.value" @click="form.compileDraft">
          {{ form.compileBusy.value ? '正在生成…' : '生成 Runner JSON' }}
        </button>
      </div>
      <p v-else class="draft__unavailable">当前草稿状态为 {{ form.draft.value.state }}，不可确认或生成 Runner JSON。</p>
    </section>
    <section v-if="form.compiled.value" class="runner" data-testid="generation-runner" aria-label="Runner JSON 预览">
      <header>
        <strong>Runner JSON 预览</strong>
        <small>{{ form.compiled.value.stepCount }} 步 · digest: {{ form.compiled.value.digest }}</small>
      </header>
      <pre data-testid="runner-json-preview">{{ form.compiled.value.payloadJson }}</pre>
      <button type="button" :disabled="form.working.value" @click="form.downloadCompiled">下载 Runner JSON</button>
    </section>
  </section>
</template>

<style scoped>
.generation { min-width: 0; padding: 10px 0 0; color: var(--text-primary); }
.generation *, .generation *::before { box-sizing: border-box; }
label { display: flex; flex-direction: column; gap: 6px; font-size: 13px; margin-bottom: 16px; min-width: 0; }
input, textarea { min-width: 0; width: 100%; font: inherit; padding: 8px 10px; border: 1px solid var(--border-default); border-radius: 8px; background: transparent; color: var(--text-primary); line-height: 1.6; }
input:focus, textarea:focus { outline: none; border-color: var(--border-strong); box-shadow: none; }
textarea { resize: vertical; min-height: 110px; }
button[type=submit] { background: var(--brand-primary); color: var(--brand-primary-contrast); border-color: transparent; }
button:enabled:hover { filter: brightness(.95); }
button:enabled:active { transform: scale(.97); }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin: 4px 0 8px; }
button { font: inherit; font-size: 13px; padding: 7px 12px; border: 1px solid var(--border-default); border-radius: 10px; background: var(--surface-raised); color: inherit; cursor: pointer; }
button:disabled { opacity: .5; cursor: not-allowed; }
p { font-size: 12px; margin: 4px 0; overflow-wrap: anywhere; }
.error { color: var(--color-danger, #bd3947); }
small { display: block; color: var(--text-secondary); margin-top: 2px; }
.draft-load { margin: 6px 0 8px; }
.draft, .runner { display: grid; gap: 8px; margin: 8px 0; padding: 10px; border: 1px solid var(--border-default); border-radius: 10px; background: transparent; min-width: 0; overflow-wrap: anywhere; }
.draft__steps { margin: 0; padding-left: 20px; font-size: 12px; display: grid; gap: 5px; }
.draft__steps li { overflow-wrap: anywhere; }
.draft__steps code { margin-right: 4px; }
.draft__steps span { margin-left: 4px; }
.draft__actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.confirm-check { flex-direction: row; align-items: center; gap: 6px; margin: 0; }
.confirm-check input { width: auto; }
.draft__unavailable { color: var(--text-secondary); }
.runner pre { margin: 0; padding: 8px; max-height: 260px; overflow: auto; font-size: 11px; border-radius: 8px; background: var(--surface-raised); border: 1px solid var(--border-subtle); white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
