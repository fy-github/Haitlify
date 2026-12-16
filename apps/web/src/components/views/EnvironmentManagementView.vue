<template>
  <section class="environment-page" data-testid="environment-management-page">
    <header class="environment-page__head">
      <div>
        <h1>环境配置</h1>
        <p>API 与 Web 运行环境集中管理；执行准备页选择环境，这里维护环境本身。</p>
      </div>
      <div class="environment-page__actions">
        <div class="environment-kind-switch" role="group" aria-label="环境类别" data-testid="environment-kind-switch">
          <button
            type="button"
            :aria-pressed="kind === 'api'"
            @click="emit('update:kind', 'api')"
          >API 环境</button>
          <button
            type="button"
            :aria-pressed="kind === 'web'"
            @click="emit('update:kind', 'web')"
          >Web 环境</button>
        </div>
        <button
          type="button"
          class="environment-page__back"
          data-testid="environment-back-to-preparation"
          @click="emit('back', kind)"
        >返回{{ kind === 'web' ? 'Web' : 'API' }}执行准备</button>
      </div>
    </header>

    <div class="environment-page__body">
      <aside class="environment-page__directory">
        <div class="environment-page__directory-head">
          <strong>环境目录</strong>
          <span>{{ filteredEnvironments.length }} / {{ environments.length }}</span>
        </div>
        <input
          v-model="search"
          class="environment-page__search"
          type="search"
          aria-label="搜索环境"
          placeholder="搜索环境名称或地址"
          data-testid="environment-search"
        />
        <div class="environment-page__directory-list" role="list">
          <button
            v-for="environment in filteredEnvironments"
            :key="environment.id"
            type="button"
            role="listitem"
            class="environment-page__directory-item"
            :class="{ active: environment.id === activeEnvironmentId }"
            :data-testid="'environment-directory-item'"
            :data-environment-id="environment.id"
            @click="emit('select', environment.id)"
          >
            <span>{{ environment.name }}</span>
            <code>{{ environment.baseUrl || '未配置 Base URL' }}</code>
          </button>
          <p
            v-if="filteredEnvironments.length === 0"
            class="environment-page__directory-empty"
            data-testid="environment-directory-empty"
          >没有匹配的环境，请调整搜索词。</p>
        </div>
        <slot name="directory-actions" />
      </aside>

      <div class="environment-page__editor" data-testid="environment-page-editor">
        <slot />
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

const props = defineProps<{
  kind: 'api' | 'web'
  environments: readonly { id: string; name: string; baseUrl?: string }[]
  activeEnvironmentId?: string
}>()

const emit = defineEmits<{
  'update:kind': ['api' | 'web']
  select: [string]
  back: ['api' | 'web']
}>()

const search = ref('')

const filteredEnvironments = computed(() => {
  const keyword = search.value.trim().toLowerCase()
  if (!keyword) return props.environments
  return props.environments.filter((environment) =>
    environment.name.toLowerCase().includes(keyword)
    || (environment.baseUrl || '').toLowerCase().includes(keyword)
  )
})
</script>

<style scoped>
/* 环境配置独立页：与 API / Web 自动化共享执行模块的统一页头、留白与控件语言（仅本页作用域） */
:global(.workspace.is-environment-management) {
  display: block;
  overflow-y: auto;
  overflow-x: hidden;
  background: var(--surface-page, #f2f7f5);
}

.environment-page {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px 24px 24px;
}

.environment-page__head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
  flex-wrap: wrap;
}

.environment-page__head h1 {
  margin: 0;
  color: #222936;
  font-size: 24px;
  font-weight: 600;
  letter-spacing: -0.6px;
  line-height: 1.35;
}

.environment-page__head p {
  margin: 4px 0 0;
  max-width: 660px;
  font-size: 12px;
  line-height: 1.6;
  color: #6c7480;
}

.environment-page__actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-wrap: wrap;
}

.environment-kind-switch {
  display: inline-flex;
  padding: 3px;
  gap: 2px;
  border-radius: 20px;
  background: #eef3f1;
}

.environment-kind-switch button {
  min-height: 30px;
  padding: 6px 14px;
  border: 0;
  border-radius: 20px;
  background: transparent;
  color: #3f5a50;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;
}

.environment-kind-switch button[aria-pressed='true'] {
  background: #fff;
  color: #222936;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
}

.environment-kind-switch button:focus-visible {
  outline: 2px solid var(--brand-primary, #0f766e);
  outline-offset: 1px;
}

.environment-page__back {
  min-height: 34px;
  padding: 8px 14px;
  border: 1px solid #e5ece8;
  border-radius: 20px;
  background: #f4f7f6;
  color: #3f5a50;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
  box-shadow: none;
  cursor: pointer;
}

.environment-page__back:hover,
.environment-page__back:focus-visible {
  background: #f4f7f6;
  border-color: #e5ece8;
  color: #3f5a50;
  box-shadow: none;
  outline: none;
  filter: brightness(0.96);
}

.environment-page__body {
  display: grid;
  grid-template-columns: minmax(210px, 240px) minmax(0, 1fr);
  gap: 14px;
  align-items: start;
}

.environment-page__directory {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
  border: 1px solid #e2eeea;
  border-radius: 12px;
  background: #fff;
  box-shadow: var(--shadow-xs, 0 1px 2px rgba(15, 23, 42, 0.04));
}

.environment-page__directory-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  font-size: 11px;
  color: #8a9890;
}

.environment-page__directory-head strong {
  font-size: 13px;
  font-weight: 600;
  color: #222936;
}

.environment-page__search {
  min-height: 34px;
  padding: 7px 10px;
  border: 1px solid #e2eeea;
  border-radius: 10px;
  background: #fff;
  font-size: 12px;
  color: #222936;
}

.environment-page__search:focus {
  outline: 0;
  border-color: var(--brand-primary, #0f766e);
  box-shadow: 0 0 0 3px var(--brand-primary-focus, rgba(15, 118, 110, 0.28));
}

.environment-page__directory-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 420px;
  overflow-y: auto;
  padding: 2px;
}

.environment-page__directory-item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 12px;
  border: 1px solid #eef3f1;
  border-radius: 10px;
  background: #f9fcfb;
  text-align: left;
  font-size: 12px;
  color: #222936;
  cursor: pointer;
}

.environment-page__directory-item:hover {
  background: #f4f7f6;
}

.environment-page__directory-item:focus-visible {
  outline: 2px solid var(--brand-primary, #0f766e);
  outline-offset: 1px;
}

.environment-page .environment-page__directory .environment-page__directory-item.active {
  border-color: #cfe3da;
  background: var(--brand-primary-subtle, #eef8f6);
  color: var(--brand-primary-active, #115e59);
  box-shadow: none;
}

.environment-page__directory-item code {
  font-size: 10px;
  color: #6c7480;
  word-break: break-all;
}

.environment-page__directory-empty {
  margin: 0;
  font-size: 11px;
  color: #6c7480;
}

.environment-page :deep(.environment-page__directory-actions > .el-button) {
  min-height: 34px;
  padding: 8px 14px;
  border: 1px solid #e5ece8;
  border-radius: 20px;
  background: #f4f7f6;
  color: #3f5a50;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
  box-shadow: none;
}

.environment-page :deep(.environment-page__directory-actions > .el-button--primary) {
  background: #54d9b5;
  color: #153d32;
  border-color: #42c5a3;
  box-shadow: none;
}

.environment-page__editor {
  min-width: 0;
}

.environment-page :deep(.environment-editor) {
  gap: 16px;
  padding: 18px 20px;
  border: 1px solid #e2eeea;
  border-radius: 12px;
  background: #fff;
  box-shadow: var(--shadow-xs, 0 1px 2px rgba(15, 23, 42, 0.04));
}

.environment-page :deep(.environment-section) {
  gap: 12px;
  padding: 0 0 16px;
  border: 0;
  border-bottom: 1px solid #eef3f1;
  border-radius: 0;
  background: transparent;
}

.environment-page :deep(.environment-section:last-of-type) {
  padding-bottom: 0;
  border-bottom: 0;
}

.environment-page :deep(.environment-section__head strong) {
  color: #222936;
  font-size: 14px;
  font-weight: 600;
}

.environment-page :deep(.environment-section__head span) {
  color: #8a9890;
  font-size: 11px;
}

@media (max-width: 900px) {
  .environment-page__body {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }

  .environment-page__directory-list {
    max-height: 160px;
  }
}

@media (max-width: 640px) {
  .environment-page {
    padding: 14px 14px 18px;
    gap: 12px;
  }

  .environment-page__head {
    gap: 12px;
  }

  .environment-page__head h1 {
    font-size: 22px;
  }

  .environment-page__actions {
    width: 100%;
    justify-content: flex-start;
  }

  .environment-kind-switch {
    flex: 1 1 auto;
  }

  .environment-kind-switch button {
    flex: 1 1 auto;
    min-height: 34px;
  }

  .environment-page__back {
    flex: 1 1 auto;
    min-height: 36px;
  }

  .environment-page__directory {
    padding: 12px 14px;
  }

  .environment-page :deep(.environment-page__directory-actions) {
    flex-direction: row;
    gap: 8px;
  }

  .environment-page :deep(.environment-page__directory-actions > .el-button) {
    flex: 1 1 0;
    min-width: 0;
    margin-left: 0;
    min-height: 40px;
    padding: 7px 10px;
    font-size: 10px;
  }

  .environment-page :deep(.environment-editor) {
    gap: 14px;
    padding: 14px;
  }
}

</style>
