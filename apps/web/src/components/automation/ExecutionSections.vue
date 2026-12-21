<script setup lang="ts">
import { computed, ref } from 'vue'

const props = defineProps<{ labels: string[] }>()
const current = ref('')
const active = computed(() => props.labels.includes(current.value) ? current.value : props.labels[0])
</script>

<template>
  <nav class="xp-sections" aria-label="详情分组">
    <button v-for="label in labels" :key="label" type="button" :aria-pressed="active === label" @click="current = label">
      {{ label }}
    </button>
  </nav>
  <div class="xp-section-content"><slot :active="active" /></div>
</template>
