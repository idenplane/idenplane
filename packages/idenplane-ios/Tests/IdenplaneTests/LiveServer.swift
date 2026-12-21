import Foundation
import XCTest

/// Only the admin API and the pages normally visited by the browser.
struct LiveServer: Sendable {
    let baseURL: URL
    let session: URLSession
    private let adminKey: String

    init() throws {
        let env = ProcessInfo.processInfo.environment
        guard let address = env["IDENPLANE_LIVE_URL"], !address.isEmpty,
              let key = env["IDENPLANE_LIVE_ADMIN_KEY"], !key.isEmpty else {
            throw XCTSkip("Set IDENPLANE_LIVE_URL and IDENPLANE_LIVE_ADMIN_KEY to run live tests")
        }
        baseURL = try XCTUnwrap(URL(string: address))
        adminKey = key
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.httpCookieStorage = nil
        config.urlCache = nil
        session = URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }

    @discardableResult
    func admin(_ method: String, _ path: String, _ body: [String: Any]? = nil) async throws -> Data {
        var request = URLRequest(url: baseURL.appendingPathComponent("admin/realms" + path))
        request.httpMethod = method
        request.setValue(adminKey, forHTTPHeaderField: "x-admin-api-key")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, _) = try await send(request)
        return data
    }

    func redirect(_ request: URLRequest, to expected: String) async throws -> URL {
        let (_, response) = try await send(request, expecting: 302)
        let location = try XCTUnwrap(response.value(forHTTPHeaderField: "Location"))
        let target = try XCTUnwrap(URL(string: location, relativeTo: response.url)?.absoluteURL)
        try checkEndpoint(target, expected: expected)
        return target
    }

    func checkEndpoint(_ url: URL, expected: String) throws {
        var endpoint = try XCTUnwrap(URLComponents(url: url, resolvingAgainstBaseURL: false))
        endpoint.query = nil
        guard endpoint.string == expected else {
            throw LiveError.unexpectedRedirect(expected: expected, receivedPath: url.path)
        }
    }

    func signIn(
        at authorization: URL, issuer: URL, redirectURI: String, username: String, password: String
    ) async throws -> URL {
        let login = issuer.appendingPathComponent("login")
        let page = try await redirect(URLRequest(url: authorization), to: login.absoluteString)
        let (data, response) = try await send(URLRequest(url: page), expecting: 200)
        let html = String(decoding: data, as: UTF8.self)
        var fields = try loginFields(html, login: login)
        for item in URLComponents(url: authorization, resolvingAgainstBaseURL: false)?.queryItems ?? [] {
            XCTAssertEqual(fields[item.name], item.value, "Hosted field \(item.name)")
        }

        // URLSession won't send a Secure cookie over localhost HTTP. Only replay
        // the server's double-submit cookie to this realm's checked form action.
        let csrf = try XCTUnwrap(fields["_csrf"])
        let setCookie = try XCTUnwrap(response.value(forHTTPHeaderField: "Set-Cookie"))
        let cookies = setCookie.split { $0 == ";" || $0 == "," }
            .map { String($0).trimmingCharacters(in: .whitespaces) }
        let cookie = "XSRF-TOKEN-\(issuer.lastPathComponent)=\(csrf)"
        guard !csrf.isEmpty, cookies.contains(cookie) else { throw LiveError.missingCSRFCookie }

        fields["username"] = username
        fields["password"] = password
        var form = URLComponents()
        form.queryItems = fields.map { URLQueryItem(name: $0.key, value: $0.value) }
        let encoded = try XCTUnwrap(form.percentEncodedQuery).replacingOccurrences(of: "+", with: "%2B")
        var request = URLRequest(url: login)
        request.httpMethod = "POST"
        request.setValue(cookie, forHTTPHeaderField: "Cookie")
        request.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data(encoded.utf8)
        return try await redirect(request, to: redirectURI)
    }

    private func send(_ request: URLRequest, expecting status: Int? = nil) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await session.data(for: request)
        let http = try XCTUnwrap(response as? HTTPURLResponse)
        let accepted = status.map { http.statusCode == $0 } ?? (200..<300).contains(http.statusCode)
        guard accepted else {
            throw LiveError.http(request.httpMethod ?? "GET", request.url?.path ?? "", http.statusCode)
        }
        return (data, http)
    }

    // The hosted Handlebars template uses quoted attributes in no fixed order.
    private func loginFields(_ html: String, login: URL) throws -> [String: String] {
        let forms = try matches(#"<form\b([^>]*\bid=["']login-form["'][^>]*)>(.*?)</form>"#, in: html)
        let form = try XCTUnwrap(forms.first, "Missing hosted #login-form")
        let header = try attributes(form[1])
        guard header["method"]?.uppercased() == "POST",
              let action = header["action"],
              URL(string: action, relativeTo: login)?.absoluteURL == login else {
            throw LiveError.invalidLoginForm
        }
        var fields: [String: String] = [:]
        for tag in try matches(#"<input\b[^>]*>"#, in: form[2]) {
            let input = try attributes(tag[0])
            guard let name = input["name"] else { continue }
            if input["type"] == "hidden" || name == "username" || name == "password" {
                guard fields[name] == nil else { throw LiveError.invalidLoginForm }
                fields[name] = input["value"] ?? ""
            }
        }
        guard fields["username"] != nil, fields["password"] != nil else { throw LiveError.invalidLoginForm }
        return fields
    }

    private func attributes(_ tag: String) throws -> [String: String] {
        var result: [String: String] = [:]
        for match in try matches(#"([\w-]+)\s*=\s*(["'])(.*?)\2"#, in: tag) {
            result[match[1]] = match[3]
                .replacingOccurrences(of: "&quot;", with: "\"")
                .replacingOccurrences(of: "&#x27;", with: "'")
                .replacingOccurrences(of: "&#x3D;", with: "=")
                .replacingOccurrences(of: "&amp;", with: "&")
        }
        return result
    }

    private func matches(_ pattern: String, in text: String) throws -> [[String]] {
        let regex = try NSRegularExpression(pattern: pattern, options: [.caseInsensitive, .dotMatchesLineSeparators])
        let source = text as NSString
        return regex.matches(in: text, options: [], range: NSRange(location: 0, length: source.length)).map { match in
            (0..<match.numberOfRanges).map { source.substring(with: match.range(at: $0)) }
        }
    }
}

private enum LiveError: Error {
    case http(String, String, Int)
    case unexpectedRedirect(expected: String, receivedPath: String)
    case missingCSRFCookie
    case invalidLoginForm
}

// Inspect Location without following the application callback or forwarding credentials.
private final class NoRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession, task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
        completionHandler: @escaping @Sendable (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
