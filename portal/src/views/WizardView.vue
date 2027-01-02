<!-- Beta test version v1.3.0 -->
<!--
  WizardView — route `/wizard` (plain layout, no AppShell). Thin wrapper that
  renders <WizardShell>, which owns all wizard state and API calls.
  Reached on first run and from Settings → "Re-run setup wizard".
-->
<template>
  <WizardShell />
</template>

<script setup lang="ts">
import WizardShell from '@/components/wizard/WizardShell.vue'
</script>
