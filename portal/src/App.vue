<!-- Beta test version v1.3.0 -->
<template>
  <RouterView />
  <ToastContainer />
</template>

<script setup lang="ts">
/**
 * Root component: renders the current route (`<RouterView>`) plus the
 * global `<ToastContainer>` so toasts from any store/view appear on every
 * page. No props, no emits, no API calls.
 */
import ToastContainer from '@/components/ui/ToastContainer.vue'
</script>
