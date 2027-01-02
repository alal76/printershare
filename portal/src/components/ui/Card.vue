<!-- Beta test version v1.3.0 -->
<template>
  <div
    class="bg-white rounded-2xl shadow-sm border border-gray-100"
    :class="[padding ? 'p-5' : '', $attrs.class]"
  >
    <slot></slot>
  </div>
</template>

<script setup lang="ts">
/**
 * White rounded card container. Prop `padding` (default true) adds inner
 * padding; default slot = content. No emits, no API calls.
 */
withDefaults(defineProps<{ padding?: boolean }>(), { padding: true })
</script>
