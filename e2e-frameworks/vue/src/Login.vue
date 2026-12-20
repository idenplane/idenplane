<script setup lang="ts">
import { useAuth } from 'idenplane-vue';
import { useRoute } from 'vue-router';

const route = useRoute();
const { isAuthenticated, isLoading, login } = useAuth();

async function signIn() {
  const next = route.query.next;
  if (typeof next === 'string' && /^\/dashboard([?#]|$)/.test(next)) {
    sessionStorage.setItem('idenplane:next', next);
  } else {
    sessionStorage.removeItem('idenplane:next');
  }
  await login();
}
</script>

<template>
  <p v-if="isLoading">Checking session…</p>
  <RouterLink v-else-if="isAuthenticated" to="/dashboard">Dashboard</RouterLink>
  <template v-else>
    <p>Signed out</p>
    <button @click="signIn">Sign in</button>
  </template>
</template>
