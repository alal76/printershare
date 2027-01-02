<!-- Beta test version v1.3.0 -->
<!--
  Sidebar — side navigation. Full width with labels on desktop (lg+); with
  `rail` it is an icon-only column for tablets (md..lg) so content keeps
  its width. Links come from navLinks.ts. No API calls.
-->
<template>
  <nav
    class="flex-col flex-shrink-0 border-r border-gray-100 bg-white gap-0.5"
    :class="rail ? 'w-16 items-center py-4' : 'w-60 p-4'"
    aria-label="Main navigation"
    :data-testid="rail ? 'nav-rail' : 'nav-sidebar'"
  >
    <div
      class="flex items-center gap-2.5 mb-5"
      :class="rail ? 'justify-center' : 'px-3 py-2'"
    >
      <div class="w-8 h-8 rounded-xl bg-primary-600 flex items-center justify-center">
        <PrinterIcon class="w-4 h-4 text-white" />
      </div>
      <span
        v-if="!rail"
        class="font-semibold text-gray-900 text-sm"
      >PrinterShare</span>
    </div>

    <div class="space-y-0.5 flex-1">
      <RouterLink
        v-for="link in links"
        :key="link.to"
        :to="link.to"
        class="sidebar-link"
        :class="[{ active: isActivePath(route.path, link.to) }, rail ? 'justify-center !px-0 w-11 h-11' : '']"
        :title="rail ? link.label : undefined"
        :aria-label="rail ? link.label : undefined"
      >
        <component
          :is="link.icon"
          class="w-4 h-4 flex-shrink-0"
        />
        <span v-if="!rail">{{ link.label }}</span>
      </RouterLink>
    </div>
  </nav>
</template>

<script setup lang="ts">
import { useRoute } from 'vue-router'
import { PrinterIcon } from 'lucide-vue-next'
import { primaryLinks, secondaryLinks, isActivePath } from './navLinks'

withDefaults(defineProps<{ rail?: boolean }>(), { rail: false })

const route = useRoute()
const links = [...primaryLinks, ...secondaryLinks]
</script>
