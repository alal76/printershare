<!-- Beta test version v1.3.0 -->
<!--
  QrCode — renders `value` as an SVG QR code (uqr's encoder; the modules are
  drawn as one <path>, no v-html). Props: value (text/URL), size (px,
  default 160), label (accessible name).
-->
<template>
  <svg
    :width="size"
    :height="size"
    :viewBox="`0 0 ${matrix.size} ${matrix.size}`"
    role="img"
    :aria-label="label || `QR code for ${value}`"
    shape-rendering="crispEdges"
    class="bg-white"
    data-testid="qr-code"
  >
    <rect
      :width="matrix.size"
      :height="matrix.size"
      fill="#fff"
    />
    <path
      :d="path"
      fill="#000"
    />
  </svg>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { encode } from 'uqr'

const props = withDefaults(defineProps<{ value: string; size?: number; label?: string }>(), { size: 160, label: '' })

/** QR module matrix with a 2-module quiet zone. */
const matrix = computed(() => encode(props.value, { border: 2, ecc: 'M' }))

/** One path with a 1x1 square per dark module (compact, crisp when scaled). */
const path = computed(() => {
  const parts: string[] = []
  matrix.value.data.forEach((row, y) => {
    row.forEach((dark, x) => { if (dark) parts.push(`M${x} ${y}h1v1h-1z`) })
  })
  return parts.join('')
})
</script>
