<template>
  <fieldset
    class="space-y-2"
    :disabled="disabled"
  >
    <legend class="text-xs font-medium text-gray-700 mb-1">
      After scanning
    </legend>
    <p
      v-if="disabled"
      class="text-xs text-gray-400"
    >
      OCR and clean-up need PDF output.
    </p>
    <label
      v-for="o in OPTIONS"
      :key="o.key"
      class="flex items-start gap-2 text-sm text-gray-700 cursor-pointer"
    >
      <input
        type="checkbox"
        class="mt-0.5 rounded border-gray-300"
        :checked="modelValue[o.key]"
        :disabled="disabled || !available(o.needs)"
        :data-testid="`proc-${o.key}`"
        @change="set(o.key, ($event.target as HTMLInputElement).checked)"
      />
      <span>
        {{ o.label }}
        <span class="block text-xs text-gray-400">
          {{ available(o.needs) ? o.hint : unavailableHint(o.needs) }}
        </span>
      </span>
    </label>
    <div
      v-if="modelValue.removeBlank && !disabled"
      class="pl-6"
    >
      <label
        for="blank-threshold"
        class="block text-xs text-gray-500 mb-1"
      >Blank if less than {{ modelValue.blankThreshold }}% of the page has ink</label>
      <input
        id="blank-threshold"
        type="range"
        min="0.01"
        max="1"
        step="0.01"
        class="w-full"
        :value="modelValue.blankThreshold"
        @input="setThreshold(($event.target as HTMLInputElement).value)"
      />
    </div>
  </fieldset>
</template>

<script setup lang="ts">
/**
 * Post-processing checkboxes shared by the manual scan form and the preset
 * editor: OCR (searchable PDF), auto-deskew, auto-rotate and blank-page
 * removal with its threshold. Options whose server tools are missing
 * (`GET /api/v1/scans/capabilities`) are disabled with a hint.
 *
 * Props: `modelValue` (ProcessingOptions), `disabled` (non-PDF output).
 * Emits: `update:modelValue` with a new object.
 */
import { onMounted } from 'vue'
import { useScanStore, type ProcessingOptions } from '@/stores/scan'

const props = withDefaults(defineProps<{ modelValue: ProcessingOptions; disabled?: boolean }>(), { disabled: false })
const emit = defineEmits<{ 'update:modelValue': [value: ProcessingOptions] }>()
const scanStore = useScanStore()

type Key = 'ocr' | 'deskew' | 'rotate' | 'removeBlank'
const OPTIONS: { key: Key; label: string; hint: string; needs: 'ocr' | 'blank' }[] = [
  { key: 'ocr',         label: 'Searchable PDF (OCR)',  hint: 'Adds a text layer so you can search and copy text.', needs: 'ocr' },
  { key: 'deskew',      label: 'Straighten pages',      hint: 'Fixes slightly crooked pages.', needs: 'ocr' },
  { key: 'rotate',      label: 'Auto-rotate pages',     hint: 'Turns upside-down or sideways pages.', needs: 'ocr' },
  { key: 'removeBlank', label: 'Remove blank pages',    hint: 'Drops empty pages (never the only page).', needs: 'blank' },
]

/** True unless capabilities are known and the tool is missing. */
function available(needs: 'ocr' | 'blank'): boolean {
  const caps = scanStore.capabilities
  return !caps || Boolean(caps[needs])
}

function unavailableHint(needs: 'ocr' | 'blank'): string {
  return needs === 'ocr'
    ? 'Not available: OCR tools are not installed on the server (see the scanning guide).'
    : 'Not available: qpdf / poppler-utils are not installed on the server.'
}

function set(key: Key, value: boolean) {
  emit('update:modelValue', { ...props.modelValue, [key]: value })
}

function setThreshold(v: string) {
  const n = Number(v)
  if (Number.isFinite(n) && n > 0) emit('update:modelValue', { ...props.modelValue, blankThreshold: n })
}

onMounted(() => { if (!scanStore.capabilities) void scanStore.fetchCapabilities() })
</script>
