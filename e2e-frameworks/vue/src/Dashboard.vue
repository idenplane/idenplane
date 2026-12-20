<script setup lang="ts">
import { ref } from 'vue';
import { useAuth, useUser } from 'idenplane-vue';

const { user, logout } = useAuth();
const { user: profile, isLoading, refresh } = useUser();
const subject = ref('');

async function loadProfile() {
  subject.value = '';
  await refresh();
  subject.value = profile.value?.sub ?? 'Profile unavailable';
}
</script>

<template>
  <h1>Hello, {{ user?.preferred_username }}</h1>
  <button :disabled="isLoading" @click="loadProfile">Load profile</button>
  <output>{{ subject }}</output>
  <button @click="logout">Sign out</button>
</template>
