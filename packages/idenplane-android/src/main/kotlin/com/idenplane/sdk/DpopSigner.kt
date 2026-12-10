package com.idenplane.sdk

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.math.BigInteger
import java.net.URI
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

internal class DpopSigner(loadKey: () -> KeyPair) {
    private val key by lazy(loadKey)
    private val nonces = ConcurrentHashMap<Pair<String, Boolean>, String>()

    private val publicJwk by lazy {
        val point = (key.public as ECPublicKey).w
        // Required JWK members in RFC 7638 order.
        val x = coordinate(point.affineX).base64Url()
        val y = coordinate(point.affineY).base64Url()
        """{"crv":"P-256","kty":"EC","x":"$x","y":"$y"}"""
    }

    fun thumbprint(): String = PKCEHelper.generateCodeChallenge(publicJwk)

    fun proof(method: String, url: String, accessToken: String? = null, nonce: String? = null): String {
        val (origin, path) = target(url)
        val header = """{"typ":"dpop+jwt","alg":"ES256","jwk":$publicJwk}"""
        val claims = JSONObject()
            .put("jti", UUID.randomUUID().toString())
            .put("htm", method.uppercase(Locale.ROOT))
            .put("htu", origin + path)
            .put("iat", System.currentTimeMillis() / 1_000)
        if (accessToken != null) {
            claims.put("ath", PKCEHelper.generateCodeChallenge(accessToken))
        }
        val effectiveNonce = nonce ?: nonces[origin to (accessToken != null)]
        if (effectiveNonce != null) {
            claims.put("nonce", effectiveNonce)
        }
        val input = "${header.toByteArray().base64Url()}.${claims.toString().toByteArray().base64Url()}"
        val signature = Signature.getInstance("SHA256withECDSA").run {
            initSign(key.private)
            update(input.toByteArray(Charsets.US_ASCII))
            sign()
        }
        return "$input.${joseSignature(signature).base64Url()}"
    }

    fun rememberNonce(url: String, resource: Boolean, nonce: String) {
        nonces[target(url).first to resource] = nonce
    }

    companion object {
        private val nonceError = Regex("""(?:^|[,\s])error\s*=\s*(?:"use_dpop_nonce"|use_dpop_nonce)(?=\s*(?:,|$))""")

        fun asksForNonce(status: Int, body: String, challenge: String?, resource: Boolean): Boolean =
            if (resource) {
                status == 401 && challenge != null && nonceError.containsMatchIn(challenge)
            } else {
                status == 400 && runCatching { JSONObject(body).optString("error") }.getOrNull() == "use_dpop_nonce"
            }
    }

    private fun target(url: String): Pair<String, String> {
        val uri = URI(url)
        val scheme = uri.scheme?.lowercase(Locale.ROOT)
        val host = uri.host?.lowercase(Locale.ROOT)
        require((scheme == "http" || scheme == "https") && host != null) {
            "DPoP requires an absolute HTTP(S) URL"
        }
        val defaultPort = if (scheme == "https") 443 else 80
        val port = if (uri.port == -1 || uri.port == defaultPort) "" else ":${uri.port}"
        return "$scheme://$host$port" to URI(uri.toASCIIString()).rawPath.ifEmpty { "/" }
    }

    private fun coordinate(value: BigInteger): ByteArray {
        val bytes = value.toByteArray()
        val offset = if (bytes.size > 32) 1 else 0
        return ByteArray(32).also {
            bytes.copyInto(it, 32 - (bytes.size - offset), offset)
        }
    }

    // Android Keystore returns ASN.1 DER. ES256 uses fixed-width unsigned r || s.
    private fun joseSignature(der: ByteArray): ByteArray {
        check(der.size in 8..72 && der[0] == 0x30.toByte() && der[1].toInt() == der.size - 2)
        var offset = 2
        val jose = ByteArray(64)
        for (end in listOf(32, 64)) {
            check(offset + 2 <= der.size && der[offset++] == 0x02.toByte())
            val length = der[offset++].toInt()
            check(length in 1..33 && offset + length <= der.size)
            val padding = if (length == 33) 1 else 0
            der.copyInto(jose, end - length + padding, offset + padding, offset + length)
            offset += length
        }
        check(offset == der.size)
        return jose
    }

    private fun ByteArray.base64Url(): String =
        Base64.encodeToString(this, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
}

internal object AndroidDpopKeyStore {
    @Synchronized
    fun loadOrCreate(config: AuthConfig): KeyPair {
        val aliasInput = JSONObject()
            .put("issuer", config.serverUrl.trimEnd('/'))
            .put("realm", config.realm)
            .put("client_id", config.clientId)
            .toString()
        val digest = MessageDigest.getInstance("SHA-256").digest(aliasInput.toByteArray())
        val alias = "idenplane.dpop." + Base64.encodeToString(
            digest, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING,
        )
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val entry = store.getEntry(alias, null) as? KeyStore.PrivateKeyEntry
        if (entry != null) {
            return KeyPair(entry.certificate.publicKey, entry.privateKey)
        }
        return KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore").run {
            initialize(
                KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
                    .setDigests(KeyProperties.DIGEST_SHA256)
                    .build(),
            )
            generateKeyPair()
        }
    }
}
