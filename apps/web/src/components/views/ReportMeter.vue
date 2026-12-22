<script setup lang="ts">
import { reportPassRate, type countReportResults } from '../../domain/reportView'
defineProps<{ totals: ReturnType<typeof countReportResults> }>()
</script>

<template>
  <div class="q-rate" :title="`通过 ${totals.passed} · 失败 ${totals.failed} · 错误 ${totals.error}`">
    {{ reportPassRate(totals) }}
    <span class="q-meter" aria-hidden="true">
      <i v-if="totals.passed" :style="{ flex: totals.passed }" />
      <i v-if="totals.failed" class="failed" :style="{ flex: totals.failed }" />
      <i v-if="totals.error" class="error" :style="{ flex: totals.error }" />
    </span>
  </div>
</template>
