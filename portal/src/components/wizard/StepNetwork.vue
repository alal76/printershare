<!-- Beta test version v1.3.0 -->
<!--
  StepNetwork — wizard step 5 ("Network Options"). Only the HTTPS port
  (NGINX_HTTPS_PORT, default 443) is set here; allowed client networks
  (ALLOWED_NETWORKS) moved to the next step, StepSecurity.
  No API calls. Props: config. Emits: update:config, valid (always true).
-->
<template>
  <div class="space-y-4">
    <h3 class="font-semibold text-gray-900">
      Network Options
    </h3>
    <p class="text-sm text-gray-500">
      Configure the HTTPS port. Allowed client networks are set in the Security step.
    </p>
    <div class="space-y-3">
      <div>
        <label
          for="https-port"
          class="block text-xs font-medium text-gray-700 mb-1"
        >HTTPS Port</label>
        <input
          id="https-port"
          v-model="httpsPort"
          type="number"
          min="1024"
          max="65535"
          class="w-full rounded-xl border-gray-200 text-sm focus:ring-primary-500 focus:border-primary-500"
          @input="update"
        />
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'

const props = defineProps<{ config: Record<string, string> }>()
const emit  = defineEmits<{
  (e: 'update:config', v: Record<string, string>): void
  (e: 'valid', v: boolean): void
}>()

const httpsPort   = ref(props.config.NGINX_HTTPS_PORT  || '443')

function update() {
  emit('update:config', { ...props.config, NGINX_HTTPS_PORT: httpsPort.value })
  emit('valid', true)
}
onMounted(update)
</script>
