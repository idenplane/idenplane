import Foundation
import Security

/// Secure token storage backed by the iOS Keychain.
///
/// Tokens are stored under a service name derived from the realm and client ID,
/// so multiple Idenplane realms can coexist without key collisions.
final class TokenStorage: @unchecked Sendable {

    // MARK: - Keys

    private let servicePrefix: String

    init(realm: String, clientId: String) {
        self.servicePrefix = "com.idenplane.sdk.\(realm).\(clientId)"
    }

    // MARK: - Stored Keys

    private enum Key: String, CaseIterable {
        case accessToken  = "access_token"
        case refreshToken = "refresh_token"
        case idToken      = "id_token"
        case pkceVerifier = "pkce_verifier"
        case authState    = "auth_state"
        case authNonce    = "auth_nonce"
    }

    // MARK: - Convenience accessors

    var accessToken: String? {
        get { read(key: .accessToken) }
        set {
            if let newValue { write(newValue, key: .accessToken) } else { delete(key: .accessToken) }
        }
    }

    var refreshToken: String? {
        get { read(key: .refreshToken) }
        set {
            if let newValue { write(newValue, key: .refreshToken) } else { delete(key: .refreshToken) }
        }
    }

    var idToken: String? {
        get { read(key: .idToken) }
        set {
            if let newValue { write(newValue, key: .idToken) } else { delete(key: .idToken) }
        }
    }

    var pkceVerifier: String? {
        get { read(key: .pkceVerifier) }
        set {
            if let newValue { write(newValue, key: .pkceVerifier) } else { delete(key: .pkceVerifier) }
        }
    }

    var authState: String? {
        get { read(key: .authState) }
        set {
            if let newValue { write(newValue, key: .authState) } else { delete(key: .authState) }
        }
    }

    var authNonce: String? {
        get { read(key: .authNonce) }
        set {
            if let newValue { write(newValue, key: .authNonce) } else { delete(key: .authNonce) }
        }
    }

    // MARK: - Bulk operations

    func clearPendingLogin() {
        pkceVerifier = nil
        authState = nil
        authNonce = nil
    }

    /// Store a full token response.
    func store(_ tokens: TokenResponse) {
        accessToken  = tokens.accessToken
        refreshToken = tokens.refreshToken
        idToken      = tokens.idToken
    }

    /// Remove all stored tokens and pending login data.
    func clear() {
        Key.allCases.forEach { delete(key: $0) }
    }

    // MARK: - Keychain primitives

    private func serviceName(for key: Key) -> String {
        "\(servicePrefix).\(key.rawValue)"
    }

    @discardableResult
    private func write(_ value: String, key: Key) -> Bool {
        guard let data = value.data(using: .utf8) else { return false }

        let service = serviceName(for: key)

        // Delete existing item first so we can add a fresh one
        delete(key: key)

        let query: [String: Any] = [
            kSecClass as String:            kSecClassGenericPassword,
            kSecAttrService as String:      service,
            kSecAttrAccessible as String:   kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String:        data,
        ]

        let status = SecItemAdd(query as CFDictionary, nil)
        return status == errSecSuccess
    }

    private func read(key: Key) -> String? {
        let service = serviceName(for: key)

        let query: [String: Any] = [
            kSecClass as String:       kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecReturnData as String:  true,
            kSecMatchLimit as String:  kSecMatchLimitOne,
        ]

        var result: AnyObject?
        let status = SecItemCopyMatching(query as CFDictionary, &result)

        guard status == errSecSuccess,
              let data = result as? Data,
              let string = String(data: data, encoding: .utf8)
        else { return nil }

        return string
    }

    @discardableResult
    private func delete(key: Key) -> Bool {
        let service = serviceName(for: key)

        let query: [String: Any] = [
            kSecClass as String:       kSecClassGenericPassword,
            kSecAttrService as String: service,
        ]

        let status = SecItemDelete(query as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}

