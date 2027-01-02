<!-- Beta test version v1.3.0 -->
<!--
  AppShell — layout for every signed-in view.
    phone  (< md, 768px):   bottom bar + "More" sheet
    tablet (md..lg):        icon rail on the left
    desktop (lg+, 1024px):  full sidebar
  Prop: `title` (forwarded to the top bar). Default slot = page content.
-->
<template>
  <div class="flex h-screen overflow-hidden bg-gray-50">
    <Sidebar class="hidden lg:flex" />
    <Sidebar
      rail
      class="hidden md:flex lg:hidden"
    />

    <div class="flex flex-col flex-1 min-w-0 overflow-hidden">
      <TopBar :title="title" />
      <main class="flex-1 overflow-y-auto overflow-x-hidden px-4 pt-6 pb-24 md:pb-6 lg:px-8">
        <slot></slot>
      </main>
    </div>
  </div>

  <BottomNav class="md:hidden" />
</template>

<script setup lang="ts">
import Sidebar   from '@/components/layout/Sidebar.vue'
import TopBar    from '@/components/layout/TopBar.vue'
import BottomNav from '@/components/layout/BottomNav.vue'

defineProps<{ title?: string }>()
</script>
