<!-- Beta test version v1.3.0 -->
<!--
  SecurityView (/settings/security) — re-runs the wizard's Security step
  outside the first-run wizard, reached from Settings → Security.
-->
<template>
  <AppShell title="Security setup">
    <div class="max-w-2xl">
      <Card>
        <StepSecurity @applied="onApplied" />
      </Card>
    </div>
  </AppShell>
</template>

<script setup lang="ts">
import AppShell from '@/components/layout/AppShell.vue'
import Card from '@/components/ui/Card.vue'
import StepSecurity from '@/components/wizard/StepSecurity.vue'
import { useToastStore } from '@/stores/toast'

const toast = useToastStore()

/** Toast the outcome; StepSecurity already refreshed the auth store. */
function onApplied(r: { ok: boolean }) {
  if (r.ok) toast.success('Security settings applied')
  else toast.error('Security settings applied with problems', 'See the step list for details.')
}
</script>
