<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { passRate, type overviewWindow } from '../../domain/projectOverview'

const props = defineProps<{ days: ReturnType<typeof overviewWindow>['days'] }>()
const countMode = ref(false)
const hover = ref<number>()
watch([() => props.days, countMode], () => { hover.value = undefined })
const values = computed(() => props.days.map(d => countMode.value ? d.total : d.total ? d.passed * 100 / d.total : null))
const max = computed(() => countMode.value ? Math.max(4, Math.ceil(Math.max(...values.value.map(n => n ?? 0)) / 4) * 4) : 100)
const min = computed(() => countMode.value ? 0 : Math.min(90, ...values.value.map(n => n === null ? 100 : Math.floor(n / 10) * 10)))
const ticks = computed(() => Array.from({ length: 5 }, (_, i) => min.value + (max.value - min.value) * i / 4))
const x = (i: number) => i * 100 / (props.days.length - 1)
const y = (v: number) => (max.value - v) * 100 / (max.value - min.value)
const path = computed(() => values.value.map((v, i) =>
  v === null ? '' : `${values.value[i - 1] == null ? 'M' : 'L'}${x(i)} ${y(v)}`).join(' '))
const labelStep = computed(() => Math.ceil((props.days.length - 1) / 7))
const showDate = (i: number) => i === props.days.length - 1 ||
  (i % labelStep.value === 0 && props.days.length - 1 - i >= labelStep.value)
const label = (i: number) => {
  const day = props.days[i]
  return `${day.label} · 通过 ${day.passed} / ${day.total} · ${passRate(day.passed, day.total)}`
}
</script>

<template>
  <section class="ov-card ov-trend">
    <div class="ov-cap">
      <h2>质量趋势</h2>
      <div class="ov-seg" role="group" aria-label="趋势指标">
        <button :aria-pressed="!countMode" @click="countMode = false">通过率</button>
        <button :aria-pressed="countMode" @click="countMode = true">执行量</button>
      </div>
    </div>
    <div v-if="days.some(day => day.total)" class="ov-plot" @pointerleave="hover = undefined">
      <div v-for="tick in ticks" :key="tick" class="ov-tick" :style="{ top: y(tick) + '%' }">
        <span>{{ tick }}{{ countMode ? '' : '%' }}</span>
      </div>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <path :d="path" stroke="#16967c" stroke-width="2" fill="none" stroke-linejoin="round" vector-effect="non-scaling-stroke" />
      </svg>
      <template v-for="(day, i) in days" :key="day.start">
        <span v-if="showDate(i)" class="ov-date" :class="{ minor: i !== days.length - 1 && (i / labelStep) % 2 }" :style="{ left: x(i) + '%' }">{{ day.label }}</span>
        <button class="ov-hit" :aria-label="label(i)" :class="{ current: hover === i }"
          :style="{ left: x(i) + '%', width: 100 / (days.length - 1) + '%' }"
          @pointerenter="hover = i" @focus="hover = i" @blur="hover = undefined" @click="hover = i">
          <i v-if="values[i] !== null" :style="{ top: y(values[i] ?? 0) + '%' }" />
        </button>
      </template>
      <div v-if="hover !== undefined && days[hover]" class="ov-tip" :style="{ left: x(hover) + '%' }"
        :class="{ right: x(hover) > 50 }">{{ days[hover].label }} · {{ countMode ? days[hover].total + ' 次执行' : passRate(days[hover].passed, days[hover].total) }}<br>
        通过 {{ days[hover].passed }} / {{ days[hover].total }}
      </div>
    </div>
    <p v-else class="ov-empty">所选时段暂无执行记录</p>
  </section>
</template>

<style scoped>
.ov-trend { container-type: inline-size; }
.ov-plot { position: relative; height: clamp(132px, 18vh, 230px); margin: 17px 34px 37px 58px; font-size: 11px; color: #677585; }
.ov-plot svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.ov-tick { position: absolute; width: 100%; border-top: 1px dashed #e4ebef; }
.ov-tick span { position: absolute; right: calc(100% + 9px); transform: translateY(-52%); }
.ov-date { position: absolute; top: calc(100% + 11px); transform: translateX(-50%); }
.ov-plot .ov-hit { position: absolute; top: 0; height: 100%; transform: translateX(-50%); padding: 0; border: 0; background: transparent; cursor: crosshair; }
.ov-hit:first-of-type { clip-path: inset(-10px 0 -10px 35%); }
.ov-hit:last-of-type { clip-path: inset(-10px 35% -10px 0); }
.ov-hit i { position: absolute; left: 50%; transform: translate(-50%, -50%); width: 7px; height: 7px; border-radius: 50%; background: white; border: 2px solid #16967c; }
.ov-hit.current::before { content: ''; position: absolute; inset: 0 0 0 50%; border-left: 1px dashed #7ca89e; }
.ov-hit.current i { width: 10px; height: 10px; }
.ov-tip { position: absolute; top: 5px; transform: translateX(9px); padding: 8px 11px; color: white; background: #26343c; font-size: 12px; white-space: nowrap; pointer-events: none; border-radius: 8px; }
.ov-tip.right { transform: translateX(calc(-100% - 9px)); }
@container (max-width: 465px) { .ov-date.minor { display: none; } .ov-plot { margin-inline: 50px 26px; } }
</style>
