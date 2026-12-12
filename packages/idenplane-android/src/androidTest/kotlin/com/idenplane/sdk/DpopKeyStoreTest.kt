package com.idenplane.sdk

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class DpopKeyStoreTest {
    @Test
    fun keyIsNonExportableAndCanBeReloaded() {
        val config = AuthConfig("https://id.test", "dpop-test", "instrumentation", "com.example.app://callback")
        val key = AndroidDpopKeyStore.loadOrCreate(config)
        val reloaded = AndroidDpopKeyStore.loadOrCreate(config)

        assertNull(key.private.encoded)
        assertNull(reloaded.private.encoded)
        assertArrayEquals(key.public.encoded, reloaded.public.encoded)
        DpopSigner { reloaded }.proof("POST", "https://id.test/token")
    }
}
