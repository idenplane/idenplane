<script setup lang="ts">
import { watchEffect } from 'vue';
import { useAuth } from 'idenplane-vue';
import { useRouter } from 'vue-router';

const router = useRouter();
const { isAuthenticated, isLoading } = useAuth();

// The plugin owns the code exchange. Navigate once its shared startup finishes.
watchEffect(() => {
  if (!isLoading.value && isAuthenticated.value) {
    const next = sessionStorage.getItem('idenplane:next');
    sessionStorage.removeItem('idenplane:next');
    void router.replace(next ?? '/dashboard');
  }
});
</script>

<template>
  <p v-if="isLoading">Signing you in…</p>
  <RouterLink v-else-if="!isAuthenticated" to="/login">Try signing in again</RouterLink>
</template>
