import CryptoKit
import Foundation
import Security

@MainActor
final class DpopSigner {
    private let loadKey: () throws -> DpopSigningKey
    private var key: DpopSigningKey?
    private var tokenNonces: [String: String] = [:]
    private var resourceNonces: [String: String] = [:]

    init(loadKey: @escaping () throws -> DpopSigningKey) {
        self.loadKey = loadKey
    }

    func thumbprint() throws -> String {
        let jwk = publicJwk(for: try signingKey())
        let canonical = try JSONSerialization.data(withJSONObject: jwk, options: .sortedKeys)
        return Data(SHA256.hash(data: canonical)).base64URLEncodedString()
    }

    func proof(method: String, url: URL, accessToken: String? = nil, nonce: String? = nil) throws -> String {
        let (origin, htu) = try target(url)
        let key = try signingKey()
        let header: [String: Any] = ["typ": "dpop+jwt", "alg": "ES256", "jwk": publicJwk(for: key)]
        var claims: [String: Any] = [
            "jti": UUID().uuidString,
            "htm": method.uppercased(),
            "htu": htu,
            "iat": Int(Date().timeIntervalSince1970),
        ]
        if let accessToken {
            claims["ath"] = Data(SHA256.hash(data: Data(accessToken.utf8))).base64URLEncodedString()
        }
        if let nonce = nonce ?? (accessToken == nil ? tokenNonces[origin] : resourceNonces[origin]) {
            claims["nonce"] = nonce
        }
        let encodedHeader = try JSONSerialization.data(withJSONObject: header).base64URLEncodedString()
        let encodedClaims = try JSONSerialization.data(withJSONObject: claims).base64URLEncodedString()
        let input = "\(encodedHeader).\(encodedClaims)"
        let signature = try key.signature(for: Data(input.utf8))
        return "\(input).\(signature.rawRepresentation.base64URLEncodedString())"
    }

    func send(
        _ request: URLRequest, using session: URLSession, accessToken: String? = nil
    ) async throws -> (Data, URLResponse) {
        guard let url = request.url else {
            throw IdenplaneError.serverError("DPoP requires an absolute HTTP(S) URL")
        }
        let (origin, _) = try target(url)
        let resource = accessToken != nil

        func sendOnce(nonce: String? = nil) async throws -> (Data, URLResponse, String?) {
            var signed = request
            signed.setValue(
                try proof(method: request.httpMethod ?? "GET", url: url, accessToken: accessToken, nonce: nonce),
                forHTTPHeaderField: "DPoP"
            )
            if let accessToken {
                signed.setValue("DPoP \(accessToken)", forHTTPHeaderField: "Authorization")
            }
            let (data, response) = try await session.data(for: signed, delegate: NoDpopRedirects())
            let responseNonce = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "DPoP-Nonce")
            guard let responseNonce, !responseNonce.isEmpty, !responseNonce.contains(",") else {
                return (data, response, nil)
            }
            if resource {
                resourceNonces[origin] = responseNonce
            } else {
                tokenNonces[origin] = responseNonce
            }
            return (data, response, responseNonce)
        }

        let (data, response, nonce) = try await sendOnce()
        if let nonce, let http = response as? HTTPURLResponse,
           asksForNonce(http, data: data, resource: resource) {
            let (retryData, retryResponse, _) = try await sendOnce(nonce: nonce)
            return (retryData, retryResponse)
        }
        return (data, response)
    }

    private func asksForNonce(_ response: HTTPURLResponse, data: Data, resource: Bool) -> Bool {
        if resource {
            let pattern = #"(?:^|[,\s])error\s*=\s*(?:"use_dpop_nonce"|use_dpop_nonce)(?=\s*(?:,|$))"#
            return response.statusCode == 401
                && response.value(forHTTPHeaderField: "WWW-Authenticate")?
                    .range(of: pattern, options: .regularExpression) != nil
        }
        guard response.statusCode == 400,
              let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            return false
        }
        return body["error"] as? String == "use_dpop_nonce"
    }

    private func signingKey() throws -> DpopSigningKey {
        if let key { return key }
        let loaded = try loadKey()
        key = loaded
        return loaded
    }

    private func publicJwk(for key: DpopSigningKey) -> [String: String] {
        // CryptoKit uses SEC 1 uncompressed point encoding: 0x04 || x || y.
        let point = key.publicKey.x963Representation
        return [
            "crv": "P-256",
            "kty": "EC",
            "x": Data(point[1..<33]).base64URLEncodedString(),
            "y": Data(point[33..<65]).base64URLEncodedString(),
        ]
    }

    private func target(_ url: URL) throws -> (origin: String, htu: String) {
        guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: true),
              let scheme = parts.scheme?.lowercased(), scheme == "https" || scheme == "http",
              let host = parts.percentEncodedHost, !host.isEmpty else {
            throw IdenplaneError.serverError("DPoP requires an absolute HTTP(S) URL")
        }
        let path = parts.percentEncodedPath
        parts.scheme = scheme
        parts.percentEncodedHost = host.lowercased()
        if parts.port == (scheme == "https" ? 443 : 80) { parts.port = nil }
        parts.user = nil
        parts.password = nil
        parts.path = ""
        parts.query = nil
        parts.fragment = nil
        guard let origin = parts.url?.absoluteString else {
            throw IdenplaneError.serverError("Invalid DPoP target URL")
        }
        return (origin, origin + (path.isEmpty ? "/" : path))
    }
}

enum DpopSigningKey {
    case enclave(SecureEnclave.P256.Signing.PrivateKey)
    case software(P256.Signing.PrivateKey)

    var publicKey: P256.Signing.PublicKey {
        switch self {
        case .enclave(let key): return key.publicKey
        case .software(let key): return key.publicKey
        }
    }

    func signature(for input: Data) throws -> P256.Signing.ECDSASignature {
        switch self {
        case .enclave(let key): return try key.signature(for: input)
        case .software(let key): return try key.signature(for: input)
        }
    }
}

enum KeychainDpopKeyStore {
    static func query(for config: AuthConfig) throws -> [String: Any] {
        let identity = [config.serverUrl.absoluteString, config.realm, config.clientId]
        let scope = Data(SHA256.hash(data: try JSONEncoder().encode(identity))).base64URLEncodedString()
        return [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.idenplane.sdk.dpop",
            kSecAttrAccount as String: scope,
        ]
    }

    static func loadOrCreate(config: AuthConfig) throws -> DpopSigningKey {
        let query = try self.query(for: config)

        func load() throws -> DpopSigningKey? {
            var lookup = query
            lookup[kSecReturnData as String] = true
            lookup[kSecMatchLimit as String] = kSecMatchLimitOne
            var result: CFTypeRef?
            let status = SecItemCopyMatching(lookup as CFDictionary, &result)
            if status == errSecItemNotFound { return nil }
            guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
            guard let data = result as? Data else { throw IdenplaneError.serverError("Invalid DPoP key in Keychain") }
            switch data.first {
            case 1:
                return .enclave(try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: Data(data.dropFirst())))
            case 2:
                return .software(try P256.Signing.PrivateKey(rawRepresentation: Data(data.dropFirst())))
            default:
                throw IdenplaneError.serverError("Invalid DPoP key in Keychain")
            }
        }

        if let existing = try load() { return existing }

        let key: DpopSigningKey
        let representation: Data
        if SecureEnclave.isAvailable {
            guard let access = SecAccessControlCreateWithFlags(
                nil, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, .privateKeyUsage, nil
            ) else {
                throw IdenplaneError.serverError("Unable to configure Secure Enclave access")
            }
            let privateKey = try SecureEnclave.P256.Signing.PrivateKey(compactRepresentable: false, accessControl: access)
            key = .enclave(privateKey)
            // The Enclave representation is a wrapped key that only this Enclave can use.
            representation = Data([1]) + privateKey.dataRepresentation
        } else {
            let privateKey = P256.Signing.PrivateKey()
            key = .software(privateKey)
            representation = Data([2]) + privateKey.rawRepresentation
        }

        var item = query
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        item[kSecValueData as String] = representation
        let status = SecItemAdd(item as CFDictionary, nil)
        if status == errSecDuplicateItem, let existing = try load() { return existing }
        guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
        return key
    }
}

private final class NoDpopRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

